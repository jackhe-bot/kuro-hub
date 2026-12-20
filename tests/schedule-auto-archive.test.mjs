import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import { loadConfig } from '../server/config.mjs';
import { HubDatabase, generateId } from '../server/db.mjs';
import { DshAdapter } from '../server/adapters/dsh.mjs';
import { createApp } from '../server/index.mjs';
import {
  createRoomScheduleDispatcher,
  ensureAgentChatSchema,
  syncLiveRoomTasks,
} from '../server/routes/agent-chat.mjs';
import {
  SILENT_PATROL_PROTOCOL_DIRECTIVE,
  buildUnattendedSchedulePrompt,
  countUnreadScheduleResults,
  detectInspectionOutcome,
  ensureScheduleSchema,
  hasPendingActionableArtifacts,
  listScheduleResults,
  resolveRunOutcomeAndSilence,
  runUnifiedScheduleNow,
  saveUnifiedSchedule,
  setInspectionEmailSender,
} from '../server/agent-schedules.mjs';

function makeHarness({ initScheduleSchema = true } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-sched-auto-archive-'));
  const config = loadConfig({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: tmpDir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-admin-static-token-123456',
  });
  const db = new HubDatabase(config);
  const dsh = new DshAdapter(config, db);
  ensureAgentChatSchema(db);
  if (initScheduleSchema) {
    ensureScheduleSchema(db);
  }
  return {
    db,
    dsh,
    close() {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function insertRoom(
  db,
  {
    id = 'room-assistant-main',
    name = '主助理 · 小黑',
    kind = 'assistant',
    origin = 'manual',
    defaultRoleId = 'chief',
    archived = 0,
    settled = 0,
    lastReadAt = '',
  } = {}
) {
  const now = new Date().toISOString();
  db.db
    .prepare(`
      INSERT OR REPLACE INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        kind, origin, archived, settled, last_read_at, created_at, updated_at
      ) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(id, name, defaultRoleId, JSON.stringify([defaultRoleId]), kind, origin, archived, settled, lastReadAt, now, now);
}

function insertAgentMessage(
  db,
  {
    id,
    roomId,
    roleId = 'chief',
    status = 'completed',
    content = '',
    routeMode = 'schedule',
    dshTaskId = '',
    approvalJson = 'null',
    metaJson = '{}',
    createdAt = new Date().toISOString(),
  }
) {
  db.db
    .prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, '', 'null', ?, '定时触发', ?, 0, '', '[]', ?, 'null', 'null', ?, ?, ?)
    `)
    .run(
      id,
      roomId,
      roleId,
      roleId,
      roleId,
      content,
      status,
      routeMode,
      dshTaskId,
      approvalJson,
      metaJson,
      createdAt,
      createdAt
    );
}

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type'] && typeof body === 'object' && !Buffer.isBuffer(body)) {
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
            // non-json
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

async function loginSession(port, username = 'admin', password = 'TestPassword123!') {
  const loginRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(loginRes.status, 200);
  const cookies = Array.isArray(loginRes.headers['set-cookie'])
    ? loginRes.headers['set-cookie']
    : [loginRes.headers['set-cookie']].filter(Boolean);
  const sess = cookies.find((c) => String(c).startsWith('homenet_session='));
  assert.ok(sess, 'expected homenet_session cookie');
  return String(sess).split(';')[0];
}

function openSseClient(port, cookieHeader) {
  return new Promise((resolve, reject) => {
    const events = [];
    const waiters = [];
    let buffer = '';
    let closed = false;

    const notifyWaiters = () => {
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        const found = events.find(w.pred);
        if (found) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(found);
        }
      }
    };

    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: '/api/agent-chat/events',
        headers: {
          Accept: 'text/event-stream',
          Cookie: cookieHeader,
        },
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let idx = buffer.indexOf('\n\n');
          while (idx >= 0) {
            const rawBlock = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const lines = rawBlock.split(/\r?\n/);
            let evName = 'message';
            const dataLines = [];
            for (const line of lines) {
              if (!line || line.startsWith(':')) continue;
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) {
              let parsed = null;
              try {
                parsed = JSON.parse(dataLines.join('\n'));
              } catch {
                parsed = dataLines.join('\n');
              }
              events.push({ event: evName, data: parsed });
              notifyWaiters();
            }
            idx = buffer.indexOf('\n\n');
          }
        });
        res.on('end', () => {
          closed = true;
        });
        res.on('close', () => {
          closed = true;
        });

        resolve({
          status: res.statusCode,
          events,
          waitForEvent(pred, timeoutMs = 4000) {
            const existing = events.find(pred);
            if (existing) return Promise.resolve(existing);
            return new Promise((resEv, rejEv) => {
              const timer = setTimeout(() => {
                rejEv(
                  new Error(
                    `Timed out waiting for SSE event (got ${events.map((e) => `${e.event}:${JSON.stringify(e.data)}`).join(', ')})`
                  )
                );
              }, timeoutMs);
              waiters.push({ pred, resolve: resEv, timer });
            });
          },
          close() {
            req.destroy();
          },
        });
      }
    );
    req.on('error', (err) => {
      if (!closed) reject(err);
    });
    req.end();
  });
}

describe('Scheduled Tasks Auto-Archive When Clear', () => {
  test('1. detectInspectionOutcome classifies host-12 real all-clear reports as silent_ok and real issues as issue_found/failed', () => {
    const clearCases = [
      `### 巡检结论与告警评估\n- 总体状态：健康（无紧急告警）\n- 安全异常巡检正常，0 条异常，0 个告警，0 条待办，无需人工处理。`,
      `[ALL_CLEAR] 所有核心节点与网关健康在线，无需人工介入。`,
      `本次随手记巡检：无新增待办，无新增或变更，无待处理项，状态健康。`,
      `Skill 检查完成：全部最新，无需升级，未发现告警，未检出异常。`,
      `### 巡检结论与告警评估\n总体状态：正常\nnginx 502 错误为 0 次，未发现需处理问题，0 条异常。`,
    ];
    for (const sample of clearCases) {
      assert.equal(
        detectInspectionOutcome(sample, 'completed'),
        'silent_ok',
        `Expected silent_ok for: ${sample}`
      );
    }

    const issueCases = [
      `[ISSUE_FOUND] 检测到网关异常`,
      `反向代理检查：OpenLucky 出现 nginx 502 报错`,
      `安全巡检发现 2 条高危告警，请核查`,
      `证书巡检：域名 api.example.com 证书已过期`,
      `证书将在 3 天后过期，请尽快续签`,
      `节点检查：东京 VPS 离线`,
      `发现 1 个异常：磁盘水位告警`,
      `检测到配置漂移，需要人工处理`,
      `定时巡检执行失败，无法连接目标主机`,
      `### 巡检结论与告警评估\n主节点无紧急告警，但检测到反代 nginx 502 错误`,
    ];
    for (const sample of issueCases) {
      assert.equal(
        detectInspectionOutcome(sample, 'completed'),
        'issue_found',
        `Expected issue_found for: ${sample}`
      );
    }

    assert.equal(detectInspectionOutcome('总体状态：健康（无紧急告警）', 'failed'), 'failed');
    assert.equal(
      detectInspectionOutcome('## 本周开源技术周报\n本周汇总了 3 个社区更新亮点供下周参考。', 'completed'),
      'normal'
    );
  });

  test('2. resolveRunOutcomeAndSilence enforces the full auto-archive decision matrix', () => {
    const finishedAt = 1765000000000;

    // only_on_issue + silent_ok -> autoArchived
    const r1 = resolveRunOutcomeAndSilence({
      notifyPolicy: 'only_on_issue',
      autoArchiveWhenClear: true,
      status: 'completed',
      summary: '总体状态：健康（无紧急告警）',
      finishedAt,
    });
    assert.equal(r1.outcome, 'silent_ok');
    assert.equal(r1.seenAt, finishedAt);
    assert.equal(r1.alertEmailStatus, 'skipped_ok');
    assert.equal(r1.shouldSendAlertEmail, false);
    assert.equal(r1.autoArchived, true);

    // only_on_issue + neutral normal (no issue signal) -> autoArchived
    const r2 = resolveRunOutcomeAndSilence({
      notifyPolicy: 'only_on_issue',
      autoArchiveWhenClear: true,
      status: 'completed',
      summary: '已完成例行核查，各服务运行在常规水位。',
      finishedAt,
    });
    assert.equal(r2.outcome, 'silent_ok');
    assert.equal(r2.seenAt, finishedAt);
    assert.equal(r2.alertEmailStatus, 'skipped_ok');
    assert.equal(r2.shouldSendAlertEmail, false);
    assert.equal(r2.autoArchived, true);

    // always + silent_ok + autoArchiveWhenClear=true -> autoArchived
    const r3 = resolveRunOutcomeAndSilence({
      notifyPolicy: 'always',
      autoArchiveWhenClear: true,
      status: 'completed',
      summary: '[ALL_CLEAR] 全部最新，无需升级。',
      finishedAt,
    });
    assert.equal(r3.outcome, 'silent_ok');
    assert.equal(r3.seenAt, finishedAt);
    assert.equal(r3.alertEmailStatus, 'skipped_ok');
    assert.equal(r3.shouldSendAlertEmail, false);
    assert.equal(r3.autoArchived, true);

    // always + normal (weekly report) -> stays pending/unread
    const r4 = resolveRunOutcomeAndSilence({
      notifyPolicy: 'always',
      autoArchiveWhenClear: true,
      status: 'completed',
      summary: '## 本周团队周报\n本周交付 5 项功能并总结下周排期。',
      finishedAt,
    });
    assert.equal(r4.outcome, 'normal');
    assert.equal(r4.seenAt, null);
    assert.equal(r4.autoArchived, false);

    // autoArchiveWhenClear=false -> NEVER auto-archives even on [ALL_CLEAR]
    const r5 = resolveRunOutcomeAndSilence({
      notifyPolicy: 'only_on_issue',
      autoArchiveWhenClear: false,
      status: 'completed',
      summary: '[ALL_CLEAR] 无异常',
      finishedAt,
    });
    assert.equal(r5.outcome, 'normal');
    assert.equal(r5.seenAt, null);
    assert.equal(r5.autoArchived, false);

    const r6 = resolveRunOutcomeAndSilence({
      notifyPolicy: 'always',
      autoArchiveWhenClear: false,
      status: 'completed',
      summary: '[ALL_CLEAR] 无异常',
      finishedAt,
    });
    assert.equal(r6.outcome, 'normal');
    assert.equal(r6.seenAt, null);
    assert.equal(r6.autoArchived, false);

    // hasActionableArtifacts=true -> forces issue_found and NEVER auto-archives
    const r7 = resolveRunOutcomeAndSilence({
      notifyPolicy: 'only_on_issue',
      autoArchiveWhenClear: true,
      status: 'completed',
      summary: '[ALL_CLEAR] 无异常',
      finishedAt,
      hasActionableArtifacts: true,
    });
    assert.equal(r7.outcome, 'issue_found');
    assert.equal(r7.seenAt, null);
    assert.equal(r7.autoArchived, false);
    assert.equal(r7.shouldSendAlertEmail, true);

    // status !== completed -> failed, never auto-archives
    const r8 = resolveRunOutcomeAndSilence({
      notifyPolicy: 'only_on_issue',
      autoArchiveWhenClear: true,
      status: 'failed',
      summary: '[ALL_CLEAR]',
      finishedAt,
    });
    assert.equal(r8.outcome, 'failed');
    assert.equal(r8.seenAt, null);
    assert.equal(r8.autoArchived, false);
    assert.equal(r8.shouldSendAlertEmail, true);
  });

  test('3. hasPendingActionableArtifacts blocks auto-archive when pending todo or pending approval exists', async () => {
    const harness = makeHarness();
    try {
      const roomId = 'room-assistant-main';
      insertRoom(harness.db, { id: roomId });

      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '带待办阻断验证巡检',
          goal: '巡检并按需创建待办',
          scheduleType: 'daily',
          timeHm: '09:00',
          targetType: 'room_message',
          roomId,
          roleId: 'chief',
          notifyPolicy: 'only_on_issue',
          autoArchiveWhenClear: true,
        }
      );

      // Case A: linked message has an active todo -> must stay pending as issue_found
      const msgWithTodo = generateId('msg');
      const runWithTodo = await runUnifiedScheduleNow(
        {
          db: harness.db,
          dsh: harness.dsh,
          dispatchRoomHook: async () => {
            const now = new Date().toISOString();
            insertAgentMessage(harness.db, {
              id: msgWithTodo,
              roomId,
              status: 'completed',
              content: '[ALL_CLEAR] 总体状态：健康（无紧急告警）',
              createdAt: now,
            });
            harness.db.db
              .prepare(`
                INSERT INTO agent_chat_todos (
                  id, room_id, message_id, title, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'todo', ?, ?)
              `)
              .run(generateId('todo'), roomId, msgWithTodo, '续签内部证书', now, now);
            return {
              roomId,
              messageId: msgWithTodo,
              status: 'completed',
              summary: '[ALL_CLEAR] 总体状态：健康（无紧急告警）',
            };
          },
        },
        { engine: 'local', id: saved.schedule.id }
      );
      assert.equal(
        hasPendingActionableArtifacts(harness.db, { roomId, messageId: msgWithTodo, runId: runWithTodo.run.id }),
        true
      );
      assert.equal(runWithTodo.run.outcome, 'issue_found');
      assert.equal(runWithTodo.run.seenAt, null);
      assert.equal(countUnreadScheduleResults(harness.db), 1);

      // Mark that todo completed -> subsequent clear run auto-archives cleanly
      harness.db.db
        .prepare("UPDATE agent_chat_todos SET status = 'done' WHERE message_id = ?")
        .run(msgWithTodo);

      const msgClean = generateId('msg');
      const runClean = await runUnifiedScheduleNow(
        {
          db: harness.db,
          dsh: harness.dsh,
          dispatchRoomHook: async () => {
            const now = new Date().toISOString();
            insertAgentMessage(harness.db, {
              id: msgClean,
              roomId,
              status: 'completed',
              content: '[ALL_CLEAR] 一切正常，无需处理',
              createdAt: now,
            });
            return {
              roomId,
              messageId: msgClean,
              status: 'completed',
              summary: '[ALL_CLEAR] 一切正常，无需处理',
            };
          },
        },
        { engine: 'local', id: saved.schedule.id }
      );
      assert.equal(runClean.run.outcome, 'silent_ok');
      assert.ok(runClean.run.seenAt > 0);
      assert.equal(countUnreadScheduleResults(harness.db), 1); // only the first run remains unread
    } finally {
      harness.close();
    }
  });

  test('4. E2E SQLite + HTTP API + SSE + Room Unread: auto_archive_when_clear CRUD, silent auto-archive, zero false unread, and issue retention', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-sched-auto-archive-e2e-'));
    const sentEmails = [];
    setInspectionEmailSender(async (payload) => {
      sentEmails.push(payload);
      return { ok: true };
    });

    const app = createApp({
      skipDotEnv: true,
      HOST: '127.0.0.1',
      PORT: 0,
      DATA_DIR: tmpDir,
      DEMO_MODE: 'true',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'TestPassword123!',
      ENABLE_SCHEDULER: 'false',
      DSH_API_TOKEN: '',
    });

    // Startup pre-binding check: scheduler.dispatchRoomHook MUST already be bound before any HTTP request
    assert.equal(
      typeof app.scheduler.dispatchRoomHook,
      'function',
      'createApp must pre-bind scheduler.dispatchRoomHook at startup'
    );

    const { port } = await app.start();
    let sse = null;
    try {
      const cookie = await loginSession(port);
      const authHeaders = { Cookie: cookie };

      // Mark room-assistant-main as read so unread baseline is 0
      const markReadRes = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/rooms/room-assistant-main/read',
        headers: authHeaders,
      });
      assert.equal(markReadRes.status, 200);

      sse = await openSseClient(port, cookie);
      await sse.waitForEvent((e) => e.event === 'ready');

      // 4a. Create schedule -> autoArchiveWhenClear defaults to true
      const createRes = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/schedules',
        headers: authHeaders,
        body: {
          engine: 'local',
          name: '12号机核心巡检',
          goal: '巡检主机、反代与证书状态',
          scheduleType: 'daily',
          timeHm: '08:00',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
          notifyPolicy: 'only_on_issue',
        },
      });
      assert.equal(createRes.status, 200);
      assert.equal(createRes.json.schedule.autoArchiveWhenClear, true);
      const scheduleId = createRes.json.schedule.id;

      // Update to false using snake_case and verify round-trip, then restore true
      const disableRes = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/schedules',
        headers: authHeaders,
        body: {
          engine: 'local',
          id: scheduleId,
          auto_archive_when_clear: false,
        },
      });
      assert.equal(disableRes.status, 200);
      assert.equal(disableRes.json.schedule.autoArchiveWhenClear, false);

      const reenableRes = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/schedules',
        headers: authHeaders,
        body: {
          engine: 'local',
          id: scheduleId,
          autoArchiveWhenClear: true,
        },
      });
      assert.equal(reenableRes.status, 200);
      assert.equal(reenableRes.json.schedule.autoArchiveWhenClear, true);

      // 4b. Trigger clear run -> auto-archived, pending empty, handled contains it, room unread stays 0
      const clearMsgId = generateId('msg');
      const clearSummary = [
        '### 巡检结论与告警评估',
        '- 总体状态：健康（无紧急告警）',
        '- 安全异常巡检正常，0 条异常，0 个告警，0 条待办，无需人工处理。',
      ].join('\n');

      app.scheduler.setDispatchRoomHook(async () => {
        const ts = new Date(Date.now() + 50).toISOString();
        insertAgentMessage(app.db, {
          id: clearMsgId,
          roomId: 'room-assistant-main',
          status: 'completed',
          content: clearSummary,
          routeMode: 'schedule',
          metaJson: JSON.stringify({ scheduleId, unattended: true }),
          createdAt: ts,
        });
        return {
          roomId: 'room-assistant-main',
          messageId: clearMsgId,
          status: 'completed',
          summary: clearSummary,
        };
      });

      const runClearRes = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/${encodeURIComponent(scheduleId)}/run`,
        headers: authHeaders,
        body: { engine: 'local' },
      });
      assert.equal(runClearRes.status, 200);
      const clearRunId = runClearRes.json.run.id;
      assert.equal(runClearRes.json.run.outcome, 'silent_ok');
      assert.ok(runClearRes.json.run.seenAt > 0);
      assert.equal(runClearRes.json.run.isUnread, false);
      assert.equal(sentEmails.length, 0);

      const clearSse = await sse.waitForEvent(
        (e) => e.event === 'schedules_changed' && e.data?.runId === clearRunId,
        3000
      );
      assert.equal(clearSse.data.autoArchived, true);
      assert.equal(clearSse.data.outcome, 'silent_ok');
      assert.equal(clearSse.data.unreadResultsCount, 0);

      // Verify GET /schedules/results?state=pending is empty & handled contains it
      const pendingClear = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=pending',
        headers: authHeaders,
      });
      assert.equal(pendingClear.status, 200);
      assert.equal(pendingClear.json.items.length, 0);
      assert.equal(pendingClear.json.unreadResultsCount, 0);

      const handledClear = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=handled',
        headers: authHeaders,
      });
      assert.equal(handledClear.status, 200);
      const handledItem = handledClear.json.items.find((it) => it.id === clearRunId);
      assert.ok(handledItem, 'auto-archived run should appear in state=handled');
      assert.equal(handledItem.outcome, 'silent_ok');
      assert.ok(handledItem.seenAt > 0);

      // Verify linked agent message meta_json has scheduleAutoArchived: true & silentOk: true
      const rawMsg = app.db.db
        .prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?')
        .get(clearMsgId);
      const parsedMeta = JSON.parse(rawMsg.meta_json);
      assert.equal(parsedMeta.scheduleAutoArchived, true);
      assert.equal(parsedMeta.silentOk, true);

      // Verify room-assistant-main unreadCount remains 0 (no false red badge!)
      const roomsAfterClear = await sendHttp(port, {
        path: '/api/agent-chat/rooms',
        headers: authHeaders,
      });
      assert.equal(roomsAfterClear.status, 200);
      const mainRoomAfterClear = roomsAfterClear.json.rooms.find((r) => r.id === 'room-assistant-main');
      assert.ok(mainRoomAfterClear);
      assert.equal(mainRoomAfterClear.unreadCount, 0);

      // 4c. Trigger issue run ([ISSUE_FOUND]) -> stays pending, unreadResultsCount >= 1
      const issueMsgId = generateId('msg');
      const issueSummary = '[ISSUE_FOUND] OpenLucky 反代出现 nginx 502 错误，请立即排查。';
      app.scheduler.setDispatchRoomHook(async () => {
        const ts = new Date(Date.now() + 100).toISOString();
        insertAgentMessage(app.db, {
          id: issueMsgId,
          roomId: 'room-assistant-main',
          status: 'completed',
          content: issueSummary,
          routeMode: 'schedule',
          metaJson: JSON.stringify({ scheduleId, unattended: true }),
          createdAt: ts,
        });
        return {
          roomId: 'room-assistant-main',
          messageId: issueMsgId,
          status: 'completed',
          summary: issueSummary,
        };
      });

      const runIssueRes = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/${encodeURIComponent(scheduleId)}/run`,
        headers: authHeaders,
        body: { engine: 'local' },
      });
      assert.equal(runIssueRes.status, 200);
      assert.equal(runIssueRes.json.run.outcome, 'issue_found');
      assert.equal(runIssueRes.json.run.seenAt, null);
      assert.equal(runIssueRes.json.run.isUnread, true);

      const pendingIssue = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=pending',
        headers: authHeaders,
      });
      assert.equal(pendingIssue.status, 200);
      assert.ok(pendingIssue.json.unreadResultsCount >= 1);
      assert.equal(pendingIssue.json.items.length, 1);
      assert.equal(pendingIssue.json.items[0].id, runIssueRes.json.run.id);
      assert.equal(pendingIssue.json.items[0].outcome, 'issue_found');

      const roomsAfterIssue = await sendHttp(port, {
        path: '/api/agent-chat/rooms',
        headers: authHeaders,
      });
      const mainRoomAfterIssue = roomsAfterIssue.json.rooms.find((r) => r.id === 'room-assistant-main');
      assert.equal(mainRoomAfterIssue.unreadCount, 1);
    } finally {
      setInspectionEmailSender(null);
      if (sse) sse.close();
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('5. createRoomScheduleDispatcher injects SILENT_PATROL_PROTOCOL_DIRECTIVE ([ALL_CLEAR]/[ISSUE_FOUND]) for both ACP and non-ACP tasks', async () => {
    const harness = makeHarness();
    try {
      insertRoom(harness.db, { id: 'room-assistant-main' });
      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '协议指令透传验证',
          goal: '核验核心服务健康状态',
          scheduleType: 'daily',
          timeHm: '08:00',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
          notifyPolicy: 'only_on_issue',
          autoArchiveWhenClear: true,
        }
      );

      const capturedSpecs = [];
      const liveMockDsh = {
        isLiveReady: () => true,
        getEffectiveConfig: () => ({
          defaultAcpModel: 'antigravity/gemini-3-flash',
          executionMode: 'dsh',
        }),
        fetchRoles: async () => [
          {
            id: 'chief',
            name: '主助理 · 小黑',
            title: 'Chief',
            defaultModel: 'antigravity/gemini-3-flash',
          },
        ],
        fetchModels: async () => [],
        createTask: async (spec) => {
          capturedSpecs.push(spec);
          return { id: `dsh_proto_${capturedSpecs.length}` };
        },
      };

      const dispatcher = createRoomScheduleDispatcher({ db: harness.db, dsh: liveMockDsh });
      await runUnifiedScheduleNow(
        { db: harness.db, dsh: liveMockDsh, dispatchRoomHook: dispatcher },
        { engine: 'local', id: saved.schedule.id }
      );

      assert.equal(capturedSpecs.length, 1);
      const specText = JSON.stringify(capturedSpecs[0]);
      assert.ok(specText.includes('[ALL_CLEAR]'), 'dispatcher must inject [ALL_CLEAR] protocol directive');
      assert.ok(specText.includes('[ISSUE_FOUND]'), 'dispatcher must inject [ISSUE_FOUND] protocol directive');
      assert.ok(SILENT_PATROL_PROTOCOL_DIRECTIVE.includes('[ALL_CLEAR]'));

      // Also verify direct buildUnattendedSchedulePrompt with autoArchiveWhenClear=true on notifyPolicy='always'
      const alwaysPrompt = buildUnattendedSchedulePrompt('检查上游更新', {
        scheduleName: '依赖检查',
        notifyPolicy: 'always',
        autoArchiveWhenClear: true,
      });
      assert.ok(alwaysPrompt.includes('[ALL_CLEAR]'));
      const noAutoArchiveAlwaysPrompt = buildUnattendedSchedulePrompt('每周周报', {
        scheduleName: '每周周报',
        notifyPolicy: 'always',
        autoArchiveWhenClear: false,
      });
      assert.ok(!noAutoArchiveAlwaysPrompt.includes('[ALL_CLEAR]'));
    } finally {
      harness.close();
    }
  });

  test('6. syncLiveRoomTasks immediately reconciles async schedule runs and auto-archives clean inbox_task auto_execute rooms', async () => {
    const harness = makeHarness();
    try {
      // 6a. Async schedule message transitioning to completed immediately reconciles run & auto-archives
      insertRoom(harness.db, { id: 'room-assistant-main' });
      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '异步即时结算巡检',
          goal: '巡检反代状态',
          scheduleType: 'daily',
          timeHm: '09:00',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
          notifyPolicy: 'only_on_issue',
        }
      );

      const schedMsgId = generateId('msg');
      const schedTaskId = 'dsh_sched_async_1';
      const triggered = await runUnifiedScheduleNow(
        {
          db: harness.db,
          dsh: harness.dsh,
          dispatchRoomHook: async () => {
            insertAgentMessage(harness.db, {
              id: schedMsgId,
              roomId: 'room-assistant-main',
              status: 'running',
              content: '正在执行定时巡检…',
              routeMode: 'schedule',
              dshTaskId: schedTaskId,
            });
            return {
              roomId: 'room-assistant-main',
              messageId: schedMsgId,
              dshTaskId: schedTaskId,
              status: 'running',
            };
          },
        },
        { engine: 'local', id: saved.schedule.id }
      );
      assert.equal(triggered.run.status, 'running');

      // 6b. inbox_task + auto_execute room (clean completion -> auto-archive room)
      const inboxRoomId = 'room-inbox-auto-clean';
      insertRoom(harness.db, {
        id: inboxRoomId,
        name: '自动处理 · 测试规则',
        kind: 'assistant',
        origin: 'inbox_task',
        archived: 0,
        settled: 0,
      });
      const autoMsgId = generateId('msg');
      const autoTaskId = 'dsh_auto_exec_1';
      insertAgentMessage(harness.db, {
        id: autoMsgId,
        roomId: inboxRoomId,
        status: 'running',
        content: '正在自动处理…',
        routeMode: 'auto_execute',
        dshTaskId: autoTaskId,
      });

      const mockLiveDsh = {
        isLiveReady: () => true,
        getTask: async (tid) => {
          if (tid === schedTaskId) {
            return {
              id: schedTaskId,
              status: 'completed',
              result: '### 巡检结论与告警评估\n总体状态：健康（无紧急告警），0 条异常，无需人工处理。',
            };
          }
          if (tid === autoTaskId) {
            return {
              id: autoTaskId,
              status: 'completed',
              result: '已自动完成缓存清理与状态复核，一切正常。',
            };
          }
          return null;
        },
        getTaskEvents: async () => [],
        getDashboard: async () => null,
        getTaskUsage: async () => null,
        getTaskArtifacts: async () => null,
      };

      // Trigger syncLiveRoomTasks for schedule room
      await syncLiveRoomTasks(
        harness.db,
        mockLiveDsh,
        'room-assistant-main',
        [
          {
            id: schedMsgId,
            roomId: 'room-assistant-main',
            senderType: 'agent',
            roleId: 'chief',
            status: 'running',
            content: '正在执行定时巡检…',
            routeMode: 'schedule',
            dshTaskId: schedTaskId,
            approval: null,
            reviewCard: null,
            usage: null,
            meta: {},
            traces: [],
          },
        ],
        { force: true }
      );

      // Immediately reconciled without waiting for 15s tick!
      const runRowAfter = harness.db.db
        .prepare('SELECT status, outcome, seen_at, alert_email_status FROM agent_chat_schedule_runs WHERE id = ?')
        .get(triggered.run.id);
      assert.equal(runRowAfter.status, 'completed');
      assert.equal(runRowAfter.outcome, 'silent_ok');
      assert.ok(runRowAfter.seen_at > 0);
      assert.equal(runRowAfter.alert_email_status, 'skipped_ok');
      assert.equal(countUnreadScheduleResults(harness.db), 0);

      const schedMsgAfter = harness.db.db
        .prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?')
        .get(schedMsgId);
      assert.equal(JSON.parse(schedMsgAfter.meta_json).scheduleAutoArchived, true);

      // Trigger syncLiveRoomTasks for inbox_task auto_execute room (clean -> auto-archived)
      await syncLiveRoomTasks(
        harness.db,
        mockLiveDsh,
        inboxRoomId,
        [
          {
            id: autoMsgId,
            roomId: inboxRoomId,
            senderType: 'agent',
            roleId: 'chief',
            status: 'running',
            content: '正在自动处理…',
            routeMode: 'auto_execute',
            dshTaskId: autoTaskId,
            approval: null,
            reviewCard: null,
            usage: null,
            meta: {},
            traces: [],
          },
        ],
        { force: true }
      );

      const inboxRoomAfter = harness.db.db
        .prepare('SELECT archived, settled FROM agent_chat_rooms WHERE id = ?')
        .get(inboxRoomId);
      assert.equal(Number(inboxRoomAfter.archived), 1);
      assert.equal(Number(inboxRoomAfter.settled), 0);

      // 6c. inbox_task + auto_execute room WITH pending todo must NOT be auto-archived
      const blockedInboxRoomId = 'room-inbox-auto-blocked';
      insertRoom(harness.db, {
        id: blockedInboxRoomId,
        name: '自动处理 · 待办未完成',
        kind: 'assistant',
        origin: 'inbox_task',
        archived: 0,
        settled: 0,
      });
      const blockedMsgId = generateId('msg');
      const blockedTaskId = 'dsh_auto_exec_blocked';
      const nowStr = new Date().toISOString();
      insertAgentMessage(harness.db, {
        id: blockedMsgId,
        roomId: blockedInboxRoomId,
        status: 'running',
        content: '正在自动处理…',
        routeMode: 'auto_execute',
        dshTaskId: blockedTaskId,
        createdAt: nowStr,
      });
      harness.db.db
        .prepare(
          "INSERT INTO agent_chat_todos (id, room_id, message_id, title, status, created_at, updated_at) VALUES (?, ?, '', '人工复核配置', 'todo', ?, ?)"
        )
        .run(generateId('todo'), blockedInboxRoomId, nowStr, nowStr);

      await syncLiveRoomTasks(
        harness.db,
        {
          ...mockLiveDsh,
          getTask: async () => ({
            id: blockedTaskId,
            status: 'completed',
            result: '已创建后续待办供人工复核。',
          }),
        },
        blockedInboxRoomId,
        [
          {
            id: blockedMsgId,
            roomId: blockedInboxRoomId,
            senderType: 'agent',
            roleId: 'chief',
            status: 'running',
            content: '正在自动处理…',
            routeMode: 'auto_execute',
            dshTaskId: blockedTaskId,
            approval: null,
            reviewCard: null,
            usage: null,
            meta: {},
            traces: [],
          },
        ],
        { force: true }
      );

      const blockedRoomAfter = harness.db.db
        .prepare('SELECT archived, settled FROM agent_chat_rooms WHERE id = ?')
        .get(blockedInboxRoomId);
      assert.equal(Number(blockedRoomAfter.archived), 0);

      // Verify listScheduleResults confirms 0 pending
      const resCheck = listScheduleResults(harness.db, { state: 'pending' });
      assert.equal(resCheck.items.length, 0);
    } finally {
      harness.close();
    }
  });
});
