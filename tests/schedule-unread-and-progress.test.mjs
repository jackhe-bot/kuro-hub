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
import { ensureAgentChatSchema } from '../server/routes/agent-chat.mjs';
import {
  SHANGHAI_OFFSET_MS,
  countUnreadScheduleResults,
  ensureScheduleSchema,
  getScheduleRunDetail,
  linkScheduleRunFollowupRoom,
  listScheduleResults,
  listScheduleRuns,
  listUnifiedSchedules,
  markAllScheduleResultsSeen,
  markScheduleAllRunsSeen,
  markScheduleRunSeen,
  markScheduleRunUnseen,
  runUnifiedScheduleNow,
  saveUnifiedSchedule,
} from '../server/agent-schedules.mjs';

function makeHarness({ initScheduleSchema = true } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-sched-unread-'));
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

function insertRoom(db, { id = 'room-assistant-main', name = '主助理 · 小黑', kind = 'assistant', defaultRoleId = 'chief' } = {}) {
  const now = new Date().toISOString();
  db.db
    .prepare(`
      INSERT OR REPLACE INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        kind, origin, created_at, updated_at
      ) VALUES (?, ?, '', ?, ?, ?, 'manual', ?, ?)
    `)
    .run(id, name, defaultRoleId, JSON.stringify([defaultRoleId]), kind, now, now);
}

function insertAgentMessage(
  db,
  { id, roomId, roleId = 'chief', status = 'running', content = '', traces = [], dshTaskId = '' }
) {
  const now = new Date().toISOString();
  db.db
    .prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, '', 'null', 'schedule', '定时触发', ?, 0, '', ?, 'null', 'null', 'null', '{}', ?, ?)
    `)
    .run(id, roomId, roleId, roleId, roleId, content, status, dshTaskId, JSON.stringify(traces), now, now);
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

describe('Scheduled Tasks Unread Results (seen_at) & Live Progress Telemetry', () => {
  test('migrates legacy agent_chat_schedule_runs with seen_at backfill and tracks new completed/failed runs as unread', async () => {
    const harness = makeHarness({ initScheduleSchema: false });
    try {
      insertRoom(harness.db);

      // Simulate legacy DB schema BEFORE seen_at existed
      const nowIso = new Date().toISOString();
      const histStart = Date.now() - 3600_000;
      const histFinish = histStart + 5000;
      harness.db.db.exec(`
        CREATE TABLE agent_chat_schedules (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          goal TEXT NOT NULL,
          schedule_type TEXT NOT NULL,
          cron_expr TEXT DEFAULT '',
          interval_minutes INTEGER DEFAULT 0,
          time_hm TEXT DEFAULT '09:00',
          date_ymd TEXT DEFAULT '',
          weekday INTEGER DEFAULT 1,
          target_type TEXT NOT NULL DEFAULT 'room_message',
          room_id TEXT DEFAULT '',
          role_id TEXT DEFAULT 'chief',
          model TEXT DEFAULT '',
          effort TEXT DEFAULT 'medium',
          enabled INTEGER NOT NULL DEFAULT 1,
          finished INTEGER NOT NULL DEFAULT 0,
          next_run_at INTEGER,
          last_run_at INTEGER,
          last_status TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE agent_chat_schedule_runs (
          id TEXT PRIMARY KEY,
          schedule_id TEXT NOT NULL,
          title TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          finished_at INTEGER,
          status TEXT NOT NULL,
          room_id TEXT DEFAULT '',
          message_id TEXT DEFAULT '',
          dsh_task_id TEXT DEFAULT '',
          model TEXT DEFAULT '',
          summary TEXT DEFAULT '',
          error TEXT DEFAULT ''
        );
      `);

      harness.db.db
        .prepare(`
          INSERT INTO agent_chat_schedules (
            id, name, goal, schedule_type, time_hm, target_type, room_id, role_id,
            enabled, finished, next_run_at, last_run_at, last_status, created_at, updated_at
          ) VALUES ('sched_legacy_1', '历史巡检', '历史巡检目标', 'daily', '09:00', 'room_message', 'room-assistant-main', 'chief', 1, 0, NULL, ?, 'completed', ?, ?)
        `)
        .run(histStart, nowIso, nowIso);

      harness.db.db
        .prepare(`
          INSERT INTO agent_chat_schedule_runs (
            id, schedule_id, title, started_at, finished_at, status, room_id, summary, error
          ) VALUES
            ('srun_hist_ok', 'sched_legacy_1', '[定时] 历史巡检', ?, ?, 'completed', 'room-assistant-main', '历史成功', ''),
            ('srun_hist_fail', 'sched_legacy_1', '[定时] 历史巡检', ?, NULL, 'failed', 'room-assistant-main', '', '历史失败')
        `)
        .run(histStart, histFinish, histStart + 10_000);

      // Trigger smooth online migration
      ensureScheduleSchema(harness.db);

      // Verify seen_at column exists & historical rows were backfilled cleanly
      const cols = harness.db.db.prepare('PRAGMA table_info(agent_chat_schedule_runs)').all();
      assert.ok(cols.some((c) => c.name === 'seen_at'));

      const okHist = harness.db.db
        .prepare('SELECT seen_at FROM agent_chat_schedule_runs WHERE id = ?')
        .get('srun_hist_ok');
      const failHist = harness.db.db
        .prepare('SELECT seen_at FROM agent_chat_schedule_runs WHERE id = ?')
        .get('srun_hist_fail');
      assert.equal(okHist.seen_at, histFinish);
      assert.equal(failHist.seen_at, histStart + 10_000);

      // Historical backfilled runs MUST NOT inflate unread badge on deploy
      assert.equal(countUnreadScheduleResults(harness.db), 0);

      // Run 1: new completed run -> unread becomes 1
      const okRun = await runUnifiedScheduleNow(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', id: 'sched_legacy_1' }
      );
      assert.equal(okRun.run.status, 'completed');
      assert.equal(okRun.run.seenAt, null);
      assert.equal(okRun.run.isUnread, true);
      assert.equal(countUnreadScheduleResults(harness.db), 1);

      // Run 2: new failed run -> unread becomes 2
      const failRun = await runUnifiedScheduleNow(
        {
          db: harness.db,
          dsh: harness.dsh,
          dispatchRoomHook: async () => {
            throw new Error('模拟执行异常');
          },
        },
        { engine: 'local', id: 'sched_legacy_1' }
      );
      assert.equal(failRun.run.status, 'failed');
      assert.equal(failRun.run.seenAt, null);
      assert.equal(failRun.run.isUnread, true);
      assert.equal(countUnreadScheduleResults(harness.db), 2);

      // listUnifiedSchedules reports top-level unreadResultsCount + per-schedule unreadRunCount
      const listed = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      assert.equal(listed.unreadResultsCount, 2);
      const legacySched = listed.items.find((it) => it.id === 'sched_legacy_1');
      assert.ok(legacySched);
      assert.equal(legacySched.unreadRunCount, 2);

      // listScheduleRuns exposes seenAt & isUnread accurately
      const runs = await listScheduleRuns(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', id: 'sched_legacy_1' }
      );
      const byId = new Map(runs.items.map((r) => [r.id, r]));
      assert.equal(byId.get(okRun.run.id).isUnread, true);
      assert.equal(byId.get(okRun.run.id).seenAt, null);
      assert.equal(byId.get(failRun.run.id).isUnread, true);
      assert.equal(byId.get('srun_hist_ok').isUnread, false);
      assert.equal(byId.get('srun_hist_ok').seenAt, histFinish);

      // Direct helper markScheduleRunSeen & markScheduleAllRunsSeen
      const seenOne = markScheduleRunSeen(harness.db, okRun.run.id);
      assert.equal(seenOne.ok, true);
      assert.equal(seenOne.runId, okRun.run.id);
      assert.equal(seenOne.unreadResultsCount, 1);

      const seenAll = markScheduleAllRunsSeen(harness.db, 'sched_legacy_1');
      assert.equal(seenAll.ok, true);
      assert.equal(seenAll.scheduleId, 'sched_legacy_1');
      assert.equal(seenAll.unreadResultsCount, 0);
      assert.equal(countUnreadScheduleResults(harness.db), 0);
    } finally {
      harness.close();
    }
  });

  test('enriches activeRun with live progress telemetry (elapsedMs, traceCount, currentStep, recentSteps) from linked running message traces and streaming content', async () => {
    const harness = makeHarness();
    try {
      const roomId = 'room-assistant-main';
      insertRoom(harness.db, { id: roomId, name: '主助理 · 小黑' });

      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '实时进度遥测验证',
          goal: '巡检 PVE、OpenLucky 证书与 Headscale 节点',
          scheduleType: 'daily',
          timeHm: '08:00',
          targetType: 'room_message',
          roomId,
          roleId: 'chief',
        }
      );
      const scheduleId = saved.schedule.id;
      const msgId = generateId('msg');

      const traces = [
        { tool: 'hub_system_overview', output: '已采集 3 台 PVE 主机在线状态与负载', at: '2026-12-13T10:00:01.000Z' },
        { tool: 'mcp_read_snapshot', output: '正在核验 OpenLucky 站点 SSL 证书剩余天数', at: '2026-12-13T10:00:04.000Z' },
        { kind: 'thought', output: '已发现 1 个节点延迟偏高，继续检测 Headscale DERP 链路', at: '2026-12-13T10:00:08.000Z' },
        {
          tool: 'workspace_analyzer',
          output: '正在汇总全部 4 项基础设施指标并生成结构化 Markdown 巡检报告，附加建议人工后续操作清单以供复核和进一步确认处理方案',
          at: '2026-12-13T10:00:12.000Z',
        },
      ];

      const triggered = await runUnifiedScheduleNow(
        {
          db: harness.db,
          dsh: harness.dsh,
          dispatchRoomHook: async () => {
            insertAgentMessage(harness.db, {
              id: msgId,
              roomId,
              status: 'running',
              content: '正在执行定时巡检…',
              traces,
            });
            return {
              roomId,
              messageId: msgId,
              status: 'running',
              summary: '已派发',
            };
          },
        },
        { engine: 'local', id: scheduleId }
      );
      assert.equal(triggered.run.status, 'running');

      // Backdate started_at by 12.5s to assert elapsedMs calculation
      const fakeStartedAt = Date.now() - 12_500;
      harness.db.db
        .prepare('UPDATE agent_chat_schedule_runs SET started_at = ? WHERE id = ?')
        .run(fakeStartedAt, triggered.run.id);

      const listWithTraces = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      const itemWithTraces = listWithTraces.items.find((i) => i.id === scheduleId);
      assert.ok(itemWithTraces);
      assert.equal(itemWithTraces.isRunningNow, true);
      assert.ok(itemWithTraces.activeRun);
      assert.equal(itemWithTraces.activeRun.startedAt, fakeStartedAt);
      assert.ok(itemWithTraces.activeRun.elapsedMs >= 12_000);
      assert.equal(itemWithTraces.activeRun.traceCount, 4);
      assert.ok(itemWithTraces.activeRun.currentStep.length > 0);
      assert.ok(itemWithTraces.activeRun.currentStep.length <= 80);
      assert.match(itemWithTraces.activeRun.currentStep, /workspace_analyzer/);
      assert.equal(itemWithTraces.activeRun.recentSteps.length, 3);
      assert.equal(itemWithTraces.activeRun.recentSteps[0].at, '2026-12-13T10:00:04.000Z');
      assert.equal(itemWithTraces.activeRun.recentSteps[2].at, '2026-12-13T10:00:12.000Z');
      for (const step of itemWithTraces.activeRun.recentSteps) {
        assert.ok(typeof step.label === 'string' && step.label.length > 0 && step.label.length <= 80);
        assert.ok(typeof step.at === 'string' && step.at.length > 0);
      }

      // Fallback 1: no traces, streaming content present
      harness.db.db
        .prepare('UPDATE agent_chat_messages SET traces_json = ?, content = ? WHERE id = ?')
        .run('[]', '# 巡检\n正在检测 12 号机磁盘水位与反代证书到期状态…\n第二行详情', msgId);

      const listStreaming = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      const itemStreaming = listStreaming.items.find((i) => i.id === scheduleId);
      assert.equal(itemStreaming.activeRun.traceCount, 0);
      assert.deepEqual(itemStreaming.activeRun.recentSteps, []);
      assert.equal(itemStreaming.activeRun.currentStep, '正在检测 12 号机磁盘水位与反代证书到期状态…');

      // Fallback 2: empty traces & empty content & empty summary -> default message
      harness.db.db
        .prepare('UPDATE agent_chat_messages SET traces_json = ?, content = ? WHERE id = ?')
        .run('[]', '', msgId);
      harness.db.db
        .prepare('UPDATE agent_chat_schedule_runs SET summary = ? WHERE id = ?')
        .run('', triggered.run.id);

      const listFallback = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      const itemFallback = listFallback.items.find((i) => i.id === scheduleId);
      assert.equal(itemFallback.activeRun.currentStep, '正在无人值守执行中…');
    } finally {
      harness.close();
    }
  });

  test('E2E REST + SSE: seen endpoints decrement/zero unreadResultsCount and emit schedules_changed SSE, reflected in bootstrap & rooms', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-sched-unread-e2e-'));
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
    const { port } = await app.start();
    let sse = null;
    try {
      const cookie = await loginSession(port);
      const authHeaders = { Cookie: cookie };

      const initBoot = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
      assert.equal(initBoot.status, 200);
      assert.equal(initBoot.json.unreadScheduleResultsCount, 0);

      sse = await openSseClient(port, cookie);
      assert.equal(sse.status, 200);
      await sse.waitForEvent((e) => e.event === 'ready');

      // Create a schedule
      const createRes = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/schedules',
        headers: authHeaders,
        body: {
          engine: 'local',
          name: 'E2E 未读红点校验',
          goal: '输出一份精简的系统健康巡检摘要',
          scheduleType: 'daily',
          timeHm: '09:30',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
        },
      });
      assert.equal(createRes.status, 200);
      const scheduleId = createRes.json.schedule.id;

      // Run 1 -> completes synchronously in demo mode and emits schedules_changed with unreadResultsCount === 1
      const run1 = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/${encodeURIComponent(scheduleId)}/run`,
        headers: authHeaders,
        body: { engine: 'local' },
      });
      assert.equal(run1.status, 200);
      const run1Id = run1.json.run.id;
      assert.equal(run1.json.run.isUnread, true);

      const ev1 = await sse.waitForEvent(
        (e) => e.event === 'schedules_changed' && e.data?.runId === run1Id && e.data?.status === 'completed',
        3000
      );
      assert.equal(ev1.data.unreadResultsCount, 1);

      // Run 2 -> unreadResultsCount === 2
      const run2 = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/${encodeURIComponent(scheduleId)}/run`,
        headers: authHeaders,
        body: { engine: 'local' },
      });
      assert.equal(run2.status, 200);
      const run2Id = run2.json.run.id;

      const ev2 = await sse.waitForEvent(
        (e) => e.event === 'schedules_changed' && e.data?.runId === run2Id && e.data?.status === 'completed',
        3000
      );
      assert.equal(ev2.data.unreadResultsCount, 2);

      // Verify GET /schedules, /bootstrap, /rooms all report 2 unread schedule results
      const schedList = await sendHttp(port, { path: '/api/agent-chat/schedules', headers: authHeaders });
      assert.equal(schedList.status, 200);
      assert.equal(schedList.json.unreadResultsCount, 2);
      const schedItem = schedList.json.items.find((i) => i.id === scheduleId);
      assert.equal(schedItem.unreadRunCount, 2);

      const bootMid = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
      assert.equal(bootMid.status, 200);
      assert.equal(bootMid.json.unreadScheduleResultsCount, 2);

      const roomsMid = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
      assert.equal(roomsMid.status, 200);
      assert.equal(roomsMid.json.unreadScheduleResultsCount, 2);

      // Mark single run seen -> unreadResultsCount drops to 1 and emits schedules_changed
      const seen1 = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/runs/${encodeURIComponent(run1Id)}/seen`,
        headers: authHeaders,
      });
      assert.equal(seen1.status, 200);
      assert.equal(seen1.json.ok, true);
      assert.equal(seen1.json.runId, run1Id);
      assert.equal(seen1.json.unreadResultsCount, 1);

      const evSeen1 = await sse.waitForEvent(
        (e) => e.event === 'schedules_changed' && e.data?.action === 'seen' && e.data?.runId === run1Id,
        3000
      );
      assert.equal(evSeen1.data.unreadResultsCount, 1);

      // Mark all runs for schedule seen -> unreadResultsCount drops to 0 and emits schedules_changed
      const seenAll = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/${encodeURIComponent(scheduleId)}/seen`,
        headers: authHeaders,
      });
      assert.equal(seenAll.status, 200);
      assert.equal(seenAll.json.ok, true);
      assert.equal(seenAll.json.scheduleId, scheduleId);
      assert.equal(seenAll.json.unreadResultsCount, 0);

      const evSeenAll = await sse.waitForEvent(
        (e) => e.event === 'schedules_changed' && e.data?.action === 'seen_all' && e.data?.scheduleId === scheduleId,
        3000
      );
      assert.equal(evSeenAll.data.unreadResultsCount, 0);

      const bootAfter = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
      assert.equal(bootAfter.status, 200);
      assert.equal(bootAfter.json.unreadScheduleResultsCount, 0);
    } finally {
      if (sse) sse.close();
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Frontend app.js uses Inbox-style red unread badge for 定时任务, never shows schedulesLabel (5/5), handles SSE + custom event, and bumps cache-busters to 20261213v159', () => {
    const appPath = path.resolve(process.cwd(), 'public/js/app.js');
    const src = fs.readFileSync(appPath, 'utf8');

    // Never renders schedulesLabel / 5/5 on agent-schedules
    assert.doesNotMatch(src, /setBadge\('agent-schedules'/);
    assert.doesNotMatch(src, /schedulesLabel\s*=\s*st\s*>\s*0/);

    // Renders red unread badge matching Inbox style on #navChatSchedules
    assert.match(src, /class="chat-sb-inbox-badge is-urgent mono" id="sidebarSchedulesBadge"/);
    assert.match(src, /function syncSidebarSchedulesBadge/);
    assert.match(src, /unreadScheduleResultsCount/);

    // Subscribes to schedules_changed SSE & homenet:schedules-unread custom event
    assert.match(src, /'schedules_changed'/);
    assert.match(src, /if \(evType === 'schedules_changed'\)/);
    assert.match(src, /window\.addEventListener\('homenet:schedules-unread'/);

    // Cache-buster updated to >= 20261213v159 for all 5 target view modules
    assert.match(src, /from '\.\/views\/agent-chat\.js\?v=2026121\dv1\d\d'/);
    assert.match(src, /'agent-chat': '\.\/views\/agent-chat\.js\?v=2026121\dv1\d\d'/);
    assert.match(src, /'agent-schedules': '\.\/views\/agent-schedules\.js\?v=20261213v159'/);
    assert.match(src, /'agent-artifacts': '\.\/views\/agent-artifacts\.js\?v=20261213v159'/);
    assert.match(src, /'agent-usage': '\.\/views\/agent-usage\.js\?v=20261213v159'/);
    assert.match(src, /'agent-settings': '\.\/views\/agent-settings\.js\?v=20261213v159'/);
  });

  test('E2E Results Workbench API: listScheduleResults filtering (state/status/search), seen-all, unseen + SSE schedules_changed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-sched-workbench-e2e-'));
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
    const { port } = await app.start();
    let sse = null;
    try {
      const cookie = await loginSession(port);
      const authHeaders = { Cookie: cookie };

      sse = await openSseClient(port, cookie);
      assert.equal(sse.status, 200);
      await sse.waitForEvent((e) => e.event === 'ready');

      // Create two distinct schedules
      const s1Res = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/schedules',
        headers: authHeaders,
        body: {
          engine: 'local',
          name: 'SSL证书巡检计划',
          goal: '检查域名证书剩余天数',
          scheduleType: 'daily',
          timeHm: '08:00',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
        },
      });
      assert.equal(s1Res.status, 200);
      const sched1Id = s1Res.json.schedule.id;

      const s2Res = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/schedules',
        headers: authHeaders,
        body: {
          engine: 'local',
          name: 'PVE节点磁盘告警',
          goal: '检查 PVE 存储水位并汇报',
          scheduleType: 'daily',
          timeHm: '09:00',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
        },
      });
      assert.equal(s2Res.status, 200);
      const sched2Id = s2Res.json.schedule.id;

      // Trigger one completed run on sched1
      const runOkRes = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/${encodeURIComponent(sched1Id)}/run`,
        headers: authHeaders,
        body: { engine: 'local' },
      });
      assert.equal(runOkRes.status, 200);
      const runOkId = runOkRes.json.run.id;

      // Trigger another run on sched2, then mark it as failed directly in DB to verify status=failed filtering
      const runFailRes = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/${encodeURIComponent(sched2Id)}/run`,
        headers: authHeaders,
        body: { engine: 'local' },
      });
      assert.equal(runFailRes.status, 200);
      const runFailId = runFailRes.json.run.id;

      app.db.db
        .prepare("UPDATE agent_chat_schedule_runs SET status = 'failed', error = 'PVE_DISK_CRITICAL_95PCT' WHERE id = ?")
        .run(runFailId);

      // 1. GET /results?state=pending -> both runs returned, pendingCount === 2, handledCount === 0
      const pendRes = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=pending',
        headers: authHeaders,
      });
      assert.equal(pendRes.status, 200);
      assert.equal(pendRes.json.ok, true);
      assert.equal(pendRes.json.pendingCount, 2);
      assert.equal(pendRes.json.handledCount, 0);
      assert.equal(pendRes.json.total, 2);
      assert.equal(pendRes.json.items.length, 2);
      const okItem = pendRes.json.items.find((x) => x.id === runOkId);
      const failItem = pendRes.json.items.find((x) => x.id === runFailId);
      assert.ok(okItem);
      assert.ok(failItem);
      assert.equal(okItem.scheduleName, 'SSL证书巡检计划');
      assert.equal(okItem.roleId, 'chief');
      assert.equal(okItem.isPending, true);
      assert.equal(okItem.isUnread, true);
      assert.equal(failItem.scheduleName, 'PVE节点磁盘告警');
      assert.equal(failItem.status, 'failed');

      // 2. Filter by status=failed & status=completed
      const failedOnly = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=pending&status=failed',
        headers: authHeaders,
      });
      assert.equal(failedOnly.status, 200);
      assert.equal(failedOnly.json.total, 1);
      assert.equal(failedOnly.json.items[0].id, runFailId);

      const completedOnly = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=pending&status=completed',
        headers: authHeaders,
      });
      assert.equal(completedOnly.status, 200);
      assert.equal(completedOnly.json.total, 1);
      assert.equal(completedOnly.json.items[0].id, runOkId);

      // 3. Filter by search keyword (matches scheduleName or error)
      const searchByName = await sendHttp(port, {
        path: `/api/agent-chat/schedules/results?state=pending&search=${encodeURIComponent('SSL证书')}`,
        headers: authHeaders,
      });
      assert.equal(searchByName.status, 200);
      assert.equal(searchByName.json.total, 1);
      assert.equal(searchByName.json.items[0].id, runOkId);

      const searchByErr = await sendHttp(port, {
        path: `/api/agent-chat/schedules/results?state=pending&search=${encodeURIComponent('CRITICAL_95PCT')}`,
        headers: authHeaders,
      });
      assert.equal(searchByErr.status, 200);
      assert.equal(searchByErr.json.total, 1);
      assert.equal(searchByErr.json.items[0].id, runFailId);

      // 4. Mark one handled -> pendingCount=1, handledCount=1, visible in state=handled
      const markOne = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/runs/${encodeURIComponent(runOkId)}/seen`,
        headers: authHeaders,
      });
      assert.equal(markOne.status, 200);
      assert.equal(markOne.json.unreadResultsCount, 1);

      const handledList = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=handled',
        headers: authHeaders,
      });
      assert.equal(handledList.status, 200);
      assert.equal(handledList.json.pendingCount, 1);
      assert.equal(handledList.json.handledCount, 1);
      assert.equal(handledList.json.items.length, 1);
      assert.equal(handledList.json.items[0].id, runOkId);
      assert.equal(handledList.json.items[0].isPending, false);
      assert.ok(handledList.json.items[0].seenAt > 0);

      // 5. Restore handled run back to pending via /runs/:runId/unseen + SSE broadcast
      const restoreRes = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/runs/${encodeURIComponent(runOkId)}/unseen`,
        headers: authHeaders,
      });
      assert.equal(restoreRes.status, 200);
      assert.equal(restoreRes.json.ok, true);
      assert.equal(restoreRes.json.runId, runOkId);
      assert.equal(restoreRes.json.seenAt, null);
      assert.equal(restoreRes.json.unreadResultsCount, 2);

      const evUnseen = await sse.waitForEvent(
        (e) => e.event === 'schedules_changed' && e.data?.action === 'unseen' && e.data?.runId === runOkId,
        3000
      );
      assert.equal(evUnseen.data.unreadResultsCount, 2);

      // 6. Batch mark all pending handled via /results/seen-all + SSE broadcast
      const seenAllRes = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/schedules/results/seen-all',
        headers: authHeaders,
      });
      assert.equal(seenAllRes.status, 200);
      assert.equal(seenAllRes.json.ok, true);
      assert.equal(seenAllRes.json.markedCount, 2);
      assert.equal(seenAllRes.json.unreadResultsCount, 0);

      const evSeenAllResults = await sse.waitForEvent(
        (e) => e.event === 'schedules_changed' && e.data?.action === 'seen_all_results',
        3000
      );
      assert.equal(evSeenAllResults.data.unreadResultsCount, 0);
      assert.equal(evSeenAllResults.data.markedCount, 2);

      const afterAll = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=pending',
        headers: authHeaders,
      });
      assert.equal(afterAll.status, 200);
      assert.equal(afterAll.json.pendingCount, 0);
      assert.equal(afterAll.json.handledCount, 2);
      assert.equal(afterAll.json.items.length, 0);

      // Verify direct exported helpers too
      const directAll = listScheduleResults(app.db, { state: 'all' });
      assert.equal(directAll.total, 2);
      const directUnseen = markScheduleRunUnseen(app.db, runFailId);
      assert.equal(directUnseen.unreadResultsCount, 1);
      const directBatch = markAllScheduleResultsSeen(app.db);
      assert.equal(directBatch.markedCount, 1);
      assert.equal(directBatch.unreadResultsCount, 0);
    } finally {
      if (sse) sse.close();
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Frontend agent-chat.js implements dual-tab workbench, explicit mark-handled buttons, and NEVER auto-marks seen on modal preview', () => {
    const viewPath = path.resolve(process.cwd(), 'public/js/views/agent-chat.js');
    const src = fs.readFileSync(viewPath, 'utf8');

    // Dual-tab header & workbench controls
    assert.match(src, /data-sched-main-tab="results"/);
    assert.match(src, /data-sched-main-tab="plans"/);
    assert.match(src, /id="acBtnSchedMarkAllHandled"/);
    assert.match(src, /data-sched-res-view=/);
    assert.match(src, /data-sched-res-chat=/);
    assert.match(src, /data-sched-res-done=/);
    assert.match(src, /data-sched-res-restore=/);

    // Explicit handle/restore buttons inside Left-Cards x Right-Result modal
    assert.match(src, /function openScheduleRunsModal\(item, \{ initialRunId = '' \} = \{\}\)/);
    assert.match(src, /id="acBtnHistMarkHandled"/);
    assert.match(src, /id="acBtnHistRestorePending"/);

    // Critical A2 rule: previewing/selecting in modal must NOT auto-mark seen
    assert.doesNotMatch(src, /markRunAsSeen\(/);
  });

  test('followup_room_id migration, linkScheduleRunFollowupRoom persistence, deleted-room invalidation, legacy fallback, and E2E POST /rooms sourceScheduleRunId', async () => {
    const harness = makeHarness({ initScheduleSchema: false });
    try {
      insertRoom(harness.db);

      // Legacy table WITHOUT followup_room_id column
      const nowIso = new Date().toISOString();
      const startedAt = Date.UTC(2026, 11, 14, 1, 30, 0); // 2026-12-14 09:30 Asia/Shanghai
      const finishedAt = startedAt + 12_000;
      harness.db.db.exec(`
        CREATE TABLE agent_chat_schedules (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          goal TEXT NOT NULL,
          schedule_type TEXT NOT NULL,
          cron_expr TEXT DEFAULT '',
          interval_minutes INTEGER DEFAULT 0,
          time_hm TEXT DEFAULT '09:00',
          date_ymd TEXT DEFAULT '',
          weekday INTEGER DEFAULT 1,
          target_type TEXT NOT NULL DEFAULT 'room_message',
          room_id TEXT DEFAULT '',
          role_id TEXT DEFAULT 'chief',
          model TEXT DEFAULT '',
          effort TEXT DEFAULT 'medium',
          enabled INTEGER NOT NULL DEFAULT 1,
          finished INTEGER NOT NULL DEFAULT 0,
          next_run_at INTEGER,
          last_run_at INTEGER,
          last_status TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE agent_chat_schedule_runs (
          id TEXT PRIMARY KEY,
          schedule_id TEXT NOT NULL,
          title TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          finished_at INTEGER,
          status TEXT NOT NULL,
          room_id TEXT DEFAULT '',
          message_id TEXT DEFAULT '',
          dsh_task_id TEXT DEFAULT '',
          model TEXT DEFAULT '',
          summary TEXT DEFAULT '',
          error TEXT DEFAULT '',
          seen_at INTEGER DEFAULT NULL,
          outcome TEXT NOT NULL DEFAULT 'normal',
          alert_email_status TEXT NOT NULL DEFAULT ''
        );
      `);

      harness.db.db
        .prepare(`
          INSERT INTO agent_chat_schedules (
            id, name, goal, schedule_type, time_hm, target_type, room_id, role_id,
            enabled, finished, next_run_at, last_run_at, last_status, created_at, updated_at
          ) VALUES ('sched_followup_1', '证书巡检跟进测试', '检查 SSL 证书', 'daily', '09:30', 'room_message', 'room-assistant-main', 'chief', 1, 0, NULL, ?, 'completed', ?, ?)
        `)
        .run(startedAt, nowIso, nowIso);

      harness.db.db
        .prepare(`
          INSERT INTO agent_chat_schedule_runs (
            id, schedule_id, title, started_at, finished_at, status, room_id, summary, error, seen_at
          ) VALUES
            ('srun_followup_1', 'sched_followup_1', '[定时] 证书巡检跟进测试', ?, ?, 'completed', 'room-assistant-main', '发现 1 张证书临期', '', NULL),
            ('srun_legacy_room', 'sched_followup_1', '[定时] 证书巡检跟进测试', ?, ?, 'completed', 'room-assistant-main', '历史巡检记录', '', ?)
        `)
        .run(startedAt, finishedAt, startedAt - 86_400_000, finishedAt - 86_400_000, finishedAt - 86_400_000);

      // Online migration adds followup_room_id idempotently
      ensureScheduleSchema(harness.db);
      const cols = harness.db.db.prepare('PRAGMA table_info(agent_chat_schedule_runs)').all();
      assert.ok(cols.some((c) => c.name === 'followup_room_id'));

      // Pre-migration legacy follow-up channel matches by title/timestamp when followup_room_id is empty
      const legacyDate = new Date(finishedAt - 86_400_000 + SHANGHAI_OFFSET_MS);
      const legacyTimeStr = `${String(legacyDate.getUTCMonth() + 1).padStart(2, '0')}-${String(legacyDate.getUTCDate()).padStart(2, '0')} ${String(legacyDate.getUTCHours()).padStart(2, '0')}:${String(legacyDate.getUTCMinutes()).padStart(2, '0')}`;
      insertRoom(harness.db, {
        id: 'room-legacy-followup',
        name: `定时结果 · 证书巡检跟进测试 (${legacyTimeStr})`,
        kind: 'channel',
      });

      const beforeLinkResults = listScheduleResults(harness.db, { state: 'all' });
      const beforeNew = beforeLinkResults.items.find((r) => r.id === 'srun_followup_1');
      const beforeLegacy = beforeLinkResults.items.find((r) => r.id === 'srun_legacy_room');
      assert.equal(beforeNew.followupRoomId, '');
      assert.equal(beforeLegacy.followupRoomId, 'room-legacy-followup');

      // Create explicit follow-up room and link via linkScheduleRunFollowupRoom
      insertRoom(harness.db, {
        id: 'room-followup-explicit',
        name: '自定义重命名后的跟进频道',
        kind: 'channel',
      });
      const linkRes = linkScheduleRunFollowupRoom(harness.db, 'srun_followup_1', 'room-followup-explicit');
      assert.equal(linkRes.ok, true);
      assert.equal(linkRes.updated, true);
      assert.equal(linkRes.followupRoomId, 'room-followup-explicit');

      // Verify listScheduleResults, listScheduleRuns, and getScheduleRunDetail all return followupRoomId
      const linkedResults = listScheduleResults(harness.db, { state: 'all' });
      const linkedResItem = linkedResults.items.find((r) => r.id === 'srun_followup_1');
      assert.equal(linkedResItem.followupRoomId, 'room-followup-explicit');
      assert.equal(linkedResItem.followupRoomName, '自定义重命名后的跟进频道');

      const linkedRuns = await listScheduleRuns(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', id: 'sched_followup_1' }
      );
      const linkedRunItem = linkedRuns.items.find((r) => r.id === 'srun_followup_1');
      assert.equal(linkedRunItem.followupRoomId, 'room-followup-explicit');

      const linkedDetail = await getScheduleRunDetail(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', reportId: 'srun_followup_1' }
      );
      assert.equal(linkedDetail.report.followupRoomId, 'room-followup-explicit');

      // Delete the linked room -> backend treats followupRoomId as '' so user can open a fresh channel
      harness.db.db.prepare('DELETE FROM agent_chat_rooms WHERE id = ?').run('room-followup-explicit');

      const afterDeleteResults = listScheduleResults(harness.db, { state: 'all' });
      assert.equal(afterDeleteResults.items.find((r) => r.id === 'srun_followup_1').followupRoomId, '');

      const afterDeleteRuns = await listScheduleRuns(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', id: 'sched_followup_1' }
      );
      assert.equal(afterDeleteRuns.items.find((r) => r.id === 'srun_followup_1').followupRoomId, '');

      const afterDeleteDetail = await getScheduleRunDetail(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', reportId: 'srun_followup_1' }
      );
      assert.equal(afterDeleteDetail.report.followupRoomId, '');
    } finally {
      harness.close();
    }

    // E2E REST + SSE: POST /api/agent-chat/rooms with sourceScheduleRunId links & DELETE clears
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-sched-followup-e2e-'));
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
    const { port } = await app.start();
    let sse = null;
    try {
      const cookie = await loginSession(port);
      const authHeaders = { Cookie: cookie };
      sse = await openSseClient(port, cookie);
      await sse.waitForEvent((e) => e.event === 'ready');

      const createSched = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/schedules',
        headers: authHeaders,
        body: {
          engine: 'local',
          name: 'E2E 跟进频道去重',
          goal: '输出巡检结果',
          scheduleType: 'daily',
          timeHm: '10:00',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
        },
      });
      assert.equal(createSched.status, 200);
      const schedId = createSched.json.schedule.id;

      const runRes = await sendHttp(port, {
        method: 'POST',
        path: `/api/agent-chat/schedules/${encodeURIComponent(schedId)}/run`,
        headers: authHeaders,
        body: { engine: 'local' },
      });
      assert.equal(runRes.status, 200);
      const runId = runRes.json.run.id;

      const roomRes = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/rooms',
        headers: authHeaders,
        body: {
          name: '定时结果 · E2E 跟进频道去重',
          topic: '测试跟进频道联动',
          defaultRoleId: 'chief',
          members: ['chief'],
          sourceScheduleRunId: runId,
        },
      });
      assert.equal(roomRes.status, 201);
      const followupRoomId = roomRes.json.room.id;

      const linkEv = await sse.waitForEvent(
        (e) =>
          e.event === 'schedules_changed' &&
          e.data?.action === 'followup_linked' &&
          e.data?.runId === runId &&
          e.data?.followupRoomId === followupRoomId,
        3000
      );
      assert.equal(linkEv.data.followupRoomId, followupRoomId);

      const resultsAfterLink = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=all',
        headers: authHeaders,
      });
      assert.equal(resultsAfterLink.status, 200);
      const linkedRow = resultsAfterLink.json.items.find((x) => x.id === runId);
      assert.equal(linkedRow.followupRoomId, followupRoomId);

      // Deleting the follow-up channel clears followupRoomId
      const delRoom = await sendHttp(port, {
        method: 'DELETE',
        path: `/api/agent-chat/rooms/${encodeURIComponent(followupRoomId)}`,
        headers: authHeaders,
      });
      assert.equal(delRoom.status, 200);

      const resultsAfterDelete = await sendHttp(port, {
        path: '/api/agent-chat/schedules/results?state=all',
        headers: authHeaders,
      });
      assert.equal(resultsAfterDelete.status, 200);
      assert.equal(resultsAfterDelete.json.items.find((x) => x.id === runId).followupRoomId, '');
    } finally {
      if (sse) sse.close();
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Frontend agent-chat.js renders 进入已开频道 when a follow-up room exists and sends sourceScheduleRunId when creating one', () => {
    const viewPath = path.resolve(process.cwd(), 'public/js/views/agent-chat.js');
    const src = fs.readFileSync(viewPath, 'utf8');

    assert.match(src, /function findFollowupRoomForScheduleRun\(/);
    assert.match(src, /sourceScheduleRunId:\s*run\.id/);
    assert.match(src, /data-jump-followup-room=/);
    assert.match(src, /id="acBtnHistJumpFollowup"/);
    assert.match(src, /↗ 进入已开频道/);
  });
});
