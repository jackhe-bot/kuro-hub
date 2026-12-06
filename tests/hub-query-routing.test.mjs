import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SEMANTIC_DSH_HANDOFF_SENTINEL,
  buildSemanticHandoffDirectivePrompt,
  dispatchSemantics,
  sanitizeSemanticDecision,
} from '../server/lib/semantic-dispatcher.mjs';
import {
  createCircuitBreaker,
  routeModelRequest,
} from '../server/lib/model-router.mjs';

const DEFAULT_ROLES = [
  { id: 'chief', name: '首席助手', desc: '日常问答、综合协调与汇总' },
  { id: 'developer', name: '开发工程师', desc: '代码实现、单测、CI/工作流与缺陷修复' },
  { id: 'operator', name: '运维工程师', desc: '宿主机、容器、反代与网络排障' },
  { id: 'office', name: '办公助理', desc: '文档整理、日程纪要与事务协助' },
  { id: 'researcher', name: '研究员', desc: '资料搜集、对比调研与信息综合' },
  { id: 'reviewer', name: '自动审核员', desc: '交付后质量复核与验收把关' },
];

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

test('1. "你能把我的订阅情况发给我么" hits 0ms Stage-1 hub_query shortcut and routes to gateway with ✦ L1 直查', async () => {
  let llmCalled = false;
  const sem = await dispatchSemantics({
    text: '你能把我的订阅情况发给我么',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => {
      llmCalled = true;
      throw new Error('Stage-2 LLM must not be called for 0ms hub_query shortcut');
    },
  });

  assert.equal(llmCalled, false);
  assert.equal(sem.source, 'shortcut');
  assert.equal(sem.executionTarget, 'direct_chat');
  assert.equal(sem.taskKind, 'hub_query');
  assert.equal(sem.intent, 'hub_query');
  assert.equal(sem.modelTier, 'L1');
  assert.equal(sem.minTier, 'L1');
  assert.equal(sem.confidence, 0.96);
  assert.equal(sem.dispatchMode, 'single');
  assert.equal(sem.primaryRoleId, 'chief');

  const cb = createCircuitBreaker();
  for (const preset of ['balanced', 'speed', 'free_first']) {
    const routed = routeModelRequest({
      text: '你能把我的订阅情况发给我么',
      roleId: sem.primaryRoleId,
      preset,
      quotaSummary: HEALTHY_QUOTA,
      availableGatewayIds: FULL_GATEWAY_MODELS,
      availableDshIds: FULL_DSH_MODELS,
      circuitBreaker: cb,
      liveReady: true,
      gatewayAvailable: true,
      semanticDecision: sem,
    });

    assert.equal(routed.tier, 'L1', `preset=${preset} should keep L1`);
    assert.equal(routed.intent, 'hub_query', `preset=${preset} should keep hub_query intent`);
    assert.equal(routed.transport, 'gateway', `preset=${preset} must route to gateway, not dsh_acp`);
    assert.notEqual(routed.transport, 'dsh_acp');
    assert.equal(routed.routingBadge, '✦ L1 直查', `preset=${preset} should display ✦ L1 直查`);
    assert.notEqual(routed.routingBadge, '✦ L3 排错');
    assert.equal(routed.isPaidFallback, false);
  }
});

test('2. "帮我看看我的 VPS 节点状态" and other read-only Kuro Hub queries hit 0ms hub_query shortcut', async () => {
  const queries = [
    '帮我看看我的 VPS 节点状态',
    '查看一下 Clash 订阅剩余流量',
    'Kuro Hub 概览发我看看',
    '看看 Headscale 组网状态',
    '我的虚拟机列表',
  ];

  for (const text of queries) {
    let llmCalled = false;
    const sem = await dispatchSemantics({
      text,
      roles: DEFAULT_ROLES,
      liveReady: true,
      gatewayAvailable: true,
      llmCaller: async () => {
        llmCalled = true;
        return '{}';
      },
    });
    assert.equal(llmCalled, false, `Expected 0ms shortcut for: ${text}`);
    assert.equal(sem.source, 'shortcut', `Expected source=shortcut for: ${text}`);
    assert.equal(sem.executionTarget, 'direct_chat', `Expected direct_chat for: ${text}`);
    assert.equal(sem.taskKind, 'hub_query', `Expected taskKind=hub_query for: ${text}`);
    assert.equal(sem.modelTier, 'L1', `Expected L1 for: ${text}`);
    assert.equal(sem.intent, 'hub_query', `Expected intent=hub_query for: ${text}`);
  }
});

test('3. Error/debug, code/modify, non-hub subscription, image, and inline override prompts MUST NOT trigger hub_query shortcut', async () => {
  const blockedPrompts = [
    { text: '我的订阅拉取报错 502 了帮我排查原因', reason: 'error/debug cue' },
    { text: '帮我修改订阅流量统计代码', reason: 'code/modify cue' },
    { text: '帮我删除这个 VPS 节点并重启服务', reason: 'write/ops cue' },
    { text: '怎么取消订阅公众号通知', reason: 'non-hub subscription' },
    { text: '我的邮件订阅列表怎么整理', reason: 'email subscription' },
    { text: '/deep 我的订阅情况', reason: 'inline /deep directive' },
    { text: '/dsh 我的订阅情况', reason: 'inline /dsh directive' },
    { text: '我的订阅情况', hasImages: true, reason: 'image attachment' },
    { text: '我的订阅情况', liveReady: true, gatewayAvailable: false, reason: 'gateway unavailable while liveReady' },
  ];

  for (const item of blockedPrompts) {
    let llmCalled = false;
    const sem = await dispatchSemantics({
      text: item.text,
      roles: DEFAULT_ROLES,
      hasImages: Boolean(item.hasImages),
      liveReady: item.liveReady ?? true,
      gatewayAvailable: item.gatewayAvailable ?? true,
      llmCaller: async (req) => {
        llmCalled = true;
        // Verify Stage-2 prompt teaches hub_query
        assert.ok(req.messages[0].content.includes('hub_query'));
        return {
          content: JSON.stringify({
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
            reason: '需排查或执行工具操作',
          }),
        };
      },
    });

    assert.equal(llmCalled, true, `Should NOT hit hub_query shortcut (${item.reason}): ${item.text}`);
    assert.notEqual(sem.source, 'shortcut', `Should NOT return shortcut (${item.reason}): ${item.text}`);
    assert.notEqual(sem.taskKind, 'hub_query', `Should NOT return hub_query (${item.reason}): ${item.text}`);
  }
});

test('4. sanitizeSemanticDecision + routeModelRequest do NOT coerce dsh_agent office/writing/research tasks into debug_ops or ✦ L3 排错', () => {
  const cb = createCircuitBreaker();
  const validRoleIds = new Set(DEFAULT_ROLES.map((r) => r.id));

  // 4a: office task on dsh_agent with chat_quick intent -> office_doc + ✦ L3 助理
  const officeSem = sanitizeSemanticDecision(
    {
      executionTarget: 'dsh_agent',
      confidence: 0.9,
      taskKind: 'office',
      dispatchMode: 'single',
      primaryRoleId: 'office',
      supportRoleIds: [],
      needsPostReview: false,
      modelTier: 'L3',
      minTier: 'L3',
      intent: 'chat_quick',
      reason: '整理办公文档与纪要',
    },
    { source: 'llm', liveReady: true, validRoleIds }
  );
  assert.equal(officeSem.executionTarget, 'dsh_agent');
  assert.equal(officeSem.taskKind, 'office');
  assert.equal(officeSem.intent, 'office_doc');
  assert.notEqual(officeSem.intent, 'debug_ops');

  const officeRouted = routeModelRequest({
    text: '帮我整理下本周会议纪要和待办清单',
    roleId: 'office',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: officeSem,
  });
  assert.equal(officeRouted.tier, 'L3');
  assert.equal(officeRouted.intent, 'office_doc');
  assert.equal(officeRouted.routingBadge, '✦ L3 助理');
  assert.notEqual(officeRouted.routingBadge, '✦ L3 排错');

  // 4b: research task on dsh_agent with chat_quick intent -> research + ✦ L3 调研
  const researchSem = sanitizeSemanticDecision(
    {
      executionTarget: 'dsh_agent',
      confidence: 0.91,
      taskKind: 'research',
      dispatchMode: 'single',
      primaryRoleId: 'researcher',
      supportRoleIds: [],
      needsPostReview: false,
      modelTier: 'L3',
      minTier: 'L3',
      intent: 'chat_quick',
      reason: '检索并对比外部方案',
    },
    { source: 'llm', liveReady: true, validRoleIds }
  );
  assert.equal(researchSem.intent, 'research');
  assert.notEqual(researchSem.intent, 'debug_ops');

  const researchRouted = routeModelRequest({
    text: '调研主流边缘网关方案优缺点',
    roleId: 'researcher',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: researchSem,
  });
  assert.equal(researchRouted.tier, 'L3');
  assert.equal(researchRouted.intent, 'research');
  assert.equal(researchRouted.routingBadge, '✦ L3 调研');
  assert.notEqual(researchRouted.routingBadge, '✦ L3 排错');

  // 4c: writing task on dsh_agent -> writing_vision + ✦ L3 助理
  const writingSem = sanitizeSemanticDecision(
    {
      executionTarget: 'dsh_agent',
      confidence: 0.89,
      taskKind: 'writing',
      dispatchMode: 'single',
      primaryRoleId: 'chief',
      supportRoleIds: [],
      needsPostReview: false,
      modelTier: 'L3',
      minTier: 'L3',
      intent: 'chat_quick',
      reason: '长文撰写与润色',
    },
    { source: 'llm', liveReady: true, validRoleIds }
  );
  assert.equal(writingSem.intent, 'writing_vision');
  const writingRouted = routeModelRequest({
    text: '帮我起草一份发布公告',
    roleId: 'chief',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: writingSem,
  });
  assert.equal(writingRouted.routingBadge, '✦ L3 助理');

  // 4d: debug_ops and code_fix continue to produce ✦ L3 排错 and ✦ L3 编码
  const debugSem = sanitizeSemanticDecision(
    {
      executionTarget: 'dsh_agent',
      confidence: 0.93,
      taskKind: 'debug_ops',
      dispatchMode: 'single',
      primaryRoleId: 'operator',
      supportRoleIds: [],
      modelTier: 'L3',
      minTier: 'L3',
      intent: 'chat_quick',
      reason: '宿主机网络故障排查',
    },
    { source: 'llm', liveReady: true, validRoleIds }
  );
  assert.equal(debugSem.intent, 'debug_ops');
  const debugRouted = routeModelRequest({
    text: '排查宿主机网络故障',
    roleId: 'operator',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: debugSem,
  });
  assert.equal(debugRouted.routingBadge, '✦ L3 排错');

  const codeSem = sanitizeSemanticDecision(
    {
      executionTarget: 'dsh_agent',
      confidence: 0.94,
      taskKind: 'code_fix',
      dispatchMode: 'single',
      primaryRoleId: 'developer',
      supportRoleIds: [],
      modelTier: 'L3',
      minTier: 'L3',
      intent: 'chat_quick',
      reason: '修复逻辑缺陷',
    },
    { source: 'llm', liveReady: true, validRoleIds }
  );
  assert.equal(codeSem.intent, 'coding_ui');
  const codeRouted = routeModelRequest({
    text: '修复路由解析缺陷',
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: codeSem,
  });
  assert.equal(codeRouted.routingBadge, '✦ L3 编码');
});

test('5. Stage-2 LLM hub_query decision passes DIRECT_CHAT_SAFE_TASK_KINDS and handoff prompt guides hub_* tool usage', async () => {
  const sem = await dispatchSemantics({
    text: '帮我汇总一下我这边各个线路还能用多少',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => ({
      content: JSON.stringify({
        executionTarget: 'direct_chat',
        confidence: 0.92,
        taskKind: 'hub_query',
        dispatchMode: 'single',
        primaryRoleId: 'chief',
        supportRoleIds: [],
        needsPostReview: false,
        modelTier: 'L1',
        minTier: 'L1',
        intent: 'chat_quick',
        reason: '本机订阅流量只读查询',
      }),
    }),
  });

  assert.equal(sem.source, 'llm');
  assert.equal(sem.executionTarget, 'direct_chat');
  assert.equal(sem.taskKind, 'hub_query');
  assert.equal(sem.intent, 'hub_query');
  assert.equal(sem.modelTier, 'L1');

  const handoffPrompt = buildSemanticHandoffDirectivePrompt();
  const lines = handoffPrompt.split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  assert.ok(handoffPrompt.includes('hub_*'));
  assert.ok(handoffPrompt.includes(SEMANTIC_DSH_HANDOFF_SENTINEL));
});
