import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { ASSISTANT_ROOM_ID } from '../server/routes/agent-chat.mjs';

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
