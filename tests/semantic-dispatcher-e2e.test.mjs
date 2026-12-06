import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { defaultCircuitBreaker } from '../server/lib/model-router.mjs';
import {
  ASSISTANT_ROOM_ID,
  DEFAULT_ROOM_ID,
  cleanupAgentChatTimers,
  createEscalationPrefixFilter,
  shouldUseFastGatewayStreaming,
} from '../server/routes/agent-chat.mjs';
import { SEMANTIC_DSH_HANDOFF_SENTINEL } from '../server/lib/semantic-dispatcher.mjs';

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

function openSseRecorder(port, cookie) {
  const events = [];
  let buf = '';
  let resolveReady;
  const ready = new Promise((r) => {
    resolveReady = r;
  });
  const req = http.request(
    {
      host: '127.0.0.1',
      port,
      method: 'GET',
      path: '/api/agent-chat/events',
      headers: { Cookie: cookie, Accept: 'text/event-stream' },
    },
    (res) => {
      resolveReady();
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let evtName = 'message';
          const dataLines = [];
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith('event:')) evtName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            let parsed = dataLines.join('\n');
            try {
              parsed = JSON.parse(parsed);
            } catch {
              // raw string
            }
            events.push({ event: evtName, data: parsed });
          }
        }
      });
    }
  );
  req.on('error', () => {});
  req.end();
  return {
    events,
    ready,
    close() {
      try {
        req.destroy();
      } catch {
        // ignore
      }
    },
  };
}

async function createLiveHybridHarness({
  onSemanticCall = null,
  onDirectChatCall = null,
  onDshCreateTask = null,
  dshAnswerFactory = null,
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-semantic-e2e-'));
  const gwSemanticRequests = [];
  const gwDirectRequests = [];
  const dshTasks = [];
  let dshSeq = 0;

  const mockGw = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }
    const replyJson = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'GET' && url.pathname === '/model/info') {
      return replyJson(200, {
        data: [
          { model_name: 'codex/gpt-5.6-luna', litellm_params: { model: 'codex/gpt-5.6-luna' } },
          { model_name: 'codex/gpt-6-luna', litellm_params: { model: 'codex/gpt-6-luna' } },
          { model_name: 'antigravity/gemini-4-hydrogen', litellm_params: { model: 'antigravity/gemini-4-hydrogen' } },
          { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
          { model_name: 'antigravity/claude-sonnet-5-5', litellm_params: { model: 'antigravity/claude-sonnet-5-5' } },
          { model_name: 'antigravity/claude-opus-5-5', litellm_params: { model: 'antigravity/claude-opus-5-5' } },
        ],
      });
    }
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      return replyJson(200, {
        data: [
          { id: 'codex/gpt-5.6-luna' },
          { id: 'codex/gpt-6-luna' },
          { id: 'antigravity/gemini-4-hydrogen' },
          { id: 'antigravity/gemini-4-neon' },
          { id: 'antigravity/claude-sonnet-5-5' },
          { id: 'antigravity/claude-opus-5-5' },
        ],
      });
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const sysText = String(body?.messages?.[0]?.content || '');
      const isSemanticCall = sysText.includes('统一语义调度器');
      if (isSemanticCall) {
        gwSemanticRequests.push(body);
        const decisionObj =
          typeof onSemanticCall === 'function'
            ? await onSemanticCall(body)
            : {
                executionTarget: 'dsh_agent',
                confidence: 0.92,
                taskKind: 'debug_ops',
                dispatchMode: 'single',
                primaryRoleId: 'developer',
                supportRoleIds: [],
                needsPostReview: false,
                modelTier: 'L3',
                minTier: 'L3',
                intent: 'debug_ops',
                reason: '需要排查代码与日志',
              };
        return replyJson(200, {
          id: 'chatcmpl-sem',
          model: body.model || 'codex/gpt-5.6-luna',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: typeof decisionObj === 'string' ? decisionObj : JSON.stringify(decisionObj),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 45, completion_tokens: 35, total_tokens: 80 },
        });
      }

      gwDirectRequests.push(body);
      const replySpec =
        typeof onDirectChatCall === 'function'
          ? await onDirectChatCall(body)
          : { chunks: ['这是一个直接网关回复。'] };
      const replyChunks = Array.isArray(replySpec?.chunks)
        ? replySpec.chunks
        : [String(replySpec?.content ?? replySpec ?? 'OK')];

      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const piece of replyChunks) {
          const chunk = {
            id: 'chatcmpl-direct',
            model: body.model || 'antigravity/gemini-4-neon',
            choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
          };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        const doneChunk = {
          id: 'chatcmpl-direct',
          model: body.model || 'antigravity/gemini-4-neon',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 60, completion_tokens: 24, total_tokens: 84 },
        };
        res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      return replyJson(200, {
        id: 'chatcmpl-direct',
        model: body.model || 'antigravity/gemini-4-neon',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: replyChunks.join('') },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 60, completion_tokens: 24, total_tokens: 84 },
      });
    }

    return replyJson(404, { error: 'not found' });
  });

  const taskAnswerById = new Map();
  const mockDsh = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    const replyJson = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'POST' && url.pathname === '/v1/tasks/desk') {
      if (body.op === 'plan-models') {
        return replyJson(200, {
          goalLimit: 6000,
          options: [
            { id: 'codex/gpt-6-luna', provider: 'codex', available: true, efforts: ['low', 'medium', 'high'] },
            { id: 'antigravity/claude-sonnet-5-5', provider: 'antigravity', available: true, efforts: [] },
            { id: 'antigravity/gemini-4-neon', provider: 'antigravity', available: true, efforts: [] },
            { id: 'opencode/deepseek-v4.1-flash-free', provider: 'opencode', available: true, efforts: [] },
          ],
        });
      }
      if (body.op === 'profiles-list' || body.op === 'profiles') return replyJson(200, []);
      return replyJson(200, { ok: true, pending: 0, tasks: [], chats: [] });
    }
    if (req.method === 'POST' && url.pathname === '/v1/tasks') {
      dshSeq += 1;
      const tid = `t-dsh-sem-${dshSeq}`;
      dshTasks.push({ id: tid, body });
      if (typeof onDshCreateTask === 'function') onDshCreateTask(tid, body);
      const ans =
        typeof dshAnswerFactory === 'function'
          ? dshAnswerFactory(tid, body)
          : `DSH 12 工具链实测完成（task=${tid}）：已拉取 GitHub Actions 运行日志并定位根因完成修复验证。`;
      taskAnswerById.set(tid, ans);
      return replyJson(200, { id: tid, status: 'queued' });
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+$/.test(url.pathname)) {
      const tid = url.pathname.split('/').pop();
      return replyJson(200, {
        id: tid,
        status: 'completed',
        result: { answer: taskAnswerById.get(tid) || `DSH 12 completed ${tid}` },
      });
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/events$/.test(url.pathname)) {
      const tid = url.pathname.split('/')[3];
      return replyJson(200, [
        { seq: 1, status: 'running', detail: `DSH 12 工具链执行任务 ${tid}`, at: new Date().toISOString() },
        { seq: 2, status: 'completed', detail: '已完成仓库检查与日志定位', at: new Date().toISOString() },
      ]);
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/artifacts$/.test(url.pathname)) {
      return replyJson(200, []);
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/usage$/.test(url.pathname)) {
      return replyJson(200, { prompt_tokens: 180, completion_tokens: 95, totalTokens: 275 });
    }
    return replyJson(404, { error: 'not found' });
  });

  await new Promise((r) => mockGw.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockDsh.listen(0, '127.0.0.1', r));
  const gwPort = mockGw.address().port;
  const dshPort = mockDsh.address().port;

  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    DATA_DIR: dir,
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    SESSION_SECRET: 'semantic-e2e-secret-0123456789abcdef',
    MODEL_GATEWAY_URL: `http://127.0.0.1:${gwPort}`,
    MODEL_GATEWAY_API_KEY: 'sk-semantic-e2e-gw',
  });
  const { port } = await app.start();
  const cookie = await loginSession(port);
  const authHeaders = { Cookie: cookie };

  // Enable live DSH 12 alongside Model Gateway (hybrid liveReady + gatewayAvailable)
  const cfgRes = await sendHttp(port, {
    method: 'PUT',
    path: '/api/agent-chat/config',
    headers: authHeaders,
    body: {
      url: `http://127.0.0.1:${dshPort}`,
      apiToken: 'dsh-live-token-semantic-e2e',
      executionMode: 'dsh_acp',
      autoRoutingPreset: 'balanced',
    },
  });
  assert.equal(cfgRes.status, 200);

  return {
    dir,
    app,
    port,
    cookie,
    authHeaders,
    gwSemanticRequests,
    gwDirectRequests,
    dshTasks,
    async waitForMessage(roomId, msgId, predicate, timeoutMs = 4000) {
      const deadline = Date.now() + timeoutMs;
      let latest = null;
      while (Date.now() < deadline) {
        const poll = await sendHttp(port, {
          path: `/api/agent-chat/rooms/${roomId}/messages`,
          headers: authHeaders,
        });
        latest = (poll.json?.messages || []).find((m) => m.id === msgId) || null;
        if (latest && predicate(latest)) return latest;
        await new Promise((r) => setTimeout(r, 35));
      }
      return latest;
    },
    async cleanup() {
      defaultCircuitBreaker.reset();
      await cleanupAgentChatTimers();
      await app.stop();
      await new Promise((r) => mockGw.close(r));
      await new Promise((r) => mockDsh.close(r));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// =============================================================================
// Unit guard: shouldUseFastGatewayStreaming & multi-sentinel prefix filter
// =============================================================================

test('Unit: shouldUseFastGatewayStreaming honors semanticDecision & prefix filter suppresses [[NEED_DSH_TOOLS]]', () => {
  // Colloquial prompt without ops keywords: normally true without semanticDecision
  const colloquial = '昨天那事怎么又出毛病了，帮我瞄一眼';
  assert.equal(
    shouldUseFastGatewayStreaming({ liveReady: true, gatewayAvailable: true, content: colloquial }),
    true
  );
  // With semanticDecision.executionTarget === 'dsh_agent' -> MUST return false
  assert.equal(
    shouldUseFastGatewayStreaming({
      liveReady: true,
      gatewayAvailable: true,
      content: colloquial,
      semanticDecision: { source: 'llm', executionTarget: 'dsh_agent', modelTier: 'L3' },
    }),
    false
  );
  // With semanticDecision.executionTarget === 'direct_chat' -> passes safety checks -> true
  assert.equal(
    shouldUseFastGatewayStreaming({
      liveReady: true,
      gatewayAvailable: true,
      content: colloquial,
      semanticDecision: { source: 'llm', executionTarget: 'direct_chat', modelTier: 'L2' },
    }),
    true
  );

  // Prefix filter suppresses [[NEED_DSH_TOOLS]] split across arbitrary chunks with zero leak
  const emitted = [];
  let detected = '';
  const filter = createEscalationPrefixFilter({
    sentinels: ['[[MODEL_ESCALATE]]', SEMANTIC_DSH_HANDOFF_SENTINEL],
    onContent: (full) => emitted.push(full),
    onSentinelDetected: (s) => {
      detected = s;
    },
  });
  filter.pushChunk('  [[NE');
  filter.pushChunk('ED_DSH_');
  filter.pushChunk('TOOLS]] 正在交接');
  const flushed = filter.flush();
  assert.equal(emitted.length, 0, 'sentinel must never emit to frontend bubble');
  assert.equal(flushed.suppressed, true);
  assert.equal(detected, SEMANTIC_DSH_HANDOFF_SENTINEL);
});

// =============================================================================
// E2E Test 1: Colloquial troubleshooting -> semantic dsh_agent + developer + L3 -> skips gateway, calls DSH directly
// =============================================================================

test('E2E 1: Colloquial troubleshooting under liveReady+gatewayAvailable routes via semantic dsh_agent + developer + L3 directly to DSH createTask', async () => {
  const h = await createLiveHybridHarness({
    onSemanticCall: () => ({
      executionTarget: 'dsh_agent',
      confidence: 0.93,
      taskKind: 'repo_ci',
      dispatchMode: 'single',
      primaryRoleId: 'developer',
      supportRoleIds: [],
      needsPostReview: false,
      modelTier: 'L3',
      minTier: 'L3',
      intent: 'coding_ui',
      reason: '大白话排查构建异常需工具链',
    }),
  });

  try {
    // Send zero-keyword colloquial prompt in default #channel
    const res = await sendHttp(h.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: h.authHeaders,
      body: {
        content: '昨天那边跑着跑着又红了，你帮我瞅瞅到底啥毛病顺便弄好',
      },
    });

    assert.equal(res.status, 201);
    assert.equal(h.gwSemanticRequests.length, 1, 'should invoke lightweight semantic dispatcher once');
    assert.equal(h.gwDirectRequests.length, 0, 'direct text gateway must be skipped when semanticDecision=dsh_agent');
    assert.equal(h.dshTasks.length, 1, 'must dispatch directly to DSH 12 createTask');

    const agentMsg = res.json.agentMessages?.[0];
    assert.ok(agentMsg, 'expected agent message');
    assert.equal(agentMsg.roleId, 'developer', 'channel semantic routing should assign developer');
    assert.equal(agentMsg.meta?.executionMode, 'dsh_acp');
    assert.ok(agentMsg.dshTaskId, 'expected non-empty dshTaskId');
    assert.equal(agentMsg.meta?.routingMeta?.semanticDecision?.source, 'llm');
    assert.equal(agentMsg.meta?.routingMeta?.semanticDecision?.executionTarget, 'dsh_agent');
    assert.equal(agentMsg.meta?.routingMeta?.semanticDecision?.modelTier, 'L3');
    assert.equal(agentMsg.meta?.routingMeta?.semanticDecision?.taskKind, 'repo_ci');

    const done = await h.waitForMessage(DEFAULT_ROOM_ID, agentMsg.id, (m) => m.status === 'completed');
    assert.ok(done && done.status === 'completed');
    assert.match(done.content, /DSH 12 工具链实测完成/);
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// E2E Test 2: Direct-chat missing-tool dead-end -> automatic seamless handoff to DSH 12 (both refusal pattern & [[NEED_DSH_TOOLS]])
// =============================================================================

test('E2E 2: Misrouted direct_chat refusal & [[NEED_DSH_TOOLS]] sentinel seamlessly hand off to DSH 12 with zero sentinel leak', async () => {
  let turnMode = 'refusal';
  const h = await createLiveHybridHarness({
    onSemanticCall: () => ({
      executionTarget: 'direct_chat',
      confidence: 0.88,
      taskKind: 'concept_qa',
      dispatchMode: 'single',
      primaryRoleId: 'chief',
      supportRoleIds: [],
      needsPostReview: false,
      modelTier: 'L2',
      minTier: 'L1',
      intent: 'chat_quick',
      reason: '模拟误判为纯文本直通',
    }),
    onDirectChatCall: () => {
      if (turnMode === 'refusal') {
        return {
          chunks: ['我目前拿不到仓库文件或 GitHub Actions 运行日志，请提供链接或贴出完整报错日志以便进一步判断。'],
        };
      }
      // Split [[NEED_DSH_TOOLS]] across multiple arbitrary SSE chunks
      return {
        chunks: ['[[NEED_', 'DSH_', 'TOOLS]]'],
      };
    },
    dshAnswerFactory: (tid) => `DSH 12 接管重跑成功（${tid}）：已拉取真实 CI 日志并修复。`,
  });

  const sse = openSseRecorder(h.port, h.cookie);
  await sse.ready;

  try {
    // --- Case 2A: Natural-language missing-tool dead-end refusal ---
    turnMode = 'refusal';
    const resA = await sendHttp(h.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: h.authHeaders,
      body: {
        content: '顺便帮我瞄一眼上次那次东西为啥没跑过',
        disableAutoSpawn: true,
      },
    });
    assert.equal(resA.status, 201);
    const msgIdA = resA.json.agentMessages?.[0]?.id;
    assert.ok(msgIdA);

    const doneA = await h.waitForMessage(
      ASSISTANT_ROOM_ID,
      msgIdA,
      (m) => m.status === 'completed' && m.meta?.dshHandoff?.triggered === true,
      5000
    );
    assert.ok(doneA, 'Case 2A message should settle via DSH handoff');
    assert.equal(doneA.status, 'completed');
    assert.equal(doneA.meta?.dshHandoff?.triggered, true);
    assert.equal(doneA.meta?.dshHandoff?.trigger, 'refusal_pattern');
    assert.ok(doneA.dshTaskId, 'handed-off message must carry real dshTaskId');
    assert.equal(h.dshTasks.length, 1, 'must invoke DSH createTask exactly once for Case 2A');
    assert.match(doneA.content, /DSH 12 接管重跑成功/);
    assert.ok(
      (doneA.traces || []).some((tr) => tr?.tool === 'dsh_handoff'),
      'traces must record dsh_handoff'
    );
    // Verify direct gateway system prompt included handoff directive
    const directSysA = String(h.gwDirectRequests[0]?.messages?.[0]?.content || '');
    assert.ok(directSysA.includes(SEMANTIC_DSH_HANDOFF_SENTINEL), 'direct prompt should include handoff sentinel directive');

    // --- Case 2B: Explicit [[NEED_DSH_TOOLS]] sentinel split across SSE chunks ---
    turnMode = 'sentinel';
    const sseStartB = sse.events.length;
    const resB = await sendHttp(h.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: h.authHeaders,
      body: {
        content: '帮我瞧瞧那边最新情况对不对劲',
        disableAutoSpawn: true,
      },
    });
    assert.equal(resB.status, 201);
    const msgIdB = resB.json.agentMessages?.[0]?.id;
    assert.ok(msgIdB);

    const doneB = await h.waitForMessage(
      ASSISTANT_ROOM_ID,
      msgIdB,
      (m) => m.status === 'completed' && m.meta?.dshHandoff?.triggered === true,
      5000
    );
    assert.ok(doneB, 'Case 2B message should settle via DSH handoff');
    assert.equal(doneB.status, 'completed');
    assert.equal(doneB.meta?.dshHandoff?.triggered, true);
    assert.equal(doneB.meta?.dshHandoff?.trigger, 'sentinel');
    assert.equal(h.dshTasks.length, 2, 'must invoke DSH createTask once more for Case 2B');
    assert.match(doneB.content, /DSH 12 接管重跑成功/);
    assert.equal(doneB.content.includes(SEMANTIC_DSH_HANDOFF_SENTINEL), false);

    // Verify SSE zero-leak of [[NEED_DSH_TOOLS]] & message_handoff emitted
    const sseB = sse.events.slice(sseStartB);
    const handoffEvtsB = sseB.filter((e) => e.event === 'message_handoff' && e.data?.messageId === msgIdB);
    assert.ok(handoffEvtsB.length >= 1, 'should broadcast message_handoff SSE event');
    const deltaEvtsB = sseB.filter((e) => e.event === 'message_delta' && e.data?.messageId === msgIdB);
    for (const d of deltaEvtsB) {
      assert.equal(
        String(d.data?.content || '').includes('NEED_DSH_TOOLS'),
        false,
        `sentinel leaked into SSE message_delta: ${d.data?.content}`
      );
    }
  } finally {
    sse.close();
    await h.cleanup();
  }
});

// =============================================================================
// E2E Test 3: inbox_task tracked session fixes CI -> NO orphan channel, direct DSH + developer
// =============================================================================

test('E2E 3: inbox_task tracked session executing CI fix does NOT spawn orphan channel, routes directly to DSH + developer', async () => {
  const h = await createLiveHybridHarness({
    // Even if LLM mistakenly suggests collab_channel & direct_chat, inbox_task guard enforces single + dsh_agent + developer
    onSemanticCall: () => ({
      executionTarget: 'direct_chat',
      confidence: 0.91,
      taskKind: 'repo_ci',
      dispatchMode: 'collab_channel',
      primaryRoleId: 'developer',
      supportRoleIds: ['operator'],
      needsPostReview: true,
      modelTier: 'L3',
      minTier: 'L3',
      intent: 'coding_ui',
      reason: 'CI工作流报错定位与修复',
    }),
  });

  try {
    // Seed an inbox_task tracked session room
    const inboxRoomId = 'room-chief-s-inbox-ci-1';
    const ts = new Date().toISOString();
    h.app.db.db
      .prepare(`
        INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
          dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
          archived, last_read_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'chief', '["chief"]', 1, 0, 12000, 180, 30, 'chief', '', '', ?, 0, 'assistant', 'inbox_task', '', '', 0, '', ?, ?)
      `)
      .run(inboxRoomId, '追踪：CI Run Failed', '收件箱追踪任务会话', `conv-${inboxRoomId}`, ts, ts);

    const roomsBefore = h.app.db.db.prepare('SELECT COUNT(*) AS cnt FROM agent_chat_rooms').get().cnt;

    const res = await sendHttp(h.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${inboxRoomId}/messages`,
      headers: h.authHeaders,
      body: {
        content: '请你直接排查并修复这个 CI 构建失败，确认测试全绿',
      },
    });

    assert.equal(res.status, 201);
    assert.equal(res.json.spawnedChannel, null, 'inbox_task MUST NOT spawn an orphan #channel');
    const roomsAfter = h.app.db.db.prepare('SELECT COUNT(*) AS cnt FROM agent_chat_rooms').get().cnt;
    assert.equal(roomsAfter, roomsBefore, 'room count must remain unchanged (zero orphan channels)');

    assert.equal(h.gwDirectRequests.length, 0, 'inbox_task CI fix must NOT use text-only direct gateway');
    assert.equal(h.dshTasks.length, 1, 'inbox_task CI fix must dispatch directly to DSH 12');

    const agentMsg = res.json.agentMessages?.[0];
    assert.ok(agentMsg);
    assert.equal(agentMsg.roleId, 'developer', 'inbox_task should directly assign specialist role developer');
    assert.equal(agentMsg.meta?.executionMode, 'dsh_acp');
    assert.equal(agentMsg.meta?.routingMeta?.semanticDecision?.executionTarget, 'dsh_agent');
  } finally {
    await h.cleanup();
  }
});

// =============================================================================
// E2E Test 4: Multi-role semantic channel spawn with needsPostReview=true -> reviewer NEVER races in turn 1
// =============================================================================

test('E2E 4: Semantic collab_channel spawn with needsPostReview=true adds reviewer to channel members for EGM but excludes reviewer from turn-1 execution', async () => {
  const h = await createLiveHybridHarness({
    onSemanticCall: () => ({
      executionTarget: 'dsh_agent',
      confidence: 0.95,
      taskKind: 'code_fix',
      dispatchMode: 'collab_channel',
      primaryRoleId: 'developer',
      supportRoleIds: ['operator'],
      needsPostReview: true,
      modelTier: 'L4',
      minTier: 'L3',
      intent: 'coding_ui',
      reason: '跨开发与运维协同修复并需后置审核',
    }),
  });

  try {
    const res = await sendHttp(h.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: h.authHeaders,
      body: {
        content: '把网关报错修复完并把宿主机反代配置一起对齐上线，最后把关一下质量',
      },
    });

    assert.equal(res.status, 201);
    const spawned = res.json.spawnedChannel;
    assert.ok(spawned && spawned.id, 'expected assistant to spawn collaborative #channel');
    assert.equal(spawned.kind, 'channel');
    assert.equal(spawned.origin, 'assistant_spawn');

    // Channel member list includes chief + developer + operator + reviewer (for post-delivery EGM audit)
    assert.ok(spawned.memberRoleIds.includes('chief'));
    assert.ok(spawned.memberRoleIds.includes('developer'));
    assert.ok(spawned.memberRoleIds.includes('operator'));
    assert.ok(spawned.memberRoleIds.includes('reviewer'), 'reviewer should join channel for post-delivery EGM review');

    // Inspect turn-1 messages inside the newly spawned #channel
    const chMsgsRes = await sendHttp(h.port, {
      path: `/api/agent-chat/rooms/${spawned.id}/messages`,
      headers: h.authHeaders,
    });
    assert.equal(chMsgsRes.status, 200);
    const turn1AgentMsgs = (chMsgsRes.json?.messages || []).filter((m) => m.senderType === 'agent');
    const turn1Roles = turn1AgentMsgs.map((m) => m.roleId).sort();
    assert.deepEqual(
      turn1Roles,
      ['developer', 'operator'],
      'turn-1 parallel execution must include ONLY developer & operator — reviewer must NEVER race in turn 1'
    );
    assert.equal(
      turn1AgentMsgs.some((m) => m.roleId === 'reviewer'),
      false,
      'reviewer must not spawn a turn-1 root-cause diagnosis message'
    );
    assert.equal(h.dshTasks.length, 2, 'both developer and operator turn-1 tasks should run on DSH 12');
    assert.equal(h.gwDirectRequests.length, 0, 'dsh_agent collab tasks must skip direct text gateway');
  } finally {
    await h.cleanup();
  }
});
