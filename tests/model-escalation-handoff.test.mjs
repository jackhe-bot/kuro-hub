import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  createCircuitBreaker,
  defaultCircuitBreaker,
  detectNaturalEscalationIntent,
  getModelTierRank,
  resolveEscalationTarget,
  routeModelRequest,
} from '../server/lib/model-router.mjs';
import {
  ASSISTANT_ROOM_ID,
  cleanupAgentChatTimers,
  createEscalationPrefixFilter,
  parseModelEscalationDirective,
  stripModelEscalationTags,
} from '../server/routes/agent-chat.mjs';

const FULL_GW_MODELS = [
  'codex/gpt-5.6-luna',
  'codex/gpt-6-luna',
  'antigravity/gemini-4-hydrogen',
  'antigravity/gemini-4-neon',
  'antigravity/gemini-4-carbon',
  'antigravity/claude-sonnet-5-5',
  'antigravity/claude-opus-5-5',
  'deepseek-flash',
  'deepseek-v4-pro',
];

const FULL_DSH_MODELS = [
  'opencode/deepseek-v4.1-flash-free',
  'opencode/flint-40b-free',
];

const HEALTHY_QUOTA = {
  google: {
    status: 'ready',
    groups: [
      { name: 'Gemini', fiveHour: { remainingPct: 90 }, weekly: { remainingPct: 80 } },
      { name: 'Claude & GPT', fiveHour: { remainingPct: 100 }, weekly: { remainingPct: 100 } },
    ],
  },
  gpt: { status: 'ready', windows: [{ remainingPercent: 85 }], credits: 10000 },
  deepseek: { status: 'ready', isAvailable: true, balanceInfos: [{ currency: 'CNY', totalBalance: '10.00' }] },
};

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
  let req = null;
  let resStream = null;
  let buf = '';
  let resolveReady;
  const ready = new Promise((r) => {
    resolveReady = r;
  });

  req = http.request(
    {
      host: '127.0.0.1',
      port,
      method: 'GET',
      path: '/api/agent-chat/events',
      headers: { Cookie: cookie, Accept: 'text/event-stream' },
    },
    (res) => {
      resStream = res;
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let idx = buf.indexOf('\n\n');
        while (idx !== -1) {
          const rawBlock = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let evtName = 'message';
          const dataLines = [];
          for (const line of rawBlock.split(/\r?\n/)) {
            if (line.startsWith('event:')) evtName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            let parsed = dataLines.join('\n');
            try {
              parsed = JSON.parse(parsed);
            } catch {
              // raw text
            }
            events.push({ event: evtName, data: parsed });
            if (evtName === 'ready') resolveReady();
          }
          idx = buf.indexOf('\n\n');
        }
      });
    }
  );
  req.on('error', () => {
    resolveReady();
  });
  req.end();

  return {
    events,
    ready,
    close() {
      try {
        resStream?.destroy();
        req?.destroy();
      } catch {
        // ignore
      }
    },
  };
}

async function waitForMessageDone(port, authHeaders, roomId, msgId, maxWaitMs = 4000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const res = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`,
      headers: authHeaders,
    });
    const found = (res.json?.messages || []).find((m) => m.id === msgId);
    if (found && (found.status === 'completed' || found.status === 'failed')) {
      return found;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

// =============================================================================
// 1. Unit tests: detectNaturalEscalationIntent & routeModelRequest boost
// =============================================================================

test('1. detectNaturalEscalationIntent recognizes diverse CN/EN upgrade phrasing & deep cues without false positives', () => {
  const explicitL4Cases = [
    '/deep 帮我分析这个架构',
    '换更强的模型帮我重新分析一下',
    '换更强一点的模型来回答这个问题',
    '用高级模型思考一下这个并发方案',
    '切到高级模型回答',
    '这个模型回答太浅了，换个厉害的给我分析',
    'please use a stronger model for this design',
    'switch to a more capable model and check edge cases',
    'escalate model to investigate this race condition',
  ];
  for (const text of explicitL4Cases) {
    const res = detectNaturalEscalationIntent(text);
    assert.equal(res.isExplicitUpgradeRequest, true, `Expected explicit upgrade for: "${text}"`);
    assert.ok(['L4', 'L5'].includes(res.targetTier), `Expected L4/L5 targetTier for: "${text}", got ${res.targetTier}`);
  }

  const explicitL5Cases = [
    '/max 帮我彻底推导',
    '用最强模型来解这道题',
    '切换到顶级模型帮我审视架构',
    '帮我用最好的模型认真分析',
    'use the best model for this analysis',
    'upgrade to top-tier model',
  ];
  for (const text of explicitL5Cases) {
    const res = detectNaturalEscalationIntent(text);
    assert.equal(res.isExplicitUpgradeRequest, true, `Expected explicit upgrade for: "${text}"`);
    assert.equal(res.targetTier, 'L5', `Expected L5 targetTier for: "${text}", got ${res.targetTier}`);
  }

  const deepCueOnlyCases = [
    '帮我深度分析一下这个问题',
    '请仔细推演所有边界条件',
    '你认真想想这里有没有死锁风险',
    '做一次架构级权衡对比',
    'please think carefully and deeply analyze the trade-offs',
  ];
  for (const text of deepCueOnlyCases) {
    const res = detectNaturalEscalationIntent(text);
    assert.equal(res.isExplicitUpgradeRequest, false, `Should NOT be explicit upgrade for: "${text}"`);
    assert.equal(res.isDeepReasoningCue, true, `Expected deep reasoning cue for: "${text}"`);
  }

  const negativeCases = [
    '你好',
    '帮我写一个冒泡排序函数',
    '怎么升级 docker 到最新版本',
    '介绍一下深度学习模型的基本原理',
    '数据库模型怎么设计更合理',
    '3D模型加载太慢怎么优化',
    '我想买个更好的路由器',
    '/fast 帮我深度分析一下',
  ];
  for (const text of negativeCases) {
    const res = detectNaturalEscalationIntent(text);
    assert.equal(res.isExplicitUpgradeRequest, false, `False positive explicit upgrade for: "${text}"`);
    if (text.startsWith('/fast')) {
      assert.equal(res.isDeepReasoningCue, false, '/fast should suppress deep reasoning cue');
    }
  }

  // Auto mode routeModelRequest gently boosts explicit natural upgrade phrasing to >= L4 + high/xhigh
  const cb = createCircuitBreaker();
  const autoBoostL4 = routeModelRequest({
    text: '换更强的模型帮我看看这个想法',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GW_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.ok(['L4', 'L5'].includes(autoBoostL4.tier), `Expected L4/L5, got ${autoBoostL4.tier}`);
  assert.ok(['high', 'xhigh'].includes(autoBoostL4.effort), `Expected high/xhigh, got ${autoBoostL4.effort}`);

  const autoBoostL5 = routeModelRequest({
    text: '用最强模型帮我看看这个想法',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GW_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(autoBoostL5.tier, 'L5');
});

// =============================================================================
// 2. Unit tests: getModelTierRank & resolveEscalationTarget (strictly upward!)
// =============================================================================

test('2. getModelTierRank & resolveEscalationTarget strictly escalate upward and respect disabled/breaker/top-tier', () => {
  assert.ok(getModelTierRank('opencode/deepseek-v4.1-flash-free') < getModelTierRank('antigravity/gemini-4-hydrogen'));
  assert.ok(getModelTierRank('antigravity/gemini-4-hydrogen') < getModelTierRank('codex/gpt-5.6-luna'));
  assert.ok(getModelTierRank('codex/gpt-5.6-luna') < getModelTierRank('antigravity/claude-sonnet-5-5'));
  assert.ok(getModelTierRank('antigravity/claude-sonnet-5-5') < getModelTierRank('codex/gpt-6-luna'));
  assert.ok(getModelTierRank('antigravity/gemini-4-hydrogen') < getModelTierRank('antigravity/gemini-4-neon'));
  assert.ok(getModelTierRank('codex/gpt-6-luna') < getModelTierRank('antigravity/claude-opus-5-5'));

  const cb = createCircuitBreaker();
  // hydrogen -> neon when only hydrogen & neon are available
  const r1 = resolveEscalationTarget({
    fromModel: 'antigravity/gemini-4-hydrogen',
    targetTier: 'L4',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: ['antigravity/gemini-4-hydrogen', 'antigravity/gemini-4-neon'],
    availableDshIds: [],
    circuitBreaker: cb,
    liveReady: false,
    gatewayAvailable: true,
  });
  assert.equal(r1.canEscalate, true);
  assert.equal(r1.model, 'antigravity/gemini-4-neon');
  assert.equal(r1.transport, 'gateway');
  assert.equal(r1.isPaidFallback, false);
  assert.ok(getModelTierRank(r1.model) > getModelTierRank('antigravity/gemini-4-hydrogen'));

  // neon when only hydrogen & neon exist -> cannot escalate (no strictly higher model!)
  const rNoHigher = resolveEscalationTarget({
    fromModel: 'antigravity/gemini-4-neon',
    targetTier: 'L5',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: ['antigravity/gemini-4-hydrogen', 'antigravity/gemini-4-neon'],
    availableDshIds: [],
    circuitBreaker: cb,
    liveReady: false,
    gatewayAvailable: true,
  });
  assert.equal(rNoHigher.canEscalate, false);
  assert.equal(rNoHigher.model, '');

  // claude-opus-5-5 is already top-tier -> canEscalate: false even with full catalog
  const rTop = resolveEscalationTarget({
    fromModel: 'antigravity/claude-opus-5-5',
    targetTier: 'L5',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GW_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(rTop.canEscalate, false);

  // Respects disabledIds & circuitBreaker cooldown
  cb.recordFailure('antigravity/claude-opus-5-5', { statusCode: 429, reason: 'rate_limit' });
  const rFiltered = resolveEscalationTarget({
    fromModel: 'antigravity/claude-sonnet-5-5',
    targetTier: 'L4',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GW_MODELS,
    availableDshIds: [],
    disabledIds: ['codex/gpt-6-luna', 'antigravity/gemini-4-carbon'],
    circuitBreaker: cb,
    liveReady: false,
    gatewayAvailable: true,
  });
  assert.equal(rFiltered.canEscalate, true);
  assert.equal(rFiltered.model, 'antigravity/gemini-4-neon');
  assert.equal(rFiltered.isPaidFallback, false);
});

// =============================================================================
// 3. Unit tests: parseModelEscalationDirective & createEscalationPrefixFilter
// =============================================================================

test('3. parseModelEscalationDirective & createEscalationPrefixFilter: zero-latency normal text & zero-leak sentinel suppression', () => {
  // Normal text passes through on the very first chunk
  const normalEmitted = [];
  const f1 = createEscalationPrefixFilter({
    onContent: (full) => normalEmitted.push(full),
  });
  f1.pushChunk('好');
  assert.equal(f1.getState().mode, 'passthrough');
  assert.deepEqual(normalEmitted, ['好']);
  f1.pushChunk('的，马上处理');
  assert.deepEqual(normalEmitted, ['好', '好的，马上处理']);

  // Leading '[' that is NOT sentinel flushes cleanly
  const bracketEmitted = [];
  const f2 = createEscalationPrefixFilter({
    onContent: (full) => bracketEmitted.push(full),
  });
  f2.pushChunk('[');
  assert.equal(bracketEmitted.length, 0);
  f2.pushChunk('1] 第一步');
  assert.equal(f2.getState().mode, 'passthrough');
  assert.deepEqual(bracketEmitted, ['[1] 第一步']);

  // Sentinel split across 1-char chunks: ZERO emitted content
  const sentinelPayload =
    '  [[MODEL_ESCALATE]]{"targetTier":"L5","reason":"需要跨模块分布式状态机严格推演","summary":"已定位到锁竞争"}[[/MODEL_ESCALATE]]';
  const leaked = [];
  let detectedFlag = false;
  const f3 = createEscalationPrefixFilter({
    onContent: (full) => leaked.push(full),
    onSentinelDetected: () => {
      detectedFlag = true;
    },
  });
  for (const ch of sentinelPayload) {
    f3.pushChunk(ch);
  }
  const flushRes = f3.flush();
  assert.equal(leaked.length, 0, `Sentinel leaked into stream: ${JSON.stringify(leaked)}`);
  assert.equal(detectedFlag, true);
  assert.equal(flushRes.suppressed, true);

  // Directive parser handles valid, malformed, and unclosed directives
  const parsed = parseModelEscalationDirective(sentinelPayload);
  assert.equal(parsed.detected, true);
  assert.equal(parsed.targetTier, 'L5');
  assert.equal(parsed.reason, '需要跨模块分布式状态机严格推演');
  assert.equal(parsed.summary, '已定位到锁竞争');
  assert.equal(parsed.strippedContent, '');

  const parsedUnclosed = parseModelEscalationDirective(
    '[[MODEL_ESCALATE]]{"targetTier":"L4","reason":"复杂架构权衡"}'
  );
  assert.equal(parsedUnclosed.detected, true);
  assert.equal(parsedUnclosed.targetTier, 'L4');
  assert.equal(parsedUnclosed.reason, '复杂架构权衡');

  const parsedNormal = parseModelEscalationDirective('这是一个普通回答');
  assert.equal(parsedNormal.detected, false);

  assert.equal(
    stripModelEscalationTags('[[MODEL_ESCALATE]]{"reason":"x"}[[/MODEL_ESCALATE]] 正常正文 [[/MODEL_ESCALATE]]'),
    '正常正文'
  );
});

// =============================================================================
// 4. E2E Mocked Gateway Tests: Auto Self-Escalation, Fixed Boundary, Explicit Upgrade & Room Pinning
// =============================================================================

test('4. E2E Gateway Handoff: Auto self-escalation, strict fixed model boundary, explicit single-turn upgrade, room model-override pin/unpin & allowSelfEscalation', async () => {
  defaultCircuitBreaker.reset();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-escalation-e2e-'));
  const gwRequests = [];
  let nextPrimaryShouldEscalate = false;

  const mockGw = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'GET' && url.pathname === '/model/info') {
      return reply(200, {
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
      return reply(200, {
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
      gwRequests.push(body);
      const sysText = String(body?.messages?.[0]?.content || '');
      const hasProtocol = sysText.includes('[[MODEL_ESCALATE]]');

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (nextPrimaryShouldEscalate && hasProtocol) {
        nextPrimaryShouldEscalate = false;
        // Stream escalation directive in arbitrary split chunks to test zero-leak buffering!
        const pieces = [
          '  [[MOD',
          'EL_ESCAL',
          'ATE]]{"targetTier":"L4",',
          '"reason":"涉及分布式一致性与故障恢复权衡，需高阶模型深入研判",',
          '"summary":"关键约束：三节点集群防脑裂"}[[/MODEL_ESCALATE]]',
        ];
        for (const p of pieces) {
          const chunk = {
            id: 'chatcmpl-esc-1',
            model: body.model,
            choices: [{ index: 0, delta: { content: p }, finish_reason: null }],
          };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        const doneChunk = {
          id: 'chatcmpl-esc-1',
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
        };
        res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }

      const replyText = `由 ${body.model}（effort=${body.reasoning_effort || 'default'}）交付的完整专业回答。`;
      const c1 = {
        id: 'chatcmpl-ans',
        model: body.model,
        choices: [{ index: 0, delta: { content: replyText }, finish_reason: null }],
      };
      const c2 = {
        id: 'chatcmpl-ans',
        model: body.model,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110 },
      };
      res.write(`data: ${JSON.stringify(c1)}\n\n`);
      res.write(`data: ${JSON.stringify(c2)}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    return reply(404, { error: 'not found' });
  });

  await new Promise((r) => mockGw.listen(0, '127.0.0.1', r));
  const gwPort = mockGw.address().port;

  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    DATA_DIR: dir,
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    SESSION_SECRET: 'escalation-test-secret-0123456789abcdef',
    MODEL_GATEWAY_URL: `http://127.0.0.1:${gwPort}`,
    MODEL_GATEWAY_API_KEY: 'sk-test-escalation-gw',
  });
  const { port } = await app.start();
  let sse = null;

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };
    sse = openSseRecorder(port, cookie);
    await sse.ready;

    // -------------------------------------------------------------------------
    // Case A: Auto mode mid-thinking self-escalation
    // -------------------------------------------------------------------------
    nextPrimaryShouldEscalate = true;
    const reqCountBeforeA = gwRequests.length;
    const sseIdxBeforeA = sse.events.length;
    const resA = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '帮我简要说明一下三节点集群如何避免脑裂',
        disableAutoSpawn: true,
      },
    });
    assert.equal(resA.status, 201);
    const msgIdA = resA.json.agentMessages[0].id;
    const doneA = await waitForMessageDone(port, authHeaders, ASSISTANT_ROOM_ID, msgIdA);
    assert.ok(doneA, 'Case A message should settle');
    assert.equal(doneA.status, 'completed');

    const reqsA = gwRequests.slice(reqCountBeforeA);
    assert.equal(reqsA.length, 2, 'Should make exactly 2 gateway calls (primary + 1 handoff)');
    assert.ok(
      String(reqsA[0].messages[0].content).includes('[[MODEL_ESCALATE]]'),
      'Primary Auto call should include self-escalation protocol'
    );
    assert.equal(
      String(reqsA[1].messages[0].content).includes('[模型能力自知与动态升级交接协议]'),
      false,
      'Escalated target model must NOT receive self-escalation protocol (no loops!)'
    );
    assert.ok(
      String(reqsA[1].messages[0].content).includes('[模型升级交接上下文]'),
      'Escalated target model should receive handoff context'
    );
    assert.ok(
      getModelTierRank(reqsA[1].model) > getModelTierRank(reqsA[0].model),
      `Expected strict upward escalation: ${reqsA[0].model} -> ${reqsA[1].model}`
    );

    // Zero sentinel leakage in SSE deltas & final content
    const sseA = sse.events.slice(sseIdxBeforeA);
    const handoffEvtsA = sseA.filter((e) => e.event === 'message_handoff' && e.data?.messageId === msgIdA);
    assert.equal(handoffEvtsA.length, 1, 'Should emit exactly 1 message_handoff SSE event');
    assert.equal(handoffEvtsA[0].data.modelHandoff.trigger, 'self_escalation');
    assert.equal(handoffEvtsA[0].data.modelHandoff.fromModel, reqsA[0].model);
    assert.equal(handoffEvtsA[0].data.modelHandoff.toModel, reqsA[1].model);

    const deltaEvtsA = sseA.filter((e) => e.event === 'message_delta' && e.data?.messageId === msgIdA);
    assert.ok(
      deltaEvtsA.some((e) => e.data?.resetStream === true),
      'Should emit resetStream delta during handoff'
    );
    for (const d of deltaEvtsA) {
      assert.equal(
        String(d.data?.content || '').includes('MODEL_ESCALATE'),
        false,
        `Sentinel leaked into SSE message_delta: ${d.data?.content}`
      );
    }

    assert.equal(doneA.modelUsed, reqsA[1].model);
    assert.ok(doneA.modelHandoff, 'Expected modelHandoff exposed on formatted message');
    assert.equal(doneA.modelHandoff.stage, 'completed');
    assert.equal(doneA.modelHandoff.trigger, 'self_escalation');
    assert.equal(doneA.modelHandoff.fromModel, reqsA[0].model);
    assert.equal(doneA.modelHandoff.toModel, reqsA[1].model);
    assert.ok(doneA.modelSwitches.length >= 1);
    assert.ok(doneA.traces.some((t) => t.tool === 'model_handoff'));
    assert.equal(doneA.content.includes('MODEL_ESCALATE'), false);

    // -------------------------------------------------------------------------
    // Case B: Fixed model mode (no explicit upgrade request) -> STRICTLY locked!
    // -------------------------------------------------------------------------
    const patchChiefFixed = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/chief',
      headers: authHeaders,
      body: {
        defaultModel: 'antigravity/gemini-4-hydrogen',
        autoModel: false,
        allowSelfEscalation: false,
      },
    });
    assert.equal(patchChiefFixed.status, 200);
    assert.equal(patchChiefFixed.json.role.autoModel, false);
    assert.equal(patchChiefFixed.json.role.allowSelfEscalation, false);

    const reqCountBeforeB = gwRequests.length;
    const sseIdxBeforeB = sse.events.length;
    const resB = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '帮我深度分析一下家庭网络双活网关的架构级权衡',
        disableAutoSpawn: true,
      },
    });
    assert.equal(resB.status, 201);
    const msgIdB = resB.json.agentMessages[0].id;
    const doneB = await waitForMessageDone(port, authHeaders, ASSISTANT_ROOM_ID, msgIdB);
    assert.ok(doneB);
    assert.equal(doneB.status, 'completed');
    assert.equal(doneB.modelUsed, 'antigravity/gemini-4-hydrogen');
    assert.equal(doneB.autoModelSelected, false);
    assert.equal(doneB.modelHandoff, null);

    const reqsB = gwRequests.slice(reqCountBeforeB);
    assert.equal(reqsB.length, 1);
    assert.equal(reqsB[0].model, 'antigravity/gemini-4-hydrogen');
    assert.equal(
      String(reqsB[0].messages[0].content).includes('[[MODEL_ESCALATE]]'),
      false,
      'Fixed model mode with allowSelfEscalation=false must NOT inject self-escalation protocol'
    );
    const handoffEvtsB = sse.events
      .slice(sseIdxBeforeB)
      .filter((e) => e.event === 'message_handoff' && e.data?.messageId === msgIdB);
    assert.equal(handoffEvtsB.length, 0);

    // -------------------------------------------------------------------------
    // Case C: Fixed model mode + explicit natural upgrade request -> single-turn handoff, next turn stays fixed!
    // -------------------------------------------------------------------------
    const reqCountBeforeC = gwRequests.length;
    const sseIdxBeforeC = sse.events.length;
    const resC = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '换个更强的模型帮我深度分析一下 Raft 脑裂问题',
        disableAutoSpawn: true,
      },
    });
    assert.equal(resC.status, 201);
    const msgIdC = resC.json.agentMessages[0].id;
    const doneC = await waitForMessageDone(port, authHeaders, ASSISTANT_ROOM_ID, msgIdC);
    assert.ok(doneC);
    assert.equal(doneC.status, 'completed');
    assert.notEqual(doneC.modelUsed, 'antigravity/gemini-4-hydrogen');
    assert.ok(getModelTierRank(doneC.modelUsed) > getModelTierRank('antigravity/gemini-4-hydrogen'));
    assert.ok(doneC.modelHandoff);
    assert.equal(doneC.modelHandoff.trigger, 'explicit_request');
    assert.equal(doneC.modelHandoff.stage, 'completed');
    assert.equal(doneC.modelHandoff.fromModel, 'antigravity/gemini-4-hydrogen');
    assert.equal(doneC.modelHandoff.toModel, doneC.modelUsed);

    const handoffEvtsC = sse.events
      .slice(sseIdxBeforeC)
      .filter((e) => e.event === 'message_handoff' && e.data?.messageId === msgIdC);
    assert.equal(handoffEvtsC.length, 1);
    assert.equal(handoffEvtsC[0].data.modelHandoff.trigger, 'explicit_request');

    const reqsC = gwRequests.slice(reqCountBeforeC);
    assert.equal(reqsC.length, 1);
    assert.equal(reqsC[0].model, doneC.modelUsed);

    // Follow-up turn without upgrade request MUST stay on fixed gemini-4-hydrogen!
    const resC2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '再给我举一个简短例子',
        disableAutoSpawn: true,
      },
    });
    assert.equal(resC2.status, 201);
    const doneC2 = await waitForMessageDone(
      port,
      authHeaders,
      ASSISTANT_ROOM_ID,
      resC2.json.agentMessages[0].id
    );
    assert.equal(doneC2.status, 'completed');
    assert.equal(doneC2.modelUsed, 'antigravity/gemini-4-hydrogen');
    assert.equal(doneC2.modelHandoff, null);

    // -------------------------------------------------------------------------
    // Case D: Room PATCH /rooms/:roomId/model-override pin & unpin on Assistant room
    // -------------------------------------------------------------------------
    // Restore chief to autoModel=true first
    const restoreChief = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/chief',
      headers: authHeaders,
      body: { defaultModel: 'dsh-auto', autoModel: true, allowSelfEscalation: false },
    });
    assert.equal(restoreChief.status, 200);
    assert.equal(restoreChief.json.role.autoModel, true);

    // Pin room to antigravity/gemini-4-hydrogen
    const pinRes = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/model-override`,
      headers: authHeaders,
      body: { modelOverride: 'antigravity/gemini-4-hydrogen' },
    });
    assert.equal(pinRes.status, 200);
    assert.equal(pinRes.json.ok, true);
    assert.equal(pinRes.json.room.modelOverride, 'antigravity/gemini-4-hydrogen');

    const reqCountBeforePin = gwRequests.length;
    const msgPinned = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '请帮我设计一个移动端内容收集页面，支持搜索、筛选、收藏和新增弹窗',
        disableAutoSpawn: true,
      },
    });
    assert.equal(msgPinned.status, 201);
    const donePinned = await waitForMessageDone(
      port,
      authHeaders,
      ASSISTANT_ROOM_ID,
      msgPinned.json.agentMessages[0].id
    );
    assert.equal(donePinned.status, 'completed');
    assert.equal(donePinned.modelUsed, 'antigravity/gemini-4-hydrogen');
    assert.equal(donePinned.autoModelSelected, false);
    assert.equal(
      String(gwRequests[reqCountBeforePin].messages[0].content).includes('[[MODEL_ESCALATE]]'),
      false,
      'Room-pinned fixed model should not inject self-escalation protocol'
    );

    // Unpin room model override -> Auto routing resumes!
    const unpinRes = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/model-override`,
      headers: authHeaders,
      body: { modelOverride: '' },
    });
    assert.equal(unpinRes.status, 200);
    assert.equal(unpinRes.json.room.modelOverride, '');

    const msgUnpinned = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增',
        disableAutoSpawn: true,
      },
    });
    assert.equal(msgUnpinned.status, 201);
    const doneUnpinned = await waitForMessageDone(
      port,
      authHeaders,
      ASSISTANT_ROOM_ID,
      msgUnpinned.json.agentMessages[0].id
    );
    assert.equal(doneUnpinned.status, 'completed');
    assert.equal(doneUnpinned.autoModelSelected, true);
    assert.notEqual(doneUnpinned.modelUsed, 'antigravity/gemini-4-hydrogen');

    // -------------------------------------------------------------------------
    // Case E: allowSelfEscalation opt-in works on fixed-model role
    // -------------------------------------------------------------------------
    const optInRes = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/chief',
      headers: authHeaders,
      body: {
        defaultModel: 'antigravity/gemini-4-hydrogen',
        autoModel: false,
        allowSelfEscalation: true,
      },
    });
    assert.equal(optInRes.status, 200);
    assert.equal(optInRes.json.role.allowSelfEscalation, true);

    nextPrimaryShouldEscalate = true;
    const reqCountBeforeE = gwRequests.length;
    const resE = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '请帮我推导分布式一致性协议的安全性证明',
        disableAutoSpawn: true,
      },
    });
    assert.equal(resE.status, 201);
    const doneE = await waitForMessageDone(
      port,
      authHeaders,
      ASSISTANT_ROOM_ID,
      resE.json.agentMessages[0].id
    );
    assert.equal(doneE.status, 'completed');
    const reqsE = gwRequests.slice(reqCountBeforeE);
    assert.equal(reqsE.length, 2);
    assert.equal(reqsE[0].model, 'antigravity/gemini-4-hydrogen');
    assert.ok(getModelTierRank(reqsE[1].model) > getModelTierRank('antigravity/gemini-4-hydrogen'));
    assert.equal(doneE.modelHandoff?.trigger, 'self_escalation');
    assert.equal(doneE.modelHandoff?.stage, 'completed');
  } finally {
    sse?.close();
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    await app.stop();
    await new Promise((r) => mockGw.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
