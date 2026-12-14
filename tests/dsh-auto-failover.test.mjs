import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../server/index.mjs';
import { createCircuitBreaker, defaultCircuitBreaker } from '../server/lib/model-router.mjs';
import {
  appendThoughtChunk,
  cleanupAgentChatTimers,
  collectFailedWorkerModels,
  ensureAgentChatSchema,
  getBackgroundUtilityConfig,
  hasSubstantialExecutionProgress,
  judgeTaskFailureWithSupervisor,
  pickNextFailoverModel,
  resolveAutoFailoverCandidates,
  resolveBackgroundUtilityModel,
  saveBackgroundUtilityConfig,
  shouldAutoFailoverDshMessage,
  syncLiveRoomTasks,
} from '../server/routes/agent-chat.mjs';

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
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(res.status, 200);
  const cookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean);
  const sess = cookies.find((c) => c.startsWith('homenet_session='));
  assert.ok(sess, 'expected session cookie');
  return sess.split(';')[0];
}

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

test('Unit 1: shouldAutoFailoverDshMessage allows executor_unavailable, quota_limited, timeout, and transient error with avoidModels', () => {
  const execUnavail = shouldAutoFailoverDshMessage({
    nextStatus: 'executor_unavailable',
    meta: { modelUsed: 'opencode/deepseek-v4.1-flash-free' },
    content: '执行失败：远端执行器暂时不可用',
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(execUnavail.eligible, true);
  assert.equal(execUnavail.diagnosis.category, 'executor_unavailable');
  assert.equal(execUnavail.excludeOpenCodeFree, true);
  assert.deepEqual(execUnavail.avoidModels, ['opencode/deepseek-v4.1-flash-free']);
  assert.equal(execUnavail.nextFailoverCount, 1);

  const quotaFail = shouldAutoFailoverDshMessage({
    nextStatus: 'quota_limited',
    meta: { modelUsed: 'antigravity/gemini-4-neon', failoverAvoidModels: ['opencode/deepseek-v4.1-flash-free'] },
    content: '429 rate limit exceeded',
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(quotaFail.eligible, true);
  assert.equal(quotaFail.diagnosis.category, 'quota_limited');
  assert.equal(quotaFail.excludeOpenCodeFree, false);
  assert.deepEqual(quotaFail.avoidModels, [
    'opencode/deepseek-v4.1-flash-free',
    'antigravity/gemini-4-neon',
  ]);

  const timeoutFail = shouldAutoFailoverDshMessage({
    nextStatus: 'timeout',
    meta: { modelUsed: 'antigravity/gemini-4-carbon' },
    content: '执行超时',
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(timeoutFail.eligible, true);
  assert.equal(timeoutFail.diagnosis.category, 'timeout');
  assert.deepEqual(timeoutFail.avoidModels, ['antigravity/gemini-4-carbon']);

  const transientFail = shouldAutoFailoverDshMessage({
    nextStatus: 'failed',
    meta: { modelUsed: 'antigravity/claude-sonnet-5-5', error: 'HTTP 503 Service Unavailable' },
    content: 'HTTP 503 Service Unavailable',
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(transientFail.eligible, true);
  assert.deepEqual(transientFail.avoidModels, ['antigravity/claude-sonnet-5-5']);

  const nonTransientFail = shouldAutoFailoverDshMessage({
    nextStatus: 'failed',
    meta: { modelUsed: 'antigravity/gemini-4-neon', error: 'invalid JSON schema in tool call' },
    content: 'invalid JSON schema in tool call',
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(nonTransientFail.eligible, false);
  assert.equal(nonTransientFail.reason, 'diagnosis_not_retryable');
});

test('Unit 2: shouldAutoFailoverDshMessage enforces max 2 switches, cancelled guard, and workflow worker exclusion', () => {
  const maxReached = shouldAutoFailoverDshMessage({
    nextStatus: 'executor_unavailable',
    meta: {
      modelUsed: 'antigravity/gemini-4-neon',
      autoFailoverCount: 2,
      failoverAvoidModels: ['opencode/deepseek-v4.1-flash-free', 'antigravity/gemini-4-hydrogen'],
    },
    content: 'executor_unavailable',
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(maxReached.eligible, false);
  assert.equal(maxReached.reason, 'max_failover_reached');

  const cancelled = shouldAutoFailoverDshMessage({
    nextStatus: 'cancelled',
    meta: { modelUsed: 'opencode/deepseek-v4.1-flash-free' },
    content: '已取消',
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(cancelled.eligible, false);
  assert.equal(cancelled.reason, 'cancelled');

  const workerStep = shouldAutoFailoverDshMessage({
    nextStatus: 'executor_unavailable',
    meta: {
      modelUsed: 'opencode/deepseek-v4.1-flash-free',
      collabStage: 'worker',
      collabBatchId: 'batch-123',
    },
    content: 'executor_unavailable',
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(workerStep.eligible, false);
  assert.equal(workerStep.reason, 'workflow_worker_handled_separately');

  const noPrompt = shouldAutoFailoverDshMessage({
    nextStatus: 'timeout',
    meta: { modelUsed: 'antigravity/gemini-4-neon' },
    content: 'timeout',
    dshLiveReady: true,
    hasPrompt: false,
  });
  assert.equal(noPrompt.eligible, false);
  assert.equal(noPrompt.reason, 'missing_prompt');
});

test('Unit 3: pickNextFailoverModel & resolveAutoFailoverCandidates skip avoided, disabled, circuit-broken, and opencode-free models', () => {
  const cb = createCircuitBreaker();
  const t0 = 1_700_000_000_000;

  // First executor_unavailable immediately cools down the model
  cb.recordFailure('opencode/deepseek-v4.1-flash-free', {
    statusCode: 503,
    reason: 'executor_unavailable',
    nowMs: t0,
  });
  assert.equal(cb.isCoolingDown('opencode/deepseek-v4.1-flash-free', t0 + 1000).cooling, true);

  // Also cool down gemini-4-hydrogen via 429
  cb.recordFailure('antigravity/gemini-4-hydrogen', {
    statusCode: 429,
    reason: 'quota_limited',
    nowMs: t0,
  });

  const catalogModels = [
    { id: 'opencode/deepseek-v4.1-flash-free', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'opencode/mimo-v2.6-flash-free', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'antigravity/gemini-4-hydrogen', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'antigravity/gemini-4-neon', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'antigravity/claude-sonnet-5-5', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'deepseek-flash', available: true, isDshSchedulable: true, efforts: [] },
  ];

  const picked = pickNextFailoverModel({
    failedModel: 'opencode/deepseek-v4.1-flash-free',
    avoidModels: ['opencode/deepseek-v4.1-flash-free'],
    excludeOpenCodeFree: true,
    disabledIds: new Set(['antigravity/claude-sonnet-5-5']),
    catalogModels,
    preferredCandidates: [
      'opencode/mimo-v2.6-flash-free',
      'antigravity/gemini-4-hydrogen',
      'antigravity/claude-sonnet-5-5',
      'antigravity/gemini-4-neon',
      'deepseek-flash',
    ],
    circuitBreaker: cb,
    nowMs: t0 + 1000,
  });

  assert.ok(picked, 'expected a healthy fallback model');
  assert.equal(picked.model, 'antigravity/gemini-4-neon');
  assert.equal(picked.effort, null);
  assert.equal(picked.candidates.includes('opencode/mimo-v2.6-flash-free'), false);
  assert.equal(picked.candidates.includes('antigravity/gemini-4-hydrogen'), false);
  assert.equal(picked.candidates.includes('antigravity/claude-sonnet-5-5'), false);
  // Paid fallback stays after non-paid models
  assert.equal(picked.candidates.indexOf('antigravity/gemini-4-neon') < picked.candidates.indexOf('deepseek-flash'), true);

  // When ALL models are avoided/cooling/disabled -> returns null (no loop back to failed model)
  const noneLeft = pickNextFailoverModel({
    failedModel: 'antigravity/gemini-4-neon',
    avoidModels: ['opencode/deepseek-v4.1-flash-free', 'antigravity/gemini-4-neon', 'deepseek-flash'],
    excludeOpenCodeFree: true,
    disabledIds: new Set(['antigravity/claude-sonnet-5-5']),
    catalogModels,
    circuitBreaker: cb,
    nowMs: t0 + 1000,
  });
  assert.equal(noneLeft, null);

  // Also test collectFailedWorkerModels helper
  const collected = collectFailedWorkerModels([
    { meta: { modelUsed: 'opencode/deepseek-v4.1-flash-free' } },
    { meta: { acpModel: 'antigravity/gemini-4-neon' } },
    { meta: { modelUsed: 'opencode/deepseek-v4.1-flash-free' } },
    { usage: { model: 'antigravity/gemini-4-hydrogen' } },
  ]);
  assert.deepEqual(collected, [
    'opencode/deepseek-v4.1-flash-free',
    'antigravity/gemini-4-neon',
    'antigravity/gemini-4-hydrogen',
  ]);
});

test('E2E 1: Standalone DSH executor_unavailable on opencode/* auto-fails over on SAME message row, skips opencode-free pool, and completes cleanly', async () => {
  defaultCircuitBreaker.reset();
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb };
  ensureAgentChatSchema(db);
  const ts = '2026-12-12T07:20:00.000Z';
  const roomId = 'room-assistant-main';

  sqliteDb
    .prepare(
      `INSERT OR REPLACE INTO agent_chat_rooms (id, name, kind, default_role_id, member_role_ids_json, permission_mode, created_at, updated_at)
       VALUES (?, ?, 'assistant', 'chief', '["chief"]', 'full_access', ?, ?)`
    )
    .run(roomId, '小黑', ts, ts);

  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, sender_id, sender_name, role_id, content, status,
         traces_json, usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'user', 'user', '杰', '', '我需要新开频道可以么', 'completed', '[]', 'null', '{}', ?, ?)`
    )
    .run('msg-user-1', roomId, ts, ts);

  const initialMeta = {
    mode: 'live',
    executionMode: 'dsh_acp',
    modelUsed: 'opencode/deepseek-v4.1-flash-free',
    acpModel: 'opencode/deepseek-v4.1-flash-free',
    triggerMessageId: 'msg-user-1',
    dshFailoverPayload: {
      userContent: '我需要新开频道可以么',
      promptContext: '[对话上下文] 用户询问是否可以新开频道',
      permissionMode: 'full_access',
    },
  };
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, sender_id, sender_name, role_id, content, status,
         reply_to_msg_id, dsh_task_id, traces_json, usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'agent', 'chief', '小黑', 'chief', '正在思考中…', 'running', 'msg-user-1', 'dsh-dead-1', '[]', 'null', ?, ?, ?)`
    )
    .run('msg-agent-1', roomId, JSON.stringify(initialMeta), ts, ts);

  const createdSpecs = [];
  const mockDsh = {
    isLiveReady: () => true,
    getEffectiveConfig: () => ({ defaultAcpModel: 'antigravity/gemini-4-neon' }),
    fetchModels: async () => [
      { id: 'opencode/deepseek-v4.1-flash-free', available: true, isDshSchedulable: true, efforts: [] },
      { id: 'opencode/mimo-v2.6-flash-free', available: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/gemini-4-neon', available: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/gemini-4-hydrogen', available: true, isDshSchedulable: true, efforts: [] },
    ],
    createTask: async (spec) => {
      createdSpecs.push(spec);
      return { id: `dsh-failover-${createdSpecs.length}`, status: 'queued' };
    },
    getTask: async (tid) => {
      if (tid === 'dsh-dead-1') {
        return { id: tid, status: 'executor_unavailable', error: 'opencode executor unavailable' };
      }
      if (tid === 'dsh-failover-1') {
        return { id: tid, status: 'completed', result: { answer: '可以的，直接点左侧「新建频道」即可创建！' } };
      }
      return { id: tid, status: 'running' };
    },
    getTaskEvents: async () => [],
    getTaskUsage: async () => null,
    getTaskArtifacts: async () => null,
  };

  try {
    // Poll 1: dsh-dead-1 fails with executor_unavailable -> must failover on SAME row!
    await syncLiveRoomTasks(
      db,
      mockDsh,
      roomId,
      [
        {
          id: 'msg-agent-1',
          senderType: 'agent',
          roleId: 'chief',
          senderName: '小黑',
          content: '正在思考中…',
          status: 'running',
          replyToMsgId: 'msg-user-1',
          dshTaskId: 'dsh-dead-1',
          traces: [],
          approval: null,
          reviewCard: null,
          usage: null,
          meta: initialMeta,
          createdAt: ts,
        },
      ],
      { force: true }
    );

    assert.equal(createdSpecs.length, 1, 'expected exactly 1 failover DSH task submitted');
    const submittedModel = createdSpecs[0]?.scheduled_model?.model || '';
    assert.equal(submittedModel.startsWith('opencode/'), false, `must skip opencode-free pool, got ${submittedModel}`);
    assert.equal(submittedModel, 'antigravity/gemini-4-neon');

    const rowAfterFailover = sqliteDb
      .prepare('SELECT status, dsh_task_id, content, meta_json FROM agent_chat_messages WHERE id = ?')
      .get('msg-agent-1');
    const metaAfterFailover = JSON.parse(rowAfterFailover.meta_json);
    assert.equal(rowAfterFailover.status, 'running');
    assert.equal(rowAfterFailover.dsh_task_id, 'dsh-failover-1');
    assert.equal(rowAfterFailover.content, '');
    assert.equal(metaAfterFailover.modelUsed, 'antigravity/gemini-4-neon');
    assert.equal(metaAfterFailover.autoFailoverCount, 1);
    assert.deepEqual(metaAfterFailover.failoverAvoidModels, ['opencode/deepseek-v4.1-flash-free']);
    assert.equal(Array.isArray(metaAfterFailover.modelSwitches), true);
    assert.equal(metaAfterFailover.modelSwitches.length, 1);
    assert.equal(metaAfterFailover.modelSwitches[0].fromModel, 'opencode/deepseek-v4.1-flash-free');
    assert.equal(metaAfterFailover.modelSwitches[0].toModel, 'antigravity/gemini-4-neon');
    assert.match(metaAfterFailover.modelSwitches[0].reason, /自动切流：opencode\/deepseek-v4\.1-flash-free 失败 \(executor_unavailable\) → 切至 antigravity\/gemini-4-neon/);

    // Verify dead model entered circuit breaker cooldown immediately
    assert.equal(defaultCircuitBreaker.isCoolingDown('opencode/deepseek-v4.1-flash-free').cooling, true);

    // Poll 2: dsh-failover-1 completes -> SAME row finishes as completed!
    await syncLiveRoomTasks(
      db,
      mockDsh,
      roomId,
      [
        {
          id: 'msg-agent-1',
          senderType: 'agent',
          roleId: 'chief',
          senderName: '小黑',
          content: rowAfterFailover.content,
          status: rowAfterFailover.status,
          replyToMsgId: 'msg-user-1',
          dshTaskId: rowAfterFailover.dsh_task_id,
          traces: [],
          approval: null,
          reviewCard: null,
          usage: null,
          meta: metaAfterFailover,
          createdAt: ts,
        },
      ],
      { force: true }
    );

    const rowCompleted = sqliteDb
      .prepare('SELECT status, content, meta_json FROM agent_chat_messages WHERE id = ?')
      .get('msg-agent-1');
    assert.equal(rowCompleted.status, 'completed');
    assert.match(rowCompleted.content, /新建频道/);
  } finally {
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    sqliteDb.close();
  }
});

test('E2E 2: Standalone DSH failover is strictly bounded to max 2 switches and falls through cleanly to failed', async () => {
  defaultCircuitBreaker.reset();
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb };
  ensureAgentChatSchema(db);
  const ts = '2026-12-12T07:25:00.000Z';
  const roomId = 'room-assistant-main';

  sqliteDb
    .prepare(
      `INSERT OR REPLACE INTO agent_chat_rooms (id, name, kind, default_role_id, member_role_ids_json, permission_mode, created_at, updated_at)
       VALUES (?, ?, 'assistant', 'chief', '["chief"]', 'full_access', ?, ?)`
    )
    .run(roomId, '小黑', ts, ts);

  const initialMeta = {
    mode: 'live',
    executionMode: 'dsh_acp',
    modelUsed: 'antigravity/gemini-4-neon',
    acpModel: 'antigravity/gemini-4-neon',
    dshFailoverPayload: {
      userContent: '检查宿主机状态',
      promptContext: '',
      permissionMode: 'full_access',
    },
  };
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, sender_id, sender_name, role_id, content, status,
         dsh_task_id, traces_json, usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'agent', 'chief', '小黑', 'chief', '正在思考中…', 'running', 'dsh-fail-0', '[]', 'null', ?, ?, ?)`
    )
    .run('msg-bounded-1', roomId, JSON.stringify(initialMeta), ts, ts);

  let createdCount = 0;
  const mockDsh = {
    isLiveReady: () => true,
    getEffectiveConfig: () => ({ defaultAcpModel: 'antigravity/gemini-4-neon' }),
    fetchModels: async () => [
      { id: 'antigravity/gemini-4-neon', available: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/gemini-4-hydrogen', available: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/claude-sonnet-5-5', available: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/gemini-4-carbon', available: true, isDshSchedulable: true, efforts: [] },
    ],
    createTask: async () => {
      createdCount += 1;
      return { id: `dsh-fail-${createdCount}`, status: 'queued' };
    },
    getTask: async (tid) => ({
      id: tid,
      status: 'timeout',
      error: `timeout on ${tid}`,
    }),
    getTaskEvents: async () => [],
    getTaskUsage: async () => null,
    getTaskArtifacts: async () => null,
  };

  try {
    const runPoll = async () => {
      const row = sqliteDb
        .prepare('SELECT * FROM agent_chat_messages WHERE id = ?')
        .get('msg-bounded-1');
      await syncLiveRoomTasks(
        db,
        mockDsh,
        roomId,
        [
          {
            id: row.id,
            senderType: 'agent',
            roleId: row.role_id,
            senderName: row.sender_name,
            content: row.content,
            status: row.status,
            dshTaskId: row.dsh_task_id,
            traces: JSON.parse(row.traces_json),
            approval: null,
            reviewCard: null,
            usage: null,
            meta: JSON.parse(row.meta_json),
            createdAt: row.created_at,
          },
        ],
        { force: true }
      );
      return sqliteDb.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get('msg-bounded-1');
    };

    // Failover 1
    const after1 = await runPoll();
    assert.equal(after1.status, 'running');
    assert.equal(JSON.parse(after1.meta_json).autoFailoverCount, 1);

    // Failover 2
    const after2 = await runPoll();
    assert.equal(after2.status, 'running');
    assert.equal(JSON.parse(after2.meta_json).autoFailoverCount, 2);

    // 3rd failure hits max bound (2) -> terminates cleanly as timeout without submitting a 3rd failover
    const after3 = await runPoll();
    assert.equal(after3.status, 'timeout');
    assert.equal(createdCount, 2, 'must never exceed max 2 automatic failover switches');
    assert.equal(JSON.parse(after3.meta_json).modelSwitches.length, 2);
  } finally {
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    sqliteDb.close();
  }
});

test('E2E 3: Multi-role workflow auto-retry avoids failed model & trips circuit breaker on executor_unavailable', async () => {
  defaultCircuitBreaker.reset();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-wf-failover-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: '',
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    await sendHttp(port, { method: 'GET', path: '/api/agent-chat/bootstrap', headers: { Cookie: cookie } });

    const chRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: cookie },
      body: {
        name: '工作流切流验证频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer'],
      },
    });
    const channelId = chRes.json.room.id;

    app.dsh.isLiveReady = () => true;
    app.dsh.isModelGatewayChatReady = () => false;
    app.dsh.fetchModels = async () => [
      { id: 'opencode/deepseek-v4.1-flash-free', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
      { id: 'opencode/mimo-v2.6-flash-free', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/gemini-4-neon', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
    ];
    app.dsh.getTaskUsage = async () => null;
    app.dsh.getTaskArtifacts = async () => null;

    const ts = '2026-12-12T07:30:00.000Z';
    const batchId = 'collab_exec_unavail_failover';
    const planMsgId = `msg-plan-${batchId}`;
    const worker1MsgId = `msg-w1-${batchId}`;
    const todo1Id = `todo-1-${batchId}`;

    const workflow = {
      batchId,
      missionTitle: '检查网络状态',
      mode: 'dag',
      maxSteps: 4,
      status: 'running',
      triggerMessageId: '',
      originalGoal: '排查宿主机网络连通性',
      currentStepIndex: 0,
      hopsExecuted: 1,
      planMsgId,
      steps: [
        {
          stepIndex: 0,
          stepId: 'step-1',
          title: '网络排查',
          roles: ['operator'],
          goal: '排查宿主机网络',
          boundary: '只读',
          dependsOn: [],
          status: 'in_progress',
          workerMsgIds: [worker1MsgId],
          todoIds: [todo1Id],
          originTodoId: todo1Id,
          handoffSummary: '',
        },
      ],
      createdAt: ts,
      updatedAt: ts,
    };

    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '群管家', 'chief', 1, '已拆解', 'completed', '', 'null', 'steward_plan', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        planMsgId,
        channelId,
        JSON.stringify({ collabBatchId: batchId, collabStage: 'plan', collabWorkerMsgIds: [worker1MsgId], workflow }),
        ts,
        ts
      );

    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'operator', '运维专员', 'operator', 1, '正在排查…', 'running', '', 'null', 'steward', 'test', 'dsh-wf-opencode-1', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        worker1MsgId,
        channelId,
        JSON.stringify({
          executionMode: 'dsh_acp',
          modelUsed: 'opencode/deepseek-v4.1-flash-free',
          acpModel: 'opencode/deepseek-v4.1-flash-free',
          collabBatchId: batchId,
          collabStage: 'worker',
          collabStepId: 'step-1',
          collabPlanMsgId: planMsgId,
        }),
        ts,
        ts
      );

    const createdTasks = [];
    app.dsh.createTask = async (spec) => {
      const tid = `dsh-wf-retry-${createdTasks.length + 1}`;
      createdTasks.push({ id: tid, spec });
      return { id: tid, status: 'queued' };
    };
    app.dsh.getTask = async (tid) => {
      if (tid === 'dsh-wf-opencode-1') {
        return { id: tid, status: 'executor_unavailable', error: 'opencode executor down' };
      }
      return { id: tid, status: 'running' };
    };
    app.dsh.getTaskEvents = async () => [];

    await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: cookie },
    });

    const retriedWorker = await waitFor(async () => {
      const r = await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (r.json?.messages || []).find(
        (m) => m.roleId === 'operator' && m.meta?.collabStepId === 'step-1' && m.id !== worker1MsgId
      );
    });

    assert.ok(retriedWorker, 'expected executor_unavailable workflow step to auto-retry');
    assert.equal(
      String(retriedWorker.meta?.modelUsed || '').startsWith('opencode/'),
      false,
      `expected retry to avoid opencode pool, got ${retriedWorker.meta?.modelUsed}`
    );
    assert.equal(retriedWorker.meta?.modelUsed, 'antigravity/gemini-4-neon');
    assert.equal(defaultCircuitBreaker.isCoolingDown('opencode/deepseek-v4.1-flash-free').cooling, true);
  } finally {
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Unit 5: High-progress timeout blocks blind failover, background utility model config & supervisor agent judge', async () => {
  // 1. High-progress timeout (mutating tool / many steps) must NOT blindly failover & restart
  const codingTraces = [
    { kind: 'tool_call', tool: 'run_command', title: 'git worktree add ../wt', status: 'completed' },
    { kind: 'tool_call', tool: 'edit_file', title: 'edit server/routes/agent-chat.mjs', status: 'completed' },
  ];
  const progress = hasSubstantialExecutionProgress(codingTraces);
  assert.equal(progress.substantial, true);
  assert.equal(progress.hasMutatingTool, true);

  const highProgressTimeout = shouldAutoFailoverDshMessage({
    nextStatus: 'timeout',
    meta: { modelUsed: 'antigravity/claude-sonnet-5-5-medium' },
    content: '执行失败：timeout',
    traces: codingTraces,
    dshLiveReady: true,
    hasPrompt: true,
  });
  assert.equal(highProgressTimeout.eligible, false);
  assert.equal(highProgressTimeout.reason, 'timeout_after_substantive_progress');

  // 2. Background utility model config: default auto (free-first) + custom override
  const memSqlite = new DatabaseSync(':memory:');
  const fakeDb = { db: memSqlite };
  ensureAgentChatSchema(fakeDb);
  assert.deepEqual(getBackgroundUtilityConfig(fakeDb), { mode: 'auto', model: '' });

  const mockDsh = {
    isModelGatewayChatReady: () => true,
    listGatewayModels: async () => ({
      synced: true,
      models: [
        { modelName: 'deepseek-chat', providerModel: 'deepseek-chat', blocked: false },
        { modelName: 'opencode/deepseek-v4.1-flash-free', providerModel: 'opencode/deepseek-v4.1-flash-free', blocked: false },
        { modelName: 'antigravity/gemini-4-hydrogen', providerModel: 'antigravity/gemini-4-hydrogen', blocked: false },
      ],
    }),
    chatCompletionViaGateway: async ({ model, reasoningEffort }) => {
      return {
        model,
        content: JSON.stringify({
          action: 'retry_failover',
          reason: `裁决模型=${model},effort=${reasoningEffort}`,
        }),
      };
    },
  };

  const autoPicked = await resolveBackgroundUtilityModel(fakeDb, mockDsh, new Set());
  assert.equal(autoPicked.mode, 'auto');
  assert.equal(autoPicked.model, 'opencode/deepseek-v4.1-flash-free');
  assert.equal(autoPicked.reasoningEffort, 'low');

  // Supervisor enforces hardPreserve even if LLM outputs retry_failover on a high-progress timeout
  const guardedVerdict = await judgeTaskFailureWithSupervisor({
    db: fakeDb,
    dsh: mockDsh,
    msg: { roleId: 'developer', senderName: '开发员' },
    nextStatus: 'timeout',
    diagnosis: { category: 'timeout', summary: '执行超时', traceCount: 20, durationSec: 245 },
    traces: codingTraces,
    liveContent: '',
    meta: {},
  });
  assert.equal(guardedVerdict.action, 'fail_preserve');
  assert.equal(guardedVerdict.modelUsed, 'opencode/deepseek-v4.1-flash-free');

  // Early zero-progress timeout allows supervisor to approve retry_failover
  const earlyVerdict = await judgeTaskFailureWithSupervisor({
    db: fakeDb,
    dsh: mockDsh,
    msg: { roleId: 'developer', senderName: '开发员' },
    nextStatus: 'timeout',
    diagnosis: { category: 'timeout', summary: '首包超时', traceCount: 0, durationSec: 15 },
    traces: [],
    liveContent: '',
    meta: {},
  });
  assert.equal(earlyVerdict.action, 'retry_failover');
  assert.ok(earlyVerdict.reason.includes('effort=low'));

  // Custom override respected immediately
  const saved = saveBackgroundUtilityConfig(fakeDb, {
    mode: 'custom',
    model: 'antigravity/gemini-4-hydrogen',
  });
  assert.deepEqual(saved, { mode: 'custom', model: 'antigravity/gemini-4-hydrogen' });
  const customPicked = await resolveBackgroundUtilityModel(fakeDb, mockDsh, new Set());
  assert.equal(customPicked.mode, 'custom');
  assert.equal(customPicked.model, 'antigravity/gemini-4-hydrogen');

  // 3. Thought chunk spacing regression checks
  assert.equal(appendThoughtChunk('compare them', 'against the baseline'), 'compare them against the baseline');
  assert.equal(appendThoughtChunk('Task-51 started', 'at 04:53:46'), 'Task-51 started at 04:53:46');
  assert.equal(appendThoughtChunk('the first run', 'took only 53 seconds'), 'the first run took only 53 seconds');
  assert.equal(appendThoughtChunk('The', 'user has said'), 'The user has said');
  assert.equal(appendThoughtChunk('defects 1 and', '2, plus all'), 'defects 1 and 2, plus all');

  memSqlite.close();
});
