import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import {
  ASSISTANT_ROOM_ID,
  CONCERN_TEMPLATES,
  applyMemoryMutationOp,
  buildProactivePromptContext,
  checkOverdueOpenLoops,
  clearProactiveTimers,
  consolidateAllRoleMemories,
  consolidateRoleMemorySummary,
  createConcern,
  createMemory,
  createOpenLoop,
  createProposal,
  decideProposal,
  deleteConcern,
  deleteMemory,
  deleteOpenLoop,
  enqueueProactiveEvent,
  ensureProactiveSchema,
  flushDeferredDndEvents,
  generateDailyBriefing,
  getProactiveConfig,
  getProactiveSettings,
  getRoleMemoryProfile,
  isInDndWindow,
  isSensitiveNote,
  listConcerns,
  listMemories,
  listOpenLoops,
  listProactiveEvents,
  listProposals,
  listRoleMemoryProfiles,
  postProactiveAssistantMessage,
  runAssistantAutoFold,
  runChatMemoryExtractionNow,
  runProactiveScan,
  runProactiveTick,
  saveProactiveConfig,
  saveRoleMemoryProfile,
  startProactiveEngine,
  updateConcern,
  updateMemory,
  updateOpenLoop,
  updateProactiveSettings,
  upsertExtractedMemory,
} from '../server/lib/proactive-assistant.mjs';
import {
  buildArchivedHistoryRecallBlock,
  evaluateAutoDivider,
} from '../server/routes/agent-chat.mjs';
import { handleProactiveRoutes } from '../server/routes/proactive.mjs';

function createTempDb(prefix = 'kuro-proactive-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const db = new HubDatabase({
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    demoMode: false,
    baseUrl: '',
    probeIntervalMin: 15,
    openlucky: { publicUrl: '' },
    headscale: { headplanePublicUrl: '' },
  });
  ensureProactiveSchema(db);
  return {
    dir,
    db,
    cleanup() {
      clearProactiveTimers();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // ignore
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

// =============================================================================
// 1. Concern CRUD, Duplicate Title 409, 30-Item Cap, Pause/Resume/Delete
// =============================================================================

test('Concerns: CRUD, duplicate title 409, 30-item active cap, pause/resume/soft-delete', () => {
  const { db, cleanup } = createTempDb();
  try {
    assert.equal(CONCERN_TEMPLATES.length, 4);

    // Create concern
    const c1 = createConcern(db, {
      title: '域名与服务器续费',
      criteria: '监控阿里云、Cloudflare 及 VPS 续费提醒邮件与大额扣费',
      sources: ['gmail', 'ledger'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
      cooldownMinutes: 720,
    });
    assert.equal(c1.title, '域名与服务器续费');
    assert.equal(c1.status, 'active');
    assert.equal(c1.enabled, true);
    assert.deepEqual(c1.sources, ['gmail', 'ledger']);

    // Duplicate active title -> 409
    assert.throws(
      () =>
        createConcern(db, {
          title: '域名与服务器续费',
          criteria: '重复标题测试规则内容',
          sources: ['gmail'],
        }),
      (err) => err.statusCode === 409
    );

    // Pause -> resume
    const paused = updateConcern(db, c1.id, { enabled: false, priority: 'normal' });
    assert.equal(paused.enabled, false);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.priority, 'normal');

    const resumed = updateConcern(db, c1.id, { enabled: true });
    assert.equal(resumed.enabled, true);
    assert.equal(resumed.status, 'active');

    // Fill up to 30 active concerns
    for (let i = 2; i <= 30; i++) {
      createConcern(db, {
        title: `长期关注项-${i}`,
        criteria: `这是第 ${i} 条关注项的详细筛选标准`,
        sources: ['notes'],
      });
    }
    assert.equal(listConcerns(db).filter((c) => c.enabled).length, 30);

    // 31st enabled concern rejected with 400
    assert.throws(
      () =>
        createConcern(db, {
          title: '第31条超限关注项',
          criteria: '应当被 30 条上限拦截',
          sources: ['notes'],
        }),
      (err) => err.statusCode === 400
    );

    // Pause one, then creating a new enabled concern succeeds
    updateConcern(db, c1.id, { enabled: false });
    const c31 = createConcern(db, {
      title: '第31条补位关注项',
      criteria: '暂停旧条目后可以正常新增',
      sources: ['infra'],
    });
    assert.equal(c31.enabled, true);

    // Trying to re-enable c1 while 30 are active -> rejected
    assert.throws(
      () => updateConcern(db, c1.id, { enabled: true }),
      (err) => err.statusCode === 400
    );

    // Soft delete frees title for reuse
    deleteConcern(db, c1.id);
    assert.ok(!listConcerns(db).some((c) => c.id === c1.id));
    updateConcern(db, c31.id, { enabled: false });
    const recreated = createConcern(db, {
      title: '域名与服务器续费',
      criteria: '软删除后同名关注项可以重新创建',
      sources: ['gmail'],
    });
    assert.equal(recreated.title, '域名与服务器续费');
  } finally {
    cleanup();
  }
});

// =============================================================================
// 2. Memory & Open Loop CRUD, Pinned Protection, Overdue Transition
// =============================================================================

test('Memories & Open Loops: CRUD, pinned protection against auto-overwrite, overdue transition', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // Memory CRUD
    const mem1 = createMemory(db, {
      category: 'preference',
      content: '杰偏好在晚上 23:00 之后保持静默，不接收非紧急私聊提醒',
      pinned: true,
      confidence: 0.98,
    });
    assert.equal(mem1.pinned, true);
    assert.equal(mem1.category, 'preference');

    const mem2 = createMemory(db, {
      category: 'project',
      content: '正在开发 Kuro Hub 小黑主动中枢 MVP',
      pinned: false,
    });

    // Search & filter
    assert.equal(listMemories(db, { category: 'preference' }).length, 1);
    assert.equal(listMemories(db, { q: 'Kuro Hub' }).length, 1);

    // Pinned memory MUST NOT be overwritten by auto-extraction
    const pinAttempt = upsertExtractedMemory(db, {
      category: 'routine',
      content: '杰偏好在晚上 23:00 之后保持静默，不接收非紧急私聊提醒（自动覆写测试）',
      confidence: 0.5,
      sourceType: 'chat',
    });
    assert.equal(pinAttempt.action, 'skipped_pinned');
    const fetchedMem1 = listMemories(db).find((m) => m.id === mem1.id);
    assert.equal(fetchedMem1.content, '杰偏好在晚上 23:00 之后保持静默，不接收非紧急私聊提醒');
    assert.equal(fetchedMem1.category, 'preference');

    // Non-pinned memory merges without duplicate
    const mergeAttempt = upsertExtractedMemory(db, {
      category: 'project',
      content: '正在开发 Kuro Hub 小黑主动中枢 MVP',
      confidence: 0.95,
      sourceType: 'chat',
    });
    assert.equal(mergeAttempt.action, 'merged');
    assert.equal(listMemories(db, { category: 'project' }).length, 1);
    assert.equal(listMemories(db, { category: 'project' })[0].confidence, 0.95);

    // Chat extraction also respects pinned protection & deduplicates
    postProactiveAssistantMessage(db, { content: '我们明天记得核对 NAS 硬盘健康状态。' });
    const extRes = await runChatMemoryExtractionNow(db, {
      roomId: ASSISTANT_ROOM_ID,
      llmCaller: async () => ({
        ok: true,
        modelUsed: 'mock-flash',
        content: JSON.stringify({
          memories: [
            {
              category: 'preference',
              content: '杰偏好在晚上 23:00 之后保持静默，不接收非紧急私聊提醒',
              confidence: 0.9,
            },
            {
              category: 'fact',
              content: '12 号机部署了 fnOS 与 Gmail 控制面',
              confidence: 0.92,
            },
          ],
          openLoops: [
            {
              title: '核对 NAS 硬盘 SMART 健康状态',
              detail: '来自小黑对话提炼',
              priority: 'high',
              dueAt: '',
            },
          ],
        }),
      }),
    });
    assert.equal(extRes.memoriesSkippedPinned, 1);
    assert.equal(extRes.memoriesAdded, 1);
    assert.equal(extRes.openLoopsAdded, 1);

    // Update & delete memory
    const updatedMem2 = updateMemory(db, mem2.id, { pinned: true });
    assert.equal(updatedMem2.pinned, true);
    deleteMemory(db, mem2.id);
    assert.ok(!listMemories(db).some((m) => m.id === mem2.id));

    // Open Loop CRUD + overdue transition + snooze + done
    const pastIso = new Date(Date.now() - 3600 * 1000).toISOString();
    const loop = createOpenLoop(db, {
      title: '确认 Cloudflare 域名自动续费状态',
      detail: '检查信用卡是否有效',
      priority: 'high',
      dueAt: pastIso,
    });
    assert.equal(loop.status, 'open');

    const dueList = checkOverdueOpenLoops(db);
    assert.equal(dueList.length, 1);
    assert.equal(dueList[0].id, loop.id);
    assert.equal(dueList[0].status, 'due');

    // Snooze resets status to open & increments snoozeCount
    const snoozed = updateOpenLoop(db, loop.id, { snoozeDays: 2 });
    assert.equal(snoozed.status, 'open');
    assert.equal(snoozed.snoozeCount, 1);

    // Mark done & delete
    const done = updateOpenLoop(db, loop.id, { status: 'done' });
    assert.equal(done.status, 'done');
    deleteOpenLoop(db, loop.id);
    assert.ok(!listOpenLoops(db).some((l) => l.id === loop.id));
  } finally {
    cleanup();
  }
});

// =============================================================================
// 3. Hard #密钥 Sensitive-Note Filter
// =============================================================================

test('Sensitive Note Guard: #密钥 and credential patterns NEVER trigger LLM and are skipped', async () => {
  const { db, cleanup } = createTempDb();
  try {
    assert.equal(isSensitiveNote({ title: '服务器备忘', content: '普通记录 #密钥' }), true);
    assert.equal(isSensitiveNote({ title: 'API Key', content: 'sk-proj-abc1234567890xyz' }), true);
    assert.equal(isSensitiveNote({ title: 'SSH', content: '-----BEGIN OPENSSH PRIVATE KEY-----' }), true);
    assert.equal(isSensitiveNote({ title: 'GitLab', content: 'token glpat-abcdefgh123456' }), true);
    assert.equal(isSensitiveNote({ title: '登录信息', content: 'password: MySecretPassword123' }), true);
    assert.equal(isSensitiveNote({ title: '日常随手记', content: '周末去超市买咖啡豆和牛奶' }), false);

    createConcern(db, {
      title: '服务器与账号动态',
      criteria: '关注所有服务器与账号相关随手记',
      sources: ['notes'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
    });

    let llmCalls = 0;
    const res = await enqueueProactiveEvent(db, {
      source: 'notes',
      entityId: 'note_secret_1',
      title: '生产环境配置 #密钥',
      summary: '包含敏感 token',
      rawText: 'OPENAI_KEY=sk-proj-supersecret1234567890',
      tags: ['#密钥'],
      dedupeKey: 'note:secret_1',
      llmCaller: async () => {
        llmCalls++;
        return { ok: true, content: '{"score":99}' };
      },
    });

    assert.equal(llmCalls, 0, 'LLM MUST NEVER be invoked for sensitive notes');
    assert.equal(res.sensitiveBlocked, true);
    assert.equal(res.llmCalled, false);
    assert.equal(res.event.status, 'ignored');
    assert.equal(res.event.modelUsed, 'sensitive_guard');
    assert.ok(res.event.reason.includes('#密钥保护'));
    assert.ok(!res.event.summary.includes('supersecret'), 'Raw secret must not be stored in event summary');
  } finally {
    cleanup();
  }
});

// =============================================================================
// 4. Overnight DND Window (23:00–08:00 Asia/Shanghai) Deferral & Wake-Up Flush
// =============================================================================

test('Overnight DND window (Asia/Shanghai): defers high-priority alerts and flushes on wake-up', async () => {
  const { db, cleanup } = createTempDb();
  try {
    const cfg = getProactiveConfig(db);
    // 2026-12-06 23:30 Asia/Shanghai == 2026-12-06T15:30:00Z
    const lateNight = new Date('2026-12-06T15:30:00.000Z');
    // 2026-12-07 02:15 Asia/Shanghai == 2026-12-06T18:15:00Z
    const afterMidnight = new Date('2026-12-06T18:15:00.000Z');
    // 2026-12-07 08:05 Asia/Shanghai == 2026-12-07T00:05:00Z
    const morningAfterDnd = new Date('2026-12-07T00:05:00.000Z');
    // 2026-12-07 14:00 Asia/Shanghai == 2026-12-07T06:00:00Z
    const afternoon = new Date('2026-12-07T06:00:00.000Z');

    assert.equal(isInDndWindow(cfg, lateNight), true);
    assert.equal(isInDndWindow(cfg, afterMidnight), true);
    assert.equal(isInDndWindow(cfg, morningAfterDnd), false);
    assert.equal(isInDndWindow(cfg, afternoon), false);

    createConcern(db, {
      title: '家庭基础设施异常',
      criteria: '关注 VPS 离线与 WAF 高危拦截告警',
      sources: ['infra'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
    });

    // Trigger high-priority event during DND (23:30 Shanghai)
    const dndRes = await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_night_1',
      title: 'WAF 拦截高危 SQL 注入',
      summary: 'nas.example.com 检测到高危攻击拦截',
      dedupeKey: 'sec:night_1',
      meta: { severity: 'danger' },
      nowDate: lateNight,
    });

    assert.equal(dndRes.event.status, 'deferred_dnd');
    assert.equal(dndRes.message, null, 'Must not send proactive chat message during DND');

    // Flushing while still in DND (02:15) must do nothing
    const stillDnd = flushDeferredDndEvents(db, { nowDate: afterMidnight });
    assert.equal(stillDnd.flushed, 0);

    // Wake-up flush at 08:05 delivers aggregated message & transitions event to notified
    const flushed = flushDeferredDndEvents(db, { nowDate: morningAfterDnd });
    assert.equal(flushed.flushed, 1);
    assert.ok(flushed.message);
    assert.ok(flushed.message.content.includes('早安补送'));
    assert.ok(flushed.message.content.includes('nas.example.com'));

    const events = listProactiveEvents(db, { status: 'notified' });
    assert.equal(events.length, 1);
    assert.equal(events[0].id, dndRes.event.id);
  } finally {
    cleanup();
  }
});

// =============================================================================
// 5. L2 Proposal Atomic Lock, Expiration, adopt_concern & Mocked gmail_send_email
// =============================================================================

test('L2 Proposals: atomic lock prevents double execution, expired rejected, adopt_concern & gmail_send_email', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // 5a. Mocked gmail_send_email with atomic double-execution guard
    const mailProp = createProposal(db, {
      kind: 'email_send',
      title: '回复供应商续费确认邮件',
      summary: '拟向 billing@example.com 发送续费确认',
      actionType: 'gmail_send_email',
      payload: {
        to: 'billing@example.com',
        subject: '确认服务器年度续费',
        body: '您好，请按原配置续费一年，谢谢。',
      },
    });

    let sendCalls = 0;
    const mockGmailCaller = async (_db, { tool, arguments: args }) => {
      sendCalls++;
      // Simulate async network delay so concurrent callers collide on the lock
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(tool, 'gmail_send_email');
      assert.equal(args.to, 'billing@example.com');
      return { ok: true, data: { messageId: 'gmail_msg_999' } };
    };

    const [r1, r2] = await Promise.allSettled([
      decideProposal(db, mailProp.id, { action: 'approve', gmailCaller: mockGmailCaller }),
      decideProposal(db, mailProp.id, { action: 'approve', gmailCaller: mockGmailCaller }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent approval should succeed');
    assert.equal(rejected.length, 1, 'Second concurrent approval must be rejected by atomic lock');
    assert.equal(rejected[0].reason.statusCode, 409);
    assert.equal(sendCalls, 1, 'Downstream gmail_send_email must be invoked strictly once');
    assert.equal(fulfilled[0].value.proposal.status, 'executed');
    assert.equal(fulfilled[0].value.proposal.receipt.result.messageId, 'gmail_msg_999');

    // 5b. Failed downstream execution + explicit retry
    const retryProp = createProposal(db, {
      kind: 'email_send',
      title: '测试失败重试提案',
      summary: '第一次网络超时，第二次成功',
      actionType: 'gmail_send_email',
      payload: {
        to: 'ops@example.com',
        subject: '告警确认',
        body: '已收到告警。',
      },
    });
    const failRes = await decideProposal(db, retryProp.id, {
      action: 'approve',
      gmailCaller: async () => ({ ok: false, error: '请求超时', isTimeout: true }),
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.proposal.status, 'failed');
    assert.ok(failRes.proposal.errorText.includes('请先在 Gmail 已发送中核对'));

    // Without retry: true, cannot re-run failed proposal
    await assert.rejects(
      () => decideProposal(db, retryProp.id, { action: 'approve', gmailCaller: async () => ({ ok: true }) }),
      (err) => err.statusCode === 409
    );

    // With retry: true, succeeds
    const retryOk = await decideProposal(db, retryProp.id, {
      action: 'approve',
      retry: true,
      gmailCaller: async () => ({ ok: true, data: { sent: true } }),
    });
    assert.equal(retryOk.ok, true);
    assert.equal(retryOk.proposal.status, 'executed');

    // 5c. Expired proposal rejected with 409 & status -> expired
    const expProp = createProposal(db, {
      kind: 'concern_adopt',
      title: '过期提案测试',
      summary: '已经过期的提案',
      actionType: 'adopt_concern',
      payload: {
        title: '过期测试关注项',
        criteria: '不会被写入',
        sources: ['notes'],
      },
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await assert.rejects(
      () => decideProposal(db, expProp.id, { action: 'approve' }),
      (err) => err.statusCode === 409
    );
    const expiredList = listProposals(db, { status: 'expired' });
    assert.ok(expiredList.some((p) => p.id === expProp.id));

    // 5d. adopt_concern execution actually creates concern
    const adoptProp = createProposal(db, {
      kind: 'concern_adopt',
      title: '建议加入长期关注：NAS 磁盘健康',
      summary: '最近多次排查 NAS 硬盘温度与 SMART 状态',
      actionType: 'adopt_concern',
      payload: {
        title: 'NAS 磁盘 SMART 健康',
        criteria: '关注 fnOS 与 PVE 磁盘温度异常与 SMART 告警',
        sources: ['infra', 'notes'],
        notifyLevel: 'proactive_chat',
        priority: 'high',
      },
    });
    const adoptRes = await decideProposal(db, adoptProp.id, { action: 'approve' });
    assert.equal(adoptRes.ok, true);
    assert.equal(adoptRes.proposal.status, 'executed');
    assert.ok(listConcerns(db).some((c) => c.title === 'NAS 磁盘 SMART 健康'));
  } finally {
    cleanup();
  }
});

// =============================================================================
// 6. Briefing Generation (Normal, 60s Throttle 429, Partial Degradation) & Scan
// =============================================================================

test('Briefing & Scan: normal briefing, 60s manual throttle 429, partial degradation, Gmail UID cursor', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // Seed a normal note + a sensitive note + a ledger entry + an open loop
    const ts = new Date().toISOString();
    db.db
      .prepare(
        `INSERT INTO personal_notes (id, title, body, occurred_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('note_ok_1', '周五复盘计划', '整理 Kuro Hub 主动中枢验收清单', ts, ts, ts);
    db.db
      .prepare(
        `INSERT INTO personal_notes (id, title, body, occurred_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('note_sec_1', '账号备忘 #密钥', 'glpat-hiddenSecret999999', ts, ts, ts);
    db.db
      .prepare(
        `INSERT INTO personal_ledger_entries (id, person, kind, amount, date, channel, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('led_1', '云服务续费', 'lend', 68800, ts.slice(0, 10), '支付宝', 'VPS 年度续费', ts, ts);
    createOpenLoop(db, { title: '回访 NAS 备份校验结果', priority: 'high', dueAt: new Date(Date.now() - 1000).toISOString() });

    // 6a. Partial source degradation when Gmail fails
    const partialBrief = await generateDailyBriefing(db, {
      kind: 'manual',
      gmailCaller: async () => ({ ok: false, error: 'Connection refused :4429' }),
    });
    assert.equal(partialBrief.status, 'partial');
    assert.equal(partialBrief.sourceStatus.gmail.ok, false);
    assert.equal(partialBrief.sourceStatus.notes.ok, true);
    assert.equal(partialBrief.sourceStatus.notes.count, 1, 'Sensitive note must be excluded from briefing');
    assert.ok(!JSON.stringify(partialBrief).includes('hiddenSecret999999'));

    // 6b. 60s manual throttle -> 429
    await assert.rejects(
      () =>
        generateDailyBriefing(db, {
          kind: 'manual',
          gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
        }),
      (err) => err.statusCode === 429 && err.extra?.retryAfterSec >= 1
    );

    // 6c. force=true bypasses 60s throttle & returns ready when all sources succeed
    const readyBrief = await generateDailyBriefing(db, {
      kind: 'manual',
      force: true,
      gmailCaller: async () => ({
        ok: true,
        data: {
          messages: [
            { uid: 101, from: 'billing@cloudflare.com', subject: '域名续费账单通知', snippet: '将在 7 天后自动续费' },
          ],
        },
      }),
    });
    assert.equal(readyBrief.status, 'ready');
    assert.equal(readyBrief.sourceStatus.gmail.ok, true);
    assert.equal(readyBrief.sourceStatus.gmail.count, 1);

    // 6d. runProactiveScan with Gmail UID cursor: 2nd scan with no new UID skips LLM (0 tokens)
    createConcern(db, {
      title: '续费账单提醒',
      criteria: '域名续费账单',
      sources: ['gmail'],
      notifyLevel: 'digest_only',
      priority: 'high',
    });
    let llmCalls = 0;
    const scan1 = await runProactiveScan(db, {
      sources: ['gmail'],
      manual: true,
      gmailCaller: async () => ({
        ok: true,
        data: {
          messages: [
            { uid: 205, from: 'billing@cloudflare.com', subject: '域名续费账单提醒', snippet: '需要确认续费' },
          ],
        },
      }),
      llmCaller: async () => {
        llmCalls++;
        return { ok: true, content: '{"score":80,"reason":"命中续费账单"}' };
      },
    });
    assert.equal(scan1.sourceStatus.gmail.lastGmailSeenUid, 205);
    assert.equal(llmCalls, 1);

    // Second poll returns same UID 205 -> 0 new emails -> 0 LLM calls
    const scan2 = await runProactiveScan(db, {
      sources: ['gmail'],
      manual: true,
      gmailCaller: async () => ({
        ok: true,
        data: {
          messages: [
            { uid: 205, from: 'billing@cloudflare.com', subject: '域名续费账单提醒', snippet: '需要确认续费' },
          ],
        },
      }),
      llmCaller: async () => {
        llmCalls++;
        return { ok: true, content: '{"score":80}' };
      },
    });
    assert.equal(scan2.sourceStatus.gmail.newCount, 0);
    assert.equal(llmCalls, 1, 'Zero new emails must not invoke LLM');

    // 6e. Scheduled tick no longer auto-generates morning/evening daily briefings
    const morning0835 = new Date('2026-12-08T00:35:00.000Z'); // 08:35 Asia/Shanghai
    const tick1 = await runProactiveTick(db, {
      nowDate: morning0835,
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(!tick1.actions.includes('morning_briefing'), 'Scheduled tick must not auto-generate morning briefing');
    assert.ok(!tick1.actions.includes('evening_briefing'), 'Scheduled tick must not auto-generate evening briefing');

    const tick2 = await runProactiveTick(db, {
      nowDate: new Date('2026-12-08T14:30:00.000Z'), // 22:30 Asia/Shanghai
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(!tick2.actions.includes('evening_briefing'), 'Scheduled tick must not auto-generate evening briefing');

    // startProactiveEngine returns clean stop() handle
    const engine = startProactiveEngine(db, { intervalMs: 60_000 });
    engine.stop();
  } finally {
    cleanup();
  }
});

// =============================================================================
// 7. buildProactivePromptContext & Full HTTP Route Tests
// =============================================================================

test('buildProactivePromptContext (<1800 chars) & HTTP API routes end-to-end', async () => {
  const { db, cleanup } = createTempDb();

  // Seed rich data to test prompt context budget cap
  for (let i = 1; i <= 15; i++) {
    createConcern(db, {
      title: `关注主题-${i}`,
      criteria: `详细关注规则内容-${i}-用于验证提示词上下文截断上限不超过1800字符的边界条件测试`,
      sources: ['notes', 'gmail'],
      priority: i <= 3 ? 'high' : 'normal',
    });
  }
  for (let i = 1; i <= 10; i++) {
    createOpenLoop(db, {
      title: `待跟进任务-${i}-核对系统配置与后续反馈进度`,
      priority: i === 1 ? 'high' : 'normal',
    });
  }
  for (let i = 1; i <= 15; i++) {
    createMemory(db, {
      category: i % 2 === 0 ? 'preference' : 'fact',
      content: `长期稳定记忆条目-${i}-记录杰的常用工作流、主机配置和偏好习惯信息`,
      pinned: i === 1,
    });
  }

  const promptCtx = buildProactivePromptContext(db, { query: '主机配置' });
  assert.ok(promptCtx.length > 0);
  assert.ok(promptCtx.length < 1800, `Expected prompt context < 1800 chars, got ${promptCtx.length}`);
  assert.ok(promptCtx.includes('长期关注清单'));
  assert.ok(promptCtx.includes('[锁定]'));

  // Spin up standalone HTTP server delegating directly to handleProactiveRoutes
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const authed = req.headers['x-test-auth'] === '1';
    const handled = await handleProactiveRoutes({
      req,
      res,
      pathname: url.pathname,
      url,
      db,
      user: authed ? { id: 'u1', username: 'admin', role: 'admin' } : null,
      proactiveOptions: {
        gmailCaller: async (_db, { tool }) => {
          if (tool === 'gmail_search') return { ok: true, data: { messages: [] } };
          return { ok: true, data: { sent: true } };
        },
      },
    });
    if (handled === false && !res.writableEnded) {
      res.writeHead(404);
      res.end('not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const authHeaders = { 'X-Test-Auth': '1' };

  try {
    // Auth gate -> 401
    const unauth = await sendHttp(port, { path: '/api/assistant/brain/overview' });
    assert.equal(unauth.status, 401);

    // Brain overview
    const ov = await sendHttp(port, { path: '/api/assistant/brain/overview', headers: authHeaders });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.ok, true);
    assert.equal(ov.json.templates.length, 4);
    assert.equal(ov.json.stats.activeConcerns, 15);
    assert.equal(ov.json.stats.memoriesCount, 15);
    assert.equal(ov.json.stats.openLoopsCount, 10);

    // Concerns POST / PATCH / DELETE
    const cPost = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/concerns',
      headers: authHeaders,
      body: {
        title: 'HTTP测试关注项',
        criteria: '测试 HTTP 路由新增与更新',
        sources: ['gmail', 'notes'],
        notifyLevel: 'proposal',
      },
    });
    assert.equal(cPost.status, 201);
    const cid = cPost.json.concern.id;

    const cDup = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/concerns',
      headers: authHeaders,
      body: {
        title: 'HTTP测试关注项',
        criteria: '测试重复 409',
        sources: ['gmail'],
      },
    });
    assert.equal(cDup.status, 409);

    const cPatch = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/assistant/concerns/${cid}`,
      headers: authHeaders,
      body: { enabled: false },
    });
    assert.equal(cPatch.status, 200);
    assert.equal(cPatch.json.concern.enabled, false);

    const cDel = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/assistant/concerns/${cid}`,
      headers: authHeaders,
    });
    assert.equal(cDel.status, 200);

    // Memories POST / GET / PATCH / DELETE
    const mPost = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/memories',
      headers: authHeaders,
      body: { category: 'routine', content: '每天早上 8:30 查看今日简报' },
    });
    assert.equal(mPost.status, 201);
    const mid = mPost.json.memory.id;

    const mGet = await sendHttp(port, {
      path: '/api/assistant/memories?category=routine&q=8:30',
      headers: authHeaders,
    });
    assert.equal(mGet.status, 200);
    assert.equal(mGet.json.memories.length, 1);

    const mPatch = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/assistant/memories/${mid}`,
      headers: authHeaders,
      body: { pinned: true },
    });
    assert.equal(mPatch.status, 200);
    assert.equal(mPatch.json.memory.pinned, true);

    const mDel = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/assistant/memories/${mid}`,
      headers: authHeaders,
    });
    assert.equal(mDel.status, 200);

    // Open Loops POST / PATCH / DELETE
    const lPost = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/open-loops',
      headers: authHeaders,
      body: { title: 'HTTP 测试待跟进事项', priority: 'high' },
    });
    assert.equal(lPost.status, 201);
    const lid = lPost.json.openLoop.id;

    const lPatch = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/assistant/open-loops/${lid}`,
      headers: authHeaders,
      body: { status: 'done' },
    });
    assert.equal(lPatch.status, 200);
    assert.equal(lPatch.json.openLoop.status, 'done');

    const lDel = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/assistant/open-loops/${lid}`,
      headers: authHeaders,
    });
    assert.equal(lDel.status, 200);

    // Config GET / PUT + validation
    const cfgBad = await sendHttp(port, {
      method: 'PUT',
      path: '/api/assistant/proactive/config',
      headers: authHeaders,
      body: { morningBriefTime: '09:00', eveningBriefTime: '09:00' },
    });
    assert.equal(cfgBad.status, 400);

    const cfgPut = await sendHttp(port, {
      method: 'PUT',
      path: '/api/assistant/proactive/config',
      headers: authHeaders,
      body: { morningBriefTime: '08:45', dndStart: '23:30', dndEnd: '07:30', ledgerAlertAmount: 800 },
    });
    assert.equal(cfgPut.status, 200);
    assert.equal(cfgPut.json.config.morningBriefTime, '08:45');
    assert.equal(cfgPut.json.config.ledgerAlertAmount, 800);

    // Briefing generate + 429 throttle + latest + list
    const bGen = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/briefing/generate',
      headers: authHeaders,
      body: { kind: 'manual' },
    });
    assert.equal(bGen.status, 200);
    assert.equal(bGen.json.ok, true);

    const bThrottle = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/briefing/generate',
      headers: authHeaders,
      body: { kind: 'manual' },
    });
    assert.equal(bThrottle.status, 429);

    const bLatest = await sendHttp(port, { path: '/api/assistant/briefing/latest', headers: authHeaders });
    assert.equal(bLatest.status, 200);
    assert.equal(bLatest.json.briefing.id, bGen.json.briefing.id);

    const bList = await sendHttp(port, { path: '/api/assistant/briefings', headers: authHeaders });
    assert.equal(bList.status, 200);
    assert.equal(bList.json.briefings.length, 1);

    // Proposal GET + POST decide
    const p = createProposal(db, {
      kind: 'todo',
      title: '添加巡检待办',
      summary: '往小黑待办清单添加一条记录',
      actionType: 'add_todo',
      payload: { title: '周末检查 PVE 备份空间' },
    });
    const pList = await sendHttp(port, { path: '/api/assistant/proposals?status=pending', headers: authHeaders });
    assert.equal(pList.status, 200);
    assert.equal(pList.json.proposals.length, 1);

    const pDecide = await sendHttp(port, {
      method: 'POST',
      path: `/api/assistant/proposals/${p.id}/decide`,
      headers: authHeaders,
      body: { action: 'approve' },
    });
    assert.equal(pDecide.status, 200);
    assert.equal(pDecide.json.proposal.status, 'executed');
    assert.ok(pDecide.json.proposal.receipt.todoId);

    // Scan + Events
    const scanRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/proactive/scan',
      headers: authHeaders,
      body: { sources: ['notes', 'ledger', 'infra', 'gmail', 'open_loops'] },
    });
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.json.ok, true);

    const evRes = await sendHttp(port, { path: '/api/assistant/proactive/events', headers: authHeaders });
    assert.equal(evRes.status, 200);
    assert.equal(evRes.json.ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});

// =============================================================================
// 8. V1.1.0 Smooth Online SQLite Migration (legacy assistant_memories)
// =============================================================================

test('V1.1.0 Migration: adds scope & role_id to legacy assistant_memories and creates role profiles table', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-proactive-mig-'));
  const db = new HubDatabase({
    dataDir: dir,
    dbPath: path.join(dir, 'legacy.sqlite'),
    demoMode: false,
    baseUrl: '',
    probeIntervalMin: 15,
    openlucky: { publicUrl: '' },
    headscale: { headplanePublicUrl: '' },
  });

  try {
    const ts = new Date().toISOString();
    // Simulate legacy V1.0 schema WITHOUT scope and role_id columns
    db.db.exec(`
      CREATE TABLE assistant_memories (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL DEFAULT 'fact',
        content TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.85,
        pinned INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        source_type TEXT NOT NULL DEFAULT 'manual',
        source_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    db.db
      .prepare(
        `INSERT INTO assistant_memories (
          id, category, content, confidence, pinned, status, source_type, source_id, created_at, updated_at
        ) VALUES ('amem_legacy_1', 'preference', '旧版本遗留全局偏好记忆', 0.9, 1, 'active', 'manual', '', ?, ?)`
      )
      .run(ts, ts);

    // Run online migration
    ensureProactiveSchema(db);

    const cols = new Set(db.db.prepare('PRAGMA table_info(assistant_memories)').all().map((c) => c.name));
    assert.ok(cols.has('scope'), 'scope column must be migrated');
    assert.ok(cols.has('role_id'), 'role_id column must be migrated');

    const idxRows = db.db.prepare("PRAGMA index_list('assistant_memories')").all();
    assert.ok(idxRows.some((r) => r.name === 'idx_assistant_memories_scope_role'));

    const profileTable = db.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'assistant_role_memory_profiles'")
      .get();
    assert.ok(profileTable, 'assistant_role_memory_profiles table must exist');

    const migrated = listMemories(db);
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].id, 'amem_legacy_1');
    assert.equal(migrated[0].scope, 'global');
    assert.equal(migrated[0].roleId, '');

    const cfg = getProactiveConfig(db);
    assert.equal(cfg.lastConsolidatedDate, '');
  } finally {
    clearProactiveTimers();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 9. V1.1.0 Dual-Layer Isolation (Global Shared + Strict Role Private Isolation)
// =============================================================================

test('V1.1.0 Dual-Layer Isolation: global shared across roles, developer private memories NEVER leak into office', () => {
  const { db, cleanup } = createTempDb();
  try {
    // Global memory forces roleId = '' even if caller supplies one
    const gMem = createMemory(db, {
      scope: 'global',
      roleId: 'developer',
      category: 'preference',
      content: '杰偏好直接给结论和可执行清单，不啰嗦',
      pinned: true,
    });
    assert.equal(gMem.scope, 'global');
    assert.equal(gMem.roleId, '');

    // Role scope requires valid roleId
    assert.throws(
      () => createMemory(db, { scope: 'role', roleId: '', content: '缺少角色 ID 的专属记忆' }),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => createMemory(db, { scope: 'role', roleId: 'bad role!', content: '非法角色 ID 的专属记忆' }),
      (err) => err.statusCode === 400
    );

    const devMem1 = createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: '后端统一使用 Node ESM 和 SQLite WAL 模式，开发专属暗号 DEV_ALPHA_99',
      pinned: true,
    });
    const devMem2 = createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'routine',
      content: '重构提交前必须运行 node --test 回归测试套件',
    });
    const officeMem = createMemory(db, {
      scope: 'role',
      roleId: 'office',
      category: 'routine',
      content: '周报统一采用三段式结构：本周进展、风险阻塞、下周计划 OFFICE_BETA_77',
    });

    assert.equal(devMem1.scope, 'role');
    assert.equal(devMem1.roleId, 'developer');

    // Scoped listMemories queries
    assert.equal(listMemories(db, { scope: 'global' }).length, 1);
    assert.equal(listMemories(db, { scope: 'role', roleId: 'developer' }).length, 2);
    assert.equal(listMemories(db, { roleId: 'developer' }).length, 2);
    assert.equal(listMemories(db, { roleId: 'developer', includeGlobal: true }).length, 3);
    assert.equal(listMemories(db, { roleId: 'office', includeGlobal: true }).length, 2);
    assert.equal(listMemories(db).length, 4);

    // Save consolidated profiles for global, developer, office
    saveRoleMemoryProfile(db, 'global', {
      summaryMd: '- [锁定] 杰偏好直接给结论与可执行步骤。',
    });
    saveRoleMemoryProfile(db, 'developer', {
      summaryMd: '- [锁定] 后端使用 Node ESM + SQLite WAL（DEV_ALPHA_99）。',
    });
    saveRoleMemoryProfile(db, 'office', {
      summaryMd: '- 周报使用三段式结构（OFFICE_BETA_77）。',
    });

    // Seed a concern to verify chief vs specialist includeConcerns default
    createConcern(db, {
      title: '账单与续费关注',
      criteria: '关注云服务器与域名续费账单通知',
      sources: ['gmail'],
      priority: 'high',
    });

    // Office context: sees global + office, NEVER sees developer memories/profile, and omits concerns by default
    const officeCtx = buildProactivePromptContext(db, {
      roleId: 'office',
      query: 'DEV_ALPHA_99 SQLite 周报',
    });
    assert.ok(officeCtx.includes('[全局个人习惯摘要]'));
    assert.ok(officeCtx.includes('直接给结论'));
    assert.ok(officeCtx.includes('[office 专属长期经验]'));
    assert.ok(officeCtx.includes('OFFICE_BETA_77'));
    assert.ok(!officeCtx.includes('DEV_ALPHA_99'), 'developer private memory MUST NEVER leak into office context');
    assert.ok(!officeCtx.includes('node --test'), 'developer routine MUST NEVER leak into office context');
    assert.ok(!officeCtx.includes('长期关注清单'), 'non-chief specialist defaults includeConcerns to false');
    assert.ok(officeCtx.length < 1800);

    // Developer context: sees global + developer + recalled non-verbatim developer item, NEVER sees office
    const devCtx = buildProactivePromptContext(db, {
      roleId: 'developer',
      query: '回归测试 node --test OFFICE_BETA_77',
    });
    assert.ok(devCtx.includes('[全局个人习惯摘要]'));
    assert.ok(devCtx.includes('[developer 专属长期经验]'));
    assert.ok(devCtx.includes('DEV_ALPHA_99'));
    assert.ok(devCtx.includes('[相关细粒度记忆召回]'));
    assert.ok(devCtx.includes('node --test'));
    assert.ok(!devCtx.includes('OFFICE_BETA_77'), 'office private memory MUST NEVER leak into developer context');

    // Explicit includeConcerns: true includes concerns even for non-chief
    const devWithConcerns = buildProactivePromptContext(db, {
      roleId: 'developer',
      query: '测试',
      includeConcerns: true,
    });
    assert.ok(devWithConcerns.includes('长期关注清单'));

    // Update memory scope cleanly
    const moved = updateMemory(db, devMem2.id, { scope: 'global' });
    assert.equal(moved.scope, 'global');
    assert.equal(moved.roleId, '');
    assert.equal(officeMem.roleId, 'office');
  } finally {
    cleanup();
  }
});

// =============================================================================
// 10. V1.1.0 Mem0 Conflict Resolution (ADD/UPDATE/DELETE) & Pinned Protection
// =============================================================================

test('V1.1.0 Mem0 Ops: ADD/UPDATE/DELETE conflict resolution, pinned=1 sacred protection, multi-role extraction', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // 10a. NOOP
    const noopRes = applyMemoryMutationOp(db, { op: 'NOOP', scope: 'global', content: '不会写入' });
    assert.equal(noopRes.action, 'noop');
    assert.equal(listMemories(db).length, 0);

    // 10b. ADD & UPDATE (superseded audit trail)
    const addRes = applyMemoryMutationOp(db, {
      op: 'ADD',
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: '当前测试数据库使用 PostgreSQL 15',
    });
    assert.equal(addRes.action, 'added');
    const oldId = addRes.memory.id;

    const updRes = applyMemoryMutationOp(db, {
      op: 'UPDATE',
      targetId: oldId,
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: '当前测试数据库已迁移为 SQLite WAL 单文件',
    });
    assert.equal(updRes.action, 'updated');
    assert.equal(updRes.supersededId, oldId);
    assert.notEqual(updRes.memory.id, oldId);

    const activeDev = listMemories(db, { scope: 'role', roleId: 'developer', status: 'active' });
    assert.equal(activeDev.length, 1);
    assert.ok(activeDev[0].content.includes('SQLite WAL'));
    const supersededDev = listMemories(db, { scope: 'role', roleId: 'developer', status: 'superseded' });
    assert.equal(supersededDev.length, 1);
    assert.equal(supersededDev[0].id, oldId);

    // 10c. Scope isolation on DELETE: office cannot delete developer's memory by ID
    const crossDel = applyMemoryMutationOp(db, {
      op: 'DELETE',
      targetId: activeDev[0].id,
      scope: 'role',
      roleId: 'office',
    });
    assert.equal(crossDel.action, 'not_found');
    assert.equal(listMemories(db, { scope: 'role', roleId: 'developer' }).length, 1);

    // Same scope DELETE marks superseded
    const delRes = applyMemoryMutationOp(db, {
      op: 'DELETE',
      targetId: activeDev[0].id,
      scope: 'role',
      roleId: 'developer',
    });
    assert.equal(delRes.action, 'deleted');
    assert.equal(listMemories(db, { scope: 'role', roleId: 'developer' }).length, 0);

    // 10d. Sacred pinned=1 protection on UPDATE & DELETE
    const pinnedMem = createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'preference',
      content: 'C++ 项目写完代码默认不自动编译',
      pinned: true,
    });

    // UPDATE with conflicting new info -> NEVER overwrites pinned, inserts separate active memory
    const updPinned = applyMemoryMutationOp(db, {
      op: 'UPDATE',
      targetId: pinnedMem.id,
      scope: 'role',
      roleId: 'developer',
      category: 'preference',
      content: '仅在用户明确授权构建时才触发本地编译流程',
    });
    assert.equal(updPinned.action, 'added_alongside_pinned');
    assert.equal(updPinned.protectedPinnedId, pinnedMem.id);
    const devAfterPinnedUpd = listMemories(db, { scope: 'role', roleId: 'developer' });
    assert.equal(devAfterPinnedUpd.length, 2);
    const stillPinned = devAfterPinnedUpd.find((m) => m.id === pinnedMem.id);
    assert.ok(stillPinned);
    assert.equal(stillPinned.pinned, true);
    assert.equal(stillPinned.status, 'active');
    assert.equal(stillPinned.content, 'C++ 项目写完代码默认不自动编译');

    // DELETE targeting pinned -> protected & skipped
    const delPinned = applyMemoryMutationOp(db, {
      op: 'DELETE',
      targetId: pinnedMem.id,
      scope: 'role',
      roleId: 'developer',
    });
    assert.equal(delPinned.action, 'skipped_pinned');
    assert.ok(listMemories(db, { scope: 'role', roleId: 'developer' }).some((m) => m.id === pinnedMem.id));

    // 10e. Multi-role room extraction (runChatMemoryExtractionNow) with Mem0 JSON + sensitive guard
    const officePrivate = createMemory(db, {
      scope: 'role',
      roleId: 'office',
      category: 'fact',
      content: 'OFFICE_ONLY_SECRET_NOTE_DO_NOT_LEAK',
    });
    assert.ok(officePrivate.id);

    const devRoomId = 'room-dm-developer';
    const ts = new Date().toISOString();
    // Bootstrap minimal agent_chat tables in isolated test DB
    postProactiveAssistantMessage(db, { content: '初始化聊天表' });
    db.db
      .prepare(
        `INSERT OR IGNORE INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          kind, origin, created_at, updated_at
        ) VALUES (?, '研发私聊', 'developer DM', 'developer', '["developer"]', 'dm', 'user', ?, ?)`
      )
      .run(devRoomId, ts, ts);
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, created_at, updated_at
        ) VALUES (?, ?, 'user', 'u1', '杰', '', '以后接口返回统一用 camelCase 字段名，不用 snake_case', 'completed', ?, ?)`
      )
      .run('msg_dev_1', devRoomId, ts, ts);
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, created_at, updated_at
        ) VALUES (?, ?, 'user', 'u1', '杰', '', '临时备忘 #密钥 sk-proj-secret1234567890', 'completed', ?, ?)`
      )
      .run('msg_dev_sec', devRoomId, ts, ts);
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, content, status, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'developer', '研发专员', 'developer', '收到，已按 camelCase 规范处理。', 'completed', ?, ?)`
      )
      .run('msg_dev_2', devRoomId, ts, ts);

    let capturedPrompt = '';
    const extRes = await runChatMemoryExtractionNow(db, {
      roomId: devRoomId,
      llmCaller: async ({ userPrompt }) => {
        capturedPrompt = userPrompt;
        return {
          ok: true,
          modelUsed: 'mock-mem0',
          content: JSON.stringify({
            memoryOps: [
              {
                op: 'ADD',
                targetId: '',
                scope: 'role',
                roleId: 'developer',
                category: 'routine',
                content: '后端 HTTP JSON 响应统一使用 camelCase 字段名',
                confidence: 0.94,
              },
              {
                op: 'NOOP',
                targetId: '',
                scope: 'global',
                roleId: '',
                category: 'fact',
                content: '',
              },
            ],
            openLoops: [],
          }),
        };
      },
    });

    assert.equal(extRes.roleId, 'developer');
    assert.equal(extRes.memoriesAdded, 1);
    assert.ok(capturedPrompt.includes(pinnedMem.id), 'existing developer memory ID should be provided to Mem0 prompt');
    assert.ok(!capturedPrompt.includes('OFFICE_ONLY_SECRET_NOTE_DO_NOT_LEAK'), 'other role memories must not leak to prompt');
    assert.ok(!capturedPrompt.includes('sk-proj-secret1234567890'), 'sensitive message must be stripped before LLM');
    assert.ok(
      listMemories(db, { scope: 'role', roleId: 'developer' }).some((m) => m.content.includes('camelCase'))
    );
  } finally {
    cleanup();
  }
});

// =============================================================================
// 11. V1.1.0 Codex Two-Phase Consolidation & Nightly Tick Hook
// =============================================================================

test('V1.1.0 Codex Consolidation: mocked LLM, deterministic fallback, locked protection, nightly tick', async () => {
  const { db, cleanup } = createTempDb();
  try {
    createMemory(db, {
      scope: 'global',
      category: 'preference',
      content: '回复尽量简明扼要，优先用中文要点',
      pinned: true,
    });
    createMemory(db, {
      scope: 'global',
      category: 'routine',
      content: '每晚 22:00 后查收当日晚报摘要',
    });
    createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: 'Kuro Hub 后端坚持零额外框架依赖',
      pinned: true,
    });
    createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'fact',
      content: '所有测试使用 node --test 执行',
    });

    // 11a. Consolidate with mocked LLM
    const llmConsolidate = await consolidateRoleMemorySummary(db, {
      roleId: 'global',
      llmCaller: async () => ({
        ok: true,
        modelUsed: 'mock-consolidator',
        content: '### 偏好与习惯\n- [锁定] 回复尽量简明扼要，优先用中文要点\n- 每晚 22:00 后查看晚报',
      }),
    });
    assert.equal(llmConsolidate.ok, true);
    assert.equal(llmConsolidate.skipped, false);
    assert.equal(llmConsolidate.modelUsed, 'mock-consolidator');
    assert.equal(llmConsolidate.profile.sourceMemoryCount, 2);
    assert.equal(llmConsolidate.profile.activeMemoryCount, 2);
    assert.ok(llmConsolidate.profile.lastConsolidatedAt);
    assert.ok(llmConsolidate.profile.summaryMd.includes('中文要点'));

    // 11b. Deterministic fallback when LLM fails
    const fallbackRes = await consolidateRoleMemorySummary(db, {
      roleId: 'developer',
      llmCaller: async () => ({ ok: false, error: 'gateway unavailable' }),
    });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.skipped, false);
    assert.equal(fallbackRes.modelUsed, 'deterministic_fallback');
    assert.ok(fallbackRes.profile.summaryMd.includes('[锁定]'));
    assert.ok(fallbackRes.profile.summaryMd.includes('零额外框架依赖'));
    assert.ok(fallbackRes.profile.summaryMd.includes('node --test'));

    // 11c. Locked profile protection
    const lockedProfile = saveRoleMemoryProfile(db, 'developer', {
      summaryMd: '用户手工编写并锁定的研发摘要',
      locked: true,
    });
    assert.equal(lockedProfile.locked, true);

    const skippedLocked = await consolidateRoleMemorySummary(db, {
      roleId: 'developer',
      llmCaller: async () => ({ ok: true, content: '不该覆盖锁定摘要' }),
    });
    assert.equal(skippedLocked.skipped, true);
    assert.equal(skippedLocked.reason, 'locked');
    assert.equal(getRoleMemoryProfile(db, 'developer').summaryMd, '用户手工编写并锁定的研发摘要');

    // force=true overrides locked skip while keeping locked flag
    const forcedRes = await consolidateRoleMemorySummary(db, {
      roleId: 'developer',
      force: true,
      llmCaller: async () => ({
        ok: true,
        modelUsed: 'mock-force',
        content: '- [锁定] Kuro Hub 后端坚持零额外框架依赖\n- 强制重新整合后的研发摘要',
      }),
    });
    assert.equal(forcedRes.skipped, false);
    assert.ok(forcedRes.profile.summaryMd.includes('强制重新整合后的研发摘要'));
    assert.equal(forcedRes.profile.locked, true);

    // 11d. consolidateAllRoleMemories skips locked ones
    const allRes = await consolidateAllRoleMemories(db, {
      llmCaller: async () => ({ ok: false, error: 'offline' }),
    });
    assert.equal(allRes.ok, true);
    assert.equal(allRes.consolidatedCount, 1); // global
    assert.equal(allRes.skippedCount, 1); // developer (locked)

    // 11e. Empty role consolidation returns cleanly with sourceMemoryCount=0
    const emptyRes = await consolidateRoleMemorySummary(db, { roleId: 'researcher' });
    assert.equal(emptyRes.ok, true);
    assert.equal(emptyRes.skipped, false);
    assert.equal(emptyRes.profile.sourceMemoryCount, 0);
    assert.equal(emptyRes.profile.activeMemoryCount, 0);

    // 11f. runProactiveTick triggers nightly consolidation once per day after eveningBriefTime (22:00 Shanghai)
    // 2026-12-09 22:10 Asia/Shanghai == 2026-12-09T14:10:00.000Z
    const eveningTick1 = await runProactiveTick(db, {
      nowDate: new Date('2026-12-09T14:10:00.000Z'),
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(eveningTick1.actions.includes('memory_consolidation'));
    assert.equal(getProactiveConfig(db).lastConsolidatedDate, '2026-12-09');

    const eveningTick2 = await runProactiveTick(db, {
      nowDate: new Date('2026-12-09T14:25:00.000Z'),
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(!eveningTick2.actions.includes('memory_consolidation'), 'consolidation must run at most once per day');
  } finally {
    cleanup();
  }
});

// =============================================================================
// 12. V1.1.0 Scoped Memory & Role Profile HTTP Endpoints
// =============================================================================

test('V1.1.0 HTTP Routes: scoped memories, role overview, memory-profiles GET/PUT/consolidate', async () => {
  const { db, cleanup } = createTempDb();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const authed = req.headers['x-test-auth'] === '1';
    const handled = await handleProactiveRoutes({
      req,
      res,
      pathname: url.pathname,
      url,
      db,
      user: authed ? { id: 'u1', username: 'admin', role: 'admin' } : null,
      proactiveOptions: {
        llmCaller: async () => ({
          ok: true,
          modelUsed: 'mock-http-consolidator',
          content: '- [锁定] HTTP 整合测试摘要',
        }),
      },
    });
    if (handled === false && !res.writableEnded) {
      res.writeHead(404);
      res.end('not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const authHeaders = { 'X-Test-Auth': '1' };

  try {
    // POST global & role-scoped memories
    const mGlobal = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/memories',
      headers: authHeaders,
      body: { scope: 'global', category: 'preference', content: '全局语言偏好中文', pinned: true },
    });
    assert.equal(mGlobal.status, 201);
    assert.equal(mGlobal.json.memory.scope, 'global');
    assert.equal(mGlobal.json.memory.roleId, '');

    const mDev = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/memories',
      headers: authHeaders,
      body: { scope: 'role', roleId: 'developer', category: 'project', content: '研发接口统一返回 ok 字段', pinned: true },
    });
    assert.equal(mDev.status, 201);
    assert.equal(mDev.json.memory.scope, 'role');
    assert.equal(mDev.json.memory.roleId, 'developer');

    const mOffice = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/memories',
      headers: authHeaders,
      body: { scope: 'role', roleId: 'office', category: 'routine', content: '办公文档默认使用飞书' },
    });
    assert.equal(mOffice.status, 201);

    // Scoped GET /api/assistant/memories
    const onlyDev = await sendHttp(port, {
      path: '/api/assistant/memories?scope=role&roleId=developer',
      headers: authHeaders,
    });
    assert.equal(onlyDev.status, 200);
    assert.equal(onlyDev.json.memories.length, 1);
    assert.equal(onlyDev.json.memories[0].roleId, 'developer');

    const devPlusGlobal = await sendHttp(port, {
      path: '/api/assistant/memories?roleId=developer&includeGlobal=1',
      headers: authHeaders,
    });
    assert.equal(devPlusGlobal.status, 200);
    assert.equal(devPlusGlobal.json.memories.length, 2);
    assert.ok(!devPlusGlobal.json.memories.some((m) => m.roleId === 'office'));

    // PUT /api/assistant/memory-profiles/:roleId (valid + validation error)
    const badPut = await sendHttp(port, {
      method: 'PUT',
      path: '/api/assistant/memory-profiles/developer',
      headers: authHeaders,
      body: { summaryMd: 'x'.repeat(4001) },
    });
    assert.equal(badPut.status, 400);

    const putDev = await sendHttp(port, {
      method: 'PUT',
      path: '/api/assistant/memory-profiles/developer',
      headers: authHeaders,
      body: { summaryMd: '手动编辑并锁定的研发画像', locked: true },
    });
    assert.equal(putDev.status, 200);
    assert.equal(putDev.json.profile.roleId, 'developer');
    assert.equal(putDev.json.profile.locked, true);
    assert.equal(putDev.json.profile.summaryMd, '手动编辑并锁定的研发画像');

    // GET /api/assistant/memory-profiles & ?roleId=
    const allProfiles = await sendHttp(port, {
      path: '/api/assistant/memory-profiles',
      headers: authHeaders,
    });
    assert.equal(allProfiles.status, 200);
    assert.ok(allProfiles.json.profiles.some((p) => p.roleId === 'developer' && p.locked === true));
    assert.ok(allProfiles.json.profiles.some((p) => p.roleId === 'global'));

    const oneProfile = await sendHttp(port, {
      path: '/api/assistant/memory-profiles?roleId=developer',
      headers: authHeaders,
    });
    assert.equal(oneProfile.status, 200);
    assert.equal(oneProfile.json.profile.roleId, 'developer');

    // POST /api/assistant/memory-profiles/:roleId/consolidate (locked skips unless force=true)
    const consLocked = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/memory-profiles/developer/consolidate',
      headers: authHeaders,
      body: {},
    });
    assert.equal(consLocked.status, 200);
    assert.equal(consLocked.json.skipped, true);
    assert.equal(consLocked.json.reason, 'locked');

    const consForced = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/memory-profiles/developer/consolidate',
      headers: authHeaders,
      body: { force: true },
    });
    assert.equal(consForced.status, 200);
    assert.equal(consForced.json.skipped, false);
    assert.ok(consForced.json.profile.summaryMd.includes('HTTP 整合测试摘要'));

    // GET /api/assistant/brain/overview?roleId=developer
    const ovDev = await sendHttp(port, {
      path: '/api/assistant/brain/overview?roleId=developer',
      headers: authHeaders,
    });
    assert.equal(ovDev.status, 200);
    assert.equal(ovDev.json.activeRoleId, 'developer');
    assert.equal(ovDev.json.globalProfile.roleId, 'global');
    assert.equal(ovDev.json.roleProfile.roleId, 'developer');
    assert.equal(ovDev.json.memories.length, 2);
    assert.ok(!ovDev.json.memories.some((m) => m.roleId === 'office'));
    assert.ok(listRoleMemoryProfiles(db).length >= 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});

// =============================================================================
// 13. V1.2.0 Assistant Daily Auto-Fold (Dot Continuous Context Mode)
// =============================================================================

function seedChatMessage(
  db,
  {
    id,
    roomId = ASSISTANT_ROOM_ID,
    senderType = 'user',
    senderId = 'admin',
    senderName = '杰',
    roleId = '',
    content = '',
    status = 'completed',
    approvalJson = 'null',
    createdAt,
  }
) {
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
         content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
         dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
         usage_json, meta_json, created_at, updated_at
       ) VALUES (
         ?, ?, ?, ?, ?, ?, 1,
         ?, ?, '', 'null', '', '',
         '', 0, '', '[]', ?, 'null',
         'null', '{}', ?, ?
       )`
    )
    .run(id, roomId, senderType, senderId, senderName, roleId, content, status, approvalJson, createdAt, createdAt);
}

test('V1.2.0 Auto-Fold Settings Clamp (1..30, default 7) & HTTP Routes', async () => {
  const { db, cleanup } = createTempDb();

  // Verify defaults via both getProactiveConfig and getProactiveSettings alias
  const defCfg = getProactiveSettings(db);
  assert.equal(defCfg.assistantAutoFoldEnabled, true);
  assert.equal(defCfg.assistantAutoFoldDays, 7);
  assert.equal(defCfg.lastAutoFoldAt, '');
  assert.equal(defCfg.lastAutoFoldDate, '');
  assert.deepEqual(defCfg.lastAutoFoldResult, {
    foldedRooms: 0,
    foldedDays: 0,
    foldedMessages: 0,
    memoriesExtracted: 0,
    skippedPending: 0,
  });

  // Clamp bounds via updateProactiveSettings
  assert.equal(updateProactiveSettings(db, { assistantAutoFoldDays: 0 }).assistantAutoFoldDays, 1);
  assert.equal(updateProactiveSettings(db, { assistantAutoFoldDays: -10 }).assistantAutoFoldDays, 1);
  assert.equal(updateProactiveSettings(db, { assistantAutoFoldDays: 99 }).assistantAutoFoldDays, 30);
  assert.equal(updateProactiveSettings(db, { assistantAutoFoldDays: 14 }).assistantAutoFoldDays, 14);
  assert.throws(
    () => updateProactiveSettings(db, { assistantAutoFoldDays: 'not-a-number' }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => updateProactiveSettings(db, { assistantAutoFoldEnabled: 'yes' }),
    (err) => err.statusCode === 400
  );

  // Reset to defaults for HTTP test
  saveProactiveConfig(db, { assistantAutoFoldEnabled: true, assistantAutoFoldDays: 7 });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const authed = req.headers['x-test-auth'] === '1';
    const handled = await handleProactiveRoutes({
      req,
      res,
      pathname: url.pathname,
      url,
      db,
      user: authed ? { id: 'u1', username: 'admin', role: 'admin' } : null,
      proactiveOptions: {},
    });
    if (handled === false && !res.writableEnded) {
      res.writeHead(404);
      res.end('not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const authHeaders = { 'X-Test-Auth': '1' };

  try {
    // PUT /api/proactive/settings clamps out-of-range days (1..30)
    const putLow = await sendHttp(port, {
      method: 'PUT',
      path: '/api/proactive/settings',
      headers: authHeaders,
      body: { assistantAutoFoldEnabled: false, assistantAutoFoldDays: 0 },
    });
    assert.equal(putLow.status, 200);
    assert.equal(putLow.json.config.assistantAutoFoldEnabled, false);
    assert.equal(putLow.json.config.assistantAutoFoldDays, 1);

    // PUT /api/assistant/proactive/config clamps high value -> 30
    const putHigh = await sendHttp(port, {
      method: 'PUT',
      path: '/api/assistant/proactive/config',
      headers: authHeaders,
      body: { assistantAutoFoldEnabled: true, assistantAutoFoldDays: 120 },
    });
    assert.equal(putHigh.status, 200);
    assert.equal(putHigh.json.config.assistantAutoFoldEnabled, true);
    assert.equal(putHigh.json.config.assistantAutoFoldDays, 30);

    // Seed an old message (10 days ago) in assistant room and trigger POST /api/proactive/auto-fold with { days: 7 }
    await runAssistantAutoFold(db, { force: true, nowMs: Date.now() }); // ensures assistant room exists
    const tenDaysAgoIso = new Date(Date.now() - 10 * 86400_000).toISOString();
    seedChatMessage(db, {
      id: 'msg_http_old_1',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'user',
      content: '我偏好每周五晚整理家庭网络备份',
      createdAt: tenDaysAgoIso,
    });

    const foldRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/proactive/auto-fold',
      headers: authHeaders,
      body: { days: 7 },
    });
    assert.equal(foldRes.status, 200);
    assert.equal(foldRes.json.ok, true);
    assert.equal(foldRes.json.days, 7);
    assert.equal(foldRes.json.foldedRooms, 1);
    assert.equal(foldRes.json.foldedDays, 1);
    assert.equal(foldRes.json.foldedMessages, 1);
    assert.equal(foldRes.json.memoriesExtracted, 1);

    // Canonical route /api/assistant/proactive/auto-fold also works and is idempotent
    const foldRes2 = await sendHttp(port, {
      method: 'POST',
      path: '/api/assistant/proactive/auto-fold',
      headers: authHeaders,
      body: { days: 7 },
    });
    assert.equal(foldRes2.status, 200);
    assert.equal(foldRes2.json.ok, true);
    assert.equal(foldRes2.json.foldedMessages, 0);

    // Overview exposes auto-fold settings & runtime metadata
    const ov = await sendHttp(port, {
      path: '/api/assistant/brain/overview',
      headers: authHeaders,
    });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.config.assistantAutoFoldEnabled, true);
    assert.equal(ov.json.config.assistantAutoFoldDays, 30);
    assert.ok(ov.json.config.lastAutoFoldAt);
    assert.ok(ov.json.config.lastAutoFoldDate);
    assert.equal(ov.json.stats.assistantAutoFoldEnabled, true);
    assert.equal(ov.json.stats.assistantAutoFoldDays, 30);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});

test('V1.2.0 runAssistantAutoFold: multi-day chronological fold, memory extraction, room isolation, and scheduler', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // Fixed anchor: 2026-12-06 12:00 Asia/Shanghai == 2026-12-06T04:00:00.000Z
    const nowMs = Date.parse('2026-12-06T04:00:00.000Z');
    // Bootstrap tables & default assistant room
    await runAssistantAutoFold(db, { force: true, nowMs });

    // Create a dm room, a channel room, and an archived assistant room — NONE should be folded
    const tsInit = new Date(nowMs - 20 * 86400_000).toISOString();
    const insertRoomStmt = db.db.prepare(
      `INSERT INTO agent_chat_rooms (
         id, name, description, default_role_id, member_role_ids_json,
         kind, origin, archived, created_at, updated_at
       ) VALUES (?, ?, '', 'chief', '["chief"]', ?, 'user', ?, ?, ?)`
    );
    insertRoomStmt.run('room-dm-test', 'DM 测试', 'dm', 0, tsInit, tsInit);
    insertRoomStmt.run('room-ch-test', 'Channel 测试', 'channel', 0, tsInit, tsInit);
    insertRoomStmt.run('room-ast-archived', '已归档助理', 'assistant', 1, tsInit, tsInit);

    // Seed pinned memory to confirm pre-fold memory extraction respects pinned protection
    const pinnedPref = createMemory(db, {
      scope: 'global',
      category: 'preference',
      content: '我偏好晚上十一点后保持静默',
      pinned: true,
    });

    // Assistant room messages:
    // Day 1 (10 days ago -> 2026-11-26 Asia/Shanghai): 2 messages + 1 sensitive message
    const d10a = '2026-11-26T02:00:00.000Z'; // 2026-11-26 10:00 Shanghai
    const d10b = '2026-11-26T02:05:00.000Z'; // 2026-11-26 10:05 Shanghai
    const d10c = '2026-11-26T02:10:00.000Z'; // 2026-11-26 10:10 Shanghai (sensitive)
    // Day 2 (8 days ago -> 2026-11-28 Asia/Shanghai): 2 messages
    const d8a = '2026-11-28T06:00:00.000Z'; // 2026-11-28 14:00 Shanghai
    const d8b = '2026-11-28T06:03:00.000Z'; // 2026-11-28 14:03 Shanghai
    // Recent (2 days ago -> 2026-12-04 Asia/Shanghai): 2 messages (MUST remain active)
    const d2a = '2026-12-04T03:00:00.000Z';
    const d2b = '2026-12-04T03:02:00.000Z';

    seedChatMessage(db, {
      id: 'm_10_1',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'user',
      content: '我习惯每周日上午巡检 PVE 节点状态',
      createdAt: d10a,
    });
    seedChatMessage(db, {
      id: 'm_10_2',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'agent',
      senderName: '小黑',
      roleId: 'chief',
      content: '好的，已记住你的 PVE 巡检习惯。',
      createdAt: d10b,
    });
    seedChatMessage(db, {
      id: 'm_10_secret',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'user',
      content: '临时密钥 sk-proj-neverLeakIntoSummary123456 #密钥',
      createdAt: d10c,
    });
    seedChatMessage(db, {
      id: 'm_8_1',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'user',
      content: '帮我查一下 OpenLucky 反代规则有没有过期证书',
      createdAt: d8a,
    });
    seedChatMessage(db, {
      id: 'm_8_2',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'agent',
      senderName: '小黑',
      roleId: 'chief',
      content: '已检查，全部 SSL 证书有效期均超过 45 天。',
      createdAt: d8b,
    });
    seedChatMessage(db, {
      id: 'm_2_1',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'user',
      content: '这两天 NAS 温度怎么样？',
      createdAt: d2a,
    });
    seedChatMessage(db, {
      id: 'm_2_2',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'agent',
      senderName: '小黑',
      roleId: 'chief',
      content: 'NAS 硬盘温度稳定在 37°C。',
      createdAt: d2b,
    });

    // Old messages in dm / channel / archived assistant rooms (10 days ago)
    seedChatMessage(db, { id: 'dm_old_1', roomId: 'room-dm-test', senderType: 'user', content: 'DM 历史', createdAt: d10a });
    seedChatMessage(db, { id: 'ch_old_1', roomId: 'room-ch-test', senderType: 'user', content: 'Channel 历史', createdAt: d10a });
    seedChatMessage(db, {
      id: 'arch_old_1',
      roomId: 'room-ast-archived',
      senderType: 'user',
      content: '已归档助理历史',
      createdAt: d10a,
    });

    // Disabled config skips when force=false
    saveProactiveConfig(db, { assistantAutoFoldEnabled: false, assistantAutoFoldDays: 7 });
    const skippedRes = await runAssistantAutoFold(db, { force: false, nowMs });
    assert.equal(skippedRes.ok, true);
    assert.equal(skippedRes.skipped, true);
    assert.equal(skippedRes.reason, 'disabled');

    // Re-enable & run fold
    saveProactiveConfig(db, { assistantAutoFoldEnabled: true, assistantAutoFoldDays: 7 });
    const foldRes = await runAssistantAutoFold(db, { force: false, nowMs });
    assert.equal(foldRes.ok, true);
    assert.equal(foldRes.skipped, false);
    assert.equal(foldRes.foldedRooms, 1);
    assert.equal(foldRes.foldedDays, 2);
    assert.equal(foldRes.foldedMessages, 5);
    assert.equal(foldRes.memoriesExtracted, 1);
    assert.equal(foldRes.skippedPending, 0);
    assert.equal(foldRes.days, 7);

    // Verify chronological ordering in assistant room
    const ordered = db.db
      .prepare('SELECT * FROM agent_chat_messages WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(ASSISTANT_ROOM_ID);
    assert.equal(ordered.length, 9); // 3 + div1 + 2 + div2 + 2
    assert.equal(ordered[0].id, 'm_10_1');
    assert.equal(ordered[1].id, 'm_10_2');
    assert.equal(ordered[2].id, 'm_10_secret');
    assert.equal(ordered[3].sender_type, 'divider');
    assert.ok(ordered[3].id.startsWith('div_fold_'));
    assert.equal(ordered[3].route_mode, 'auto_age_fold');
    assert.equal(ordered[3].route_reason, 'age_fold');
    assert.equal(ordered[3].content, '已自动归档 2026-11-26 的 3 条历史消息');

    const div1Meta = JSON.parse(ordered[3].meta_json);
    assert.equal(div1Meta.autoFold, true);
    assert.equal(div1Meta.reason, 'age_fold');
    assert.equal(div1Meta.shiftKind, 'age_fold');
    assert.equal(div1Meta.foldDays, 7);
    assert.equal(div1Meta.dateKey, '2026-11-26');
    assert.equal(div1Meta.dateLabel, '2026-11-26');
    assert.equal(div1Meta.foldedCount, 3);
    assert.equal(div1Meta.memoryExtractedCount, 1);
    assert.equal(div1Meta.undoable, true);
    assert.ok(div1Meta.summary.includes('PVE 节点状态'));
    assert.ok(!div1Meta.summary.includes('neverLeakIntoSummary'), 'Sensitive message must not leak into divider summary');

    assert.equal(ordered[4].id, 'm_8_1');
    assert.equal(ordered[5].id, 'm_8_2');
    assert.equal(ordered[6].sender_type, 'divider');
    assert.ok(ordered[6].id.startsWith('div_fold_'));
    assert.equal(ordered[6].content, '已自动归档 2026-11-28 的 2 条历史消息');
    const div2Meta = JSON.parse(ordered[6].meta_json);
    assert.equal(div2Meta.dateKey, '2026-11-28');
    assert.equal(div2Meta.foldedCount, 2);

    // Recent messages remain active AFTER the latest divider
    assert.equal(ordered[7].id, 'm_2_1');
    assert.equal(ordered[8].id, 'm_2_2');

    // Room divider_msg_id updated to latest inserted divider
    const roomRow = db.db.prepare('SELECT divider_msg_id FROM agent_chat_rooms WHERE id = ?').get(ASSISTANT_ROOM_ID);
    assert.equal(roomRow.divider_msg_id, ordered[6].id);

    // Pre-fold memory extracted non-sensitive preference and preserved pinned memory
    const mems = listMemories(db, { scope: 'global' });
    assert.ok(mems.some((m) => m.content.includes('每周日上午巡检 PVE')));
    assert.ok(!mems.some((m) => m.content.includes('neverLeakIntoSummary')));
    assert.ok(mems.some((m) => m.id === pinnedPref.id && m.pinned === true));

    // DM, Channel, and Archived Assistant rooms are completely untouched
    for (const rid of ['room-dm-test', 'room-ch-test', 'room-ast-archived']) {
      const divs = db.db
        .prepare("SELECT * FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'divider'")
        .all(rid);
      assert.equal(divs.length, 0, `Room ${rid} must not be touched by auto-fold`);
    }

    // Archived history recall formats auto_age_fold dividers cleanly with dateLabel & summary
    const recall = buildArchivedHistoryRecallBlock({
      messages: ordered,
      explicitDividerId: roomRow.divider_msg_id,
      query: '翻一下之前折叠的历史消息里关于 PVE 巡检的内容',
    });
    assert.ok(recall?.hasArchived);
    assert.equal(recall.segmentCount, 2);
    assert.ok(recall.text.includes('2026-11-26 自动归档'));
    assert.ok(recall.text.includes('2026-11-28 自动归档'));

    // Runtime metadata persisted in proactive config
    const afterCfg = getProactiveConfig(db);
    assert.equal(afterCfg.lastAutoFoldDate, '2026-12-06');
    assert.deepEqual(afterCfg.lastAutoFoldResult, {
      foldedRooms: 1,
      foldedDays: 2,
      foldedMessages: 5,
      memoriesExtracted: 1,
      skippedPending: 0,
    });

    // Overnight scheduler in runProactiveTick:
    // 2026-12-07 02:30 Asia/Shanghai == 2026-12-06T18:30:00.000Z (hour < 3 -> must NOT run)
    const tickBefore3 = await runProactiveTick(db, {
      nowDate: new Date('2026-12-06T18:30:00.000Z'),
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(!tickBefore3.actions.includes('assistant_auto_fold'));
    assert.equal(getProactiveConfig(db).lastAutoFoldDate, '2026-12-06');

    // 2026-12-07 03:15 Asia/Shanghai == 2026-12-06T19:15:00.000Z (hour >= 3 -> runs once)
    const tickAfter3 = await runProactiveTick(db, {
      nowDate: new Date('2026-12-06T19:15:00.000Z'),
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(tickAfter3.actions.includes('assistant_auto_fold'));
    assert.equal(getProactiveConfig(db).lastAutoFoldDate, '2026-12-07');

    // 2026-12-07 04:00 Asia/Shanghai == 2026-12-06T20:00:00.000Z (same day -> must NOT run twice)
    const tickSecondSameDay = await runProactiveTick(db, {
      nowDate: new Date('2026-12-06T20:00:00.000Z'),
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(!tickSecondSameDay.actions.includes('assistant_auto_fold'));
  } finally {
    cleanup();
  }
});

test('V1.2.0 Pending Approval Guard: skips bucket with waiting_approval or pending approval and later buckets', async () => {
  const { db, cleanup } = createTempDb();
  try {
    const nowMs = Date.parse('2026-12-06T04:00:00.000Z');
    await runAssistantAutoFold(db, { force: true, nowMs });

    // Day 1 (10 days ago): completed -> SHOULD fold
    seedChatMessage(db, {
      id: 'p_d10_1',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'user',
      content: '十天前的普通消息',
      status: 'completed',
      createdAt: '2026-11-26T02:00:00.000Z',
    });
    // Day 2 (9 days ago): contains a waiting_approval message -> MUST skip Day 2 AND Day 3
    seedChatMessage(db, {
      id: 'p_d9_1',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'user',
      content: '九天前的操作请求',
      status: 'completed',
      createdAt: '2026-11-27T02:00:00.000Z',
    });
    seedChatMessage(db, {
      id: 'p_d9_pending',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'agent',
      senderName: '小黑',
      roleId: 'chief',
      content: '等待审批执行重启命令',
      status: 'waiting_approval',
      approvalJson: JSON.stringify({ state: 'pending', action: 'restart' }),
      createdAt: '2026-11-27T02:01:00.000Z',
    });
    // Day 3 (8 days ago): completed, but comes AFTER pending Day 2 -> MUST NOT fold past pending bucket
    seedChatMessage(db, {
      id: 'p_d8_1',
      roomId: ASSISTANT_ROOM_ID,
      senderType: 'user',
      content: '八天前的后续消息',
      status: 'completed',
      createdAt: '2026-11-28T02:00:00.000Z',
    });

    const res = await runAssistantAutoFold(db, { force: true, nowMs });
    assert.equal(res.ok, true);
    assert.equal(res.foldedRooms, 1);
    assert.equal(res.foldedDays, 1);
    assert.equal(res.foldedMessages, 1);
    assert.equal(res.skippedPending, 1);

    const ordered = db.db
      .prepare('SELECT id, sender_type, status, content FROM agent_chat_messages WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(ASSISTANT_ROOM_ID);
    assert.equal(ordered.length, 5);
    assert.equal(ordered[0].id, 'p_d10_1');
    assert.equal(ordered[1].sender_type, 'divider');
    assert.equal(ordered[2].id, 'p_d9_1');
    assert.equal(ordered[3].id, 'p_d9_pending');
    assert.equal(ordered[4].id, 'p_d8_1');
  } finally {
    cleanup();
  }
});

test('V1.2.0 evaluateAutoDivider: assistant room skips 60-min idle timeout, channel/dm still split', () => {
  const baseMs = Date.parse('2026-12-06T04:00:00.000Z');
  const messages = [
    {
      id: 'u1',
      senderType: 'user',
      content: '帮我看一下 PVE 内存使用率',
      status: 'completed',
      createdAt: new Date(baseMs - 60 * 60 * 1000).toISOString(), // 60 minutes ago
    },
    {
      id: 'a1',
      senderType: 'agent',
      roleId: 'chief',
      content: 'PVE 当前内存使用率 48%，运行平稳。',
      status: 'completed',
      createdAt: new Date(baseMs - 59 * 60 * 1000).toISOString(),
    },
  ];

  // Assistant room: Dot continuous mode -> NO idle_timeout split after 60 minutes
  const assistantDecision = evaluateAutoDivider({
    messages,
    newContent: '顺便再看看今天的待办安排',
    nowMs: baseMs,
    idleSplitMinutes: 30,
    roomKind: 'assistant',
  });
  assert.equal(assistantDecision.shouldSplit, false);
  assert.notEqual(assistantDecision.reason, 'idle_timeout');

  // Channel room: preserves 30-min idle_timeout hard split
  const channelDecision = evaluateAutoDivider({
    messages,
    newContent: '顺便再看看今天的待办安排',
    nowMs: baseMs,
    idleSplitMinutes: 30,
    roomKind: 'channel',
  });
  assert.equal(channelDecision.shouldSplit, true);
  assert.equal(channelDecision.reason, 'idle_timeout');
  assert.equal(channelDecision.elapsedMinutes, 60);

  // DM room: preserves 30-min idle_timeout hard split
  const dmDecision = evaluateAutoDivider({
    messages,
    newContent: '顺便再看看今天的待办安排',
    nowMs: baseMs,
    idleSplitMinutes: 30,
    roomKind: 'dm',
  });
  assert.equal(dmDecision.shouldSplit, true);
  assert.equal(dmDecision.reason, 'idle_timeout');
});
