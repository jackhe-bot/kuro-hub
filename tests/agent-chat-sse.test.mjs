import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../server/config.mjs';
import { createApp } from '../server/index.mjs';
import { DshAdapter, parseAgyUsageOutput } from '../server/adapters/dsh.mjs';
import { selectAcpTier } from '../server/adapters/acp-client.mjs';
import {
  ASSISTANT_ROOM_ID,
  extractDshAnswerText,
  isPaidApiGatewayModel,
  shouldInjectGenUiPrompt,
  shouldUseFastGatewayStreaming,
} from '../server/routes/agent-chat.mjs';
import { getAgentChatSseClientCount } from '../server/lib/agent-chat-events.mjs';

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
      for (let i = waiters.length - 1; i >= 0; i--) {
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
          headers: res.headers,
          events,
          isClosed: () => closed,
          waitForEvent(pred, timeoutMs = 4000) {
            const existing = events.find(pred);
            if (existing) return Promise.resolve(existing);
            return new Promise((resEv, rejEv) => {
              const timer = setTimeout(() => {
                rejEv(new Error(`Timed out waiting for SSE event (got ${events.map((e) => e.event).join(', ')})`));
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

test('selectAcpTier switches cleanly across fast (hydrogen/low), default (neon/medium) for concise coding/UI prompts, and deep (carbon/high)', () => {
  const simple = selectAcpTier('你好，你可以帮我设置定时任务么', { roleId: 'developer' });
  assert.equal(simple.tier, 'fast');
  assert.equal(simple.model, 'gemini-4-hydrogen');
  assert.equal(simple.thoughtLevel, 'low');

  // Short coding / HTML design prompt (<= 35 chars) must NOT downgrade to hydrogen/low!
  const uiBuild = selectAcpTier('帮我设计一个内容收集App前端页面', { roleId: 'developer' });
  assert.equal(uiBuild.tier, 'default');
  assert.equal(uiBuild.model, 'gemini-4-neon');
  assert.equal(uiBuild.thoughtLevel, 'medium');

  const deep = selectAcpTier('请做一次完整的分布式架构设计与死锁根因分析', { roleId: 'developer' });
  assert.equal(deep.tier, 'deep');
  assert.equal(deep.model, 'gemini-4-carbon');
  assert.equal(deep.thoughtLevel, 'high');
});

test('parseAgyUsageOutput supports official agy >= 1.5.22 usage --json multi-pool buckets and isPaidApiGatewayModel filters paid APIs', () => {
  const nowMs = Date.parse('2026-12-05T15:00:00Z');
  const officialJson = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: 'cg-5h', name: '5-hour', window: '5h', remaining_fraction: 1.0, reset_time: '' },
              { id: 'cg-wk', name: 'Weekly', window: 'weekly', remaining_fraction: 1.0, reset_time: '' },
            ],
          },
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gem-5h', name: '5-hour', window: '5h', remaining_fraction: 0.88, reset_time: '2026-12-05T19:00:00Z' },
              { id: 'gem-wk', name: 'Weekly', window: 'weekly', remaining_fraction: 0.30, reset_time: '2026-12-08T06:00:00Z' },
            ],
          },
        ],
      },
    },
  });
  const parsed = parseAgyUsageOutput(officialJson, nowMs);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.fiveHour.remainingPct, 88);
  assert.equal(parsed.weekly.remainingPct, 30);
  assert.equal(parsed.fiveHour.resetAt, '2026-12-05T19:00:00.000Z');

  assert.equal(isPaidApiGatewayModel('deepseek-flash'), true);
  assert.equal(isPaidApiGatewayModel('openai-api/gpt-5.4'), true);
  assert.equal(isPaidApiGatewayModel('antigravity/gemini-4-hydrogen'), false);
  assert.equal(isPaidApiGatewayModel('codex/gpt-6-luna'), false);
});

test('extractDshAnswerText extracts nested string task.result.result from real DSH 12 ACP responses', () => {
  assert.equal(
    extractDshAnswerText({
      status: 'completed',
      result: {
        executor: 'google',
        status: 'completed',
        result: '你好！我是开发员，专注于工程代码编写。',
      },
    }),
    '你好！我是开发员，专注于工程代码编写。'
  );
});

test('Hermes-inspired hybrid fast-path & selective GenUI gate route capability Q&A to streaming gateway and ops to DSH 12', () => {
  // Capability inquiry -> Fast Streaming Model Gateway, NO forced 1100-char GenUI JSON
  assert.equal(
    shouldUseFastGatewayStreaming({
      liveReady: true,
      gatewayAvailable: true,
      content: '你可以帮我设置定时任务么',
    }),
    true
  );
  assert.equal(shouldInjectGenUiPrompt('你可以帮我设置定时任务么'), false);

  // Explicit host/ops execution or team mode or attachments or vision -> DSH 12
  assert.equal(
    shouldUseFastGatewayStreaming({
      liveReady: true,
      gatewayAvailable: true,
      content: '帮我重启 12 号机上的 docker 容器',
    }),
    false
  );
  assert.equal(
    shouldUseFastGatewayStreaming({
      liveReady: true,
      gatewayAvailable: true,
      content: '帮我创建一个每天早上9点的定时任务',
    }),
    false
  );
  assert.equal(
    shouldUseFastGatewayStreaming({
      liveReady: true,
      gatewayAvailable: true,
      useTeam: true,
      content: '巡检全网节点',
    }),
    false
  );
  assert.equal(
    shouldUseFastGatewayStreaming({
      liveReady: true,
      gatewayAvailable: true,
      hasImages: true,
      content: '看看这张截图',
    }),
    false
  );

  // Metrics/status/comparison queries DO inject GenUI prompt
  assert.equal(shouldInjectGenUiPrompt('巡检 PVE 与全网节点健康状态'), true);
  assert.equal(shouldInjectGenUiPrompt('帮我用表格对比这两个方案'), true);
});

test('SSE /api/agent-chat/events enforces auth, streams ready + message + room + todo events, and closes cleanly on stop()', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-sse-test-'));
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

  try {
    // 1. Unauthenticated rejected with 401
    const unauth = await sendHttp(port, { method: 'GET', path: '/api/agent-chat/events' });
    assert.equal(unauth.status, 401);

    // 2. Authenticated SSE stream receives ready + anti-buffering headers
    const cookie = await loginSession(port);
    const sse = await openSseClient(port, cookie);
    assert.equal(sse.status, 200);
    assert.match(String(sse.headers['content-type'] || ''), /text\/event-stream/i);
    assert.equal(sse.headers['x-accel-buffering'], 'no');
    assert.match(String(sse.headers['cache-control'] || ''), /no-cache/i);

    const ready = await sse.waitForEvent((e) => e.event === 'ready');
    assert.equal(ready.data.connected, true);
    assert.ok(getAgentChatSseClientCount() >= 1);

    // 3. Sending a chat message pushes message_created & message_updated (completed) immediately
    const postRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: cookie, Origin: `http://127.0.0.1:${port}` },
      body: { content: '你好小黑' },
    });
    assert.equal(postRes.status, 201);
    const agentMsgId = postRes.json?.agentMessages?.[0]?.id;
    assert.ok(agentMsgId);

    const createdEv = await sse.waitForEvent(
      (e) => e.event === 'message_created' && e.data?.messageId === agentMsgId
    );
    assert.equal(createdEv.data.roomId, ASSISTANT_ROOM_ID);

    const completedEv = await sse.waitForEvent(
      (e) => e.event === 'message_updated' && e.data?.messageId === agentMsgId && e.data?.status === 'completed',
      6000
    );
    assert.equal(completedEv.data.roomId, ASSISTANT_ROOM_ID);

    // 4. Todos CRUD emits todos_updated
    const todoRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/todos`,
      headers: { Cookie: cookie, Origin: `http://127.0.0.1:${port}` },
      body: { title: 'SSE 实时验证任务' },
    });
    assert.equal(todoRes.status, 201);
    const todoEv = await sse.waitForEvent(
      (e) => e.event === 'todos_updated' && e.data?.roomId === ASSISTANT_ROOM_ID
    );
    assert.equal(todoEv.data.roomId, ASSISTANT_ROOM_ID);

    // 5. Room creation emits room_updated + rooms_changed
    const roomRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: cookie, Origin: `http://127.0.0.1:${port}` },
      body: { name: 'SSE 测试频道', defaultRoleId: 'chief' },
    });
    assert.equal(roomRes.status, 201);
    const newRoomId = roomRes.json?.room?.id;
    assert.ok(newRoomId);
    const roomEv = await sse.waitForEvent(
      (e) => e.event === 'room_updated' && e.data?.roomId === newRoomId && e.data?.action === 'created'
    );
    assert.equal(roomEv.data.roomId, newRoomId);

    // 6. Server stop() closes active SSE streams cleanly
    await app.stop();
    assert.equal(getAgentChatSseClientCount(), 0);
    sse.close();
  } finally {
    await app.stop().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DshAdapter.chatCompletionViaGateway streams SSE chunks via onDelta and preserves non-stream fallback', async () => {
  // Local mock OpenAI-compatible streaming gateway
  const mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      if (body.stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        const chunks = ['你好', '，这是', '实时流式回复！'];
        let i = 0;
        const sendNext = () => {
          if (i < chunks.length) {
            const payload = {
              id: 'chatcmpl-test',
              model: body.model || 'test-model',
              choices: [{ index: 0, delta: { content: chunks[i] }, finish_reason: null }],
            };
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
            i += 1;
            setTimeout(sendNext, 20);
          } else {
            res.write(
              `data: ${JSON.stringify({
                id: 'chatcmpl-test',
                model: body.model || 'test-model',
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 },
              })}\n\n`
            );
            res.write('data: [DONE]\n\n');
            res.end();
          }
        };
        sendNext();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model || 'test-model',
          choices: [{ message: { content: '非流式回复' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
        })
      );
    });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;

  try {
    const adapter = new DshAdapter({
      config: {
        defaultAcpModel: 'test-model',
      },
    });
    const gwOverride = {
      modelGatewayUrl: `http://127.0.0.1:${mockPort}/v1`,
      modelGatewayKey: 'sk-test-key',
      defaultAcpModel: 'test-model',
    };

    const seenDeltas = [];
    const streamed = await adapter.chatCompletionViaGateway({
      model: 'test-model',
      messages: [{ role: 'user', content: '测试流式' }],
      override: gwOverride,
      onDelta: ({ delta, content }) => {
        seenDeltas.push({ delta, content });
      },
    });
    assert.equal(streamed.content, '你好，这是实时流式回复！');
    assert.equal(seenDeltas.length, 3);
    assert.equal(seenDeltas[0].content, '你好');
    assert.equal(seenDeltas[2].content, '你好，这是实时流式回复！');
    assert.equal(streamed.usage.total_tokens, 21);

    const nonStreamed = await adapter.chatCompletionViaGateway({
      model: 'test-model',
      messages: [{ role: 'user', content: '测试非流式' }],
      override: gwOverride,
    });
    assert.equal(nonStreamed.content, '非流式回复');
    assert.deepEqual(nonStreamed.toolCalls, []);
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

test('DshAdapter.chatCompletionViaGateway supports OpenAI Function Calling across streamed SSE, non-SSE fallback, and non-streamed tool round-trip', async () => {
  const receivedBodies = [];
  let mode = 'stream_tool_calls';

  const mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      receivedBodies.push(body);

      if (mode === 'stream_tool_calls') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        const frames = [
          {
            model: body.model || 'test-model',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_pve_1',
                      type: 'function',
                      function: { name: 'pve_', arguments: '' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            model: body.model || 'test-model',
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: { name: 'status', arguments: '{"node":' },
                    },
                    {
                      index: 1,
                      id: 'call_dns_2',
                      type: 'function',
                      function: { name: 'dns_lookup', arguments: '{"host":' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            model: body.model || 'test-model',
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    { index: 0, function: { arguments: '"pve-1"}' } },
                    { index: 1, function: { arguments: '"home.lan"}' } },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            model: body.model || 'test-model',
            choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 40, completion_tokens: 18, total_tokens: 58 },
          },
        ];
        let i = 0;
        const sendNext = () => {
          if (i < frames.length) {
            res.write(`data: ${JSON.stringify(frames[i])}\n\n`);
            i += 1;
            setTimeout(sendNext, 45);
          } else {
            res.write('data: [DONE]\n\n');
            res.end();
          }
        };
        setTimeout(sendNext, 25);
        return;
      }

      if (mode === 'stream_json_fallback') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: body.model || 'test-model',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_fb_1',
                      type: 'function',
                      function: { name: 'get_metrics', arguments: '{"window":"5m"}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
          })
        );
        return;
      }

      if (mode === 'non_stream_tool_call') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: body.model || 'test-model',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_sync_1',
                      type: 'function',
                      function: { name: 'pve_status', arguments: '{"node":"pve-2"}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 15, completion_tokens: 9, total_tokens: 24 },
          })
        );
        return;
      }

      // Final round-trip answer after receiving role: 'tool' results
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model || 'test-model',
          choices: [{ message: { role: 'assistant', content: 'pve-2 运行正常。' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
        })
      );
    });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;

  try {
    const adapter = new DshAdapter({
      config: { defaultAcpModel: 'test-model' },
    });
    const gwOverride = {
      modelGatewayUrl: `http://127.0.0.1:${mockPort}/v1`,
      modelGatewayKey: 'sk-test-tools',
      defaultAcpModel: 'test-model',
    };
    const tools = [
      {
        type: 'function',
        function: {
          name: 'pve_status',
          description: 'Query PVE node status',
          parameters: { type: 'object', properties: { node: { type: 'string' } }, required: ['node'] },
        },
      },
    ];

    // 1. Streamed SSE delta.tool_calls (fragmented name + JSON args, empty text content, first-token timer cleared)
    mode = 'stream_tool_calls';
    const streamedRes = await adapter.chatCompletionViaGateway({
      model: 'test-model',
      messages: [{ role: 'user', content: '查一下 pve-1 和 home.lan' }],
      tools,
      firstTokenTimeoutMs: 120,
      override: gwOverride,
      onDelta: () => {},
    });
    assert.equal(streamedRes.content, '');
    assert.equal(streamedRes.finishReason, 'tool_calls');
    assert.equal(streamedRes.toolCalls.length, 2);
    assert.deepEqual(streamedRes.toolCalls[0], {
      id: 'call_pve_1',
      type: 'function',
      function: { name: 'pve_status', arguments: '{"node":"pve-1"}' },
    });
    assert.deepEqual(streamedRes.toolCalls[1], {
      id: 'call_dns_2',
      type: 'function',
      function: { name: 'dns_lookup', arguments: '{"host":"home.lan"}' },
    });
    assert.equal(receivedBodies[0].tool_choice, 'auto');
    assert.equal(receivedBodies[0].tools.length, 1);

    // 2. Non-SSE JSON fallback inside _rawHttpStreamChatCompletion
    mode = 'stream_json_fallback';
    const fallbackRes = await adapter.chatCompletionViaGateway({
      model: 'test-model',
      messages: [{ role: 'user', content: '查指标' }],
      tools,
      toolChoice: 'required',
      override: gwOverride,
      onDelta: () => {},
    });
    assert.equal(fallbackRes.content, '');
    assert.equal(fallbackRes.finishReason, 'tool_calls');
    assert.deepEqual(fallbackRes.toolCalls, [
      {
        id: 'call_fb_1',
        type: 'function',
        function: { name: 'get_metrics', arguments: '{"window":"5m"}' },
      },
    ]);
    assert.equal(receivedBodies[1].tool_choice, 'required');

    // 3. Non-streamed tool_calls + assistant(tool_calls, content: null) + role: 'tool' (including empty JSON) round-trip
    mode = 'non_stream_tool_call';
    const syncToolRes = await adapter.chatCompletionViaGateway({
      model: 'test-model',
      messages: [{ role: 'user', content: '检查 pve-2' }],
      tools,
      override: gwOverride,
    });
    assert.equal(syncToolRes.content, '');
    assert.equal(syncToolRes.finishReason, 'tool_calls');
    assert.deepEqual(syncToolRes.toolCalls, [
      {
        id: 'call_sync_1',
        type: 'function',
        function: { name: 'pve_status', arguments: '{"node":"pve-2"}' },
      },
    ]);

    mode = 'final_answer';
    const roundTripRes = await adapter.chatCompletionViaGateway({
      model: 'test-model',
      messages: [
        { role: 'user', content: '检查 pve-2' },
        { role: 'assistant', content: null, tool_calls: syncToolRes.toolCalls },
        { role: 'tool', tool_call_id: 'call_sync_1', name: 'pve_status', content: '{}' },
      ],
      tools,
      override: gwOverride,
    });
    assert.equal(roundTripRes.content, 'pve-2 运行正常。');
    assert.deepEqual(roundTripRes.toolCalls, []);
    assert.equal(roundTripRes.finishReason, 'stop');

    const roundTripSentMsgs = receivedBodies[3].messages;
    assert.equal(roundTripSentMsgs.length, 3);
    assert.equal(roundTripSentMsgs[1].role, 'assistant');
    assert.equal(roundTripSentMsgs[1].content, '');
    assert.deepEqual(roundTripSentMsgs[1].tool_calls, syncToolRes.toolCalls);
    assert.deepEqual(roundTripSentMsgs[2], {
      role: 'tool',
      tool_call_id: 'call_sync_1',
      name: 'pve_status',
      content: '{}',
    });
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

test('End-to-end Model Gateway streaming pushes message_delta and completed message_updated over /api/agent-chat/events', async () => {
  const mockGw = http.createServer((req, res) => {
    if (req.url?.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-stream-test' }] }));
      return;
    }
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      const pieces = ['第一段', '第二段', '完整流式结论'];
      let idx = 0;
      const tick = () => {
        if (idx < pieces.length) {
          res.write(
            `data: ${JSON.stringify({
              model: 'gpt-stream-test',
              choices: [{ index: 0, delta: { content: pieces[idx] }, finish_reason: null }],
            })}\n\n`
          );
          idx += 1;
          setTimeout(tick, 110);
        } else {
          res.write(
            `data: ${JSON.stringify({
              model: 'gpt-stream-test',
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 10, completion_tokens: 12, total_tokens: 22 },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
        }
      };
      tick();
    });
  });
  await new Promise((resolve) => mockGw.listen(0, '127.0.0.1', resolve));
  const gwPort = mockGw.address().port;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-sse-gw-'));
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
    MODEL_GATEWAY_URL: `http://127.0.0.1:${gwPort}/v1`,
    MODEL_GATEWAY_API_KEY: 'sk-live-stream',
    DSH_DEFAULT_ACP_MODEL: 'gpt-stream-test',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const sse = await openSseClient(port, cookie);
    await sse.waitForEvent((e) => e.event === 'ready');

    const postRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: cookie, Origin: `http://127.0.0.1:${port}` },
      body: { content: '你好' },
    });
    assert.equal(postRes.status, 201);
    const agentMsgId = postRes.json?.agentMessages?.[0]?.id;
    assert.ok(agentMsgId);

    const deltaEv = await sse.waitForEvent(
      (e) => e.event === 'message_delta' && e.data?.messageId === agentMsgId && String(e.data?.content || '').includes('第一段'),
      4000
    );
    assert.equal(deltaEv.data.roomId, ASSISTANT_ROOM_ID);

    const doneEv = await sse.waitForEvent(
      (e) => e.event === 'message_updated' && e.data?.messageId === agentMsgId && e.data?.status === 'completed',
      5000
    );
    assert.equal(doneEv.data.roomId, ASSISTANT_ROOM_ID);

    // Confirm final persisted content matches complete streamed text
    const msgsRes = await sendHttp(port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: cookie },
    });
    assert.equal(msgsRes.status, 200);
    const saved = (msgsRes.json?.messages || []).find((m) => m.id === agentMsgId);
    assert.equal(saved?.status, 'completed');
    assert.equal(saved?.content, '第一段第二段完整流式结论');

    sse.close();
  } finally {
    await app.stop().catch(() => {});
    await new Promise((resolve) => mockGw.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
