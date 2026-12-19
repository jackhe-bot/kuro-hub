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
  DEFAULT_ROOM_ID,
  allocateSubagentSeq,
  assembleRoomContext,
  buildArchivedHistoryRecallBlock,
  buildSessionMetadataAwarenessBlock,
  ensureAgentChatSchema,
  extractPageSnapshot,
  extractRouterCatalogSets,
  inferQueriedPanelViews,
  judgeGroupChatSpeakers,
  maybeAutoArchiveGeneratedArtifact,
  reapStaleInProcessMessages,
  resolveRouting,
  shouldUseFastGatewayStreaming,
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

function startMockGatewayServer() {
  const requests = [];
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
    requests.push({ method: req.method, url: req.url, body });

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { model_name: 'antigravity/gemini-4-hydrogen', litellm_params: { model: 'antigravity/gemini-4-hydrogen' } },
            { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const wantsStream = Boolean(body?.stream);
      if (wantsStream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunk = {
          id: 'chatcmpl-test',
          model: body?.model || 'antigravity/gemini-4-hydrogen',
          choices: [{ index: 0, delta: { content: '大家好，我在线待命中！' }, finish_reason: null }],
        };
        const endChunk = {
          id: 'chatcmpl-test',
          model: body?.model || 'antigravity/gemini-4-hydrogen',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.write(`data: ${JSON.stringify(endChunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-test',
          model: body?.model || 'antigravity/gemini-4-hydrogen',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '大家好，我在线待命中！' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
        })
      );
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
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('Group Chat Routing: "大家好" in 8-member #channel triggers group_greeting with 4 roles starting with chief', () => {
  const baseMs = Date.parse('2026-12-05T10:00:00.000Z');
  const room = {
    id: 'room-channel-8',
    kind: 'channel',
    name: '全员协作频道',
    defaultRoleId: 'developer',
    lastActiveRoleId: 'developer',
    lastUserMsgAt: new Date(baseMs - 10_000).toISOString(),
    continuousWindowSec: 180,
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };

  const route = resolveRouting({
    room,
    content: '大家好',
    roles: BUILTIN_DSH_ROLES,
    messages: [],
    nowMs: baseMs,
  });

  assert.equal(route.routeMode, 'group_greeting');
  assert.equal(route.reason, 'group_greeting');
  assert.equal(route.primaryRoleId, 'chief');
  assert.equal(route.targetRoleIds.length, 4);
  assert.equal(route.targetRoleIds[0], 'chief');
  assert.equal(new Set(route.targetRoleIds).size, 4);
  // Prefers rotating away from lastActiveRoleId ('developer')
  assert.equal(route.targetRoleIds.includes('developer'), false);
});

test('Group Chat Routing: "@所有人 报个到" & word-boundary @all/@everyone trigger broadcast_all for all 8 members', () => {
  const room = {
    id: 'room-channel-8',
    kind: 'channel',
    defaultRoleId: 'developer',
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };

  const r1 = resolveRouting({
    room,
    content: '@所有人 报个到',
    roles: BUILTIN_DSH_ROLES,
    messages: [],
  });
  assert.equal(r1.routeMode, 'broadcast_all');
  assert.equal(r1.reason, 'broadcast_all');
  assert.equal(r1.primaryRoleId, 'chief');
  assert.equal(r1.targetRoleIds.length, 8);
  assert.equal(r1.targetRoleIds[0], 'chief');

  const r2 = resolveRouting({
    room,
    content: '@everyone 请同步今天进展',
    roles: BUILTIN_DSH_ROLES,
    messages: [],
  });
  assert.equal(r2.routeMode, 'broadcast_all');
  assert.equal(r2.targetRoleIds.length, 8);
  assert.equal(r2.targetRoleIds[0], 'chief');

  const r3 = resolveRouting({
    room,
    content: '所有人自我介绍一下吧',
    roles: BUILTIN_DSH_ROLES,
    messages: [],
  });
  assert.equal(r3.routeMode, 'broadcast_all');
  assert.equal(r3.targetRoleIds.length, 8);

  // Email address containing @all must NOT trigger broadcast_all
  const rEmail = resolveRouting({
    room,
    content: '发邮件联系 admin@all.example.com 确认一下',
    roles: BUILTIN_DSH_ROLES,
    messages: [],
  });
  assert.notEqual(rEmail.routeMode, 'broadcast_all');
});

test('Group Chat Routing: "我说的是大家好，为什么只有你理我" within 10s of developer speaking breaks sticky lock', () => {
  const baseMs = Date.parse('2026-12-05T10:05:00.000Z');
  const room = {
    id: 'room-channel-8',
    kind: 'channel',
    defaultRoleId: 'developer',
    lastActiveRoleId: 'developer',
    lastUserMsgAt: new Date(baseMs - 10_000).toISOString(),
    continuousWindowSec: 180,
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };
  const history = [
    { id: 'u1', senderType: 'user', content: '大家好', createdAt: new Date(baseMs - 10_000).toISOString() },
    {
      id: 'a1',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      content: '你好，我在',
      status: 'completed',
      createdAt: new Date(baseMs - 8_000).toISOString(),
    },
  ];

  const route = resolveRouting({
    room,
    content: '我说的是大家好，为什么只有你理我',
    roles: BUILTIN_DSH_ROLES,
    messages: history,
    nowMs: baseMs,
  });

  assert.equal(route.routeMode, 'break_sticky');
  assert.equal(route.reason, 'break_sticky');
  assert.equal(route.primaryRoleId, 'chief');
  assert.equal(route.targetRoleIds[0], 'chief');
  assert.equal(route.targetRoleIds.length, 3);
  assert.equal(route.targetRoleIds.includes('developer'), false);

  // Also breaks outside sticky window (e.g. 10 minutes later)
  const routeOutside = resolveRouting({
    room,
    content: '其他人呢，怎么都不说话？',
    roles: BUILTIN_DSH_ROLES,
    messages: history,
    nowMs: baseMs + 10 * 60 * 1000,
  });
  assert.equal(routeOutside.routeMode, 'break_sticky');
  assert.equal(routeOutside.targetRoleIds[0], 'chief');
  assert.equal(routeOutside.targetRoleIds.includes('developer'), false);
});

test('Group Chat Routing: unmatched generic question in #channel defaults to chief with needsLlmJudge=true', () => {
  const room = {
    id: 'room-channel-8',
    kind: 'channel',
    defaultRoleId: 'developer',
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };

  const route = resolveRouting({
    room,
    content: '周末咱们家庭项目接下来优先做什么比较好？',
    roles: BUILTIN_DSH_ROLES,
    messages: [],
  });

  assert.equal(route.routeMode, 'steward');
  assert.equal(route.reason, 'steward_default');
  assert.equal(route.primaryRoleId, 'chief');
  assert.deepEqual(route.targetRoleIds, ['chief']);
  assert.equal(route.needsLlmJudge, true);
});

test('judgeGroupChatSpeakers: picks validated member IDs from mocked gateway & falls back cleanly on timeout/error/bad JSON', async () => {
  const room = {
    id: 'room-channel-8',
    kind: 'channel',
    name: '项目频道',
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };
  const fallbackRouting = {
    targetRoleIds: ['chief'],
    primaryRoleId: 'chief',
    routeMode: 'steward',
    reason: 'steward_default',
    routeReason: '群管家默认分配给 群管家',
    replyQuote: null,
    useTeam: false,
    reviewMode: '',
    needsLlmJudge: true,
  };

  // 1. Happy path with ```json fenced output, duplicate IDs, and one hallucinated ID
  const capturedCalls = [];
  const mockDshOk = {
    isModelGatewayChatReady: () => true,
    listGatewayModels: async () => ({
      synced: true,
      models: [{ modelName: 'antigravity/gemini-4-hydrogen', blocked: false }],
    }),
    chatCompletionViaGateway: async (params) => {
      capturedCalls.push(params);
      return {
        content: '```json\n{"speakers":["chief","researcher","nonexistent_role","researcher","creator"],"reason":"开放讨论需要多视角协作"}\n```',
        model: params.model,
        latencyMs: 120,
      };
    },
  };

  const judged = await judgeGroupChatSpeakers({
    dsh: mockDshOk,
    room,
    content: '周末咱们家庭项目接下来优先做什么比较好？',
    messages: [
      { id: 'u0', senderType: 'user', content: '昨天讨论了新方案' },
      { id: 'a0', senderType: 'agent', roleId: 'chief', content: '收到，我们随时可以细化' },
    ],
    availableRoles: BUILTIN_DSH_ROLES,
    fallbackRouting,
  });

  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].model, 'antigravity/gemini-4-hydrogen');
  assert.equal(judged.routeMode, 'llm_judge');
  assert.equal(judged.reason, 'llm_judge');
  assert.deepEqual(judged.targetRoleIds, ['chief', 'researcher', 'creator']);
  assert.equal(judged.primaryRoleId, 'chief');
  assert.equal(judged.needsLlmJudge, false);
  assert.ok(judged.routeReason.startsWith('群管家裁判：'));

  // 2. Timeout -> silent fallback
  const mockDshTimeout = {
    isModelGatewayChatReady: () => true,
    listGatewayModels: async () => ({ synced: false, models: [] }),
    chatCompletionViaGateway: () =>
      new Promise((resolve) => {
        const t = setTimeout(() => resolve({ content: '{"speakers":["operator"],"reason":"late"}' }), 500);
        t.unref();
      }),
  };
  const onTimeout = await judgeGroupChatSpeakers({
    dsh: mockDshTimeout,
    room,
    content: '随便聊聊',
    messages: [],
    availableRoles: BUILTIN_DSH_ROLES,
    fallbackRouting,
    timeoutMs: 120,
  });
  assert.deepEqual(onTimeout, fallbackRouting);

  // 3. Gateway error -> silent fallback
  const mockDshErr = {
    isModelGatewayChatReady: () => true,
    listGatewayModels: async () => ({ synced: false, models: [] }),
    chatCompletionViaGateway: async () => {
      throw new Error('503 service unavailable');
    },
  };
  const onErr = await judgeGroupChatSpeakers({
    dsh: mockDshErr,
    room,
    content: '随便聊聊',
    messages: [],
    availableRoles: BUILTIN_DSH_ROLES,
    fallbackRouting,
  });
  assert.deepEqual(onErr, fallbackRouting);

  // 4. Invalid JSON / empty valid speakers -> silent fallback
  const mockDshBadJson = {
    isModelGatewayChatReady: () => true,
    listGatewayModels: async () => ({ synced: false, models: [] }),
    chatCompletionViaGateway: async () => ({ content: 'sorry I cannot output json' }),
  };
  const onBadJson = await judgeGroupChatSpeakers({
    dsh: mockDshBadJson,
    room,
    content: '随便聊聊',
    messages: [],
    availableRoles: BUILTIN_DSH_ROLES,
    fallbackRouting,
  });
  assert.deepEqual(onBadJson, fallbackRouting);

  const mockDshNoValidRoles = {
    isModelGatewayChatReady: () => true,
    listGatewayModels: async () => ({ synced: false, models: [] }),
    chatCompletionViaGateway: async () => ({ content: '{"speakers":["ghost1","ghost2"],"reason":"bad"}' }),
  };
  const onNoValid = await judgeGroupChatSpeakers({
    dsh: mockDshNoValidRoles,
    room,
    content: '随便聊聊',
    messages: [],
    availableRoles: BUILTIN_DSH_ROLES,
    fallbackRouting,
  });
  assert.deepEqual(onNoValid, fallbackRouting);
});

test('DM & Assistant 1v1 rooms remain strictly locked to their single role on group greetings/broadcasts/break-sticky', () => {
  const dmRoom = {
    id: 'dm-dev',
    kind: 'dm',
    defaultRoleId: 'developer',
    memberRoleIds: ['developer'],
  };
  const assistantRoom = {
    id: ASSISTANT_ROOM_ID,
    kind: 'assistant',
    defaultRoleId: 'chief',
    memberRoleIds: ['chief'],
  };

  for (const text of ['大家好', '@所有人 报个到', '为什么只有你理我', '周末吃什么']) {
    const dmRoute = resolveRouting({
      room: dmRoom,
      content: text,
      roles: BUILTIN_DSH_ROLES,
      messages: [],
    });
    assert.equal(dmRoute.routeMode, 'direct_dm');
    assert.deepEqual(dmRoute.targetRoleIds, ['developer']);
    assert.equal(dmRoute.primaryRoleId, 'developer');

    const asstRoute = resolveRouting({
      room: assistantRoom,
      content: text,
      roles: BUILTIN_DSH_ROLES,
      messages: [],
    });
    assert.deepEqual(asstRoute.targetRoleIds, ['chief']);
    assert.equal(asstRoute.primaryRoleId, 'chief');
    assert.notEqual(asstRoute.routeMode, 'group_greeting');
    assert.notEqual(asstRoute.routeMode, 'broadcast_all');
    assert.notEqual(asstRoute.routeMode, 'break_sticky');
  }
});

test('Group-Chat Reality Awareness & Zero Fake Traces on "大家好" via Model Gateway', async () => {
  // Unit check: assembleRoomContext injects [群聊真实认知] for multi-member #channel
  const channelCtx = assembleRoomContext({
    room: {
      id: DEFAULT_ROOM_ID,
      kind: 'channel',
      name: '全员频道',
      defaultRoleId: 'developer',
      memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
      contextBudgetTokens: 12000,
    },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'chief',
    currentQuery: '大家好',
    routeMode: 'group_greeting',
  });
  assert.ok(channelCtx.promptContext.includes('[群聊真实认知] 本频道当前共有 8 位在线成员'));
  assert.ok(channelCtx.promptContext.includes('严禁编造“这里只有我在线”'));
  assert.ok(channelCtx.promptContext.includes('当前为多人频道群聊招呼/集体互动'));

  // E2E check: "大家好" in default #channel via Model Gateway -> 4 replies, [群聊真实认知] in system prompt, ZERO fake traces
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-group-greeting-gw-'));
  const mockGw = await startMockGatewayServer();
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: 'test-gw-key-123456',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    const sendRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '大家好',
        pageContext: { view: 'home', label: '首页概览', enabled: true },
      },
    });
    assert.equal(sendRes.status, 201);
    assert.equal(sendRes.json.routing.routeMode, 'group_greeting');
    assert.equal(sendRes.json.routing.targetRoleIds.length, 4);
    assert.equal(sendRes.json.routing.targetRoleIds[0], 'chief');
    assert.equal(sendRes.json.agentMessages.length, 4);

    // Wait for all 4 gateway completions
    const expectedIds = new Set(sendRes.json.agentMessages.map((m) => m.id));
    const deadline = Date.now() + 2500;
    let doneMsgs = [];
    while (Date.now() < deadline) {
      const poll = await sendHttp(port, {
        path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
        headers: authHeaders,
      });
      doneMsgs = (poll.json?.messages || []).filter((m) => expectedIds.has(m.id));
      if (doneMsgs.length === 4 && doneMsgs.every((m) => m.status === 'completed')) break;
      await new Promise((r) => setTimeout(r, 30));
    }

    assert.equal(doneMsgs.length, 4);
    for (const msg of doneMsgs) {
      assert.equal(msg.status, 'completed');
      assert.deepEqual(msg.traces, [], `role=${msg.roleId} on "大家好" must have zero fake traces`);
      assert.deepEqual(msg.panelCards, []);
    }

    const chatReqs = mockGw.requests.filter((r) => r.url === '/v1/chat/completions');
    assert.equal(chatReqs.length, 4);
    for (const req of chatReqs) {
      const sysPrompt = String(req.body?.messages?.[0]?.content || '');
      assert.ok(sysPrompt.includes('[群聊真实认知]'), 'gateway system prompt must include group-chat reality awareness');
      assert.ok(sysPrompt.includes('当前为多人频道群聊招呼/集体互动'), 'gateway system prompt must include concise greeting guidance');
    }
  } finally {
    await app.stop();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Group Chat Routing: "你现在让他们都恢复我" & "你们都有什么职能呢" -> broadcast_all (8 members)', () => {
  const baseMs = Date.parse('2026-12-05T10:10:00.000Z');
  const room = {
    id: 'room-channel-8',
    kind: 'channel',
    defaultRoleId: 'developer',
    lastActiveRoleId: 'chief',
    lastUserMsgAt: new Date(baseMs - 10_000).toISOString(),
    continuousWindowSec: 180,
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };

  for (const prompt of ['你现在让他们都恢复我', '你们都有什么职能呢']) {
    const route = resolveRouting({
      room,
      content: prompt,
      roles: BUILTIN_DSH_ROLES,
      messages: [],
      nowMs: baseMs,
    });
    assert.equal(route.routeMode, 'broadcast_all', `expected broadcast_all for "${prompt}"`);
    assert.equal(route.targetRoleIds.length, 8);
    assert.equal(route.primaryRoleId, 'chief');
    assert.equal(route.targetRoleIds[0], 'chief');
  }
});

test('Group Chat Routing: "他们不能自己回复么" within 15s of chief -> break_sticky', () => {
  const baseMs = Date.parse('2026-12-05T10:15:00.000Z');
  const room = {
    id: 'room-channel-8',
    kind: 'channel',
    defaultRoleId: 'developer',
    lastActiveRoleId: 'chief',
    lastUserMsgAt: new Date(baseMs - 15_000).toISOString(),
    continuousWindowSec: 180,
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };
  const history = [
    { id: 'u1', senderType: 'user', content: '大家好', createdAt: new Date(baseMs - 15_000).toISOString() },
    {
      id: 'a1',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '总管',
      content: '大家好，团队都在',
      status: 'completed',
      createdAt: new Date(baseMs - 12_000).toISOString(),
    },
  ];

  const route = resolveRouting({
    room,
    content: '他们不能自己回复么',
    roles: BUILTIN_DSH_ROLES,
    messages: history,
    nowMs: baseMs,
  });

  assert.equal(route.routeMode, 'break_sticky');
  assert.equal(route.reason, 'break_sticky');
  assert.equal(route.primaryRoleId, 'chief');
  assert.ok(route.targetRoleIds.length >= 2);
});

test('Homelab Redesign Collaboration: bypasses 180s continuous_window, infers homelab-overview, injects manifest/live snapshot & never downgrades chief to fast/hydrogen', async () => {
  const prompt = '我的家庭网络枢纽还有什么大的问题呢，如果让你们重新设计应该怎么设计呢';
  const baseMs = Date.parse('2026-12-05T10:20:00.000Z');
  const room = {
    id: DEFAULT_ROOM_ID,
    kind: 'channel',
    name: '家庭网络中枢协作室',
    defaultRoleId: 'developer',
    lastActiveRoleId: 'chief',
    lastUserMsgAt: new Date(baseMs - 20_000).toISOString(),
    continuousWindowSec: 180,
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };

  // 1) Routing bypasses 180s continuous_window and picks complementary multi-speaker squad with needsLlmJudge=true
  const route = resolveRouting({
    room,
    content: prompt,
    roles: BUILTIN_DSH_ROLES,
    messages: [
      { id: 'u-prev', senderType: 'user', content: '大家好', createdAt: new Date(baseMs - 20_000).toISOString() },
      { id: 'a-prev', senderType: 'agent', roleId: 'chief', content: '你好！', status: 'completed', createdAt: new Date(baseMs - 18_000).toISOString() },
    ],
    nowMs: baseMs,
  });
  assert.notEqual(route.routeMode, 'continuous', 'must bypass 180s continuous_window');
  assert.equal(route.reason, 'multi_collab');
  assert.equal(route.needsLlmJudge, true);
  assert.equal(route.primaryRoleId, 'chief');
  assert.equal(route.targetRoleIds[0], 'chief');
  assert.ok(route.targetRoleIds.length >= 3 && route.targetRoleIds.length <= 4);

  // 2) inferQueriedPanelViews infers homelab-overview (even with explicit @developer mention)
  const inferred = inferQueriedPanelViews(prompt, null);
  assert.ok(inferred.includes('homelab-overview'), `expected homelab-overview in ${JSON.stringify(inferred)}`);
  const inferredWithMention = inferQueriedPanelViews(`@developer ${prompt}`, null);
  assert.ok(inferredWithMention.includes('homelab-overview'), 'must not suppress homelab-overview for @developer');

  // 3) extractPageSnapshot('homelab-overview') aggregates live adapters gracefully (skipping broken ones)
  const snap = await extractPageSnapshot(
    {
      pve: {
        getOverview: async () => ({
          status: 'online',
          summary: { nodesOnline: 1, nodesTotal: 1, vmsRunning: 3, vmsTotal: 4, lxcRunning: 5, lxcTotal: 6 },
          nodes: [{ node: 'pve1', online: true, cpuPct: 18, memPct: 54 }],
        }),
      },
      headscale: {
        getOverview: async () => {
          throw new Error('headscale offline');
        },
      },
      openlucky: {
        getOverview: async () => ({
          summary: { domainsTotal: 8, rulesEnabled: 7, rulesTotal: 8 },
          certificates: [{ name: 'home.example.com', daysLeft: 20 }],
        }),
      },
      waf: {
        getStatus: async () => ({ protectedCount: 6, wafMode: 'block' }),
      },
      db: {
        listNodes: () => [{ name: 'hk-1', status: 'online' }],
        listSubscriptions: () => [{ name: 'main-sub', status: 'active' }],
        getSecuritySummary24h: () => ({ anomalyHits24h: 2, attackHits24h: 1, proxyErrors24h: 1, infraAuthErrors24h: 0 }),
        listGatewayRoutes: () => [{ domain: 'pve.lan', authMode: 'gateway', enabled: true }],
      },
    },
    'homelab-overview'
  );
  assert.equal(snap.view, 'homelab-overview');
  assert.equal(snap.label, '家庭网络中枢全域实况');
  assert.equal(snap.panelCard.label, '家庭网络中枢全域实况');
  assert.ok(snap.summaryText.includes('PVE:'));
  assert.ok(snap.summaryText.includes('OpenLucky'));
  assert.ok(snap.summaryText.includes('Service Gateway'));

  // 4) extractRouterCatalogSets normalizes effort-suffixed & unprefixed model IDs
  const normSets = extractRouterCatalogSets([], {
    gatewayAvailable: true,
    gwInfo: {
      synced: true,
      models: [
        { modelName: 'antigravity/gemini-4-neon-high', blocked: false },
        { modelName: 'gemini-4-carbon', blocked: false },
        { modelName: 'gpt-6-luna-medium', blocked: false },
      ],
    },
  });
  assert.ok(normSets.availableGatewayIds.has('antigravity/gemini-4-neon'));
  assert.ok(normSets.availableGatewayIds.has('antigravity/gemini-4-carbon'));
  assert.ok(normSets.availableGatewayIds.has('codex/gpt-6-luna'));

  // 5) judgeGroupChatSpeakers hoists chief to index 0 and passes AbortSignal
  let sawSignal = false;
  const judged = await judgeGroupChatSpeakers({
    dsh: {
      isModelGatewayChatReady: () => true,
      listGatewayModels: async () => ({
        synced: true,
        models: [{ modelName: 'antigravity/gemini-4-hydrogen', blocked: false }],
      }),
      chatCompletionViaGateway: async (params) => {
        sawSignal = Boolean(params?.signal && typeof params.signal.aborted === 'boolean');
        return { content: '{"speakers":["developer","chief","operator"],"reason":"多视角评估"}' };
      },
    },
    room,
    content: prompt,
    messages: [],
    availableRoles: BUILTIN_DSH_ROLES,
    fallbackRouting: route,
  });
  assert.equal(sawSignal, true, 'judgeGroupChatSpeakers must pass AbortSignal to chatCompletionViaGateway');
  assert.equal(judged.primaryRoleId, 'chief');
  assert.deepEqual(judged.targetRoleIds, ['chief', 'developer', 'operator']);

  // 6) assembleRoomContext injects [Kuro Hub 系统架构自述] on non-social queries
  const assembled = assembleRoomContext({
    room,
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'chief',
    currentQuery: prompt,
    routeMode: 'steward',
  });
  assert.ok(assembled.promptContext.includes('[Kuro Hub 系统架构自述]'));

  // 7) E2E via Model Gateway: verify manifest, live homelab snapshot, co-speaker division & no hydrogen/fast downgrade for chief
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-homelab-redesign-'));
  const mockGw = await startMockGatewayServer();
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: 'test-gw-key-123456',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    const sendRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: prompt },
    });
    assert.equal(sendRes.status, 201);
    assert.ok(sendRes.json.agentMessages.length >= 3, 'multi-speaker squad should respond');
    const chiefMsgInit = sendRes.json.agentMessages.find((m) => m.roleId === 'chief');
    assert.ok(chiefMsgInit, 'chief should participate in homelab redesign');
    assert.notEqual(chiefMsgInit.meta?.tier, 'fast', 'chief must NOT downgrade to fast tier');
    assert.notEqual(
      chiefMsgInit.meta?.modelUsed,
      'antigravity/gemini-4-hydrogen',
      'chief must NOT downgrade to hydrogen on architectural redesign'
    );

    const expectedIds = new Set(sendRes.json.agentMessages.map((m) => m.id));
    const deadline = Date.now() + 4000;
    let doneMsgs = [];
    while (Date.now() < deadline) {
      const poll = await sendHttp(port, {
        path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
        headers: authHeaders,
      });
      doneMsgs = (poll.json?.messages || []).filter((m) => expectedIds.has(m.id));
      if (doneMsgs.length === expectedIds.size && doneMsgs.every((m) => m.status === 'completed')) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(doneMsgs.length, expectedIds.size);
    for (const msg of doneMsgs) {
      assert.equal(msg.status, 'completed');
    }

    const answerReqs = mockGw.requests.filter(
      (r) => r.url === '/v1/chat/completions' && r.body?.stream === true
    );
    assert.equal(answerReqs.length, expectedIds.size);
    for (const req of answerReqs) {
      const sysPrompt = (req.body?.messages || [])
        .filter((m) => m.role === 'system')
        .map((m) => String(m.content || ''))
        .join('\n\n');
      assert.ok(sysPrompt.includes('[Kuro Hub 系统架构自述]'), 'must inject Kuro Hub manifest');
      assert.ok(sysPrompt.includes('[本轮同场协同分工]'), 'must inject multi-speaker division prompt');
      assert.ok(sysPrompt.includes('家庭网络中枢全域实况'), 'must inject live homelab-overview snapshot');
    }
  } finally {
    await app.stop();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Startup orphan recovery & reapStaleInProcessMessages recover stuck model_gateway rows and prevent bogus subagent #2', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-orphan-reaper-'));
  try {
    // Phase 1: Seed stale running/cancelling model_gateway rows + waiting_approval row
    const app1 = createApp({
      skipDotEnv: true,
      HOST: '127.0.0.1',
      PORT: 0,
      DATA_DIR: dir,
      DEMO_MODE: 'true',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'TestPassword123!',
      ENABLE_SCHEDULER: 'false',
    });
    await app1.start();
    try {
      ensureAgentChatSchema(app1.db);
      const oldTs = new Date(Date.now() - 60_000).toISOString();
      const freshTs = new Date().toISOString();
      const insertMsg = app1.db.db.prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'chief', '总管', 'chief', 1, ?, ?, '', 'null', 'steward', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `);

      insertMsg.run('msg-orphan-gw-1', DEFAULT_ROOM_ID, '总管 正在通过模型网关思考回复…', 'running', JSON.stringify({ executionMode: 'model_gateway' }), oldTs, oldTs);
      insertMsg.run('msg-fresh-gw-2', DEFAULT_ROOM_ID, '总管 正在通过模型网关思考回复…', 'running', JSON.stringify({ executionMode: 'model_gateway' }), freshTs, freshTs);
      insertMsg.run('msg-approval-3', DEFAULT_ROOM_ID, '等待人工审批', 'waiting_approval', JSON.stringify({ executionMode: 'demo' }), oldTs, oldTs);

      // Waiting approval alone must NEVER bump subagentSeq to #2
      const seqWithOnlyApproval = allocateSubagentSeq({
        messages: [
          { id: 'msg-approval-3', senderType: 'agent', roleId: 'chief', status: 'waiting_approval', subagentSeq: 1 },
        ],
        roleId: 'chief',
      });
      assert.equal(seqWithOnlyApproval.subagentSeq, 1, 'waiting_approval must not trigger bogus subagent #2');

      // Runtime reaper reaps >15s orphan model_gateway row, preserves <15s fresh row
      const reaped = reapStaleInProcessMessages(app1.db, DEFAULT_ROOM_ID);
      assert.deepEqual(reaped, ['msg-orphan-gw-1']);
      const r1 = app1.db.db.prepare('SELECT status FROM agent_chat_messages WHERE id = ?').get('msg-orphan-gw-1');
      const r2 = app1.db.db.prepare('SELECT status FROM agent_chat_messages WHERE id = ?').get('msg-fresh-gw-2');
      assert.equal(r1.status, 'cancelled');
      assert.equal(r2.status, 'running');

      // Now seed a stuck 'cancelling' row & restart app on same DATA_DIR to verify startup orphan recovery
      insertMsg.run('msg-startup-cancelling', DEFAULT_ROOM_ID, '总管 正在通过模型网关思考回复…', 'cancelling', JSON.stringify({ executionMode: 'model_gateway' }), freshTs, freshTs);
    } finally {
      await app1.stop();
    }

    const app2 = createApp({
      skipDotEnv: true,
      HOST: '127.0.0.1',
      PORT: 0,
      DATA_DIR: dir,
      DEMO_MODE: 'true',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'TestPassword123!',
      ENABLE_SCHEDULER: 'false',
    });
    await app2.start();
    try {
      ensureAgentChatSchema(app2.db);
      const rStartupRun = app2.db.db.prepare('SELECT status FROM agent_chat_messages WHERE id = ?').get('msg-fresh-gw-2');
      const rStartupCancelling = app2.db.db.prepare('SELECT status FROM agent_chat_messages WHERE id = ?').get('msg-startup-cancelling');
      assert.equal(rStartupRun.status, 'cancelled', 'startup recovery must cancel stale running gateway row');
      assert.equal(rStartupCancelling.status, 'cancelled', 'startup recovery must also recover cancelling row');

      // After recovery, allocating subagent for chief returns #1 (not bogus #2)
      const allRows = app2.db.db
        .prepare('SELECT id, sender_type, role_id, status, subagent_seq FROM agent_chat_messages WHERE room_id = ?')
        .all(DEFAULT_ROOM_ID);
      const seqAfter = allocateSubagentSeq({ messages: allRows, roleId: 'chief' });
      assert.equal(seqAfter.subagentSeq, 1);
    } finally {
      await app2.stop();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('maybeAutoArchiveGeneratedArtifact: skips 1000-char regular chat answer, archives explicit report request & >=2600-char multi-heading doc', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-artifact-gate-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
  });
  await app.start();

  try {
    ensureAgentChatSchema(app.db);
    const mediumReply = [
      '## 家庭网络现状排查建议',
      '',
      '目前你的家庭网络中枢运行整体平稳，但可以从反代高可用、DNS 冗余以及容器备份策略三个维度进一步优化。'.repeat(20),
    ].join('\n');
    assert.ok(mediumReply.length >= 900 && mediumReply.length < 2000);

    // 1) Regular chat answer (~1000 chars, no explicit doc/export intent) -> MUST NOT spam .md artifact
    const regularArchived = await maybeAutoArchiveGeneratedArtifact({
      db: app.db,
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg-regular-1',
      roleId: 'chief',
      roleName: '总管',
      content: mediumReply,
      userContent: '帮我看看我的家庭网络有什么可以优化的地方',
      isChitchat: false,
      isSocialFastChat: false,
    });
    assert.equal(regularArchived.length, 0, 'regular ~1000-char reply must NOT auto-archive .md attachment');

    // 2) Social fast chat -> MUST skip
    const socialArchived = await maybeAutoArchiveGeneratedArtifact({
      db: app.db,
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg-social-2',
      roleId: 'chief',
      roleName: '总管',
      content: mediumReply,
      userContent: '帮我生成一份架构报告',
      isChitchat: false,
      isSocialFastChat: true,
    });
    assert.equal(socialArchived.length, 0, 'social fast chat must skip auto-archiving');

    // 3) Explicit "帮我生成一份架构报告" (>=400 chars) -> MUST archive
    const explicitArchived = await maybeAutoArchiveGeneratedArtifact({
      db: app.db,
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg-explicit-3',
      roleId: 'chief',
      roleName: '总管',
      content: mediumReply,
      userContent: '帮我生成一份架构报告',
      isChitchat: false,
      isSocialFastChat: false,
    });
    assert.equal(explicitArchived.length, 1);
    assert.equal(explicitArchived[0].category, 'report');

    // 4) Truly long standalone document (>=2600 chars & >=3 headings) without explicit export words -> MUST archive
    const longDoc = [
      '# 家庭网络中枢全栈重构蓝图',
      '本章节梳理当前家庭网络在 PVE 虚拟化与 Headscale 组网下的拓扑结构与演进目标。'.repeat(22),
      '## 一、网络平面与零信任边界',
      '通过 Headscale Split DNS 与 OpenLucky WAF 分层隔离内外网流量，消除单点暴露风险。'.repeat(22),
      '## 二、存储高可用与自动化备份',
      '为 SQLite 控制面与 PVE 关键虚拟机配置异地增量快照及定期恢复演练机制。'.repeat(22),
    ].join('\n\n');
    assert.ok(longDoc.length >= 2600);
    const longArchived = await maybeAutoArchiveGeneratedArtifact({
      db: app.db,
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg-long-4',
      roleId: 'chief',
      roleName: '总管',
      content: longDoc,
      userContent: '详细展开聊聊重构思路',
      isChitchat: false,
      isSocialFastChat: false,
    });
    assert.equal(longArchived.length, 1);
    assert.equal(longArchived[0].category, 'report');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('On-demand cleared/compressed history recall: zero pollution normally, retrieves pre-/clear segments when explicitly asked', () => {
  const historyWithDivider = [
    { id: 'u1', senderType: 'user', senderName: '杰', content: '你是什么模型呢', status: 'completed' },
    { id: 'a1', senderType: 'agent', roleId: 'developer', senderName: '开发员', content: '我是 GPT-5.6-Luna，当前负责前端和后端代码开发。', status: 'completed' },
    { id: 'u2', senderType: 'user', senderName: '杰', content: '我们把 API 端口定在 8787', status: 'completed' },
    { id: 'a2', senderType: 'agent', roleId: 'developer', senderName: '开发员', content: '好的，已确认端口为 8787。', status: 'completed' },
    {
      id: 'div-clear-1',
      senderType: 'divider',
      content: '已清空上下文 · 「你是什么模型呢」',
      meta: { label: '你是什么模型呢', summary: '确认了模型身份与 8787 端口约定' },
    },
    { id: 'u3', senderType: 'user', senderName: '杰', content: '你好，开始一个全新的话题', status: 'completed' },
  ];

  // 1) Normal question after /clear -> MUST return null (zero context pollution)
  const normalRecall = buildArchivedHistoryRecallBlock({
    messages: historyWithDivider,
    explicitDividerId: 'div-clear-1',
    query: '帮我写一个防抖函数',
  });
  assert.equal(normalRecall, null);

  // 2) Explicit recall of cleared/folded content -> retrieves segment & turns cleanly
  const explicitRecall = buildArchivedHistoryRecallBlock({
    messages: historyWithDivider,
    explicitDividerId: 'div-clear-1',
    query: '我说的是被我clear后，折叠起来的内容',
  });
  assert.ok(explicitRecall && explicitRecall.hasArchived);
  assert.equal(explicitRecall.segmentCount, 1);
  assert.equal(explicitRecall.messageCount, 4);
  assert.ok(explicitRecall.text.includes('你是什么模型呢'));
  assert.ok(explicitRecall.text.includes('8787'));

  // 3) Also works for "你还可以看到你之前被压缩的内容么"
  const compressRecall = buildArchivedHistoryRecallBlock({
    messages: historyWithDivider,
    explicitDividerId: 'div-clear-1',
    query: '你还可以看到你之前被压缩的内容么',
  });
  assert.ok(compressRecall && compressRecall.hasArchived);
  assert.ok(compressRecall.text.includes('折叠段 #1'));
});

test('P0-2: ACL blocked role cannot read Hub snapshots & #密钥 note + personalLock are strictly guarded', async () => {
  // 1) Unit check on extractPageSnapshot(notes): excludes #密钥 / secret notes & respects personalLock
  const mockDb = {
    listPersonalNotes: () => ({
      total: 3,
      archivedCount: 1,
      notes: [
        { id: 'n1', title: '周末采购清单', body: '牛奶、咖啡豆', location: '家' },
        { id: 'n2', title: '#密钥 OpenAI 生产 Key', body: 'sk-proj-supersecret123456', location: '保密' },
        { id: 'n3', title: '路由器密码', body: 'password=TopSecret999', location: '书房' },
      ],
    }),
  };

  const unlockedSnap = await extractPageSnapshot(
    {
      db: mockDb,
      personalLock: { getLockStatus: () => ({ pinConfigured: true, unlocked: true }) },
      user: { id: 'u1' },
    },
    'notes'
  );
  assert.ok(unlockedSnap);
  assert.ok(unlockedSnap.summaryText.includes('周末采购清单'));
  assert.equal(unlockedSnap.summaryText.includes('#密钥'), false);
  assert.equal(unlockedSnap.summaryText.includes('sk-proj'), false);
  assert.equal(unlockedSnap.summaryText.includes('路由器密码'), false);
  assert.equal(unlockedSnap.panelCard.items.length, 1);
  assert.equal(unlockedSnap.panelCard.items[0].name, '周末采购清单');

  const lockedSnap = await extractPageSnapshot(
    {
      db: mockDb,
      personalLock: { getLockStatus: () => ({ pinConfigured: true, unlocked: false }) },
      user: { id: 'u1' },
    },
    'notes'
  );
  assert.ok(lockedSnap);
  assert.ok(lockedSnap.summaryText.includes('已锁定'));
  assert.equal(lockedSnap.summaryText.includes('周末采购清单'), false);
  assert.equal(lockedSnap.panelCard.items.length, 0);
  assert.equal(lockedSnap.panelCard.tone, 'warn');

  // 2) E2E check: blocked role (not in mcp_homenet_allowed_roles) gets copilotCtx=null and NEVER reads Hub snapshots
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-acl-block-'));
  const mockGw = await startMockGatewayServer();
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
  });
  const { port } = await app.start();
  try {
    ensureAgentChatSchema(app.db);
    app.db.db
      .prepare(
        `INSERT INTO settings (key, value_json) VALUES ('mcp_homenet_allowed_roles', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
      )
      .run(JSON.stringify(['chief'])); // creator is NOT allowed!

    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };
    await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: {
        mode: 'live',
        modelGatewayUrl: mockGw.url,
        modelGatewayApiKey: 'test-gw-key',
      },
    });

    const sendRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '@creator 帮我看看 PVE 集群状态和我的随手记',
        pageContext: { view: 'pve', enabled: true },
      },
    });
    assert.equal(sendRes.status, 201);
    const agentMsgId = sendRes.json.agentMessages[0].id;
    const deadline = Date.now() + 4000;
    let doneMsg = null;
    while (Date.now() < deadline) {
      const poll = await sendHttp(port, {
        path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
        headers: authHeaders,
      });
      doneMsg = (poll.json?.messages || []).find((m) => m.id === agentMsgId);
      if (doneMsg && doneMsg.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(doneMsg && doneMsg.status === 'completed');
    assert.equal(
      (doneMsg.traces || []).some((tr) => tr.tool === 'mcp_read_snapshot'),
      false,
      'ACL blocked role must NEVER execute mcp_read_snapshot'
    );
    const gwReq = mockGw.requests.find((r) => r.url === '/v1/chat/completions');
    const sysPrompt = String(gwReq?.body?.messages?.[0]?.content || '');
    assert.equal(sysPrompt.includes('[当前面板实时数据快照]'), false);
  } finally {
    await app.stop();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P1-1: buildArchivedHistoryRecallBlock recalls /compact segments without /clear divider', () => {
  const messagesWithoutDivider = [
    { id: 'u1', senderType: 'user', senderName: '杰', content: 'PVE 备份目标改成 truenas-pool-2', status: 'completed' },
    { id: 'a1', senderType: 'agent', roleId: 'operator', senderName: '运维员', content: '收到，已记录目标为 truenas-pool-2。', status: 'completed' },
    { id: 'u2', senderType: 'user', senderName: '杰', content: '现在继续聊别的话题', status: 'completed' },
  ];

  const recalled = buildArchivedHistoryRecallBlock({
    messages: messagesWithoutDivider,
    explicitDividerId: '',
    compactedAfterMsgId: 'a1',
    roleSummaryText: '早期已约定 PVE 备份目标为 truenas-pool-2',
    query: '你还可以看到你之前被压缩的内容么',
  });
  assert.ok(recalled && recalled.hasArchived, 'must detect /compact segment even without /clear divider');
  assert.equal(recalled.segmentCount, 1);
  assert.equal(recalled.messageCount, 2);
  assert.ok(recalled.text.includes('已压缩归档段'));
  assert.ok(recalled.text.includes('truenas-pool-2'));
  assert.equal(recalled.text.includes('没有任何'), false);
});

test('P1-4: Quote reply beats BROADCAST_ALL_RE, writing prompt avoids group_greeting, SQL prompt avoids multi-speaker, and chief-less channel enables LLM judge', () => {
  const room = {
    id: 'room-channel-8',
    kind: 'channel',
    defaultRoleId: 'developer',
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };
  const history = [
    { id: 'u1', senderType: 'user', content: '先看看 Nginx 配置' },
    { id: 'a1', senderType: 'agent', roleId: 'operator', senderName: '运维员', content: '已检查 Nginx 上游超时参数。' },
  ];

  // 1) Quote reply beats BROADCAST_ALL_RE
  const quoteRoute = resolveRouting({
    room,
    content: '所有人看看你刚才说的这段配置',
    roles: BUILTIN_DSH_ROLES,
    messages: history,
    replyToMsgId: 'a1',
  });
  assert.equal(quoteRoute.routeMode, 'quote');
  assert.equal(quoteRoute.reason, 'quote_reply');
  assert.deepEqual(quoteRoute.targetRoleIds, ['operator']);

  // 2) "帮我写一段面试自我介绍文案" / "帮我写一段面试自我介绍一下项目亮点的文案" must NOT trigger group_greeting
  for (const prompt of [
    '帮我写一段面试自我介绍文案',
    '帮我写一段面试自我介绍一下项目亮点的文案',
  ]) {
    const r = resolveRouting({
      room,
      content: prompt,
      roles: BUILTIN_DSH_ROLES,
      messages: [],
    });
    assert.notEqual(r.routeMode, 'group_greeting', `must not trigger group_greeting for: ${prompt}`);
  }

  // 3) "这段 SQL 查询有什么性能问题，索引该怎么设计" routes to developer alone (not multi_collab)
  const sqlRoute = resolveRouting({
    room,
    content: '这段 SQL 查询有什么性能问题，索引该怎么设计',
    roles: BUILTIN_DSH_ROLES,
    messages: [],
  });
  assert.notEqual(sqlRoute.reason, 'multi_collab');
  assert.deepEqual(sqlRoute.targetRoleIds, ['developer']);

  // 4) Custom #channel WITHOUT chief still enables needsLlmJudge with fallbackRoleId
  const chieflessRoom = {
    id: 'room-custom-no-chief',
    kind: 'channel',
    defaultRoleId: 'developer',
    memberRoleIds: ['developer', 'operator', 'reviewer'],
  };
  const chieflessRoute = resolveRouting({
    room: chieflessRoom,
    content: '下周咱们这个子项目先做哪个方向比较好？',
    roles: BUILTIN_DSH_ROLES,
    messages: [],
  });
  assert.equal(chieflessRoute.needsLlmJudge, true);
  assert.equal(chieflessRoute.primaryRoleId, 'developer');
});

test('P1-3 & P2-1: Hybrid fast-path routes polite ops to DSH 12, inferQueriedPanelViews + snapshot timeout degrade, and 5-line bash does NOT auto-archive', async () => {
  // 1) Polite ops request goes to DSH 12 (false from shouldUseFastGatewayStreaming)
  assert.equal(
    shouldUseFastGatewayStreaming({
      liveReady: true,
      gatewayAvailable: true,
      content: '你能帮我重启一下 nginx 服务吗？',
    }),
    false
  );

  // 2) inferQueriedPanelViews new triggers
  assert.ok(inferQueriedPanelViews('帮我看一下服务器 CPU 和内存负载').includes('pve'));
  assert.ok(inferQueriedPanelViews('查一下我最近往来账本的欠款').includes('ledger'));
  assert.ok(inferQueriedPanelViews('看看免密服务网关路由配置').includes('service-gateway'));
  assert.ok(inferQueriedPanelViews('列出当前的定时任务和 cron 计划').includes('agent-schedules'));

  // 3) homelab-overview explicitly flags failed adapter with tone=warn
  const overviewSnap = await extractPageSnapshot(
    {
      pve: { getOverview: async () => Promise.reject(new Error('pve unreachable')) },
      headscale: { getOverview: async () => ({ summary: { online: 3, total: 3, approvedRoutes: 2, pendingRoutes: 0 } }) },
    },
    'homelab-overview'
  );
  assert.ok(overviewSnap);
  assert.equal(overviewSnap.panelCard.tone, 'warn');
  assert.ok(overviewSnap.summaryText.includes('采集超时或暂不可达'));

  // 4) 5-line bash snippet does NOT auto-archive without explicit export intent
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-code-threshold-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
  });
  await app.start();
  try {
    ensureAgentChatSchema(app.db);
    const fiveLineBash = [
      '可以这样检查 nginx 状态：',
      '```bash',
      'systemctl status nginx',
      'nginx -t',
      'ss -tulpn | grep :80',
      'journalctl -u nginx -n 20',
      'curl -I http://127.0.0.1',
      '```',
    ].join('\n');

    const skipped = await maybeAutoArchiveGeneratedArtifact({
      db: app.db,
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg-bash-5lines',
      roleId: 'operator',
      roleName: '运维员',
      content: fiveLineBash,
      userContent: '怎么排查 nginx 监听端口？',
      isChitchat: false,
      isSocialFastChat: false,
    });
    assert.equal(skipped.length, 0, '5-line bash snippet without explicit export intent must NOT auto-archive');

    const explicitSaved = await maybeAutoArchiveGeneratedArtifact({
      db: app.db,
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg-bash-explicit',
      roleId: 'operator',
      roleName: '运维员',
      content: fiveLineBash,
      userContent: '帮我写一个 nginx 排查脚本并保存为文件',
      isChitchat: false,
      isSocialFastChat: false,
    });
    assert.equal(explicitSaved.length, 1, 'explicit script/file export intent should still archive');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Session metadata self-awareness: accurately reports active/archived session count & names without leaking sibling content', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-sess-meta-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
  });
  await app.start();
  try {
    ensureAgentChatSchema(app.db);
    const ts = new Date().toISOString();
    const insertRoom = app.db.db.prepare(`
      INSERT INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
        idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
        dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
        archived, session_group_id, last_read_at, created_at, updated_at
      ) VALUES (?, ?, '', 'developer', '["developer"]', 0, 0, 12000, 180, 30, 'developer', '', '', '', 0, 'dm', 'user', '', '', ?, 'room-dm-developer', ?, ?, ?)
    `);
    insertRoom.run('room-dm-developer', '开发员', 0, ts, ts, ts);
    insertRoom.run('room-dm-developer-s-2', '新对话', 0, ts, ts, ts);
    insertRoom.run('room-dm-developer-s-3', '旧接口联调', 1, ts, ts, ts);

    app.db.db.prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES ('m-secret-1', 'room-dm-developer', 'user', 'u1', '杰', '', 1, '绝密内容-不应该泄漏到兄弟会话', 'completed', '', 'null', 'dm', '', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
    `).run(ts, ts);

    const devRole = BUILTIN_DSH_ROLES.find((r) => r.id === 'developer');
    const block = buildSessionMetadataAwarenessBlock(
      app.db,
      { id: 'room-dm-developer-s-2', name: '新对话', kind: 'dm', defaultRoleId: 'developer', sessionGroupId: 'room-dm-developer', archived: false },
      devRole,
      '我当前这个角色有几个会话呢'
    );

    assert.ok(block.includes('共有 2 个活跃会话、1 个已归档会话'), `got: ${block}`);
    assert.ok(block.includes('「开发员」(1条消息)'));
    assert.ok(block.includes('「新对话」(当前 · 0条消息)'));
    assert.ok(block.includes('已归档会话：「旧接口联调」(0条消息)'));
    assert.ok(!block.includes('绝密内容'), 'must NEVER leak message content from sibling sessions');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
