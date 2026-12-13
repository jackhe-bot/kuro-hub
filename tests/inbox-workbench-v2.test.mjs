import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import {
  ASSISTANT_INBOX_ROOM_ID,
  ASSISTANT_ROOM_ID,
  clearProactiveTimers,
  createConcern,
  createOpenLoop,
  createProposal,
  enqueueProactiveEvent,
  ensureAssistantInboxRoom,
  ensureProactiveSchema,
  executeAutonomousConcernAction,
  flushDeferredDndEvents,
  generateDailyBriefing,
  generateNextStepSuggestionsForEvent,
  postProactiveAssistantMessage,
  runProactiveScan,
  runProactiveTick,
} from '../server/lib/proactive-assistant.mjs';
import {
  applyInboxItemAction,
  buildUnifiedInboxFeed,
  checkCanCompleteTodo,
  completeInboxTaskByTodo,
  ensureInboxSchema,
  getInboxItemThread,
  getLinkedSessionTaskState,
  inferInboxPanelRoute,
} from '../server/lib/inbox-aggregator.mjs';
import { listAssistantNotifications } from '../server/lib/assistant-notifications.mjs';
import {
  buildDotReportPayload,
  buildNextStepSuggestions,
  formatDotReportMarkdown,
  sanitizeNextStepSuggestions,
} from '../server/lib/dot-report.mjs';
import { handleProactiveRoutes } from '../server/routes/proactive.mjs';
import {
  buildSessionMetadataAwarenessBlock,
  cleanupAgentChatTimers,
  ensureAgentChatSchema,
  handleAgentChatRoutes,
} from '../server/routes/agent-chat.mjs';
import { executeSessionTool } from '../server/lib/session-tools.mjs';
import { DshAdapter } from '../server/adapters/dsh.mjs';
import { createApp } from '../server/index.mjs';

function createTempHarness(
  prefix = 'kuro-inbox-v2-',
  { llmCaller = null, gmailCaller = null, gmailCapabilities = null } = {}
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const config = {
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    demoMode: true,
    baseUrl: '',
    probeIntervalMin: 15,
    openlucky: { publicUrl: '' },
    headscale: { headplanePublicUrl: '' },
    dsh: { url: '', apiToken: '', modelGatewayUrl: '', modelGatewayKey: '' },
  };
  const db = new HubDatabase(config);
  ensureProactiveSchema(db);
  ensureAgentChatSchema(db);
  ensureInboxSchema(db);
  const dsh = new DshAdapter(config, db);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const proactiveOptions = {};
    if (llmCaller) proactiveOptions.llmCaller = llmCaller;
    if (gmailCaller) proactiveOptions.gmailCaller = gmailCaller;
    if (gmailCapabilities) proactiveOptions.gmailCapabilities = gmailCapabilities;
    const ctx = {
      req,
      res,
      url,
      pathname,
      config,
      db,
      dsh,
      user: { id: 'u1', username: 'admin', role: 'admin' },
      proactiveOptions,
    };
    if (pathname === '/api/inbox' || pathname.startsWith('/api/inbox/') || pathname.startsWith('/api/assistant/')) {
      const handled = await handleProactiveRoutes(ctx);
      if (handled !== false) return;
    }
    if (pathname === '/api/agent-chat' || pathname.startsWith('/api/agent-chat/')) {
      const handled = await handleAgentChatRoutes(ctx);
      if (handled !== false) return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
  });

  return {
    dir,
    db,
    dsh,
    server,
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return server.address().port;
    },
    async cleanup() {
      clearProactiveTimers();
      cleanupAgentChatTimers();
      await new Promise((resolve) => {
        if (server.listening) {
          server.close(() => resolve());
          server.closeIdleConnections?.();
          server.closeAllConnections?.();
        } else {
          resolve();
        }
      });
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
// 1. Unified feed aggregates alerts + proposals + open loops + briefings + dedupes + panelRoute
// =============================================================================

test('Unified Inbox Feed: aggregates alerts, proposals, open loops, briefings, dedupes cleanly, and infers panelRoute', async () => {
  const h = createTempHarness('kuro-inbox-feed-');
  try {
    const { db } = h;

    // Seed concern so proactive infra alerts trigger notification & inbox push
    createConcern(db, {
      title: '家庭基础设施异常',
      criteria: '关注 WAF 403/502、PVE vzdump 磁盘、Headscale Mesh 离线与 OpenLucky 反代规则异常',
      sources: ['infra'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
    });

    // 0. Morning daily briefing at 08:30 Shanghai (before afternoon alerts)
    const briefing = await generateDailyBriefing(db, {
      kind: 'morning',
      force: true,
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
      nowDate: new Date('2026-12-06T00:30:00.000Z'),
    });

    // 1. High-priority infra alert (WAF / 502) -> logs
    await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_waf_1',
      title: 'WAF 拦截 403 攻击激增',
      summary: 'nas.example.com 出现大量 WAF 403 拦截与反代 502 错误',
      dedupeKey: 'sec:waf_1',
      meta: { severity: 'danger' },
      skipLlm: true,
      nowDate: new Date('2026-12-06T06:00:00.000Z'), // 14:00 Shanghai (outside DND)
    });

    // 2. PVE vzdump disk alert -> pve
    await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'pve_disk_1',
      title: 'PVE vzdump 磁盘空间告急',
      summary: 'pve-node1 vzdump 备份任务报错：本地存储池磁盘占用 96%',
      dedupeKey: 'pve:disk_1',
      meta: { severity: 'danger' },
      skipLlm: true,
      nowDate: new Date('2026-12-06T06:05:00.000Z'),
    });

    // 3. Mesh / Headscale alert -> mesh
    await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'mesh_1',
      title: 'Headscale Mesh 节点离线',
      summary: 'tailscale 节点 hk-relay 已失联超过 15 分钟',
      dedupeKey: 'mesh:offline_1',
      meta: { severity: 'danger' },
      skipLlm: true,
      nowDate: new Date('2026-12-06T06:10:00.000Z'),
    });

    // 4. OpenLucky reverse proxy rule alert -> openlucky
    await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'ol_1',
      title: 'OpenLucky 反代规则健康检查失败',
      summary: 'OpenLucky DDNS 与反代规则同步失败',
      dedupeKey: 'ol:rule_1',
      meta: { severity: 'danger' },
      skipLlm: true,
      nowDate: new Date('2026-12-06T06:15:00.000Z'),
    });

    // 5. Proposal (with full inline proposal object attached)
    const prop = createProposal(db, {
      kind: 'adopt_concern',
      title: '新增 Cloudflare 续费关注项',
      summary: '建议长期监控 Cloudflare 域名续费邮件',
      actionType: 'adopt_concern',
      payload: {
        title: 'Cloudflare 续费',
        criteria: '关注 Cloudflare 扣费和续费提醒',
        sources: ['gmail'],
      },
    });

    // 6. Open loop (due)
    const loop = createOpenLoop(db, {
      title: '核对 VPS 月底续费账单',
      detail: '检查日本 VPS 节点续费',
      priority: 'high',
      dueAt: new Date(Date.now() - 3600_000).toISOString(),
    });

    // 8. Standalone pushed Dot alert in room-chief-inbox (schedule_report) + historical dnd_wakeup_flush (must be filtered!)
    const schedDot = buildDotReportPayload({
      kind: 'schedule_report',
      title: '早间集群巡检',
      source: 'schedule',
      sourceLabel: '定时巡检',
      severity: 'info',
      reason: '按计划自动执行',
      summary: '检查全部 VPS 与 PVE 状态完成',
    });
    const schedMsg = postProactiveAssistantMessage(db, {
      content: formatDotReportMarkdown(schedDot),
      meta: {
        proactive: true,
        kind: 'schedule_report',
        source: 'schedule',
        dotReport: schedDot,
      },
    });
    const flushDot = buildDotReportPayload({
      kind: 'dnd_wakeup_flush',
      title: '早安补送 · 夜间免打扰期间暂存 2 条重要动态',
      source: 'dnd',
      sourceLabel: '早安补送',
      severity: 'medium',
      reason: '夜间免打扰解除后汇总送达',
      items: [
        { source: 'infra', title: 'WAF 凌晨拦截扫描', summary: '拦截 12 次异常探测', severity: 'medium' },
      ],
    });
    const flushMsg = postProactiveAssistantMessage(db, {
      content: formatDotReportMarkdown(flushDot),
      meta: {
        proactive: true,
        kind: 'dnd_wakeup_flush',
        dotReport: flushDot,
      },
    });

    const port = await h.listen();
    const res = await sendHttp(port, { method: 'GET', path: '/api/inbox/feed' });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);

    const { items, counts, overview } = res.json;
    assert.ok(Array.isArray(items) && items.length >= 7);

    // Verify zero duplicate keys
    const keys = items.map((i) => i.key);
    assert.equal(new Set(keys).size, keys.length, 'Feed keys must be unique');

    // Verify historical dnd_wakeup_flush and daily briefings are filtered out; only schedule_report appears as msg:*
    const msgItems = items.filter((i) => i.key.startsWith('msg:'));
    assert.equal(msgItems.length, 1, 'Only non-represented schedule_report should appear as msg:*');
    assert.equal(msgItems[0].messageId, schedMsg.id);
    assert.equal(msgItems[0].kind, 'schedule_report');
    assert.ok(!items.some((i) => i.messageId === flushMsg.id || i.kind === 'dnd_wakeup_flush'));
    assert.ok(!items.some((i) => i.key === `briefing:${briefing.id}` || i.kind === 'briefing'));

    // Verify proposal enrichment
    const propItem = items.find((i) => i.key === `proposal:${prop.id}`);
    assert.ok(propItem, 'Proposal item must exist');
    assert.equal(propItem.triageLevel, 'action_required');
    assert.ok(propItem.proposal && propItem.proposal.id === prop.id);
    assert.equal(propItem.proposal.actionType, 'adopt_concern');

    // Verify open loop item
    const loopItem = items.find((i) => i.key === `loop:${loop.id}`);
    assert.ok(loopItem, 'Open loop item must exist');
    assert.equal(loopItem.openLoopId, loop.id);
    assert.equal(loopItem.panelRoute?.view, 'vps-sub');

    // Verify panelRoute inference across logs, pve, mesh, openlucky
    const wafItem = items.find((i) => /waf/i.test(i.title) || /waf/i.test(i.summary));
    const pveItem = items.find((i) => /pve|vzdump/i.test(i.title) || /pve|vzdump/i.test(i.summary));
    const meshItem = items.find((i) => /headscale|tailscale|mesh/i.test(i.title) || /headscale|tailscale|mesh/i.test(i.summary));
    const olItem = items.find((i) => /openlucky/i.test(i.title) || /openlucky/i.test(i.summary));

    assert.equal(wafItem?.panelRoute?.view, 'logs');
    assert.equal(pveItem?.panelRoute?.view, 'pve');
    assert.equal(meshItem?.panelRoute?.view, 'mesh');
    assert.equal(olItem?.panelRoute?.view, 'openlucky');

    // Direct helper check for notes & ledger routes
    assert.equal(inferInboxPanelRoute({ source: 'notes', title: '周末清单' })?.view, 'notes');
    assert.equal(inferInboxPanelRoute({ source: 'ledger', title: '大额扣费提醒' })?.view, 'ledger');

    // Verify counts integrity (briefings disabled -> counts.briefing === 0)
    assert.equal(counts.all, items.length);
    assert.equal(counts.pending, items.filter((i) => i.status === 'pending' || i.status === 'in_progress').length);
    assert.equal(counts.briefing, 0);
    assert.equal(counts.done, 0);
    assert.ok(counts.actionRequired >= 2);

    // Verify overview (briefings removed from overview)
    assert.equal(overview.latestBriefing, null);
    assert.equal(overview.briefingsEnabled, false);
    assert.ok(Array.isArray(overview.activeSubagents));
    assert.equal(overview.activeConcernsCount, 1);
    assert.equal(typeof overview.dndActive, 'boolean');
    assert.ok(overview.proactiveConfig && typeof overview.proactiveConfig.enabled === 'boolean');
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 2. POST /api/inbox/items/action: single & batch done / dismissed / reopen / snooze
// =============================================================================

test('POST /api/inbox/items/action: handles single & batch done, dismissed, reopen, and snooze with DB sync', async () => {
  const h = createTempHarness('kuro-inbox-action-');
  try {
    const { db } = h;
    const loop = createOpenLoop(db, {
      title: '检查 NAS 备份状态',
      detail: '确认每周备份是否完成',
      priority: 'high',
      dueAt: new Date(Date.now() - 1800_000).toISOString(),
    });
    const prop = createProposal(db, {
      kind: 'adopt_concern',
      title: '新增存储盘监控关注项',
      summary: '监控 NAS SMART 告警',
      actionType: 'adopt_concern',
      payload: { title: 'NAS SMART', criteria: 'SMART 告警', sources: ['infra'] },
    });
    const schedDot = buildDotReportPayload({
      kind: 'schedule_report',
      title: '早间集群巡检',
      source: 'schedule',
      severity: 'medium',
      summary: '巡检完成，发现 1 项预警',
    });
    const schedMsg = postProactiveAssistantMessage(db, {
      content: formatDotReportMarkdown(schedDot),
      meta: { proactive: true, kind: 'schedule_report', source: 'schedule', dotReport: schedDot },
    });

    const port = await h.listen();
    const loopKey = `loop:${loop.id}`;
    const propKey = `proposal:${prop.id}`;
    const msgKey = `msg:${schedMsg.id}`;

    // Batch mark done on proposal + msg
    const doneRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/inbox/items/action',
      body: { keys: [propKey, msgKey], action: 'done' },
    });
    assert.equal(doneRes.status, 200);
    assert.equal(doneRes.json.ok, true);
    assert.equal(doneRes.json.updatedCount, 2);
    assert.equal(doneRes.json.counts.done, 2);

    // Check DB sync on message dotReportItemStates
    const updatedMsgRow = db.db
      .prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?')
      .get(schedMsg.id);
    const updatedMeta = JSON.parse(updatedMsgRow.meta_json);
    assert.equal(updatedMeta.dotReportItemStates?.__card__?.status, 'done');

    // Verify feed reflects done status on both proposal and msg
    const feedAfterDone = buildUnifiedInboxFeed(db);
    assert.equal(feedAfterDone.items.find((i) => i.key === propKey)?.status, 'done');
    assert.equal(feedAfterDone.items.find((i) => i.key === msgKey)?.status, 'done');

    // Reopen proposal
    const reopenRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/inbox/items/action',
      body: { keys: [propKey], action: 'reopen' },
    });
    assert.equal(reopenRes.status, 200);
    assert.equal(reopenRes.json.counts.done, 1);
    assert.equal(buildUnifiedInboxFeed(db).items.find((i) => i.key === propKey)?.status, 'pending');

    // Snooze open_loop by 6 hours
    const beforeSnoozeMs = Date.now();
    const snoozeRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/inbox/items/action',
      body: { keys: [loopKey], action: 'snooze', snoozeHours: 6 },
    });
    assert.equal(snoozeRes.status, 200);
    assert.equal(snoozeRes.json.ok, true);

    const loopRow = db.db.prepare('SELECT status, due_at, snooze_count FROM assistant_open_loops WHERE id = ?').get(loop.id);
    assert.equal(loopRow.status, 'open');
    assert.equal(Number(loopRow.snooze_count), 1);
    const dueMs = Date.parse(loopRow.due_at);
    assert.ok(dueMs >= beforeSnoozeMs + 5.5 * 3600_000, 'due_at must be pushed forward by ~6 hours');

    // Dismiss open_loop
    const dismissRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/inbox/items/action',
      body: { keys: [loopKey], action: 'dismissed' },
    });
    assert.equal(dismissRes.status, 200);
    assert.equal(dismissRes.json.counts.done, 2);
    const dismissedLoop = db.db.prepare('SELECT status FROM assistant_open_loops WHERE id = ?').get(loop.id);
    assert.equal(dismissedLoop.status, 'dismissed');
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 3. POST /api/inbox/items/:key/ask: in-place Q&A thread without polluting personal sessions
// =============================================================================

test('POST /api/inbox/items/:key/ask: stores thread in inbox_item_threads without touching personal sessions', async () => {
  let receivedPrompt = '';
  const h = createTempHarness('kuro-inbox-ask-', {
    llmCaller: async ({ userPrompt }) => {
      receivedPrompt = userPrompt;
      return {
        ok: true,
        content: '这是针对 WAF 502 告警的就地分析：建议先检查 OpenLucky 上游服务端口是否存活。',
        modelUsed: 'mock-flash-v2',
      };
    },
  });

  try {
    const { db } = h;
    const loop = createOpenLoop(db, {
      title: '排查 nas.example.com 反代 502',
      detail: '凌晨出现 4 次 HTTP 502',
      priority: 'high',
    });

    const countPersonalSessions = () =>
      db.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM agent_chat_rooms
           WHERE kind IN ('assistant', 'dm')
             AND id != 'room-chief-inbox'
             AND COALESCE(origin, '') != 'inbox'`
        )
        .get().cnt;

    const sessionsBefore = countPersonalSessions();
    const port = await h.listen();
    const itemKey = `loop:${loop.id}`;

    const askRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/ask`,
      body: { prompt: '可能是什么原因导致的？' },
    });

    assert.equal(askRes.status, 200);
    assert.equal(askRes.json.ok, true);
    assert.equal(askRes.json.reply.role, 'assistant');
    assert.equal(askRes.json.reply.modelUsed, 'mock-flash-v2');
    assert.ok(askRes.json.reply.content.includes('OpenLucky'));
    assert.equal(askRes.json.thread.length, 2);
    assert.equal(askRes.json.thread[0].role, 'user');
    assert.equal(askRes.json.thread[1].role, 'assistant');
    assert.ok(receivedPrompt.includes('nas.example.com'));

    // Personal sessions count MUST be completely unchanged
    const sessionsAfter = countPersonalSessions();
    assert.equal(sessionsAfter, sessionsBefore, 'Inline ask MUST NOT create or modify personal sessions');

    // Feed item should expose threadCount and thread
    const feed = buildUnifiedInboxFeed(db);
    const feedItem = feed.items.find((i) => i.key === itemKey);
    assert.equal(feedItem.threadCount, 2);
    assert.equal(feedItem.thread.length, 2);
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 4. POST /api/inbox/items/:key/fork & /investigate
// =============================================================================

test('POST /api/inbox/items/:key/fork creates standalone room-chief-s-* carrying context + prior Q&A; /investigate links subagent', async () => {
  const h = createTempHarness('kuro-inbox-fork-');
  try {
    const { db } = h;
    const loop = createOpenLoop(db, {
      title: '核对 PVE 存储池 SMART 预警',
      detail: 'nvme0n1 媒体错误计数上升',
      priority: 'high',
    });

    const port = await h.listen();
    const itemKey = `loop:${loop.id}`;

    // Ask once first (using offline fallback since no llmCaller configured — must never crash!)
    const askRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/ask`,
      body: { prompt: '严重吗？需要立刻换盘吗？' },
    });
    assert.equal(askRes.status, 200);
    assert.equal(askRes.json.reply.modelUsed, 'offline_fallback');
    assert.equal(getInboxItemThread(db, itemKey).length, 2);

    // Fork into standalone 小黑 session
    const forkRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/fork`,
      body: { prompt: '帮我列出详细的 SMART 检查命令' },
    });
    assert.equal(forkRes.status, 200);
    assert.equal(forkRes.json.ok, true);
    assert.ok(forkRes.json.roomId.startsWith('room-chief-s-'));
    assert.ok(forkRes.json.room && forkRes.json.room.id === forkRes.json.roomId);
    assert.equal(forkRes.json.carriedThreadCount, 2);

    // Verify forked room messages include opening Dot report + 2 carried Q&A turns + extra prompt
    const forkedMsgs = db.db
      .prepare('SELECT sender_type, content, route_mode FROM agent_chat_messages WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(forkRes.json.roomId);
    assert.equal(forkedMsgs.length, 4);
    assert.equal(forkedMsgs[0].route_mode, 'notification_brief');
    assert.equal(forkedMsgs[1].route_mode, 'inbox_thread_carryover');
    assert.ok(forkedMsgs[1].content.includes('需要立刻换盘吗'));
    assert.equal(forkedMsgs[2].route_mode, 'inbox_thread_carryover');
    assert.equal(forkedMsgs[3].route_mode, 'inbox_fork_prompt');
    assert.ok(forkedMsgs[3].content.includes('SMART 检查命令'));

    // Investigate spawns a linked subagent under room-chief-inbox
    const invRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/investigate`,
      body: { prompt: '全面排查 PVE NVMe SMART 状态' },
    });
    assert.equal(invRes.status, 200);
    assert.equal(invRes.json.ok, true);
    assert.ok(invRes.json.roomId.startsWith('room-sub-'));
    assert.equal(invRes.json.itemKey, itemKey);

    // Feed item should now expose the linked investigation & overview should include activeSubagents
    const feed = buildUnifiedInboxFeed(db);
    const enrichedItem = feed.items.find((i) => i.key === itemKey);
    assert.ok(enrichedItem.investigations.some((s) => s.roomId === invRes.json.roomId));
    assert.ok(feed.overview.activeSubagents.some((s) => s.roomId === invRes.json.roomId));
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 5. GET /api/agent-chat/sessions excludes room-chief-inbox & GET messages auto-ensures room-chief-inbox
// =============================================================================

test('Agent Chat Surgical Fixes: /api/agent-chat/sessions excludes room-chief-inbox & fresh DB messages never 404s', async () => {
  const h = createTempHarness('kuro-inbox-surgical-');
  try {
    const { db } = h;
    const port = await h.listen();

    // Ensure room-chief-inbox does NOT exist yet on fresh DB
    db.db.prepare('DELETE FROM agent_chat_rooms WHERE id = ?').run(ASSISTANT_INBOX_ROOM_ID);
    const missingRow = db.db
      .prepare('SELECT id FROM agent_chat_rooms WHERE id = ?')
      .get(ASSISTANT_INBOX_ROOM_ID);
    assert.equal(missingRow, undefined);

    // GET /api/agent-chat/rooms/room-chief-inbox/messages MUST auto-create it and return 200
    const msgsRes = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${ASSISTANT_INBOX_ROOM_ID}/messages`,
    });
    assert.equal(msgsRes.status, 200);
    assert.equal(msgsRes.json.ok, true);
    assert.equal(msgsRes.json.room.id, ASSISTANT_INBOX_ROOM_ID);

    // Explicitly verify room-chief-inbox now exists in DB with origin='inbox'
    const inboxRow = db.db
      .prepare('SELECT id, origin, session_group_id FROM agent_chat_rooms WHERE id = ?')
      .get(ASSISTANT_INBOX_ROOM_ID);
    assert.equal(inboxRow.id, ASSISTANT_INBOX_ROOM_ID);
    assert.equal(inboxRow.origin, 'inbox');
    assert.equal(inboxRow.session_group_id, ASSISTANT_ROOM_ID);

    // GET /api/agent-chat/sessions?groupId=room-assistant-main MUST strictly exclude room-chief-inbox
    const sessRes = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/sessions?groupId=${encodeURIComponent(ASSISTANT_ROOM_ID)}`,
    });
    assert.equal(sessRes.status, 200);
    assert.equal(sessRes.json.ok, true);
    const allIds = sessRes.json.sessions.map((s) => s.id);
    assert.ok(!allIds.includes(ASSISTANT_INBOX_ROOM_ID), 'room-chief-inbox MUST NOT appear in personal sessions');
    assert.ok(
      sessRes.json.sessions.every((s) => s.origin !== 'inbox'),
      'No session with origin=inbox may appear in personal sessions'
    );
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 6. Full app server dispatch check for /api/inbox/*
// =============================================================================

test('Server index dispatch: /api/inbox/feed requires auth and routes to handleProactiveRoutes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-inbox-app-'));
  const app = createApp({
    skipDotEnv: true,
    DATA_DIR: dir,
    PORT: 0,
    HOST: '127.0.0.1',
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
  });
  try {
    const { port } = await app.start();
    // Unauthenticated request should hit protected API gate (401), not 404
    const unauth = await sendHttp(port, { method: 'GET', path: '/api/inbox/feed' });
    assert.equal(unauth.status, 401);

    // Setup admin & authenticate
    const setupRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/auth/setup',
      headers: { Origin: `http://127.0.0.1:${port}` },
      body: { username: 'admin', password: 'StrongPassword123!' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = (setupRes.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');

    const authedFeed = await sendHttp(port, {
      method: 'GET',
      path: '/api/inbox/feed',
      headers: { Cookie: cookie },
    });
    assert.equal(authedFeed.status, 200);
    assert.equal(authedFeed.json.ok, true);
    assert.ok(Array.isArray(authedFeed.json.items));
    assert.ok(authedFeed.json.counts && typeof authedFeed.json.counts.all === 'number');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 7. Exclude passive source==='chat' items & briefings, keep chat proposals & align badge count
// =============================================================================

test('Inbox & Badge Hygiene: excludes passive chat open loops/events & briefings, keeps chat proposals, aligns counts', async () => {
  const h = createTempHarness('kuro-inbox-hygiene-');
  try {
    const { db } = h;

    // 1. Passive chat-extracted open loops (should NEVER enter inbox or sidebar badge)
    createOpenLoop(db, {
      title: '排查反代模块报错与模型网关空回复',
      detail: '从普通对话里自动抽取',
      sourceType: 'chat',
      priority: 'high',
    });
    createOpenLoop(db, {
      title: '确认是否需要进入 windows 虚拟机控制台',
      detail: '从普通对话里自动抽取',
      sourceType: 'chat',
      priority: 'normal',
    });

    // 2. Passive chat event (should NEVER enter inbox or sidebar badge)
    const now = new Date().toISOString();
    db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, created_at, processed_at
        ) VALUES ('aevt_chat_1', 'chat', 'msg_1', 'chat:1', '普通对话里的随口问题', 80, '[]', 'notified', '对话事件', 'rule_heuristic', ?, ?)`
      )
      .run(now, now);

    // 3. Explicit proposal (even with source/kind from chat) MUST remain in inbox & badge
    const chatProp = createProposal(db, {
      kind: 'adopt_concern',
      title: '待确认执行提案：新增告警规则',
      summary: '来自小黑对话但需要用户拍板的提案',
      actionType: 'adopt_concern',
      payload: { title: '网关 502 监控', criteria: '502 错误', sources: ['infra'] },
    });

    // 4. Real infra alert MUST remain
    db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, created_at, processed_at
        ) VALUES ('aevt_infra_keep', 'infra', 'ol_1', 'ol:502', '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com', 88, '[]', 'notified', '反代 502', 'rule_heuristic', ?, ?)`
      )
      .run(now, now);

    // 5. Manual briefing (even if called directly) must NEVER enter inbox feed
    await generateDailyBriefing(db, {
      kind: 'morning',
      force: true,
      gmailCaller: async () => ({
        ok: true,
        data: {
          messages: [
            {
              id: 'm_brief_1',
              from: '"jackhe-bot" <notifications@github.com>',
              subject: '[jackhe-bot/kuro-hub] Run failed: Tests - main (2308e58)',
              snippet: 'Job unit-tests failed at step npm test',
            },
          ],
        },
      }),
    });

    const notifs = listAssistantNotifications(db, { includeRead: true, includeResolved: false });
    const feed = buildUnifiedInboxFeed(db, { includeResolved: false });

    // Both sidebar notifications and inbox feed must contain ONLY the proposal + infra alert (2 items)
    assert.equal(notifs.totalCount, 2);
    assert.equal(feed.counts.pending, 2);
    assert.equal(notifs.totalCount, feed.counts.pending, 'Sidebar notification count must match /api/inbox/feed pending count');
    assert.ok(!feed.items.some((i) => i.title.includes('windows 虚拟机控制台')));
    assert.ok(!feed.items.some((i) => i.title.includes('模型网关空回复')));
    assert.ok(!feed.items.some((i) => i.kind === 'briefing'));
    assert.ok(feed.items.some((i) => i.key === `proposal:${chatProp.id}`));
    assert.equal(feed.counts.briefing, 0);
    assert.equal(feed.overview.latestBriefing, null);
    assert.equal(feed.overview.briefingsEnabled, false);
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 8. DND Semantics: silent individual recording during DND & independent wake-up release (no giant bundle)
// =============================================================================

test('DND Semantics: mutes realtime push while recording separate deduped inbox items, wake-up never creates dnd_wakeup_flush bundle', async () => {
  const h = createTempHarness('kuro-inbox-dnd-');
  try {
    const { db } = h;
    createConcern(db, {
      title: '基础设施与账号安全',
      criteria: '关注反代 502、节点离线与 Google 安全提醒',
      sources: ['infra', 'gmail'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
      cooldownMinutes: 30,
    });

    // During DND: 01:10 & 01:15 & 01:20 & 01:25 Asia/Shanghai
    const t1 = new Date('2026-12-06T17:10:00.000Z');
    const t2 = new Date('2026-12-06T17:15:00.000Z');
    const t3 = new Date('2026-12-06T17:20:00.000Z');
    const t4 = new Date('2026-12-06T17:25:00.000Z');

    // Two identical kuro.lab.example.com HTTP 502 alerts (same target+error -> deduped to 1 item with count=2)
    const e1 = await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_kuro_1',
      title: 'kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      dedupeKey: 'sec:kuro_502_1',
      meta: { severity: 'danger', host: 'kuro.lab.example.com' },
      nowDate: t1,
      skipLlm: true,
    });
    const e2 = await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_kuro_2',
      title: 'kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502 · kuro.lab.example.com',
      dedupeKey: 'sec:kuro_502_2',
      meta: { severity: 'danger', host: 'kuro.lab.example.com' },
      nowDate: t2,
      skipLlm: true,
    });
    // Unrelated infra alert: nas.example.com offline
    const e3 = await enqueueProactiveEvent(db, {
      source: 'infra',
      entityId: 'sec_nas_1',
      title: 'nas.example.com 节点离线',
      summary: '[pve/danger] nas.example.com 节点离线',
      dedupeKey: 'sec:nas_offline_1',
      meta: { severity: 'danger', offline: true, host: 'nas.example.com' },
      nowDate: t3,
      skipLlm: true,
    });
    // Unrelated security email
    const e4 = await enqueueProactiveEvent(db, {
      source: 'gmail',
      entityId: 'gm_sec_night_1',
      title: 'Google 账号安全提醒：检测到新设备登录',
      summary: '收到来自 Google 的安全提醒（主题：Security alert）。详情：New sign-in on Linux in Tokyo。',
      dedupeKey: 'gmail:gm_sec_night_1',
      meta: {
        gmailMessageId: 'gm_sec_night_1',
        from: 'Google <no-reply@accounts.google.com>',
        subject: 'Security alert',
        snippet: 'New sign-in on Linux in Tokyo',
        receivedAt: t4.toISOString(),
      },
      nowDate: t4,
      skipLlm: true,
    });

    // All 4 must be muted during DND (no realtime push message)
    for (const ev of [e1, e2, e3, e4]) {
      assert.equal(ev.event.status, 'deferred_dnd');
      assert.equal(ev.message, null, 'DND must mute realtime push');
    }

    // Even during DND, inbox feed already shows 3 independent, cleanly deduped items
    const feedDuringDnd = buildUnifiedInboxFeed(db, { includeResolved: false });
    assert.equal(feedDuringDnd.counts.pending, 3);
    const kuroItem = feedDuringDnd.items.find((i) => i.title.includes('kuro.lab.example.com'));
    assert.ok(kuroItem);
    assert.equal(kuroItem.count, 2);
    assert.ok(!kuroItem.title.includes('· kuro.lab.example.com'));

    // After DND ends (08:10 Asia/Shanghai), runProactiveTick releases them individually WITHOUT creating dnd_wakeup_flush!
    const morning = new Date('2026-12-07T00:10:00.000Z');
    const tickRes = await runProactiveTick(db, {
      nowDate: morning,
      gmailCaller: async () => ({ ok: true, data: { messages: [] } }),
    });
    assert.ok(tickRes.actions.includes('dnd_flushed:4'));

    const inboxMsgs = db.db
      .prepare('SELECT meta_json FROM agent_chat_messages WHERE room_id = ?')
      .all(ASSISTANT_INBOX_ROOM_ID)
      .map((r) => JSON.parse(r.meta_json || '{}'));
    assert.ok(
      inboxMsgs.every((m) => m.kind !== 'dnd_wakeup_flush' && m.dotReport?.kind !== 'dnd_wakeup_flush'),
      'DND wake-up must NEVER create a giant dnd_wakeup_flush bundle'
    );
    assert.equal(inboxMsgs.length, 3, 'Should emit 3 separate issue-level alerts, not 1 giant bundle');

    const feedAfterWakeup = buildUnifiedInboxFeed(db, { includeResolved: false });
    assert.equal(feedAfterWakeup.counts.pending, 3, 'No duplicate items after wake-up release');
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 9. Strict Email Filtering, Rich Chinese Explanation, and Email Actions (mark_read / ignore_delete / open-chat)
// =============================================================================

test('Gmail Noise Filter, Narrative Explanation & Email Actions (mark_read, ignore_delete with anti-rescan, open-chat)', async () => {
  const remoteCalls = [];
  const sampleMessages = [
    // Noise 1: freeCodeCamp newsletter -> MUST be filtered out silently
    {
      id: 'gm_noise_fcc',
      uid: 501,
      from: 'Quincy Larson <quincy@freecodecamp.org>',
      subject: 'Learn Python and System Design this week [freeCodeCamp Weekly]',
      snippet: 'Here are 5 free courses for you. Click here to unsubscribe.',
      date: '2026-12-06T03:00:00.000Z',
    },
    // Noise 2: Marketing promo -> MUST be filtered out silently
    {
      id: 'gm_noise_promo',
      uid: 502,
      from: 'Deals <promo@shop.example.com>',
      subject: '限时优惠券 50% OFF 营销推广',
      snippet: '限时促销活动，不想接收可随时退订。',
      date: '2026-12-06T03:05:00.000Z',
    },
    // Noise 3: Routine non-failure GitHub notification -> MUST be filtered out silently
    {
      id: 'gm_noise_gh_ok',
      uid: 503,
      from: '"jackhe-bot" <notifications@github.com>',
      subject: '[jackhe-bot/kuro-hub] Merged PR #42: update docs',
      snippet: 'Merged #42 into main. All checks passed.',
      date: '2026-12-06T03:10:00.000Z',
    },
    // Important 1: GitHub Actions CI failure -> MUST enter with clear Chinese title & explanation
    {
      id: 'gm_ci_fail_1',
      uid: 504,
      from: '"jackhe-bot" <notifications@github.com>',
      subject: '[jackhe-bot/kuro-hub] Run failed: Tests - main (2308e58)',
      snippet: 'Job node-test failed on step Run unit tests with exit code 1.',
      date: '2026-12-06T03:15:00.000Z',
    },
    // Important 2: Google Security Alert -> MUST enter with clear Chinese title & explanation
    {
      id: 'gm_google_sec_1',
      uid: 505,
      from: 'Google <no-reply@accounts.google.com>',
      subject: 'Security alert',
      snippet: 'New sign-in to your Google Account on Linux Chrome in Singapore.',
      date: '2026-12-06T03:20:00.000Z',
    },
  ];

  const mockGmailCaller = async (_db, { tool, arguments: args }) => {
    remoteCalls.push({ tool, args });
    if (tool === 'gmail_search') {
      return { ok: true, data: { messages: sampleMessages } };
    }
    return { ok: true, data: { synced: true, tool, args } };
  };

  const h = createTempHarness('kuro-inbox-gmail-', {
    gmailCaller: mockGmailCaller,
  });

  try {
    const { db } = h;
    const scan1 = await runProactiveScan(db, {
      sources: ['gmail'],
      manual: true,
      gmailCaller: mockGmailCaller,
      nowDate: new Date('2026-12-06T04:00:00.000Z'), // 12:00 Shanghai
    });

    assert.equal(scan1.sourceStatus.gmail.ok, true);
    assert.equal(scan1.sourceStatus.gmail.filteredNoiseCount, 3, 'All 3 noise emails must be silently filtered');
    assert.equal(scan1.sourceStatus.gmail.processedCount, 2, 'Only the 2 high-signal emails should be processed');

    const port = await h.listen();
    const feedRes = await sendHttp(port, { method: 'GET', path: '/api/inbox/feed' });
    assert.equal(feedRes.status, 200);
    const gmailItems = feedRes.json.items.filter((i) => i.source === 'gmail');
    assert.equal(gmailItems.length, 2);

    const ciItem = gmailItems.find((i) => i.gmailMessageId === 'gm_ci_fail_1');
    const secItem = gmailItems.find((i) => i.gmailMessageId === 'gm_google_sec_1');
    assert.ok(ciItem && secItem);

    // Must explain "what happened" in Chinese & NEVER output bare sender addresses as title
    assert.ok(ciItem.title.includes('GitHub Actions 构建失败'));
    assert.ok(ciItem.title.includes('Tests - main (2308e58)'));
    assert.ok(!ciItem.title.includes('notifications@github.com'));
    assert.ok(ciItem.summary.includes('jackhe-bot/kuro-hub') && ciItem.summary.includes('失败'));

    assert.ok(secItem.title.includes('Google 账号安全提醒'));
    assert.ok(!secItem.title.includes('no-reply@accounts.google.com'));
    assert.ok(secItem.summary.includes('Google') && secItem.summary.includes('Singapore'));

    // Action 1: open-chat on Google Security Alert -> full email context in new Chief Assistant room
    const openChatRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(secItem.key)}/open-chat`,
      body: {},
    });
    assert.equal(openChatRes.status, 200);
    assert.equal(openChatRes.json.ok, true);
    assert.ok(openChatRes.json.roomId.startsWith('room-chief-s-'));
    assert.equal(openChatRes.json.itemStatus, 'in_progress');
    const openMsg = db.db
      .prepare('SELECT content FROM agent_chat_messages WHERE room_id = ? ORDER BY created_at ASC LIMIT 1')
      .get(openChatRes.json.roomId);
    assert.ok(openMsg.content.includes('邮件主题'));
    assert.ok(openMsg.content.includes('发件人'));
    assert.ok(openMsg.content.includes('接收时间'));
    assert.ok(openMsg.content.includes('发生了什么'));
    assert.ok(openMsg.content.includes('Singapore'));

    // Action 2: mark_read on Google Security Alert (graceful degradation when remote write tool not declared)
    const markReadRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(secItem.key)}/action`,
      body: { action: 'mark_read' },
    });
    assert.equal(markReadRes.status, 200);
    assert.equal(markReadRes.json.ok, true);
    assert.equal(markReadRes.json.canonicalAction, 'mark_read');
    assert.equal(markReadRes.json.gmailSync.attempted, false);
    assert.equal(markReadRes.json.gmailSync.degraded, true);
    assert.equal(markReadRes.json.gmailSync.messageId, 'gm_google_sec_1');
    // Should also archive the opened tracking room!
    assert.ok(markReadRes.json.archivedRoomIds.includes(openChatRes.json.roomId));

    // Action 3: ignore_delete on CI failure email -> removed from queue + permanently suppressed from re-scan
    const ignoreRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(ciItem.key)}/action`,
      body: { action: 'ignore_delete' },
    });
    assert.equal(ignoreRes.status, 200);
    assert.equal(ignoreRes.json.ok, true);
    assert.equal(ignoreRes.json.canonicalAction, 'ignore_delete');
    assert.equal(ignoreRes.json.deletedFromQueue, true);
    assert.equal(ignoreRes.json.suppressedFutureScan, true);
    assert.equal(ignoreRes.json.gmailSync.degraded, true);
    assert.equal(ignoreRes.json.counts.pending, 0);

    // Reset lastGmailSeenUid to 0 and re-run scan -> ignored email MUST NOT be re-imported!
    const scan2 = await runProactiveScan(db, {
      sources: ['gmail'],
      manual: true,
      gmailCaller: async () => ({
        ok: true,
        data: {
          messages: [
            {
              id: 'gm_ci_fail_1',
              uid: 600,
              from: '"jackhe-bot" <notifications@github.com>',
              subject: '[jackhe-bot/kuro-hub] Run failed: Tests - main (2308e58)',
              snippet: 'Job node-test failed on step Run unit tests with exit code 1.',
              date: '2026-12-06T03:15:00.000Z',
            },
          ],
        },
      }),
      nowDate: new Date('2026-12-06T05:00:00.000Z'),
    });
    assert.equal(scan2.sourceStatus.gmail.skippedIgnoredCount, 1);
    assert.equal(scan2.sourceStatus.gmail.processedCount, 0);
    assert.equal(buildUnifiedInboxFeed(db, { includeResolved: false }).counts.pending, 0);

    // Also verify remote Gmail sync when capabilities ARE explicitly declared (success & graceful 403 degradation)
    await runProactiveScan(db, {
      sources: ['gmail'],
      manual: true,
      gmailCaller: async () => ({
        ok: true,
        data: {
          messages: [
            {
              id: 'gm_cap_read_1',
              uid: 701,
              from: 'billing@cloudflare.com',
              subject: 'Cloudflare 域名续费账单通知',
              snippet: 'lab.example.com 将于 3 天后自动续费 $10.44',
              date: '2026-12-06T06:00:00.000Z',
            },
            {
              id: 'gm_cap_trash_1',
              uid: 702,
              from: 'billing@cloudflare.com',
              subject: 'Cloudflare 备用域名续费账单通知',
              snippet: 'demo.lab.example.com 将于 5 天后自动续费 $10.44',
              date: '2026-12-06T06:05:00.000Z',
            },
          ],
        },
      }),
      nowDate: new Date('2026-12-06T06:10:00.000Z'),
    });
    const capFeed = buildUnifiedInboxFeed(db, { includeResolved: false });
    const capReadItem = capFeed.items.find((i) => i.gmailMessageId === 'gm_cap_read_1');
    const capTrashItem = capFeed.items.find((i) => i.gmailMessageId === 'gm_cap_trash_1');
    assert.ok(capReadItem && capTrashItem);

    const syncedRead = await applyInboxItemAction(
      db,
      { key: capReadItem.key, action: 'mark_read' },
      {
        gmailCaller: async (_db, { tool, arguments: args }) => {
          assert.equal(tool, 'gmail_mark_read_custom');
          assert.equal(args.messageId, 'gm_cap_read_1');
          return { ok: true, data: { updated: true } };
        },
        gmailCapabilities: { markReadTool: 'gmail_mark_read_custom' },
      }
    );
    assert.equal(syncedRead.ok, true);
    assert.equal(syncedRead.gmailSync.attempted, true);
    assert.equal(syncedRead.gmailSync.ok, true);

    const degradedTrash = await applyInboxItemAction(
      db,
      { key: capTrashItem.key, action: 'trash' },
      {
        gmailCaller: async () => ({ ok: false, error: '403 Insufficient OAuth scope (readonly)' }),
        gmailCapabilities: { trashTool: 'gmail_trash_custom' },
      }
    );
    assert.equal(degradedTrash.ok, true, 'Local ignore_delete must still succeed on Gmail 403');
    assert.equal(degradedTrash.canonicalAction, 'ignore_delete');
    assert.equal(degradedTrash.deletedFromQueue, true);
    assert.equal(degradedTrash.gmailSync.attempted, true);
    assert.equal(degradedTrash.gmailSync.ok, false);
    assert.equal(degradedTrash.gmailSync.degraded, true);
    assert.ok(degradedTrash.gmailSync.reason.includes('403'));
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 10. Closed-Loop Task Tracking State Machine: Fork -> in_progress + Todo -> 409 Busy Gate -> Done + Auto-Archive
// =============================================================================

test('Closed-Loop Inbox Task Workflow: handle -> in_progress + Chief room + todo, blocks done while busy (409), auto-archives on done', async () => {
  const h = createTempHarness('kuro-inbox-task-loop-');
  try {
    const { db } = h;
    const loop = createOpenLoop(db, {
      title: '排查 openlucky 反代 502 根因',
      detail: 'kuro.lab.example.com 持续出现 502',
      priority: 'high',
    });
    const itemKey = `loop:${loop.id}`;
    const port = await h.listen();

    // 1. Click "处理" (POST /api/inbox/items/:id/fork)
    const startRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/fork`,
      body: {},
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.json.ok, true);
    assert.equal(startRes.json.reused, false);
    assert.equal(startRes.json.itemStatus, 'in_progress');
    assert.equal(startRes.json.taskState, 'in_progress');
    assert.ok(startRes.json.roomId.startsWith('room-chief-s-'));
    assert.ok(startRes.json.todoId);

    const { roomId, todoId } = startRes.json;

    // Verify room created as inbox-bound tracking session with origin='inbox_task' & unarchived
    const roomRow = db.db
      .prepare('SELECT id, kind, origin, parent_room_id, session_group_id, archived FROM agent_chat_rooms WHERE id = ?')
      .get(roomId);
    assert.equal(roomRow.kind, 'assistant');
    assert.equal(roomRow.origin, 'inbox_task');
    assert.equal(roomRow.session_group_id, ASSISTANT_INBOX_ROOM_ID);
    assert.equal(roomRow.parent_room_id, ASSISTANT_INBOX_ROOM_ID);
    assert.equal(Number(roomRow.archived), 0);

    // Verify todo created in agent_chat_todos with status='in_progress'
    const todoRow = db.db
      .prepare('SELECT id, room_id, title, status FROM agent_chat_todos WHERE id = ?')
      .get(todoId);
    assert.equal(todoRow.room_id, roomId);
    assert.equal(todoRow.status, 'in_progress');
    assert.equal(todoRow.title, '排查 openlucky 反代 502 根因');

    // Clicking "处理" again reuses the existing unarchived session & todo
    const reuseRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/fork`,
      body: {},
    });
    assert.equal(reuseRes.status, 200);
    assert.equal(reuseRes.json.reused, true);
    assert.equal(reuseRes.json.roomId, roomId);
    assert.equal(reuseRes.json.todoId, todoId);

    // Feed shows status='in_progress', taskState='in_progress', visible in pending queue, counts.inProgress === 1
    const feedInProgress = buildUnifiedInboxFeed(db, { includeResolved: false });
    const trackedItem = feedInProgress.items.find((i) => i.key === itemKey);
    assert.ok(trackedItem);
    assert.equal(trackedItem.status, 'in_progress');
    assert.equal(trackedItem.taskState, 'in_progress');
    assert.equal(trackedItem.linkedRoomId, roomId);
    assert.equal(trackedItem.linkedTodoId, todoId);
    assert.equal(trackedItem.canComplete, true);
    assert.equal(feedInProgress.counts.inProgress, 1);

    // 2. Simulate running agent message in the tracking session -> completion MUST be blocked with 409!
    const ts = new Date().toISOString();
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (
          'msg_busy_1', ?, 'agent', 'chief', '小黑', 'chief', 1,
          '正在排查中...', 'running', '', 'null', '', '',
          '', 0, '', '[]', 'null', 'null',
          'null', '{}', ?, ?
        )`
      )
      .run(roomId, ts, ts);

    const busyState = getLinkedSessionTaskState(db, roomId);
    assert.equal(busyState.isBusy, true);
    assert.equal(busyState.runningMsgCount, 1);
    assert.equal(busyState.canComplete, false);
    assert.ok(busyState.blockReason.length > 0);

    const feedBusy = buildUnifiedInboxFeed(db, { includeResolved: false });
    const busyItem = feedBusy.items.find((i) => i.key === itemKey);
    assert.equal(busyItem.canComplete, false);
    assert.equal(busyItem.linkedSession.isBusy, true);
    assert.ok(busyItem.completeBlockReason.length > 0);

    const blockedDone = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/action`,
      body: { action: 'done' },
    });
    assert.equal(blockedDone.status, 409, 'Done MUST be blocked with 409 while linked session has running message');
    assert.equal(blockedDone.json.ok, false);

    // Helper checkCanCompleteTodo & completeInboxTaskByTodo enforce the exact same gate
    const checkBusy = checkCanCompleteTodo(db, roomId, todoId);
    assert.equal(checkBusy.canComplete, false);
    assert.equal(checkBusy.isBusy, true);
    assert.throws(() => completeInboxTaskByTodo(db, roomId, todoId), (err) => err.statusCode === 409);

    // 3. Complete message, but spawn a running child subagent -> STILL blocked with 409!
    db.db.prepare("UPDATE agent_chat_messages SET status = 'completed' WHERE id = 'msg_busy_1'").run();
    const subRoomId = 'room-sub-linked-1';
    db.db
      .prepare(
        `INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          kind, origin, parent_room_id, archived, subagent_state, created_at, updated_at
        ) VALUES (?, '日志排查子代理', '', 'researcher', '["researcher"]', 'subagent', 'subagent', ?, 0, 'running', ?, ?)`
      )
      .run(subRoomId, roomId, ts, ts);

    const busySubState = getLinkedSessionTaskState(db, roomId);
    assert.equal(busySubState.isBusy, true);
    assert.equal(busySubState.runningSubagentCount, 1);

    const blockedBySub = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/action`,
      body: { action: 'done' },
    });
    assert.equal(blockedBySub.status, 409, 'Done MUST be blocked with 409 while child subagent is running');

    // 4. Mark child subagent completed -> now done succeeds AND auto-archives both tracking room & child subagent!
    db.db
      .prepare("UPDATE agent_chat_rooms SET subagent_state = 'completed' WHERE id = ?")
      .run(subRoomId);

    const doneRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/action`,
      body: { action: 'done' },
    });
    assert.equal(doneRes.status, 200);
    assert.equal(doneRes.json.ok, true);
    assert.ok(doneRes.json.archivedRoomIds.includes(roomId));
    assert.ok(doneRes.json.archivedRoomIds.includes(subRoomId));

    // Verify DB: todo is done, tracking room & child subagent are archived (archived=1, settled=0)
    const doneTodo = db.db.prepare('SELECT status FROM agent_chat_todos WHERE id = ?').get(todoId);
    assert.equal(doneTodo.status, 'done');
    const archivedMain = db.db
      .prepare('SELECT archived, settled FROM agent_chat_rooms WHERE id = ?')
      .get(roomId);
    assert.equal(Number(archivedMain.archived), 1);
    assert.equal(Number(archivedMain.settled), 0);
    const archivedSub = db.db
      .prepare('SELECT archived, settled FROM agent_chat_rooms WHERE id = ?')
      .get(subRoomId);
    assert.equal(Number(archivedSub.archived), 1);
    assert.equal(Number(archivedSub.settled), 0);

    // 5. Also verify completeInboxTaskByTodo directly on a second item (for agent-chat.mjs todo PATCH hook)
    const loop2 = createOpenLoop(db, { title: '验证 Todo 侧边栏联动归档', priority: 'high' });
    const key2 = `loop:${loop2.id}`;
    const start2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(key2)}/fork`,
      body: {},
    });
    assert.equal(start2.status, 200);
    const todoCompleteRes = completeInboxTaskByTodo(db, start2.json.roomId, start2.json.todoId);
    assert.equal(todoCompleteRes.ok, true);
    assert.ok(todoCompleteRes.linkedItemKeys.includes(key2));
    assert.ok(todoCompleteRes.archivedRoomIds.includes(start2.json.roomId));
    const room2Row = db.db
      .prepare('SELECT archived FROM agent_chat_rooms WHERE id = ?')
      .get(start2.json.roomId);
    assert.equal(Number(room2Row.archived), 1);
    const feedFinal = buildUnifiedInboxFeed(db, { includeResolved: true });
    assert.equal(feedFinal.items.find((i) => i.key === key2)?.status, 'done');
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 11. 5-View Inbox Counts, Sorting Priority, and Persistent read / mark_unread (No 409 Gate)
// =============================================================================

test('Inbox Read/Unread Actions & 5-View Counts: read/mark_unread persist without changing status or hitting 409, counts & sorting are exact', async () => {
  const h = createTempHarness('kuro-inbox-read-state-');
  try {
    const { db } = h;

    // 1. Seed 2 Gmail items + 1 infra item + 2 open loops (one in_progress with busy session, one dismissed)
    db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, meta_json, created_at, processed_at
        ) VALUES
          ('aevt_mail_unread', 'gmail', 'gm_unread_1', 'gmail:gm_unread_1',
           'Cloudflare 域名续费提醒', 80, '[]', 'notified', '账单提醒', 'rule_heuristic',
           '{"gmailMessageId":"gm_unread_1","from":"billing@cloudflare.com","subject":"Domain Renewal"}',
           '2026-12-06T08:00:00.000Z', '2026-12-06T08:00:00.000Z'),
          ('aevt_mail_archived', 'gmail', 'gm_done_1', 'gmail:gm_done_1',
           'GitHub 安全密钥更新确认', 75, '[]', 'notified', '账号安全', 'rule_heuristic',
           '{"gmailMessageId":"gm_done_1","from":"noreply@github.com","subject":"SSH key added"}',
           '2026-12-06T07:00:00.000Z', '2026-12-06T07:00:00.000Z'),
          ('aevt_infra_read', 'infra', 'pve_temp_1', 'infra:pve_temp_1',
           '[pve/warn] pve-node1 NVMe 温度偏高 68C', 65, '[]', 'notified', '温度提醒', 'rule_heuristic',
           '{"host":"pve-node1"}',
           '2026-12-06T09:00:00.000Z', '2026-12-06T09:00:00.000Z')`
      )
      .run();

    const activeTaskLoop = createOpenLoop(db, {
      title: '跟进主路由内存泄漏排查',
      detail: '已转入小黑追踪',
      priority: 'high',
    });
    const dismissedLoop = createOpenLoop(db, {
      title: '过期的临时提醒（将被忽略）',
      detail: '不再需要',
      priority: 'normal',
    });

    const port = await h.listen();
    const initialFeed = buildUnifiedInboxFeed(db, { includeResolved: true });
    const mailUnreadItem = initialFeed.items.find((i) => i.gmailMessageId === 'gm_unread_1');
    const mailArchivedItem = initialFeed.items.find((i) => i.gmailMessageId === 'gm_done_1');
    const infraItem = initialFeed.items.find((i) => i.source === 'infra');
    const taskKey = `loop:${activeTaskLoop.id}`;
    const dismissedKey = `loop:${dismissedLoop.id}`;

    assert.ok(mailUnreadItem && mailArchivedItem && infraItem);
    assert.equal(mailUnreadItem.unread, true);
    assert.equal(infraItem.unread, true);

    // Put activeTaskLoop into in_progress with a BUSY running message in its linked Chief room
    const forkRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(taskKey)}/fork`,
      body: {},
    });
    assert.equal(forkRes.status, 200);
    const busyRoomId = forkRes.json.roomId;
    const nowTs = new Date().toISOString();
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (
          'msg_busy_read_test', ?, 'agent', 'chief', '小黑', 'chief', 1,
          '正在执行排查命令...', 'running', '', 'null', '', '',
          '', 0, '', '[]', 'null', 'null',
          'null', '{}', ?, ?
        )`
      )
      .run(busyRoomId, nowTs, nowTs);

    // Verify done is still blocked by 409 on the busy task
    const blockedDone = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(taskKey)}/action`,
      body: { action: 'done' },
    });
    assert.equal(blockedDone.status, 409);

    // 2. action: 'read' on the BUSY in_progress task MUST succeed (200), set unread=false, and keep status='in_progress'
    const readBusyRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(taskKey)}/action`,
      body: { action: 'read' },
    });
    assert.equal(readBusyRes.status, 200);
    assert.equal(readBusyRes.json.ok, true);
    assert.equal(readBusyRes.json.canonicalAction, 'read');
    assert.deepEqual(readBusyRes.json.archivedRoomIds, []);

    const afterReadBusyFeed = buildUnifiedInboxFeed(db, { includeResolved: true });
    const busyItemAfterRead = afterReadBusyFeed.items.find((i) => i.key === taskKey);
    assert.equal(busyItemAfterRead.status, 'in_progress', 'action:read must NOT archive or alter status');
    assert.equal(busyItemAfterRead.unread, false, 'action:read must set unread=false');
    assert.ok(busyItemAfterRead.readAt.length > 0);
    const busyTaskRow = db.db.prepare('SELECT status, meta_json FROM inbox_item_state WHERE item_key = ?').get(taskKey);
    assert.equal(busyTaskRow.status, 'in_progress');
    assert.equal(JSON.parse(busyTaskRow.meta_json).readState, 'read');

    // 3. action: 'read' on infraItem -> unread=false, status stays 'pending'
    const readInfraRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(infraItem.key)}/action`,
      body: { action: 'read' },
    });
    assert.equal(readInfraRes.status, 200);
    const feedAfterReadInfra = buildUnifiedInboxFeed(db, { includeResolved: true });
    const infraAfterRead = feedAfterReadInfra.items.find((i) => i.key === infraItem.key);
    assert.equal(infraAfterRead.status, 'pending');
    assert.equal(infraAfterRead.unread, false);

    // 4. action: 'mark_unread' on infraItem -> restores unread=true, status stays 'pending'
    const markUnreadRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(infraItem.key)}/action`,
      body: { action: 'mark_unread' },
    });
    assert.equal(markUnreadRes.status, 200);
    assert.equal(markUnreadRes.json.canonicalAction, 'unread');
    const feedAfterUnread = buildUnifiedInboxFeed(db, { includeResolved: true });
    const infraAfterUnread = feedAfterUnread.items.find((i) => i.key === infraItem.key);
    assert.equal(infraAfterUnread.status, 'pending');
    assert.equal(infraAfterUnread.unread, true);
    const infraNotifState = db.db
      .prepare('SELECT read_at FROM assistant_notification_state WHERE item_key = ?')
      .get(infraItem.key);
    assert.equal(infraNotifState.read_at, '');

    // Mark infraItem read again to test full 5-view counts & sorting
    await applyInboxItemAction(db, { key: infraItem.key, action: 'read' });
    // Archive mailArchivedItem (status='done') & dismiss dismissedLoop (status='dismissed')
    await applyInboxItemAction(db, { key: mailArchivedItem.key, action: 'done' });
    await applyInboxItemAction(db, { key: dismissedKey, action: 'dismissed' });

    const finalFeed = buildUnifiedInboxFeed(db, { includeResolved: true });
    const { counts, items } = finalFeed;

    // Dataset breakdown (5 canonical items):
    // - mailUnreadItem: source=gmail, status=pending, unread=true
    // - activeTaskLoop: source=manual, status=in_progress, unread=false
    // - infraItem: source=infra, status=pending, unread=false
    // - mailArchivedItem: source=gmail, status=done, unread=false
    // - dismissedLoop: source=manual, status=dismissed, unread=false
    assert.equal(counts.all, 5);
    assert.equal(counts.inboxAll, 3, 'inboxAll counts only active items (excludes done & dismissed)');
    assert.equal(counts.unread, 1, 'unread counts only active unread items');
    assert.equal(counts.mail, 1, 'mail counts only active gmail/mail items (excludes done & dismissed)');
    assert.equal(counts.inProgress, 1);
    assert.equal(counts.archived, 1, 'archived counts only status === done (excludes dismissed)');
    assert.equal(counts.pending, 3, 'legacy pending counts pending + in_progress');
    assert.equal(counts.done, 2, 'legacy done retains done + dismissed compatibility');

    // Verify archived & dismissed items always have unread === false
    assert.equal(items.find((i) => i.key === mailArchivedItem.key)?.unread, false);
    assert.equal(items.find((i) => i.key === dismissedKey)?.unread, false);

    // Verify sorting tiers: unread/in_progress (0) > read pending (1) > archived done (2) > dismissed (3)
    const idxMailUnread = items.findIndex((i) => i.key === mailUnreadItem.key);
    const idxTask = items.findIndex((i) => i.key === taskKey);
    const idxInfraRead = items.findIndex((i) => i.key === infraItem.key);
    const idxArchived = items.findIndex((i) => i.key === mailArchivedItem.key);
    const idxDismissed = items.findIndex((i) => i.key === dismissedKey);

    assert.ok(idxMailUnread < idxInfraRead, 'Unread item must sort before read pending item');
    assert.ok(idxTask < idxInfraRead, 'in_progress task must sort before read pending item');
    assert.ok(idxInfraRead < idxArchived, 'Read pending item must sort before archived(done) item');
    assert.ok(idxArchived < idxDismissed, 'Archived(done) item must sort before dismissed item');
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 12. Scenario-Aware Next-Step Suggestions Engine (Rule Fallback + AI Sanitizer + Feed)
// =============================================================================

test('Next-Step Suggestions: CI failure, security, billing, human mail, infra, proposal, and open_loop match scenarios strictly', () => {
  const forbiddenReplyRe = /草拟回复|起草.*回复|回复邮件|回信/;
  const validModes = new Set(['task', 'ask']);
  const validIcons = new Set(['wrench', 'search', 'shield', 'refresh', 'mail', 'credit-card', 'sparkles', 'check']);

  const assertCommonShape = (actions, expectedCategory, { forbidReply = true } = {}) => {
    assert.ok(Array.isArray(actions) && actions.length >= 2 && actions.length <= 3);
    for (const a of actions) {
      assert.ok(typeof a.id === 'string' && a.id.length > 0);
      assert.ok(validModes.has(a.mode), `Invalid mode: ${a.mode}`);
      assert.equal(a.category, expectedCategory);
      assert.ok(validIcons.has(a.icon), `Invalid icon: ${a.icon}`);
      assert.ok(a.title.length >= 2 && a.title.length <= 16, `Title too long (${a.title.length}): ${a.title}`);
      assert.ok(a.reason.length >= 2 && a.reason.length <= 45, `Reason too long (${a.reason.length}): ${a.reason}`);
      assert.ok(typeof a.prompt === 'string' && a.prompt.length >= 10);
      assert.ok(a.source === 'rule' || a.source === 'ai');
      if (forbidReply) {
        assert.ok(!forbiddenReplyRe.test(`${a.title} ${a.reason} ${a.prompt}`), `Forbidden reply action leaked: ${a.title}`);
        assert.notEqual(a.icon, 'mail');
      }
    }
  };

  // 1. GitHub Actions CI failure
  const ciActions = buildNextStepSuggestions({
    source: 'gmail',
    from: '"jackhe-bot" <notifications@github.com>',
    subject: '[jackhe-bot/kuro-hub] Run failed: Tests - main (61cff77)',
    snippet: 'Job unit-tests failed on step Run tests with exit code 1.',
  });
  assertCommonShape(ciActions, 'ci_failure', { forbidReply: true });
  assert.equal(ciActions.length, 3);
  assert.equal(ciActions[0].id, 'fix_ci');
  assert.equal(ciActions[0].mode, 'task');
  assert.equal(ciActions[0].icon, 'wrench');
  assert.equal(ciActions[0].title, '排查并修复 CI 失败');
  assert.ok(ciActions[0].reason.includes('jackhe-bot/kuro-hub'));
  assert.ok(ciActions[0].reason.includes('61cff77'));
  assert.ok(ciActions[0].prompt.includes('jackhe-bot/kuro-hub'));
  assert.ok(ciActions[0].prompt.includes('Tests'));
  assert.ok(ciActions[0].prompt.includes('main'));
  assert.ok(ciActions[0].prompt.includes('61cff77'));
  assert.equal(ciActions[1].mode, 'ask');
  assert.equal(ciActions[1].icon, 'search');
  assert.equal(ciActions[1].title, '快速定位失败根因');
  assert.equal(ciActions[2].mode, 'task');
  assert.equal(ciActions[2].icon, 'refresh');
  assert.equal(ciActions[2].title, '评估偶发抖动并重跑');

  // 2. Security alert
  const secActions = buildNextStepSuggestions({
    source: 'gmail',
    from: 'Google <no-reply@accounts.google.com>',
    subject: 'Security alert',
    snippet: 'New sign-in to your Google Account on Linux Chrome in Tokyo.',
  });
  assertCommonShape(secActions, 'security_alert', { forbidReply: true });
  assert.deepEqual(
    secActions.map((a) => [a.mode, a.icon, a.title]),
    [
      ['task', 'shield', '核查登录与安全风险'],
      ['task', 'wrench', '排查异常授权与凭据'],
      ['ask', 'search', '评估风险等级与处置'],
    ]
  );

  // 3. Billing / renewal
  const billActions = buildNextStepSuggestions({
    source: 'gmail',
    from: 'billing@cloudflare.com',
    subject: 'Cloudflare Domain Renewal Invoice',
    snippet: 'lab.example.com will auto-renew in 3 days for $10.44.',
  });
  assertCommonShape(billActions, 'billing_renewal', { forbidReply: true });
  assert.deepEqual(
    billActions.map((a) => [a.mode, a.icon, a.title]),
    [
      ['task', 'credit-card', '核对账单与扣款明细'],
      ['task', 'wrench', '评估续费或调整套餐'],
      ['ask', 'search', '提炼到期日与金额要点'],
    ]
  );

  // 4. Real human email (MUST include reply option & distinguish ask vs task)
  const humanActions = buildNextStepSuggestions({
    source: 'gmail',
    from: '张明 <zhangming@partner.cn>',
    subject: '下周三联调方案确认',
    snippet: 'Hi 杰，麻烦确认一下下周三下午联调的具体接口字段。',
  });
  assertCommonShape(humanActions, 'human_email', { forbidReply: false });
  assert.deepEqual(
    humanActions.map((a) => [a.mode, a.icon, a.title]),
    [
      ['ask', 'search', '提炼核心诉求与待办'],
      ['task', 'mail', '起草并推进邮件回复'],
      ['task', 'check', '拆解为跟进任务处理'],
    ]
  );
  assert.ok(humanActions[1].prompt.includes('zhangming@partner.cn'));

  // 5. Automated general mail (must NOT suggest reply)
  const generalMailActions = buildNextStepSuggestions({
    source: 'gmail',
    from: 'no-reply@vercel.com',
    subject: 'Project kuro-web settings updated',
    snippet: 'Environment variable configuration was changed.',
  });
  assertCommonShape(generalMailActions, 'general_mail', { forbidReply: true });
  assert.deepEqual(
    generalMailActions.map((a) => [a.mode, a.icon, a.title]),
    [
      ['ask', 'search', '快速解读影响范围'],
      ['task', 'wrench', '创建任务跟进处理'],
    ]
  );

  // 6. Infra alert (carries host + HTTP status code)
  const infraActions = buildNextStepSuggestions({
    source: 'infra',
    title: 'kuro.lab.example.com 反代访问异常（HTTP 502）',
    summary: '[openlucky/danger] kuro.lab.example.com 反代访问异常 HTTP 502',
    meta: { host: 'kuro.lab.example.com', severity: 'danger' },
  });
  assertCommonShape(infraActions, 'infra_alert', { forbidReply: true });
  assert.deepEqual(
    infraActions.map((a) => [a.mode, a.icon, a.title]),
    [
      ['task', 'wrench', '排查异常根因与上游状态'],
      ['ask', 'search', '检查当前是否已恢复'],
      ['task', 'shield', '评估防复发与规则优化'],
    ]
  );
  assert.ok(infraActions[0].reason.includes('kuro.lab.example.com'));
  assert.ok(infraActions[0].reason.includes('HTTP 502'));

  // 7. Proposal & Open Loop
  const propActions = buildNextStepSuggestions({
    kind: 'proposal',
    proposalId: 'prop_1',
    title: '新增 Cloudflare 续费关注项',
    summary: '建议长期监控域名续费通知',
  });
  assertCommonShape(propActions, 'proposal', { forbidReply: true });
  assert.deepEqual(
    propActions.map((a) => [a.mode, a.icon, a.title]),
    [
      ['ask', 'search', '评估方案风险与收益'],
      ['task', 'sparkles', '在独立会话中细化方案'],
    ]
  );

  const loopActions = buildNextStepSuggestions({
    kind: 'open_loop',
    openLoopId: 'loop_1',
    title: '确认 NAS 每周快照校验策略',
    summary: '检查快照保留天数与校验脚本',
  });
  assertCommonShape(loopActions, 'open_loop', { forbidReply: true });
  assert.deepEqual(
    loopActions.map((a) => [a.mode, a.icon, a.title]),
    [
      ['task', 'check', '推进并落地该事项'],
      ['ask', 'search', '梳理背景与最小行动步'],
    ]
  );
});

test('Next-Step Suggestions: AI persistence, sanitizer guardrails, invalid JSON fallback, and historical feed hydration', async () => {
  const h = createTempHarness('kuro-inbox-next-actions-');
  try {
    const { db } = h;

    // 1. Direct sanitizer checks: valid AI kept, forbidden reply on CI rejected, invalid JSON falls back
    const ciFallback = buildNextStepSuggestions({
      source: 'gmail',
      from: '"jackhe-bot" <notifications@github.com>',
      subject: '[jackhe-bot/kuro-hub] Run failed: Tests - main (61cff77)',
    });

    const validAi = sanitizeNextStepSuggestions(
      [
        {
          id: 'inspect_test_log',
          mode: 'task',
          category: 'ci_failure',
          icon: 'wrench',
          title: '拉取 Tests 日志并修复',
          reason: '查看 jackhe-bot/kuro-hub (61cff77) 失败用例并修代码',
          prompt: '请检查 jackhe-bot/kuro-hub 在 main 分支提交 61cff77 的 Tests 失败日志并修复回归。',
          source: 'ai',
        },
        {
          id: 'quick_impact',
          mode: 'ask',
          category: 'ci_failure',
          icon: 'search',
          title: '评估主分支阻断范围',
          reason: '判断 61cff77 是否影响发布流水线与现网',
          prompt: '请快速分析 jackhe-bot/kuro-hub (61cff77) Tests 失败对 main 分支的影响范围。',
          source: 'ai',
        },
      ],
      ciFallback
    );
    assert.equal(validAi.length, 2);
    assert.equal(validAi[0].id, 'inspect_test_log');
    assert.equal(validAi[0].source, 'ai');
    assert.equal(validAi[1].mode, 'ask');

    // AI hallucinating a "草拟回复" action for automated CI email -> stripped, drops below 2 valid items -> falls back cleanly
    const replyHallucination = sanitizeNextStepSuggestions(
      [
        {
          id: 'reply_github',
          mode: 'task',
          category: 'human_email',
          icon: 'mail',
          title: '草拟邮件回复通知',
          reason: '给 notifications@github.com 起草回复邮件',
          prompt: '请帮我给 GitHub 起草一封回复邮件说明情况。',
        },
        {
          id: 'only_one_ok',
          mode: 'ask',
          category: 'ci_failure',
          icon: 'search',
          title: '查看报错原因',
          reason: '快速确认 Tests (61cff77) 失败点',
          prompt: '请帮我查看 Tests (61cff77) 的失败原因。',
        },
      ],
      ciFallback
    );
    assert.deepEqual(replyHallucination, ciFallback);

    // Corrupted / invalid JSON or bad mode -> seamless fallback
    assert.deepEqual(sanitizeNextStepSuggestions('not valid json {{{', ciFallback), ciFallback);
    assert.deepEqual(
      sanitizeNextStepSuggestions([{ id: 'bad', mode: 'delete_all', title: '无效模式', reason: 'r', prompt: 'long enough prompt' }], ciFallback),
      ciFallback
    );

    // 2. generateNextStepSuggestionsForEvent: AI success -> source='ai'; AI failure -> silent rule fallback
    const ciPayload = {
      source: 'gmail',
      from: '"jackhe-bot" <notifications@github.com>',
      subject: '[jackhe-bot/kuro-hub] Run failed: Tests - main (61cff77)',
      snippet: 'Tests failed in inbox-workbench-v2.test.mjs',
    };
    const aiGenerated = await generateNextStepSuggestionsForEvent(db, ciPayload, {
      llmCaller: async () => ({
        ok: true,
        content: JSON.stringify([
          {
            id: 'fix_v2_test',
            mode: 'task',
            category: 'ci_failure',
            icon: 'wrench',
            title: '修复 v2 单测失败',
            reason: '定位 jackhe-bot/kuro-hub · Tests (61cff77) 单测报错',
            prompt: '请排查 jackhe-bot/kuro-hub main 分支 61cff77 中 inbox-workbench-v2.test.mjs 的失败并修复。',
          },
          {
            id: 'ask_v2_scope',
            mode: 'ask',
            category: 'ci_failure',
            icon: 'search',
            title: '快速定位失败用例',
            reason: '分析 Tests (61cff77) 报错模块与变更点',
            prompt: '请快速分析 61cff77 触发 inbox-workbench-v2.test.mjs 失败的可能根因。',
          },
        ]),
      }),
    });
    assert.equal(aiGenerated.length, 2);
    assert.equal(aiGenerated[0].id, 'fix_v2_test');
    assert.equal(aiGenerated[0].source, 'ai');

    const fallbackGenerated = await generateNextStepSuggestionsForEvent(db, ciPayload, {
      llmCaller: async () => ({ ok: true, content: '<<<broken json>>>' }),
    });
    assert.equal(fallbackGenerated[0].id, 'fix_ci');
    assert.equal(fallbackGenerated[0].source, 'rule');

    // 3. End-to-end: runProactiveScan stores AI nextActions in assistant_events.meta_json & feed preserves them
    await runProactiveScan(db, {
      sources: ['gmail'],
      manual: true,
      nowDate: new Date('2026-12-06T04:00:00.000Z'),
      gmailCaller: async () => ({
        ok: true,
        data: {
          messages: [
            {
              id: 'gm_ai_ci_1',
              uid: 901,
              from: '"jackhe-bot" <notifications@github.com>',
              subject: '[jackhe-bot/kuro-hub] Run failed: Tests - main (61cff77)',
              snippet: 'Job unit-tests failed with exit code 1',
              date: '2026-12-06T03:50:00.000Z',
            },
          ],
        },
      }),
      llmCaller: async () => ({
        ok: true,
        content: JSON.stringify([
          {
            id: 'fix_kuro_ci',
            mode: 'task',
            category: 'ci_failure',
            icon: 'wrench',
            title: '修复 kuro-hub CI',
            reason: '排查 jackhe-bot/kuro-hub · Tests (61cff77) 失败',
            prompt: '请定位并修复 jackhe-bot/kuro-hub main 分支 61cff77 的 Tests 失败。',
          },
          {
            id: 'check_kuro_ci',
            mode: 'ask',
            category: 'ci_failure',
            icon: 'search',
            title: '分析 61cff77 失败点',
            reason: '快速梳理 Tests (61cff77) 报错原因与影响',
            prompt: '请快速分析 jackhe-bot/kuro-hub (61cff77) Tests 报错原因。',
          },
        ]),
      }),
    });

    // Also seed: (a) legacy historical CI email with NO stored nextActions, (b) event with corrupted stored nextActions
    const ts = '2026-12-06T03:40:00.000Z';
    db.db
      .prepare(
        `INSERT INTO assistant_events (
          id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
          status, reason, model_used, meta_json, created_at, processed_at
        ) VALUES
          ('aevt_legacy_ci', 'gmail', 'gm_legacy_ci', 'gmail:gm_legacy_ci',
           '[jackhe-bot/kuro-hub] Run failed: Tests - main (61cff77)', 85, '[]', 'notified',
           '构建失败', 'rule_heuristic',
           '{"gmailMessageId":"gm_legacy_ci","from":"\\"jackhe-bot\\" <notifications@github.com>","subject":"[jackhe-bot/kuro-hub] Run failed: Tests - main (61cff77)"}',
           ?, ?),
          ('aevt_bad_ai_ci', 'gmail', 'gm_bad_ai_ci', 'gmail:gm_bad_ai_ci',
           '[jackhe-bot/kuro-hub] Run failed: Lint - main (99aabb1)', 82, '[]', 'notified',
           '构建失败', 'rule_heuristic',
           '{"gmailMessageId":"gm_bad_ai_ci","from":"\\"jackhe-bot\\" <notifications@github.com>","subject":"[jackhe-bot/kuro-hub] Run failed: Lint - main (99aabb1)","nextActions":[{"id":"bad","mode":"invalid","title":"起草回复","reason":"bad","prompt":"bad"}]}',
           ?, ?)`
      )
      .run(ts, ts, ts, ts);

    const feed = buildUnifiedInboxFeed(db, { includeResolved: false });
    const aiItem = feed.items.find((i) => i.gmailMessageId === 'gm_ai_ci_1');
    const legacyItem = feed.items.find((i) => i.gmailMessageId === 'gm_legacy_ci');
    const badAiItem = feed.items.find((i) => i.gmailMessageId === 'gm_bad_ai_ci');

    assert.ok(aiItem && legacyItem && badAiItem);

    // Valid stored AI nextActions preserved verbatim
    assert.equal(aiItem.nextActions.length, 2);
    assert.equal(aiItem.nextActions[0].id, 'fix_kuro_ci');
    assert.equal(aiItem.nextActions[0].source, 'ai');

    // Historical email hydrated on the fly with 0 wait
    assert.equal(legacyItem.nextActions.length, 3);
    assert.equal(legacyItem.nextActions[0].id, 'fix_ci');
    assert.equal(legacyItem.nextActions[0].mode, 'task');
    assert.equal(legacyItem.nextActions[0].title, '排查并修复 CI 失败');
    assert.equal(legacyItem.nextActions[0].source, 'rule');
    assert.ok(legacyItem.nextActions[0].reason.includes('jackhe-bot/kuro-hub'));
    assert.ok(legacyItem.nextActions[0].reason.includes('61cff77'));

    // Corrupted stored AI nextActions seamlessly falls back to rule engine
    assert.equal(badAiItem.nextActions.length, 3);
    assert.equal(badAiItem.nextActions[0].id, 'fix_ci');
    assert.equal(badAiItem.nextActions[0].source, 'rule');
    assert.ok(badAiItem.nextActions[0].reason.includes('99aabb1'));
  } finally {
    await h.cleanup();
  }
});

test('CI Fix Execution Routing: bypasses text-only gateway (uses DSH), picks developer over reviewer, scores L3+', async () => {
  const { shouldUseFastGatewayStreaming, evaluateAssistantChannelSpawn } = await import(
    '../server/routes/agent-chat.mjs'
  );
  const { scorePromptComplexity } = await import('../server/lib/model-router.mjs');

  const ciPrompt =
    '请排查并修复 仓库 jackhe-bot/kuro-hub · 工作流「Tests」· main 分支 · 提交 6c26742 的 CI 失败。先定位报错步骤与失败日志，确认根本原因并给出最小修复方案或直接完成修复验证。';

  // 1. Must NOT route to text-only fast gateway when DSH liveReady is true
  const fastGw = shouldUseFastGatewayStreaming({
    liveReady: true,
    gatewayAvailable: true,
    useTeam: false,
    content: ciPrompt,
  });
  assert.equal(fastGw, false, 'CI/repo fix task must go to DSH tool executor, never text-only gateway');

  // 2. Role selection: developer MUST be primary specialist, reviewer MUST NOT be padded into turn-1 diagnosis
  const spawnPlan = evaluateAssistantChannelSpawn({ content: ciPrompt });
  assert.equal(spawnPlan.defaultRoleId, 'developer', 'CI fix must assign developer as primary role');
  assert.equal(spawnPlan.specialistRoleIds[0], 'developer');
  assert.ok(
    !spawnPlan.specialistRoleIds.includes('reviewer'),
    'reviewer (自动审核员) must NOT be auto-padded to diagnose root causes'
  );

  // 3. Model complexity tier: CI/repo code fix must reach L3+ (not L2 routine analysis)
  const complexity = scorePromptComplexity({ text: ciPrompt, roleId: 'developer' });
  assert.ok(
    complexity.tierIndex >= 3,
    `Expected L3+ for CI/code repair, got ${complexity.tier} (score=${complexity.score})`
  );
});

// =============================================================================
// L3 Autonomous Execution Receipts: Silent 'notice' vs Alert 'action_required'
// =============================================================================

test('Unified Inbox Feed: hydrates autoExecuted & autoReceipt with correct triageLevel (completed->notice, redline/failed/budget->action_required)', async () => {
  const h = createTempHarness('kuro-inbox-l3-receipt-');
  try {
    const { db } = h;
    const now = new Date('2026-12-06T06:00:00.000Z'); // 14:00 Asia/Shanghai
    const ts = now.toISOString();

    const concern = createConcern(db, {
      title: '基础设施自主修复',
      criteria: '命中反代 502 或容器异常时自动派发运维排查并重启，禁止删库和直接对外发邮件',
      sources: ['infra', 'gmail'],
      notifyLevel: 'auto_execute',
      priority: 'high',
      maxAutoRunsPerDay: 2,
    });

    const seedEvt = (id, source, entityId, summary, score = 55) => {
      db.db
        .prepare(
          `INSERT INTO assistant_events (
            id, source, entity_id, dedupe_key, summary, score, matched_concern_ids_json,
            status, reason, model_used, meta_json, created_at, processed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'evaluating', '命中自主规则', 'rule_heuristic', '{}', ?, '')`
        )
        .run(id, source, entityId, `l3:${id}`, summary, score, JSON.stringify([concern.id]), ts);
      return { id, source, summary };
    };

    // 1. Silent completed execution (status = 'recorded') -> MUST appear in feed with triageLevel='notice'
    const evtCompleted = seedEvt('aevt_l3_feed_ok', 'infra', 'sec_ok_1', '[openlucky/danger] ok.lab.example.com HTTP 502', 90);
    const okRes = await executeAutonomousConcernAction(db, {
      concern,
      event: evtCompleted,
      autonomousExecutor: async () => ({
        actionTaken: 'dispatched_dsh_task',
        summary: '已自动派发 operator 完成容器重启与健康校验',
        roomId: 'room-chief-s-auto-ok',
        messageId: 'msg-auto-ok',
      }),
      nowDate: now,
    });
    assert.equal(okRes.status, 'completed');

    // 2. Redline blocked (gmail_send_email) -> MUST have autoReceipt & triageLevel='action_required'
    const evtRedline = seedEvt('aevt_l3_feed_redline', 'notes', 'note_rl_1', '合同邮件需要对外发送确认', 50);
    const sendProp = createProposal(db, {
      kind: 'email_send',
      title: '向外部客户发确认邮件',
      summary: '等待人工审批',
      actionType: 'gmail_send_email',
      concernId: concern.id,
      sourceEventId: evtRedline.id,
      payload: { to: 'partner@example.com', subject: '确认', body: '已确认。' },
    });
    const rlRes = await executeAutonomousConcernAction(db, {
      concern,
      event: evtRedline,
      proposal: sendProp,
      nowDate: now,
    });
    assert.equal(rlRes.status, 'redline_blocked');

    // 3. Failed execution (consumes 2nd daily run) -> MUST have autoReceipt & triageLevel='action_required'
    const evtFailed = seedEvt('aevt_l3_feed_fail', 'notes', 'note_fail_1', '随手记跟进自动派发异常', 50);
    const failRes = await executeAutonomousConcernAction(db, {
      concern,
      event: evtFailed,
      autonomousExecutor: async () => {
        throw new Error('DSH 执行引擎未就绪，无法自动派发处理');
      },
      nowDate: now,
    });
    assert.equal(failRes.status, 'failed');

    // 4. Budget exceeded (cap=2 reached) -> MUST have autoReceipt & triageLevel='action_required'
    const evtBudget = seedEvt('aevt_l3_feed_budget', 'notes', 'note_cap_1', '随手记第3次触发触发熔断', 50);
    const capRes = await executeAutonomousConcernAction(db, {
      concern,
      event: evtBudget,
      autonomousExecutor: async () => ({ actionTaken: 'noop', summary: 'should not run' }),
      nowDate: now,
    });
    assert.equal(capRes.status, 'budget_exceeded');

    const feed = buildUnifiedInboxFeed(db, { includeResolved: false });

    const okItem = feed.items.find((i) => i.eventId === evtCompleted.id);
    const redlineItem = feed.items.find((i) => i.eventId === evtRedline.id);
    const failedItem = feed.items.find((i) => i.eventId === evtFailed.id);
    const budgetItem = feed.items.find((i) => i.eventId === evtBudget.id);

    assert.ok(okItem, 'Silent completed autoReceipt event MUST appear in unified inbox feed');
    assert.equal(okItem.autoExecuted, true);
    assert.equal(okItem.autoReceipt?.status, 'completed');
    assert.equal(okItem.autoReceipt?.roomId, 'room-chief-s-auto-ok');
    assert.equal(okItem.triageLevel, 'notice');

    assert.ok(redlineItem, 'Redline-blocked event MUST appear in unified inbox feed');
    assert.equal(redlineItem.autoExecuted, true);
    assert.equal(redlineItem.autoReceipt?.status, 'redline_blocked');
    assert.equal(redlineItem.triageLevel, 'action_required');

    assert.ok(failedItem, 'Failed auto-execute event MUST appear in unified inbox feed');
    assert.equal(failedItem.autoExecuted, true);
    assert.equal(failedItem.autoReceipt?.status, 'failed');
    assert.equal(failedItem.triageLevel, 'action_required');

    assert.ok(budgetItem, 'Budget-exceeded event MUST appear in unified inbox feed');
    assert.equal(budgetItem.autoExecuted, true);
    assert.equal(budgetItem.autoReceipt?.status, 'budget_exceeded');
    assert.equal(budgetItem.triageLevel, 'action_required');
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 16. Inbox-Bound Session Isolation & Idempotent Legacy Migration
// =============================================================================

test('Inbox-bound tracking sessions (origin=inbox_task) are isolated from Chief personal sessions by default and legacy rows self-heal', async () => {
  const h = createTempHarness('kuro-inbox-session-isolation-');
  try {
    const { db } = h;
    const loop = createOpenLoop(db, {
      title: '核对云服务账单异常扣费',
      detail: '本月账单较上月偏高，需要核对明细',
      priority: 'high',
    });
    const itemKey = `loop:${loop.id}`;
    const port = await h.listen();

    // Fork inbox item into bound tracking session (default promoteToAssistant=false)
    const forkRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(itemKey)}/fork`,
      body: {},
    });
    assert.equal(forkRes.status, 200);
    const roomId = forkRes.json.roomId;
    assert.ok(roomId.startsWith('room-chief-s-'));

    const row = db.db
      .prepare('SELECT id, origin, session_group_id, parent_room_id FROM agent_chat_rooms WHERE id = ?')
      .get(roomId);
    assert.equal(row.origin, 'inbox_task');
    assert.equal(row.session_group_id, ASSISTANT_INBOX_ROOM_ID);
    assert.equal(row.parent_room_id, ASSISTANT_INBOX_ROOM_ID);

    // 1. Excluded by default from sessions, bootstrap, and rooms endpoints
    const sessionsGroupRes = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/sessions?groupId=${encodeURIComponent(ASSISTANT_ROOM_ID)}`,
    });
    assert.equal(sessionsGroupRes.status, 200);
    assert.equal(
      sessionsGroupRes.json.sessions.some((s) => s.id === roomId),
      false,
      'inbox_task room must be excluded from GET /api/agent-chat/sessions?groupId=room-assistant-main'
    );

    const sessionsAllRes = await sendHttp(port, {
      method: 'GET',
      path: '/api/agent-chat/sessions',
    });
    assert.equal(sessionsAllRes.status, 200);
    assert.equal(
      sessionsAllRes.json.sessions.some((s) => s.id === roomId),
      false,
      'inbox_task room must be excluded from GET /api/agent-chat/sessions by default'
    );

    const bootstrapRes = await sendHttp(port, {
      method: 'GET',
      path: '/api/agent-chat/bootstrap',
    });
    assert.equal(bootstrapRes.status, 200);
    assert.equal(
      bootstrapRes.json.rooms.some((r) => r.id === roomId),
      false,
      'inbox_task room must be excluded from GET /api/agent-chat/bootstrap by default'
    );

    const roomsRes = await sendHttp(port, {
      method: 'GET',
      path: '/api/agent-chat/rooms',
    });
    assert.equal(roomsRes.status, 200);
    assert.equal(
      roomsRes.json.rooms.some((r) => r.id === roomId),
      false,
      'inbox_task room must be excluded from GET /api/agent-chat/rooms by default'
    );

    // session_list excludes inbox_task by default, includes when includeInboxTasks=true
    const toolListDefault = await executeSessionTool({
      db,
      callerRoom: { id: ASSISTANT_ROOM_ID, kind: 'assistant' },
      callerRole: { id: 'chief', name: '小黑' },
      toolName: 'session_list',
      args: { scope: 'all' },
    });
    assert.equal(toolListDefault.ok, true);
    assert.equal(toolListDefault.sessions.some((s) => s.roomId === roomId), false);

    const toolListIncluded = await executeSessionTool({
      db,
      callerRoom: { id: ASSISTANT_ROOM_ID, kind: 'assistant' },
      callerRole: { id: 'chief', name: '小黑' },
      toolName: 'session_list',
      args: { scope: 'all', includeInboxTasks: true },
    });
    assert.equal(toolListIncluded.ok, true);
    assert.equal(toolListIncluded.sessions.some((s) => s.roomId === roomId), true);

    // Metadata prompt returns isolation note for inbox_task and excludes it from personal assistant meta
    const inboxMetaPrompt = buildSessionMetadataAwarenessBlock(
      db,
      { id: roomId, kind: 'assistant', origin: 'inbox_task', sessionGroupId: ASSISTANT_INBOX_ROOM_ID },
      { id: 'chief', name: '小黑' },
      '有几个会话'
    );
    assert.equal(inboxMetaPrompt, '[当前为收件箱条目专属绑定追踪会话，与小黑个人会话列表默认隔离]');

    const personalMetaPrompt = buildSessionMetadataAwarenessBlock(
      db,
      { id: ASSISTANT_ROOM_ID, kind: 'assistant', origin: 'system', sessionGroupId: ASSISTANT_ROOM_ID },
      { id: 'chief', name: '小黑' },
      '有几个会话'
    );
    assert.equal(personalMetaPrompt.includes('核对云服务账单异常扣费'), false);

    // 2. POST /api/agent-chat/dm with roleId='chief' must NOT return the inbox_task room
    const dmChiefRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/dm',
      body: { roleId: 'chief' },
    });
    assert.equal(dmChiefRes.status, 200);
    assert.equal(dmChiefRes.json.room.id, ASSISTANT_ROOM_ID);
    assert.notEqual(dmChiefRes.json.room.id, roomId);

    // 3. Direct GET /api/agent-chat/rooms/:id and /messages still succeed with 200 & isInboxBound=true
    const directRoomRes = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}`,
    });
    assert.equal(directRoomRes.status, 200);
    assert.equal(directRoomRes.json.ok, true);
    assert.equal(directRoomRes.json.room.id, roomId);
    assert.equal(directRoomRes.json.room.isInboxBound, true);
    assert.equal(directRoomRes.json.room.sessionGroupId, ASSISTANT_INBOX_ROOM_ID);

    const directMsgsRes = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`,
    });
    assert.equal(directMsgsRes.status, 200);
    assert.equal(directMsgsRes.json.ok, true);
    assert.equal(directMsgsRes.json.room.isInboxBound, true);
    assert.ok(Array.isArray(directMsgsRes.json.messages) && directMsgsRes.json.messages.length >= 1);

    // Explicit PATCH promoteToAssistant=true upgrades the room into personal assistant sessions
    const promoteRes = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}`,
      body: { promoteToAssistant: true },
    });
    assert.equal(promoteRes.status, 200);
    assert.equal(promoteRes.json.room.origin, 'session');
    assert.equal(promoteRes.json.room.sessionGroupId, ASSISTANT_ROOM_ID);
    assert.equal(promoteRes.json.room.parentRoomId, ASSISTANT_ROOM_ID);
    assert.equal(promoteRes.json.room.isInboxBound, false);

    // 4. ensureAgentChatSchema(db) idempotently migrates legacy origin='inbox_task', session_group_id='room-assistant-main' rows
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-inbox-legacy-mig-'));
    const migConfig = {
      ...db.config,
      dataDir: migDir,
      dbPath: path.join(migDir, 'legacy.sqlite'),
    };
    const legacyRoomId = 'room-chief-s-legacy-inbox-1';
    const ts = new Date().toISOString();
    try {
      const dbSeed = new HubDatabase(migConfig);
      try {
        ensureAgentChatSchema(dbSeed);
        dbSeed.db
          .prepare(
            `INSERT INTO agent_chat_rooms (
              id, name, description, default_role_id, member_role_ids_json,
              auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
              idle_split_minutes, last_active_role_id, dsh_conversation_id,
              pinned, kind, origin, parent_room_id, spawned_by_msg_id, session_group_id,
              archived, last_read_at, created_at, updated_at
            ) VALUES (
              ?, '历史收件箱追踪会话', 'legacy', 'chief', '["chief"]',
              1, 0, 12000, 180,
              30, 'chief', ?,
              0, 'assistant', 'inbox_task', ?, '', ?,
              0, ?, ?, ?
            )`
          )
          .run(legacyRoomId, `conv-${legacyRoomId}`, ASSISTANT_ROOM_ID, ASSISTANT_ROOM_ID, ts, ts, ts);
      } finally {
        dbSeed.close();
      }

      // Reopen a fresh DB handle to run ensureAgentChatSchema migration
      const db2 = new HubDatabase(migConfig);
      try {
        ensureAgentChatSchema(db2);
        const migrated = db2.db
          .prepare('SELECT id, origin, session_group_id, parent_room_id FROM agent_chat_rooms WHERE id = ?')
          .get(legacyRoomId);
        assert.equal(migrated.origin, 'inbox_task');
        assert.equal(migrated.session_group_id, ASSISTANT_INBOX_ROOM_ID);
        assert.equal(migrated.parent_room_id, ASSISTANT_INBOX_ROOM_ID);
      } finally {
        db2.close();
      }

      // Verify idempotency on another fresh handle
      const db3 = new HubDatabase(migConfig);
      try {
        ensureAgentChatSchema(db3);
        const migratedAgain = db3.db
          .prepare('SELECT id, origin, session_group_id, parent_room_id FROM agent_chat_rooms WHERE id = ?')
          .get(legacyRoomId);
        assert.equal(migratedAgain.session_group_id, ASSISTANT_INBOX_ROOM_ID);
        assert.equal(migratedAgain.parent_room_id, ASSISTANT_INBOX_ROOM_ID);
      } finally {
        db3.close();
      }
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// 16. Ignore/Delete & Dismiss Cascade Cleanup of Linked Background Tracking Tasks
// =============================================================================

test('Inbox Ignore/Delete & Dismiss: stops and deletes linked tracking rooms, child subagents, investigation rooms, messages & todos without touching room-assistant-main', async () => {
  const h = createTempHarness('kuro-inbox-ignore-cleanup-');
  try {
    const { db } = h;
    const port = await h.listen();
    const nowTs = new Date().toISOString();

    // Seed a message in personal assistant room (room-assistant-main) to verify it is NEVER touched
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (
          'msg_personal_keep', ?, 'user', 'admin', 'admin', '', 1,
          '私人会话保留消息', 'completed', '', 'null', '', '',
          '', 0, '', '[]', 'null', 'null',
          'null', '{}', ?, ?
        )`
      )
      .run(ASSISTANT_ROOM_ID, nowTs, nowTs);

    const insertChildSubagent = (subId, parentRoomId, origin, summary) => {
      db.db
        .prepare(
          `INSERT INTO agent_chat_rooms (
            id, name, description, default_role_id, member_role_ids_json,
            auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
            idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
            dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
            archived, session_group_id, subagent_source, subagent_role_key, subagent_state,
            subagent_summary, reuse_count, model_override, last_read_at, created_at, updated_at
          ) VALUES (
            ?, '子代理追踪', ?, 'researcher', '["researcher"]',
            0, 0, 12000, 180,
            30, 'researcher', ?, '',
            ?, 0, 'subagent', ?, ?, '',
            0, ?, 'kuro_native', 'researcher', 'running',
            ?, 0, '', ?, ?, ?
          )`
        )
        .run(
          subId,
          summary,
          nowTs,
          `conv-${subId}`,
          origin,
          parentRoomId,
          `subagent-of-${parentRoomId}`,
          summary,
          nowTs,
          nowTs,
          nowTs
        );
    };

    const insertAgentMsg = (msgId, roomId, status) => {
      db.db
        .prepare(
          `INSERT INTO agent_chat_messages (
            id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
            content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
            dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
            usage_json, meta_json, created_at, updated_at
          ) VALUES (
            ?, ?, 'agent', 'chief', '小黑', 'chief', 1,
            '后台执行任务中...', ?, '', 'null', '', '',
            '', 0, '', '[]', 'null', 'null',
            'null', '{}', ?, ?
          )`
        )
        .run(msgId, roomId, status, nowTs, nowTs);
    };

    // Case 1: ignore_delete on item with linked tracking room, running message, child subagent, investigation subagent & linked todo
    const loopIgnore = createOpenLoop(db, {
      title: '测试忽略删除级联清理',
      detail: '包含追踪会话与子代理',
      priority: 'high',
    });
    const ignoreKey = `loop:${loopIgnore.id}`;

    const forkIgnoreRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(ignoreKey)}/fork`,
      body: { prompt: '请后台持续跟踪' },
    });
    assert.equal(forkIgnoreRes.status, 200);
    const ignoreRoomId = forkIgnoreRes.json.roomId;
    const ignoreTodoId = forkIgnoreRes.json.todoId;
    assert.ok(ignoreRoomId && ignoreTodoId);

    const ignoreRoomRow = db.db
      .prepare('SELECT id, origin, session_group_id FROM agent_chat_rooms WHERE id = ?')
      .get(ignoreRoomId);
    assert.equal(ignoreRoomRow.origin, 'inbox_task');

    insertAgentMsg('msg_ignore_running', ignoreRoomId, 'running');
    const ignoreChildSubId = 'room-sub-ignore-child-1';
    insertChildSubagent(ignoreChildSubId, ignoreRoomId, 'subagent', '子代理排查');
    insertAgentMsg('msg_ignore_child_queued', ignoreChildSubId, 'queued');

    const ignoreInvSubId = 'room-sub-ignore-inv-1';
    insertChildSubagent(
      ignoreInvSubId,
      ASSISTANT_INBOX_ROOM_ID,
      'inbox_investigation',
      `[inbox:${ignoreKey}] 深度调查任务`
    );
    insertAgentMsg('msg_ignore_inv_running', ignoreInvSubId, 'running');

    const ignoreRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/inbox/items/action',
      body: { keys: [ignoreKey], action: 'ignore_delete' },
    });
    assert.equal(ignoreRes.status, 200);
    assert.equal(ignoreRes.json.ok, true);
    assert.equal(ignoreRes.json.canonicalAction, 'ignore_delete');
    assert.ok(ignoreRes.json.deletedRoomIds.includes(ignoreRoomId), 'must return deleted tracking room');
    assert.ok(ignoreRes.json.deletedRoomIds.includes(ignoreChildSubId), 'must return deleted child subagent');
    assert.ok(ignoreRes.json.deletedRoomIds.includes(ignoreInvSubId), 'must return deleted investigation subagent');
    assert.ok(ignoreRes.json.deletedTodoIds.includes(ignoreTodoId), 'must return deleted linked todo');

    assert.equal(db.db.prepare('SELECT id FROM agent_chat_rooms WHERE id = ?').get(ignoreRoomId), undefined);
    assert.equal(db.db.prepare('SELECT id FROM agent_chat_rooms WHERE id = ?').get(ignoreChildSubId), undefined);
    assert.equal(db.db.prepare('SELECT id FROM agent_chat_rooms WHERE id = ?').get(ignoreInvSubId), undefined);
    assert.equal(
      db.db.prepare('SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id IN (?, ?, ?)').get(
        ignoreRoomId,
        ignoreChildSubId,
        ignoreInvSubId
      ).cnt,
      0
    );
    assert.equal(db.db.prepare('SELECT id FROM agent_chat_todos WHERE id = ?').get(ignoreTodoId), undefined);

    const ignoreStateRow = db.db
      .prepare('SELECT status, linked_room_id, linked_todo_id FROM inbox_item_state WHERE item_key = ?')
      .get(ignoreKey);
    assert.equal(ignoreStateRow.status, 'dismissed');
    assert.equal(ignoreStateRow.linked_room_id, '');
    assert.equal(ignoreStateRow.linked_todo_id, '');

    // Case 2: dismissed action also deletes linked tracking room, child subagent, messages & todo
    const loopDismiss = createOpenLoop(db, {
      title: '测试忽略动作级联清理',
      detail: 'dismissed 同步清理后台任务',
      priority: 'normal',
    });
    const dismissKey = `loop:${loopDismiss.id}`;

    const forkDismissRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/inbox/items/${encodeURIComponent(dismissKey)}/fork`,
      body: {},
    });
    assert.equal(forkDismissRes.status, 200);
    const dismissRoomId = forkDismissRes.json.roomId;
    const dismissTodoId = forkDismissRes.json.todoId;
    insertAgentMsg('msg_dismiss_running', dismissRoomId, 'running');
    const dismissChildSubId = 'room-sub-dismiss-child-1';
    insertChildSubagent(dismissChildSubId, dismissRoomId, 'subagent', '子代理跟进');
    insertAgentMsg('msg_dismiss_child_running', dismissChildSubId, 'running');

    const dismissRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/inbox/items/action',
      body: { keys: [dismissKey], action: 'dismissed' },
    });
    assert.equal(dismissRes.status, 200);
    assert.equal(dismissRes.json.ok, true);
    assert.equal(dismissRes.json.canonicalAction, 'dismissed');
    assert.ok(dismissRes.json.deletedRoomIds.includes(dismissRoomId), 'dismissed must delete tracking room');
    assert.ok(dismissRes.json.deletedRoomIds.includes(dismissChildSubId), 'dismissed must delete child subagent');
    assert.ok(dismissRes.json.deletedTodoIds.includes(dismissTodoId), 'dismissed must delete linked todo');

    assert.equal(db.db.prepare('SELECT id FROM agent_chat_rooms WHERE id = ?').get(dismissRoomId), undefined);
    assert.equal(db.db.prepare('SELECT id FROM agent_chat_rooms WHERE id = ?').get(dismissChildSubId), undefined);
    assert.equal(
      db.db.prepare('SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id IN (?, ?)').get(
        dismissRoomId,
        dismissChildSubId
      ).cnt,
      0
    );
    assert.equal(db.db.prepare('SELECT id FROM agent_chat_todos WHERE id = ?').get(dismissTodoId), undefined);

    const dismissStateRow = db.db
      .prepare('SELECT status, linked_room_id, linked_todo_id FROM inbox_item_state WHERE item_key = ?')
      .get(dismissKey);
    assert.equal(dismissStateRow.status, 'dismissed');
    assert.equal(dismissStateRow.linked_room_id, '');
    assert.equal(dismissStateRow.linked_todo_id, '');

    // Case 3: Safety check — even if an item references room-assistant-main, it MUST NEVER be deleted
    const loopGuard = createOpenLoop(db, {
      title: '测试保护主私人会话',
      detail: '不得误删 room-assistant-main',
      priority: 'normal',
    });
    const guardKey = `loop:${loopGuard.id}`;
    db.db
      .prepare(
        `INSERT INTO inbox_item_state (item_key, status, linked_room_id, linked_todo_id, meta_json, updated_at)
         VALUES (?, 'in_progress', ?, '', '{}', ?)`
      )
      .run(guardKey, ASSISTANT_ROOM_ID, nowTs);

    const guardRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/inbox/items/action',
      body: { keys: [guardKey], action: 'ignore_delete' },
    });
    assert.equal(guardRes.status, 200);
    assert.equal(guardRes.json.deletedRoomIds.includes(ASSISTANT_ROOM_ID), false);
    assert.ok(
      db.db.prepare('SELECT id FROM agent_chat_rooms WHERE id = ?').get(ASSISTANT_ROOM_ID),
      'room-assistant-main MUST still exist'
    );
    assert.ok(
      db.db.prepare("SELECT id FROM agent_chat_messages WHERE id = 'msg_personal_keep'").get(),
      'messages inside room-assistant-main MUST remain intact'
    );
    const guardStateRow = db.db
      .prepare('SELECT status, linked_room_id FROM inbox_item_state WHERE item_key = ?')
      .get(guardKey);
    assert.equal(guardStateRow.status, 'dismissed');
    assert.equal(guardStateRow.linked_room_id, '');
  } finally {
    await h.cleanup();
  }
});
