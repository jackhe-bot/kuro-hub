import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

import {
  sanitizeAiChannelTitle,
} from '../server/lib/semantic-dispatcher.mjs';
import {
  sanitizeAiChannelName,
  generateAiChannelName,
  applySpawnedChannelRename,
  ensureAgentChatSchema,
} from '../server/routes/agent-chat.mjs';
import {
  resolveDshSchedulableModelAndEffort,
  decoratePlanModels,
} from '../server/adapters/dsh.mjs';
import {
  inferDefaultNotifyPolicy,
  detectInspectionOutcome,
  isNoIssueInspectionResult,
  buildUnattendedSchedulePrompt,
  ensureScheduleSchema,
  saveUnifiedSchedule,
  runUnifiedScheduleNow,
  countUnreadScheduleResults,
  listScheduleResults,
  setInspectionEmailSender,
  sendInspectionAlertEmail,
  extractEmailAddressFromHeader,
} from '../server/agent-schedules.mjs';
import { loadConfig } from '../server/config.mjs';
import { HubDatabase } from '../server/db.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function createTestDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-patrol-test-'));
  const config = loadConfig({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: tmpDir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-admin-token-123456',
  });
  const db = new HubDatabase(config);
  ensureAgentChatSchema(db);
  ensureScheduleSchema(db);
  const origClose = db.close.bind(db);
  db.close = () => {
    origClose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return db;
}

// ============================================================================
// 1. AI Channel Naming Tests
// ============================================================================

test('AI channel title sanitization strips markdown, quotes, prefixes and rejects generic fillers', () => {
  assert.equal(sanitizeAiChannelTitle('# 「邮件原文按需读取接口」'), '邮件原文按需读取接口');
  assert.equal(sanitizeAiChannelTitle('频道名：**PVE 虚拟机内存排障**。'), 'PVE 虚拟机内存排障');
  assert.equal(sanitizeAiChannelName('协同频道'), '');
  assert.equal(sanitizeAiChannelName('任务'), '');
  assert.equal(sanitizeAiChannelName('   '), '');
  const longTitle = sanitizeAiChannelName('超长的一段用来测试边界截断能力的协同频道标题名字验证');
  assert.ok(longTitle.length >= 2 && longTitle.length <= 20);
});

test('generateAiChannelName uses modelGateway fast slot first and falls back to dsh gateway', async () => {
  const calls = [];
  const mockModelGateway = {
    isReady: () => true,
    async chatCompletion(opts) {
      calls.push({ via: 'modelGateway', opts });
      return { content: '「邮件原文按需读取」' };
    },
  };
  const name1 = await generateAiChannelName({
    content: '再加按需读取单封邮件原文的接口，让旧邮件可以直接看正文',
    specialistNames: ['架构师', '开发工程师'],
    modelGateway: mockModelGateway,
  });
  assert.equal(name1, '邮件原文按需读取');
  assert.equal(calls.length, 1);
  assert.ok(['triage', 'fast'].includes(calls[0].opts.slot));

  // Fallback to dsh.chatCompletionViaGateway when modelGateway not ready
  const name2 = await generateAiChannelName({
    content: '排查首页 PVE 虚拟机内存和磁盘全部显示未上报的原因',
    specialistNames: ['运维工程师'],
    modelGateway: { isReady: () => false },
    dsh: {
      isModelGatewayChatReady: () => true,
      async chatCompletionViaGateway() {
        return { content: 'PVE 内存磁盘排障' };
      },
    },
  });
  assert.equal(name2, 'PVE 内存磁盘排障');

  // Graceful empty string on error
  const name3 = await generateAiChannelName({
    content: '测试失败降级',
    modelGateway: {
      isReady: () => true,
      async chatCompletion() {
        throw new Error('upstream timeout');
      },
    },
  });
  assert.equal(name3, '');
});

test('applySpawnedChannelRename updates room & parent card, and preserves manual user renames', () => {
  const db = createTestDb();
  try {
    const now = new Date().toISOString();
    db.db
      .prepare(
        `INSERT OR REPLACE INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          kind, origin, created_at, updated_at
        ) VALUES (?, ?, '', 'chief', '["chief"]', 'assistant', 'system', ?, ?)`
      )
      .run('room-assistant', '小黑', now, now);
    db.db
      .prepare(
        `INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          kind, origin, parent_room_id, spawned_by_msg_id, created_at, updated_at
        ) VALUES (?, ?, '', 'chief', '["chief"]', 'channel', 'assistant_spawn', ?, ?, ?, ?)`
      )
      .run('room-spawn-1', '再加按需读取单封邮件原文的接口', 'room-assistant', 'msg-parent-1', now, now);

    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '小黑', 'chief', 1, ?, 'done', '', 'null', 'chat', '', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)`
      )
      .run(
        'msg-parent-1',
        'room-assistant',
        '已为你自动新建协同频道 **#再加按需读取单封邮件原文的接口**',
        JSON.stringify({
          spawnedChannel: {
            roomId: 'room-spawn-1',
            name: '再加按需读取单封邮件原文的接口',
          },
        }),
        now,
        now
      );

    // 1. Expected old name matches -> rename succeeds and updates parent card
    const res1 = applySpawnedChannelRename(db, {
      channelId: 'room-spawn-1',
      parentRoomId: 'room-assistant',
      assistantMsgId: 'msg-parent-1',
      expectedOldName: '再加按需读取单封邮件原文的接口',
      nextName: '邮件原文读取接口',
      ts: now,
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.changed, true);
    const roomAfter = db.db.prepare('SELECT name FROM agent_chat_rooms WHERE id = ?').get('room-spawn-1');
    assert.equal(roomAfter.name, '邮件原文读取接口');
    const msgAfter = db.db.prepare('SELECT content, meta_json FROM agent_chat_messages WHERE id = ?').get('msg-parent-1');
    assert.ok(msgAfter.content.includes('邮件原文读取接口'));
    assert.equal(JSON.parse(msgAfter.meta_json).spawnedChannel.name, '邮件原文读取接口');

    // 2. User manually renamed the room -> stale async AI rename with mismatched expectedOldName MUST NOT overwrite
    db.db.prepare('UPDATE agent_chat_rooms SET name = ? WHERE id = ?').run('我的自定义名称', 'room-spawn-1');
    const res2 = applySpawnedChannelRename(db, {
      channelId: 'room-spawn-1',
      parentRoomId: 'room-assistant',
      assistantMsgId: 'msg-parent-1',
      expectedOldName: '再加按需读取单封邮件原文的接口',
      nextName: '迟到的AI标题',
      ts: now,
    });
    assert.equal(res2.ok, false);
    assert.equal(res2.reason, 'manually_renamed');
    const roomFinal = db.db.prepare('SELECT name FROM agent_chat_rooms WHERE id = ?').get('room-spawn-1');
    assert.equal(roomFinal.name, '我的自定义名称');
  } finally {
    db.close();
  }
});

test('renderSpawnedChannelCardHtml renders both manual rename and AI rename buttons with loading state', async () => {
  if (!globalThis.window) {
    globalThis.window = {
      location: { hash: '', origin: 'http://localhost', pathname: '/', search: '' },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    };
  }
  if (!globalThis.localStorage) globalThis.localStorage = globalThis.window.localStorage;
  if (!globalThis.document) {
    globalThis.document = {
      documentElement: { getAttribute: () => 'light', setAttribute() {}, dataset: {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    };
  }
  const { renderSpawnedChannelCardHtml } = await import('../public/js/views/agent-chat.js');

  const htmlIdle = renderSpawnedChannelCardHtml(
    { roomId: 'room-1', name: '邮件接口改造', exists: true, messageCount: 3 },
    [],
    { cardKey: 'chat-m1', aiRenamingRoomId: '' }
  );
  assert.ok(htmlIdle.includes('data-spawn-rename-btn="room-1"'));
  assert.ok(htmlIdle.includes('data-spawn-ai-rename-btn="room-1"'));
  assert.ok(htmlIdle.includes('✨ AI起名'));

  const htmlBusy = renderSpawnedChannelCardHtml(
    { roomId: 'room-1', name: '邮件接口改造', exists: true, messageCount: 3 },
    [],
    { cardKey: 'chat-m1', aiRenamingRoomId: 'room-1' }
  );
  assert.ok(htmlBusy.includes('✨ 起名中…'));
  assert.ok(htmlBusy.includes('disabled'));
});

// ============================================================================
// 2. Silent Inspection & Issue-Only Alert Email Tests
// ============================================================================

test('inferDefaultNotifyPolicy classifies patrol tasks as only_on_issue and normal reports as always', () => {
  assert.equal(inferDefaultNotifyPolicy({ name: '家庭基础设施、反代与网关安全异常' }), 'only_on_issue');
  assert.equal(inferDefaultNotifyPolicy({ name: '随手记待办与项目线索感知' }), 'only_on_issue');
  assert.equal(inferDefaultNotifyPolicy({ name: '每小时 PVE 健康巡检' }), 'only_on_issue');
  assert.equal(inferDefaultNotifyPolicy({ name: '每周五团队周报汇总', goal: '整理本周完成的工作并输出周报' }), 'always');
});

test('detectInspectionOutcome accurately separates real all-clear patrol reports from real issues', () => {
  // Real screenshot #1 all-clear report
  const infraClear = `巡检结论摘要 截至 2026-12-13 23:36 (UTC+8)，已完成家庭基础设施、OpenLucky 反向代理、WAF 安全日志、Gateway 网关、NAS 及 SSL 证书的全量核验：真实服务不可达告警：无。PVE 宿主机及 5 台 VM、3 个 VPS 节点、8 个 Headscale Mesh 节点、22 项门户服务、GitLab、Kuro Hub 网关及飞牛 NAS 均在线且实测响应正常；24 小时内 OpenLucky 反代 502/503/504 错误为 0 次。SSL 证书临期告警：无。`;
  assert.equal(detectInspectionOutcome(infraClear, 'completed'), 'silent_ok');
  assert.equal(isNoIssueInspectionResult(infraClear, 'completed'), true);

  // Real screenshot #2 all-clear report
  const notesClear = `巡检总览 本次定时巡检于 2026-12-13 23:35 (UTC+8) 对个人空间「随手记」全量数据进行了只读梳理：当前共检索到 17 条活跃笔记 (archivedCount: 0)，最近一条记录创建于 2026-10-29，2026-11 至今无新增或变更随手记，未发现新增或遗漏的待办事项与项目跟进线索。待办事项、项目进展与跟进线索 明确待办与项目线索（0 条）：全量随手记中未识别到包含行动项、截止时间、项目里程碑或需跟进节点的记录。`;
  assert.equal(detectInspectionOutcome(notesClear, 'completed'), 'silent_ok');

  // Explicit protocol markers
  assert.equal(detectInspectionOutcome('[ALL_CLEAR] 一切正常', 'completed'), 'silent_ok');
  assert.equal(detectInspectionOutcome('[ISSUE_FOUND] 检测到异常', 'completed'), 'issue_found');

  // Real issues
  const realAlert = `巡检告警：PVE 虚拟机 ubuntu (#104) 离线不可达，OpenLucky 反代过去 1 小时出现 12 次 HTTP 502 错误，建议立即排查。`;
  assert.equal(detectInspectionOutcome(realAlert, 'completed'), 'issue_found');
  assert.equal(detectInspectionOutcome('任意文本', 'failed'), 'failed');

  // Prompt directive injection for only_on_issue
  const prompt = buildUnattendedSchedulePrompt('巡检家庭服务', {
    scheduleName: '家庭基础设施巡检',
    notifyPolicy: 'only_on_issue',
  });
  assert.ok(prompt.includes('[ALL_CLEAR]') && prompt.includes('[ISSUE_FOUND]'));
});

test('only_on_issue patrol stays completely silent (0 unread, no email) when all clear, and sends email + alerts when issue found', async () => {
  const db = createTestDb();
  const sentEmails = [];
  setInspectionEmailSender(async (payload) => {
    sentEmails.push(payload);
    return { ok: true, channel: 'mock-test' };
  });

  try {
    const now = new Date().toISOString();
    db.db
      .prepare(
        `INSERT OR REPLACE INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          kind, origin, created_at, updated_at
        ) VALUES (?, ?, '', 'chief', '["chief"]', 'assistant', 'system', ?, ?)`
      )
      .run('room-assistant', '小黑', now, now);

    const saved = await saveUnifiedSchedule(
      { db, dsh: null },
      {
        engine: 'local',
        name: '家庭基础设施自动巡检',
        goal: '巡检 PVE、OpenLucky 反代和 SSL 证书状态',
        scheduleType: 'interval',
        intervalMinutes: 60,
        targetType: 'room_message',
        roomId: 'room-assistant',
        roleId: 'chief',
        notifyPolicy: 'only_on_issue',
        alertEmail: 'alert@example.com',
        enabled: true,
      }
    );
    const sched = saved.schedule || saved.item || saved;
    assert.equal(sched.notifyPolicy, 'only_on_issue');
    assert.equal(sched.alertEmail, 'alert@example.com');

    // Run 1: All clear -> silent_ok, 0 unread, 0 pending, NO email sent
    await runUnifiedScheduleNow(
      {
        db,
        dsh: null,
        dispatchRoomHook: async () => ({
          status: 'completed',
          summary: '[ALL_CLEAR] 全部 5 台 VM 及网关在线，0 次 502 错误，无需人工介入。',
        }),
      },
      { engine: 'local', id: sched.id }
    );

    assert.equal(countUnreadScheduleResults(db), 0);
    const pendingAfterClear = listScheduleResults(db, { filter: 'pending' });
    assert.equal(pendingAfterClear.items.length, 0);
    assert.equal(sentEmails.length, 0);

    // Run 2: Issue detected -> issue_found, 1 unread, 1 pending, email SENT with alert_email_status='sent'
    await runUnifiedScheduleNow(
      {
        db,
        dsh: null,
        dispatchRoomHook: async () => ({
          status: 'completed',
          summary: '[ISSUE_FOUND] PVE 节点 dsh-center 离线不可达，OpenLucky 502 错误 8 次，请立即处理。',
        }),
      },
      { engine: 'local', id: sched.id }
    );

    assert.equal(countUnreadScheduleResults(db), 1);
    const pendingAfterIssue = listScheduleResults(db, { filter: 'pending' });
    assert.equal(pendingAfterIssue.items.length, 1);
    assert.equal(pendingAfterIssue.items[0].outcome, 'issue_found');
    assert.equal(pendingAfterIssue.items[0].alertEmailStatus, 'sent');
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'alert@example.com');
    assert.ok(sentEmails[0].subject.includes('家庭基础设施自动巡检'));
  } finally {
    setInspectionEmailSender(null);
    db.close();
  }
});

// ============================================================================
// 3. Global Assistant Drawer Composer Regression Guard
// ============================================================================

test('Global Assistant Drawer #adInput opts out of Feishu MD auto-enhance and handles Enter to send', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.match(appJs, /id="adInput"[^>]*data-no-feishu-md|data-no-feishu-md[^>]*id="adInput"/);
  assert.match(appJs, /e\.key === 'Enter' \|\| e\.code === 'NumpadEnter'/);
});

// ============================================================================
// 4. DSH Schedule Model Resolution, Weekly Report Policy & Auto Gmail Recipient
// ============================================================================

test('resolveDshSchedulableModelAndEffort remaps bare antigravity/gemini-4-neon with raw fetchModels and empty catalog', () => {
  // Raw dsh.fetchModels() output lacks isDshSchedulable property
  const rawDshModels = [
    { id: 'antigravity/gemini-4-neon-low', available: true, efforts: [] },
    { id: 'antigravity/gemini-4-neon-medium', available: true, efforts: [] },
    { id: 'antigravity/gemini-4-neon-high', available: true, efforts: [] },
    { id: 'gateway-only/gemini-4-neon', available: true, isDshSchedulable: false, efforts: [] },
  ];

  const fromRaw = resolveDshSchedulableModelAndEffort({
    modelId: 'antigravity/gemini-4-neon',
    effort: 'medium',
    models: rawDshModels,
  });
  assert.equal(fromRaw.model, 'antigravity/gemini-4-neon-medium');
  assert.equal(fromRaw.effort, null);
  assert.equal(fromRaw.remapped, true);

  // Decorated catalog also resolves identically and excludes gateway-only models
  const fromDecorated = resolveDshSchedulableModelAndEffort({
    modelId: 'gateway-only/gemini-4-neon',
    effort: 'high',
    models: decoratePlanModels(rawDshModels),
  });
  assert.notEqual(fromDecorated.model, 'gateway-only/gemini-4-neon');
  assert.equal(fromDecorated.effort, null);

  // Cold cache / empty catalog fallback bakes effort suffix onto bare antigravity/(gemini|claude)-*
  const fromEmpty = resolveDshSchedulableModelAndEffort({
    modelId: 'antigravity/gemini-4-neon',
    effort: 'medium',
    models: [],
  });
  assert.equal(fromEmpty.model, 'antigravity/gemini-4-neon-medium');
  assert.equal(fromEmpty.effort, null);
  assert.equal(fromEmpty.remapped, true);
});

test('inferDefaultNotifyPolicy preserves always for weekly/daily reports even with sched_migrated_ ID', () => {
  assert.equal(
    inferDefaultNotifyPolicy({
      id: 'sched_migrated_acnc_a9d3a4ed5819',
      name: '开源标杆周报：前沿特性与同源缺陷对照借鉴',
      goal: '每周调用最强模型输出技术周报与缺陷对照分析',
    }),
    'always'
  );
  assert.equal(
    inferDefaultNotifyPolicy({
      id: 'sched_migrated_acnc_011111111111',
      name: '家庭基础设施、反代与网关安全异常',
      goal: '巡检主机、反代与证书',
    }),
    'only_on_issue'
  );
});

test('sendInspectionAlertEmail auto-discovers Gmail recipient via verified gmail_search when alert_email is blank', async () => {
  const db = createTestDb();
  const prevAlertEnv = process.env.ALERT_EMAIL_TO;
  delete process.env.ALERT_EMAIL_TO;
  try {
    assert.equal(extractEmailAddressFromHeader('Kuro Admin <owner@example.org>'), 'owner@example.org');

    const gmailCalls = [];
    const mockGmailCaller = async (_db, req) => {
      gmailCalls.push(req);
      if (req.tool === 'gmail_search') {
        return {
          ok: true,
          data: {
            messages: [
              { id: 'm1', from: 'Owner <owner@example.org>', to: 'friend@example.net' },
            ],
          },
        };
      }
      if (req.tool === 'gmail_send_email') {
        return { ok: true, data: { id: 'sent-1' } };
      }
      return { ok: false, error: 'unexpected tool' };
    };

    const res1 = await sendInspectionAlertEmail(db, {
      schedule: { id: 'sched_1', name: '家庭基础设施巡检' },
      run: { id: 'run_1', status: 'failed' },
      error: 'schedule model unavailable',
      gmailCaller: mockGmailCaller,
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.status, 'sent');
    assert.equal(res1.transport, 'gmail');
    assert.equal(res1.to, 'owner@example.org');
    assert.equal(gmailCalls.length, 2);
    assert.equal(gmailCalls[0].tool, 'gmail_search');
    assert.equal(gmailCalls[0].arguments.query, 'in:sent');
    assert.equal(gmailCalls[1].tool, 'gmail_send_email');
    assert.equal(gmailCalls[1].arguments.to, 'owner@example.org');

    // Second call uses DB-cached schedule_alert_email_auto without re-querying gmail_search
    const res2 = await sendInspectionAlertEmail(db, {
      schedule: { id: 'sched_1', name: '家庭基础设施巡检' },
      run: { id: 'run_2', status: 'failed' },
      error: 'test second alert',
      gmailCaller: mockGmailCaller,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.to, 'owner@example.org');
    assert.equal(gmailCalls.length, 3);
    assert.equal(gmailCalls[2].tool, 'gmail_send_email');

    // Also verifies direct data.data.email envelope (Host 12 Gmail Control Plane shape when messages: [])
    db.db.prepare("DELETE FROM settings WHERE key = 'schedule_alert_email_auto'").run();
    const res3 = await sendInspectionAlertEmail(db, {
      schedule: { id: 'sched_1', name: '家庭基础设施巡检' },
      run: { id: 'run_3', status: 'failed' },
      error: 'test envelope discovery',
      gmailCaller: async (_db, req) => {
        if (req.tool === 'gmail_search') {
          return {
            ok: true,
            data: {
              ok: true,
              tool: 'gmail_search',
              data: { ok: true, email: 'mailbox-owner@example.com', messages: [] },
            },
          };
        }
        return { ok: true, data: { id: 'sent-3' } };
      },
    });
    assert.equal(res3.ok, true);
    assert.equal(res3.to, 'mailbox-owner@example.com');
  } finally {
    if (prevAlertEnv !== undefined) process.env.ALERT_EMAIL_TO = prevAlertEnv;
    db.close();
  }
});
