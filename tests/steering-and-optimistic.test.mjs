import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import {
  ASSISTANT_ROOM_ID,
  absorbStepsUiBlocksIntoTodos,
  assembleRoomContext,
  compactFailoverPromptContext,
  resolveInFlightPolicy,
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

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 30 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function createIsolatedHub({ gatewayUrl }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-steering-'));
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
    MODEL_GATEWAY_URL: gatewayUrl,
    MODEL_GATEWAY_API_KEY: 'test-gw-key-steering',
  });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);

    const boot = await sendHttp(port, {
      method: 'GET',
      path: '/api/agent-chat/bootstrap',
      headers: { Cookie: cookie },
    });
    assert.equal(boot.status, 200);

    app.dsh.saveConfig({
      enabled: false,
      modelGatewayUrl: gatewayUrl,
      modelGatewayKey: 'test-gw-key-steering',
      defaultAcpModel: 'antigravity/gemini-4-neon',
      demoMode: false,
    });

    return {
      app,
      port,
      cookie,
      tmpDir,
      async close() {
        await app.stop();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await app.stop().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

function writeSseReply(res, { id, model, content, promptTokens = 100, completionTokens = 30 }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(
    `data: ${JSON.stringify({
      id,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    })}\n\n`
  );
  res.write(
    `data: ${JSON.stringify({
      id,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    })}\n\n`
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

function startSteeringMockGateway({
  firstCallReply = '初步回答：另一个对话的主题是 Nginx 反向代理排障。',
  secondCallReply = '综合最终答复：另一个对话的主题是 Nginx 反向代理排障，里面的问答内容是：问 502 如何定位，答检查 upstream 超时与后端健康检查。',
} = {}) {
  const agentCalls = [];
  const call1Received = createDeferred();
  const releaseCall1 = createDeferred();

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      body = rawBody;
    }

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              model_name: 'antigravity/gemini-4-neon',
              litellm_params: { model: 'antigravity/gemini-4-neon' },
            },
            {
              model_name: 'antigravity/gemini-4-hydrogen',
              litellm_params: { model: 'antigravity/gemini-4-hydrogen' },
            },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const wantsStream = Boolean(body?.stream);
      const messages = Array.isArray(body?.messages) ? body.messages : [];

      // Non-streaming auxiliary calls (e.g., semantic router / title / memory extraction) return immediately
      if (!wantsStream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-aux',
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    taskKind: 'concept_qa',
                    executionTarget: 'gateway_direct',
                    modelTier: 'L2',
                    primaryRoleId: 'chief',
                    supportRoleIds: [],
                    needCollab: false,
                    reason: 'mock_aux',
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          })
        );
        return;
      }

      const callIndex = agentCalls.length + 1;
      agentCalls.push({ callIndex, model, messages, body });

      if (callIndex === 1) {
        call1Received.resolve({ callIndex, messages });
        await releaseCall1.promise;
        writeSseReply(res, {
          id: 'chatcmpl-steer-1',
          model,
          content: firstCallReply,
          promptTokens: 80,
          completionTokens: 24,
        });
        return;
      }

      const replyText =
        typeof secondCallReply === 'function'
          ? secondCallReply({ callIndex, messages })
          : secondCallReply;
      writeSseReply(res, {
        id: `chatcmpl-steer-${callIndex}`,
        model,
        content: replyText,
        promptTokens: 140,
        completionTokens: 48,
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        agentCalls,
        call1Received,
        releaseCall1,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('Mid-flight steering (guide) on Model Gateway triggers continuation round and answers Q2', async () => {
  const mergedFinalAnswer =
    '综合最终答复：另一个对话的主题是 Nginx 反向代理排障，里面的问答内容是：问 502 如何定位，答检查 upstream 超时与后端健康检查。';
  const mockGw = await startSteeringMockGateway({
    firstCallReply: '初步回答：另一个对话的主题是 Nginx 反向代理排障。',
    secondCallReply: mergedFinalAnswer,
  });
  const hub = await createIsolatedHub({ gatewayUrl: mockGw.url });

  try {
    const roomId = ASSISTANT_ROOM_ID;

    // 1. Send Q1
    const q1Res = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '另一个对话是什么主题' },
    });
    assert.equal(q1Res.status, 201);
    assert.equal(q1Res.json?.ok, true);
    const q1AgentMsg = q1Res.json?.agentMessages?.[0];
    assert.ok(q1AgentMsg?.id, 'expected running agent message for Q1');
    const q1AgentMsgId = q1AgentMsg.id;

    // 2. Wait until mock gateway receives Call #1 (still held open)
    await mockGw.call1Received.promise;

    // 3. Immediately send Q2 while Call #1 is still in-flight
    const q2Text = '顺便把里面的问答内容也告诉我';
    const q2Res = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: q2Text },
    });
    assert.equal(q2Res.status, 201);
    assert.equal(q2Res.json?.inFlightAction, 'guide');
    assert.equal(q2Res.json?.userMessage?.meta?.steeringTargetMsgId, q1AgentMsgId);
    assert.equal(q2Res.json?.userMessage?.meta?.steeringState, 'guiding');
    const q2UserMsgId = q2Res.json.userMessage.id;

    // 4. Release Call #1 so it returns the initial answer and triggers Call #2
    mockGw.releaseCall1.resolve();

    // 5. Wait until q1AgentMsgId reaches completed
    const finalAgentMsg = await waitFor(async () => {
      const msgRes = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${roomId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const list = msgRes.json?.messages || [];
      const target = list.find((m) => m.id === q1AgentMsgId);
      return target && target.status === 'completed' ? { target, list } : null;
    });
    assert.ok(finalAgentMsg, 'expected Q1 agent message to complete');

    // 6. Verify mock gateway received Call #2 whose messages contain Q2
    assert.equal(mockGw.agentCalls.length, 2, 'expected exactly 2 streaming gateway calls');
    const call2Messages = mockGw.agentCalls[1].messages;
    const call2Serialized = call2Messages.map((m) => `${m.role}: ${String(m.content || '')}`).join('\n');
    assert.ok(
      call2Serialized.includes(q2Text),
      `expected Call #2 messages to include Q2 steering text, got:\n${call2Serialized}`
    );

    // 7. Verify final agent message content & steering state
    const { target, list } = finalAgentMsg;
    assert.ok(
      String(target.content || '').includes(mergedFinalAnswer),
      `expected final content to contain Call #2 merged answer, got: ${target.content}`
    );
    assert.equal(target.meta?.steering?.applied, true);
    assert.equal(target.meta?.steering?.active, false);
    assert.equal(target.meta?.steering?.count, 1);
    assert.equal(target.meta?.steering?.phase, 'applied');
    assert.equal(target.meta?.liveStage, undefined);

    // 8. Verify Q2 user message flipped from 'guiding' -> 'applied'
    const q2UserMsg = list.find((m) => m.id === q2UserMsgId);
    assert.ok(q2UserMsg, 'expected Q2 user message in room history');
    assert.equal(q2UserMsg.meta?.steeringTargetMsgId, q1AgentMsgId);
    assert.equal(q2UserMsg.meta?.steeringState, 'applied');
  } finally {
    mockGw.releaseCall1.resolve();
    await hub.close();
    await mockGw.close();
  }
});

test('Multiple rapid steering messages during one in-flight run batch cleanly into Call #2 without looping', async () => {
  const mergedBatchAnswer =
    '已合并回答：主题是 Nginx 反代排障；问答内容是 502 upstream 超时排查；关键结论：1) 增大 proxy_read_timeout 2) 检查健康探针。';
  const mockGw = await startSteeringMockGateway({
    firstCallReply: '初步回答：另一个对话的主题是 Nginx 反代排障。',
    secondCallReply: mergedBatchAnswer,
  });
  const hub = await createIsolatedHub({ gatewayUrl: mockGw.url });

  try {
    const roomId = ASSISTANT_ROOM_ID;

    // 1. Send Q1
    const q1Res = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '另一个对话是什么主题' },
    });
    assert.equal(q1Res.status, 201);
    const q1AgentMsgId = q1Res.json?.agentMessages?.[0]?.id;
    assert.ok(q1AgentMsgId);

    // 2. Wait for Call #1 to arrive and stay open
    await mockGw.call1Received.promise;

    // 3. Send Q2 and Q3 rapidly while Call #1 is open
    const q2Text = '顺便把里面的问答内容也告诉我';
    const q3Text = '补充一下，把关键结论也列出来';
    const q2Res = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: q2Text },
    });
    const q3Res = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: q3Text },
    });

    assert.equal(q2Res.status, 201);
    assert.equal(q2Res.json?.inFlightAction, 'guide');
    assert.equal(q2Res.json?.userMessage?.meta?.steeringTargetMsgId, q1AgentMsgId);
    assert.equal(q2Res.json?.userMessage?.meta?.steeringState, 'guiding');

    assert.equal(q3Res.status, 201);
    assert.equal(q3Res.json?.inFlightAction, 'guide');
    assert.equal(q3Res.json?.userMessage?.meta?.steeringTargetMsgId, q1AgentMsgId);
    assert.equal(q3Res.json?.userMessage?.meta?.steeringState, 'guiding');

    const q2UserMsgId = q2Res.json.userMessage.id;
    const q3UserMsgId = q3Res.json.userMessage.id;

    // 4. Release Call #1
    mockGw.releaseCall1.resolve();

    // 5. Wait until completion
    const finalAgentMsg = await waitFor(async () => {
      const msgRes = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${roomId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const list = msgRes.json?.messages || [];
      const target = list.find((m) => m.id === q1AgentMsgId);
      return target && target.status === 'completed' ? { target, list } : null;
    });
    assert.ok(finalAgentMsg, 'expected Q1 agent message to complete');

    // 6. Both Q2 and Q3 should be batched cleanly into Call #2 (total calls === 2, no infinite loop)
    assert.equal(mockGw.agentCalls.length, 2, 'expected both rapid steering notes to batch into Call #2');
    const call2Serialized = mockGw.agentCalls[1].messages
      .map((m) => `${m.role}: ${String(m.content || '')}`)
      .join('\n');
    assert.ok(call2Serialized.includes(q2Text), 'expected Call #2 to contain Q2');
    assert.ok(call2Serialized.includes(q3Text), 'expected Call #2 to contain Q3');

    // 7. Verify final agent message and both steered user messages
    const { target, list } = finalAgentMsg;
    assert.ok(String(target.content || '').includes(mergedBatchAnswer));
    assert.equal(target.meta?.steering?.count, 2);
    assert.equal(target.meta?.steering?.applied, true);
    assert.equal(target.meta?.steering?.active, false);

    const q2UserMsg = list.find((m) => m.id === q2UserMsgId);
    const q3UserMsg = list.find((m) => m.id === q3UserMsgId);
    assert.equal(q2UserMsg?.meta?.steeringState, 'applied');
    assert.equal(q3UserMsg?.meta?.steeringState, 'applied');
  } finally {
    mockGw.releaseCall1.resolve();
    await hub.close();
    await mockGw.close();
  }
});

test('DSH async steering continuation triggers task #2 with Q2 when task #1 finishes and marks steering applied after task #2', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-dsh-steer-'));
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
    const boot = await sendHttp(port, {
      method: 'GET',
      path: '/api/agent-chat/bootstrap',
      headers: { Cookie: cookie },
    });
    assert.equal(boot.status, 200);

    const createdSpecs = [];
    const taskStates = new Map();
    const taskEvents = new Map();
    let taskSeq = 0;

    app.dsh.isLiveReady = () => true;
    app.dsh.isModelGatewayChatReady = () => false;
    app.dsh.fetchModels = async () => [
      {
        id: 'antigravity/gemini-4-neon',
        available: true,
        isAcp: true,
        isDshSchedulable: true,
        efforts: [],
      },
    ];
    app.dsh.createTask = async (spec) => {
      taskSeq += 1;
      const id = `dsh-steer-task-${taskSeq}`;
      createdSpecs.push({ id, spec });
      taskStates.set(id, { id, status: 'running' });
      taskEvents.set(id, []);
      return { id, status: 'queued' };
    };
    app.dsh.getTask = async (tid) => taskStates.get(tid) || { id: tid, status: 'running' };
    app.dsh.getTaskEvents = async (tid) => taskEvents.get(tid) || [];
    app.dsh.getTaskUsage = async () => null;
    app.dsh.getTaskArtifacts = async () => null;

    const roomId = ASSISTANT_ROOM_ID;

    // 1. Send Q1 -> creates DSH task #1
    const q1Res = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: cookie },
      body: { content: '帮我排查一下家里所有反代域名的健康状态' },
    });
    assert.equal(q1Res.status, 201);
    const q1AgentMsg = q1Res.json?.agentMessages?.[0];
    assert.ok(q1AgentMsg?.id, 'expected agent message for Q1');
    assert.equal(q1AgentMsg.dshTaskId, 'dsh-steer-task-1');
    assert.equal(createdSpecs.length, 1);
    const q1AgentMsgId = q1AgentMsg.id;

    // 2. Sync task #1 -> running
    const runningPoll = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: cookie },
    });
    assert.equal(runningPoll.status, 200);
    const runningAgent = (runningPoll.json?.messages || []).find((m) => m.id === q1AgentMsgId);
    assert.equal(runningAgent?.status, 'running');
    const singleTaskTodo = (runningPoll.json?.todos || []).find((t) => t.messageId === q1AgentMsgId);
    assert.ok(singleTaskTodo, 'expected single_task orchestrated todo for DSH task');
    assert.equal(singleTaskTodo.meta?.source, 'single_task');
    assert.equal(singleTaskTodo.meta?.batchId, `single_${q1AgentMsgId}`);
    assert.equal(singleTaskTodo.meta?.stepKind, 'single');
    assert.equal(singleTaskTodo.meta?.stepIndex, 0);
    assert.ok(singleTaskTodo.meta?.groupTitle && singleTaskTodo.meta.groupTitle.length <= 26);
    assert.ok(String(singleTaskTodo.meta?.detail || '').includes('反代域名的健康状态'));

    // 3. Send Q2 mid-flight while DSH task #1 is running -> appends guided_notes
    const q2Text = '补充一下，headscale.lab.example.com 这个需要修复';
    const q2Res = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: cookie },
      body: { content: q2Text },
    });
    assert.equal(q2Res.status, 201);
    assert.equal(q2Res.json?.inFlightAction, 'guide');
    assert.equal(q2Res.json?.userMessage?.meta?.steeringTargetMsgId, q1AgentMsgId);
    assert.equal(q2Res.json?.userMessage?.meta?.steeringState, 'guiding');
    const q2UserMsgId = q2Res.json.userMessage.id;

    // 4. Complete DSH task #1 -> syncLiveRoomTasks must trigger continuation task #2 instead of finishing
    const task1Output = '初步巡检结果：4 个域名 200 正常，headscale.lab.example.com 返回 502 Bad Gateway。';
    taskStates.set('dsh-steer-task-1', {
      id: 'dsh-steer-task-1',
      status: 'completed',
      result: { output: task1Output },
    });

    await new Promise((r) => setTimeout(r, 220));
    const afterTask1Poll = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: cookie },
    });
    assert.equal(afterTask1Poll.status, 200);
    const continuingAgent = (afterTask1Poll.json?.messages || []).find((m) => m.id === q1AgentMsgId);
    assert.equal(createdSpecs.length, 2, 'expected DSH continuation task #2 to be created');
    assert.equal(continuingAgent?.status, 'running', 'message must stay running during continuation');
    assert.equal(continuingAgent?.dshTaskId, 'dsh-steer-task-2', 'dshTaskId must swap to task #2');
    assert.equal(continuingAgent?.meta?.steering?.continuing, true);
    assert.equal(continuingAgent?.meta?.steering?.applied, false);
    assert.equal(continuingAgent?.meta?.steeringAppliedCount, 1);
    assert.equal(continuingAgent?.meta?.steeringContinuationCount, 1);
    assert.ok(
      (continuingAgent?.traces || []).some(
        (tr) => tr.tool === 'steering' && tr.title === '已收到补充引导，正在融合续跑'
      ),
      'expected steering progress trace on continuation'
    );
    const contPrompt = String(createdSpecs[1].spec?.prompt || '');
    assert.ok(contPrompt.includes(q2Text), `expected task #2 prompt to include Q2 text, got:\n${contPrompt}`);
    assert.ok(
      contPrompt.includes('headscale.lab.example.com 返回 502'),
      `expected task #2 prompt to include task #1 findings, got:\n${contPrompt}`
    );

    // 5. Complete DSH task #2 -> message completes & marks steering applied on both agent and Q2 user messages
    const task2Output = '最终整合结论：已修复 headscale.lab.example.com 反代上游端口并重载 Nginx，5 个域名全部 200 正常。';
    taskStates.set('dsh-steer-task-2', {
      id: 'dsh-steer-task-2',
      status: 'completed',
      result: { output: task2Output },
    });

    await new Promise((r) => setTimeout(r, 220));
    const finalPoll = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: cookie },
    });
    assert.equal(finalPoll.status, 200);
    const finalList = finalPoll.json?.messages || [];
    const finalAgent = finalList.find((m) => m.id === q1AgentMsgId);
    const finalQ2User = finalList.find((m) => m.id === q2UserMsgId);

    assert.equal(createdSpecs.length, 2, 'must not spawn a 3rd DSH task once notes are applied');
    assert.equal(finalAgent?.status, 'completed');
    assert.ok(String(finalAgent?.content || '').includes('已修复 headscale.lab.example.com'));
    assert.equal(finalAgent?.meta?.steering?.applied, true);
    assert.equal(finalAgent?.meta?.steering?.active, false);
    assert.equal(finalAgent?.meta?.steering?.continuing, false);
    assert.equal(finalQ2User?.meta?.steeringState, 'applied');
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3-stage Chief orchestration in #channel: sequential steward_plan -> step-by-step workers -> automatic single steward_synthesis', async () => {
  const workerCalls = [];
  const synthesisCalls = [];
  let planCallCount = 0;
  const operatorStarted = createDeferred();
  const releaseOperator = createDeferred();
  const developerStarted = createDeferred();
  const releaseDeveloper = createDeferred();
  const guardianStarted = createDeferred();
  const releaseGuardian = createDeferred();

  const mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      body = {};
    }

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
            { model_name: 'antigravity/gemini-4-hydrogen', litellm_params: { model: 'antigravity/gemini-4-hydrogen' } },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const wantsStream = Boolean(body?.stream);
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = messages
        .filter((m) => m?.role === 'system')
        .map((m) => String(m.content || ''))
        .join('\n\n');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!wantsStream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-sem-collab',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['developer', 'guardian'],
                      needsPostReview: false,
                      modelTier: 'L3',
                      minTier: 'L3',
                      intent: 'debug_ops',
                      reason: '需运维、开发、安全按序拆解核查',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 },
            })
          );
          return;
        }

        if (sysText.includes('群管家小黑') && sysText.includes('互不重叠的明确分工')) {
          planCallCount += 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-chief-plan',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      summary: '已将本次多域排查拆分为反代巡检、后端定位、WAF 核验三步顺序接力：',
                      steps: [
                        {
                          title: '核查 Nginx 反代与 TLS 证书',
                          roles: ['operator'],
                          goal: '核查 Nginx 反代、upstream 连通性与 TLS 证书状态',
                          boundary: '不改业务代码，不重复审查 WAF 规则',
                        },
                        {
                          title: '定位后端 502 接口堆栈',
                          roles: ['developer'],
                          goal: '定位后端服务 502 接口异常与错误堆栈',
                          boundary: '不重复巡检反代证书与防火墙策略',
                        },
                        {
                          title: '审计 WAF 拦截规则',
                          roles: ['guardian'],
                          goal: '审计 WAF 拦截日志与可疑访问规则',
                          boundary: '仅看安全策略，不重复核查反代配置与业务代码',
                        },
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 30, completion_tokens: 50, total_tokens: 80 },
            })
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-aux-other',
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
          })
        );
        return;
      }

      if (userText.includes('管家小黑协同验收与最终汇总')) {
        synthesisCalls.push({ model, sysText, userText });
        writeSseReply(res, {
          id: `chatcmpl-synth-${synthesisCalls.length}`,
          model,
          content:
            '### 管家小黑最终验收汇总\n- **反代与证书（运维）**：TLS 均有效，仅 headscale upstream 端口偏移。\n- **后端服务（开发）**：定位到端口配置不一致，已给出修复补丁。\n- **安全策略（安全）**：WAF 无误杀，拦截正常。',
        });
        return;
      }

      workerCalls.push({ model, sysText, userText });
      if (userText.includes('你的专属负责范围：核查 Nginx 反代')) {
        operatorStarted.resolve();
        await releaseOperator.promise;
        writeSseReply(res, {
          id: 'chatcmpl-worker-operator',
          model,
          content: '【运维专员核查完成】TLS 证书均有效，headscale upstream 端口指向旧端口 8081。',
        });
        return;
      }
      if (userText.includes('你的专属负责范围：定位后端服务 502')) {
        developerStarted.resolve();
        await releaseDeveloper.promise;
        writeSseReply(res, {
          id: 'chatcmpl-worker-developer',
          model,
          content: '【开发员核查完成】后端健康检查接口正常，已将目标端口配置对齐至 8082。',
        });
        return;
      }
      guardianStarted.resolve();
      await releaseGuardian.promise;
      writeSseReply(res, {
        id: 'chatcmpl-worker-guardian',
        model,
        content: '【安全卫士核查完成】WAF 规则正常，未见误拦 headscale 流量。',
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const gwUrl = await new Promise((resolve, reject) => {
    mockServer.on('error', reject);
    mockServer.listen(0, '127.0.0.1', () => {
      const { port } = mockServer.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });

  const hub = await createIsolatedHub({ gatewayUrl: gwUrl });

  try {
    // 1. Create a #channel with chief + operator + developer + guardian
    const createRoomRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '三阶段顺序协同测试频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    assert.equal(createRoomRes.status, 201);
    const channelId = createRoomRes.json?.room?.id;
    assert.ok(channelId, 'expected created #channel id');

    // 2. Send a multi-role collaboration request -> triggers sequential Chief workflow
    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '请协同排查线上反代、后端接口报错与 WAF 安全拦截情况并给出统一结论' },
    });
    assert.equal(sendRes.status, 201);
    assert.equal(planCallCount, 1, 'expected Stage 1 Chief planner LLM call');

    const initialAgents = sendRes.json?.agentMessages || [];
    const planMsg = initialAgents.find((m) => m.routeMode === 'steward_plan');
    const initialWorkers = initialAgents.filter((m) => m.meta?.collabStage === 'worker');

    // Verify Stage 1 Chief sequential plan message
    assert.ok(planMsg, 'expected Stage 1 Chief steward_plan message created immediately');
    assert.equal(planMsg.roleId, 'chief');
    assert.equal(planMsg.status, 'completed');
    assert.equal(planMsg.meta?.collabStage, 'plan');
    assert.ok(planMsg.meta?.collabBatchId, 'expected collabBatchId on plan message');
    assert.equal(planMsg.meta?.workflow?.mode, 'sequential');
    assert.equal(planMsg.meta?.workflow?.maxSteps, 8);
    assert.equal(planMsg.meta?.workflow?.steps?.length, 3);
    assert.equal(planMsg.meta?.workflow?.currentStepIndex, 0);
    assert.ok(String(planMsg.content || '').includes('右侧「任务清单」'));
    assert.ok(String(planMsg.content || '').includes('自动汇总验收'));
    assert.equal(String(planMsg.content || '').includes('• **'), false, 'plan message should stay concise without inline checklist');

    // STRICT SEQUENTIAL CHECK: ONLY Step 1 (operator) is launched initially!
    const batchId = planMsg.meta.collabBatchId;
    assert.equal(initialWorkers.length, 1, 'expected ONLY Step 1 worker dispatched initially (never all roles at once)');
    assert.equal(initialWorkers[0].roleId, 'operator');
    assert.equal(initialWorkers[0].meta?.collabBatchId, batchId);
    assert.equal(initialWorkers[0].meta?.collabStepIndex, 0);
    assert.equal(initialWorkers[0].meta?.collabPlanMsgId, planMsg.id);
    assert.ok(initialWorkers[0].meta?.collabFocus);

    // Wait until Step 1 (operator) reaches gateway and verify developer/guardian have NOT started yet
    await operatorStarted.promise;
    assert.equal(workerCalls.length, 1, 'only operator should have been invoked at Step 1');

    // Verify right-hand Task Progress todos immediately after dispatch:
    // Step 1 (operator): in_progress, Step 2 (developer): todo, Step 3 (guardian): todo, Chief acceptance: todo
    const initialTodosRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/todos`,
      headers: { Cookie: hub.cookie },
    });
    assert.equal(initialTodosRes.status, 200);
    const initialTodos = initialTodosRes.json?.todos || [];
    assert.equal(initialTodos.length, 4, `expected 4 orchestrated todos right after dispatch, got ${initialTodos.length}`);
    assert.equal(initialTodos.find((t) => t.assigneeRoleId === 'operator')?.status, 'in_progress');
    assert.equal(initialTodos.find((t) => t.assigneeRoleId === 'operator')?.messageId, initialWorkers[0].id);
    assert.equal(initialTodos.find((t) => t.assigneeRoleId === 'developer')?.status, 'todo');
    assert.equal(initialTodos.find((t) => t.assigneeRoleId === 'guardian')?.status, 'todo');
    assert.equal(initialTodos.find((t) => t.assigneeRoleId === 'chief')?.status, 'todo');

    // 3. Release Step 1 (operator) -> Step 2 (developer) starts automatically with compact handoff summary
    releaseOperator.resolve();
    await developerStarted.promise;
    assert.equal(workerCalls.length, 2, 'developer must start after operator finishes, while guardian stays queued');
    assert.ok(
      workerCalls[1].userText.includes('前序步骤已验证交接摘要') &&
        workerCalls[1].userText.includes('headscale upstream 端口指向旧端口 8081'),
      'Step 2 developer must receive compact verified handoff summary from Step 1 operator'
    );

    const step2TodosRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/todos`,
      headers: { Cookie: hub.cookie },
    });
    const step2Todos = step2TodosRes.json?.todos || [];
    assert.equal(step2Todos.find((t) => t.assigneeRoleId === 'operator')?.status, 'done');
    assert.equal(step2Todos.find((t) => t.assigneeRoleId === 'developer')?.status, 'in_progress');
    assert.equal(step2Todos.find((t) => t.assigneeRoleId === 'guardian')?.status, 'todo');
    assert.equal(step2Todos.find((t) => t.assigneeRoleId === 'chief')?.status, 'todo');

    // 4. Release Step 2 (developer) -> Step 3 (guardian) starts automatically
    releaseDeveloper.resolve();
    await guardianStarted.promise;
    assert.equal(workerCalls.length, 3, 'guardian must start only after developer completes');
    assert.ok(
      workerCalls[2].userText.includes('8082'),
      'Step 3 guardian must receive compact verified handoff summary from Step 2 developer'
    );

    const step3TodosRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/todos`,
      headers: { Cookie: hub.cookie },
    });
    const step3Todos = step3TodosRes.json?.todos || [];
    assert.equal(step3Todos.find((t) => t.assigneeRoleId === 'operator')?.status, 'done');
    assert.equal(step3Todos.find((t) => t.assigneeRoleId === 'developer')?.status, 'done');
    assert.equal(step3Todos.find((t) => t.assigneeRoleId === 'guardian')?.status, 'in_progress');
    assert.equal(step3Todos.find((t) => t.assigneeRoleId === 'chief')?.status, 'todo');

    // Synthesis must NOT fire while Step 3 is still running
    const midMsgsRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
    });
    assert.equal(
      (midMsgsRes.json?.messages || []).filter((m) => m.meta?.collabStage === 'synthesis').length,
      0,
      'Stage 3 synthesis must NOT fire while Step 3 guardian is still running'
    );

    // 5. Release Step 3 (guardian) -> Stage 3 Chief steward_synthesis automatically runs and completes ONCE
    releaseGuardian.resolve();
    const finalList = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const list = r.json?.messages || [];
      const synth = list.find(
        (m) => m.meta?.collabBatchId === batchId && m.meta?.collabStage === 'synthesis'
      );
      return synth && synth.status === 'completed' ? list : null;
    });
    assert.ok(finalList, 'expected Stage 3 Chief steward_synthesis message to complete automatically');

    const synthMsgs = finalList.filter(
      (m) => m.meta?.collabBatchId === batchId && m.meta?.collabStage === 'synthesis'
    );
    assert.equal(synthMsgs.length, 1, 'Stage 3 synthesis must be created exactly once');
    const synthMsg = synthMsgs[0];
    assert.equal(synthMsg.roleId, 'chief');
    assert.equal(synthMsg.routeMode, 'steward_synthesis');
    assert.equal(synthMsg.status, 'completed');
    assert.equal(synthMsg.meta?.collabWorkerMsgIds?.length, 3);
    assert.ok(String(synthMsg.content || '').includes('管家小黑最终验收汇总'));

    assert.equal(synthesisCalls.length, 1, 'expected exactly 1 synthesis gateway call');
    assert.ok(synthesisCalls[0].userText.includes('运维专员核查完成'));
    assert.ok(synthesisCalls[0].userText.includes('开发员核查完成'));
    assert.ok(synthesisCalls[0].userText.includes('安全卫士核查完成'));

    // Verify all 4/4 orchestrated todos are 'done' and Chief's synthesis todo was relinked to synthMsg.id
    const finalTodosRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/todos`,
      headers: { Cookie: hub.cookie },
    });
    assert.equal(finalTodosRes.status, 200);
    const finalTodos = finalTodosRes.json?.todos || [];
    assert.equal(finalTodos.length, 4, `expected 4 todos after Stage 3 completion, got ${finalTodos.length}`);
    assert.ok(
      finalTodos.every((t) => t.status === 'done'),
      `expected all 4/4 todos to be 'done', got: ${JSON.stringify(finalTodos.map((t) => ({ role: t.assigneeRoleId, status: t.status })))}`
    );
    const finalChiefTodo = finalTodos.find((t) => t.assigneeRoleId === 'chief');
    assert.equal(finalChiefTodo?.messageId, synthMsg.id, 'Chief synthesis todo must relink to synthesisMsgId');
    assert.equal(finalChiefTodo?.meta?.stepKind, 'synthesis');
    assert.equal(finalChiefTodo?.title, '管家验收与结论汇总');
    for (const ft of finalTodos) {
      assert.equal(ft.meta?.source, 'workflow');
      assert.equal(ft.meta?.batchId, batchId);
      assert.ok(ft.meta?.groupTitle && ft.meta.groupTitle.length <= 28);
    }

    const finalPlanMsg = finalList.find((m) => m.id === planMsg.id);
    assert.equal(finalPlanMsg?.meta?.workflow?.status, 'completed');
  } finally {
    releaseOperator.resolve();
    releaseDeveloper.resolve();
    releaseGuardian.resolve();
    await hub.close();
    await new Promise((r) => mockServer.close(r));
  }
});

test('absorbStepsUiBlocksIntoTodos strips type:steps from uiBlocks and persists deduplicated items into agent_chat_todos', async () => {
  const mockGw = await startSteeringMockGateway({
    firstCallReply: [
      '已整理排查结论，相关进度已同步。',
      '',
      '```genui',
      JSON.stringify([
        {
          type: 'steps',
          title: '静态进度清单',
          items: [
            { title: '检查反代配置', status: 'done', owner: '运维' },
            { title: '定位 502 接口', status: 'in_progress', owner: '开发' },
            { title: '处理证书告警', status: 'warn', owner: '安全' },
            { title: '回归健康检查', status: 'todo' },
          ],
        },
        {
          type: 'kv',
          title: '关键指标',
          items: [{ label: '状态', value: '正常' }],
        },
      ]),
      '```',
    ].join('\n'),
  });
  mockGw.releaseCall1.resolve();
  const hub = await createIsolatedHub({ gatewayUrl: mockGw.url });

  try {
    // 1. Direct helper unit verification (mapping + dedup + strip)
    const unitRoomRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: { name: 'Steps吸收单测房间', kind: 'channel', defaultRoleId: 'chief' },
    });
    assert.equal(unitRoomRes.status, 201);
    const unitRoomId = unitRoomRes.json?.room?.id;

    const filtered = absorbStepsUiBlocksIntoTodos(hub.app.db, {
      roomId: unitRoomId,
      messageId: 'msg-unit-steps-1',
      roleId: 'operator',
      roleName: '运维专员',
      uiBlocks: [
        { type: 'metrics', title: '指标', items: [{ label: 'CPU', value: '12%' }] },
        {
          type: 'steps',
          title: '排障步骤',
          items: [
            { title: '步骤一：采集日志', status: 'done', owner: '运维' },
            { title: '步骤二：重启服务', status: 'in_progress' },
            { title: '步骤三：排查阻断项', status: 'warn', owner: '安全' },
            { title: '步骤四：验证闭环', status: 'todo' },
            { title: '步骤一：采集日志', status: 'todo' }, // duplicate normalized title -> skipped
          ],
        },
      ],
    });
    assert.deepEqual(
      filtered.map((b) => b.type),
      ['metrics'],
      'type:steps must be stripped while preserving non-steps uiBlocks'
    );
    const unitTodos = hub.app.db.db
      .prepare('SELECT title, status, assignee_role_id, assignee_name, message_id, meta_json FROM agent_chat_todos WHERE room_id = ? ORDER BY sort_order ASC')
      .all(unitRoomId);
    assert.equal(unitTodos.length, 4);
    assert.deepEqual(
      unitTodos.map((t) => ({ title: t.title, status: t.status })),
      [
        { title: '步骤一：采集日志', status: 'done' },
        { title: '步骤二：重启服务', status: 'in_progress' },
        { title: '步骤三：排查阻断项', status: 'blocked' },
        { title: '步骤四：验证闭环', status: 'todo' },
      ]
    );
    assert.equal(unitTodos[0].assignee_name, '运维');
    assert.equal(unitTodos[1].assignee_name, '运维专员');
    unitTodos.forEach((ut, idx) => {
      const m = JSON.parse(ut.meta_json || '{}');
      assert.equal(m.source, 'absorbed_steps');
      assert.equal(m.batchId, 'steps_msg-unit-steps-1');
      assert.equal(m.groupTitle, '排障步骤');
      assert.equal(m.stepKind, 'planned');
      assert.equal(m.stepIndex, idx);
    });

    // 2. End-to-end gateway message with steps + kv -> strips steps from message.uiBlocks and persists todos
    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '帮我梳理一下当前排查结论和关键指标', disableAutoSpawn: true },
    });
    assert.equal(sendRes.status, 201);
    const msgId = sendRes.json?.agentMessages?.[0]?.id;
    assert.ok(msgId);

    const completedMsg = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const target = (r.json?.messages || []).find((m) => m.id === msgId);
      return target && target.status === 'completed' ? target : null;
    });
    assert.ok(completedMsg, 'expected gateway message to complete');
    assert.equal(
      (completedMsg.uiBlocks || []).some((b) => b.type === 'steps'),
      false,
      'steps uiBlock must be stripped from completed message uiBlocks'
    );
    assert.deepEqual(
      (completedMsg.uiBlocks || []).map((b) => b.type),
      ['kv'],
      'non-steps kv uiBlock must be preserved'
    );

    const roomTodosRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/todos`,
      headers: { Cookie: hub.cookie },
    });
    assert.equal(roomTodosRes.status, 200);
    const roomTodos = roomTodosRes.json?.todos || [];
    const byTitle = new Map(roomTodos.map((t) => [t.title, t.status]));
    assert.equal(byTitle.get('检查反代配置'), 'done');
    assert.equal(byTitle.get('定位 502 接口'), 'in_progress');
    assert.equal(byTitle.get('处理证书告警'), 'blocked');
    assert.equal(byTitle.get('回归健康检查'), 'todo');
    const absorbedSample = roomTodos.find((t) => t.title === '检查反代配置');
    assert.equal(absorbedSample?.meta?.source, 'absorbed_steps');
    assert.equal(absorbedSample?.meta?.batchId, `steps_${msgId}`);
    assert.equal(absorbedSample?.meta?.stepKind, 'planned');
  } finally {
    mockGw.releaseCall1.resolve();
    await hub.close();
    await mockGw.close();
  }
});

test('Production incident reproduction: chief running + guided note -> unmentioned specialist action triggers handoff_supersede with full context, cancels DSH task, and leaves zero duplicate agents', async () => {
  let semanticStage = 0;

  const mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      body = {};
    }

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
            { model_name: 'antigravity/gemini-4-hydrogen', litellm_params: { model: 'antigravity/gemini-4-hydrogen' } },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = messages
        .filter((m) => m?.role === 'system')
        .map((m) => String(m.content || ''))
        .join('\n\n');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (sysText.includes('统一语义调度器')) {
        semanticStage += 1;
        const isAdjustMsg = userText.includes('你需要调整以下');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `chatcmpl-sem-${semanticStage}`,
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify(
                    isAdjustMsg
                      ? {
                          executionTarget: 'dsh_agent',
                          confidence: 0.94,
                          taskKind: 'code_fix',
                          dispatchMode: 'single',
                          primaryRoleId: 'developer',
                          supportRoleIds: [],
                          modelTier: 'L3',
                          minTier: 'L3',
                          intent: 'coding_ui',
                          reason: '需要开发员调整桌面排序',
                        }
                      : {
                          executionTarget: 'dsh_agent',
                          confidence: 0.92,
                          taskKind: 'debug_ops',
                          dispatchMode: 'single',
                          primaryRoleId: 'chief',
                          supportRoleIds: [],
                          modelTier: 'L2',
                          minTier: 'L2',
                          intent: 'debug_ops',
                          reason: '群管家查询电视应用',
                        }
                  ),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 15, completion_tokens: 15, total_tokens: 30 },
          })
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-aux-handoff',
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const gwUrl = await new Promise((resolve, reject) => {
    mockServer.on('error', reject);
    mockServer.listen(0, '127.0.0.1', () => {
      const { port } = mockServer.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });

  const hub = await createIsolatedHub({ gatewayUrl: gwUrl });

  try {
    // Enable live DSH execution stub (matching real production DSH + Gateway hybrid setup)
    const createdTasks = [];
    const cancelledTaskIds = [];
    const taskStates = new Map();
    let taskSeq = 0;

    hub.app.dsh.isLiveReady = () => true;
    hub.app.dsh.fetchModels = async () => [
      { id: 'antigravity/gemini-4-neon', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
      { id: 'antigravity/gemini-4-hydrogen', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
    ];
    hub.app.dsh.createTask = async (spec) => {
      taskSeq += 1;
      const id = `dsh-handoff-task-${taskSeq}`;
      createdTasks.push({ id, spec });
      taskStates.set(id, { id, status: 'running' });
      return { id, status: 'queued' };
    };
    hub.app.dsh.cancelTask = async (tid) => {
      cancelledTaskIds.push(tid);
      taskStates.set(tid, { id: tid, status: 'cancelled' });
      return { ok: true };
    };
    hub.app.dsh.getTask = async (tid) => taskStates.get(tid) || { id: tid, status: 'running' };
    hub.app.dsh.getTaskEvents = async () => [];
    hub.app.dsh.getTaskUsage = async () => null;
    hub.app.dsh.getTaskArtifacts = async () => null;

    // Unit verification of resolveInFlightPolicy Subcase A
    const baseNow = Date.parse('2026-12-12T08:54:41.000Z');
    const unitHistory = [
      { id: 'u1', senderType: 'user', content: '笑脸是什么应用', createdAt: new Date(baseNow).toISOString() },
      {
        id: 'a1',
        senderType: 'agent',
        roleId: 'chief',
        senderName: '群管家',
        status: 'running',
        replyToMsgId: 'u1',
        meta: {
          guided_notes: [{ text: '默认应该哔哩哔哩 飞牛 smart moonfin 在第一页', at: new Date(baseNow + 26000).toISOString() }],
        },
        createdAt: new Date(baseNow + 1000).toISOString(),
      },
    ];
    const unitDecision = resolveInFlightPolicy({
      inFlightPolicy: 'auto',
      messages: unitHistory,
      roleId: 'developer',
      newContent: '你需要调整以下',
      allowCrossRole: true,
      hasExplicitMention: false,
      roomKind: 'channel',
    });
    assert.equal(unitDecision.action, 'handoff_supersede');
    assert.equal(unitDecision.targetMsg?.id, 'a1');
    assert.equal(unitDecision.prevPrompt, '笑脸是什么应用');
    assert.deepEqual(unitDecision.prevGuidedNotes, ['默认应该哔哩哔哩 飞牛 smart moonfin 在第一页']);
    assert.equal(unitDecision.reason, 'specialist_takeover_from_chief');

    // E2E verification on a multi-member #channel matching room_06ad6faa72bc
    const roomRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '电视桌面调试频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'developer', 'operator', 'researcher'],
      },
    });
    assert.equal(roomRes.status, 201);
    const channelId = roomRes.json.room.id;

    // 1. 16:54:41 User asks "笑脸是什么应用" -> chief starts running on DSH task #1
    const r1 = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '笑脸是什么应用', nowMs: baseNow },
    });
    assert.equal(r1.status, 201);
    const chiefMsgId = r1.json?.agentMessages?.[0]?.id;
    assert.ok(chiefMsgId);
    assert.equal(r1.json?.agentMessages?.[0]?.roleId, 'chief');
    assert.equal(r1.json?.agentMessages?.[0]?.dshTaskId, 'dsh-handoff-task-1');

    // 2. 16:55:07 User sends "默认应该哔哩哔哩 飞牛 smart moonfin 在第一页" -> steered into running chief
    const r2 = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '默认应该哔哩哔哩 飞牛 smart moonfin 在第一页', nowMs: baseNow + 26_000 },
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.json?.inFlightAction, 'guide');
    assert.equal(r2.json?.affectedMsgId, chiefMsgId);

    // 3. 16:55:11 (4s later) User sends unmentioned "你需要调整以下" -> routed to developer -> handoff_supersede!
    const r3 = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '你需要调整以下', nowMs: baseNow + 30_000 },
    });
    assert.equal(r3.status, 201);
    assert.equal(r3.json?.inFlightAction, 'handoff_supersede');
    assert.equal(r3.json?.affectedMsgId, chiefMsgId);
    const devMsg = r3.json?.agentMessages?.[0];
    assert.ok(devMsg?.id, 'expected developer agent message');
    assert.equal(devMsg.roleId, 'developer');
    assert.equal(devMsg.meta?.supersededMsgId, chiefMsgId);
    assert.equal(devMsg.meta?.supersededRoleId, 'chief');

    // Verify chief's live DSH task was cancelled cleanly
    assert.deepEqual(cancelledTaskIds, ['dsh-handoff-task-1']);

    // ONLY 1 active agent (developer) — chief must NOT still be running!
    assert.equal(r3.json?.activeSubagents?.length, 1, 'must have ONLY 1 running agent (no duplicate fighting)');
    assert.equal(r3.json?.activeSubagents?.[0]?.roleId, 'developer');

    // Verify developer DSH prompt received FULL folded context (chief original prompt + guided note + current command)
    assert.equal(createdTasks.length, 2);
    const devPrompt = String(createdTasks[1].spec?.prompt || '');
    assert.ok(devPrompt.includes('[已接手群管家进行中任务，完整上下文]'), `got:\n${devPrompt}`);
    assert.ok(devPrompt.includes('笑脸是什么应用'));
    assert.ok(devPrompt.includes('默认应该哔哩哔哩 飞牛 smart moonfin 在第一页'));
    assert.ok(devPrompt.includes('你需要调整以下'));

    // Verify chief DB row is cancelled with meta.supersededByRole = 'developer'
    const msgsRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
    });
    const list = msgsRes.json?.messages || [];
    const cancelledChief = list.find((m) => m.id === chiefMsgId);
    assert.equal(cancelledChief?.status, 'cancelled');
    assert.equal(cancelledChief?.meta?.supersededByRole, 'developer');
  } finally {
    await hub.close();
    await new Promise((r) => mockServer.close(r));
  }
});

test('Running specialist absorbs unmentioned cross-role follow-up via guide/interrupt_merge instead of spawning a competing second role', async () => {
  const operatorStarted = createDeferred();
  const releaseOperator = createDeferred();
  const calls = [];

  const mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      body = {};
    }

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const wantsStream = Boolean(body?.stream);
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = messages
        .filter((m) => m?.role === 'system')
        .map((m) => String(m.content || ''))
        .join('\n\n');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!wantsStream) {
        if (sysText.includes('统一语义调度器')) {
          // Deliberately classify the unmentioned follow-up as 'developer' while 'operator' is running
          const routedRole = userText.includes('把顺序改一下') ? 'developer' : 'operator';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-sem-spec',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.91,
                      taskKind: 'debug_ops',
                      dispatchMode: 'single_role',
                      primaryRoleId: routedRole,
                      supportRoleIds: [],
                      modelTier: 'L2',
                      minTier: 'L2',
                      intent: 'debug_ops',
                      reason: `mock_route_${routedRole}`,
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-aux-spec',
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
          })
        );
        return;
      }

      const idx = calls.length + 1;
      calls.push({ idx, sysText, userText });
      if (idx === 1) {
        operatorStarted.resolve();
        await releaseOperator.promise;
        writeSseReply(res, { id: 'chatcmpl-op-1', model, content: '运维专员初步排查完成。' });
        return;
      }
      writeSseReply(res, { id: `chatcmpl-op-${idx}`, model, content: '运维专员已融合顺序调整并完成。' });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const gwUrl = await new Promise((resolve, reject) => {
    mockServer.on('error', reject);
    mockServer.listen(0, '127.0.0.1', () => {
      const { port } = mockServer.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });

  const hub = await createIsolatedHub({ gatewayUrl: gwUrl });

  try {
    // Unit check: correction while operator is running -> interrupt_merge keeping operator role
    const runningOpHistory = [
      { id: 'u1', senderType: 'user', content: '排查电视 192.168.31.122 应用布局' },
      { id: 'op1', senderType: 'agent', roleId: 'operator', senderName: '运维专员', status: 'running', replyToMsgId: 'u1', subagentSeq: 1 },
    ];
    const corrDecision = resolveInFlightPolicy({
      inFlightPolicy: 'auto',
      messages: runningOpHistory,
      roleId: 'developer',
      newContent: '不对，别改布局了，改成只截个图',
      allowCrossRole: true,
      hasExplicitMention: false,
      roomKind: 'channel',
    });
    assert.equal(corrDecision.action, 'interrupt_merge');
    assert.equal(corrDecision.targetMsg?.id, 'op1');
    assert.equal(corrDecision.overrideRoleId, 'operator');

    // E2E check: unmentioned short follow-up while operator is running -> guide into operator
    const roomRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '运维单责防冲突频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer'],
      },
    });
    const channelId = roomRes.json.room.id;

    const r1 = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '@运维专员 检查电视 192.168.31.122 的桌面应用' },
    });
    assert.equal(r1.status, 201);
    const opMsgId = r1.json.agentMessages[0].id;
    assert.equal(r1.json.agentMessages[0].roleId, 'operator');
    await operatorStarted.promise;

    const r2 = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '把顺序改一下，哔哩哔哩放最前面' },
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.json?.inFlightAction, 'guide');
    assert.equal(r2.json?.affectedMsgId, opMsgId);
    assert.equal(r2.json?.agentMessages?.length, 1);
    assert.equal(r2.json?.agentMessages?.[0]?.id, opMsgId);
    assert.equal(r2.json?.agentMessages?.[0]?.roleId, 'operator');
    assert.equal(r2.json?.activeSubagents?.length, 1, 'must NOT spawn a competing developer agent');

    releaseOperator.resolve();
    const completedOp = await waitFor(async () => {
      const mRes = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const target = (mRes.json?.messages || []).find((m) => m.id === opMsgId);
      return target && target.status === 'completed' ? target : null;
    });
    assert.ok(completedOp, 'expected steered operator message to complete');
    assert.equal(calls.length, 2, 'operator should finish round 1 + steering continuation round 2');
    assert.ok(calls[1].userText.includes('把顺序改一下，哔哩哔哩放最前面'));
  } finally {
    releaseOperator.resolve();
    await hub.close();
    await new Promise((r) => mockServer.close(r));
  }
});

test('Explicit @mention & explicit parallel cue keep true parallel execution and inject [当前频道实时协同状态] + [近期分工记录]', async () => {
  const opStarted = createDeferred();
  const releaseOp = createDeferred();
  const res1Started = createDeferred();
  const res2Started = createDeferred();
  const streamCalls = [];

  const mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      body = {};
    }

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const wantsStream = Boolean(body?.stream);
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = messages
        .filter((m) => m?.role === 'system')
        .map((m) => String(m.content || ''))
        .join('\n\n');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!wantsStream) {
        if (sysText.includes('统一语义调度器')) {
          const primaryRoleId = userText.includes('调研') ? 'researcher' : 'operator';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-sem-par',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.95,
                      taskKind: 'concept_qa',
                      dispatchMode: 'single_role',
                      primaryRoleId,
                      supportRoleIds: [],
                      modelTier: 'L2',
                      minTier: 'L2',
                      intent: 'concept_qa',
                      reason: `mock_parallel_${primaryRoleId}`,
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-aux-par',
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
          })
        );
        return;
      }

      const rec = { idx: streamCalls.length + 1, sysText, userText };
      streamCalls.push(rec);
      if (rec.idx === 1) {
        opStarted.resolve(rec);
        await releaseOp.promise;
        writeSseReply(res, { id: 'chatcmpl-par-op', model, content: '运维专员已完成电视 ADB 排查。' });
        return;
      }
      if (rec.idx === 2) {
        res1Started.resolve(rec);
        writeSseReply(res, { id: 'chatcmpl-par-r1', model, content: '调研员并行调研结果 #1。' });
        return;
      }
      res2Started.resolve(rec);
      writeSseReply(res, { id: 'chatcmpl-par-r2', model, content: '调研员并行调研结果 #2。' });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const gwUrl = await new Promise((resolve, reject) => {
    mockServer.on('error', reject);
    mockServer.listen(0, '127.0.0.1', () => {
      const { port } = mockServer.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });

  const hub = await createIsolatedHub({ gatewayUrl: gwUrl });

  try {
    // 1. Unit check of assembleRoomContext: [当前频道实时协同状态] + [近期分工记录]
    const now = Date.parse('2026-12-12T09:10:00.000Z');
    const assembled = assembleRoomContext({
      room: {
        id: 'room-coord-unit',
        kind: 'channel',
        name: '电视协同室',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'researcher'],
        contextBudgetTokens: 12000,
      },
      roles: BUILTIN_DSH_ROLES,
      targetRoleId: 'developer',
      currentQuery: '帮我调研桌面图标配置',
      nowMs: now,
      messages: [
        { id: 'u-old', senderType: 'user', content: '连接电视 192.168.31.122 并检查 ADB 状态', createdAt: new Date(now - 3 * 60_000).toISOString() },
        {
          id: 'a-old',
          senderType: 'agent',
          roleId: 'operator',
          senderName: '运维专员',
          status: 'completed',
          replyToMsgId: 'u-old',
          content: '已连接 adb 192.168.31.122:5555 并拉取应用列表。',
          meta: { executionMode: 'dsh_acp' },
          createdAt: new Date(now - 2 * 60_000).toISOString(),
          updatedAt: new Date(now - 2 * 60_000).toISOString(),
        },
        { id: 'u-live', senderType: 'user', content: '查下电视当前前台进程', createdAt: new Date(now - 10_000).toISOString() },
        {
          id: 'a-live',
          senderType: 'agent',
          roleId: 'researcher',
          senderName: '调研员',
          status: 'running',
          replyToMsgId: 'u-live',
          content: '正在思考中…',
          createdAt: new Date(now - 9_000).toISOString(),
        },
      ],
    });
    assert.ok(assembled.promptContext.includes('[当前频道实时协同状态]'));
    assert.ok(assembled.promptContext.includes('调研员(researcher) 正在执行：查下电视当前前台进程'));
    assert.ok(assembled.promptContext.includes('严禁重复执行其他正在运行角色已接手的同一设备、同一文件或同一目标操作'));
    assert.ok(assembled.promptContext.includes('[近期分工记录]'));
    assert.ok(assembled.promptContext.includes('运维专员(operator) 刚完成'));

    // 2. E2E check: explicit @mention and explicit parallel cue while operator is running
    const roomRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '显式并行与协同状态频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'researcher'],
      },
    });
    const channelId = roomRes.json.room.id;

    const rOp = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '@运维专员 排查电视 192.168.31.122 应用列表' },
    });
    assert.equal(rOp.status, 201);
    await opStarted.promise;

    // 2a. Explicit @mention spawns parallel agent AND injects [当前频道实时协同状态]
    const rMention = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '@调研员 帮我查下 Android TV 开源桌面方案' },
    });
    assert.equal(rMention.status, 201);
    assert.equal(rMention.json?.agentMessages?.[0]?.roleId, 'researcher');
    assert.equal(rMention.json?.activeSubagents?.length, 2, 'explicit @mention must run in parallel');
    const r1Call = await res1Started.promise;
    assert.ok(r1Call.sysText.includes('[当前频道实时协同状态]'), 'parallel peer must receive live coordination block');
    assert.ok(r1Call.sysText.includes('运维专员(operator) 正在执行：排查电视 192.168.31.122 应用列表'));
    assert.ok(r1Call.sysText.includes('严禁重复执行其他正在运行角色已接手的同一设备、同一文件或同一目标操作'));

    // Wait for researcher #1 to settle before testing unmentioned explicit parallel cue
    await waitFor(async () => {
      const mRes = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const rMsg = (mRes.json?.messages || []).find((m) => m.id === rMention.json.agentMessages[0].id);
      return rMsg?.status === 'completed';
    });

    // 2b. Unmentioned explicit parallel cue ("同时帮我...") spawns parallel agent AND injects [当前频道实时协同状态]
    const rParallelCue = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '同时帮我调研一下 Projectivy 和 ATV Launcher 对比' },
    });
    assert.equal(rParallelCue.status, 201);
    assert.equal(rParallelCue.json?.inFlightAction, 'parallel');
    assert.equal(rParallelCue.json?.agentMessages?.[0]?.roleId, 'researcher');
    const r2Call = await res2Started.promise;
    assert.ok(r2Call.sysText.includes('[当前频道实时协同状态]'));
    assert.ok(r2Call.sysText.includes('运维专员(operator) 正在执行'));
  } finally {
    releaseOp.resolve();
    await hub.close();
    await new Promise((r) => mockServer.close(r));
  }
});

test('compactFailoverPromptContext preserves system header and newest conversation tail (fixes front-truncation bug)', () => {
  const shortInput = '[系统上下文] 房间：测试\n\n[用户] 短对话';
  assert.equal(compactFailoverPromptContext(shortInput, 24000), shortInput);

  const systemHeader = [
    '[系统上下文] 房间：家庭电视调试频道；默认角色：chief；当前主责角色：developer',
    '[群聊真实认知] 本频道共有 4 位在线成员。',
    '[当前频道实时协同状态]\n- 运维专员(operator) 正在执行：排查 ADB 状态',
  ].join('\n\n');

  const oldTurns = Array.from({ length: 45 }, (_, i) =>
    `[用户] 40分钟前的历史问题 #${i + 1}：` + '这是一段较长的历史排查记录。'.repeat(28) +
    `\n\n[群管家] 40分钟前的历史回答 #${i + 1}：` + '这是对应的旧日志输出明细。'.repeat(28)
  ).join('\n\n');

  const newestTurns = [
    '[运维专员] 已在电视 192.168.31.122 完成 aerial-tv 安装并验证正常启动。',
    '[用户] 默认应该哔哩哔哩 飞牛 smart moonfin 在第一页',
    '[用户] 你需要调整以下',
  ].join('\n\n');

  const fullPrompt = `${systemHeader}\n\n${oldTurns}\n\n${newestTurns}`;
  assert.ok(fullPrompt.length > 24000, 'fixture must exceed default failover cap');

  const compacted = compactFailoverPromptContext(fullPrompt, 6000);
  assert.ok(compacted.length <= 6000, `expected length <= 6000, got ${compacted.length}`);
  assert.ok(compacted.includes('[系统上下文] 房间：家庭电视调试频道'), 'must preserve system header');
  assert.ok(compacted.includes('...[更早历史已省略，以下为最新对话上下文]...'), 'must include omission separator');
  assert.ok(compacted.includes('aerial-tv 安装并验证正常启动'), 'must preserve newest specialist turn');
  assert.ok(compacted.includes('默认应该哔哩哔哩 飞牛 smart moonfin 在第一页'), 'must preserve newest user context');
  assert.ok(compacted.includes('你需要调整以下'), 'must preserve very latest user command');
  assert.equal(compacted.includes('40分钟前的历史问题 #1：'), false, 'oldest middle turns should be dropped first');
});

test('Completion message_updated SSE broadcast includes top-level uiBlocks immediately', async () => {
  const mockGw = await startSteeringMockGateway({
    firstCallReply: [
      '已整理 2 个电视桌面方案，请选择：',
      '',
      '```genui',
      JSON.stringify([
        {
          type: 'choices',
          title: '选择默认桌面方案',
          options: [
            { label: '方案 A：第一页 4 个常用应用', value: 'plan_a' },
            { label: '方案 B：全部精简平铺', value: 'plan_b' },
          ],
        },
      ]),
      '```',
    ].join('\n'),
  });
  mockGw.releaseCall1.resolve();
  const hub = await createIsolatedHub({ gatewayUrl: mockGw.url });

  let sseReq = null;
  try {
    const receivedEvents = [];
    const completedEvtDeferred = createDeferred();

    // Connect SSE stream BEFORE sending the message
    await new Promise((resolve, reject) => {
      sseReq = http.request(
        {
          host: '127.0.0.1',
          port: hub.port,
          method: 'GET',
          path: '/api/agent-chat/events',
          headers: { Cookie: hub.cookie, Accept: 'text/event-stream' },
        },
        (res) => {
          let buf = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            buf += chunk;
            const frames = buf.split('\n\n');
            buf = frames.pop() || '';
            for (const frame of frames) {
              const eventMatch = frame.match(/^event:\s*(.+)$/m);
              const dataMatch = frame.match(/^data:\s*(.+)$/m);
              if (!eventMatch || !dataMatch) continue;
              try {
                const evt = { type: eventMatch[1].trim(), data: JSON.parse(dataMatch[1]) };
                receivedEvents.push(evt);
                if (evt.type === 'message_updated' && evt.data?.status === 'completed' && evt.data?.uiBlocks) {
                  completedEvtDeferred.resolve(evt.data);
                }
              } catch {
                // ignore malformed frame
              }
            }
          });
          resolve();
        }
      );
      sseReq.on('error', reject);
      sseReq.end();
    });

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '帮我给出电视桌面方案选项', disableAutoSpawn: true },
    });
    assert.equal(sendRes.status, 201);
    const agentMsgId = sendRes.json?.agentMessages?.[0]?.id;
    assert.ok(agentMsgId);

    const sseCompleted = await Promise.race([
      completedEvtDeferred.promise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('timed out waiting for SSE message_updated with uiBlocks')), 5000)),
    ]);
    assert.equal(sseCompleted.messageId, agentMsgId);
    assert.equal(sseCompleted.status, 'completed');
    assert.ok(Array.isArray(sseCompleted.uiBlocks) && sseCompleted.uiBlocks.length === 1);
    assert.equal(sseCompleted.uiBlocks[0].type, 'choices');
  } finally {
    if (sseReq) sseReq.destroy();
    mockGw.releaseCall1.resolve();
    await hub.close();
    await mockGw.close();
  }
});
