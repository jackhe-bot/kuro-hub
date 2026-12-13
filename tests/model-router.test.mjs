import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import {
  DEFAULT_ROUTING_PRESET,
  MODEL_CAPABILITIES,
  PRESET_META,
  ROUTING_PRESETS,
  buildRoutingStatusSnapshot,
  clampEffortToModel,
  computeReasoningEffort,
  createCircuitBreaker,
  defaultCircuitBreaker,
  evaluatePoolStates,
  isAcpFullToolModel,
  parseInlineRoutingDirective,
  routeModelRequest,
  scorePromptComplexity,
} from '../server/lib/model-router.mjs';
import { createApp } from '../server/index.mjs';
import { ASSISTANT_ROOM_ID, cleanupAgentChatTimers } from '../server/routes/agent-chat.mjs';

const FULL_GATEWAY_MODELS = [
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
  'opencode/mimo-v2.6-flash-free',
  'opencode/hy4-flash-free',
  'opencode/nemotron-3.5-lightning-free',
  'opencode/flint-40b-free',
  'opencode/nemotron-3.5-super-vl-free',
  'opencode/seaglass-alpha-free',
  'opencode/tidepool-alpha-free',
  'opencode/tinsel-alpha-free',
  'opencode/iceman-free',
  'antigravity/gemini-4-neon',
];

const REAL_HOST12_QUOTA = {
  ok: true,
  updated: '2026-12-05T10:00:00Z',
  google: {
    status: 'ok',
    data: {
      groups: [
        {
          name: 'Gemini',
          five_hour: { remaining_pct: 96.4 },
          weekly: { remaining_pct: 28.8 },
        },
        {
          name: 'Claude & GPT',
          five_hour: { remaining_pct: 100 },
          weekly: { remaining_pct: 100 },
        },
      ],
    },
  },
  gpt: {
    status: 'ok',
    data: {
      plan: 'pro',
      credits: 15693.21,
      windows: [{ group: 'GPT', remaining_pct: 80, seconds: 2592000 }],
    },
  },
  deepseek: {
    status: 'ok',
    data: {
      available: true,
      balances: [{ currency: 'CNY', total_balance: '2.02' }],
    },
  },
};

const ALL_NORMAL_QUOTA = {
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

test('1. Constants & model capability registry cover all 4 pools', () => {
  assert.equal(DEFAULT_ROUTING_PRESET, 'balanced');
  assert.deepEqual([...ROUTING_PRESETS], ['balanced', 'speed', 'free_first']);
  assert.equal(PRESET_META.length, 3);
  assert.ok(MODEL_CAPABILITIES['opencode/deepseek-v4.1-flash-free']);
  assert.ok(MODEL_CAPABILITIES['opencode/nemotron-3.5-super-vl-free'].vision);
  assert.deepEqual([...MODEL_CAPABILITIES['codex/gpt-5.6-luna'].efforts], ['none', 'low', 'medium', 'high']);
  assert.deepEqual([...MODEL_CAPABILITIES['codex/gpt-6-luna'].efforts], ['none', 'low', 'medium', 'high', 'xhigh']);
  assert.deepEqual([...MODEL_CAPABILITIES['antigravity/claude-sonnet-5-5'].efforts], ['low', 'medium', 'high']);
  assert.equal(MODEL_CAPABILITIES['deepseek-flash'].isPaidFallback, true);
  assert.equal(MODEL_CAPABILITIES['deepseek-v4-pro'].isPaidFallback, true);
});

test('2. L0 greeting in balanced preset routes to codex/gpt-5.6-luna with none/low effort', () => {
  const cb = createCircuitBreaker();
  const res = routeModelRequest({
    text: '你好',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(res.tier, 'L0');
  assert.equal(res.legacyTier, 'fast');
  assert.equal(res.intent, 'chat_quick');
  assert.equal(res.model, 'codex/gpt-5.6-luna');
  assert.ok(['none', 'low'].includes(res.effort));
  assert.equal(res.transport, 'gateway');
  assert.equal(res.isPaidFallback, false);
  assert.equal(res.routingBadge, '✦ L0 极速');
});

test('3. L1 lightweight command routes to codex/gpt-5.6-luna + low effort', () => {
  const cb = createCircuitBreaker();
  const res = routeModelRequest({
    text: '写个 Docker 查看容器实时日志的命令',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(res.tier, 'L1');
  assert.equal(res.legacyTier, 'fast');
  assert.equal(res.model, 'codex/gpt-5.6-luna');
  assert.equal(res.effort, 'low');
  assert.equal(res.isPaidFallback, false);
});

test('4. L3 concise mobile HTML app prompt scores >= 48 (L3) and routes to claude-sonnet-5-5 + medium', () => {
  const cb = createCircuitBreaker();
  const prompt = '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增';
  const res = routeModelRequest({
    text: prompt,
    roleId: 'chief',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.ok(res.score >= 48, `Expected score >= 48, got ${res.score}`);
  assert.equal(res.tier, 'L3');
  assert.equal(res.intent, 'coding_ui');
  assert.equal(res.model, 'antigravity/claude-sonnet-5-5');
  assert.equal(res.effort, 'medium');
  assert.equal(res.pool, 'antigravity_claude');
  assert.equal(res.routingBadge, '✦ L3 编码');
  assert.equal(res.isPaidFallback, false);
});

test('5. L3 concise mobile HTML app prompt falls back to codex/gpt-6-luna + medium when Claude is unavailable', () => {
  const cb = createCircuitBreaker();
  const gwWithoutClaude = FULL_GATEWAY_MODELS.filter((id) => !id.includes('claude'));
  const res = routeModelRequest({
    text: '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增',
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: gwWithoutClaude,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(res.tier, 'L3');
  assert.equal(res.model, 'codex/gpt-6-luna');
  assert.equal(res.effort, 'medium');
  assert.equal(res.pool, 'codex');
});

test('6. L4 deep architecture prompt routes to claude-opus-5-5 + high', () => {
  const cb = createCircuitBreaker();
  const res = routeModelRequest({
    text: '请深入分析并设计一套多池配额感知 LLM 自动路由系统架构，包含状态机、熔断降级方案、多方案对比权衡，分步骤给出完整详细设计文档与边界条件',
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.ok(['L4', 'L5'].includes(res.tier), `Expected L4/L5, got ${res.tier} (${res.score})`);
  assert.equal(res.legacyTier, 'deep');
  assert.equal(res.intent, 'architecture');
  assert.equal(res.model, 'antigravity/claude-opus-5-5');
  assert.equal(res.effort, 'high');
});

test('7. L4 deep debug/ops prompt routes to codex/gpt-6-luna + high/xhigh', () => {
  const cb = createCircuitBreaker();
  const res = routeModelRequest({
    text: '请彻底排查这个高负载服务的内存泄漏与死锁崩溃根因，结合以下堆栈给出严格边界条件修复与回归定位方案：\n```js\nasync function lock() { await mutex.acquire(); }\n```\n```text\nError: deadlock timeout 504\n    at Pool.acquire (pool.js:42:11)\n```',
    roleId: 'developer',
    historyTokens: 0,
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(res.tier, 'L4', `Expected L4, got ${res.tier} (${res.score})`);
  assert.equal(res.intent, 'debug_ops');
  assert.equal(res.model, 'codex/gpt-6-luna');
  assert.ok(['high', 'xhigh'].includes(res.effort));
});

test('8. L5 ultra-long context (>60k historyTokens) prefers gemini-4-carbon when Gemini is NORMAL', () => {
  const cb = createCircuitBreaker();
  const res = routeModelRequest({
    text: '请彻底重构跨模块分布式状态机架构并做安全审计与算法复杂度数学证明，列出全部边界条件：\n```ts\nexport class StateMachine {}\n```\n```sql\nSELECT * FROM jobs;\n```',
    roleId: 'developer',
    historyTokens: 68000,
    preset: 'balanced',
    quotaSummary: ALL_NORMAL_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(res.tier, 'L5');
  assert.equal(res.model, 'antigravity/gemini-4-carbon');
  assert.equal(res.effort, 'high'); // xhigh clamped to high for gemini-4-carbon
});

test('9. Background auxiliary task always routes to OpenCode free pool', () => {
  const cb = createCircuitBreaker();
  const res = routeModelRequest({
    text: '为这段对话生成一个简短标题',
    taskType: 'background',
    preset: 'balanced',
    quotaSummary: ALL_NORMAL_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(res.intent, 'background_aux');
  assert.equal(res.pool, 'opencode_free');
  assert.equal(res.transport, 'dsh_acp');
  assert.match(res.model, /^opencode\/.*free$/);
  assert.equal(res.routingBadge, '✦ 免费');
});

test('10. Quota waterline shift: Gemini 28.8% (CONSERVE) shifts L2 writing away from Gemini, but keeps Gemini for images', () => {
  const cb = createCircuitBreaker();
  const pools = evaluatePoolStates({
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(pools.antigravity_gemini.state, 'CONSERVE');
  assert.equal(pools.antigravity_claude.state, 'NORMAL');
  assert.equal(pools.codex.state, 'NORMAL');
  assert.equal(pools.deepseek_paid.state, 'STANDBY');

  // Text-only L2 writing prompt: shifts away from Gemini (CONSERVE) to Codex/Claude
  const writingPrompt =
    '帮我撰写一份详尽的 Q3 产品季度复盘总结报告，包含核心指标、问题反思、用户反馈和下季度改进规划';
  const textRes = routeModelRequest({
    text: writingPrompt,
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(textRes.tier, 'L2');
  assert.equal(textRes.intent, 'writing_vision');
  assert.notEqual(textRes.pool, 'antigravity_gemini');
  assert.ok(['codex', 'antigravity_claude'].includes(textRes.pool));
  assert.match(textRes.tierReason, /Gemini/);

  // Same prompt when Gemini is NORMAL -> uses Gemini Neon
  const normalRes = routeModelRequest({
    text: writingPrompt,
    preset: 'balanced',
    quotaSummary: ALL_NORMAL_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(normalRes.model, 'antigravity/gemini-4-neon');

  // With image attachment -> STILL keeps Gemini even at CONSERVE 28.8%!
  const visionRes = routeModelRequest({
    text: '请帮我分析这张页面截图的排版与交互问题',
    hasImages: true,
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(visionRes.pool, 'antigravity_gemini');
  assert.match(visionRes.model, /^antigravity\/gemini-4-/);
});

test('11. free_first preset routes L0/L1/L2 to OpenCode free (dsh_acp) and L3+ to subscriptions (gateway)', () => {
  const cb = createCircuitBreaker();
  const l0 = routeModelRequest({
    text: '你好',
    preset: 'free_first',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(l0.pool, 'opencode_free');
  assert.equal(l0.transport, 'dsh_acp');
  assert.equal(l0.routingBadge, '✦ 免费');

  const l2 = routeModelRequest({
    text: '写一个 Python 合并多个 CSV 文件并按时间戳去重排序的脚本',
    preset: 'free_first',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(l2.tier, 'L2');
  assert.equal(l2.pool, 'opencode_free');
  assert.equal(l2.transport, 'dsh_acp');

  const l2Img = routeModelRequest({
    text: '帮我识别这张图里的表格内容并总结要点',
    hasImages: true,
    preset: 'free_first',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(l2Img.model, 'opencode/nemotron-3.5-super-vl-free');
  assert.equal(l2Img.transport, 'dsh_acp');

  const l3 = routeModelRequest({
    text: '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增',
    preset: 'free_first',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(l3.tier, 'L3');
  assert.equal(l3.pool, 'antigravity_claude');
  assert.equal(l3.transport, 'gateway');
});

test('12. speed preset never puts non-streaming OpenCode ahead of gateway streaming models for foreground chat', () => {
  const cb = createCircuitBreaker();
  // Even if Codex is disabled, speed preset picks another gateway streaming model, NOT OpenCode
  const disabledCodex = ['codex/gpt-5.6-luna', 'codex/gpt-6-luna'];
  const res = routeModelRequest({
    text: '你好',
    preset: 'speed',
    quotaSummary: ALL_NORMAL_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    disabledIds: disabledCodex,
    circuitBreaker: cb,
  });
  assert.equal(res.transport, 'gateway');
  assert.notEqual(res.pool, 'opencode_free');
  assert.equal(res.isPaidFallback, false);
});

test('13. Inline routing directives (/free, /fast, /deep, /max) parse, strip prefix, and override tier/pool', () => {
  assert.deepEqual(parseInlineRoutingDirective('/FREE 帮我写一句文案'), {
    directive: 'free',
    strippedText: '帮我写一句文案',
  });
  assert.deepEqual(parseInlineRoutingDirective('普通消息'), {
    directive: '',
    strippedText: '普通消息',
  });

  const cb = createCircuitBreaker();
  const rFree = routeModelRequest({
    text: '/free 帮我写一段简单介绍',
    preset: 'speed',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(rFree.directive, 'free');
  assert.equal(rFree.strippedText, '帮我写一段简单介绍');
  assert.equal(rFree.pool, 'opencode_free');
  assert.equal(rFree.transport, 'dsh_acp');

  const rFast = routeModelRequest({
    text: '/fast 请深入分析并设计一套完整的分布式架构方案与权衡',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(rFast.directive, 'fast');
  assert.ok(['L0', 'L1'].includes(rFast.tier));
  assert.equal(rFast.model, 'codex/gpt-5.6-luna');
  assert.ok(['none', 'low'].includes(rFast.effort));

  const rDeep = routeModelRequest({
    text: '/deep 你好，帮我看看这个想法',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(rDeep.directive, 'deep');
  assert.equal(rDeep.tier, 'L4');
  assert.equal(rDeep.model, 'antigravity/claude-opus-5-5');
  assert.equal(rDeep.effort, 'high');

  const rMax = routeModelRequest({
    text: '/max 优化这段逻辑',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: ['codex/gpt-6-luna', 'antigravity/gemini-4-neon'],
    availableDshIds: [],
    circuitBreaker: cb,
  });
  assert.equal(rMax.directive, 'max');
  assert.equal(rMax.tier, 'L5');
  assert.equal(rMax.model, 'codex/gpt-6-luna');
  assert.equal(rMax.effort, 'xhigh');
});

test('14. Multi-turn hysteresis keeps short follow-ups at >= prevTier - 1 and resets on topic switch', () => {
  const prevL3 = { tier: 'L3', intent: 'coding_ui', pool: 'antigravity_claude' };
  const followUp = scorePromptComplexity({
    text: '颜色再调浅一点，加上导出按钮',
    previousTurnMeta: prevL3,
  });
  assert.ok(followUp.tierIndex >= 2, `Expected >= L2, got ${followUp.tier}`);
  assert.equal(followUp.stickyFrom, 'L3');
  assert.equal(followUp.intent, 'coding_ui');

  const prevL4 = { tier: 'L4', intent: 'architecture', pool: 'antigravity_claude' };
  const followUpL4 = scorePromptComplexity({
    text: '继续优化一下这里',
    previousTurnMeta: prevL4,
  });
  assert.equal(followUpL4.tier, 'L3');
  assert.equal(followUpL4.stickyFrom, 'L4');

  const reset = scorePromptComplexity({
    text: '换个话题，你好',
    previousTurnMeta: prevL4,
  });
  assert.equal(reset.tier, 'L0');
  assert.equal(reset.stickyFrom, '');
});

test('15. Disabled model IDs are strictly excluded from primary and fallbackChain', () => {
  const cb = createCircuitBreaker();
  const disabled = ['antigravity/claude-sonnet-5-5', 'codex/gpt-6-luna'];
  const res = routeModelRequest({
    text: '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    disabledIds: disabled,
    circuitBreaker: cb,
  });
  assert.ok(!disabled.includes(res.model));
  for (const item of res.fallbackChain) {
    assert.ok(!disabled.includes(item.model), `Disabled model leaked into fallbackChain: ${item.model}`);
  }
});

test('16. Circuit breaker cools down 180s on 429, 90s on 2x 5xx, and shifts primary to next healthy pool', () => {
  const cb = createCircuitBreaker();
  const t0 = 1_700_000_000_000;

  // Single 500 does not trip cooldown yet
  cb.recordFailure('codex/gpt-6-luna', { statusCode: 500, reason: 'Internal Server Error', nowMs: t0 });
  assert.equal(cb.isCoolingDown('codex/gpt-6-luna', t0 + 1000).cooling, false);

  // 2nd consecutive 500 trips 90s cooldown
  cb.recordFailure('codex/gpt-6-luna', { statusCode: 502, reason: 'Bad Gateway', nowMs: t0 + 2000 });
  const c5xx = cb.isCoolingDown('codex/gpt-6-luna', t0 + 3000);
  assert.equal(c5xx.cooling, true);
  assert.ok(c5xx.remainingSec >= 85 && c5xx.remainingSec <= 90);
  assert.equal(cb.isCoolingDown('codex/gpt-6-luna', t0 + 93_000).cooling, false);

  // Single 429 immediately trips 180s cooldown and shifts L3 away from claude-sonnet-5-5
  cb.recordFailure('antigravity/claude-sonnet-5-5', { statusCode: 429, reason: 'rate_limit', nowMs: t0 });
  const c429 = cb.isCoolingDown('antigravity/claude-sonnet-5-5', t0 + 1000);
  assert.equal(c429.cooling, true);
  assert.ok(c429.remainingSec >= 175 && c429.remainingSec <= 180);

  const shifted = routeModelRequest({
    text: '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    nowMs: t0 + 1000,
  });
  // claude-sonnet-5-5 is cooling; gpt-6-luna is NOT cooling at t0+1000 (502 was at t0+2000) -> shifts to codex/gpt-6-luna
  assert.equal(shifted.model, 'codex/gpt-6-luna');

  // recordSuccess clears state
  cb.recordSuccess('antigravity/claude-sonnet-5-5');
  assert.equal(cb.isCoolingDown('antigravity/claude-sonnet-5-5', t0 + 1000).cooling, false);
});

test('17. Strict Paid API protection: DeepSeek is NEVER primary while any non-paid pool is healthy, and activates with ⚡ 熔断兜底 when all non-paid pools fail', () => {
  const cb = createCircuitBreaker();
  const t0 = 1_700_000_000_000;

  // Normal case: DeepSeek only at the very end of fallbackChain
  const normal = routeModelRequest({
    text: '你好',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    nowMs: t0,
  });
  assert.equal(normal.isPaidFallback, false);
  const lastInChain = normal.fallbackChain[normal.fallbackChain.length - 1];
  assert.equal(lastInChain.isPaidFallback, true);
  assert.equal(lastInChain.pool, 'deepseek_paid');

  // Exhaust all subscription pools + cool down all OpenCode free models -> falls back to DeepSeek paid API
  const exhaustedQuota = {
    google: {
      groups: [
        { name: 'Gemini', fiveHour: { remainingPct: 2 }, weekly: { remainingPct: 1 } },
        { name: 'Claude & GPT', fiveHour: { remainingPct: 0 }, weekly: { remainingPct: 0 } },
      ],
    },
    gpt: { windows: [{ remainingPercent: 1 }] },
    deepseek: { isAvailable: true, balanceInfos: [{ currency: 'CNY', totalBalance: '2.02' }] },
  };
  const res = routeModelRequest({
    text: '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增',
    preset: 'balanced',
    quotaSummary: exhaustedQuota,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: [], // no OpenCode free available
    circuitBreaker: cb,
    liveReady: false,
    nowMs: t0,
  });
  assert.equal(res.model, 'deepseek-v4-pro');
  assert.equal(res.pool, 'deepseek_paid');
  assert.equal(res.isPaidFallback, true);
  assert.equal(res.routingBadge, '⚡ 熔断兜底');
});

test('18. Orthogonal reasoning effort clamping across all model families & CONSERVE cap', () => {
  // xhigh stays xhigh on codex/gpt-6-luna & gemini-4-neon, clamps to high on claude-opus-5-5 & gemini-4-carbon
  assert.equal(clampEffortToModel('xhigh', 'codex/gpt-6-luna'), 'xhigh');
  assert.equal(clampEffortToModel('xhigh', 'antigravity/gemini-4-neon'), 'xhigh');
  assert.equal(clampEffortToModel('xhigh', 'antigravity/claude-opus-5-5'), 'high');
  assert.equal(clampEffortToModel('xhigh', 'antigravity/gemini-4-carbon'), 'high');

  // none stays none on codex/gpt-5.6-luna, clamps to low on gemini-4-hydrogen & claude-sonnet-5-5, '' on opencode/deepseek
  assert.equal(clampEffortToModel('none', 'codex/gpt-5.6-luna'), 'none');
  assert.equal(clampEffortToModel('none', 'antigravity/gemini-4-hydrogen'), 'low');
  assert.equal(clampEffortToModel('none', 'antigravity/claude-sonnet-5-5'), 'low');
  assert.equal(clampEffortToModel('high', 'opencode/flint-40b-free'), '');
  assert.equal(clampEffortToModel('high', 'deepseek-v4-pro'), '');

  // Prompt boost modifier (+1) & CONSERVE cap at medium for L3
  assert.equal(
    computeReasoningEffort({
      tier: 'L3',
      intent: 'coding_ui',
      text: '请逐步推导边界条件',
      poolState: 'NORMAL',
      modelId: 'codex/gpt-6-luna',
    }),
    'high'
  );
  assert.equal(
    computeReasoningEffort({
      tier: 'L3',
      intent: 'coding_ui',
      text: '请逐步推导边界条件',
      poolState: 'CONSERVE',
      modelId: 'antigravity/gemini-4-neon',
    }),
    'medium'
  );

  // Explicit pinned roleThoughtLevel is honored (clamped)
  assert.equal(
    computeReasoningEffort({
      tier: 'L0',
      intent: 'chat_quick',
      text: '你好',
      modelId: 'antigravity/claude-sonnet-5-5',
      roleThoughtLevel: 'xhigh',
    }),
    'high'
  );
});

test('19. buildRoutingStatusSnapshot returns complete pools & tierPreview for UI', () => {
  const cb = createCircuitBreaker();
  const snap = buildRoutingStatusSnapshot({
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
  });
  assert.equal(snap.preset, 'balanced');
  assert.equal(snap.presets.length, 3);
  assert.equal(snap.pools.length, 5);
  const geminiPool = snap.pools.find((p) => p.id === 'antigravity_gemini');
  const claudePool = snap.pools.find((p) => p.id === 'antigravity_claude');
  assert.equal(geminiPool.state, 'CONSERVE');
  assert.equal(geminiPool.weeklyPct, 28.8);
  assert.equal(claudePool.state, 'NORMAL');
  assert.equal(claudePool.weeklyPct, 100);
  assert.equal(snap.tierPreview.length, 7);
  assert.equal(snap.tierPreview[0].tier, 'background');
  assert.equal(snap.tierPreview[0].pool, 'opencode_free');
  const l3Prev = snap.tierPreview.find((t) => t.tier === 'L3');
  assert.equal(l3Prev.model, 'antigravity/claude-sonnet-5-5');
  assert.equal(l3Prev.effort, 'medium');
});

// Helper for HTTP E2E integration tests
function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // Non-JSON response
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function loginSession(port) {
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username: 'admin', password: 'test-password-123' },
  });
  assert.equal(res.status, 200);
  return (res.headers['set-cookie'] || [])[0].split(';')[0];
}

test('20. E2E Backend Integration: autoRoutingPreset config, routingStatus in bootstrap & usage, /free DSH transport, gateway effort & 429 automatic failover', async () => {
  defaultCircuitBreaker.reset();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-model-router-e2e-'));
  const gwRequests = [];
  const dshTasks = [];
  let failClaudeOnce = true;

  // Mock LiteLLM Gateway (:4400)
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
          { model_name: 'codex/gpt-5.6-luna', model_info: { id: 'gw-1' }, litellm_params: { model: 'codex/gpt-5.6-luna' } },
          { model_name: 'codex/gpt-6-luna', model_info: { id: 'gw-2' }, litellm_params: { model: 'codex/gpt-6-luna' } },
          { model_name: 'antigravity/claude-sonnet-5-5', model_info: { id: 'gw-3' }, litellm_params: { model: 'antigravity/claude-sonnet-5-5' } },
          { model_name: 'antigravity/claude-opus-5-5', model_info: { id: 'gw-4' }, litellm_params: { model: 'antigravity/claude-opus-5-5' } },
          { model_name: 'antigravity/gemini-4-neon', model_info: { id: 'gw-5' }, litellm_params: { model: 'antigravity/gemini-4-neon' } },
          { model_name: 'deepseek-flash', model_info: { id: 'gw-6' }, litellm_params: { model: 'deepseek-flash' } },
          { model_name: 'deepseek-v4-pro', model_info: { id: 'gw-7' }, litellm_params: { model: 'deepseek-v4-pro' } },
        ],
      });
    }
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      return reply(200, {
        data: [
          { id: 'codex/gpt-5.6-luna' },
          { id: 'codex/gpt-6-luna' },
          { id: 'antigravity/claude-sonnet-5-5' },
          { id: 'antigravity/claude-opus-5-5' },
          { id: 'antigravity/gemini-4-neon' },
          { id: 'deepseek-flash' },
          { id: 'deepseek-v4-pro' },
        ],
      });
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      gwRequests.push(body);
      if (body.model === 'antigravity/claude-sonnet-5-5' && failClaudeOnce) {
        failClaudeOnce = false;
        return reply(429, { error: { message: 'rate_limit_exceeded on claude-sonnet-5-5' } });
      }
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunk = {
          id: 'chatcmpl-1',
          model: body.model,
          choices: [{ delta: { content: `来自 ${body.model} 的流式回复（effort=${body.reasoning_effort || 'default'}）` }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      return reply(200, {
        model: body.model,
        choices: [{ message: { content: `OK from ${body.model}` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      });
    }
    return reply(404, { error: 'not found' });
  });

  // Mock DSH 12
  let dshSeq = 0;
  const mockDsh = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'POST' && url.pathname === '/v1/tasks/desk') {
      if (body.op === 'plan-models') {
        return reply(200, {
          goalLimit: 6000,
          options: [
            { id: 'opencode/deepseek-v4.1-flash-free', provider: 'opencode', available: true, efforts: [] },
            { id: 'opencode/flint-40b-free', provider: 'opencode', available: true, efforts: [] },
            // Simulate DSH reporting efforts: [] on antigravity/* to verify gateway keeps router effort!
            { id: 'antigravity/claude-sonnet-5-5', provider: 'antigravity', available: true, efforts: [] },
            { id: 'antigravity/gemini-4-neon', provider: 'antigravity', available: true, efforts: [] },
          ],
        });
      }
      if (body.op === 'profiles-list') return reply(200, []);
      return reply(200, { ok: true, pending: 0, tasks: [], chats: [] });
    }
    if (req.method === 'POST' && url.pathname === '/v1/tasks') {
      dshSeq += 1;
      dshTasks.push(body);
      return reply(200, { id: `t-opencode-${dshSeq}`, status: 'queued' });
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+$/.test(url.pathname)) {
      return reply(200, { id: url.pathname.split('/').pop(), status: 'completed', result: { answer: 'Free pool OK' } });
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/(events|artifacts)$/.test(url.pathname)) {
      return reply(200, []);
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/usage$/.test(url.pathname)) {
      return reply(200, { totalTokens: 30 });
    }
    return reply(404, { error: 'not found' });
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
    ADMIN_PASSWORD: 'test-password-123',
    SESSION_SECRET: 'router-test-secret-0123456789abcdef',
    MODEL_GATEWAY_URL: `http://127.0.0.1:${gwPort}`,
    MODEL_GATEWAY_API_KEY: 'sk-test-router-gw',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) Configure live DSH + autoRoutingPreset
    const badPreset = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: { autoRoutingPreset: 'invalid-preset' },
    });
    assert.equal(badPreset.status, 400);

    const cfgRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: {
        url: `http://127.0.0.1:${dshPort}`,
        apiToken: 'dsh-router-token',
        executionMode: 'dsh_acp',
        autoRoutingPreset: 'balanced',
      },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json.config.autoRoutingPreset, 'balanced');

    // 2) Verify /bootstrap & /usage expose routingStatus
    const bootRes = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(bootRes.status, 200);
    assert.equal(bootRes.json.config.autoRoutingPreset, 'balanced');
    assert.ok(bootRes.json.routingStatus);
    assert.equal(bootRes.json.routingStatus.preset, 'balanced');
    assert.equal(bootRes.json.routingStatus.pools.length, 5);
    assert.equal(bootRes.json.routingStatus.tierPreview.length, 7);

    const usageRes = await sendHttp(port, { path: '/api/agent-chat/usage?days=7', headers: authHeaders });
    assert.equal(usageRes.status, 200);
    assert.ok(usageRes.json.routingStatus);
    assert.equal(usageRes.json.routingStatus.preset, 'balanced');

    // 3) Inline /free directive dispatches via DSH ACP to opencode/*-free with stripped text!
    const freeRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '/free 帮我写一句简短的早安问候', disableAutoSpawn: true },
    });
    assert.equal(freeRes.status, 201);
    const freeAgentMsg = freeRes.json.agentMessages[0];
    assert.equal(freeAgentMsg.meta.executionMode, 'dsh_acp');
    assert.match(freeAgentMsg.modelUsed, /^opencode\/.*free$/);
    assert.equal(freeAgentMsg.routingBadge, '✦ 免费');
    assert.equal(dshTasks.length, 1);
    assert.ok(!dshTasks[0].prompt.includes('/free '), 'Directive /free should be stripped from prompt');

    // 4) L3 prompt hits primary antigravity/claude-sonnet-5-5 -> 429 -> silently fails over to codex/gpt-6-luna with reasoning_effort='medium'!
    const l3Res = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增',
        disableAutoSpawn: true,
        disableSemanticDispatch: true,
      },
    });
    assert.equal(l3Res.status, 201);
    const l3MsgId = l3Res.json.agentMessages[0].id;
    // Initial selection was claude-sonnet-5-5 with effort medium (NOT wiped to '' despite DSH efforts: []!)
    assert.equal(l3Res.json.agentMessages[0].modelUsed, 'antigravity/claude-sonnet-5-5');
    assert.equal(l3Res.json.agentMessages[0].thoughtLevel, 'medium');

    // Wait briefly for async gateway failover completion
    let completedMsg = null;
    for (let i = 0; i < 40; i++) {
      const listRes = await sendHttp(port, {
        path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
        headers: authHeaders,
      });
      const found = (listRes.json.messages || []).find((m) => m.id === l3MsgId);
      if (found && (found.status === 'completed' || found.status === 'failed')) {
        completedMsg = found;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(completedMsg, 'Expected L3 message to settle');
    assert.equal(completedMsg.status, 'completed', `Expected completed, got ${completedMsg.status}: ${completedMsg.error}`);
    assert.equal(completedMsg.modelUsed, 'codex/gpt-6-luna');
    assert.equal(completedMsg.thoughtLevel, 'medium');
    assert.equal(completedMsg.routingMeta.fallbackUsed, true);
    assert.equal(completedMsg.routingMeta.fallbackFrom, 'antigravity/claude-sonnet-5-5');
    assert.ok(completedMsg.modelSwitches.length >= 1);

    // Verify gateway received reasoning_effort='medium' on BOTH attempts (bug fix L4514-4516 verified!)
    assert.equal(gwRequests.length, 2);
    assert.equal(gwRequests[0].model, 'antigravity/claude-sonnet-5-5');
    assert.equal(gwRequests[0].reasoning_effort, 'medium');
    assert.equal(gwRequests[1].model, 'codex/gpt-6-luna');
    assert.equal(gwRequests[1].reasoning_effort, 'medium');

    // Verify claude-sonnet-5-5 is now cooling down in defaultCircuitBreaker
    assert.equal(defaultCircuitBreaker.isCoolingDown('antigravity/claude-sonnet-5-5').cooling, true);
  } finally {
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    await app.stop();
    await new Promise((r) => mockGw.close(r));
    await new Promise((r) => mockDsh.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('21. DSH Agent tool-execution routing prioritizes full-tool antigravity/* ACP models ahead of stripped codex/* and falls back only when all antigravity/* pools are unavailable', () => {
  // Capability flags & helper
  assert.equal(isAcpFullToolModel('antigravity/claude-opus-5-5'), true);
  assert.equal(isAcpFullToolModel('antigravity/claude-sonnet-5-5'), true);
  assert.equal(isAcpFullToolModel('antigravity/gemini-4-neon'), true);
  assert.equal(isAcpFullToolModel('antigravity/gemini-4-carbon'), true);
  assert.equal(isAcpFullToolModel('opencode/deepseek-v4.1-flash-free'), true);
  assert.equal(isAcpFullToolModel('codex/gpt-6-luna'), false);
  assert.equal(isAcpFullToolModel('codex/gpt-5.6-luna'), false);
  assert.equal(isAcpFullToolModel('deepseek-v4-pro'), false);
  assert.equal(isAcpFullToolModel('deepseek-flash'), false);

  const cb = createCircuitBreaker();
  const host12DshCatalog = [
    ...FULL_DSH_MODELS,
    'codex/gpt-5.6-luna',
    'codex/gpt-6-luna',
    'antigravity/claude-sonnet-5-5',
    'antigravity/claude-opus-5-5',
    'antigravity/gemini-4-carbon',
    'antigravity/gemini-4-hydrogen',
  ];
  const debugPrompt =
    '请彻底排查宿主机 WAF 拦截日志与反代 502 崩溃根因并修复配置：\n```text\nError: 502 Bad Gateway\n```';

  // 21a: semanticDecision executionTarget=dsh_agent + L4 debug_ops picks antigravity full-tool ACP model ahead of codex/gpt-6-luna
  const dshL4 = routeModelRequest({
    text: debugPrompt,
    roleId: 'operator',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: host12DshCatalog,
    circuitBreaker: cb,
    semanticDecision: {
      source: 'llm',
      executionTarget: 'dsh_agent',
      taskKind: 'debug_ops',
      modelTier: 'L4',
      intent: 'debug_ops',
      reason: '需要宿主机 homenet MCP 与 shell 工具排障',
    },
  });
  assert.equal(dshL4.tier, 'L4');
  assert.equal(dshL4.intent, 'debug_ops');
  assert.equal(dshL4.model, 'antigravity/claude-opus-5-5');
  assert.equal(dshL4.routingMeta.acpFullTools, true);
  assert.equal(dshL4.routingMeta.preferAcpFullTools, true);
  const opusIdx = dshL4.fallbackChain.findIndex((x) => x.model === 'antigravity/claude-opus-5-5');
  const sonnetIdx = dshL4.fallbackChain.findIndex((x) => x.model === 'antigravity/claude-sonnet-5-5');
  const codexIdx = dshL4.fallbackChain.findIndex((x) => x.model === 'codex/gpt-6-luna');
  assert.ok(opusIdx >= 0 && sonnetIdx > opusIdx && codexIdx > sonnetIdx);

  // 21b: forceDshAcp=true routes an L4 debug_ops prompt (which uses codex/gpt-6-luna on gateway) to antigravity/claude-opus-5-5 via dsh_acp
  const l4DebugPrompt =
    '请彻底排查这个高负载服务的内存泄漏与死锁崩溃根因，结合以下堆栈给出严格边界条件修复与回归定位方案：\n```js\nasync function lock() { await mutex.acquire(); }\n```\n```text\nError: deadlock timeout 504\n    at Pool.acquire (pool.js:42:11)\n```';
  const gwL4Debug = routeModelRequest({
    text: l4DebugPrompt,
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: host12DshCatalog,
    circuitBreaker: cb,
  });
  assert.equal(gwL4Debug.tier, 'L4');
  assert.equal(gwL4Debug.transport, 'gateway');
  assert.equal(gwL4Debug.model, 'codex/gpt-6-luna');

  const forcedDsh = routeModelRequest({
    text: l4DebugPrompt,
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: host12DshCatalog,
    circuitBreaker: cb,
    forceDshAcp: true,
  });
  assert.equal(forcedDsh.tier, 'L4');
  assert.equal(forcedDsh.transport, 'dsh_acp');
  assert.equal(forcedDsh.model, 'antigravity/claude-opus-5-5');

  // 21c: DSH-only execution (gatewayAvailable=false, matching agent-chat.mjs on Host 12) + sticky codex previousTurnMeta
  // MUST NOT let codex hysteresis pull stripped codex/* ahead of full-tool antigravity/*
  const dshOnlySticky = routeModelRequest({
    text: '继续排查一下这里的 502 报错',
    roleId: 'operator',
    preset: 'balanced',
    previousTurnMeta: { tier: 'L3', intent: 'debug_ops', pool: 'codex' },
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: new Set(),
    availableDshIds: host12DshCatalog,
    gatewayAvailable: false,
    liveReady: true,
    circuitBreaker: cb,
  });
  assert.equal(dshOnlySticky.transport, 'dsh_acp');
  assert.match(dshOnlySticky.model, /^antigravity\//);
  assert.notEqual(dshOnlySticky.pool, 'codex');

  // 21d: Even when antigravity_claude is CONSERVE and codex is NORMAL, DSH tool execution still chooses antigravity/*
  const claudeConserveQuota = {
    google: {
      groups: [
        { name: 'Gemini', fiveHour: { remainingPct: 80 }, weekly: { remainingPct: 25 } },
        { name: 'Claude & GPT', fiveHour: { remainingPct: 80 }, weekly: { remainingPct: 22 } },
      ],
    },
    gpt: { windows: [{ remainingPercent: 90 }] },
    deepseek: { isAvailable: true, balanceInfos: [{ currency: 'CNY', totalBalance: '10.00' }] },
  };
  const conserveDsh = routeModelRequest({
    text: debugPrompt,
    roleId: 'operator',
    preset: 'balanced',
    quotaSummary: claudeConserveQuota,
    availableGatewayIds: new Set(),
    availableDshIds: host12DshCatalog,
    gatewayAvailable: false,
    liveReady: true,
    circuitBreaker: cb,
    semanticDecision: {
      executionTarget: 'dsh_agent',
      taskKind: 'debug_ops',
      modelTier: 'L4',
    },
  });
  assert.equal(conserveDsh.model, 'antigravity/claude-opus-5-5');
  assert.equal(conserveDsh.transport, 'dsh_acp');

  // 21e: Falls back to codex/gpt-6-luna ONLY when all antigravity/* pools are disabled/unavailable
  const allAntigravityDisabled = [
    'antigravity/claude-opus-5-5',
    'antigravity/claude-sonnet-5-5',
    'antigravity/gemini-4-carbon',
    'antigravity/gemini-4-neon',
    'antigravity/gemini-4-hydrogen',
  ];
  const fallbackToCodex = routeModelRequest({
    text: debugPrompt,
    roleId: 'operator',
    preset: 'balanced',
    quotaSummary: REAL_HOST12_QUOTA,
    availableGatewayIds: new Set(),
    availableDshIds: host12DshCatalog,
    disabledIds: allAntigravityDisabled,
    gatewayAvailable: false,
    liveReady: true,
    circuitBreaker: cb,
    semanticDecision: {
      executionTarget: 'dsh_agent',
      taskKind: 'debug_ops',
      modelTier: 'L4',
    },
  });
  assert.equal(fallbackToCodex.model, 'codex/gpt-6-luna');
  assert.equal(fallbackToCodex.transport, 'dsh_acp');
  assert.equal(fallbackToCodex.routingMeta.acpFullTools, false);
});

test('22. P2-4: forceDshAcp=true with restricted catalogs never falls through to gateway transport for gateway-only candidates', () => {
  const cb = createCircuitBreaker();
  const l3UiPrompt =
    '设计一个移动端内容收集App前端页面，支持实时搜索、分类筛选、星标收藏、点击+弹窗新增';

  // Gateway has Claude/Codex/Gemini, but DSH catalog ONLY has antigravity/gemini-4-neon
  const partialDsh = routeModelRequest({
    text: l3UiPrompt,
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: ALL_NORMAL_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: ['antigravity/gemini-4-neon'],
    gatewayAvailable: true,
    liveReady: true,
    forceDshAcp: true,
    circuitBreaker: cb,
  });
  assert.equal(partialDsh.transport, 'dsh_acp');
  assert.equal(partialDsh.model, 'antigravity/gemini-4-neon');
  assert.ok(partialDsh.fallbackChain.length > 0);
  assert.equal(
    partialDsh.fallbackChain.every((item) => item.transport === 'dsh_acp'),
    true,
    'Every fallback candidate under forceDshAcp=true must use dsh_acp transport'
  );

  // Gateway has all models, DSH catalog has NO matching models -> must return noCandidate, NEVER gateway
  const emptyDsh = routeModelRequest({
    text: l3UiPrompt,
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: ALL_NORMAL_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: [],
    gatewayAvailable: true,
    liveReady: true,
    forceDshAcp: true,
    circuitBreaker: cb,
  });
  assert.equal(emptyDsh.model, '');
  assert.equal(emptyDsh.transport, '');
  assert.deepEqual(emptyDsh.fallbackChain, []);
  assert.equal(emptyDsh.routingMeta.noCandidate, true);
});
