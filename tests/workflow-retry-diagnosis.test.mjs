import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { defaultCircuitBreaker } from '../server/lib/model-router.mjs';
import {
  cleanupAgentChatTimers,
  diagnoseWorkerFailure,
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

async function createIsolatedDshHub({ models = null } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-wf-retry-'));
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
  const cookie = await loginSession(port);
  await sendHttp(port, {
    method: 'GET',
    path: '/api/agent-chat/bootstrap',
    headers: { Cookie: cookie },
  });

  const chRes = await sendHttp(port, {
    method: 'POST',
    path: '/api/agent-chat/rooms',
    headers: { Cookie: cookie },
    body: {
      name: '工作流重试与诊断测试频道',
      kind: 'channel',
      defaultRoleId: 'chief',
      memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
    },
  });
  const channelId = chRes.json.room.id;

  app.dsh.isLiveReady = () => true;
  app.dsh.isModelGatewayChatReady = () => false;
  app.dsh.fetchModels = async () =>
    models || [
      { id: 'antigravity/gemini-4-neon', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/gemini-4-hydrogen', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
    ];
  app.dsh.getTaskUsage = async () => null;
  app.dsh.getTaskArtifacts = async () => null;

  return {
    app,
    port,
    cookie,
    channelId,
    async close() {
      defaultCircuitBreaker.reset();
      await cleanupAgentChatTimers();
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function seedTwoStepDagWorkflow(app, channelId, { batchId, step1TaskId, worker1Status = 'running', worker1Model = 'antigravity/gemini-4-neon' }) {
  const ts = '2026-12-11T07:00:00.000Z';
  const planMsgId = `msg-plan-${batchId}`;
  const worker1MsgId = `msg-w1-${batchId}`;
  const todo1Id = `todo-1-${batchId}`;
  const todo2Id = `todo-2-${batchId}`;
  const chiefTodoId = `todo-chief-${batchId}`;

  const workflow = {
    batchId,
    missionTitle: '集群只读体检与核验',
    mode: 'dag',
    maxSteps: 6,
    status: 'running',
    triggerMessageId: '',
    originalGoal: '只读核查 PVE 与反代配置一致性，并输出完整汇总报告',
    currentStepIndex: 0,
    hopsExecuted: 1,
    planMsgId,
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '采集宿主机与反代状态',
        roles: ['operator'],
        goal: '核查 PVE 节点状态与 OpenLucky 反代规则',
        boundary: '仅做基础设施只读核查',
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: [worker1MsgId],
        todoIds: [todo1Id],
        originTodoId: todo1Id,
        handoffSummary: '',
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '核查代码与配置一致性',
        roles: ['developer'],
        goal: '基于运维采集结果核对服务配置与端口映射一致性',
        boundary: '仅做配置与代码只读核对',
        dependsOn: ['step-1'],
        status: 'todo',
        workerMsgIds: [],
        todoIds: [todo2Id],
        originTodoId: todo2Id,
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
      ) VALUES (?, ?, 'agent', 'chief', '群管家', 'chief', 1, '已拆解为 2 步协同任务', 'completed', '', 'null', 'steward_plan', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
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
      ) VALUES (?, ?, 'agent', 'operator', '运维专员', 'operator', 1, '正在执行核查…', ?, '', 'null', 'steward', 'test', ?, 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
    `)
    .run(
      worker1MsgId,
      channelId,
      worker1Status,
      step1TaskId,
      JSON.stringify({
        executionMode: 'dsh_acp',
        modelUsed: worker1Model,
        acpModel: worker1Model,
        collabBatchId: batchId,
        collabStage: 'worker',
        collabStepId: 'step-1',
        collabPlanMsgId: planMsgId,
      }),
      ts,
      ts
    );

  app.db.db
    .prepare(`
      INSERT INTO agent_chat_todos (id, room_id, message_id, title, status, assignee_role_id, assignee_name, sort_order, meta_json, created_at, updated_at)
      VALUES (?, ?, ?, '采集宿主机与反代状态', 'in_progress', 'operator', '运维专员', 0, ?, ?, ?),
             (?, ?, ?, '核查代码与配置一致性', 'todo', 'developer', '开发员', 1, ?, ?, ?),
             (?, ?, ?, '管家验收与结论汇总', 'todo', 'chief', '群管家', 2, ?, ?, ?)
    `)
    .run(
      todo1Id,
      channelId,
      worker1MsgId,
      JSON.stringify({ source: 'workflow', batchId, stepKind: 'planned', stepIndex: 0, planMessageId: planMsgId }),
      ts,
      ts,
      todo2Id,
      channelId,
      `${planMsgId}#step-2`,
      JSON.stringify({ source: 'workflow', batchId, stepKind: 'planned', stepIndex: 1, planMessageId: planMsgId, dependsOn: ['step-1'] }),
      ts,
      ts,
      chiefTodoId,
      channelId,
      planMsgId,
      JSON.stringify({ source: 'workflow', batchId, stepKind: 'synthesis', stepIndex: 2, planMessageId: planMsgId }),
      ts,
      ts
    );

  return { planMsgId, worker1MsgId, todo1Id, todo2Id, chiefTodoId };
}

test('Unit: diagnoseWorkerFailure classifies timeout, quota_limited, executor_unavailable, cancelled, and generic errors with redaction', () => {
  // 1. Timeout with duration, traces & secrets
  const traces95 = Array.from({ length: 93 }, (_, i) => ({
    kind: 'tool_call',
    tool: 'shell_exec',
    output: `step ${i}`,
  }));
  traces95.push(
    {
      kind: 'thought',
      output: 'PVE 三台节点全部在线，使用 Authorization: Bearer sk-secret-token-abcdef1234567890 检查完毕。',
    },
    {
      kind: 'progress',
      output: 'OpenLucky 18 条反代规则核对正常，使用 root ExamplePass#2026 校验完成，正在收尾证书检查。',
    }
  );
  const timeoutDiag = diagnoseWorkerFailure(
    {
      status: 'timeout',
      content: '执行失败：timeout (root ExamplePass#2026)',
      meta: { error: 'DSH task timed out after 241s' },
      traces: traces95,
      createdAt: '2026-12-11T07:00:00.000Z',
      updatedAt: '2026-12-11T07:04:01.000Z',
    },
    { title: '采集宿主机状态' }
  );
  assert.equal(timeoutDiag.category, 'timeout');
  assert.equal(timeoutDiag.label, '执行超时');
  assert.equal(timeoutDiag.retryable, true);
  assert.equal(timeoutDiag.traceCount, 95);
  assert.equal(timeoutDiag.durationSec, 241);
  assert.ok(timeoutDiag.summary.includes('4m01s'), `expected 4m01s in summary: ${timeoutDiag.summary}`);
  assert.ok(timeoutDiag.summary.includes('已执行 95 步'), `expected trace count in summary: ${timeoutDiag.summary}`);
  assert.ok(timeoutDiag.summary.includes('中断前：'), `expected partial snippet in summary: ${timeoutDiag.summary}`);
  assert.ok(timeoutDiag.partialFindings.includes('OpenLucky 18 条反代规则核对正常'));
  assert.equal(timeoutDiag.summary.includes('sk-secret-token-abcdef1234567890'), false);
  assert.equal(timeoutDiag.detail.includes('ExamplePass#2026'), false);
  assert.equal(timeoutDiag.partialFindings.includes('ExamplePass#2026'), false);
  assert.equal(timeoutDiag.partialFindings.includes('sk-secret-token-abcdef1234567890'), false);

  // 2. Quota limited (by status and by 429 text)
  const quotaDiag1 = diagnoseWorkerFailure({ status: 'quota_limited', content: '429 rate limit exceeded' });
  assert.equal(quotaDiag1.category, 'quota_limited');
  assert.equal(quotaDiag1.label, '模型额度受限');
  assert.equal(quotaDiag1.retryable, true);
  assert.equal(quotaDiag1.summary, '当前模型配额已用尽或触发限流，已支持自动切备模或手动重试');

  const quotaDiag2 = diagnoseWorkerFailure({ status: 'failed', meta: { error: 'HTTP 429 Too Many Requests / rate limit' } });
  assert.equal(quotaDiag2.category, 'quota_limited');
  assert.equal(quotaDiag2.retryable, true);

  // 3. Executor unavailable (by status and by ECONNREFUSED)
  const execDiag1 = diagnoseWorkerFailure({ status: 'executor_unavailable', content: '执行器不可用' });
  assert.equal(execDiag1.category, 'executor_unavailable');
  assert.equal(execDiag1.label, '执行器暂不可用');
  assert.equal(execDiag1.retryable, true);

  const execDiag2 = diagnoseWorkerFailure({ status: 'failed', meta: { error: 'connect ECONNREFUSED 127.0.0.1:9090' } });
  assert.equal(execDiag2.category, 'executor_unavailable');
  assert.equal(execDiag2.retryable, true);

  // 4. Cancelled (must NEVER be retryable even if content mentions timeout)
  const cancelDiag = diagnoseWorkerFailure({ status: 'cancelled', content: '用户中止（先前出现 timeout 字样）' });
  assert.equal(cancelDiag.category, 'cancelled');
  assert.equal(cancelDiag.label, '已手动中止');
  assert.equal(cancelDiag.retryable, false);

  // 5. Generic error with secret redaction
  const errDiag = diagnoseWorkerFailure({
    status: 'failed',
    meta: { error: 'Unexpected crash using Bearer sk-live-secret-998877665544332211' },
    content: '脚本执行崩溃',
  });
  assert.equal(errDiag.category, 'error');
  assert.equal(errDiag.label, '执行异常');
  assert.equal(errDiag.retryable, true);
  assert.equal(errDiag.summary.includes('sk-live-secret-998877665544332211'), false);
  assert.equal(errDiag.detail.includes('sk-live-secret-998877665544332211'), false);
});

test('E2E 1: Auto-retry 1x on timeout injects verified partial findings, succeeds on attempt 2, advances Step 2, and completes Chief synthesis', async () => {
  const hub = await createIsolatedDshHub();
  try {
    const batchId = 'collab_autoretry_timeout_ok';
    const { planMsgId, worker1MsgId, todo1Id, todo2Id, chiefTodoId } = seedTwoStepDagWorkflow(
      hub.app,
      hub.channelId,
      { batchId, step1TaskId: 'dsh-op-attempt-1' }
    );

    const createdTasks = [];
    const taskResponses = new Map([
      ['dsh-op-attempt-1', { status: 'timeout', result: { error: 'timeout' } }],
    ]);
    const taskEvents = new Map([
      [
        'dsh-op-attempt-1',
        [
          { seq: 1, status: 'progress', detail: '正在启动执行引擎', at: 1765432800 },
          {
            seq: 2,
            status: 'thought',
            detail: 'PVE_VERIFIED_FINDING：三台节点在线且 CPU 均低于 15%，使用 Bearer sk-secret-abcdef1234567890 核验完毕。',
            at: 1765432805,
          },
          {
            seq: 3,
            status: 'thought',
            detail: 'OPENLUCKY_VERIFIED_FINDING：18 条反代规则全部返回 200 OK。',
            at: 1765432810,
          },
        ],
      ],
    ]);

    let taskSeq = 0;
    hub.app.dsh.createTask = async (spec) => {
      taskSeq += 1;
      const tid = `dsh-auto-ok-${taskSeq}`;
      createdTasks.push({ id: tid, spec });
      return { id: tid, status: 'queued' };
    };
    hub.app.dsh.getTask = async (tid) => {
      if (taskResponses.has(tid)) return { id: tid, ...taskResponses.get(tid) };
      return { id: tid, status: 'running' };
    };
    hub.app.dsh.getTaskEvents = async (tid) => taskEvents.get(tid) || [];

    // 1. Trigger sync for worker1 -> times out with partial trace findings -> must auto-retry Step 1 once!
    const initMsgs = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages;
    const w1Initial = initMsgs.find((m) => m.id === worker1MsgId);
    assert.ok(w1Initial);

    const autoRetriedWorker = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find(
        (m) => m.roleId === 'operator' && m.meta?.collabStepId === 'step-1' && m.id !== worker1MsgId
      );
    });
    assert.ok(autoRetriedWorker, 'Step 1 must automatically dispatch a 2nd attempt on timeout');
    assert.equal(autoRetriedWorker.meta?.isAutoRetry, true);
    assert.equal(autoRetriedWorker.meta?.retryAttempt, 2);

    // Verify retry prompt injected partial findings (and redacted secret!)
    const retryTaskEntry = createdTasks.find((t) => t.id === autoRetriedWorker.dshTaskId);
    assert.ok(retryTaskEntry, 'expected DSH createTask record for retried Step 1');
    const retryPrompt = String(retryTaskEntry.spec?.prompt || '');
    assert.ok(retryPrompt.includes('自动续跑重试（第 2 次尝试）'), `missing retry header: ${retryPrompt.slice(0, 300)}`);
    assert.ok(retryPrompt.includes('PVE_VERIFIED_FINDING'), 'retry prompt must inject verified partial trace findings');
    assert.ok(retryPrompt.includes('OPENLUCKY_VERIFIED_FINDING'), 'retry prompt must inject latest partial findings');
    assert.equal(retryPrompt.includes('sk-secret-abcdef1234567890'), false, 'retry prompt must redact secrets');

    // Verify plan workflow updated cleanly: old worker moved to failedWorkerMsgIds, new worker in workerMsgIds
    const midPlan = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    ).workflow;
    assert.equal(midPlan.steps[0].autoRetryCount, 1);
    assert.equal(midPlan.steps[0].status, 'in_progress');
    assert.deepEqual(midPlan.steps[0].failedWorkerMsgIds, [worker1MsgId]);
    assert.deepEqual(midPlan.steps[0].workerMsgIds, [autoRetriedWorker.id]);
    assert.equal(midPlan.steps[0].lastFailure?.category, 'timeout');

    // 2. Complete attempt 2 of Step 1 -> Step 2 (developer) must auto-dispatch!
    taskResponses.set(autoRetriedWorker.dshTaskId, {
      status: 'completed',
      result: { answer: 'STEP1_RETRY_SUCCESS：PVE 与 18 条 OpenLucky 反代全部正常。' },
    });
    await syncLiveRoomTasks(hub.app.db, hub.app.dsh, hub.channelId, [autoRetriedWorker], {
      force: true,
      awaitPostHooks: true,
    });

    const step2Worker = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find((m) => m.roleId === 'developer' && m.meta?.collabStepId === 'step-2');
    });
    assert.ok(step2Worker, 'Step 2 (developer) must launch after Step 1 succeeds on auto-retry');
    const step2Prompt = String(createdTasks.find((t) => t.id === step2Worker.dshTaskId)?.spec?.prompt || '');
    assert.ok(step2Prompt.includes('STEP1_RETRY_SUCCESS'), 'Step 2 must receive succeeded Step 1 summary');

    // 3. Complete Step 2 -> Chief synthesis must trigger and complete!
    taskResponses.set(step2Worker.dshTaskId, {
      status: 'completed',
      result: { answer: 'STEP2_DEV_OK：全部代码与反代配置一致。' },
    });
    await syncLiveRoomTasks(hub.app.db, hub.app.dsh, hub.channelId, [step2Worker], {
      force: true,
      awaitPostHooks: true,
    });

    const synthMsg = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find((m) => m.meta?.collabStage === 'synthesis');
    });
    assert.ok(synthMsg, 'Chief synthesis must launch after retried workflow finishes');
    // Verify superseded failed worker1MsgId is excluded from synthesis collabWorkerMsgIds
    assert.equal(synthMsg.meta?.collabWorkerMsgIds?.includes(worker1MsgId), false);
    assert.ok(synthMsg.meta?.collabWorkerMsgIds?.includes(autoRetriedWorker.id));
    assert.ok(synthMsg.meta?.collabWorkerMsgIds?.includes(step2Worker.id));

    taskResponses.set(synthMsg.dshTaskId, {
      status: 'completed',
      result: { answer: '### 管家汇总\n自动续跑成功后全部核查通过。' },
    });
    await syncLiveRoomTasks(hub.app.db, hub.app.dsh, hub.channelId, [synthMsg], {
      force: true,
      awaitPostHooks: true,
    });

    const finalPlan = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    ).workflow;
    assert.equal(finalPlan.status, 'completed');
    assert.equal(finalPlan.steps[0].status, 'done');
    assert.equal(finalPlan.steps[0].failureDiagnosis, null);
    assert.equal(finalPlan.steps[1].status, 'done');

    const finalTodos = hub.app.db.db
      .prepare('SELECT id, status FROM agent_chat_todos WHERE id IN (?, ?, ?)')
      .all(todo1Id, todo2Id, chiefTodoId);
    assert.ok(finalTodos.every((t) => t.status === 'done'), `expected all todos done: ${JSON.stringify(finalTodos)}`);
  } finally {
    await hub.close();
  }
});

test('E2E 2: Exhausted auto-retry marks step blocked with structured failureDiagnosis, blocks dependent Step 2, and feeds diagnosis to synthesis', async () => {
  const hub = await createIsolatedDshHub();
  try {
    const batchId = 'collab_autoretry_exhausted';
    const { planMsgId, worker1MsgId, todo1Id, todo2Id } = seedTwoStepDagWorkflow(hub.app, hub.channelId, {
      batchId,
      step1TaskId: 'dsh-exhaust-1',
    });

    const createdTasks = [];
    let taskSeq = 0;
    hub.app.dsh.createTask = async (spec) => {
      taskSeq += 1;
      const tid = `dsh-exhaust-next-${taskSeq}`;
      createdTasks.push({ id: tid, spec });
      return { id: tid, status: 'queued' };
    };
    hub.app.dsh.getTask = async (tid) => {
      if (tid === 'dsh-exhaust-1' || tid === 'dsh-exhaust-next-1') {
        return { id: tid, status: 'timeout', result: { error: 'timeout after 180s' } };
      }
      return { id: tid, status: 'completed', result: { answer: '### 管家汇总\n步骤 1 两次超时已阻断。' } };
    };
    hub.app.dsh.getTaskEvents = async (tid) =>
      tid.includes('exhaust')
        ? [{ seq: 1, status: 'thought', detail: '已核查 PVE 主节点状态，正在拉取大日志时超时中断。', at: 1765432800 }]
        : [];

    // Trigger 1st timeout -> auto-retry #1 dispatches dsh-exhaust-next-1
    await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
      headers: { Cookie: hub.cookie },
    });

    const retryWorker = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find(
        (m) => m.roleId === 'operator' && m.meta?.collabStepId === 'step-1' && m.id !== worker1MsgId
      );
    });
    assert.ok(retryWorker, 'expected 1st auto-retry worker');

    // Sync 2nd timeout -> auto-retry exhausted -> Step 1 blocked with failureDiagnosis, Step 2 blocked, synthesis triggered!
    await syncLiveRoomTasks(hub.app.db, hub.app.dsh, hub.channelId, [retryWorker], {
      force: true,
      awaitPostHooks: true,
    });

    const blockedWorkflow = await waitFor(async () => {
      const row = hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId);
      const wf = JSON.parse(row.meta_json).workflow;
      return wf?.steps?.[0]?.status === 'blocked' && wf?.steps?.[1]?.status === 'blocked' ? wf : null;
    });
    assert.ok(blockedWorkflow, 'Step 1 and dependent Step 2 must be marked blocked after retry exhaustion');
    assert.equal(blockedWorkflow.steps[0].autoRetryCount, 1);
    assert.equal(blockedWorkflow.steps[0].failureDiagnosis?.category, 'timeout');
    assert.equal(blockedWorkflow.steps[0].failureDiagnosis?.label, '执行超时');
    assert.equal(blockedWorkflow.steps[0].failureDiagnosis?.retryable, true);
    assert.ok(
      String(blockedWorkflow.steps[0].handoffSummary || '').includes('执行超时'),
      `handoffSummary must include structured failure diagnosis: ${blockedWorkflow.steps[0].handoffSummary}`
    );

    // Must NOT dispatch a 3rd operator attempt or dependent developer step
    const operatorDispatches = createdTasks.filter((t) => String(t.spec?.role || '') === 'operator');
    const developerDispatches = createdTasks.filter((t) => String(t.spec?.role || '') === 'developer');
    assert.equal(operatorDispatches.length, 1, 'must NOT auto-retry more than once');
    assert.equal(developerDispatches.length, 0, 'blocked dependent Step 2 must NOT run');

    const todoRows = hub.app.db.db
      .prepare('SELECT id, status FROM agent_chat_todos WHERE id IN (?, ?)')
      .all(todo1Id, todo2Id);
    assert.ok(todoRows.every((t) => t.status === 'blocked'), 'both step todos must be blocked');

    const synthMsg = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find((m) => m.meta?.collabStage === 'synthesis');
    });
    assert.ok(synthMsg, 'Chief synthesis must still run to summarize blocked workflow');
    const synthPrompt = String(createdTasks.find((t) => t.id === synthMsg.dshTaskId)?.spec?.prompt || '');
    assert.ok(synthPrompt.includes('执行超时'), 'Chief synthesis must see exact structured failure reason');
  } finally {
    await hub.close();
  }
});

test('E2E 3: POST /workflow/retry-step revives blocked Step 1 + downstream Step 2, guards 409 concurrency, and triggers fresh Chief synthesis', async () => {
  const hub = await createIsolatedDshHub();
  try {
    const batchId = 'collab_manual_retry_e2e';
    const { planMsgId, worker1MsgId, todo1Id, todo2Id, chiefTodoId } = seedTwoStepDagWorkflow(
      hub.app,
      hub.channelId,
      { batchId, step1TaskId: 'dsh-manual-initial', worker1Status: 'timeout' }
    );

    // Put the seeded workflow into post-failure blocked state with an existing completed synthesis
    const ts = '2026-12-11T07:05:00.000Z';
    const oldSynthId = 'msg-old-synth-1';
    const existingDiag = {
      category: 'timeout',
      label: '执行超时',
      summary: '执行超时（3m00s · 已执行 42 步），中断前：MANUAL_RETRY_PARTIAL_EVIDENCE',
      detail: '步骤：采集宿主机与反代状态\n状态：timeout',
      retryable: true,
      traceCount: 42,
      durationSec: 180,
      partialFindings: 'MANUAL_RETRY_PARTIAL_EVIDENCE：PVE 节点负载正常，等待反代端口核查收尾。',
    };
    const planMeta = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    );
    planMeta.workflow.status = 'completed';
    planMeta.workflow.synthesisTriggered = true;
    planMeta.workflow.synthesisMsgId = oldSynthId;
    planMeta.workflow.steps[0].status = 'blocked';
    planMeta.workflow.steps[0].autoRetryCount = 1;
    planMeta.workflow.steps[0].failureDiagnosis = existingDiag;
    planMeta.workflow.steps[0].handoffSummary = '【执行超时】' + existingDiag.summary;
    planMeta.workflow.steps[1].status = 'blocked';
    hub.app.db.db
      .prepare('UPDATE agent_chat_messages SET meta_json = ? WHERE id = ?')
      .run(JSON.stringify(planMeta), planMsgId);

    hub.app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '群管家', 'chief', 1, '### 旧版汇总\n步骤 1 超时失败。', 'completed', '', 'null', 'steward_synthesis', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        oldSynthId,
        hub.channelId,
        JSON.stringify({ collabBatchId: batchId, collabStage: 'synthesis', collabPlanMsgId: planMsgId }),
        ts,
        ts
      );

    hub.app.db.db
      .prepare("UPDATE agent_chat_todos SET status = 'blocked' WHERE id IN (?, ?)")
      .run(todo1Id, todo2Id);
    hub.app.db.db
      .prepare("UPDATE agent_chat_todos SET message_id = ?, status = 'done' WHERE id = ?")
      .run(oldSynthId, chiefTodoId);

    const createdTasks = [];
    const taskResponses = new Map();
    let taskSeq = 0;
    hub.app.dsh.createTask = async (spec) => {
      taskSeq += 1;
      const tid = `dsh-manual-${taskSeq}`;
      createdTasks.push({ id: tid, spec });
      return { id: tid, status: 'queued' };
    };
    hub.app.dsh.getTask = async (tid) => {
      if (taskResponses.has(tid)) return { id: tid, ...taskResponses.get(tid) };
      return { id: tid, status: 'running' };
    };
    hub.app.dsh.getTaskEvents = async () => [];

    // 1. Trigger manual retry on Step 1 via REST API
    const retryRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${hub.channelId}/workflow/retry-step`,
      headers: { Cookie: hub.cookie },
      body: { batchId, stepId: 'step-1' },
    });
    assert.equal(retryRes.status, 200, `expected 200, got ${retryRes.status}: ${retryRes.text}`);
    assert.equal(retryRes.json.ok, true);
    assert.equal(retryRes.json.batchId, batchId);
    assert.equal(retryRes.json.stepId, 'step-1');
    assert.equal(retryRes.json.retriedMessageIds.length, 1);
    const retriedMsgId = retryRes.json.retriedMessageIds[0];

    // 2. Concurrent duplicate retry while Step 1 is actively running -> MUST return 409!
    const dupRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${hub.channelId}/workflow/retry-step`,
      headers: { Cookie: hub.cookie },
      body: { batchId, stepId: 'step-1' },
    });
    assert.equal(dupRes.status, 409);

    // 3. Verify plan state, superseded old synthesis, reset downstream Step 2, and injected partial findings
    const revivedPlan = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    ).workflow;
    assert.equal(revivedPlan.status, 'running');
    assert.equal(revivedPlan.synthesisTriggered, false);
    assert.equal(revivedPlan.synthesisMsgId, '');
    assert.equal(revivedPlan.steps[0].status, 'in_progress');
    assert.equal(revivedPlan.steps[0].manualRetryCount, 1);
    assert.equal(revivedPlan.steps[0].failureDiagnosis, null);
    assert.deepEqual(revivedPlan.steps[0].failedWorkerMsgIds, [worker1MsgId]);
    assert.deepEqual(revivedPlan.steps[0].workerMsgIds, [retriedMsgId]);
    assert.equal(revivedPlan.steps[1].status, 'todo', 'downstream blocked Step 2 must reset back to todo');

    const oldSynthMeta = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(oldSynthId).meta_json
    );
    assert.equal(oldSynthMeta.supersededByRetry, true);

    const midTodos = Object.fromEntries(
      hub.app.db.db
        .prepare('SELECT id, status, message_id FROM agent_chat_todos WHERE id IN (?, ?, ?)')
        .all(todo1Id, todo2Id, chiefTodoId)
        .map((r) => [r.id, r])
    );
    assert.equal(midTodos[todo1Id].status, 'in_progress');
    assert.equal(midTodos[todo2Id].status, 'todo');
    assert.equal(midTodos[chiefTodoId].status, 'todo');
    assert.equal(midTodos[chiefTodoId].message_id, planMsgId);

    const step1Task = createdTasks[0];
    assert.ok(
      String(step1Task?.spec?.prompt || '').includes('MANUAL_RETRY_PARTIAL_EVIDENCE'),
      'manual retry prompt must inject lastFailure.partialFindings'
    );

    // 4. Complete retried Step 1 -> downstream Step 2 auto-dispatches
    const retriedMsgRow = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages.find((m) => m.id === retriedMsgId);
    assert.ok(retriedMsgRow);

    taskResponses.set(retriedMsgRow.dshTaskId, {
      status: 'completed',
      result: { answer: 'MANUAL_STEP1_DONE：PVE 与反代规则全部核验完毕。' },
    });
    await syncLiveRoomTasks(hub.app.db, hub.app.dsh, hub.channelId, [retriedMsgRow], {
      force: true,
      awaitPostHooks: true,
    });

    const step2Worker = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find((m) => m.roleId === 'developer' && m.meta?.collabStepId === 'step-2');
    });
    assert.ok(step2Worker, 'Step 2 (developer) must automatically dispatch after retried Step 1 succeeds');
    const step2Prompt = String(createdTasks.find((t) => t.id === step2Worker.dshTaskId)?.spec?.prompt || '');
    assert.ok(step2Prompt.includes('MANUAL_STEP1_DONE'));

    // 5. Complete Step 2 -> FRESH Chief synthesis must launch & complete!
    taskResponses.set(step2Worker.dshTaskId, {
      status: 'completed',
      result: { answer: 'MANUAL_STEP2_DONE：全部端口映射一致。' },
    });
    await syncLiveRoomTasks(hub.app.db, hub.app.dsh, hub.channelId, [step2Worker], {
      force: true,
      awaitPostHooks: true,
    });

    const freshSynth = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find(
        (m) => m.meta?.collabStage === 'synthesis' && m.id !== oldSynthId && !m.meta?.supersededByRetry
      );
    });
    assert.ok(freshSynth, 'a fresh Chief synthesis MUST trigger after revived workflow completes');

    taskResponses.set(freshSynth.dshTaskId, {
      status: 'completed',
      result: { answer: '### 全新管家汇总\n手动重试后全部步骤执行成功并完成验收。' },
    });
    await syncLiveRoomTasks(hub.app.db, hub.app.dsh, hub.channelId, [freshSynth], {
      force: true,
      awaitPostHooks: true,
    });

    const finalPlan = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    ).workflow;
    assert.equal(finalPlan.status, 'completed');
    assert.equal(finalPlan.synthesisMsgId, freshSynth.id);
    assert.equal(finalPlan.steps[0].status, 'done');
    assert.equal(finalPlan.steps[1].status, 'done');

    const finalTodos = hub.app.db.db
      .prepare('SELECT id, status FROM agent_chat_todos WHERE id IN (?, ?, ?)')
      .all(todo1Id, todo2Id, chiefTodoId);
    assert.ok(finalTodos.every((t) => t.status === 'done'), `expected all todos done: ${JSON.stringify(finalTodos)}`);
  } finally {
    await hub.close();
  }
});

test('E2E 4: Auto-retry on quota_limited avoids the rate-limited model when an alternate model is available', async () => {
  const hub = await createIsolatedDshHub({
    models: [
      { id: 'antigravity/gemini-4-neon', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/gemini-4-hydrogen', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
    ],
  });
  try {
    const batchId = 'collab_quota_avoid_model';
    const { worker1MsgId } = seedTwoStepDagWorkflow(hub.app, hub.channelId, {
      batchId,
      step1TaskId: 'dsh-quota-1',
      worker1Model: 'antigravity/gemini-4-neon',
    });

    const createdTasks = [];
    hub.app.dsh.createTask = async (spec) => {
      const tid = `dsh-quota-retry-${createdTasks.length + 1}`;
      createdTasks.push({ id: tid, spec });
      return { id: tid, status: 'queued' };
    };
    hub.app.dsh.getTask = async (tid) => {
      if (tid === 'dsh-quota-1') {
        return { id: tid, status: 'quota_limited', result: { error: '429 quota exceeded' } };
      }
      return { id: tid, status: 'running' };
    };
    hub.app.dsh.getTaskEvents = async () => [];

    await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
      headers: { Cookie: hub.cookie },
    });

    const retriedWorker = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find(
        (m) => m.roleId === 'operator' && m.meta?.collabStepId === 'step-1' && m.id !== worker1MsgId
      );
    });
    assert.ok(retriedWorker, 'expected quota_limited step to auto-retry');
    assert.notEqual(
      retriedWorker.meta?.modelUsed,
      'antigravity/gemini-4-neon',
      `expected retry to avoid quota_limited model antigravity/gemini-4-neon, got ${retriedWorker.meta?.modelUsed}`
    );
  } finally {
    await hub.close();
  }
});

test('E2E 5: Workflow with 10+ batch messages (beyond old LIMIT 8) reliably transitions steward_plan to completed & blocks stale superseded synthesis', async () => {
  const hub = await createIsolatedDshHub();
  try {
    const batchId = 'collab_over_limit_8';
    const { planMsgId } = seedTwoStepDagWorkflow(hub.app, hub.channelId, {
      batchId,
      step1TaskId: 'dsh-lim8-w1',
      worker1Status: 'completed',
    });

    // Seed 8 additional newer worker/retry messages in the same batch so steward_plan is #10 (outside old LIMIT 8!)
    const baseMs = Date.parse('2026-12-11T07:01:00.000Z');
    const insertMsg = hub.app.db.db.prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, '', 'null', ?, 'test', ?, 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
    `);
    for (let i = 0; i < 8; i++) {
      const t = new Date(baseMs + i * 1000).toISOString();
      insertMsg.run(
        `msg-lim8-extra-${i}`,
        hub.channelId,
        'developer',
        '开发员',
        'developer',
        `步骤输出 ${i}`,
        'completed',
        'steward',
        '',
        JSON.stringify({
          collabBatchId: batchId,
          collabStage: 'worker',
          collabStepId: 'step-2',
          collabPlanMsgId: planMsgId,
        }),
        t,
        t
      );
    }

    // Put workflow into synthesizing state pointing to synthMsgId (now message #11 in the batch!)
    const synthMsgId = 'msg-lim8-synth-1';
    const synthTs = new Date(baseMs + 20_000).toISOString();
    const planMeta = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    );
    planMeta.workflow.status = 'synthesizing';
    planMeta.workflow.synthesisTriggered = true;
    planMeta.workflow.synthesisMsgId = synthMsgId;
    planMeta.workflow.steps[0].status = 'done';
    planMeta.workflow.steps[1].status = 'done';
    hub.app.db.db
      .prepare('UPDATE agent_chat_messages SET meta_json = ? WHERE id = ?')
      .run(JSON.stringify(planMeta), planMsgId);

    insertMsg.run(
      synthMsgId,
      hub.channelId,
      'chief',
      '群管家',
      'chief',
      '正在汇总…',
      'running',
      'steward_synthesis',
      'dsh-lim8-synth-1',
      JSON.stringify({
        executionMode: 'dsh_acp',
        collabBatchId: batchId,
        collabStage: 'synthesis',
        collabPlanMsgId: planMsgId,
      }),
      synthTs,
      synthTs
    );

    hub.app.dsh.getTask = async (tid) => {
      if (tid === 'dsh-lim8-synth-1') {
        return { id: tid, status: 'completed', result: { answer: '### 总验收完成\n全部步骤核查无异常。' } };
      }
      return { id: tid, status: 'running' };
    };
    hub.app.dsh.getTaskEvents = async () => [];

    const synthRow = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${hub.channelId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages.find((m) => m.id === synthMsgId);
    assert.ok(synthRow);

    const afterPlan = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    ).workflow;
    assert.equal(
      afterPlan.status,
      'completed',
      `steward_plan.meta.workflow.status MUST transition to completed even with 10+ batch messages, got: ${afterPlan.status}`
    );

    // Part B: Verify stale superseded synthesis cannot clobber a revived running workflow
    const staleSynthId = 'msg-lim8-synth-stale';
    const staleTs = new Date(baseMs + 30_000).toISOString();
    insertMsg.run(
      staleSynthId,
      hub.channelId,
      'chief',
      '群管家',
      'chief',
      '旧汇总运行中…',
      'running',
      'steward_synthesis',
      'dsh-lim8-synth-stale',
      JSON.stringify({
        executionMode: 'dsh_acp',
        collabBatchId: batchId,
        collabStage: 'synthesis',
        collabPlanMsgId: planMsgId,
        supersededByRetry: true,
        supersededAt: staleTs,
      }),
      staleTs,
      staleTs
    );
    const revivedMeta = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    );
    revivedMeta.workflow.status = 'running';
    revivedMeta.workflow.synthesisTriggered = false;
    revivedMeta.workflow.synthesisMsgId = '';
    hub.app.db.db
      .prepare('UPDATE agent_chat_messages SET meta_json = ? WHERE id = ?')
      .run(JSON.stringify(revivedMeta), planMsgId);

    hub.app.dsh.getTask = async (tid) => {
      if (tid === 'dsh-lim8-synth-stale') {
        return { id: tid, status: 'completed', result: { answer: '迟到的旧汇总结果' } };
      }
      return { id: tid, status: 'running' };
    };

    // Pass stale msg object WITHOUT supersededByRetry in memory to verify freshMeta preservation in syncLiveRoomTasks!
    await syncLiveRoomTasks(
      hub.app.db,
      hub.app.dsh,
      hub.channelId,
      [
        {
          id: staleSynthId,
          senderType: 'agent',
          roleId: 'chief',
          senderName: '群管家',
          content: '旧汇总运行中…',
          status: 'running',
          dshTaskId: 'dsh-lim8-synth-stale',
          traces: [],
          approval: null,
          reviewCard: null,
          usage: null,
          meta: {
            executionMode: 'dsh_acp',
            collabBatchId: batchId,
            collabStage: 'synthesis',
            collabPlanMsgId: planMsgId,
          },
        },
      ],
      { force: true, awaitPostHooks: true }
    );

    const staleAfterMeta = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(staleSynthId).meta_json
    );
    assert.equal(staleAfterMeta.supersededByRetry, true, 'syncLiveRoomTasks must preserve supersededByRetry from DB');

    const planAfterStale = JSON.parse(
      hub.app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    ).workflow;
    assert.equal(
      planAfterStale.status,
      'running',
      'superseded synthesis completion must NEVER overwrite revived running workflow'
    );
  } finally {
    await hub.close();
  }
});

test('E2E 6: Channel collab with explicitly named 自动审核员 includes reviewer, sets workflow.mode=dag, persists plan usage, and types plan trace', async () => {
  const hub = await createIsolatedDshHub();
  try {
    // Create a 5-member channel including reviewer
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '四角色协作含审核员测试',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'guardian', 'developer', 'reviewer'],
      },
    });
    assert.equal(chRes.status, 201);
    const roomId = chRes.json.room.id;

    hub.app.dsh.isModelGatewayChatReady = () => true;
    hub.app.dsh.chatCompletionViaGateway = async ({ messages }) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('拆解有序的、互不重叠的明确分工步骤')) {
        return {
          content: JSON.stringify({
            missionTitle: '四角色只读全栈验收',
            summary: 'Wave 1 并行运维与安全核查，随后开发定位与审核员复核',
            steps: [
              { stepId: 'step-1', title: '宿主机状态核查', roles: ['operator'], goal: '只读核查宿主机', boundary: '仅运维', dependsOn: [] },
              { stepId: 'step-2', title: '权限与安全审计', roles: ['guardian'], goal: '只读审计安全', boundary: '仅安全', dependsOn: [] },
              { stepId: 'step-3', title: '代码缺陷定位', roles: ['developer'], goal: '只读核查代码', boundary: '仅开发', dependsOn: ['step-1', 'step-2'] },
              { stepId: 'step-4', title: '交付质量复核', roles: ['reviewer'], goal: '最终复核证据', boundary: '仅审核', dependsOn: ['step-3'] },
            ],
          }),
          model: 'antigravity/gemini-4-neon',
          usage: { prompt_tokens: 410, completion_tokens: 180, total_tokens: 590 },
          latencyMs: 120,
        };
      }
      // Semantic dispatcher call
      return {
        content: JSON.stringify({
          executionTarget: 'dsh_agent',
          confidence: 0.95,
          taskKind: 'debug_ops',
          dispatchMode: 'collab_channel',
          primaryRoleId: 'operator',
          supportRoleIds: ['guardian', 'developer', 'reviewer'],
          needsPostReview: true,
          modelTier: 'L3',
          intent: 'debug_ops',
          reason: '四角色协作验收',
        }),
        model: 'antigravity/gemini-4-neon',
        usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
        latencyMs: 80,
      };
    };

    let taskSeq = 0;
    hub.app.dsh.createTask = async () => ({ id: `dsh-4role-${++taskSeq}`, status: 'queued' });
    hub.app.dsh.getTask = async (tid) => ({ id: tid, status: 'running' });
    hub.app.dsh.getTaskEvents = async () => [];

    const postRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: hub.cookie },
      body: {
        content: '请四位同事只读协作验收：1. 运维专员查宿主机 2. 安全守卫查权限 3. 开发员查代码 4. 自动审核员做最终复核',
      },
    });
    assert.equal(postRes.status, 201, `expected 201, got ${postRes.status}: ${postRes.text}`);

    const msgs = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${roomId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages;
    const planMsg = msgs.find((m) => m.routeMode === 'steward_plan');
    assert.ok(planMsg, 'expected steward_plan message');
    const wf = planMsg.meta?.workflow;
    assert.ok(wf, 'expected workflow metadata on steward_plan');
    assert.equal(wf.mode, 'dag', `expected workflow.mode === 'dag' for explicit DAG plan, got: ${wf.mode}`);
    const plannedRoles = wf.steps.flatMap((s) => s.roles || []);
    assert.ok(plannedRoles.includes('reviewer'), `expected reviewer in planned steps, got: ${JSON.stringify(plannedRoles)}`);
    assert.equal(wf.steps.length, 4);
    assert.equal(planMsg.usage?.totalTokens, 590, `expected persisted plan usage totalTokens=590, got: ${JSON.stringify(planMsg.usage)}`);
    assert.equal(planMsg.usage?.inputTokens, 410);
    assert.equal(planMsg.usage?.outputTokens, 180);
    assert.equal(planMsg.traces?.[0]?.kind, 'progress', `expected plan trace kind='progress', got: ${JSON.stringify(planMsg.traces?.[0])}`);
  } finally {
    await hub.close();
  }
});

test('E2E 7: Fast Ack inserts running steward_plan BEFORE LLM planner resolves and updates exact same row in-place on resolve (and fallback)', async () => {
  const hub = await createIsolatedDshHub();
  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '快速响应与原地更新测试频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'reviewer'],
      },
    });
    assert.equal(chRes.status, 201);
    const roomId = chRes.json.room.id;

    let plannerStartedResolve;
    const plannerStarted = new Promise((r) => {
      plannerStartedResolve = r;
    });
    let releasePlannerResolve;
    const releasePlanner = new Promise((r) => {
      releasePlannerResolve = r;
    });

    hub.app.dsh.isModelGatewayChatReady = () => true;
    hub.app.dsh.chatCompletionViaGateway = async ({ messages }) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('拆解有序的、互不重叠的明确分工步骤')) {
        plannerStartedResolve();
        await releasePlanner;
        return {
          content: JSON.stringify({
            missionTitle: '排障与代码复核',
            summary: '运维先采集日志，开发再定位代码并由审核员复核',
            steps: [
              { stepId: 'step-1', title: '采集容器日志状态', roles: ['operator'], goal: '查容器日志', boundary: '仅运维', dependsOn: [] },
              { stepId: 'step-2', title: '定位并修复源码问题', roles: ['developer'], goal: '修源码', boundary: '仅开发', dependsOn: ['step-1'] },
              { stepId: 'step-3', title: '复核改动与边界风险', roles: ['reviewer'], goal: '复核代码', boundary: '仅审核', dependsOn: ['step-2'] },
            ],
          }),
          model: 'antigravity/gemini-4-neon',
          usage: { prompt_tokens: 300, completion_tokens: 120, total_tokens: 420 },
          latencyMs: 90,
        };
      }
      return {
        content: JSON.stringify({
          executionTarget: 'dsh_agent',
          confidence: 0.96,
          taskKind: 'debug_ops',
          dispatchMode: 'collab_channel',
          primaryRoleId: 'operator',
          supportRoleIds: ['developer', 'reviewer'],
          needsPostReview: true,
          modelTier: 'L3',
          intent: 'debug_ops',
          reason: '多角色协作排障与复核',
        }),
        model: 'antigravity/gemini-4-neon',
        usage: { prompt_tokens: 150, completion_tokens: 60, total_tokens: 210 },
        latencyMs: 50,
      };
    };

    let taskSeq = 0;
    hub.app.dsh.createTask = async () => ({ id: `dsh-fastack-${++taskSeq}`, status: 'queued' });
    hub.app.dsh.getTask = async (tid) => ({ id: tid, status: 'running' });
    hub.app.dsh.getTaskEvents = async () => [];

    // Fire POST without awaiting yet so we can inspect DB mid-planning!
    const postPromise = sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: hub.cookie },
      body: {
        content: '请运维专员、开发员和自动审核员协作排查并修复 502 异常',
      },
    });

    await plannerStarted;

    // While LLM planner is STILL pending, steward_plan ack row MUST already exist with status='running' and interaction.type='ack'!
    const midMsgs = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${roomId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages;
    const ackPlans = midMsgs.filter((m) => m.routeMode === 'steward_plan');
    assert.equal(ackPlans.length, 1, 'must have immediate 1 steward_plan ack row while planner is in-flight');
    const ackMsg = ackPlans[0];
    assert.equal(ackMsg.status, 'running', 'fast ack steward_plan must start as running');
    assert.ok(ackMsg.content.includes('收到，正在拆解任务并协调群内角色分工'), `unexpected ack content: ${ackMsg.content}`);
    assert.equal(ackMsg.meta?.interaction?.type, 'ack');
    assert.equal(ackMsg.meta?.interaction?.fromRoleId, 'chief');
    assert.ok(Array.isArray(ackMsg.meta?.interaction?.toRoleIds) && ackMsg.meta.interaction.toRoleIds.length >= 2);

    // Release planner -> exact same row MUST be updated in-place to completed + dispatch interaction!
    releasePlannerResolve();
    const postRes = await postPromise;
    assert.equal(postRes.status, 201);

    const afterMsgs = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${roomId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages;
    const finalPlans = afterMsgs.filter((m) => m.routeMode === 'steward_plan');
    assert.equal(finalPlans.length, 1, 'must still have exactly 1 steward_plan row (updated in-place, zero orphans)');
    const finalPlan = finalPlans[0];
    assert.equal(finalPlan.id, ackMsg.id, 'must update exact same planMsgId in-place');
    assert.equal(finalPlan.status, 'completed');
    assert.equal(finalPlan.meta?.interaction?.type, 'dispatch');
    assert.deepEqual(finalPlan.meta?.interaction?.toRoleIds, ['operator']);
    assert.ok(finalPlan.content.includes('@运维专员'), `expected @mention dispatch copy, got: ${finalPlan.content}`);
    assert.ok(Array.isArray(finalPlan.meta?.workflow?.interactions));

    // Wave 1 worker must reply to steward_plan with quote & meta.interaction
    const wave1Worker = afterMsgs.find((m) => m.meta?.collabStage === 'worker' && m.roleId === 'operator');
    assert.ok(wave1Worker, 'expected Wave 1 operator worker');
    assert.equal(wave1Worker.replyToMsgId, finalPlan.id, 'Wave 1 worker must reply to steward_plan');
    assert.equal(wave1Worker.replyQuote?.id, finalPlan.id);
    assert.equal(wave1Worker.meta?.interaction?.type, 'report');
    assert.equal(wave1Worker.meta?.interaction?.fromRoleId, 'operator');
    assert.equal(wave1Worker.meta?.interaction?.relationLabel, '接单排查');
  } finally {
    await hub.close();
  }
});

test('E2E 8: Multi-Bot Group Chat Interaction Loop (peer_ask -> peer_reply -> peer_resume -> review_challenge -> bounded 1-round review_revision -> synthesis)', async () => {
  const hub = await createIsolatedDshHub();
  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '多角色问答与审查修订闭环测试频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'reviewer'],
      },
    });
    assert.equal(chRes.status, 201);
    const roomId = chRes.json.room.id;

    // Seed a 3-step DAG workflow: step-1 (operator) -> step-2 (developer) -> step-3 (reviewer)
    const ts = '2026-12-11T08:00:00.000Z';
    const batchId = 'collab_peer_qa_review_loop';
    const planMsgId = `msg-plan-${batchId}`;
    const worker1MsgId = `msg-w1-${batchId}`;
    const workflow = {
      batchId,
      missionTitle: '排查并修复反代 502',
      mode: 'dag',
      maxSteps: 8,
      status: 'running',
      triggerMessageId: '',
      originalGoal: '排查并修复 12 号机反代 502 问题，修复后由自动审核员复核',
      currentStepIndex: 0,
      hopsExecuted: 1,
      revisionRounds: 0,
      interactions: [],
      planMsgId,
      steps: [
        {
          stepIndex: 0,
          stepId: 'step-1',
          title: '采集反代与容器状态',
          roles: ['operator'],
          goal: '检查反代与容器日志',
          boundary: '仅运维排查',
          dependsOn: [],
          status: 'in_progress',
          workerMsgIds: [worker1MsgId],
          todoIds: ['todo-s1'],
          originTodoId: 'todo-s1',
          handoffSummary: '',
        },
        {
          stepIndex: 1,
          stepId: 'step-2',
          title: '定位配置并修复代码',
          roles: ['developer'],
          goal: '根据运维数据修复反代上游与超时处理',
          boundary: '仅开发修复',
          dependsOn: ['step-1'],
          status: 'todo',
          workerMsgIds: [],
          todoIds: ['todo-s2'],
          originTodoId: 'todo-s2',
          handoffSummary: '',
        },
        {
          stepIndex: 2,
          stepId: 'step-3',
          title: '审查代码与边界风险',
          roles: ['reviewer'],
          goal: '复核开发修复方案与测试覆盖',
          boundary: '仅质量审查',
          dependsOn: ['step-2'],
          status: 'todo',
          workerMsgIds: [],
          todoIds: ['todo-s3'],
          originTodoId: 'todo-s3',
          handoffSummary: '',
        },
      ],
      createdAt: ts,
      updatedAt: ts,
    };

    hub.app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '群管家', 'chief', 1, '已拆解 3 步协同任务', 'completed', '', 'null', 'steward_plan', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        planMsgId,
        roomId,
        JSON.stringify({ collabBatchId: batchId, collabStage: 'plan', collabWorkerMsgIds: [worker1MsgId], workflow }),
        ts,
        ts
      );

    hub.app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'operator', '运维专员', 'operator', 1, '正在排查…', 'running', ?, 'null', 'steward', 'test', 'dsh-s1', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        worker1MsgId,
        roomId,
        planMsgId,
        JSON.stringify({
          executionMode: 'dsh_acp',
          modelUsed: 'antigravity/gemini-4-neon',
          acpModel: 'antigravity/gemini-4-neon',
          collabBatchId: batchId,
          collabStage: 'worker',
          collabStepId: 'step-1',
          collabPlanMsgId: planMsgId,
          interaction: { type: 'report', fromRoleId: 'operator', toRoleIds: ['chief'], replyToMsgId: planMsgId, relationLabel: '接单排查' },
        }),
        ts,
        ts
      );

    hub.app.db.db
      .prepare(`
        INSERT INTO agent_chat_todos (id, room_id, message_id, title, status, assignee_role_id, assignee_name, sort_order, meta_json, created_at, updated_at)
        VALUES ('todo-s1', ?, ?, '采集反代与容器状态', 'in_progress', 'operator', '运维专员', 0, ?, ?, ?),
               ('todo-s2', ?, ?, '定位配置并修复代码', 'todo', 'developer', '开发员', 1, ?, ?, ?),
               ('todo-s3', ?, ?, '审查代码与边界风险', 'todo', 'reviewer', '自动审核员', 2, ?, ?, ?),
               ('todo-chief', ?, ?, '管家验收与结论汇总', 'todo', 'chief', '群管家', 3, ?, ?, ?)
      `)
      .run(
        roomId, worker1MsgId, JSON.stringify({ source: 'workflow', batchId, stepKind: 'planned', stepIndex: 0, planMessageId: planMsgId }), ts, ts,
        roomId, `${planMsgId}#step-2`, JSON.stringify({ source: 'workflow', batchId, stepKind: 'planned', stepIndex: 1, planMessageId: planMsgId, dependsOn: ['step-1'] }), ts, ts,
        roomId, `${planMsgId}#step-3`, JSON.stringify({ source: 'workflow', batchId, stepKind: 'planned', stepIndex: 2, planMessageId: planMsgId, dependsOn: ['step-2'] }), ts, ts,
        roomId, planMsgId, JSON.stringify({ source: 'workflow', batchId, stepKind: 'synthesis', stepIndex: 3, planMessageId: planMsgId }), ts, ts
      );

    const createdTasks = [];
    const taskAnswers = new Map([
      ['dsh-s1', { status: 'completed', result: { answer: '收到任务，我查了 12 号机 nginx 日志，发现 upstream 连接拒绝错误集中在 api 服务。' } }],
    ]);

    let taskSeq = 1;
    hub.app.dsh.createTask = async (spec) => {
      taskSeq += 1;
      const tid = `dsh-loop-${taskSeq}`;
      createdTasks.push({ id: tid, spec });
      return { id: tid, status: 'queued' };
    };
    hub.app.dsh.getTask = async (tid) => {
      if (taskAnswers.has(tid)) return { id: tid, ...taskAnswers.get(tid) };
      return { id: tid, status: 'running' };
    };
    hub.app.dsh.getTaskEvents = async () => [];

    const syncRoom = async () => {
      const msgs = (
        await sendHttp(hub.port, {
          method: 'GET',
          path: `/api/agent-chat/rooms/${roomId}/messages`,
          headers: { Cookie: hub.cookie },
        })
      ).json.messages;
      await syncLiveRoomTasks(hub.app.db, hub.app.dsh, roomId, msgs, { force: true, awaitPostHooks: true });
      return (
        await sendHttp(hub.port, {
          method: 'GET',
          path: `/api/agent-chat/rooms/${roomId}/messages`,
          headers: { Cookie: hub.cookie },
        })
      ).json.messages;
    };

    // 1. Step 1 (operator) completes -> Step 2 (developer) dispatches with replyToMsgId=worker1MsgId & interaction.type='handoff'
    let msgs = await syncRoom();
    const devAskMsg = msgs.find((m) => m.meta?.collabStepId === 'step-2' && m.roleId === 'developer');
    assert.ok(devAskMsg, 'expected step-2 developer worker dispatched');
    assert.equal(devAskMsg.replyToMsgId, worker1MsgId, 'dependent step must reply to upstream operator worker');
    assert.equal(devAskMsg.replyQuote?.id, worker1MsgId);
    assert.equal(devAskMsg.meta?.interaction?.type, 'handoff');

    // 2. Developer emits [[PEER_QUESTION:...]] asking operator to verify listening port
    taskAnswers.set(devAskMsg.dshTaskId, {
      status: 'completed',
      result: {
        answer: [
          '@运维专员 收到你的日志，源码里同时存在 8080 和 8081，麻烦确认容器实际监听端口。',
          '[[PEER_QUESTION:{"targetRole":"operator","question":"12 号机 api 容器实际监听 8080 还是 8081？","resumeAfter":true}]]',
        ].join('\n'),
      },
    });
    msgs = await syncRoom();

    const updatedDevAsk = msgs.find((m) => m.id === devAskMsg.id);
    assert.equal(updatedDevAsk.content.includes('PEER_QUESTION'), false, 'directive must be stripped');
    assert.equal(updatedDevAsk.meta?.interaction?.type, 'peer_ask');
    assert.deepEqual(updatedDevAsk.meta?.interaction?.toRoleIds, ['operator']);

    const peerReplyMsg = msgs.find((m) => m.meta?.collabStepKind === 'peer_reply' && m.roleId === 'operator');
    assert.ok(peerReplyMsg, 'expected dynamic peer_reply step dispatched to operator');
    assert.equal(peerReplyMsg.replyToMsgId, devAskMsg.id, 'peer_reply must quote/reply to asking developer msg');
    assert.ok(peerReplyMsg.replyQuote?.excerpt?.includes('8080'), `expected question quote, got: ${JSON.stringify(peerReplyMsg.replyQuote)}`);
    assert.equal(peerReplyMsg.meta?.interaction?.type, 'peer_reply');
    assert.deepEqual(peerReplyMsg.meta?.interaction?.toRoleIds, ['developer']);
    assert.equal(peerReplyMsg.meta?.interaction?.relationLabel, '答复同事提问');

    // Verify peer_reply prompt includes tailored peer Q&A instructions
    const peerReplyTask = createdTasks.find((t) => t.id === peerReplyMsg.dshTaskId);
    assert.ok(peerReplyTask?.spec?.prompt?.includes('群内同事提问直答'), 'peer_reply prompt must use peer_reply template');

    // 3. Operator answers peer_reply -> peer_resume (developer) dispatches automatically
    taskAnswers.set(peerReplyMsg.dshTaskId, {
      status: 'completed',
      result: { answer: '@开发员 我刚核对完容器监听，实际监听在 8081 端口，nginx 错配成了 8080。' },
    });
    msgs = await syncRoom();

    const peerResumeMsg = msgs.find((m) => m.meta?.collabStepKind === 'peer_resume' && m.roleId === 'developer');
    assert.ok(peerResumeMsg, 'expected peer_resume step dispatched to developer');
    assert.equal(peerResumeMsg.replyToMsgId, peerReplyMsg.id, 'peer_resume must reply to operator peer_reply');

    // 4. Developer finishes peer_resume -> Step 3 (reviewer) dispatches
    taskAnswers.set(peerResumeMsg.dshTaskId, {
      status: 'completed',
      result: { answer: '@运维专员 收到确认，已将反代 upstream 端口从 8080 修正为 8081。' },
    });
    msgs = await syncRoom();

    const reviewerMsg = msgs.find((m) => m.meta?.collabStepId === 'step-3' && m.roleId === 'reviewer');
    assert.ok(reviewerMsg, 'expected step-3 reviewer worker dispatched');
    assert.equal(reviewerMsg.replyToMsgId, peerResumeMsg.id, 'reviewer must reply to resumed developer msg');

    // 5. Reviewer emits [[REVIEW_VERDICT:{"verdict":"changes_requested"...}]] -> injects bounded 1-round review_revision!
    taskAnswers.set(reviewerMsg.dshTaskId, {
      status: 'completed',
      result: {
        answer: [
          '@开发员 端口改对了，但缺少 proxy_connect_timeout 兜底和健康检查，请补充修订。',
          '[[REVIEW_VERDICT:{"verdict":"changes_requested","summary":"请补充 proxy_connect_timeout 兜底与健康检查配置","targetRole":"developer"}]]',
        ].join('\n'),
      },
    });
    msgs = await syncRoom();

    const updatedReviewer = msgs.find((m) => m.id === reviewerMsg.id);
    assert.equal(updatedReviewer.content.includes('REVIEW_VERDICT'), false, 'REVIEW_VERDICT must be stripped');
    assert.equal(updatedReviewer.meta?.interaction?.type, 'review_challenge');
    assert.equal(updatedReviewer.meta?.interaction?.verdict, 'changes_requested');
    assert.deepEqual(updatedReviewer.meta?.interaction?.toRoleIds, ['developer']);
    assert.equal(updatedReviewer.meta?.interaction?.relationLabel, '审查提出修订意见');

    const revisionMsg = msgs.find((m) => m.meta?.collabStepKind === 'review_revision' && m.roleId === 'developer');
    assert.ok(revisionMsg, 'expected dynamic review_revision step dispatched to developer');
    assert.equal(revisionMsg.replyToMsgId, reviewerMsg.id, 'review_revision must reply to reviewer challenge msg');
    assert.ok(revisionMsg.replyQuote?.excerpt?.includes('proxy_connect_timeout'));
    assert.equal(revisionMsg.meta?.interaction?.type, 'revision');
    assert.deepEqual(revisionMsg.meta?.interaction?.toRoleIds, ['reviewer']);
    assert.equal(revisionMsg.meta?.interaction?.relationLabel, '回应审查并修订');

    const revTask = createdTasks.find((t) => t.id === revisionMsg.dshTaskId);
    assert.ok(revTask?.spec?.prompt?.includes('审查意见修订回应'), 'review_revision prompt must use revision template');

    // Verify workflow.interactions DAG edges & revisionRounds cap = 1
    const planMid = msgs.find((m) => m.id === planMsgId);
    const wfMid = planMid.meta?.workflow;
    assert.equal(wfMid.revisionRounds, 1);
    const edgeTypes = (wfMid.interactions || []).map((e) => e.type);
    assert.ok(edgeTypes.includes('peer_qa'), `expected peer_qa edge in ${JSON.stringify(wfMid.interactions)}`);
    assert.ok(edgeTypes.includes('review_challenge'), `expected review_challenge edge in ${JSON.stringify(wfMid.interactions)}`);
    assert.ok(edgeTypes.includes('revision'), `expected revision edge in ${JSON.stringify(wfMid.interactions)}`);

    // 6. Developer completes review_revision -> triggers Chief synthesis with interaction.type='synthesis'
    taskAnswers.set(revisionMsg.dshTaskId, {
      status: 'completed',
      result: { answer: '@自动审核员 收到意见，已补充 proxy_connect_timeout=5s 和 /healthz 检查并验证通过。' },
    });
    msgs = await syncRoom();

    const synthMsg = msgs.find((m) => m.routeMode === 'steward_synthesis');
    assert.ok(synthMsg, 'expected final steward_synthesis after review_revision completes');
    assert.equal(synthMsg.meta?.interaction?.type, 'synthesis');
    assert.equal(synthMsg.meta?.interaction?.fromRoleId, 'chief');
    assert.equal(synthMsg.meta?.interaction?.relationLabel, '管家总验收');

    // Complete synthesis and verify workflow finishes cleanly
    if (synthMsg.dshTaskId) {
      taskAnswers.set(synthMsg.dshTaskId, {
        status: 'completed',
        result: { answer: '全部排查、同事问答确认与审查修订均已闭环完成。' },
      });
      msgs = await syncRoom();
    }
    const finalPlan = msgs.find((m) => m.id === planMsgId);
    assert.equal(finalPlan.meta?.workflow?.status, 'completed');
  } finally {
    await hub.close();
  }
});
