import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { DshAdapter } from '../server/adapters/dsh.mjs';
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
  assert.equal(capturedCall.maxTokens, 140);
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
  // Subscription fast pool (antigravity/gemini-4-hydrogen) comes before paid deepseek-flash
  assert.equal(gatewayCalls[0].model, 'antigravity/gemini-4-hydrogen');
  assert.equal(gatewayCalls[0].reasoningEffort, 'low');
  assert.equal(gatewayCalls[0].maxTokens, 140);
  assert.equal(res.source, 'llm');
  // architecture is not in DIRECT_CHAT_SAFE_TASK_KINDS -> Tool-First routes to dsh_agent when liveReady
  assert.equal(res.executionTarget, 'dsh_agent');
  // architecture + /deep enforces >= L4
  assert.equal(res.minTier, 'L4');
  assert.equal(res.modelTier, 'L4');
});

test('9. DshAdapter chatCompletionViaGateway sends reasoning_effort=none with temperature for deepseek-flash', async () => {
  const receivedBodies = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    receivedBodies.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-ds-test',
        model: body.model,
        choices: [{ index: 0, message: { role: 'assistant', content: '{"ok":true}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      })
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const dsh = new DshAdapter({
    dsh: {
      modelGatewayUrl: `http://127.0.0.1:${port}`,
      modelGatewayKey: 'sk-test-deepseek',
      timeoutMs: 3000,
    },
  });

  try {
    await dsh.chatCompletionViaGateway({
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0,
      reasoningEffort: 'none',
      maxTokens: 140,
    });
    assert.equal(receivedBodies.length, 1);
    assert.equal(receivedBodies[0].model, 'deepseek-flash');
    assert.equal(receivedBodies[0].reasoning_effort, 'none');
    assert.equal(receivedBodies[0].temperature, 0);
    assert.equal(receivedBodies[0].max_tokens, 140);

    // Codex reasoning model with effort=low still omits non-1 temperature
    await dsh.chatCompletionViaGateway({
      model: 'codex/gpt-5.6-luna',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.2,
      reasoningEffort: 'low',
      maxTokens: 140,
    });
    assert.equal(receivedBodies[1].reasoning_effort, 'low');
    assert.equal('temperature' in receivedBodies[1], false);

    // Antigravity model still rejects 'none' and accepts 'low'
    await dsh.chatCompletionViaGateway({
      model: 'antigravity/gemini-4-hydrogen',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0,
      reasoningEffort: 'none',
      maxTokens: 140,
    });
    assert.equal('reasoning_effort' in receivedBodies[2], false);
    assert.equal(receivedBodies[2].temperature, 0);
  } finally {
    dsh._httpAgent?.destroy();
    dsh._secureAgent?.destroy();
    dsh._insecureAgent?.destroy();
    await new Promise((r) => server.close(r));
  }
});

test('10. DshAdapter True SWR metadata caches return stale immediately, refresh in background, and forceRefresh bypasses SWR', async () => {
  let profileHits = 0;
  let planHits = 0;
  let gwHits = 0;

  const dshServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (body.op === 'profiles') {
      profileHits += 1;
      const version = profileHits;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([{ id: 'developer', name: `Dev-v${version}` }]));
      }, version === 1 ? 5 : 60);
      return;
    }
    if (body.op === 'plan-models') {
      planHits += 1;
      const version = planHits;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            options: [{ id: `antigravity/gemini-4-neon`, label: `Neon-v${version}`, available: true }],
          })
        );
      }, version === 1 ? 5 : 60);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  const gwServer = http.createServer((req, res) => {
    gwHits += 1;
    const version = gwHits;
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [{ model_name: `deepseek-flash-v${version}`, litellm_params: { model: `deepseek-flash-v${version}` } }],
        })
      );
    }, version === 1 ? 5 : 60);
  });

  await new Promise((r) => dshServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => gwServer.listen(0, '127.0.0.1', r));
  const dshPort = dshServer.address().port;
  const gwPort = gwServer.address().port;

  const dsh = new DshAdapter({
    dsh: {
      url: `http://127.0.0.1:${dshPort}`,
      apiToken: 'swr-token',
      modelGatewayUrl: `http://127.0.0.1:${gwPort}`,
      modelGatewayKey: 'sk-swr-key',
      timeoutMs: 3000,
    },
  });

  try {
    // Seed caches (v1)
    const p1 = await dsh.listProfiles();
    assert.equal(p1[0].name, 'Dev-v1');
    const g1 = await dsh.listGatewayModels();
    assert.equal(g1.models[0].modelName, 'deepseek-flash-v1');
    const m1 = await dsh.fetchModels();
    assert.equal(m1[0].id, 'antigravity/gemini-4-neon');
    assert.equal(profileHits, 1);
    assert.equal(gwHits, 1);
    assert.equal(planHits, 1);

    // Age caches past fresh TTL (45s) but inside SWR window (5m)
    const staleAt = Date.now() - 45_000;
    dsh._profilesCache.at = staleAt;
    dsh._gatewayModelsInfoCache.at = staleAt;
    dsh._planModelsCache.at = staleAt;

    // Stale SWR hits return immediately (<35ms, not waiting for 60ms server delay) and deduplicate background refresh
    const t0 = Date.now();
    const [pStaleA, pStaleB, gStaleA, gStaleB, mStale] = await Promise.all([
      dsh.listProfiles(),
      dsh.listProfiles(),
      dsh.listGatewayModels(),
      dsh.listGatewayModels(),
      dsh.fetchModels(),
    ]);
    const swrElapsed = Date.now() - t0;
    assert.ok(swrElapsed < 45, `SWR stale hits must return immediately without blocking, took ${swrElapsed}ms`);
    assert.equal(pStaleA[0].name, 'Dev-v1');
    assert.equal(pStaleB[0].name, 'Dev-v1');
    assert.equal(gStaleA.models[0].modelName, 'deepseek-flash-v1');
    assert.equal(gStaleA.stale, true);
    assert.equal(gStaleB.stale, true);
    assert.equal(mStale.length >= 1, true);

    // Wait for background refreshes to complete (60ms server delay)
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(profileHits, 2, 'deduplicated single background refresh for profiles');
    assert.equal(gwHits, 2, 'deduplicated single background refresh for gateway models');
    assert.equal(planHits, 2, 'deduplicated single background refresh for plan models');

    // Subsequent call sees fresh v2 data immediately
    const p2 = await dsh.listProfiles();
    assert.equal(p2[0].name, 'Dev-v2');
    const g2 = await dsh.listGatewayModels();
    assert.equal(g2.models[0].modelName, 'deepseek-flash-v2');
    assert.equal(g2.cached, true);

    // forceRefresh ALWAYS bypasses SWR and fetches v3 synchronously
    const p3 = await dsh.listProfiles({}, { forceRefresh: true });
    assert.equal(p3[0].name, 'Dev-v3');
    const g3 = await dsh.listGatewayModels({ forceRefresh: true });
    assert.equal(g3.models[0].modelName, 'deepseek-flash-v3');
    assert.equal(profileHits, 3);
    assert.equal(gwHits, 3);
  } finally {
    dsh._httpAgent?.destroy();
    dsh._secureAgent?.destroy();
    dsh._insecureAgent?.destroy();
    await new Promise((r) => dshServer.close(r));
    await new Promise((r) => gwServer.close(r));
  }
});

test('11. DshAdapter desk retries stale keep-alive socket once for read-only ops, never for mutating ops', async () => {
  const hitsByOp = new Map();
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const op = String(body.op || '');
    const count = (hitsByOp.get(op) || 0) + 1;
    hitsByOp.set(op, count);
    if (count === 1) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, op, attempt: count }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const dsh = new DshAdapter({
    dsh: {
      url: `http://127.0.0.1:${port}`,
      apiToken: 'desk-retry-token',
      timeoutMs: 3000,
    },
  });

  try {
    const ro = await dsh.desk('profiles', {});
    assert.equal(ro.ok, true);
    assert.equal(ro.attempt, 2);
    assert.equal(hitsByOp.get('profiles'), 2, 'read-only desk op should retry once on stale socket drop');

    await assert.rejects(() => dsh.desk('task-guide', { id: 't1', text: 'continue' }), /socket hang up|ECONNRESET/i);
    assert.equal(hitsByOp.get('task-guide'), 1, 'mutating desk op must NEVER retry');
  } finally {
    dsh._httpAgent?.destroy();
    dsh._secureAgent?.destroy();
    dsh._insecureAgent?.destroy();
    await new Promise((r) => server.close(r));
  }
});

test('12. Stage-1 Zero-RTT deterministic shortcuts for inbox_task and single-role DM/subagent skip gateway LLM', async () => {
  let gatewayCalls = 0;
  const mockDsh = {
    isModelGatewayChatReady: () => true,
    getCachedGatewayModels: () => ({ ids: ['deepseek-flash', 'codex/gpt-5.6-luna'] }),
    chatCompletionViaGateway: async () => {
      gatewayCalls += 1;
      throw new Error('Gateway LLM should not be invoked for Stage-1 deterministic shortcuts');
    },
  };

  // 12a: inbox_task with CI/code cue -> developer, dsh_agent, single, L3, 0ms shortcut
  const inboxDev = await dispatchSemantics({
    text: '请你排查这次 GitHub Actions CI 构建失败并修复代码',
    roomKind: 'assistant',
    roomOrigin: 'inbox_task',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDsh,
  });
  assert.equal(gatewayCalls, 0);
  assert.equal(inboxDev.source, 'shortcut');
  assert.equal(inboxDev.executionTarget, 'dsh_agent');
  assert.equal(inboxDev.dispatchMode, 'single');
  assert.equal(inboxDev.primaryRoleId, 'developer');
  assert.equal(inboxDev.minTier, 'L3');
  assert.equal(inboxDev.modelTier, 'L3');

  // 12b: inbox_task with ops cue -> operator
  const inboxOps = await dispatchSemantics({
    text: '宿主机 nginx 反代报 502，检查容器状态',
    roomKind: 'assistant',
    roomOrigin: 'inbox_task',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDsh,
  });
  assert.equal(gatewayCalls, 0);
  assert.equal(inboxOps.source, 'shortcut');
  assert.equal(inboxOps.primaryRoleId, 'operator');
  assert.equal(inboxOps.executionTarget, 'dsh_agent');

  // 12c: Single-role DM with image/text attachment -> fixed sole role, dsh_agent, 0ms shortcut
  const dmAttach = await dispatchSemantics({
    text: '帮我看下这张截图里哪里不对',
    roomKind: 'dm',
    roles: [{ id: 'operator', name: '运维工程师', desc: '宿主机与网络排障' }],
    availableRoleIds: ['operator'],
    hasImages: true,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDsh,
  });
  assert.equal(gatewayCalls, 0);
  assert.equal(dmAttach.source, 'shortcut');
  assert.equal(dmAttach.executionTarget, 'dsh_agent');
  assert.equal(dmAttach.dispatchMode, 'single');
  assert.equal(dmAttach.primaryRoleId, 'operator');
  assert.equal(dmAttach.minTier, 'L3');

  // 12d: Single-role subagent with external env cue -> fixed sole role, dsh_agent, L3, 0ms shortcut
  const subagentEnv = await dispatchSemantics({
    text: '检查宿主机 docker 日志为什么启动失败',
    roomKind: 'subagent',
    roles: [{ id: 'developer', name: '开发工程师', desc: '代码与测试' }],
    availableRoleIds: ['developer'],
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDsh,
  });
  assert.equal(gatewayCalls, 0);
  assert.equal(subagentEnv.source, 'shortcut');
  assert.equal(subagentEnv.executionTarget, 'dsh_agent');
  assert.equal(subagentEnv.dispatchMode, 'single');
  assert.equal(subagentEnv.primaryRoleId, 'developer');
  assert.equal(subagentEnv.minTier, 'L3');
});

test('13. Subscription-first priority, disabledIds filtering, and circuitBreaker cooldown/feedback prevent paid deepseek-flash overuse', async () => {
  const validDecisionJson = JSON.stringify({
    executionTarget: 'dsh_agent',
    confidence: 0.93,
    taskKind: 'debug_ops',
    dispatchMode: 'single',
    primaryRoleId: 'developer',
    supportRoleIds: [],
    needsPostReview: false,
    modelTier: 'L3',
    minTier: 'L3',
    intent: 'debug_ops',
    reason: '排查异常问题',
  });

  // 13a: When both codex/gpt-5.6-luna and deepseek-flash are available, codex/gpt-5.6-luna is selected first (NOT paid deepseek-flash)
  const callsA = [];
  const cbA = createCircuitBreaker();
  const mockDshA = {
    isModelGatewayChatReady: () => true,
    getCachedGatewayModels: () => ({
      ids: ['deepseek-flash', 'antigravity/gemini-4-hydrogen', 'codex/gpt-5.6-luna'],
    }),
    chatCompletionViaGateway: async (opts) => {
      callsA.push(opts.model);
      return { content: validDecisionJson };
    },
  };
  const resA = await dispatchSemantics({
    text: '帮我查一下最近为什么老是异常',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDshA,
    circuitBreaker: cbA,
  });
  assert.equal(resA.source, 'llm');
  assert.deepEqual(callsA, ['codex/gpt-5.6-luna']);

  // 13b: disabledIds skips codex/gpt-5.6-luna -> falls back to antigravity/gemini-4-hydrogen BEFORE deepseek-flash
  const callsB = [];
  const mockDshB = {
    isModelGatewayChatReady: () => true,
    getCachedGatewayModels: () => ({
      ids: ['deepseek-flash', 'antigravity/gemini-4-hydrogen', 'codex/gpt-5.6-luna'],
    }),
    chatCompletionViaGateway: async (opts) => {
      callsB.push(opts.model);
      return { content: validDecisionJson };
    },
  };
  const resB = await dispatchSemantics({
    text: '帮我查一下最近为什么老是异常',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDshB,
    disabledIds: ['codex/gpt-5.6-luna'],
  });
  assert.equal(resB.source, 'llm');
  assert.deepEqual(callsB, ['antigravity/gemini-4-hydrogen']);

  // 13c: HTTP 429 on codex/gpt-5.6-luna records failure into circuitBreaker, falls back to antigravity/gemini-4-hydrogen,
  // and subsequent calls skip cooling-down codex/gpt-5.6-luna directly to antigravity/gemini-4-hydrogen
  const cbC = createCircuitBreaker();
  const callsC = [];
  const mockDshC = {
    isModelGatewayChatReady: () => true,
    getCachedGatewayModels: () => ({
      ids: ['codex/gpt-5.6-luna', 'antigravity/gemini-4-hydrogen', 'deepseek-flash'],
    }),
    chatCompletionViaGateway: async (opts) => {
      callsC.push(opts.model);
      if (opts.model === 'codex/gpt-5.6-luna') {
        const err = new Error('HTTP 429 Too Many Requests');
        err.statusCode = 429;
        throw err;
      }
      return { content: validDecisionJson };
    },
  };
  const resC1 = await dispatchSemantics({
    text: '帮我看看线上服务为什么偶尔无响应',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDshC,
    circuitBreaker: cbC,
  });
  assert.equal(resC1.source, 'llm');
  assert.deepEqual(callsC, ['codex/gpt-5.6-luna', 'antigravity/gemini-4-hydrogen']);
  assert.equal(cbC.isCoolingDown('codex/gpt-5.6-luna').cooling, true);
  assert.equal(cbC.isCoolingDown('antigravity/gemini-4-hydrogen').cooling, false);

  // Second dispatch must skip cooling-down codex/gpt-5.6-luna cleanly without retrying it
  callsC.length = 0;
  const resC2 = await dispatchSemantics({
    text: '帮我看看线上服务为什么偶尔无响应',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDshC,
    circuitBreaker: cbC,
  });
  assert.equal(resC2.source, 'llm');
  assert.deepEqual(callsC, ['antigravity/gemini-4-hydrogen']);

  // 13d: Only when both subscription pools are disabled/cooling down does paid deepseek-flash get used
  cbC.recordFailure('antigravity/gemini-4-hydrogen', { statusCode: 429, reason: 'rate_limit' });
  callsC.length = 0;
  const resC3 = await dispatchSemantics({
    text: '帮我看看线上服务为什么偶尔无响应',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDshC,
    disabledIds: new Set(['codex/gpt-5.6-luna']),
    circuitBreaker: cbC,
  });
  assert.equal(resC3.source, 'llm');
  assert.deepEqual(callsC, ['deepseek-flash']);

  // 13e: When ALL candidates are cooling down, keep a fallback candidate so dispatch does not throw empty
  cbC.recordFailure('deepseek-flash', { statusCode: 429, reason: 'rate_limit' });
  const callsE = [];
  const mockDshE = {
    isModelGatewayChatReady: () => true,
    getCachedGatewayModels: () => ({
      ids: ['codex/gpt-5.6-luna', 'antigravity/gemini-4-hydrogen', 'deepseek-flash'],
    }),
    chatCompletionViaGateway: async (opts) => {
      callsE.push(opts.model);
      return { content: validDecisionJson };
    },
  };
  const resE = await dispatchSemantics({
    text: '帮我看看线上服务为什么偶尔无响应',
    roles: DEFAULT_ROLES,
    liveReady: true,
    gatewayAvailable: true,
    dsh: mockDshE,
    circuitBreaker: cbC,
  });
  assert.equal(resE.source, 'llm');
  assert.deepEqual(callsE, ['codex/gpt-5.6-luna']);
  // Success clears cooldown for the recovered fallback candidate
  assert.equal(cbC.isCoolingDown('codex/gpt-5.6-luna').cooling, false);
});

test('14. Gateway handoff prompt states full_access reality and detectMissingToolDeadEnd catches bogus permission-isolation refusals', () => {
  const fullPrompt = buildSemanticHandoffDirectivePrompt({ permissionMode: 'full_access', liveReady: true });
  assert.match(fullPrompt, /完全访问模式/);
  assert.match(fullPrompt, /严禁向用户声称/);
  assert.match(fullPrompt, /\[\[NEED_DSH_TOOLS\]\]/);

  const sandboxPrompt = buildSemanticHandoffDirectivePrompt({ permissionMode: 'sandbox', liveReady: true });
  assert.match(sandboxPrompt, /沙箱只读模式/);
  assert.ok(!sandboxPrompt.includes('[[NEED_DSH_TOOLS]]'));

  const realRefusal1 =
    '我现在无法直接解决你前面提到的代码/CI 问题，当前会话没有以下执行能力：不能读取本机代码仓库或 Git 工作区文件。拿不到故障现场，也无法执行验证和修复。需要继续处理时，我会先输出接管标记。';
  const hit1 = detectMissingToolDeadEnd(realRefusal1, { userPrompt: '帮我看看你现在为啥无法解决问题' });
  assert.equal(hit1.needed, true);
  assert.equal(hit1.trigger, 'refusal_pattern');

  const realRefusal2 =
    '因为当前这个会话被授予的是“群管家”权限，不是本机终端或代码执行权限。当前没有文件系统读取工具，所以无法访问你的仓库目录；在没有授权工具的情况下，我实际上拿不到这些数据。';
  const hit2 = detectMissingToolDeadEnd(realRefusal2, { userPrompt: '为什么不能读取呢' });
  assert.equal(hit2.needed, true);
  assert.equal(hit2.trigger, 'refusal_pattern');
});
