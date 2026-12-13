import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import { loadConfig } from '../server/config.mjs';
import { HubDatabase, generateId } from '../server/db.mjs';
import { DshAdapter } from '../server/adapters/dsh.mjs';
import {
  createRoomScheduleDispatcher,
  ensureAgentChatSchema,
} from '../server/routes/agent-chat.mjs';
import {
  MAX_RUN_SUMMARY_CHARS,
  UNATTENDED_SCHEDULE_DIRECTIVE,
  ensureScheduleSchema,
  getScheduleRunDetail,
  listScheduleRuns,
  listUnifiedSchedules,
  runUnifiedScheduleNow,
  saveUnifiedSchedule,
} from '../server/agent-schedules.mjs';

function makeHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-sched-live-'));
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
  ensureScheduleSchema(db);

  return {
    db,
    dsh,
    close() {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function insertRoom(db, { id, name, kind = 'assistant', defaultRoleId = 'chief' }) {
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
  { id, roomId, roleId = 'chief', status = 'queued', content = '正在后台执行…', dshTaskId = '' }
) {
  const now = new Date().toISOString();
  db.db
    .prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, '', 'null', 'schedule', '定时触发', ?, 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
    `)
    .run(id, roomId, roleId, roleId, roleId, content, status, dshTaskId, now, now);
}

describe('Scheduled Tasks Live Running State & Session Jump Reconciliation', () => {
  test('keeps async queued schedule run in running state with roomId/roomName/messageId and reconciles to completed', async () => {
    const harness = makeHarness();
    try {
      const targetRoomId = 'room-assistant-main';
      const targetRoomName = '主助理 · 小黑';
      insertRoom(harness.db, {
        id: targetRoomId,
        name: targetRoomName,
        kind: 'assistant',
        defaultRoleId: 'chief',
      });

      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '实时巡检导航验证',
          goal: '检查所有服务状态并汇报摘要',
          scheduleType: 'daily',
          timeHm: '09:00',
          targetType: 'room_message',
          roomId: targetRoomId,
          roleId: 'chief',
        }
      );
      const scheduleId = saved.schedule.id;

      const msgId = generateId('msg');
      const fakeDshTaskId = 'dsh_task_live_001';

      // Simulate dispatchRoomHook creating an async queued agent message in targetRoomId
      const dispatchRoomHook = async ({ schedule }) => {
        assert.equal(schedule.id, scheduleId);
        insertAgentMessage(harness.db, {
          id: msgId,
          roomId: targetRoomId,
          roleId: 'chief',
          status: 'queued',
          content: '定时任务正在后台执行中…',
          dshTaskId: fakeDshTaskId,
        });
        return {
          roomId: targetRoomId,
          messageId: msgId,
          dshTaskId: fakeDshTaskId,
          model: 'antigravity/gemini-4-neon',
          summary: `已派发至房间 ${targetRoomId}`,
        };
      };

      const triggered = await runUnifiedScheduleNow(
        { db: harness.db, dsh: harness.dsh, dispatchRoomHook },
        { engine: 'local', id: scheduleId }
      );

      // CRITICAL BUG FIX: async queued message MUST keep run in 'running' (NOT 'completed')
      assert.equal(triggered.ok, true);
      assert.equal(triggered.run.status, 'running');
      assert.equal(triggered.run.finishedAt, null);
      assert.equal(triggered.run.roomId, targetRoomId);
      assert.equal(triggered.run.roomName, targetRoomName);
      assert.equal(triggered.run.messageId, msgId);
      assert.equal(triggered.run.dshTaskId, fakeDshTaskId);

      // DB schedule row should also remain last_status = 'running'
      const rawSched = harness.db.db
        .prepare('SELECT last_status FROM agent_chat_schedules WHERE id = ?')
        .get(scheduleId);
      assert.equal(rawSched.last_status, 'running');

      // listUnifiedSchedules exposes isRunningNow=true & populated activeRun + latestRun
      const listWhileRunning = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      const runningItem = listWhileRunning.items.find((i) => i.id === scheduleId);
      assert.ok(runningItem);
      assert.equal(runningItem.isRunningNow, true);
      assert.equal(runningItem.lastStatus, 'running');
      assert.ok(runningItem.activeRun);
      assert.equal(runningItem.activeRun.id, triggered.run.id);
      assert.equal(runningItem.activeRun.roomId, targetRoomId);
      assert.equal(runningItem.activeRun.roomName, targetRoomName);
      assert.equal(runningItem.activeRun.messageId, msgId);
      assert.equal(runningItem.activeRun.dshTaskId, fakeDshTaskId);
      assert.equal(runningItem.activeRun.status, 'running');
      assert.ok(runningItem.latestRun);
      assert.equal(runningItem.latestRun.roomId, targetRoomId);
      assert.equal(runningItem.latestRun.roomName, targetRoomName);

      // listScheduleRuns also returns roomName and live 'running' status
      const runsWhileRunning = await listScheduleRuns(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', id: scheduleId }
      );
      assert.equal(runsWhileRunning.items.length, 1);
      assert.equal(runsWhileRunning.items[0].status, 'running');
      assert.equal(runsWhileRunning.items[0].roomId, targetRoomId);
      assert.equal(runsWhileRunning.items[0].roomName, targetRoomName);

      // Now transition linked message to 'completed'
      const completedAtIso = new Date(Date.now() + 2500).toISOString();
      harness.db.db
        .prepare(
          'UPDATE agent_chat_messages SET status = ?, content = ?, updated_at = ? WHERE id = ?'
        )
        .run('completed', '全网服务巡检完成：全部节点在线，无异常告警。', completedAtIso, msgId);

      // listUnifiedSchedules automatically reconciles run & schedule to 'completed'
      const listAfterDone = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      const doneItem = listAfterDone.items.find((i) => i.id === scheduleId);
      assert.ok(doneItem);
      assert.equal(doneItem.isRunningNow, false);
      assert.equal(doneItem.lastStatus, 'completed');
      assert.equal(doneItem.activeRun, null);
      assert.ok(doneItem.latestRun);
      assert.equal(doneItem.latestRun.status, 'completed');
      assert.equal(doneItem.latestRun.roomId, targetRoomId);
      assert.equal(doneItem.latestRun.roomName, targetRoomName);
      assert.equal(doneItem.latestRun.messageId, msgId);
      assert.ok(Number.isFinite(doneItem.latestRun.finishedAt));

      // Verify SQLite rows were persisted as completed
      const runRowAfter = harness.db.db
        .prepare('SELECT status, finished_at, summary FROM agent_chat_schedule_runs WHERE id = ?')
        .get(triggered.run.id);
      assert.equal(runRowAfter.status, 'completed');
      assert.ok(runRowAfter.finished_at > 0);
      assert.match(runRowAfter.summary, /全网服务巡检完成/);

      const schedRowAfter = harness.db.db
        .prepare('SELECT last_status FROM agent_chat_schedules WHERE id = ?')
        .get(scheduleId);
      assert.equal(schedRowAfter.last_status, 'completed');
    } finally {
      harness.close();
    }
  });

  test('reconciles failed linked message and stale orphan running runs cleanly', async () => {
    const harness = makeHarness();
    try {
      const chanRoomId = 'room-ops-channel';
      const chanRoomName = '运维协同频道';
      insertRoom(harness.db, {
        id: chanRoomId,
        name: chanRoomName,
        kind: 'channel',
        defaultRoleId: 'operator',
      });

      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '故障恢复演练',
          goal: '模拟失败回执并校验自动收敛',
          scheduleType: 'interval',
          intervalMinutes: 30,
          targetType: 'room_message',
          roomId: chanRoomId,
          roleId: 'operator',
        }
      );
      const scheduleId = saved.schedule.id;

      // 1. Trigger with running message -> then mark message as failed
      const failMsgId = generateId('msg');
      const runRes = await runUnifiedScheduleNow(
        {
          db: harness.db,
          dsh: harness.dsh,
          dispatchRoomHook: async () => {
            insertAgentMessage(harness.db, {
              id: failMsgId,
              roomId: chanRoomId,
              roleId: 'operator',
              status: 'running',
              content: '正在执行巡检…',
            });
            return {
              roomId: chanRoomId,
              messageId: failMsgId,
              status: 'running',
              summary: '已派发',
            };
          },
        },
        { engine: 'local', id: scheduleId }
      );
      assert.equal(runRes.run.status, 'running');

      const failedAtIso = new Date(Date.now() + 1500).toISOString();
      harness.db.db
        .prepare('UPDATE agent_chat_messages SET status = ?, content = ?, updated_at = ? WHERE id = ?')
        .run('failed', '远端节点连接超时 (ETIMEDOUT)', failedAtIso, failMsgId);

      const listAfterFail = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      const failedItem = listAfterFail.items.find((i) => i.id === scheduleId);
      assert.equal(failedItem.isRunningNow, false);
      assert.equal(failedItem.lastStatus, 'failed');
      assert.equal(failedItem.activeRun, null);
      assert.equal(failedItem.latestRun.status, 'failed');
      assert.equal(failedItem.latestRun.roomName, chanRoomName);

      const detail = await getScheduleRunDetail(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', reportId: runRes.run.id }
      );
      assert.equal(detail.report.status, 'failed');
      assert.equal(detail.report.roomName, chanRoomName);
      assert.match(detail.report.error, /ETIMEDOUT/);

      // 2. Stale orphan run (> 2h old, missing message) must NOT stay stuck in running forever
      const staleRunId = generateId('srun');
      const threeHoursAgo = Date.now() - 3 * 60 * 60 * 1000;
      harness.db.db
        .prepare(`
          INSERT INTO agent_chat_schedule_runs (
            id, schedule_id, title, started_at, finished_at, status,
            room_id, message_id, dsh_task_id, model, summary, error
          ) VALUES (?, ?, '[定时] 过期孤儿', ?, NULL, 'running', ?, 'msg_nonexistent', '', '', '', '')
        `)
        .run(staleRunId, scheduleId, threeHoursAgo + 99999999, chanRoomId);
      // Force started_at to > 2 hours ago AND make it the newest run by deleting the earlier run
      harness.db.db.prepare('DELETE FROM agent_chat_schedule_runs WHERE id = ?').run(runRes.run.id);
      harness.db.db
        .prepare('UPDATE agent_chat_schedule_runs SET started_at = ? WHERE id = ?')
        .run(threeHoursAgo, staleRunId);
      harness.db.db
        .prepare('UPDATE agent_chat_schedules SET last_status = ? WHERE id = ?')
        .run('running', scheduleId);

      const listAfterStale = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      const staleItem = listAfterStale.items.find((i) => i.id === scheduleId);
      assert.equal(staleItem.isRunningNow, false);
      assert.equal(staleItem.lastStatus, 'failed');
      assert.equal(staleItem.activeRun, null);
    } finally {
      harness.close();
    }
  });

  test('injects UNATTENDED_SCHEDULE_DIRECTIVE into both createRoomScheduleDispatcher and executeLocalScheduleRow prompts', async () => {
    const harness = makeHarness();
    try {
      insertRoom(harness.db, {
        id: 'room-assistant-main',
        name: '主助理 · 小黑',
        kind: 'assistant',
        defaultRoleId: 'chief',
      });

      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '无人值守注入校验',
          goal: '巡检核心节点磁盘占用并输出 Markdown 摘要',
          scheduleType: 'daily',
          timeHm: '08:30',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
        }
      );
      const scheduleId = saved.schedule.id;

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
          return { id: `dsh_mock_${capturedSpecs.length}` };
        },
      };

      // 1) Via createRoomScheduleDispatcher
      const dispatcher = createRoomScheduleDispatcher({ db: harness.db, dsh: liveMockDsh });
      await runUnifiedScheduleNow(
        { db: harness.db, dsh: liveMockDsh, dispatchRoomHook: dispatcher },
        { engine: 'local', id: scheduleId }
      );
      assert.equal(capturedSpecs.length, 1);
      const spec1Text = JSON.stringify(capturedSpecs[0]);
      assert.match(spec1Text, /无人值守定时执行模式/);
      assert.match(spec1Text, /严禁向用户提问/);
      assert.ok(UNATTENDED_SCHEDULE_DIRECTIVE.includes('无人值守'));

      // 2) Direct executeLocalScheduleRow (no hook)
      await runUnifiedScheduleNow(
        { db: harness.db, dsh: liveMockDsh },
        { engine: 'local', id: scheduleId }
      );
      assert.equal(capturedSpecs.length, 2);
      const spec2Text = JSON.stringify(capturedSpecs[1]);
      assert.match(spec2Text, /无人值守定时执行模式/);
      assert.match(spec2Text, /严禁向用户提问/);
    } finally {
      harness.close();
    }
  });

  test('preserves long >10000-char reports in summary & getScheduleRunDetail even when original room does not exist', async () => {
    const harness = makeHarness();
    try {
      const tempRoomId = 'room-legacy-ephemeral';
      insertRoom(harness.db, {
        id: tempRoomId,
        name: '即将被删除的旧频道',
        kind: 'assistant',
        defaultRoleId: 'chief',
      });

      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '超长巡检报告持久化验证',
          goal: '输出全量节点与证书明细表',
          scheduleType: 'daily',
          timeHm: '07:00',
          targetType: 'room_message',
          roomId: tempRoomId,
          roleId: 'chief',
        }
      );
      const scheduleId = saved.schedule.id;

      const longSection = Array.from(
        { length: 220 },
        (_, i) => `- 节点 #${String(i + 1).padStart(3, '0')}: CPU 12.4% / MEM 38.2% / 证书剩余 67 天 [OK]`
      ).join('\n');
      const longReport = `# 全网深度巡检报告\n\n${longSection}\n\n## 结尾校验标记: END_OF_10K_REPORT`;
      assert.ok(longReport.length > 10000, `expected >10000 chars, got ${longReport.length}`);
      assert.ok(MAX_RUN_SUMMARY_CHARS >= 64000);

      const msgId = generateId('msg');
      const runRes = await runUnifiedScheduleNow(
        {
          db: harness.db,
          dsh: harness.dsh,
          dispatchRoomHook: async () => {
            insertAgentMessage(harness.db, {
              id: msgId,
              roomId: tempRoomId,
              roleId: 'chief',
              status: 'queued',
              content: '正在生成全量报告…',
            });
            return {
              roomId: tempRoomId,
              messageId: msgId,
              status: 'queued',
              model: 'antigravity/gemini-3-flash',
              summary: '已启动无人值守执行',
            };
          },
        },
        { engine: 'local', id: scheduleId }
      );
      assert.equal(runRes.run.status, 'running');

      // Complete message with >10,000-char report
      const doneIso = new Date(Date.now() + 2000).toISOString();
      harness.db.db
        .prepare('UPDATE agent_chat_messages SET status = ?, content = ?, updated_at = ? WHERE id = ?')
        .run('completed', longReport, doneIso, msgId);

      // Reconcile into agent_chat_schedule_runs.summary
      await listScheduleRuns({ db: harness.db, dsh: harness.dsh }, { engine: 'local', id: scheduleId });

      // Now DELETE the original room AND even delete the linked message to simulate legacy room purge!
      harness.db.db.prepare('DELETE FROM agent_chat_rooms WHERE id = ?').run(tempRoomId);
      harness.db.db.prepare('DELETE FROM agent_chat_messages WHERE id = ?').run(msgId);

      // Verify SQLite summary preserved the ENTIRE >10k report (not truncated at 4000!)
      const rawRun = harness.db.db
        .prepare('SELECT summary, status FROM agent_chat_schedule_runs WHERE id = ?')
        .get(runRes.run.id);
      assert.equal(rawRun.status, 'completed');
      assert.equal(rawRun.summary.length, longReport.length);
      assert.match(rawRun.summary, /END_OF_10K_REPORT/);

      // getScheduleRunDetail works cleanly without the room existing
      const detail = await getScheduleRunDetail(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', reportId: runRes.run.id }
      );
      assert.equal(detail.report.status, 'completed');
      assert.equal(detail.report.isUnattended, true);
      assert.equal(detail.report.summary.length, longReport.length);
      assert.equal(detail.report.answer.length, longReport.length);
      assert.match(detail.report.answer, /END_OF_10K_REPORT/);

      // Running the schedule again after room deletion falls back cleanly instead of throwing 404
      harness.db.db.prepare('DELETE FROM agent_chat_rooms').run();
      const standaloneRun = await runUnifiedScheduleNow(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', id: scheduleId }
      );
      assert.equal(standaloneRun.ok, true);
      assert.equal(standaloneRun.run.status, 'completed');
      assert.equal(standaloneRun.run.roomId, '');
      assert.ok(standaloneRun.run.summary.length > 20);
    } finally {
      harness.close();
    }
  });

  test('never stalls in running when linked message enters pending_approval or awaiting_user', async () => {
    const harness = makeHarness();
    try {
      insertRoom(harness.db, {
        id: 'room-assistant-main',
        name: '主助理 · 小黑',
        kind: 'assistant',
        defaultRoleId: 'chief',
      });

      const saved = await saveUnifiedSchedule(
        { db: harness.db, dsh: harness.dsh },
        {
          engine: 'local',
          name: '防阻塞审批校验',
          goal: '检查待升级服务并给出升级建议',
          scheduleType: 'daily',
          timeHm: '09:30',
          targetType: 'room_message',
          roomId: 'room-assistant-main',
          roleId: 'chief',
        }
      );
      const scheduleId = saved.schedule.id;

      const msgId = generateId('msg');
      const runRes = await runUnifiedScheduleNow(
        {
          db: harness.db,
          dsh: harness.dsh,
          dispatchRoomHook: async () => {
            insertAgentMessage(harness.db, {
              id: msgId,
              roomId: 'room-assistant-main',
              roleId: 'chief',
              status: 'running',
              content: '已完成只读诊断：发现 nginx 需重启生效。',
            });
            return {
              roomId: 'room-assistant-main',
              messageId: msgId,
              status: 'running',
            };
          },
        },
        { engine: 'local', id: scheduleId }
      );
      assert.equal(runRes.run.status, 'running');

      // Simulate agent unexpectedly landing in pending_approval
      harness.db.db
        .prepare(
          'UPDATE agent_chat_messages SET status = ?, approval_json = ?, updated_at = ? WHERE id = ?'
        )
        .run(
          'pending_approval',
          JSON.stringify({ status: 'pending', title: '重启 nginx 服务', command: 'systemctl restart nginx' }),
          new Date(Date.now() + 1000).toISOString(),
          msgId
        );

      const detail = await getScheduleRunDetail(
        { db: harness.db, dsh: harness.dsh },
        { engine: 'local', reportId: runRes.run.id }
      );
      assert.equal(detail.report.status, 'completed');
      assert.match(detail.report.summary, /已完成只读诊断/);
      assert.match(detail.report.summary, /无人值守说明/);
      assert.match(detail.report.summary, /重启 nginx 服务/);

      const listAfter = await listUnifiedSchedules({
        db: harness.db,
        dsh: harness.dsh,
        includeRemote: false,
      });
      const item = listAfter.items.find((i) => i.id === scheduleId);
      assert.equal(item.isRunningNow, false);
      assert.equal(item.lastStatus, 'completed');
    } finally {
      harness.close();
    }
  });
});
