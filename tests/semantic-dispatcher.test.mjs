import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SEMANTIC_DSH_HANDOFF_SENTINEL,
  buildSemanticHandoffDirectivePrompt,
  detectMissingToolDeadEnd,
  dispatchSemantics,
} from '../server/lib/semantic-dispatcher.mjs';
import {
  createCircuitBreaker,
  routeModelRequest,
} from '../server/lib/model-router.mjs';

const DEFAULT_ROLES = [
  { id: 'chief', name: '首席助手', desc: '日常问答、综合协调与汇总' },
  { id: 'developer', name: '开发工程师', desc: '代码实现、单测、CI/工作流与缺陷修复' },
  { id: 'operator', name: '运维工程师', desc: '宿主机、容器、反代与网络排障' },
  { id: 'guardian', name: '安全专家', desc: '安全审计、权限与漏洞评估' },
  { id: 'reviewer', name: '自动审核员', desc: '交付后质量复核与验收把关' },
  { id: 'creator', name: '内容创作者', desc: '文案撰写、润色与策划' },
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

test('1. Zero-keyword colloquial task routes via lightweight LLM to dsh_agent + developer + L3', async () => {
  let capturedCall = null;
  const res = await dispatchSemantics({
    text: '帮我看看这次为什么挂了，顺便把它修好',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async (req) => {
      capturedCall = req;
      return {
        content: JSON.stringify({
          executionTarget: 'dsh_agent',
          confidence: 0.94,
          taskKind: 'repo_ci',
          dispatchMode: 'single',
          primaryRoleId: 'developer',
          supportRoleIds: [],
          needsPostReview: true,
          modelTier: 'L3',
          minTier: 'L3',
          intent: 'coding_ui',
          reason: '需排查失败运行并直接修复代码',
        }),
      };
    },
  });

  assert.ok(capturedCall, 'Expected lightweight LLM caller to be invoked');
  assert.equal(capturedCall.model, 'codex/gpt-5.6-luna');
  assert.equal(capturedCall.reasoningEffort, 'none');
  assert.equal(capturedCall.temperature, 0);
  assert.equal(capturedCall.maxTokens, 240);
  assert.ok(capturedCall.messages[0].content.includes('reviewer'));
  assert.ok(capturedCall.messages[1].content.includes('developer'));

  assert.equal(res.source, 'llm');
  assert.equal(res.executionTarget, 'dsh_agent');
  assert.equal(res.taskKind, 'repo_ci');
  assert.equal(res.dispatchMode, 'single');
  assert.equal(res.primaryRoleId, 'developer');
  assert.deepEqual(res.supportRoleIds, []);
  assert.equal(res.needsPostReview, true);
  assert.equal(res.modelTier, 'L3');
  assert.equal(res.minTier, 'L3');
  assert.equal(res.intent, 'coding_ui');
  assert.ok(res.latencyMs >= 0);
});

test('2. Tool-First safety fallback: low confidence (0.62), timeout, and malformed JSON all fall back safely to dsh_agent + L3', async () => {
  // Case 2a: Low confidence (0.62 < 0.78) even when LLM suggests direct_chat + L1
  const lowConf = await dispatchSemantics({
    text: '上次那个东西好像不太对劲',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () =>
      JSON.stringify({
        executionTarget: 'direct_chat',
        confidence: 0.62,
        taskKind: 'concept_qa',
        dispatchMode: 'single',
        primaryRoleId: 'chief',
        supportRoleIds: [],
        needsPostReview: false,
        modelTier: 'L1',
        minTier: 'L0',
        intent: 'chat_quick',
        reason: '语义较为模糊',
      }),
  });
  assert.equal(lowConf.source, 'llm');
  assert.equal(lowConf.executionTarget, 'dsh_agent');
  assert.equal(lowConf.minTier, 'L3');
  assert.equal(lowConf.modelTier, 'L3');
  assert.notEqual(lowConf.intent, 'chat_quick');

  // Case 2b: Timeout (AbortController)
  let aborted = false;
  const timedOut = await dispatchSemantics({
    text: '查一下线上为什么突然慢了',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    timeoutMs: 60,
    llmCaller: ({ signal }) =>
      new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
        const t = setTimeout(() => resolve({ content: '{"executionTarget":"direct_chat"}' }), 500);
        if (typeof t.unref === 'function') t.unref();
      }),
  });
  assert.equal(aborted, true, 'Expected AbortController to abort hung LLM call');
  assert.equal(timedOut.source, 'fallback');
  assert.equal(timedOut.executionTarget, 'dsh_agent');
  assert.equal(timedOut.minTier, 'L3');
  assert.equal(timedOut.modelTier, 'L3');
  assert.match(timedOut.reason, /超时/);

  // Case 2c: Malformed JSON
  const malformed = await dispatchSemantics({
    text: '帮我处理一下这个失败任务',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => ({ content: '不好意思，我不是合法 JSON {{{' }),
  });
  assert.equal(malformed.source, 'fallback');
  assert.equal(malformed.executionTarget, 'dsh_agent');
  assert.equal(malformed.minTier, 'L3');
  assert.equal(malformed.modelTier, 'L3');
  assert.match(malformed.reason, /畸形 JSON/);
});

test('3. High-confidence concept QA (HTTP/3 QUIC) routes to direct_chat + L1/L2, and trivial greeting uses zero-latency shortcut', async () => {
  // High-confidence concept QA
  const qa = await dispatchSemantics({
    text: '解释下 HTTP/3 QUIC 原理',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => ({
      content: JSON.stringify({
        executionTarget: 'direct_chat',
        confidence: 0.96,
        taskKind: 'concept_qa',
        dispatchMode: 'single',
        primaryRoleId: 'chief',
        supportRoleIds: [],
        needsPostReview: false,
        modelTier: 'L2',
        minTier: 'L1',
        intent: 'chat_quick',
        reason: '纯网络协议概念原理解释',
      }),
    }),
  });
  assert.equal(qa.source, 'llm');
  assert.equal(qa.executionTarget, 'direct_chat');
  assert.equal(qa.taskKind, 'concept_qa');
  assert.equal(qa.dispatchMode, 'single');
  assert.equal(qa.primaryRoleId, 'chief');
  assert.ok(['L1', 'L2'].includes(qa.modelTier));
  assert.equal(qa.intent, 'chat_quick');

  // Zero-latency shortcut for greeting & arithmetic (LLM never called)
  let llmCalled = false;
  const greeting = await dispatchSemantics({
    text: '你好',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => {
      llmCalled = true;
      return '{}';
    },
  });
  assert.equal(llmCalled, false);
  assert.equal(greeting.source, 'shortcut');
  assert.equal(greeting.executionTarget, 'direct_chat');
  assert.equal(greeting.confidence, 0.99);
  assert.equal(greeting.taskKind, 'chitchat');
  assert.equal(greeting.modelTier, 'L0');
  assert.equal(greeting.minTier, 'L0');
  assert.equal(greeting.intent, 'chat_quick');

  const math = await dispatchSemantics({
    text: '1+1=?',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => {
      llmCalled = true;
      return '{}';
    },
  });
  assert.equal(llmCalled, false);
  assert.equal(math.source, 'shortcut');
  assert.equal(math.executionTarget, 'direct_chat');
  assert.equal(math.modelTier, 'L0');
});

test('4. Reviewer iron law: misassigned reviewer in primaryRoleId/supportRoleIds converts to needsPostReview=true and redirects to developer', async () => {
  const res = await dispatchSemantics({
    text: '帮我查一下这次构建失败的原因并修复它',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => ({
      content: JSON.stringify({
        executionTarget: 'dsh_agent',
        confidence: 0.91,
        taskKind: 'repo_ci',
        dispatchMode: 'collab_channel',
        primaryRoleId: 'reviewer',
        supportRoleIds: ['reviewer', 'unknown_ghost_role'],
        needsPostReview: false,
        modelTier: 'L2',
        minTier: 'L2',
        intent: 'coding_ui',
        reason: '排查 CI 失败',
      }),
    }),
  });

  assert.equal(res.primaryRoleId, 'developer');
  assert.equal(res.needsPostReview, true);
  assert.ok(!res.supportRoleIds.includes('reviewer'));
  assert.ok(!res.supportRoleIds.includes('unknown_ghost_role'));
  assert.equal(res.dispatchMode, 'single');
  // Action floor elevates L2 -> L3
  assert.equal(res.minTier, 'L3');
  assert.equal(res.modelTier, 'L3');

  // Explicit @reviewer is still respected when user explicitly mentions reviewer
  const explicitRev = await dispatchSemantics({
    text: '@reviewer 帮我复核一下刚才的改动',
    roles: DEFAULT_ROLES,
    explicitRoleIds: ['reviewer'],
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => ({
      content: JSON.stringify({
        executionTarget: 'dsh_agent',
        confidence: 0.92,
        taskKind: 'review',
        dispatchMode: 'single',
        primaryRoleId: 'reviewer',
        supportRoleIds: [],
        needsPostReview: false,
        modelTier: 'L3',
        minTier: 'L3',
        intent: 'coding_ui',
        reason: '用户显式请求复核',
      }),
    }),
  });
  assert.equal(explicitRev.primaryRoleId, 'reviewer');
});

test('5. inbox_task enforces dispatchMode=single, dsh_agent, and >= L3 even if LLM suggests collab_channel or direct_chat', async () => {
  const res = await dispatchSemantics({
    text: '你好',
    roomOrigin: 'inbox_task',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    llmCaller: async () => ({
      content: JSON.stringify({
        executionTarget: 'direct_chat',
        confidence: 0.95,
        taskKind: 'writing',
        dispatchMode: 'collab_channel',
        primaryRoleId: 'developer',
        supportRoleIds: ['operator', 'guardian'],
        needsPostReview: false,
        modelTier: 'L1',
        minTier: 'L1',
        intent: 'writing_vision',
        reason: '收件箱任务',
      }),
    }),
  });

  // Greeting shortcut MUST NOT bypass inbox_task protection
  assert.equal(res.source, 'llm');
  assert.equal(res.dispatchMode, 'single');
  assert.deepEqual(res.supportRoleIds, []);
  assert.equal(res.executionTarget, 'dsh_agent');
  assert.equal(res.minTier, 'L3');
  assert.equal(res.modelTier, 'L3');
});

test('6. detectMissingToolDeadEnd & buildSemanticHandoffDirectivePrompt accurately detect sentinel and dead-end refusals without false positives', () => {
  const directivePrompt = buildSemanticHandoffDirectivePrompt();
  const lines = directivePrompt.split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  assert.ok(directivePrompt.includes(SEMANTIC_DSH_HANDOFF_SENTINEL));

  // 6a: Explicit sentinel detection & stripping
  const sentinelHit = detectMissingToolDeadEnd(
    `${SEMANTIC_DSH_HANDOFF_SENTINEL}\n需要拉取仓库并查看 GitHub Actions 日志`,
    { userPrompt: '帮我看看 CI 为什么失败' }
  );
  assert.equal(sentinelHit.needed, true);
  assert.equal(sentinelHit.trigger, 'sentinel');
  assert.equal(sentinelHit.strippedText, '需要拉取仓库并查看 GitHub Actions 日志');

  // 6b: Real refusal dead-end text ("拿不到仓库文件或 GitHub Actions 日志" + asking user to paste logs)
  const refusalHit = detectMissingToolDeadEnd(
    '我这边目前拿不到仓库文件或 GitHub Actions 日志，无法直接定位失败原因。请提供一下失败运行的链接或贴出完整报错日志，我再帮你分析。',
    { userPrompt: '帮我看看这次为什么挂了，顺便把它修好' }
  );
  assert.equal(refusalHit.needed, true);
  assert.equal(refusalHit.trigger, 'refusal_pattern');

  // 6c: Another refusal pattern (no terminal/host permission + paste logs)
  const refusalHit2 = detectMissingToolDeadEnd(
    '当前对话没有权限访问你的服务器终端，也无法直接执行命令检查 nginx 状态，麻烦把 error.log 日志贴出来。',
    { userPrompt: '线上 502 了帮我查一下' }
  );
  assert.equal(refusalHit2.needed, true);
  assert.equal(refusalHit2.trigger, 'refusal_pattern');

  // 6d: Pure capability inquiry MUST NOT trigger false positive
  const capInquiry = detectMissingToolDeadEnd(
    '当前纯文本对话中我无法访问本地仓库或直接执行命令。如果你有需要排查的问题，请提供报错日志或代码片段。',
    { userPrompt: '你能访问什么？' }
  );
  assert.equal(capInquiry.needed, false);
  assert.equal(capInquiry.trigger, '');

  // 6e: Normal technical explanation MUST NOT trigger false positive
  const normalTech = detectMissingToolDeadEnd(
    'HTTP/3 基于 QUIC 协议，在 UDP 之上实现了 0-RTT 建连、连接迁移和独立流多路复用，彻底消除了 TCP 队头阻塞。',
    { userPrompt: '解释下 HTTP/3 QUIC 原理' }
  );
  assert.equal(normalTech.needed, false);
  assert.equal(normalTech.trigger, '');

  // 6f: Technical advice mentioning container file permissions without dead-end refusal
  const dockerAdvice = detectMissingToolDeadEnd(
    '如果 Docker 容器内进程没有权限访问挂载的本地文件，通常是因为 UID/GID 映射或 SELinux 标签问题，可以检查 `ls -la` 并为挂载卷添加 `:z`。',
    { userPrompt: 'Docker 挂载目录报 Permission denied 怎么办' }
  );
  assert.equal(dockerAdvice.needed, false);
});

test('7. routeModelRequest honors semanticDecision tier/minTier/intent & metadata while preserving highest precedence for /fast and /max', () => {
  const cb = createCircuitBreaker();

  // 7a: Short colloquial prompt without tech keywords gets promoted to L3 by LLM semanticDecision
  const semL3 = routeModelRequest({
    text: '帮我看看这次为什么挂了，顺便把它修好',
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: {
      source: 'llm',
      executionTarget: 'dsh_agent',
      taskKind: 'repo_ci',
      modelTier: 'L3',
      minTier: 'L3',
      intent: 'coding_ui',
      reason: '需读取 CI 日志并修复代码',
    },
  });
  assert.equal(semL3.tier, 'L3');
  assert.equal(semL3.intent, 'coding_ui');
  assert.equal(semL3.model, 'antigravity/claude-sonnet-5-5');
  assert.equal(semL3.routingMeta.semanticSource, 'llm');
  assert.equal(semL3.routingMeta.semanticTaskKind, 'repo_ci');
  assert.equal(semL3.routingMeta.semanticReason, '需读取 CI 日志并修复代码');
  assert.equal(semL3.routingMeta.semanticExecutionTarget, 'dsh_agent');
  assert.match(semL3.tierReason, /语义定档/);
  assert.match(semL3.tierReason, /需读取 CI 日志并修复代码/);

  // 7b: minTier L4 floor enforces L4 even if modelTier is lower
  const semL4Floor = routeModelRequest({
    text: '重新梳理下整个系统的通信模型',
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: {
      source: 'llm',
      executionTarget: 'dsh_agent',
      taskKind: 'architecture',
      modelTier: 'L2',
      minTier: 'L4',
      intent: 'architecture',
      reason: '系统架构级设计',
    },
  });
  assert.equal(semL4Floor.tier, 'L4');
  assert.equal(semL4Floor.intent, 'architecture');
  assert.equal(semL4Floor.model, 'antigravity/claude-opus-5-5');
  assert.equal(semL4Floor.routingMeta.semanticTaskKind, 'architecture');

  // 7c: LLM semanticDecision prevents verbose chitchat from inflating by raw length
  const verboseChat = '其实今天也没什么特别重要的事情，就是想跟你随便聊聊天，顺便吐槽一下天气最近一会儿晴天一会儿下雨搞得人很困，顺便问下周末在家看什么轻松的电影比较好，最好不要太烧脑也不要太长，随便推荐两三部就行。'.repeat(3);
  const semVerboseL1 = routeModelRequest({
    text: verboseChat,
    roleId: 'chief',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: {
      source: 'llm',
      executionTarget: 'direct_chat',
      taskKind: 'chitchat',
      modelTier: 'L1',
      minTier: 'L0',
      intent: 'chat_quick',
      reason: '长段日常闲聊推荐',
    },
  });
  assert.equal(semVerboseL1.tier, 'L1');
  assert.equal(semVerboseL1.model, 'codex/gpt-5.6-luna');

  // 7d: Explicit /fast overrides semanticDecision L4
  const fastOverride = routeModelRequest({
    text: '/fast 帮我看看这个系统架构问题',
    roleId: 'developer',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: {
      source: 'llm',
      executionTarget: 'dsh_agent',
      taskKind: 'architecture',
      modelTier: 'L4',
      minTier: 'L4',
      intent: 'architecture',
      reason: '系统架构分析',
    },
  });
  assert.equal(fastOverride.directive, 'fast');
  assert.ok(['L0', 'L1'].includes(fastOverride.tier));
  assert.equal(fastOverride.model, 'codex/gpt-5.6-luna');

  // 7e: Explicit /max overrides semanticDecision L1
  const maxOverride = routeModelRequest({
    text: '/max 解释一下这个概念',
    roleId: 'chief',
    preset: 'balanced',
    quotaSummary: HEALTHY_QUOTA,
    availableGatewayIds: FULL_GATEWAY_MODELS,
    availableDshIds: FULL_DSH_MODELS,
    circuitBreaker: cb,
    semanticDecision: {
      source: 'llm',
      executionTarget: 'direct_chat',
      taskKind: 'concept_qa',
      modelTier: 'L1',
      minTier: 'L0',
      intent: 'chat_quick',
      reason: '简单概念问答',
    },
  });
  assert.equal(maxOverride.directive, 'max');
  assert.equal(maxOverride.tier, 'L5');
  assert.equal(maxOverride.model, 'antigravity/claude-opus-5-5');
});

test('8. Architecture floor L4, directive /deep & /max floors, and dsh.chatCompletionViaGateway integration', async () => {
  const gatewayCalls = [];
  const mockDsh = {
    isModelGatewayChatReady: () => true,
    getCachedGatewayModels: () => ({ ids: ['antigravity/gemini-4-hydrogen', 'deepseek-flash'] }),
    chatCompletionViaGateway: async (opts) => {
      gatewayCalls.push(opts);
      return {
        content: JSON.stringify({
          executionTarget: 'direct_chat',
          confidence: 0.92,
          taskKind: 'architecture',
          dispatchMode: 'single',
          primaryRoleId: 'developer',
          supportRoleIds: [],
          needsPostReview: false,
          modelTier: 'L2',
          minTier: 'L2',
          intent: 'architecture',
          reason: '多节点网络拓扑架构设计',
        }),
      };
    },
  };

  const res = await dispatchSemantics({
    text: '/deep 规划家庭多节点双活网关架构',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDsh,
  });

  assert.equal(gatewayCalls.length, 1);
  // Cached models didn't include codex/gpt-5.6-luna, so picked antigravity/gemini-4-hydrogen
  assert.equal(gatewayCalls[0].model, 'antigravity/gemini-4-hydrogen');
  assert.equal(res.source, 'llm');
  // architecture is not in DIRECT_CHAT_SAFE_TASK_KINDS -> Tool-First routes to dsh_agent when liveReady
  assert.equal(res.executionTarget, 'dsh_agent');
  // architecture + /deep enforces >= L4
  assert.equal(res.minTier, 'L4');
  assert.equal(res.modelTier, 'L4');
});
