import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  BUILTIN_DSH_ROLES,
  REPLY_MARKDOWN_FORMAT_PROMPT,
  buildAcpTaskSpec,
} from '../server/adapters/dsh.mjs';
import {
  ASSISTANT_ROOM_ID,
  DEFAULT_ROOM_ID,
  REPLY_MARKDOWN_FORMAT_PROMPT as AGENT_CHAT_REPLY_FORMAT_PROMPT,
  assembleRoomContext,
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

function createTestApp(dir, extraOverrides = {}) {
  return createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    ...extraOverrides,
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

test('REPLY_MARKDOWN_FORMAT_PROMPT is shared, concise, and covers multi-section vs single-topic guidance', () => {
  assert.equal(AGENT_CHAT_REPLY_FORMAT_PROMPT, REPLY_MARKDOWN_FORMAT_PROMPT);
  assert.ok(REPLY_MARKDOWN_FORMAT_PROMPT.includes('[回复排版规范]'));
  assert.ok(REPLY_MARKDOWN_FORMAT_PROMPT.includes('###'));
  assert.ok(REPLY_MARKDOWN_FORMAT_PROMPT.includes('空行'));
  assert.ok(REPLY_MARKDOWN_FORMAT_PROMPT.includes('无需强行'));
  // Token-efficient: concise 3-line instruction
  assert.ok(REPLY_MARKDOWN_FORMAT_PROMPT.split('\n').length <= 4);
  assert.ok(REPLY_MARKDOWN_FORMAT_PROMPT.length <= 220);
});

test('assembleRoomContext injects REPLY_MARKDOWN_FORMAT_PROMPT for normal queries across roles and skips chitchat / tight budget', () => {
  const assistantCtx = assembleRoomContext({
    room: { id: ASSISTANT_ROOM_ID, kind: 'assistant', name: '小黑', defaultRoleId: 'chief', contextBudgetTokens: 12000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'chief',
    currentQuery: 'PVE 节点连不上，可能原因和排查步骤是什么',
  });
  assert.ok(
    assistantCtx.promptContext.includes(REPLY_MARKDOWN_FORMAT_PROMPT),
    'assistant room normal query should include reply markdown formatting guidance'
  );

  const channelCtx = assembleRoomContext({
    room: { id: DEFAULT_ROOM_ID, kind: 'channel', name: '家庭网络中枢协作室', defaultRoleId: 'developer', contextBudgetTokens: 8000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'operator',
    currentQuery: '帮我分析一下最近日志报错并给出排查建议',
  });
  assert.ok(
    channelCtx.promptContext.includes(REPLY_MARKDOWN_FORMAT_PROMPT),
    'channel room normal query should include reply markdown formatting guidance'
  );

  const chitchatCtx = assembleRoomContext({
    room: { id: ASSISTANT_ROOM_ID, kind: 'assistant', name: '小黑', defaultRoleId: 'chief', contextBudgetTokens: 12000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    currentQuery: '你好',
  });
  assert.equal(
    chitchatCtx.promptContext.includes('[回复排版规范]'),
    false,
    'casual chitchat should skip formatting boilerplate in room context'
  );

  const tightCtx = assembleRoomContext({
    room: { id: DEFAULT_ROOM_ID, kind: 'channel', name: '紧凑房', defaultRoleId: 'developer', contextBudgetTokens: 220 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    currentQuery: '帮我排查服务异常',
  });
  assert.equal(
    tightCtx.promptContext.includes('[回复排版规范]'),
    false,
    'tight token budget should skip optional formatting guidance'
  );
  assert.ok(tightCtx.contextStats.usedTokens <= 220);
});

test('buildAcpTaskSpec includes REPLY_MARKDOWN_FORMAT_PROMPT once without duplicating when already in promptContext', () => {
  const devRole = BUILTIN_DSH_ROLES.find((r) => r.id === 'developer');

  // Case 1: standalone call without promptContext containing formatting guidance
  const directSpec = buildAcpTaskSpec({
    role: devRole,
    promptContext: '[系统上下文] 独立任务',
    userContent: '排查构建失败并总结修复步骤',
    acpModelId: 'antigravity/gemini-4-neon',
  });
  assert.ok(directSpec.prompt.includes(REPLY_MARKDOWN_FORMAT_PROMPT));
  assert.equal(directSpec.prompt.split('[回复排版规范]').length - 1, 1);

  // Case 2: promptContext assembled by assembleRoomContext already contains guidance -> no duplication
  const { promptContext } = assembleRoomContext({
    room: { id: DEFAULT_ROOM_ID, kind: 'channel', name: '协作室', defaultRoleId: 'developer', contextBudgetTokens: 12000 },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'developer',
    currentQuery: '排查构建失败并总结修复步骤',
  });
  const assembledSpec = buildAcpTaskSpec({
    role: devRole,
    promptContext,
    userContent: '排查构建失败并总结修复步骤',
    acpModelId: 'antigravity/gemini-4-neon',
  });
  assert.ok(assembledSpec.prompt.includes(REPLY_MARKDOWN_FORMAT_PROMPT));
  assert.equal(assembledSpec.prompt.split('[回复排版规范]').length - 1, 1);
});

test('E2E Model Gateway chat includes REPLY_MARKDOWN_FORMAT_PROMPT for substantive queries and skips casual greeting', async () => {
  const gwRequests = [];
  const mockGw = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    gwRequests.push({ url: req.url, body });
    const respond = (s, d) => {
      res.writeHead(s, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(d));
    };
    if (req.url === '/v1/models') return respond(200, { data: [{ id: 'deepseek/deepseek-chat' }] });
    if (req.url === '/v1/chat/completions') {
      return respond(200, {
        id: `chatcmpl-fmt-${gwRequests.length}`,
        object: 'chat.completion',
        model: 'deepseek/deepseek-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: '好的，已收到。' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 },
      });
    }
    respond(404, { error: 'not found' });
  });
  await new Promise((r) => mockGw.listen(0, '127.0.0.1', r));
  const gwUrl = `http://127.0.0.1:${mockGw.address().port}`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-reply-fmt-'));
  const app = createTestApp(dir, {
    DEMO_MODE: 'false',
    MODEL_GATEWAY_URL: gwUrl,
    MODEL_GATEWAY_API_KEY: 'sk-fmt-test',
  });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) Substantive query -> gateway system prompt includes formatting guidance (exactly once)
    const send1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '为什么反向代理偶尔返回 502，我需要补充哪些日志信息？', disableAutoSpawn: true },
    });
    assert.equal(send1.status, 201);
    await sleep(160);

    const chatReqs1 = gwRequests.filter((r) => r.url === '/v1/chat/completions');
    assert.ok(chatReqs1.length >= 1);
    const sys1 = chatReqs1[chatReqs1.length - 1].body.messages[0].content;
    assert.ok(sys1.includes(REPLY_MARKDOWN_FORMAT_PROMPT), 'gateway system prompt should include reply formatting guidance');
    assert.equal(sys1.split('[回复排版规范]').length - 1, 1, 'formatting guidance should not be duplicated');

    // 2) Casual greeting -> skipped for social fast chat
    const beforeCount = gwRequests.filter((r) => r.url === '/v1/chat/completions').length;
    const send2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '你好', disableAutoSpawn: true },
    });
    assert.equal(send2.status, 201);
    await sleep(160);

    const chatReqs2 = gwRequests.filter((r) => r.url === '/v1/chat/completions');
    assert.ok(chatReqs2.length > beforeCount);
    const sys2 = chatReqs2[chatReqs2.length - 1].body.messages[0].content;
    assert.equal(sys2.includes('[回复排版规范]'), false, 'casual greeting should skip formatting guidance');
  } finally {
    await app.stop();
    await new Promise((r) => mockGw.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
