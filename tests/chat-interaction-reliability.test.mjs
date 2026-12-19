import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import {
  diagnoseWorkerFailure,
  ensureAgentChatSchema,
  resolveRouting,
  stripPreToolNarrationPreamble,
} from '../server/routes/agent-chat.mjs';
import { ensureScheduleSchema, getScheduleRunDetail } from '../server/agent-schedules.mjs';

function makeTestDb() {
  const raw = new DatabaseSync(':memory:');
  const db = { db: raw };
  ensureAgentChatSchema(db);
  ensureScheduleSchema(db);
  return db;
}

test('Group chat with teamMode=false and >=2 named specialists routes to visible semantic_collab instead of opaque team_egm', () => {
  const room = {
    id: 'room_multi_collab',
    kind: 'channel',
    default_role_id: 'chief',
    member_role_ids_json: JSON.stringify(['chief', 'developer', 'operator', 'guardian']),
    team_mode: 0,
    auto_egm_review: 0,
  };
  const prompt =
    '这是一个复杂跨职能联调任务：请开发员评估设置页拆分，运维专员评估 12 号机部署链路，安全守卫评估权限边界，最后统一给出结论。';

  const routed = resolveRouting({
    room,
    roles: BUILTIN_DSH_ROLES,
    content: prompt,
    messages: [],
    semanticDecision: { source: 'fallback', primaryRoleId: 'chief', executionTarget: 'dsh_agent' },
  });

  assert.equal(routed.useTeam, false);
  assert.equal(routed.routeMode, 'steward');
  assert.equal(routed.reason, 'semantic_collab');
  assert.deepEqual(routed.targetRoleIds, ['chief', 'developer', 'operator', 'guardian']);
});

test('Group chat preserves team_egm when teamMode=true or complex workflow pattern without explicit named specialists', () => {
  const room = {
    id: 'room_team_mode',
    kind: 'channel',
    default_role_id: 'chief',
    member_role_ids_json: JSON.stringify(['chief', 'developer', 'operator', 'reviewer']),
    team_mode: 0,
    auto_egm_review: 1,
  };
  const routed = resolveRouting({
    room,
    roles: BUILTIN_DSH_ROLES,
    content: '先开发新接口再做代码审核并发布上线',
    messages: [],
    semanticDecision: null,
  });

  assert.equal(routed.useTeam, true);
  assert.equal(routed.routeMode, 'team_egm');
  assert.equal(routed.reviewMode, 'egm');
});

test('diagnoseWorkerFailure classifies needs_reconciliation as retryable executor_unavailable', () => {
  const diag = diagnoseWorkerFailure({
    status: 'needs_reconciliation',
    content: '正在协同处理中…',
    traces: [
      { kind: 'tool_call', tool: 'read_file', output: '已读取 server/routes/agent-chat.mjs' },
    ],
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:02:00.000Z',
  });

  assert.equal(diag.category, 'executor_unavailable');
  assert.equal(diag.retryable, true);
  assert.match(diag.label, /中断/);
  assert.match(diag.summary, /needs_reconciliation/);
});

test('stripPreToolNarrationPreamble removes Chinese and English inter-tool preambles before structured Markdown', () => {
  const polluted = [
    'Plugin-manager.js 不存在，继续取证。',
    '',
    'Red: write tests first.',
    '',
    'Waiting for tests to finish.',
    '',
    '测试仍在后台运行，跑完后我会汇报结果。',
    '',
    'Targeted tests pass (24/24). Now check whether the other failures are pre-existing.',
    '',
    '### 结论',
    '- 两处问题均已完成定位并给出原子化修复方案，相关代码路径与行号均已在仓库内实测核验一致。',
    '- 目标单测全部通过，未改动任何工作区未提交文件，也未触发任何破坏性操作。',
  ].join('\n');

  const cleaned = stripPreToolNarrationPreamble(polluted);
  assert.ok(cleaned.startsWith('### 结论'), `Expected cleaned text to start with ### 结论, got:\n${cleaned}`);
  assert.doesNotMatch(cleaned, /继续取证/);
  assert.doesNotMatch(cleaned, /Red: write tests first/);
  assert.doesNotMatch(cleaned, /测试仍在后台运行/);
});

test('getScheduleRunDetail preserves meta_json.uiBlocks from linked message and supports genui fence fallback', async () => {
  const db = makeTestDb();
  const now = new Date().toISOString();

  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, default_role_id, member_role_ids_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run('room_sched_1', '定时频道', 'chief', '["chief"]', now, now);

  db.db
    .prepare(
      `INSERT INTO agent_chat_schedules (id, name, goal, role_id, schedule_type, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run('sched_test_1', '开源标杆周报', '每周巡检开源标杆并输出清单', 'chief', 'weekly', 1, now, now);

  const sampleBlocks = [
    {
      type: 'checklist',
      title: 'Kuro Hub 同源缺陷清单',
      groups: [
        {
          label: '缺陷排查',
          items: [{ id: 'item_1', label: 'model-router 429 Retry-After', desc: '透传退避时间' }],
        },
      ],
    },
  ];

  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (id, room_id, sender_type, sender_name, role_id, content, status, meta_json, traces_json, created_at, updated_at)
       VALUES (?, ?, 'agent', '群管家', 'chief', ?, 'completed', ?, '[]', ?, ?)`
    )
    .run(
      'msg_sched_1',
      'room_sched_1',
      '### 开源标杆周报\n\n请勾选下方清单。',
      JSON.stringify({ uiBlocks: sampleBlocks }),
      now,
      now
    );

  db.db
    .prepare(
      `INSERT INTO agent_chat_schedule_runs (id, schedule_id, room_id, message_id, status, title, summary, started_at, finished_at)
       VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?)`
    )
    .run(
      'srun_test_1',
      'sched_test_1',
      'room_sched_1',
      'msg_sched_1',
      '[定时] 开源标杆周报',
      '### 开源标杆周报',
      now,
      now
    );

  const detail = await getScheduleRunDetail({ db, dsh: null }, { reportId: 'srun_test_1', engine: 'local' });
  assert.equal(detail.engine, 'local');
  assert.ok(Array.isArray(detail.report.uiBlocks));
  assert.equal(detail.report.uiBlocks.length, 1);
  assert.equal(detail.report.uiBlocks[0].type, 'checklist');
  assert.equal(detail.report.uiBlocks[0].groups[0].items[0].id, 'item_1');
});
