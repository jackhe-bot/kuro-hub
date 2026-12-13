import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractActiveChiefMission,
  hasUnresolvedUserInteraction,
  extractKeyBriefForGroupChat,
  resolveDefaultSplitNodeKey,
  resolveDefaultSplitTab,
  hasRealNodeOutput,
  computeDagLayout,
  buildRollingChiefDigest,
  diagnoseMissionNodeFailure,
  getMissionRetryStepKey,
  isRunningPlaceholderContent,
  stripLeadingEnglishPreamble,
  unwrapToolOutputPayload,
  extractRichToolStepsForModal,
  formatStructuredHandoffHtml,
  renderAsymmetricDagHtml,
  renderLiveCollabBoardHtml,
  renderCollabStatusIconSvg,
  renderCollabTreePaneHtml,
  groupLiveCollabNodesByRole,
  renderCollabRoleCardRailHtml,
  condenseContextForHuman,
  renderCollabSubagentDrillViewHtml,
  renderCollabRoleStreamPaneHtml,
  renderChiefMissionDeckHtml,
  renderGroupInteractionBadgeHtml,
  renderInlineMissionRunStripHtml,
  renderQuietEvidenceFooterHtml,
  renderSplitWorkbenchRightPaneHtml,
  renderSubagentContextDrawerHtml,
  renderSynthesisEvidenceChipsHtml,
} from '../public/js/views/chief-mission-deck.js';

const ROLES = [
  { id: 'chief', name: '群管家', title: '群管家' },
  { id: 'operator', name: '运维专员', title: '运维专员' },
  { id: 'guardian', name: '安全官', title: '安全官' },
  { id: 'developer', name: '开发员', title: '开发员' },
];

function makePlanMsg({
  id = 'msg-plan-1',
  batchId = 'batch-1',
  missionTitle = '排查外网连通性与安全策略',
  summary = '拆分为并行核查与最终汇总',
  status = 'in_progress',
  steps = [],
  pendingApproval = null,
  currentStepIndex = 0,
  updatedAt = '2026-12-11T07:00:00Z',
} = {}) {
  return {
    id,
    senderType: 'agent',
    roleId: 'chief',
    senderName: '群管家',
    routeMode: 'steward_plan',
    status: 'completed',
    content: summary,
    updatedAt,
    meta: {
      collabBatchId: batchId,
      collabStage: 'plan',
      modelUsed: 'gpt-5',
      workflow: {
        batchId,
        missionTitle,
        summary,
        status,
        currentStepIndex,
        pendingApproval,
        updatedAt,
        steps,
      },
    },
  };
}

test('extractActiveChiefMission keeps pre-divider incomplete workflows out of active mission while allowing history drill-down', () => {
  const preDividerPlan = makePlanMsg({
    id: 'old-plan',
    batchId: 'old-batch',
    missionTitle: '旧历史任务',
    status: 'in_progress',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '旧排查',
        roles: ['operator'],
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: ['old-w1'],
      },
    ],
  });

  const messages = [
    { id: 'u0', senderType: 'user', content: '旧问题' },
    preDividerPlan,
    {
      id: 'old-w1',
      senderType: 'agent',
      roleId: 'operator',
      status: 'running',
      meta: { collabBatchId: 'old-batch', collabStepIndex: 0 },
    },
    { id: 'div-1', senderType: 'divider', content: '上下文已清空' },
    { id: 'u1', senderType: 'user', content: '新对话普通问题' },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  assert.ok(mission);
  assert.equal(mission.isHistoricalOnly, true);
  assert.equal(mission.batchId, '');
  assert.equal(mission.nodes.length, 0);
  assert.equal(mission.pendingRedline, null);
  assert.equal(mission.foldedBatchMsgIds.size, 0);
  assert.equal(mission.allNodesByMsgId.has('old-w1'), true);
  assert.equal(mission.allNodesByKey.has('old-batch::step-0'), true);

  // Conversation with no workflow plan messages anywhere still returns null
  const plainMission = extractActiveChiefMission(
    [
      { id: 'u-plain', senderType: 'user', content: '你好' },
      { id: 'a-plain', senderType: 'agent', roleId: 'chief', content: '你好，有什么可以帮你？' },
    ],
    ROLES
  );
  assert.equal(plainMission, null);
});

test('extractActiveChiefMission folds earlier completed batches & active workers without hiding user or synthesis, splits multi-role steps, and detects pendingRedline', () => {
  const earlierPlan = makePlanMsg({
    id: 'plan-earlier',
    batchId: 'batch-earlier',
    missionTitle: '历史已完成协同',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '采集系统指标',
        roles: ['operator'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-earlier-1'],
        handoffSummary: 'CPU 正常 18%',
      },
    ],
  });

  const earlierWorker = {
    id: 'w-earlier-1',
    senderType: 'agent',
    roleId: 'operator',
    status: 'completed',
    content: 'CPU 与内存均正常。',
    meta: { collabBatchId: 'batch-earlier', collabStepIndex: 0, modelUsed: 'claude-sonnet' },
  };

  const earlierSynth = {
    id: 'synth-earlier',
    senderType: 'agent',
    roleId: 'chief',
    routeMode: 'steward_synthesis',
    status: 'completed',
    content: '总验收：系统健康。',
    meta: { collabBatchId: 'batch-earlier', collabStage: 'synthesis', collabPlanMsgId: 'plan-earlier' },
  };

  const activePlan = makePlanMsg({
    id: 'plan-active',
    batchId: 'batch-active',
    missionTitle: '排查网关丢包并加固规则',
    status: 'awaiting_user_approval',
    currentStepIndex: 0,
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '并行抓包与规则审计',
        roles: ['operator', 'guardian'],
        goal: '同时检查链路丢包与防火墙规则',
        boundary: '仅只读核查，不重启网卡',
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: ['w-active-op', 'w-active-gu'],
        handoffSummary: '',
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '生成修复脚本',
        roles: ['developer'],
        goal: '输出最小改动补丁',
        boundary: '等待上游审计完成后再改代码',
        dependsOn: ['step-1'],
        status: 'todo',
        workerMsgIds: [],
        handoffSummary: '',
      },
    ],
  });

  const messages = [
    { id: 'div-0', senderType: 'divider', content: '/clear' },
    { id: 'user-1', senderType: 'user', content: '查下健康状态' },
    earlierPlan,
    earlierWorker,
    earlierSynth,
    { id: 'user-2', senderType: 'user', content: '排查网关丢包' },
    activePlan,
    {
      id: 'w-active-op',
      senderType: 'agent',
      roleId: 'operator',
      status: 'running',
      traces: [
        { type: 'tool_call', tool: 'ssh_exec', title: '执行 mtr 链路追踪', status: 'running' },
      ],
      meta: { collabBatchId: 'batch-active', collabStepIndex: 0, liveThought: '检查外网路由跳点' },
    },
    {
      id: 'w-active-gu',
      senderType: 'agent',
      roleId: 'guardian',
      status: 'completed',
      content: '检测到高风险防火墙清空动作，需要审批。',
      meta: {
        collabBatchId: 'batch-active',
        collabStepIndex: 0,
        pendingApproval: {
          risk: '清空 iptables FORWARD 链会导致短时断网',
          reason: '不可逆网络中断风险',
          stepId: 'step-1',
        },
      },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES, { usedTokens: 1280, budgetTokens: 8000 });
  assert.ok(mission);
  assert.equal(mission.batchId, 'batch-active');
  assert.equal(mission.isCompleted, false);

  // Folded IDs: active plan + active workers + earlier completed plan + earlier worker
  assert.equal(mission.foldedBatchMsgIds.has('plan-active'), true);
  assert.equal(mission.foldedBatchMsgIds.has('w-active-op'), true);
  assert.equal(mission.foldedBatchMsgIds.has('w-active-gu'), true);
  assert.equal(mission.foldedBatchMsgIds.has('plan-earlier'), true);
  assert.equal(mission.foldedBatchMsgIds.has('w-earlier-1'), true);

  // NEVER fold user messages or synthesis messages!
  assert.equal(mission.foldedBatchMsgIds.has('user-1'), false);
  assert.equal(mission.foldedBatchMsgIds.has('user-2'), false);
  assert.equal(mission.foldedBatchMsgIds.has('synth-earlier'), false);

  // Earlier synthesis lookup exists for citation chips -> drawer drill-down
  assert.equal(mission.batchBySynthMsgId.has('synth-earlier'), true);
  const earlierBatchInfo = mission.batchBySynthMsgId.get('synth-earlier');
  assert.equal(earlierBatchInfo.batchId, 'batch-earlier');
  assert.equal(earlierBatchInfo.workerNodes.length, 1);
  assert.equal(earlierBatchInfo.workerNodes[0].msgId, 'w-earlier-1');
  assert.ok(mission.allNodesByMsgId.has('w-earlier-1'));

  // Multi-role step-0 split into 2 parallel nodes with identical dependsOn
  const opNode = mission.nodes.find((n) => n.key === 'step-0-operator');
  const guNode = mission.nodes.find((n) => n.key === 'step-0-guardian');
  const devNode = mission.nodes.find((n) => n.key === 'step-1');
  assert.ok(opNode);
  assert.ok(guNode);
  assert.ok(devNode);
  assert.deepEqual(opNode.dependsOn, ['plan']);
  assert.deepEqual(guNode.dependsOn, ['plan']);
  assert.deepEqual(devNode.dependsOn, ['step-0-operator', 'step-0-guardian']);
  assert.equal(opNode.status, 'running');
  assert.match(opNode.liveText, /mtr/);
  assert.equal(guNode.status, 'alert');
  assert.equal(devNode.status, 'waiting');
  assert.equal(devNode.liveText, '等待 运维专员/安全官');

  // Redline detection
  assert.ok(mission.pendingRedline);
  assert.equal(mission.pendingRedline.msgId, 'w-active-gu');
  assert.equal(mission.pendingRedline.batchId, 'batch-active');
  assert.match(mission.pendingRedline.risk, /iptables/);

  // Deterministic signature
  const mission2 = extractActiveChiefMission(messages, ROLES, { usedTokens: 1280, budgetTokens: 8000 });
  assert.equal(mission.signature, mission2.signature);
});

test('computeDagLayout puts parallel independent steps in same column, fan-in step in next column, and builds valid Bézier edges with accurate states', () => {
  const nodes = [
    { key: 'plan', kind: 'plan', roleName: '群管家', title: '派单', status: 'done', dependsOn: [] },
    { key: 'step-0', kind: 'step', roleName: '运维专员', title: '日志巡检', status: 'done', dependsOn: ['plan'] },
    { key: 'step-1', kind: 'step', roleName: '安全官', title: '端口核查', status: 'running', dependsOn: ['plan'] },
    { key: 'step-2', kind: 'step', roleName: '开发员', title: '联调修复', status: 'waiting', dependsOn: ['step-0', 'step-1'] },
    { key: 'step-3', kind: 'step', roleName: '测试官', title: '红线阻断测试', status: 'alert', dependsOn: ['step-0'] },
    { key: 'synthesis', kind: 'synthesis', roleName: '群管家', title: '总验收', status: 'waiting', dependsOn: ['step-2', 'step-3'] },
  ];

  const layout = computeDagLayout(nodes);
  assert.equal(layout.columns.length, 4);
  assert.equal(layout.nodesByKey['plan'].col, 0);
  assert.equal(layout.nodesByKey['step-0'].col, 1);
  assert.equal(layout.nodesByKey['step-1'].col, 1);
  assert.equal(layout.nodesByKey['step-2'].col, 2);
  assert.equal(layout.nodesByKey['step-3'].col, 2);
  assert.equal(layout.nodesByKey['synthesis'].col, 3);

  // Parallel nodes share the same X and have distinct Y coordinates
  assert.equal(layout.nodesByKey['step-0'].x, layout.nodesByKey['step-1'].x);
  assert.notEqual(layout.nodesByKey['step-0'].y, layout.nodesByKey['step-1'].y);

  assert.ok(layout.viewBoxW > 0);
  assert.ok(layout.viewBoxH > 0);

  // Validate SVG Bézier syntax & edge states
  const edgeMap = new Map(layout.edges.map((e) => [`${e.fromKey}->${e.toKey}`, e]));
  for (const edge of layout.edges) {
    assert.match(edge.d, /^M \d+(\.\d+)? \d+(\.\d+)? C \d+(\.\d+)? \d+(\.\d+)?, \d+(\.\d+)? \d+(\.\d+)?, \d+(\.\d+)? \d+(\.\d+)?$/);
  }
  assert.equal(edgeMap.get('plan->step-0').state, 'done');
  assert.equal(edgeMap.get('plan->step-1').state, 'active');
  assert.equal(edgeMap.get('step-0->step-2').state, 'idle');
  assert.equal(edgeMap.get('step-1->step-2').state, 'idle');
  assert.equal(edgeMap.get('step-0->step-3').state, 'alert');
  assert.equal(edgeMap.get('step-2->synthesis').state, 'idle');
});

test('buildRollingChiefDigest handles parallel running, single running, redline alert, synthesizing, and completed states', () => {
  // 1. Parallel running + latest handoff summary
  const parallelDigest = buildRollingChiefDigest({
    isCompleted: false,
    pendingRedline: null,
    synthMsg: null,
    doneCount: 1,
    totalCount: 4,
    nodes: [
      { key: 'plan', kind: 'plan', status: 'done' },
      { key: 'step-0', kind: 'step', roleName: '分析师', title: '指标基线', status: 'done', handoffSummary: '延迟峰值 240ms 出现在东京出口' },
      { key: 'step-1', kind: 'step', roleName: '运维专员', title: '抓包排查', status: 'running', liveText: '执行 tcpdump' },
      { key: 'step-2', kind: 'step', roleName: '安全官', title: '规则校验', status: 'running', liveText: '扫描策略表' },
    ],
  });
  assert.equal(parallelDigest.tone, 'live');
  assert.match(parallelDigest.text, /2 路并行/);
  assert.match(parallelDigest.text, /延迟峰值 240ms/);

  // 2. Single running
  const singleDigest = buildRollingChiefDigest({
    isCompleted: false,
    pendingRedline: null,
    synthMsg: null,
    doneCount: 0,
    totalCount: 2,
    nodes: [
      { key: 'step-0', kind: 'step', roleName: '开发员', title: '修复解析器', status: 'running', liveText: '运行单元测试' },
    ],
  });
  assert.equal(singleDigest.tone, 'live');
  assert.match(singleDigest.text, /开发员/);
  assert.match(singleDigest.text, /运行单元测试/);

  // 3. Redline alert
  const alertDigest = buildRollingChiefDigest({
    isCompleted: false,
    pendingRedline: { msgId: 'm-r', batchId: 'b-1', risk: '删除生产卷快照' },
    nodes: [],
  });
  assert.equal(alertDigest.tone, 'alert');
  assert.equal(alertDigest.stageLabel, '待你拍板确认');
  assert.match(alertDigest.text, /删除生产卷快照/);

  // 4. Synthesizing
  const synthDigest = buildRollingChiefDigest({
    isCompleted: false,
    pendingRedline: null,
    synthMsg: { id: 's1', status: 'running' },
    nodes: [],
  });
  assert.equal(synthDigest.tone, 'live');
  assert.equal(synthDigest.stageLabel, '总验收汇总中');

  // 5. Completed
  const doneDigest = buildRollingChiefDigest({
    isCompleted: true,
    pendingRedline: null,
    synthMsg: { id: 's1', status: 'completed' },
    nodes: [
      { key: 'step-0', kind: 'step', roleName: '运维专员', status: 'done' },
      { key: 'step-1', kind: 'step', roleName: '安全官', status: 'done' },
    ],
  });
  assert.equal(doneDigest.tone, 'done');
  assert.equal(doneDigest.stageLabel, '已闭环 · 验收报告已落盘');
  assert.match(doneDigest.text, /运维专员、安全官/);
});

test('renderChiefMissionDeckHtml, renderSubagentContextDrawerHtml (all 3 tabs), and renderSynthesisEvidenceChipsHtml produce escaped HTML with all required hooks', () => {
  const planMsg = makePlanMsg({
    id: 'plan-x',
    batchId: 'batch-x',
    missionTitle: '检测 <script>alert(1)</script> 异常',
    status: 'awaiting_user_approval',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '检查节点状态',
        roles: ['operator'],
        goal: '拉取 CPU/Mem <top> 数据',
        boundary: '只读命令',
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-1'],
        handoffSummary: '节点在线，负载 0.42',
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '安全复核',
        roles: ['guardian'],
        goal: '验证端口暴露面',
        boundary: '不改配置',
        dependsOn: ['step-1'],
        status: 'awaiting_user_approval',
        workerMsgIds: ['w-2'],
        handoffSummary: '',
      },
    ],
  });

  const messages = [
    planMsg,
    {
      id: 'w-1',
      senderType: 'agent',
      roleId: 'operator',
      status: 'completed',
      content: '### 巡检结果\n节点全部在线 **OK**',
      elapsedMs: 3250,
      usage: { inputTokens: 1200, outputTokens: 350, totalTokens: 1550 },
      traces: [
        { type: 'thought', detail: '先查 uptime 与磁盘空间' },
        { type: 'tool_call', tool: 'shell_exec', title: 'uptime', status: 'completed', output: 'load average: 0.42', durationMs: 420 },
      ],
      meta: { collabBatchId: 'batch-x', collabStepIndex: 0, modelUsed: 'claude-sonnet-4' },
    },
    {
      id: 'w-2',
      senderType: 'agent',
      roleId: 'guardian',
      status: 'completed',
      content: '需要关闭 22 端口公网暴露。',
      traces: [
        { type: 'thought', detail: '检查 <b>iptables</b> 策略' },
        { type: 'tool_call', tool: 'fw_check', title: '读取防火墙', status: 'completed', output: 'port 22 open' },
      ],
      meta: {
        collabBatchId: 'batch-x',
        collabStepIndex: 1,
        modelUsed: 'gpt-5',
        pendingApproval: { risk: '封禁 22 端口可能断开当前 SSH' },
      },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES, { usedTokens: 4200, budgetTokens: 16000 });
  assert.ok(mission);

  // 1. Mission Deck HTML (expanded overlay + compact 44px bar)
  const deckHtml = renderChiefMissionDeckHtml(mission, {
    collapsed: false,
    selectedNodeKey: 'step-1',
    showRawStream: false,
  });
  assert.ok(deckHtml.includes('class="ac-mc-dock"'));
  assert.ok(deckHtml.includes('data-mc-batch="batch-x"'));
  assert.ok(deckHtml.includes('is-expanded'));
  assert.ok(deckHtml.includes('class="ac-mc-head ac-mc-bar"'));
  assert.ok(deckHtml.includes('class="ac-mc-mini-nodes"'));
  assert.ok(deckHtml.includes('class="ac-mc-body ac-mc-overlay-panel"'));
  assert.ok(deckHtml.includes('class="ac-mc-overlay-head"'));
  assert.ok(deckHtml.includes('data-mc-toggle-raw="1"'));
  assert.ok(deckHtml.includes('data-mc-toggle-collapse="1"'));
  assert.ok(deckHtml.includes('收起拓扑 ▴'));
  assert.ok(deckHtml.includes('<svg class="ac-mc-svg"'));
  assert.ok(deckHtml.includes('class="ac-mc-edge is-'));
  assert.ok(deckHtml.includes('data-mc-node="step-0"'));
  assert.ok(deckHtml.includes('data-mc-node="step-1"'));
  assert.ok(deckHtml.includes('is-selected'));
  assert.ok(deckHtml.includes('data-redline-decide="approve"'));
  assert.ok(deckHtml.includes('data-redline-decide="reject"'));
  assert.ok(deckHtml.includes('data-redline-msg="w-2"'));
  assert.ok(deckHtml.includes('data-redline-batch="batch-x"'));
  assert.ok(deckHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(deckHtml.includes('<script>alert(1)</script>'), false);

  // 2. Drawer HTML — trace tab (verifies upstream handoff banner, escaped thought prose, collapsible tool list)
  const traceHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-1',
    activeTab: 'trace',
  });
  assert.ok(traceHtml.includes('id="acMissionDrawer"'));
  assert.ok(traceHtml.includes('data-mc-drawer-node="step-1"'));
  assert.ok(traceHtml.includes('data-mc-drawer-close="1"'));
  assert.ok(traceHtml.includes('data-mc-drawer-tab="trace"'));
  assert.ok(traceHtml.includes('data-mc-drawer-tab="output"'));
  assert.ok(traceHtml.includes('data-mc-drawer-tab="context"'));
  assert.ok(traceHtml.includes('节点在线，负载 0.42'));
  assert.ok(traceHtml.includes('class="ac-mc-think-prose"'));
  assert.ok(traceHtml.includes('&lt;b&gt;iptables&lt;/b&gt;'));
  assert.ok(traceHtml.includes('class="ac-mc-tool-list"'));
  assert.ok(traceHtml.includes('class="ac-mc-tool-item'));
  assert.ok(traceHtml.includes('port 22 open'));

  // 3. Drawer HTML — output tab (with custom renderMarkdownLite)
  const outputHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'output',
    renderMarkdownLite: (md) => `<div class="md-rendered">${md.replace(/\*\*/g, '')}</div>`,
  });
  assert.ok(outputHtml.includes('data-mc-drawer-pane="output"'));
  assert.ok(outputHtml.includes('class="md-rendered"'));
  assert.ok(outputHtml.includes('节点全部在线 OK'));

  // 4. Drawer HTML — context tab (model, status, duration, token usage, goal, boundary, dependsOn, handoffSummary)
  const contextHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'context',
  });
  assert.ok(contextHtml.includes('data-mc-drawer-pane="context"'));
  assert.ok(contextHtml.includes('claude-sonnet-4'));
  assert.ok(contextHtml.includes('3.3s'));
  assert.ok(contextHtml.includes('1.2k'));
  assert.ok(contextHtml.includes('350'));
  assert.ok(contextHtml.includes('1.6k'));
  assert.ok(contextHtml.includes('拉取 CPU/Mem &lt;top&gt; 数据'));
  assert.ok(contextHtml.includes('只读命令'));
  assert.ok(contextHtml.includes('节点在线，负载 0.42'));

  // 5. Synthesis Evidence Chips HTML
  const chipsHtml = renderSynthesisEvidenceChipsHtml(mission);
  assert.ok(chipsHtml.includes('class="ac-mc-ev-chips"'));
  assert.ok(chipsHtml.includes('data-mc-open-msg="w-1"'));
  assert.ok(chipsHtml.includes('data-mc-node="step-0"'));
  assert.ok(chipsHtml.includes('data-mc-open-msg="w-2"'));
  assert.ok(chipsHtml.includes('data-mc-node="step-1"'));

  // 6. Collapsed deck + showRawStream state + empty drawer guard
  const collapsedHtml = renderChiefMissionDeckHtml(mission, {
    collapsed: true,
    showRawStream: true,
    busyRedlineMsgIds: new Set(['w-2']),
  });
  assert.ok(collapsedHtml.includes('is-collapsed'));
  assert.ok(collapsedHtml.includes('拓扑 ▾'));
  assert.ok(collapsedHtml.includes('仅看结论'));
  assert.ok(collapsedHtml.includes('disabled'));
  assert.equal(renderSubagentContextDrawerHtml(mission, { selectedNodeKey: '' }), '');

  // 7. Drawer lookup by message ID (for synthesis citation chips)
  const drawerByMsgId = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'w-1',
    activeTab: 'output',
  });
  assert.ok(drawerByMsgId.includes('data-mc-drawer-node="step-0"'));
  assert.ok(drawerByMsgId.includes('节点全部在线'));
});

function assertNoNestedButtons(html, label = 'HTML') {
  const tokenRe = /<(\/?)button\b[^>]*>/gi;
  let depth = 0;
  let match;
  while ((match = tokenRe.exec(html)) !== null) {
    if (match[1] === '/') {
      depth -= 1;
      assert.ok(depth >= 0, `${label}: unmatched </button>`);
    } else {
      depth += 1;
      assert.ok(depth <= 1, `${label}: nested <button> detected at index ${match.index}`);
    }
  }
  assert.equal(depth, 0, `${label}: unclosed <button>`);
}

test('diagnoseMissionNodeFailure classifies timeout, quota, executor offline, cancelled, generic failed, and backend-supplied diagnosis', () => {
  // 1. Timeout with real duration (4m01s) and 95 traces + substantive thought
  const traces95 = Array.from({ length: 94 }, (_, i) => ({
    type: 'tool_call',
    tool: 'shell_exec',
    title: `cmd-${i}`,
    status: 'completed',
  }));
  traces95.push({ type: 'thought', detail: '已定位到 nginx upstream 超时配置问题，正在准备写入补丁' });

  const timeoutDiag = diagnoseMissionNodeFailure({
    status: 'blocked',
    step: { stepId: 'step-2', status: 'failed', autoRetryCount: 2 },
    msg: {
      id: 'w-timeout',
      status: 'expired',
      content: '执行失败：Execution timeout after 241s',
      createdAt: '2026-12-11T07:00:00.000Z',
      updatedAt: '2026-12-11T07:04:01.000Z',
      traces: traces95,
    },
  });
  assert.equal(timeoutDiag.category, 'timeout');
  assert.equal(timeoutDiag.label, '执行超时');
  assert.equal(timeoutDiag.shortBadge, '超时 4m01s · 95步');
  assert.equal(timeoutDiag.autoRetryCount, 2);
  assert.equal(timeoutDiag.retryable, true);
  assert.match(timeoutDiag.summary, /4m01s/);
  assert.match(timeoutDiag.summary, /95/);
  assert.match(timeoutDiag.partialFindings, /nginx upstream/);

  // 2. Quota limited
  const quotaDiag = diagnoseMissionNodeFailure({
    status: 'blocked',
    msg: { status: 'failed', meta: { error: 'HTTP 429 rate limit exceeded: insufficient quota' } },
  });
  assert.equal(quotaDiag.category, 'quota_limited');
  assert.equal(quotaDiag.label, '模型额度受限');
  assert.equal(quotaDiag.shortBadge, '配额受限');
  assert.equal(quotaDiag.retryable, true);

  // 3. Executor unavailable
  const offlineDiag = diagnoseMissionNodeFailure({
    status: 'blocked',
    msg: { status: 'failed', content: '执行器离线：connect ECONNREFUSED 127.0.0.1:9001' },
  });
  assert.equal(offlineDiag.category, 'executor_unavailable');
  assert.equal(offlineDiag.label, '执行器离线');
  assert.equal(offlineDiag.shortBadge, '执行器不可用');
  assert.equal(offlineDiag.retryable, true);

  // 4. Cancelled (still manually retryable)
  const cancelledDiag = diagnoseMissionNodeFailure({
    status: 'blocked',
    msg: { status: 'cancelled', content: '任务已中止' },
  });
  assert.equal(cancelledDiag.category, 'cancelled');
  assert.equal(cancelledDiag.label, '已手动中止');
  assert.equal(cancelledDiag.retryable, true);

  // 5. Generic failed strips bare 执行失败： prefix
  const genericDiag = diagnoseMissionNodeFailure({
    status: 'blocked',
    msg: { status: 'failed', content: '执行失败：YAML 语法解析异常（第 42 行）' },
  });
  assert.equal(genericDiag.category, 'failed');
  assert.equal(genericDiag.label, '执行失败');
  assert.doesNotMatch(genericDiag.shortBadge, /^执行失败：/);
  assert.match(genericDiag.summary, /YAML 语法解析异常/);

  // 6. Backend-provided failureDiagnosis passthrough
  const backendDiag = diagnoseMissionNodeFailure({
    status: 'blocked',
    step: {
      stepId: 'step-b',
      failureDiagnosis: {
        category: 'timeout',
        label: '执行超时',
        shortBadge: '超时 2m10s · 18步',
        summary: '后端已诊断：命令长时间未返回',
        partialFindings: '卡在 docker build 步骤',
        retryable: true,
      },
    },
  });
  assert.equal(backendDiag.shortBadge, '超时 2m10s · 18步');
  assert.equal(backendDiag.summary, '后端已诊断：命令长时间未返回');
  assert.equal(backendDiag.partialFindings, '卡在 docker build 步骤');
});

test('extractActiveChiefMission strips legacy English pre-tool narration on liveText and renders blocked retry UI with zero nested buttons', () => {
  const traces95 = Array.from({ length: 94 }, (_, i) => ({
    type: 'tool_call',
    tool: 'read_file',
    title: `read-${i}`,
    status: 'completed',
  }));
  traces95.push({ type: 'thought', detail: '已完成前端样式排查，准备收尾' });

  const planMsg = makePlanMsg({
    id: 'plan-fail',
    batchId: 'batch-fail',
    missionTitle: '修复部署流水线与前端字体',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '采集现状',
        roles: ['operator'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-ok-en'],
        handoffSummary: "I'll start by pulling live status from the cluster. 集群 3 台节点全部健康在线。",
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '代码修复与单测',
        roles: ['developer'],
        dependsOn: ['step-1'],
        status: 'failed',
        autoRetryCount: 1,
        workerMsgIds: ['w-dev-fail'],
      },
      {
        stepIndex: 2,
        stepId: 'step-3',
        title: '纯英文过场清洗测试',
        roles: ['guardian'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-pure-en'],
        handoffSummary: "I'll pull the latest audit logs and inspect firewall rules.",
      },
    ],
  });

  const messages = [
    planMsg,
    {
      id: 'w-ok-en',
      senderType: 'agent',
      roleId: 'operator',
      status: 'completed',
      content: "Now I'll inspect the nodes. 集群健康正常。",
      meta: { collabBatchId: 'batch-fail', collabStepIndex: 0 },
    },
    {
      id: 'w-dev-fail',
      senderType: 'agent',
      roleId: 'developer',
      status: 'expired',
      content: '执行失败：timeout after 241s',
      createdAt: '2026-12-11T07:00:00.000Z',
      updatedAt: '2026-12-11T07:04:01.000Z',
      traces: traces95,
      meta: { collabBatchId: 'batch-fail', collabStepIndex: 1, modelUsed: 'gpt-5' },
    },
    {
      id: 'w-pure-en',
      senderType: 'agent',
      roleId: 'guardian',
      status: 'completed',
      content: "Next, I'll check the ports.",
      meta: { collabBatchId: 'batch-fail', collabStepIndex: 2 },
    },
    {
      id: 'synth-partial',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: '初版验收完成，但开发员步骤超时。',
      meta: { collabBatchId: 'batch-fail', collabStage: 'synthesis', collabPlanMsgId: 'plan-fail' },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  assert.ok(mission);

  // Legacy English pre-tool narration stripped
  const opNode = mission.nodesByKey['step-0'];
  assert.ok(opNode);
  assert.doesNotMatch(opNode.liveText, /I'll start by/i);
  assert.match(opNode.liveText, /集群 3 台节点全部健康在线/);

  const guNode = mission.nodesByKey['step-2'];
  assert.ok(guNode);
  assert.equal(guNode.liveText, '已完成 · 已交接');

  // Blocked developer node shows crisp timeout badge
  const devNode = mission.nodesByKey['step-1'];
  assert.ok(devNode);
  assert.equal(devNode.status, 'blocked');
  assert.equal(devNode.liveText, '超时 4m01s · 95步');

  // Rolling digest surfaces concrete failure reason even when Chief already synthesized
  assert.equal(mission.digest.tone, 'warn');
  assert.match(mission.digest.text, /开发员因执行超时（4m01s · 95步）受阻/);
  assert.match(mission.digest.text, /↻ 重试/);

  // Deck HTML: inline retry button + zero nested <button> tags
  const deckHtml = renderChiefMissionDeckHtml(mission, { selectedNodeKey: 'step-1' });
  assert.ok(deckHtml.includes('class="ac-mc-node-retry-btn"'));
  assert.ok(deckHtml.includes('data-mc-retry-step="1"'));
  assert.ok(deckHtml.includes('data-mc-step-id="step-2"'));
  assert.ok(deckHtml.includes('data-mc-role="developer"'));
  assert.ok(deckHtml.includes('↻ 重试'));
  assertNoNestedButtons(deckHtml, 'MissionDeck');

  // Busy retrying state reflected on both Deck and Drawer
  const retryKey = getMissionRetryStepKey({
    batchId: 'batch-fail',
    stepId: 'step-2',
    stepIndex: 1,
    roleId: 'developer',
    msgId: 'w-dev-fail',
  });
  const busyDeckHtml = renderChiefMissionDeckHtml(mission, {
    retryingStepKeys: new Set([retryKey]),
  });
  assert.ok(busyDeckHtml.includes('ac-mc-node-retry-btn is-busy'));
  assert.ok(busyDeckHtml.includes('重试中…'));
  assertNoNestedButtons(busyDeckHtml, 'BusyMissionDeck');

  // Drawer HTML: prominent .ac-mc-fail-card with diagnosis, auto-retry badge, and retry CTA
  const drawerHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-1',
    activeTab: 'trace',
  });
  assert.ok(drawerHtml.includes('class="ac-mc-fail-card"'));
  assert.ok(drawerHtml.includes('⚠️ 执行超时'));
  assert.ok(drawerHtml.includes('4m01s · 95步'));
  assert.ok(drawerHtml.includes('已自动重试 1 次'));
  assert.ok(drawerHtml.includes('class="ac-mc-fail-retry-btn"'));
  assert.ok(drawerHtml.includes('↻ 重试该步并续接验收'));
  assertNoNestedButtons(drawerHtml, 'MissionDrawer');

  const busyDrawerHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-1',
    activeTab: 'output',
    retryingStepKeys: new Set([retryKey]),
  });
  assert.ok(busyDrawerHtml.includes('ac-mc-fail-retry-btn is-busy'));
  assert.ok(busyDrawerHtml.includes('正在重新派发…'));
  assertNoNestedButtons(busyDrawerHtml, 'BusyMissionDrawer');
});

test('extractActiveChiefMission ignores superseded failedWorkerMsgIds and supersededByRetry synthesis after retry', () => {
  const msgs = [
    { id: 'u1', senderType: 'user', content: '全链路只读体检', createdAt: '2026-12-11T05:40:00Z' },
    {
      id: 'p1',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_plan',
      status: 'completed',
      createdAt: '2026-12-11T05:40:01Z',
      meta: {
        collabBatchId: 'batch_retry_ui',
        workflow: {
          batchId: 'batch_retry_ui',
          missionTitle: '全链路只读体检',
          status: 'running',
          steps: [
            {
              stepIndex: 0,
              stepId: 'step-1',
              title: '开发代码核查',
              roles: ['developer'],
              status: 'in_progress',
              dependsOn: [],
              workerMsgIds: ['w_new'],
              failedWorkerMsgIds: ['w_old_fail'],
              manualRetryCount: 1,
            },
          ],
        },
      },
    },
    {
      id: 'w_old_fail',
      senderType: 'agent',
      roleId: 'developer',
      routeMode: 'steward',
      status: 'failed',
      content: '执行失败：timeout',
      createdAt: '2026-12-11T05:44:00Z',
      updatedAt: '2026-12-11T05:48:01Z',
      meta: { collabBatchId: 'batch_retry_ui', collabStepIndex: 0 },
    },
    {
      id: 's_old',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: '旧版汇总',
      createdAt: '2026-12-11T05:50:00Z',
      meta: { collabBatchId: 'batch_retry_ui', collabPlanMsgId: 'p1', supersededByRetry: true },
    },
    {
      id: 'w_new',
      senderType: 'agent',
      roleId: 'developer',
      routeMode: 'steward',
      status: 'running',
      content: '正在思考中…',
      createdAt: '2026-12-11T08:28:45Z',
      updatedAt: '2026-12-11T08:29:00Z',
      meta: { collabBatchId: 'batch_retry_ui', collabStepIndex: 0 },
    },
  ];
  const m = extractActiveChiefMission(msgs, []);
  assert.ok(m);
  assert.equal(m.isCompleted, false);
  assert.equal(m.synthMsg, null);
  const devNode = m.nodes.find((n) => n.roleId === 'developer');
  assert.equal(devNode.status, 'running');
  assert.equal(devNode.msg.id, 'w_new');
  const synthNode = m.nodes.find((n) => n.kind === 'synthesis');
  assert.equal(synthNode.status, 'waiting');
  assert.ok(m.foldedBatchMsgIds.has('w_old_fail'));
  assert.ok(m.foldedBatchMsgIds.has('s_old'));
});

test('stripLeadingEnglishPreamble removes legacy English narration lines while keeping Markdown intact', () => {
  const md = [
    "I'll start by checking the proxy configuration and running diagnostics.",
    'Let me inspect server/http-utils.mjs first.',
    '',
    '### 安全核查结论',
    '- `TRUSTED_PROXY_IPS` 未配置白名单',
    '- 详见下表',
  ].join('\n');

  const cleaned = stripLeadingEnglishPreamble(md);
  assert.doesNotMatch(cleaned, /I'll start by/i);
  assert.doesNotMatch(cleaned, /Let me inspect/i);
  assert.ok(cleaned.startsWith('### 安全核查结论\n- `TRUSTED_PROXY_IPS`'));

  // Same-line narration before Chinese heading
  const inline = "Now I'll check the nodes. ### 巡检汇总\n一切正常";
  assert.equal(stripLeadingEnglishPreamble(inline), '### 巡检汇总\n一切正常');

  // Pure English fallback should not return empty
  const pureEn = "I'll check the logs right now.";
  assert.equal(stripLeadingEnglishPreamble(pureEn), pureEn);

  // Code fence at start untouched
  const code = '```bash\necho hello\n```';
  assert.equal(stripLeadingEnglishPreamble(code), code);
});

test('unwrapToolOutputPayload unwraps valid JSON, mid-JSON truncated payloads, and exit code headers', () => {
  // 1. Valid JSON output with Command exited header
  const validJson = JSON.stringify({
    output: 'Command exited with code 0.\n\nCommand output:\nline 1\nline 2\t"ok"',
  });
  const res1 = unwrapToolOutputPayload(validJson);
  assert.equal(res1.exitCode, 0);
  assert.equal(res1.text, 'line 1\nline 2\t"ok"');

  // 2. Truncated mid-JSON output (missing closing quote & brace)
  const truncatedJson =
    '{"output": "Command exited with code 1.\\r\\n\\r\\nCommand output:\\r\\nerr: line A\\n\\t\\"quoted\\"\\\\tail';
  const res2 = unwrapToolOutputPayload(truncatedJson);
  assert.equal(res2.exitCode, 1);
  assert.equal(res2.text, 'err: line A\n\t"quoted"\\tail');

  // 3. Separate stdout + stderr JSON object
  const res3 = unwrapToolOutputPayload({ stdout: 'hello', stderr: 'warn msg', exitCode: 0 });
  assert.equal(res3.exitCode, 0);
  assert.match(res3.text, /hello/);
  assert.match(res3.text, /\[stderr\]\nwarn msg/);

  // 4. Plain non-JSON string passes through cleanly
  const res4 = unwrapToolOutputPayload('port 22 open');
  assert.equal(res4.exitCode, null);
  assert.equal(res4.text, 'port 22 open');
});

test('extractRichToolStepsForModal pairs tool_call and tool_result, ignores noise traces, summarizes docker exec, and caps output', () => {
  const longCmd =
    'docker exec homenet-hub sh -c "sed -n \'120,170p\' server/http-utils.mjs && grep -n TRUSTED_PROXY_IPS server/http-utils.mjs"';
  const primaryMsg = {
    id: 'w-rich',
    status: 'completed',
    traces: [
      { type: 'event', title: 'queued', status: 'queued' },
      { type: 'progress', title: 'working' },
      { type: 'tool_call', tool: 'dispatch', title: 'dispatch' },
      { type: 'thought', detail: '先查源码里的代理白名单逻辑' },
      {
        type: 'tool_call',
        callId: 'call-1',
        tool: 'run_command',
        title: 'run_command',
        status: 'completed',
        output: `CommandLine: ${longCmd}\nCwd: /workspace`,
      },
      {
        type: 'tool_result',
        callId: 'call-1',
        tool: 'run_command',
        status: 'completed',
        durationMs: 640,
        output:
          '{"output": "Command exited with code 0.\\n\\nCommand output:\\n141: const TRUSTED_PROXY_IPS = process.env.TRUSTED_PROXY_IPS;\\n142: export function isTrustedProxyIp(ip) {}"}',
      },
      {
        type: 'tool_call',
        callId: 'call-2',
        tool: 'read_file',
        args: JSON.stringify({ Path: 'server/http-utils.mjs', StartLine: 130, EndLine: 160 }),
        status: 'running',
      },
      {
        type: 'tool_result',
        callId: 'call-2',
        tool: 'read_file',
        status: 'failed',
        output: '{"output": "Command exited with code 2.\\n\\nCommand output:\\nENOENT: file not found"}',
      },
    ],
  };

  const steps = extractRichToolStepsForModal(primaryMsg, [], { isRunning: false });
  assert.equal(steps.length, 2);

  assert.equal(steps[0].kindLabel, 'Shell');
  assert.match(steps[0].shortTitle, /docker exec homenet-hub/);
  assert.match(steps[0].shortTitle, /sed\/grep/);
  assert.equal(steps[0].command, longCmd);
  assert.equal(steps[0].exitCode, 0);
  assert.equal(steps[0].status, 'completed');
  assert.equal(steps[0].durationMs, 640);
  assert.match(steps[0].output, /^141: const TRUSTED_PROXY_IPS/);

  assert.equal(steps[1].kindLabel, '读文件');
  assert.match(steps[1].command, /server\/http-utils\.mjs \(L130-160\)/);
  assert.equal(steps[1].exitCode, 2);
  assert.equal(steps[1].status, 'failed');
  assert.equal(steps[1].output, 'ENOENT: file not found');

  // Fallback when primaryMsg.traces is empty
  const fallback = extractRichToolStepsForModal({ id: 'm-empty', status: 'completed', traces: [] }, [
    {
      name: 'model_gateway_chat',
      tool: 'model_gateway_chat',
      status: 'completed',
      detail: '{"output": "Command exited with code 0.\\n\\nCommand output:\\nfallback ok"}',
    },
  ]);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].kindLabel, '模型直连');
  assert.equal(fallback[0].output, 'fallback ok');
  assert.equal(fallback[0].exitCode, 0);
});

test('formatStructuredHandoffHtml strips table noise, splits clauses/numbered points, promotes verdict lead, and safely highlights code', () => {
  const raw = [
    '【有条件通过】核心链路稳定，但存在 2 处代理校验缺口；',
    '| 列1 | 列2 |',
    '|---|---|',
    '--- --- ---',
    '1) server/http-utils.mjs:141 未校验 TRUSTED_PROXY_IPS 2) 172.16.0.0/12 默认信任 3) isTrustedProxyIp 需拦截 <img onerror=alert(1)>',
  ].join('\n');

  const html = formatStructuredHandoffHtml(raw);
  assert.ok(html.includes('<div class="ac-mc-handoff-lead">【有条件通过】'));
  assert.ok(html.includes('<ul class="ac-mc-handoff-list">'));
  assert.equal(html.includes('--- --- ---'), false);
  assert.equal(html.includes('|---|'), false);
  assert.ok(html.includes('<code class="ac-inline-code">server/http-utils.mjs:141</code>'));
  assert.ok(html.includes('<code class="ac-inline-code">TRUSTED_PROXY_IPS</code>'));
  assert.ok(html.includes('<code class="ac-inline-code">172.16.0.0/12</code>'));
  assert.ok(html.includes('<code class="ac-inline-code">isTrustedProxyIp</code>'));
  assert.ok(html.includes('&lt;img onerror=alert(1)&gt;'));
  assert.equal(html.includes('<img'), false);
});

test('renderSubagentContextDrawerHtml renders centered modal shell, default output tab, role stepper, rich trace tab, and structured context tab', () => {
  const planMsg = makePlanMsg({
    id: 'plan-modal',
    batchId: 'batch-modal',
    missionTitle: '代理安全审计',
    status: 'in_progress',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '代码核查',
        roles: ['developer'],
        goal: '定位代理校验源码位置',
        boundary: '只读排查，不改线上文件',
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-dev'],
        handoffSummary: '评审结论：发现 1 处代理校验缺口；1) server/http-utils.mjs:141 需校验 TRUSTED_PROXY_IPS 2) 限制 172.16.0.0/12',
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '安全复核',
        roles: ['guardian'],
        goal: '复核安全风险等级',
        boundary: '不重启容器',
        dependsOn: ['step-1'],
        status: 'in_progress',
        workerMsgIds: ['w-sec'],
      },
    ],
  });

  const messages = [
    planMsg,
    {
      id: 'w-dev',
      senderType: 'agent',
      roleId: 'developer',
      status: 'completed',
      content: "I'll start by checking http-utils.\n\n### 核查报告\n已定位 `server/http-utils.mjs:141`。",
      elapsedMs: 4200,
      usage: { inputTokens: 5100, outputTokens: 3100, totalTokens: 8200 },
      traces: [
        { type: 'thought', detail: '第一段思路\n\n第二段结论' },
        {
          type: 'tool_call',
          callId: 'c1',
          tool: 'run_command',
          output: 'CommandLine: docker exec homenet-hub sh -c "grep -n TRUSTED_PROXY server/http-utils.mjs"',
          status: 'running',
        },
        {
          type: 'tool_result',
          callId: 'c1',
          tool: 'run_command',
          status: 'completed',
          durationMs: 510,
          output: '{"output": "Command exited with code 0.\\n\\nCommand output:\\n141: TRUSTED_PROXY_IPS"}',
        },
      ],
      meta: { collabBatchId: 'batch-modal', collabStepIndex: 0, modelUsed: 'gpt-5' },
    },
    {
      id: 'w-sec',
      senderType: 'agent',
      roleId: 'guardian',
      status: 'running',
      content: '',
      traces: [
        { type: 'thought', detail: '正在核对信任网段与 X-Forwarded-For 处理' },
        { type: 'tool_call', callId: 'c2', tool: 'run_command', title: '检查 nginx 反代头', status: 'running' },
      ],
      meta: { collabBatchId: 'batch-modal', collabStepIndex: 1, modelUsed: 'claude-sonnet-4' },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  assert.ok(mission);

  // 1. Default tab is now 'output' + modal shell + stepper + tab order + preamble stripped + copy button
  const defaultModalHtml = renderSubagentContextDrawerHtml(mission, { selectedNodeKey: 'step-0' });
  assert.ok(defaultModalHtml.includes('class="ac-mc-modal-backdrop" data-mc-modal-backdrop="1"'));
  assert.ok(defaultModalHtml.includes('class="ac-mc-drawer ac-mc-modal" id="acMissionDrawer"'));
  assert.ok(defaultModalHtml.includes('data-mc-drawer-pane="output"'));
  assert.ok(defaultModalHtml.includes('class="ac-mc-modal-stepper"'));
  assert.ok(defaultModalHtml.includes('ac-mc-stepper-item is-done is-current" data-mc-modal-switch="step-0"'));
  assert.ok(defaultModalHtml.includes('data-mc-modal-switch="plan"'));
  assert.ok(defaultModalHtml.includes('data-mc-modal-switch="step-1"'));
  assert.ok(defaultModalHtml.includes('data-mc-copy-output="1"'));
  assert.ok(defaultModalHtml.includes('class="ac-mc-output-md ac-msg-text"'));
  assert.equal(defaultModalHtml.includes("I'll start by checking http-utils."), false);
  assert.ok(defaultModalHtml.includes('核查报告'));
  // Tab order: output -> trace -> context
  const idxOut = defaultModalHtml.indexOf('data-mc-drawer-tab="output"');
  const idxTrace = defaultModalHtml.indexOf('data-mc-drawer-tab="trace"');
  const idxCtx = defaultModalHtml.indexOf('data-mc-drawer-tab="context"');
  assert.ok(idxOut > 0 && idxOut < idxTrace && idxTrace < idxCtx);
  assertNoNestedButtons(defaultModalHtml, 'DefaultOutputModal');

  // 2. First node disables prev button, enables next button
  const firstNodeHtml = renderSubagentContextDrawerHtml(mission, { selectedNodeKey: 'plan' });
  assert.match(firstNodeHtml, /data-mc-modal-switch=""[^>]*aria-label="上一个角色"[^>]*disabled/);
  assert.match(firstNodeHtml, /data-mc-modal-switch="step-0"[^>]*aria-label="下一个角色"/);

  // 3. Running node output tab shows live running box + switch-to-trace button
  const runningOutHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-1',
    activeTab: 'output',
  });
  assert.ok(runningOutHtml.includes('ac-mc-running-box'));
  assert.ok(runningOutHtml.includes('检查 nginx 反代头'));
  assert.ok(runningOutHtml.includes('class="ac-mc-switch-tab-btn" data-mc-drawer-tab="trace"'));
  assertNoNestedButtons(runningOutHtml, 'RunningOutputModal');

  // 4. Trace tab puts Thinking + Tools BEFORE collapsible Upstream Handoff, with exit code badge & separate cmd/out blocks
  const traceModalHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-1',
    activeTab: 'trace',
  });
  const thinkIdx = traceModalHtml.indexOf('class="ac-mc-think-sec"');
  const toolsIdx = traceModalHtml.indexOf('class="ac-mc-tools-sec"');
  const upstreamIdx = traceModalHtml.indexOf('<details class="ac-mc-upstream-details">');
  assert.ok(thinkIdx > 0 && toolsIdx > thinkIdx && upstreamIdx > toolsIdx);
  assert.ok(traceModalHtml.includes('上游交接输入 · 来自 开发员（点击展开）'));
  assert.ok(traceModalHtml.includes('<div class="ac-mc-handoff-lead">评审结论：'));
  assertNoNestedButtons(traceModalHtml, 'TraceModal');

  const devTraceHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'trace',
  });
  assert.ok(devTraceHtml.includes('<p>第一段思路</p><p>第二段结论</p>'));
  assert.ok(devTraceHtml.includes('class="ac-mc-tool-badge is-shell">Shell</span>'));
  assert.ok(devTraceHtml.includes('class="ac-mc-tool-exit is-ok">exit 0</span>'));
  assert.ok(devTraceHtml.includes('class="ac-mc-tool-cmd"'));
  assert.ok(devTraceHtml.includes('class="ac-mc-tool-out"'));
  assert.ok(devTraceHtml.includes('141: TRUSTED_PROXY_IPS'));
  assert.equal(devTraceHtml.includes('Command exited with code 0.'), false);

  // 5. Context tab shows compact KPI strip, side-by-side Goal/Boundary pair, clickable dependency pill, and structured handoff
  const ctxStep0Html = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'context',
  });
  assert.ok(ctxStep0Html.includes('class="ac-mc-ctx-pair"'));
  assert.ok(ctxStep0Html.includes('8.2k'));
  assert.ok(ctxStep0Html.includes('入 5.1k · 出 3.1k'));
  assert.ok(ctxStep0Html.includes('<div class="ac-mc-handoff-lead">评审结论：'));
  assert.ok(ctxStep0Html.includes('<code class="ac-inline-code">server/http-utils.mjs:141</code>'));
  assertNoNestedButtons(ctxStep0Html, 'ContextStep0Modal');

  const ctxStep1Html = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-1',
    activeTab: 'context',
  });
  assert.ok(ctxStep1Html.includes('class="ac-mc-dep-pill is-clickable is-done" data-mc-modal-switch="step-0"'));
  assertNoNestedButtons(ctxStep1Html, 'ContextStep1Modal');
});

test('running placeholder content renders live running box instead of complete output and suppresses bogus placeholder token estimates', () => {
  assert.equal(isRunningPlaceholderContent('正在思考中…'), true);
  assert.equal(isRunningPlaceholderContent('思考中...'), true);
  assert.equal(isRunningPlaceholderContent('Thinking...'), true);
  assert.equal(isRunningPlaceholderContent('### 巡检结论\n一切正常'), false);

  const planMsg = makePlanMsg({
    id: 'plan-placeholder',
    batchId: 'batch-placeholder',
    missionTitle: '前后端一致性巡检',
    status: 'in_progress',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '排查前后端状态机',
        roles: ['developer'],
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: ['w-run-ph'],
      },
    ],
  });

  const messages = [
    planMsg,
    {
      id: 'w-run-ph',
      senderType: 'agent',
      roleId: 'developer',
      status: 'running',
      content: '正在思考中…',
      tokenEst: 5,
      traces: [
        { type: 'thought', detail: '正在核对 SSE 推送与前端状态机' },
        { type: 'tool_call', callId: 'tc-1', tool: 'run_command', title: '检查 agent-chat.js', status: 'running' },
      ],
      meta: { collabBatchId: 'batch-placeholder', collabStepIndex: 0, modelUsed: 'claude-opus-4' },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  const outHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'output',
    resolveMessageUsageTokens: (m) => ({ totalTokens: m.tokenEst || null, isEstimated: true, unmetered: false }),
  });
  assert.ok(outHtml.includes('ac-mc-running-box'));
  assert.equal(outHtml.includes('约 6 字'), false);
  assert.equal(outHtml.includes('data-mc-copy-output="1"'), false);
  assert.equal(outHtml.includes('5 tok'), false);

  const ctxHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'context',
    resolveMessageUsageTokens: (m) => ({ totalTokens: m.tokenEst || null, isEstimated: true, unmetered: false }),
  });
  assert.ok(ctxHtml.includes('计费中…'));
  assert.equal(ctxHtml.includes('5（估）'), false);

  const traceHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'trace',
  });
  assert.ok(traceHtml.includes('data-mc-tool-key="tc-1"'));
});

test('extractActiveChiefMission filters English -ing/retry/imperative narration and raw shell snippets from liveText and digest', () => {
  const planMsg = makePlanMsg({
    id: 'plan-en-shell',
    batchId: 'batch-en-shell',
    missionTitle: '全栈链路体检',
    status: 'in_progress',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '检查容器资源',
        roles: ['operator'],
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: ['w-shell'],
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '排查状态机一致',
        roles: ['developer'],
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: ['w-ing'],
      },
    ],
  });

  const messages = [
    planMsg,
    {
      id: 'w-shell',
      senderType: 'agent',
      roleId: 'operator',
      status: 'running',
      content: '正在思考中…',
      traces: [
        {
          type: 'tool_call',
          tool: 'run_command',
          title: 'cd /tmp; C=homenet-hub; F=/app/server/routes/agent-chat.mjs; grep -n status $F',
          status: 'running',
        },
      ],
      meta: { collabBatchId: 'batch-en-shell', collabStepIndex: 0 },
    },
    {
      id: 'w-ing',
      senderType: 'agent',
      roleId: 'developer',
      status: 'running',
      content: '正在思考中…',
      traces: [
        { type: 'thought', detail: "I'm checking that the mutation broadcasts SSE events properly" },
      ],
      meta: { collabBatchId: 'batch-en-shell', collabStepIndex: 1, liveThought: 'This is a retry of step 2.' },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  const opNode = mission.nodesByKey['step-0'];
  const devNode = mission.nodesByKey['step-1'];
  assert.doesNotMatch(opNode.liveText, /cd \/tmp|C=homenet-hub/);
  assert.doesNotMatch(devNode.liveText, /I'm checking|This is a retry/i);
  assert.equal(devNode.liveText, '正在执行…');
  assert.doesNotMatch(mission.digest.text, /I'm checking|cd \/tmp/i);

  // Imperative English and -ing preambles stripped before Chinese Markdown
  const cleaned1 = stripLeadingEnglishPreamble("I'm checking the route handlers.\nNow write the audit summary.\n\n### 审计结论\n一切正常");
  assert.equal(cleaned1, '### 审计结论\n一切正常');
  const cleaned2 = stripLeadingEnglishPreamble('This is a retry of the audit step.\n\n### 复核结果\n通过');
  assert.equal(cleaned2, '### 复核结果\n通过');
});

test('formatStructuredHandoffHtml strips bare section headers, double punctuation, and file:// markdown links', () => {
  const raw =
    '结论；本次核查完成，无 Critical 问题。；另外发现 2 项中风险集中在：；缺陷定位；1) [`server/routes/agent-chat.mjs:8883`](file:///app/server/routes/agent-chat.mjs#L8883) 存在 **LIMIT 8** 截断 2) [http-utils.mjs](file:///app/server/http-utils.mjs) 网段解析异常';
  const html = formatStructuredHandoffHtml(raw);
  assert.equal(html.includes('<li>结论</li>'), false);
  assert.equal(html.includes('<li>缺陷定位</li>'), false);
  assert.equal(html.includes('。；'), false);
  assert.equal(html.includes('：；'), false);
  assert.equal(html.includes('file:///'), false);
  assert.equal(html.includes('**LIMIT 8**'), false);
  assert.ok(html.includes('<code class="ac-inline-code">server/routes/agent-chat.mjs:8883</code>'));
  assert.ok(html.includes('<code class="ac-inline-code">http-utils.mjs</code>'));
});

test('recovered auto-retry step shows retry history note in context tab, maps failedWorkerMsgIds, and isolates earlier batch stepper', () => {
  const earlierPlan = makePlanMsg({
    id: 'plan-old-b',
    batchId: 'batch-old-b',
    missionTitle: '旧批次任务',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '旧步骤',
        roles: ['operator'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-old-b1'],
        handoffSummary: '旧批次交接完成',
      },
    ],
  });

  const latestPlan = makePlanMsg({
    id: 'plan-new-b',
    batchId: 'batch-new-b',
    missionTitle: '新批次重试恢复',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '开发排查',
        roles: ['developer'],
        dependsOn: [],
        status: 'done',
        autoRetryCount: 1,
        failedWorkerMsgIds: ['w-new-fail'],
        workerMsgIds: ['w-new-ok'],
        handoffSummary: '排查完成并闭环',
      },
    ],
  });

  const messages = [
    earlierPlan,
    { id: 'w-old-b1', senderType: 'agent', roleId: 'operator', status: 'completed', content: '旧产出', meta: { collabBatchId: 'batch-old-b', collabStepIndex: 0 } },
    { id: 's-old-b', senderType: 'agent', roleId: 'chief', routeMode: 'steward_synthesis', status: 'completed', content: '旧汇总', meta: { collabBatchId: 'batch-old-b', collabPlanMsgId: 'plan-old-b' } },
    latestPlan,
    { id: 'w-new-fail', senderType: 'agent', roleId: 'developer', status: 'expired', content: 'timeout', meta: { collabBatchId: 'batch-new-b', collabStepIndex: 0 } },
    { id: 'w-new-ok', senderType: 'agent', roleId: 'developer', status: 'completed', content: '### 重试后产出\n正常闭环', meta: { collabBatchId: 'batch-new-b', collabStepIndex: 0 } },
    { id: 's-new-b', senderType: 'agent', roleId: 'chief', routeMode: 'steward_synthesis', status: 'completed', content: '新汇总', meta: { collabBatchId: 'batch-new-b', collabPlanMsgId: 'plan-new-b' } },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  // 1. Superseded failedWorkerMsgId still resolves to active step node for right-panel jumps
  assert.equal(mission.allNodesByMsgId.get('w-new-fail'), mission.nodesByKey['step-0']);

  // 2. Context tab renders recovered retry note
  const ctxHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'context',
  });
  assert.ok(ctxHtml.includes('class="ac-mc-retry-note"'));
  assert.ok(ctxHtml.includes('↻ 重试已恢复'));
  assert.ok(ctxHtml.includes('自动重试 1 次'));
  assert.ok(ctxHtml.includes('已替代 1 次历史失败尝试'));

  // 3. Earlier batch node modal uses earlier batch's stepper (NOT featured batch's developer step!)
  const oldModalHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'w-old-b1',
    activeTab: 'output',
  });
  assert.ok(oldModalHtml.includes('旧产出'));
  assert.ok(oldModalHtml.includes('data-mc-modal-switch="batch-old-b::plan"'));
  assert.ok(oldModalHtml.includes('data-mc-modal-switch="batch-old-b::step-0"'));
  assert.equal(oldModalHtml.includes('开发排查'), false);
});

test('renderChiefMissionDeckHtml defaults to compact 44px pinned bar with direct-clickable mini chips, floating overlay panel, and inline bar retry/redline actions', () => {
  // 1. Parallel running mission — default collapsed omits opts.collapsed
  const parallelPlan = makePlanMsg({
    id: 'plan-bar-par',
    batchId: 'batch-bar-par',
    missionTitle: '并行排查链路与安全基线',
    status: 'in_progress',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '链路检测',
        roles: ['operator'],
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: ['w-par-op'],
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '端口审计',
        roles: ['guardian'],
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: ['w-par-gu'],
      },
    ],
  });
  const parallelMission = extractActiveChiefMission(
    [
      parallelPlan,
      {
        id: 'w-par-op',
        senderType: 'agent',
        roleId: 'operator',
        status: 'running',
        traces: [{ type: 'tool_call', tool: 'ping', title: '检测出口丢包', status: 'running' }],
        meta: { collabBatchId: 'batch-bar-par', collabStepIndex: 0 },
      },
      {
        id: 'w-par-gu',
        senderType: 'agent',
        roleId: 'guardian',
        status: 'running',
        traces: [{ type: 'tool_call', tool: 'fw_check', title: '扫描防火墙', status: 'running' }],
        meta: { collabBatchId: 'batch-bar-par', collabStepIndex: 1 },
      },
    ],
    ROLES,
    { usedTokens: 2400, budgetTokens: 16000 }
  );

  const defaultCollapsedHtml = renderChiefMissionDeckHtml(parallelMission, { selectedNodeKey: 'step-0' });
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-card is-collapsed is-tone-live"'));
  assert.ok(defaultCollapsedHtml.includes('<header class="ac-mc-head ac-mc-bar" data-mc-head="1">'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-bar-l"'));
  assert.ok(defaultCollapsedHtml.includes('<span class="ac-mc-live-dot" aria-hidden="true"></span><span>并行协同</span><span class="ac-mc-badge-ratio">0/3</span>'));
  assert.ok(defaultCollapsedHtml.includes('运维专员 + 安全官 并行执行中'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-mini-nodes"'));
  // Mini chips exclude 'plan', include steps + '总验收' synthesis chip, and carry direct data-mc-node hooks
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-mini-chip is-running is-selected" data-mc-node="step-0" data-mc-kind="step" data-mc-msg="w-par-op"'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-mini-chip is-running" data-mc-node="step-1" data-mc-kind="step" data-mc-msg="w-par-gu"'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-mini-chip is-waiting" data-mc-node="synthesis" data-mc-kind="synthesis"'));
  assert.ok(defaultCollapsedHtml.includes('<span class="ac-mc-mini-label">总验收</span>'));
  assert.equal(/ac-mc-mini-chip[^>]*data-mc-node="plan"/.test(defaultCollapsedHtml), false);
  // Collapse toggle & floating overlay panel structure
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-btn ac-mc-btn-collapse" data-mc-toggle-collapse="1" aria-expanded="false">拓扑 ▾</button>'));
  assert.ok(defaultCollapsedHtml.includes('<div class="ac-mc-body ac-mc-overlay-panel">'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-overlay-head"'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-overlay-title-wrap"'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-overlay-title"'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-overlay-actions"'));
  assert.ok(defaultCollapsedHtml.includes('data-mc-toggle-raw="1"'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-btn ac-mc-overlay-close" data-mc-toggle-collapse="1" aria-label="收起拓扑浮层">✕</button>'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-dag-wrap"'));
  assert.ok(defaultCollapsedHtml.includes('class="ac-mc-digest is-tone-live"'));
  assertNoNestedButtons(defaultCollapsedHtml, 'DefaultCollapsedParallelBar');

  // Expanded overlay state
  const expandedHtml = renderChiefMissionDeckHtml(parallelMission, { collapsed: false, showRawStream: true });
  assert.ok(expandedHtml.includes('class="ac-mc-card is-expanded is-tone-live"'));
  assert.ok(expandedHtml.includes('class="ac-mc-btn ac-mc-btn-collapse is-active" data-mc-toggle-collapse="1" aria-expanded="true">收起拓扑 ▴</button>'));
  assert.ok(expandedHtml.includes('class="ac-mc-btn ac-mc-btn-raw is-active" data-mc-toggle-raw="1">仅看结论</button>'));
  assertNoNestedButtons(expandedHtml, 'ExpandedParallelOverlay');

  // 2. Blocked mission renders inline retry button right on the 44px bar (even when collapsed) with zero nested buttons
  const blockedPlan = makePlanMsg({
    id: 'plan-bar-blk',
    batchId: 'batch-bar-blk',
    missionTitle: '发布脚本核查',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '代码构建',
        roles: ['developer'],
        dependsOn: [],
        status: 'failed',
        workerMsgIds: ['w-blk-dev'],
      },
    ],
  });
  const blockedMission = extractActiveChiefMission(
    [
      blockedPlan,
      {
        id: 'w-blk-dev',
        senderType: 'agent',
        roleId: 'developer',
        status: 'expired',
        content: '执行失败：timeout after 120s',
        createdAt: '2026-12-11T07:00:00.000Z',
        updatedAt: '2026-12-11T07:02:00.000Z',
        meta: { collabBatchId: 'batch-bar-blk', collabStepIndex: 0 },
      },
    ],
    ROLES
  );

  const blockedBarHtml = renderChiefMissionDeckHtml(blockedMission);
  assert.ok(blockedBarHtml.includes('class="ac-mc-card is-collapsed is-tone-warn"'));
  assert.ok(blockedBarHtml.includes('<span>有阻塞</span><span class="ac-mc-badge-ratio">0/2</span>'));
  assert.ok(blockedBarHtml.includes('开发员 受阻 · 超时 2m00s'));
  assert.ok(blockedBarHtml.includes('class="ac-mc-bar-retry-btn" data-mc-retry-step="1" data-mc-batch="batch-bar-blk" data-mc-step-id="step-1" data-mc-step-index="0" data-mc-role="developer" data-mc-msg="w-blk-dev"'));
  assertNoNestedButtons(blockedBarHtml, 'BlockedBarWithInlineRetry');

  const retryKey = getMissionRetryStepKey({
    batchId: 'batch-bar-blk',
    stepId: 'step-1',
    stepIndex: 0,
    roleId: 'developer',
    msgId: 'w-blk-dev',
  });
  const busyBlockedBarHtml = renderChiefMissionDeckHtml(blockedMission, {
    retryingStepKeys: new Set([retryKey]),
  });
  assert.ok(busyBlockedBarHtml.includes('class="ac-mc-bar-retry-btn is-busy"'));
  assertNoNestedButtons(busyBlockedBarHtml, 'BusyBlockedBarWithInlineRetry');

  // 3. Pending redline mission renders compact inline redline actions right on the 44px bar
  const redlinePlan = makePlanMsg({
    id: 'plan-bar-rl',
    batchId: 'batch-bar-rl',
    missionTitle: '高危防火墙变更',
    status: 'awaiting_user_approval',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '规则审查',
        roles: ['guardian'],
        dependsOn: [],
        status: 'awaiting_user_approval',
        workerMsgIds: ['w-rl-gu'],
      },
    ],
  });
  const redlineMission = extractActiveChiefMission(
    [
      redlinePlan,
      {
        id: 'w-rl-gu',
        senderType: 'agent',
        roleId: 'guardian',
        status: 'completed',
        content: '需要审批',
        meta: {
          collabBatchId: 'batch-bar-rl',
          collabStepIndex: 0,
          pendingApproval: { reason: '清空公网入站规则', risk: '可能断开管理通道' },
        },
      },
    ],
    ROLES
  );
  const redlineBarHtml = renderChiefMissionDeckHtml(redlineMission);
  assert.ok(redlineBarHtml.includes('<span>待审批</span><span class="ac-mc-badge-ratio">0/2</span>'));
  assert.ok(redlineBarHtml.includes('红线审批待确认 · 清空公网入站规则'));
  assert.ok(redlineBarHtml.includes('class="ac-mc-bar-redline" data-redline-bar="w-rl-gu"'));
  assert.ok(redlineBarHtml.includes('class="ac-mc-redline-btn ac-mc-bar-redline-btn is-approve" data-redline-decide="approve"'));
  assert.ok(redlineBarHtml.includes('class="ac-mc-redline-btn ac-mc-bar-redline-btn is-reject" data-redline-decide="reject"'));
  assertNoNestedButtons(redlineBarHtml, 'RedlineBarWithInlineActions');
});

test('batchBySynthMsgId stores full historical snapshots with elapsedMs/totalTokens/keyPrefix isolation so Turn 1 and Turn 2 modals never collide', () => {
  const turn1Plan = makePlanMsg({
    id: 'plan-t1',
    batchId: 'batch-t1',
    missionTitle: '第一轮：容器巡检',
    status: 'completed',
    updatedAt: '2026-12-11T06:00:00.000Z',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '检查 Docker 节点健康与磁盘水位',
        roles: ['operator'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-t1-op'],
        handoffSummary: 'Turn 1 运维结论：全部容器正常',
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '审计对外暴露端口与规则',
        roles: ['guardian'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-t1-gu'],
        handoffSummary: 'Turn 1 安全结论：无异常暴露',
      },
    ],
  });
  turn1Plan.createdAt = '2026-12-11T06:00:00.000Z';

  const turn2Plan = makePlanMsg({
    id: 'plan-t2',
    batchId: 'batch-t2',
    missionTitle: '第二轮：前端样式回归',
    status: 'completed',
    updatedAt: '2026-12-11T07:00:00.000Z',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '检查样式与组件渲染逻辑',
        roles: ['developer'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-t2-dev'],
        handoffSummary: 'Turn 2 开发结论：样式无回归',
      },
    ],
  });

  const messages = [
    { id: 'u-t1', senderType: 'user', content: '做一次容器与端口巡检' },
    turn1Plan,
    {
      id: 'w-t1-op',
      senderType: 'agent',
      roleId: 'operator',
      status: 'completed',
      content: '### Turn 1 运维报告\n容器全部 healthy。',
      elapsedMs: 70000,
      usage: { inputTokens: 8000, outputTokens: 2000, totalTokens: 10000 },
      traces: [
        { type: 'tool_call', callId: 't1-c1', tool: 'run_command', title: 'docker ps', status: 'completed' },
        { type: 'tool_result', callId: 't1-c1', tool: 'run_command', status: 'completed', output: 'ok' },
        { type: 'tool_call', callId: 't1-c2', tool: 'run_command', title: 'df -h', status: 'completed' },
        { type: 'tool_result', callId: 't1-c2', tool: 'run_command', status: 'completed', output: 'ok' },
      ],
      meta: { collabBatchId: 'batch-t1', collabStepIndex: 0 },
    },
    {
      id: 'w-t1-gu',
      senderType: 'agent',
      roleId: 'guardian',
      status: 'completed',
      content: '### Turn 1 安全报告\n端口合规。',
      elapsedMs: 30000,
      usage: { inputTokens: 9000, outputTokens: 3000, totalTokens: 12000 },
      meta: { collabBatchId: 'batch-t1', collabStepIndex: 1 },
    },
    {
      id: 'synth-t1',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: 'Turn 1 总验收通过。',
      createdAt: '2026-12-11T06:01:30.000Z',
      updatedAt: '2026-12-11T06:01:42.000Z',
      usage: { inputTokens: 4000, outputTokens: 1000, totalTokens: 5000 },
      meta: { collabBatchId: 'batch-t1', collabStage: 'synthesis', collabPlanMsgId: 'plan-t1' },
    },
    { id: 'u-t2', senderType: 'user', content: '再看下前端样式' },
    turn2Plan,
    {
      id: 'w-t2-dev',
      senderType: 'agent',
      roleId: 'developer',
      status: 'completed',
      content: '### Turn 2 开发报告\nCSS 一切正常。',
      elapsedMs: 18500,
      usage: { totalTokens: 4500 },
      meta: { collabBatchId: 'batch-t2', collabStepIndex: 0 },
    },
    {
      id: 'synth-t2',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: 'Turn 2 总验收通过。',
      usage: { totalTokens: 1500 },
      meta: { collabBatchId: 'batch-t2', collabStage: 'synthesis', collabPlanMsgId: 'plan-t2' },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  assert.ok(mission);
  assert.equal(mission.batchId, 'batch-t2');
  assert.equal(mission.batchBySynthMsgId.size, 2);

  // Turn 1 historical snapshot verification
  const snap1 = mission.batchBySynthMsgId.get('synth-t1');
  assert.ok(snap1);
  assert.equal(snap1.batchId, 'batch-t1');
  assert.equal(snap1.planMsgId, 'plan-t1');
  assert.equal(snap1.synthMsgId, 'synth-t1');
  assert.equal(snap1.planMsg.id, 'plan-t1');
  assert.equal(snap1.synthMsg.id, 'synth-t1');
  assert.equal(snap1.workflow.batchId, 'batch-t1');
  assert.equal(snap1.digest.tone, 'done');
  assert.equal(snap1.nodes.length, 4);
  assert.equal(snap1.workerNodes.length, 2);
  assert.equal(snap1.doneCount, 3);
  assert.equal(snap1.totalCount, 3);
  assert.equal(snap1.isCompleted, true);
  assert.equal(snap1.pendingRedline, null);
  assert.equal(snap1.elapsedMs, 102000); // 1m42s wall-clock from planMsg.createdAt to synthMsg.updatedAt
  assert.equal(snap1.totalTokens, 27000); // 10k + 12k + 5k
  assert.equal(snap1.keyPrefix, 'batch-t1::');

  // Turn 2 featured snapshot verification (falls back to worker elapsedMs when synthMsg has no timestamps)
  const snap2 = mission.batchBySynthMsgId.get('synth-t2');
  assert.ok(snap2);
  assert.equal(snap2.batchId, 'batch-t2');
  assert.equal(snap2.keyPrefix, '');
  assert.equal(snap2.elapsedMs, 18500);
  assert.equal(snap2.totalTokens, 6000); // 4.5k + 1.5k
  assert.equal(snap2.doneCount, 2);
  assert.equal(snap2.totalCount, 2);
  assert.equal(snap2.isCompleted, true);

  // Clicking Turn 1 prefixed key opens Turn 1 modal & Turn 1 stepper (isolated from Turn 2)
  const turn1ModalHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'batch-t1::step-0',
    activeTab: 'output',
  });
  assert.ok(turn1ModalHtml.includes('Turn 1 运维报告'));
  assert.ok(turn1ModalHtml.includes('data-mc-modal-switch="batch-t1::plan"'));
  assert.ok(turn1ModalHtml.includes('data-mc-modal-switch="batch-t1::step-0"'));
  assert.ok(turn1ModalHtml.includes('data-mc-modal-switch="batch-t1::step-1"'));
  assert.ok(turn1ModalHtml.includes('data-mc-modal-switch="batch-t1::synthesis"'));
  assert.equal(turn1ModalHtml.includes('Turn 2 开发报告'), false);

  // Clicking Turn 2 unprefixed key opens Turn 2 modal & Turn 2 stepper
  const turn2ModalHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    activeTab: 'output',
  });
  assert.ok(turn2ModalHtml.includes('Turn 2 开发报告'));
  assert.ok(turn2ModalHtml.includes('data-mc-modal-switch="step-0"'));
  assert.equal(turn2ModalHtml.includes('Turn 1 运维报告'), false);

  // Completed live deck overlay omits redundant green .ac-mc-digest banner and uses asymmetric DAG
  const completedDeckHtml = renderChiefMissionDeckHtml(mission, { collapsed: false });
  assert.ok(completedDeckHtml.includes('class="ac-mc-dag-stage is-asymmetric"'));
  assert.ok(completedDeckHtml.includes('class="ac-mc-anchor-node is-done"'));
  assert.equal(completedDeckHtml.includes('class="ac-mc-digest'), false);
  assertNoNestedButtons(completedDeckHtml, 'CompletedAsymmetricDeck');
});

test('renderInlineMissionRunStripHtml renders collapsed strip, expanded asymmetric DAG without completed digest banner, and partial-blocked warning state', () => {
  const planDone = makePlanMsg({
    id: 'plan-inline-1',
    batchId: 'batch-inline-1',
    missionTitle: '全链路验收',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '检查网关与上游服务可用性',
        roles: ['operator'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-in-1'],
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '复核安全基线与证书有效期',
        roles: ['guardian'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-in-2'],
      },
    ],
  });
  planDone.createdAt = '2026-12-11T08:00:00.000Z';

  const planSecond = makePlanMsg({
    id: 'plan-inline-2',
    batchId: 'batch-inline-2',
    missionTitle: '第二轮部分受阻',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '构建验证',
        roles: ['developer'],
        dependsOn: [],
        status: 'failed',
        workerMsgIds: ['w-in-fail'],
      },
    ],
  });

  const messages = [
    planDone,
    {
      id: 'w-in-1',
      senderType: 'agent',
      roleId: 'operator',
      status: 'completed',
      content: '网关正常',
      elapsedMs: 70000,
      usage: { totalTokens: 15000 },
      traces: [
        { type: 'tool_call', callId: 'c1', tool: 'run_command', title: 'curl health', status: 'completed' },
        { type: 'tool_result', callId: 'c1', tool: 'run_command', status: 'completed', output: '200 OK' },
        { type: 'tool_call', callId: 'c2', tool: 'read_file', title: 'nginx.conf', status: 'completed' },
        { type: 'tool_result', callId: 'c2', tool: 'read_file', status: 'completed', output: 'ok' },
      ],
      meta: { collabBatchId: 'batch-inline-1', collabStepIndex: 0 },
    },
    {
      id: 'w-in-2',
      senderType: 'agent',
      roleId: 'guardian',
      status: 'completed',
      content: '证书有效',
      elapsedMs: 32000,
      usage: { totalTokens: 12000 },
      meta: { collabBatchId: 'batch-inline-1', collabStepIndex: 1 },
    },
    {
      id: 'synth-inline-1',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: '全部通过',
      updatedAt: '2026-12-11T08:01:42.000Z',
      meta: { collabBatchId: 'batch-inline-1', collabStage: 'synthesis', collabPlanMsgId: 'plan-inline-1' },
    },
    planSecond,
    {
      id: 'w-in-fail',
      senderType: 'agent',
      roleId: 'developer',
      status: 'expired',
      content: '执行失败：timeout after 90s',
      createdAt: '2026-12-11T08:10:00.000Z',
      updatedAt: '2026-12-11T08:11:30.000Z',
      meta: { collabBatchId: 'batch-inline-2', collabStepIndex: 0 },
    },
    {
      id: 'synth-inline-2',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: '初版验收完成，存在超时步骤。',
      meta: { collabBatchId: 'batch-inline-2', collabStage: 'synthesis', collabPlanMsgId: 'plan-inline-2' },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  const snapDone = mission.batchBySynthMsgId.get('synth-inline-1');
  const snapBlocked = mission.batchBySynthMsgId.get('synth-inline-2');

  // 1. Collapsed completed strip (historical Turn 1 with keyPrefix!)
  const collapsedHtml = renderInlineMissionRunStripHtml(snapDone, { expanded: false });
  assert.ok(collapsedHtml.includes('class="ac-inline-run-wrap" data-mc-inline-batch="batch-inline-1"'));
  assert.ok(collapsedHtml.includes('class="ac-inline-run-badge is-done">✓ 3/3 已闭环</span>'));
  assert.ok(collapsedHtml.includes('class="ac-inline-run-chip is-done" data-mc-node="batch-inline-1::step-0"'));
  assert.ok(collapsedHtml.includes('class="ac-inline-run-chip is-done" data-mc-node="batch-inline-1::step-1"'));
  assert.ok(collapsedHtml.includes('class="ac-inline-run-meta">· 1m42s · 27.0k tok</span>'));
  assert.ok(collapsedHtml.includes('data-mc-toggle-inline-dag="batch-inline-1" aria-expanded="false">拓扑 ▾</button>'));
  assert.equal(collapsedHtml.includes('ac-inline-dag-panel'), false);
  assertNoNestedButtons(collapsedHtml, 'InlineRunStripCollapsed');

  // 2. Expanded completed strip — asymmetric wide-card DAG, compact 104px anchors, no green digest banner
  const expandedHtml = renderInlineMissionRunStripHtml(snapDone, {
    expanded: true,
    selectedNodeKey: 'batch-inline-1::step-0',
  });
  assert.ok(expandedHtml.includes('class="ac-inline-run-wrap is-expanded"'));
  assert.ok(expandedHtml.includes('data-mc-toggle-inline-dag="batch-inline-1" aria-expanded="true">收起拓扑 ▴</button>'));
  assert.ok(expandedHtml.includes('class="ac-inline-dag-panel"'));
  assert.ok(expandedHtml.includes('class="ac-mc-dag-stage is-asymmetric"'));
  assert.ok(expandedHtml.includes('grid-template-columns:104px minmax(200px, 1fr) 104px;'));
  assert.ok(expandedHtml.includes('class="ac-mc-anchor-node is-done" data-mc-node="batch-inline-1::plan"'));
  assert.ok(expandedHtml.includes('class="ac-mc-anchor-label">派单</span>'));
  assert.ok(expandedHtml.includes('class="ac-mc-anchor-node is-done" data-mc-node="batch-inline-1::synthesis"'));
  assert.ok(expandedHtml.includes('class="ac-mc-anchor-label">总验收</span>'));
  assert.ok(expandedHtml.includes('class="ac-mc-node is-done is-selected" data-mc-node="batch-inline-1::step-0"'));
  assert.ok(expandedHtml.includes('class="ac-mc-node-metric ac-mc-node-live"'));
  assert.ok(expandedHtml.includes('1m10s · 2 次工具'));
  assert.equal(expandedHtml.includes('class="ac-mc-digest'), false);
  assertNoNestedButtons(expandedHtml, 'InlineRunStripExpandedDone');

  // 3. Expanded partially blocked strip — warn badge + retry button + digest rendered
  const blockedExpandedHtml = renderInlineMissionRunStripHtml(snapBlocked, { expanded: true });
  assert.ok(blockedExpandedHtml.includes('class="ac-inline-run-badge is-warn">⚠ 1/2 部分受阻</span>'));
  assert.ok(blockedExpandedHtml.includes('class="ac-mc-node-retry-btn"'));
  assert.ok(blockedExpandedHtml.includes('class="ac-mc-digest is-tone-warn"'));
  assertNoNestedButtons(blockedExpandedHtml, 'InlineRunStripExpandedBlocked');

  // 4. Direct renderAsymmetricDagHtml empty guard
  assert.equal(renderAsymmetricDagHtml([]), '');
});

test('renderQuietEvidenceFooterHtml renders inline text-link footer with prefixed keys and topology toggle', () => {
  const html = renderQuietEvidenceFooterHtml({
    batchId: 'batch-ev-1',
    keyPrefix: 'batch-ev-1::',
    workerNodes: [
      { key: 'step-0', msgId: 'm-op', roleId: 'operator', roleName: '运维专员', title: '巡检 <nodes>' },
      { key: 'step-1', msgId: 'm-gu', roleId: 'guardian', roleName: '安全官', title: '端口复核' },
    ],
  });

  assert.ok(html.includes('class="ac-quiet-ev-wrap" data-mc-ev-batch="batch-ev-1"'));
  assert.ok(html.includes('<span class="ac-quiet-ev-label">协同证据</span>'));
  assert.ok(html.includes('class="ac-quiet-ev-link" data-mc-node="batch-ev-1::step-0" data-mc-open-msg="m-op"'));
  assert.ok(html.includes('class="ac-quiet-ev-link" data-mc-node="batch-ev-1::step-1" data-mc-open-msg="m-gu"'));
  assert.ok(html.includes('<span class="ac-quiet-ev-sep" aria-hidden="true">·</span>'));
  assert.ok(html.includes('class="ac-quiet-ev-link is-topo" data-mc-toggle-inline-dag="batch-ev-1">拓扑 ↗</button>'));
  assert.ok(html.includes('巡检 &lt;nodes&gt;'));
  assert.equal(html.includes('<nodes>'), false);
  assertNoNestedButtons(html, 'QuietEvidenceFooter');

  // Empty guard
  assert.equal(renderQuietEvidenceFooterHtml(null), '');
  assert.equal(renderQuietEvidenceFooterHtml({ batchId: 'b', workerNodes: [] }), '');
});

test('renderGroupInteractionBadgeHtml renders all 10 interaction types, resolves role names, handles legacy fallbacks, escapes HTML, and returns empty for casual messages', () => {
  const customRoles = [
    { id: 'chief', name: '群管家' },
    { id: 'operator', name: '运维专员' },
    { id: 'guardian', name: '安全守卫' },
    { id: 'developer', name: '开发员' },
  ];

  // 1. All 10 explicit interaction types
  const cases = [
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'ack' } } },
      tone: 'live',
      type: 'ack',
      ico: '⚡',
      label: '快速响应 · 编排中',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'dispatch', toRoleIds: ['operator', 'guardian'] } } },
      tone: 'dispatch',
      type: 'dispatch',
      ico: '→',
      label: '派单 → 运维专员 · 安全守卫',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'report' } } },
      tone: 'report',
      type: 'report',
      ico: '●',
      label: '接单汇报',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'handoff', replyToRoleId: 'operator' } } },
      tone: 'handoff',
      type: 'handoff',
      ico: '↪',
      label: '承接 运维专员 推进',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'peer_ask', toRoleIds: ['guardian'] } } },
      tone: 'qa',
      type: 'peer_ask',
      ico: '❓',
      label: '提问 → @安全守卫',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'peer_reply', replyToRoleName: '运维专员' } } },
      tone: 'qa',
      type: 'peer_reply',
      ico: '💬',
      label: '答复 运维专员',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'review_challenge', replyToRoleId: 'developer' } } },
      tone: 'challenge',
      type: 'review_challenge',
      ico: '⚠',
      label: '审查 开发员 · 提修订意见',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'review_approve', replyToRoleName: '开发员' } } },
      tone: 'approve',
      type: 'review_approve',
      ico: '✓',
      label: '审查 开发员 · 通过',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'revision' } } },
      tone: 'revision',
      type: 'revision',
      ico: '↻',
      label: '回应审查 · 已修订',
    },
    {
      msg: { senderType: 'agent', meta: { interaction: { type: 'synthesis' } } },
      tone: 'synthesis',
      type: 'synthesis',
      ico: '✦',
      label: '管家总验收',
    },
  ];

  for (const c of cases) {
    const html = renderGroupInteractionBadgeHtml(c.msg, { roles: customRoles });
    assert.equal(
      html,
      `<span class="ac-inter-badge is-${c.tone}" data-inter-type="${c.type}"><span class="ac-inter-ico" aria-hidden="true">${c.ico}</span><span>${c.label}</span></span>`
    );
  }

  // 2. Graceful fallbacks for older messages without meta.interaction
  const legacyPlan = renderGroupInteractionBadgeHtml(
    {
      senderType: 'agent',
      routeMode: 'steward_plan',
      meta: { workflow: { steps: [{ roles: ['operator'] }, { roles: ['guardian'] }] } },
    },
    { roles: customRoles }
  );
  assert.ok(legacyPlan.includes('class="ac-inter-badge is-dispatch" data-inter-type="dispatch"'));
  assert.ok(legacyPlan.includes('派单 → 运维专员 · 安全守卫'));

  const legacyPlanNoSteps = renderGroupInteractionBadgeHtml({ senderType: 'agent', routeMode: 'steward_plan' });
  assert.ok(legacyPlanNoSteps.includes('派单 → 群成员'));

  const legacySynth = renderGroupInteractionBadgeHtml({ senderType: 'agent', routeMode: 'steward_synthesis' });
  assert.ok(legacySynth.includes('class="ac-inter-badge is-synthesis" data-inter-type="synthesis"'));
  assert.ok(legacySynth.includes('管家总验收'));

  const legacyWorker = renderGroupInteractionBadgeHtml({ senderType: 'agent', meta: { collabStepId: 'step-1' } });
  assert.ok(legacyWorker.includes('class="ac-inter-badge is-report" data-inter-type="report"'));
  assert.ok(legacyWorker.includes('接单汇报'));

  // 3. Escapes HTML in dynamic role names
  const xssBadge = renderGroupInteractionBadgeHtml(
    { senderType: 'agent', meta: { interaction: { type: 'peer_reply', replyToRoleName: '<b>黑客</b>' } } },
    { roles: customRoles }
  );
  assert.ok(xssBadge.includes('答复 &lt;b&gt;黑客&lt;/b&gt;'));
  assert.equal(xssBadge.includes('<b>黑客</b>'), false);

  // 4. Casual messages, user messages, dividers, and null return ''
  assert.equal(renderGroupInteractionBadgeHtml({ senderType: 'agent', content: '你好，我在的' }), '');
  assert.equal(renderGroupInteractionBadgeHtml({ senderType: 'user', meta: { interaction: { type: 'ack' } } }), '');
  assert.equal(renderGroupInteractionBadgeHtml({ senderType: 'divider', content: '/clear' }), '');
  assert.equal(renderGroupInteractionBadgeHtml(null), '');
});

test('computeDagLayout marks existing edges and appends distinct interaction edges for peer_qa, review_challenge, and revision', () => {
  const nodes = [
    { key: 'plan', kind: 'plan', roleName: '群管家', title: '派单', status: 'done', dependsOn: [] },
    { key: 'step-0', stepId: 'step-1', kind: 'step', roleName: '运维专员', title: '巡检集群', status: 'done', dependsOn: ['plan'] },
    { key: 'step-1', stepId: 'step-2', kind: 'step', roleName: '安全官', title: '答复策略核查', status: 'done', dependsOn: ['step-0'] },
    { key: 'step-2', stepId: 'step-3', kind: 'step', roleName: '开发员', title: '提出补丁', status: 'done', dependsOn: ['plan'] },
    { key: 'step-3', stepId: 'step-4', kind: 'step', roleName: '开发员', title: '按审查意见修订', status: 'running', dependsOn: ['step-1', 'step-2'] },
    { key: 'synthesis', kind: 'synthesis', roleName: '群管家', title: '总验收', status: 'waiting', dependsOn: ['step-3'] },
  ];

  const interactions = [
    { fromStepId: 'step-1', toStepId: 'step-2', type: 'peer_qa', label: '核对防火墙白名单' },
    { fromStepId: 'step-2', toStepId: 'step-3', type: 'review_challenge', label: '指出回滚缺口' },
    { fromStepId: 'step-2', toStepId: 'step-4', type: 'revision', label: '补齐回滚脚本' },
  ];

  const layout = computeDagLayout(nodes, interactions);

  // Existing edge step-0 -> step-1 (step-1 -> step-2 by stepId) marked with peer_qa
  const qaEdge = layout.edges.find((e) => e.fromKey === 'step-0' && e.toKey === 'step-1');
  assert.ok(qaEdge);
  assert.equal(qaEdge.interactionType, 'peer_qa');
  assert.equal(qaEdge.interactionLabel, '核对防火墙白名单');

  // Unlinked review_challenge edge (step-2 -> step-3 by stepId => step-1 -> step-2 by node key) appended with valid Bézier path
  const challengeEdge = layout.edges.find(
    (e) => e.fromKey === 'step-1' && e.toKey === 'step-2' && e.interactionType === 'review_challenge'
  );
  assert.ok(challengeEdge);
  assert.equal(challengeEdge.interactionLabel, '指出回滚缺口');
  assert.match(challengeEdge.d, /^M \d+(\.\d+)? \d+(\.\d+)? C \d+(\.\d+)? \d+(\.\d+)?, \d+(\.\d+)? \d+(\.\d+)?, \d+(\.\d+)? \d+(\.\d+)?$/);

  // Existing edge step-1 -> step-3 (step-2 -> step-4 by stepId) marked with revision
  const revEdge = layout.edges.find((e) => e.fromKey === 'step-1' && e.toKey === 'step-3');
  assert.ok(revEdge);
  assert.equal(revEdge.interactionType, 'revision');
  assert.equal(revEdge.interactionLabel, '补齐回滚脚本');

  // Backwards compatibility when interactions omitted
  const plainLayout = computeDagLayout(nodes);
  assert.equal(plainLayout.edges.some((e) => e.interactionType), false);
});

test('extractActiveChiefMission, renderAsymmetricDagHtml, renderChiefMissionDeckHtml, and renderInlineMissionRunStripHtml render v118 dynamic step kinds, interaction edges, scroll hooks, and interaction counts', () => {
  const planMsg = makePlanMsg({
    id: 'plan-v118',
    batchId: 'batch-v118',
    missionTitle: '群聊多角色互审修订实战',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '运维巡检并发起提问',
        roles: ['operator'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-v118-1'],
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        kind: 'peer_reply',
        title: '安全官答复规则提问',
        roles: ['guardian'],
        dependsOn: ['step-1'],
        status: 'done',
        workerMsgIds: ['w-v118-2'],
      },
      {
        stepIndex: 2,
        stepId: 'step-3',
        kind: 'peer_resume',
        title: '运维承接答复继续推进',
        roles: ['operator'],
        dependsOn: ['step-2'],
        status: 'done',
        workerMsgIds: ['w-v118-3'],
      },
      {
        stepIndex: 3,
        stepId: 'step-4',
        kind: 'handoff_review',
        title: '安全官协查评审补丁',
        roles: ['guardian'],
        dependsOn: ['step-3'],
        status: 'done',
        workerMsgIds: ['w-v118-4'],
      },
      {
        stepIndex: 4,
        stepId: 'step-5',
        kind: 'review_revision',
        title: '开发员回应审查完成修订',
        roles: ['developer'],
        dependsOn: ['step-4'],
        status: 'done',
        workerMsgIds: ['w-v118-5'],
      },
    ],
  });
  planMsg.meta.workflow.interactions = [
    { fromStepId: 'step-1', toStepId: 'step-2', type: 'peer_qa', label: '核查白名单' },
    { fromStepId: 'step-3', toStepId: 'step-4', type: 'review_challenge', label: '指出边界隐患' },
    { fromStepId: 'step-4', toStepId: 'step-5', type: 'revision', label: '已修订回滚策略' },
  ];

  const messages = [
    planMsg,
    { id: 'w-v118-1', senderType: 'agent', roleId: 'operator', status: 'completed', content: '巡检并提问', meta: { collabBatchId: 'batch-v118', collabStepIndex: 0 } },
    { id: 'w-v118-2', senderType: 'agent', roleId: 'guardian', status: 'completed', content: '规则确认', meta: { collabBatchId: 'batch-v118', collabStepIndex: 1 } },
    { id: 'w-v118-3', senderType: 'agent', roleId: 'operator', status: 'completed', content: '续推完成', meta: { collabBatchId: 'batch-v118', collabStepIndex: 2 } },
    { id: 'w-v118-4', senderType: 'agent', roleId: 'guardian', status: 'completed', content: '提出修订意见', meta: { collabBatchId: 'batch-v118', collabStepIndex: 3 } },
    { id: 'w-v118-5', senderType: 'agent', roleId: 'developer', status: 'completed', content: '修订完成', meta: { collabBatchId: 'batch-v118', collabStepIndex: 4 } },
    {
      id: 'synth-v118',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: '全部互审修订通过。',
      meta: { collabBatchId: 'batch-v118', collabStage: 'synthesis', collabPlanMsgId: 'plan-v118' },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  assert.ok(mission);

  // 1. Node interactionKind mapping & batch interactions snapshot
  assert.equal(mission.nodesByKey['step-0'].interactionKind, '');
  assert.equal(mission.nodesByKey['step-1'].interactionKind, '答复提问');
  assert.equal(mission.nodesByKey['step-2'].interactionKind, '续推');
  assert.equal(mission.nodesByKey['step-3'].interactionKind, '协查评审');
  assert.equal(mission.nodesByKey['step-4'].interactionKind, '审查修订');
  assert.equal(mission.interactions.length, 3);

  const snap = mission.batchBySynthMsgId.get('synth-v118');
  assert.ok(snap);
  assert.equal(snap.interactions.length, 3);

  // 2. renderAsymmetricDagHtml emits edge interaction classes, kind pills, and data-mc-scroll-msg
  const dagHtml = renderAsymmetricDagHtml(mission.nodes, {
    batchId: mission.batchId,
    interactions: mission.interactions,
  });
  assert.ok(dagHtml.includes('class="ac-mc-edge is-done is-inter-peer_qa"'));
  assert.ok(dagHtml.includes('class="ac-mc-edge is-done is-inter-review_challenge"'));
  assert.ok(dagHtml.includes('class="ac-mc-edge is-done is-inter-revision"'));
  assert.ok(dagHtml.includes('<span class="ac-mc-node-kind-pill is-peer_reply">答复提问</span>'));
  assert.ok(dagHtml.includes('<span class="ac-mc-node-kind-pill is-peer_resume">续推</span>'));
  assert.ok(dagHtml.includes('<span class="ac-mc-node-kind-pill is-handoff_review">协查评审</span>'));
  assert.ok(dagHtml.includes('<span class="ac-mc-node-kind-pill is-review_revision">审查修订</span>'));
  assert.ok(dagHtml.includes('data-mc-scroll-msg="w-v118-2"'));
  assert.ok(dagHtml.includes('data-mc-scroll-msg="plan-v118"'));
  assert.ok(dagHtml.includes('data-mc-scroll-msg="synth-v118"'));
  assertNoNestedButtons(dagHtml, 'AsymmetricDagV118');

  // 3. renderChiefMissionDeckHtml forwards mission.interactions into DAG
  const deckHtml = renderChiefMissionDeckHtml(mission, { collapsed: false });
  assert.ok(deckHtml.includes('is-inter-peer_qa'));
  assert.ok(deckHtml.includes('is-inter-review_challenge'));
  assert.ok(deckHtml.includes('is-inter-revision'));
  assertNoNestedButtons(deckHtml, 'ChiefMissionDeckV118');

  // 4. renderInlineMissionRunStripHtml renders compact interaction count chip & forwards interactions to expanded DAG
  const inlineHtml = renderInlineMissionRunStripHtml(snap, { expanded: true });
  assert.ok(inlineHtml.includes('class="ac-inline-run-inter" data-mc-inter-count="3">· 1 次问答 / 2 次互审修订</span>'));
  assert.ok(inlineHtml.includes('is-inter-peer_qa'));
  assert.ok(inlineHtml.includes('is-inter-review_challenge'));
  assert.ok(inlineHtml.includes('is-inter-revision'));
  assert.ok(inlineHtml.includes('<span class="ac-mc-node-kind-pill is-review_revision">审查修订</span>'));
  assertNoNestedButtons(inlineHtml, 'InlineMissionRunStripV118');
});

test('computeDagLayout asymmetric mode aligns SVG edge coordinates with 104px anchor tracks and 18px grid gap', () => {
  const nodes = [
    { key: 'plan', kind: 'plan', roleName: '群管家', title: '派单', status: 'done', dependsOn: [] },
    { key: 'step-0', kind: 'step', roleName: '运维专员', title: '检查路由', status: 'done', dependsOn: ['plan'] },
    { key: 'step-1', kind: 'step', roleName: '安全官', title: '审计策略', status: 'running', dependsOn: ['plan'] },
    { key: 'synthesis', kind: 'synthesis', roleName: '群管家', title: '总验收', status: 'waiting', dependsOn: ['step-0', 'step-1'] },
  ];

  // Default (legacy uniform) mode stays backwards-compatible: x1=212 -> x2=260
  const uniformLayout = computeDagLayout(nodes);
  const uniformEdge = uniformLayout.edges.find((e) => e.fromKey === 'plan' && e.toKey === 'step-0');
  assert.ok(uniformEdge);
  assert.match(uniformEdge.d, /^M 212\b[\s\S]*, 260\b/);

  // Asymmetric mode matches CSS Grid `104px minmax(200px,1fr) 104px` with gap 18px and PAD_X=0
  const asymLayout = computeDagLayout(nodes, [], { asymmetric: true });
  assert.equal(asymLayout.viewBoxW, 850);
  assert.equal(asymLayout.nodesByKey['plan'].w, 104);
  assert.equal(asymLayout.nodesByKey['plan'].h, 64);
  assert.equal(asymLayout.nodesByKey['plan'].x, 52);
  assert.equal(asymLayout.nodesByKey['plan'].y, asymLayout.viewBoxH / 2);
  assert.equal(asymLayout.nodesByKey['synthesis'].w, 104);
  assert.equal(asymLayout.nodesByKey['synthesis'].h, 64);
  assert.equal(asymLayout.nodesByKey['synthesis'].x, 798);
  assert.equal(asymLayout.nodesByKey['synthesis'].y, asymLayout.viewBoxH / 2);
  assert.equal(asymLayout.nodesByKey['step-0'].w, 606);
  assert.equal(asymLayout.nodesByKey['step-0'].x, 122 + 303);

  const planToStep0 = asymLayout.edges.find((e) => e.fromKey === 'plan' && e.toKey === 'step-0');
  const step0ToSynth = asymLayout.edges.find((e) => e.fromKey === 'step-0' && e.toKey === 'synthesis');
  assert.ok(planToStep0);
  assert.ok(step0ToSynth);
  assert.match(planToStep0.d, /^M 104 108 C \d+(\.\d+)? 108, \d+(\.\d+)? 56, 122 56$/);
  assert.match(step0ToSynth.d, /^M 728 56 C \d+(\.\d+)? 56, \d+(\.\d+)? 108, 746 108$/);

  // renderAsymmetricDagHtml uses asymmetric coordinates in SVG output
  const dagHtml = renderAsymmetricDagHtml(nodes, { batchId: 'b-asym' });
  assert.ok(dagHtml.includes('viewBox="0 0 850 '));
  assert.ok(dagHtml.includes('d="M 104 108 '));
  assert.equal(dagHtml.includes('d="M 212 '), false);
});

test('extractActiveChiefMission retains pre-/clear batches with synthMsg in batchBySynthMsgId and honors resolveMessageUsageTokens', () => {
  const prePlan = makePlanMsg({
    id: 'pre-plan-1',
    batchId: 'pre-batch-1',
    missionTitle: '清空前的巡检任务',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '核查历史日志',
        roles: ['operator'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['pre-w-1'],
        handoffSummary: '日志无异常',
      },
    ],
  });
  const preWorker = {
    id: 'pre-w-1',
    senderType: 'agent',
    roleId: 'operator',
    status: 'completed',
    content: '历史日志检查完毕。',
    meta: { collabBatchId: 'pre-batch-1', collabStepIndex: 0 },
  };
  const preSynth = {
    id: 'pre-synth-1',
    senderType: 'agent',
    roleId: 'chief',
    routeMode: 'steward_synthesis',
    status: 'completed',
    content: '历史总验收通过。',
    meta: { collabBatchId: 'pre-batch-1', collabStage: 'synthesis', collabPlanMsgId: 'pre-plan-1' },
  };

  const postPlan = makePlanMsg({
    id: 'post-plan-2',
    batchId: 'post-batch-2',
    missionTitle: '清空后的新协同任务',
    status: 'in_progress',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '检查新节点',
        roles: ['guardian'],
        dependsOn: [],
        status: 'in_progress',
        workerMsgIds: ['post-w-2'],
      },
    ],
  });
  const postWorker = {
    id: 'post-w-2',
    senderType: 'agent',
    roleId: 'guardian',
    status: 'running',
    content: '正在扫描安全策略…',
    meta: { collabBatchId: 'post-batch-2', collabStepIndex: 0 },
  };

  const estimator = (m) => {
    if (m.id === 'pre-w-1') return { totalTokens: 420, isEstimated: true };
    if (m.id === 'pre-synth-1') return { totalTokens: 180, isEstimated: true };
    return { totalTokens: 100, isEstimated: true };
  };

  // 1. With both pre-/clear synth batch and post-/clear active batch
  const messagesWithBoth = [
    { id: 'u-pre', senderType: 'user', content: '查历史日志' },
    prePlan,
    preWorker,
    preSynth,
    { id: 'div-clear', senderType: 'divider', content: '/clear' },
    { id: 'u-post', senderType: 'user', content: '查新节点' },
    postPlan,
    postWorker,
  ];

  const mission = extractActiveChiefMission(messagesWithBoth, ROLES, null, {
    resolveMessageUsageTokens: estimator,
  });
  assert.ok(mission);
  assert.equal(mission.batchId, 'post-batch-2');
  assert.equal(mission.missionTitle, '清空后的新协同任务');
  assert.equal(mission.batchBySynthMsgId.has('pre-synth-1'), true);
  const preSnap = mission.batchBySynthMsgId.get('pre-synth-1');
  assert.equal(preSnap.batchId, 'pre-batch-1');
  assert.equal(preSnap.totalTokens, 600);
  assert.equal(preSnap.keyPrefix, 'pre-batch-1::');
  assert.ok(mission.allNodesByKey.has('pre-batch-1::step-0'));
  assert.ok(mission.allNodesByMsgId.has('pre-w-1'));

  // 2. After /clear with NO new post-divider mission yet, historical synth still resolves for expanded history
  const messagesOnlyPreSynth = [
    { id: 'u-pre', senderType: 'user', content: '查历史日志' },
    prePlan,
    preWorker,
    preSynth,
    { id: 'div-clear', senderType: 'divider', content: '/clear' },
    { id: 'u-post', senderType: 'user', content: '普通寒暄' },
  ];
  const histMission = extractActiveChiefMission(messagesOnlyPreSynth, ROLES, null, {
    resolveMessageUsageTokens: estimator,
  });
  assert.ok(histMission);
  assert.equal(histMission.batchId, '');
  assert.equal(histMission.isCompleted, true);
  assert.equal(histMission.nodes.length, 0);
  assert.equal(histMission.batchBySynthMsgId.has('pre-synth-1'), true);
  assert.equal(histMission.batchBySynthMsgId.get('pre-synth-1').totalTokens, 600);
  assert.ok(histMission.allNodesByKey.has('pre-batch-1::step-0'));
});

test('extractKeyBriefForGroupChat strips GenUI/tables/code/preambles/headers and enforces concise char & line caps', () => {
  // 1. Running placeholder
  const runningBrief = extractKeyBriefForGroupChat({ status: 'running', content: '正在思考中…' });
  assert.equal(runningBrief.isRunningPlaceholder, true);
  assert.deepEqual(runningBrief.lines, []);
  assert.equal(runningBrief.statusHint, '正在分析与调用工具…');

  // 2. Dense wall with directives, English preamble, bare headers, tables, GenUI JSON, code fence, file:// link
  const denseWall = [
    '[[workflow:step_report]]',
    "I'll start by inspecting the live nginx and container logs.",
    '',
    '## 结论',
    '- 检测到 **nginx** 反代 502 来自 [app-api.conf](file:///etc/nginx/conf.d/app-api.conf) 上游容器 OOM 重启。',
    '',
    '### 缺陷定位',
    '- 内存峰值达 `2.1GB`，超出 2GB 配额限制。',
    '',
    '| 节点 | CPU | 内存 | 状态 |',
    '| --- | --- | --- | --- |',
    '| node-1 | 18% | 2.1GB | OOM |',
    '',
    '```genui',
    '{"type":"table","title":"节点巡检","rows":[{"node":"node-1","mem":"2.1GB"}]}',
    '```',
    '',
    '```bash',
    'docker stats --no-stream',
    '```',
    '',
    '---',
    '### 审查结论',
    '- 建议将容器内存上限调至 4GB 并开启慢查询审计。',
    '- 第 4 条补充明细不应挤占群聊气泡空间。',
  ].join('\n');

  const brief = extractKeyBriefForGroupChat({ status: 'completed', content: denseWall });
  assert.equal(brief.isRunningPlaceholder, false);
  assert.equal(brief.isTruncated, true);
  assert.equal(brief.lines.length, 3);
  assert.ok(brief.charCount <= 220);
  assert.equal(brief.text.length, brief.charCount);
  assert.doesNotMatch(brief.text, /genui|docker stats|node-1|I'll start by|file:\/\/|\[\[|##/i);
  assert.equal(brief.lines.includes('结论'), false);
  assert.equal(brief.lines.includes('缺陷定位'), false);
  assert.equal(brief.lines.includes('审查结论'), false);
  assert.match(brief.lines[0], /\*\*nginx\*\* 反代 502 来自 app-api\.conf 上游容器 OOM 重启/);
  assert.match(brief.lines[1], /内存峰值达 `2\.1GB`/);
  assert.match(brief.lines[2], /将容器内存上限调至 4GB/);

  // 3. Long prose truncated cleanly within maxChars
  const longProse = `${'排查发现核心网关在高并发场景下连接池耗尽并触发上游重试风暴，'.repeat(12)}`;
  const capped = extractKeyBriefForGroupChat({ status: 'completed', content: longProse }, { maxChars: 120, maxLines: 2 });
  assert.ok(capped.charCount <= 120);
  assert.ok(capped.lines.length <= 2);
  assert.equal(capped.isTruncated, true);
  assert.ok(capped.text.endsWith('…'));

  // 4. Pure GenUI message falls back to cleaned handoffSummary, or default hint if absent
  const pureGenUiMsg = {
    status: 'completed',
    content: '```genui\n{"type":"kpi","items":[{"label":"在线","value":"12"}]}\n```',
  };
  const withHandoff = extractKeyBriefForGroupChat(pureGenUiMsg, {
    handoffSummary: '### 核心发现\n全网 12 个节点在线率 100%，无告警。',
  });
  assert.deepEqual(withHandoff.lines, ['全网 12 个节点在线率 100%，无告警。']);

  const withoutHandoff = extractKeyBriefForGroupChat(pureGenUiMsg);
  assert.deepEqual(withoutHandoff.lines, ['已完成分析并生成结构化报告，请在右侧查看完整明细。']);

  // 5. Short clean message is not flagged as truncated
  const shortBrief = extractKeyBriefForGroupChat({
    status: 'completed',
    content: '核心发现：延迟已降至 12ms。\n全链路健康。',
  });
  assert.equal(shortBrief.isTruncated, false);
  assert.equal(shortBrief.lines.length, 2);
  assert.match(shortBrief.lines[0], /核心发现：延迟已降至 12ms/);
});

test('resolveDefaultSplitNodeKey follows priority: running -> alert/blocked -> synthesis with content -> latest done step -> first node', () => {
  assert.equal(resolveDefaultSplitNodeKey(null), '');
  assert.equal(resolveDefaultSplitNodeKey({ nodes: [] }), '');

  // 1. Running step wins over blocked & synthesis
  assert.equal(
    resolveDefaultSplitNodeKey({
      synthMsg: { id: 's1', content: '已有总验收' },
      nodes: [
        { key: 'plan', kind: 'plan', status: 'done' },
        { key: 'step-0', kind: 'step', status: 'blocked' },
        { key: 'step-1', kind: 'step', status: 'running' },
        { key: 'synthesis', kind: 'synthesis', status: 'done', msg: { id: 's1', content: '已有总验收' } },
      ],
    }),
    'step-1'
  );

  // 2. Alert/blocked step wins over synthesis when none running
  assert.equal(
    resolveDefaultSplitNodeKey({
      nodes: [
        { key: 'plan', kind: 'plan', status: 'done' },
        { key: 'step-0', kind: 'step', status: 'done' },
        { key: 'step-1', kind: 'step', status: 'blocked' },
        { key: 'step-2', kind: 'step', status: 'alert' },
        { key: 'synthesis', kind: 'synthesis', status: 'done', msg: { id: 's1', content: '已有总验收' } },
      ],
    }),
    'step-2'
  );
  assert.equal(
    resolveDefaultSplitNodeKey({
      nodes: [
        { key: 'plan', kind: 'plan', status: 'done' },
        { key: 'step-0', kind: 'step', status: 'done' },
        { key: 'step-1', kind: 'step', status: 'blocked' },
      ],
    }),
    'step-1'
  );

  // 3. Synthesis with real content wins when all steps done
  assert.equal(
    resolveDefaultSplitNodeKey({
      synthMsg: { id: 's1', status: 'completed', content: '完整总验收结论与指标对比。' },
      nodes: [
        { key: 'plan', kind: 'plan', status: 'done' },
        { key: 'step-0', kind: 'step', status: 'done' },
        { key: 'step-1', kind: 'step', status: 'done' },
        { key: 'synthesis', kind: 'synthesis', status: 'done', msg: { id: 's1', status: 'completed', content: '完整总验收结论与指标对比。' } },
      ],
    }),
    'synthesis'
  );

  // 4. Latest completed step when synthesis has no substantive content
  assert.equal(
    resolveDefaultSplitNodeKey({
      synthMsg: { id: 's1', status: 'running', content: '正在汇总中…' },
      nodes: [
        { key: 'plan', kind: 'plan', status: 'done' },
        { key: 'step-0', kind: 'step', status: 'done' },
        { key: 'step-1', kind: 'step', status: 'done' },
        { key: 'step-2', kind: 'step', status: 'waiting' },
        { key: 'synthesis', kind: 'synthesis', status: 'running', msg: { id: 's1', status: 'running', content: '正在汇总中…' } },
      ],
    }),
    'step-1'
  );

  // 5. Fallback to first node when no step is done yet
  assert.equal(
    resolveDefaultSplitNodeKey({
      nodes: [
        { key: 'plan', kind: 'plan', status: 'done' },
        { key: 'step-0', kind: 'step', status: 'waiting' },
      ],
    }),
    'plan'
  );
});

test('renderSplitWorkbenchRightPaneHtml renders embedded graph + trace-first 3-tab reader + GenUI slot + trace fallback + history return with zero modal backdrop or nested buttons', () => {
  // 1. Empty state when no mission
  const emptyHtml = renderSplitWorkbenchRightPaneHtml(null);
  assert.ok(emptyHtml.includes('class="ac-split-empty"'));
  assert.ok(emptyHtml.includes('发起多角色协作后，右侧将实时展示协调关系图与各角色完整详情'));
  assert.equal(emptyHtml.includes('ac-mc-modal-backdrop'), false);

  // Build mission with an earlier incomplete batch + active completed batch
  const earlierPlan = makePlanMsg({
    id: 'plan-old-inc',
    batchId: 'batch-old-inc',
    missionTitle: '早期未闭环排查',
    status: 'in_progress',
    steps: [
      {
        stepIndex: 0,
        stepId: 'old-step-1',
        title: '检查旧日志',
        roles: ['operator'],
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-old-inc-1'],
        handoffSummary: '旧日志无 5xx 异常',
      },
    ],
  });
  const earlierWorker = {
    id: 'w-old-inc-1',
    senderType: 'agent',
    roleId: 'operator',
    status: 'completed',
    content: '旧批次检查结论：无 5xx 报错。',
    meta: { collabBatchId: 'batch-old-inc', collabStepIndex: 0, modelUsed: 'gpt-5' },
  };

  const activePlan = makePlanMsg({
    id: 'plan-split',
    batchId: 'batch-split',
    missionTitle: '全网延迟排查与容量审计',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '采集链路延迟',
        roles: ['operator'],
        goal: '排查核心节点丢包与延迟',
        boundary: '仅只读探测',
        dependsOn: [],
        status: 'done',
        workerMsgIds: ['w-split-op'],
        handoffSummary: '东京出口延迟 22ms；无丢包',
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '纯文本安全复核',
        roles: ['guardian'],
        goal: '复核安全基线',
        boundary: '不修改规则',
        dependsOn: ['step-1'],
        status: 'done',
        workerMsgIds: ['w-split-gu'],
        handoffSummary: '防火墙策略合规，无高危暴露端口。',
      },
    ],
  });
  activePlan.meta.workflow.interactions = [
    { fromStepId: 'step-1', toStepId: 'step-2', type: 'peer_qa', label: '核对端口列表' },
  ];

  const messages = [
    earlierPlan,
    earlierWorker,
    activePlan,
    {
      id: 'w-split-op',
      senderType: 'agent',
      roleId: 'operator',
      status: 'completed',
      content: '### 链路探测结果\n全部出口健康，平均延迟 **22ms**。',
      elapsedMs: 1850,
      usage: { inputTokens: 800, outputTokens: 240, totalTokens: 1040 },
      traces: [
        { type: 'thought', detail: '先执行 mtr 检查各核心出口延迟' },
        {
          type: 'tool_call',
          callId: 'c-1',
          tool: 'shell_exec',
          title: 'mtr 探测',
          args: { CommandLine: 'mtr -r -c 5 1.1.1.1' },
          status: 'completed',
        },
        {
          type: 'tool_result',
          callId: 'c-1',
          tool: 'shell_exec',
          output: '{"output":"Command exited with code 0.\\n\\nCommand output:\\navg=22ms loss=0%"}',
          status: 'completed',
          durationMs: 620,
        },
      ],
      meta: { collabBatchId: 'batch-split', collabStepIndex: 0, modelUsed: 'claude-sonnet-4' },
    },
    {
      id: 'w-split-gu',
      senderType: 'agent',
      roleId: 'guardian',
      status: 'completed',
      content: '已复核全部端口策略，22/443 配置符合最小暴露面要求。',
      traces: [],
      meta: { collabBatchId: 'batch-split', collabStepIndex: 1, modelUsed: 'gpt-5' },
    },
    {
      id: 'synth-split',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: '总验收通过：全网链路与安全基线均健康。',
      meta: { collabBatchId: 'batch-split', collabStage: 'synthesis', collabPlanMsgId: 'plan-split' },
    },
  ];

  const mission = extractActiveChiefMission(messages, ROLES);
  assert.ok(mission);

  // Earlier incomplete batch is registered for drill-down without being folded
  assert.equal(mission.allNodesByMsgId.has('w-old-inc-1'), true);
  assert.equal(mission.foldedBatchMsgIds.has('w-old-inc-1'), false);

  // 2. Default trace tab on step-0 (has thinking + JSON-unwrapped tool call)
  const traceSplitHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'step-0',
  });
  assert.ok(traceSplitHtml.includes('id="acSplitWorkbench"'));
  assert.ok(traceSplitHtml.includes('class="ac-split-workbench"'));
  assert.equal(traceSplitHtml.includes('ac-mc-modal-backdrop'), false);
  assert.equal(traceSplitHtml.includes('role="dialog"'), false);
  assert.ok(traceSplitHtml.includes('class="ac-split-graph-sec'));
  assert.ok(traceSplitHtml.includes('data-mc-toggle-split-graph="1"'));
  assert.ok(traceSplitHtml.includes('收起图 ▴'));
  assert.ok(traceSplitHtml.includes('class="ac-mc-dag-wrap is-split"'));
  assert.ok(traceSplitHtml.includes('viewBox="0 0 680 '));
  assert.ok(traceSplitHtml.includes('data-mc-inter-count="1"'));
  assert.ok(traceSplitHtml.includes('data-jump-msg="w-split-op"'));
  assert.ok(traceSplitHtml.includes('定位群聊 ↖'));
  assert.ok(traceSplitHtml.includes('data-mc-copy-output="1"'));
  // Tab order MUST be: 思考与工具 (trace) -> 完整产出 (output) -> 交接与上下文 (handoff)
  const idxTrace = traceSplitHtml.indexOf('data-split-tab="trace"');
  const idxOutput = traceSplitHtml.indexOf('data-split-tab="output"');
  const idxHandoff = traceSplitHtml.indexOf('data-split-tab="handoff"');
  assert.ok(idxTrace > 0 && idxOutput > idxTrace && idxHandoff > idxOutput);
  assert.ok(traceSplitHtml.includes('data-split-pane="trace"'));
  assert.ok(traceSplitHtml.includes('先执行 mtr 检查各核心出口延迟'));
  assert.ok(traceSplitHtml.includes('mtr -r -c 5 1.1.1.1'));
  assert.ok(traceSplitHtml.includes('avg=22ms loss=0%'));
  assertNoNestedButtons(traceSplitHtml, 'SplitWorkbenchTrace');

  // 3. Trace tab on trace-less step-1 shows helpful fallback summary + 1-click switch to output
  const fallbackTraceHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'step-1',
    activeDetailTab: 'trace',
  });
  assert.ok(fallbackTraceHtml.includes('class="ac-split-trace-fallback'));
  assert.ok(fallbackTraceHtml.includes('已复核全部端口策略'));
  assert.ok(fallbackTraceHtml.includes('data-split-tab="output"'));
  assert.ok(fallbackTraceHtml.includes('查看完整产出 →'));
  assert.equal(fallbackTraceHtml.includes('该节点暂无记录的思考或工具轨迹'), false);
  assertNoNestedButtons(fallbackTraceHtml, 'SplitWorkbenchTraceFallback');

  // 4. Output tab on default-selected synthesis node renders Markdown + GenUI wrap
  const outputSplitHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    activeDetailTab: 'output',
    graphCollapsed: true,
    renderGenUiForMsg: (m) => (m?.id === 'synth-split' ? '<div class="genui-card">KPI TABLE</div>' : ''),
  });
  assert.ok(outputSplitHtml.includes('data-mc-drawer-node="synthesis"'));
  assert.ok(outputSplitHtml.includes('data-split-pane="output"'));
  assert.ok(outputSplitHtml.includes('<div class="ac-split-genui-wrap"><div class="genui-card">KPI TABLE</div></div>'));
  assert.ok(outputSplitHtml.includes('展开图 ▾'));
  assert.equal(outputSplitHtml.includes('class="ac-split-graph-body"'), false);
  assertNoNestedButtons(outputSplitHtml, 'SplitWorkbenchOutput');

  // 5. Handoff/context tab renders KPI strip + Goal/Boundary + clickable dependency pill + handoff
  const handoffSplitHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'step-1',
    activeDetailTab: 'handoff',
  });
  assert.ok(handoffSplitHtml.includes('data-split-pane="handoff"'));
  assert.ok(handoffSplitHtml.includes('复核安全基线'));
  assert.ok(handoffSplitHtml.includes('不修改规则'));
  assert.ok(handoffSplitHtml.includes('data-mc-modal-switch="step-0"'));
  assert.ok(handoffSplitHtml.includes('防火墙策略合规'));
  assertNoNestedButtons(handoffSplitHtml, 'SplitWorkbenchHandoff');

  // 6. Selecting earlier historical incomplete batch node shows that batch's graph + 回到当前批次 + prefixed data-mc-drawer-node
  const histSplitHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'w-old-inc-1',
    activeDetailTab: 'trace',
  });
  assert.ok(histSplitHtml.includes('data-mc-batch="batch-old-inc"'));
  assert.ok(histSplitHtml.includes('data-mc-drawer-node="batch-old-inc::step-0"'));
  assert.ok(histSplitHtml.includes('data-mc-return-current="1"'));
  assert.ok(histSplitHtml.includes('回到当前批次'));
  assertNoNestedButtons(histSplitHtml, 'SplitWorkbenchHistory');

  // 7. Fallback modal also preserves batch-prefixed data-mc-drawer-node and renderGenUiForMsg parity
  const histModalHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'w-old-inc-1',
    activeTab: 'output',
    renderGenUiForMsg: () => '<div class="genui-modal">MODAL GENUI</div>',
  });
  assert.ok(histModalHtml.includes('data-mc-drawer-node="batch-old-inc::step-0"'));
  assert.ok(histModalHtml.includes('<div class="ac-split-genui-wrap"><div class="genui-modal">MODAL GENUI</div></div>'));
});

test('Carbon Audit A & B fixes: review_pending/review_approve/revision status guards, builtin role/kind aliases, and 5+ column DAG back-edge arcOffset', () => {
  // 1. review_pending & review_approve running/failed must NOT flash green ✓ 通过
  const pendingReview = renderGroupInteractionBadgeHtml(
    {
      senderType: 'agent',
      status: 'running',
      meta: { interaction: { type: 'review_pending', replyToRoleId: 'office' } },
    },
    { roles: [] }
  );
  assert.ok(pendingReview.includes('is-live'));
  assert.ok(pendingReview.includes('◌'));
  assert.ok(pendingReview.includes('审查 办公助理 · 核验中'));

  const runningReview = renderGroupInteractionBadgeHtml(
    {
      senderType: 'agent',
      status: 'running',
      meta: { interaction: { type: 'review_approve', replyToRoleId: 'reviewer' } },
    },
    { roles: [] }
  );
  assert.ok(runningReview.includes('is-live'));
  assert.ok(runningReview.includes('◌'));
  assert.ok(runningReview.includes('审查 自动审核员 · 核验中'));
  assert.equal(runningReview.includes('通过'), false);

  const failedReview = renderGroupInteractionBadgeHtml(
    {
      senderType: 'agent',
      status: 'failed',
      meta: { interaction: { type: 'review_approve', replyToRoleName: '开发员' } },
    },
    { roles: ROLES }
  );
  assert.ok(failedReview.includes('is-report'));
  assert.ok(failedReview.includes('审查未完成'));
  assert.equal(failedReview.includes('通过'), false);

  const passedReview = renderGroupInteractionBadgeHtml(
    {
      senderType: 'agent',
      status: 'completed',
      meta: { interaction: { type: 'review_approve', replyToRoleName: '开发员' } },
    },
    { roles: ROLES }
  );
  assert.ok(passedReview.includes('is-approve'));
  assert.ok(passedReview.includes('审查 开发员 · 通过'));

  // revision / review_revision status variants
  const revRunning = renderGroupInteractionBadgeHtml(
    {
      senderType: 'agent',
      status: 'running',
      meta: { interaction: { type: 'review_revision' } },
    },
    { roles: ROLES }
  );
  assert.ok(revRunning.includes('is-live'));
  assert.ok(revRunning.includes('回应审查 · 修订中'));

  const revAlias = renderGroupInteractionBadgeHtml(
    {
      senderType: 'agent',
      status: 'completed',
      meta: { interaction: { type: 'review_revision' } },
    },
    { roles: ROLES }
  );
  assert.ok(revAlias.includes('is-revision'));
  assert.ok(revAlias.includes('↻'));
  assert.ok(revAlias.includes('回应审查 · 已修订'));

  const revFailed = renderGroupInteractionBadgeHtml(
    {
      senderType: 'agent',
      status: 'failed',
      meta: { interaction: { type: 'revision' } },
    },
    { roles: ROLES }
  );
  assert.ok(revFailed.includes('is-report'));
  assert.ok(revFailed.includes('>回应审查<'));

  // step kind `resume` maps to `续推`
  const resumeDag = renderAsymmetricDagHtml([
    { key: 'step-0', kind: 'step', stepKind: 'resume', roleId: 'office', roleName: '办公助理', title: '继续汇总', status: 'done', dependsOn: [] },
  ]);
  assert.ok(resumeDag.includes('<span class="ac-mc-node-kind-pill is-resume">续推</span>'));

  // 2. 5-column DAG multi-column back-edge (col 3 -> col 1, diff >= 2) uses deeper -54 arcOffset than col 2 -> col 1 (-36)
  const nodes5Col = [
    { key: 'plan', kind: 'plan', roleName: '群管家', title: '派单', status: 'done', dependsOn: [] },
    { key: 'step-0', stepId: 's1', kind: 'step', roleName: '运维专员', title: '巡检', status: 'done', dependsOn: ['plan'] },
    { key: 'step-1', stepId: 's2', kind: 'step', roleName: '开发员', title: '修复', status: 'done', dependsOn: ['step-0'] },
    { key: 'step-2', stepId: 's3', kind: 'step', roleName: '安全官', title: '审查', status: 'done', dependsOn: ['step-1'] },
    { key: 'synthesis', kind: 'synthesis', roleName: '群管家', title: '总验收', status: 'done', dependsOn: ['step-2'] },
  ];
  const layout5 = computeDagLayout(
    nodes5Col,
    [
      { fromStepId: 's2', toStepId: 's1', type: 'peer_qa', label: '单列回跳' },
      { fromStepId: 's3', toStepId: 's1', type: 'review_challenge', label: '跨两列回跳' },
    ],
    { asymmetric: true }
  );
  const singleBack = layout5.edges.find((e) => e.fromKey === 'step-1' && e.toKey === 'step-0');
  const multiBack = layout5.edges.find((e) => e.fromKey === 'step-2' && e.toKey === 'step-0');
  assert.ok(singleBack);
  assert.ok(multiBack);
  const parseCtrlY = (d) => Number(/^M [\d.]+ [\d.]+ C [\d.]+ ([\d.]+),/.exec(d)?.[1]);
  assert.equal(parseCtrlY(singleBack.d), 20); // y1=56 - 36 = 20
  assert.equal(parseCtrlY(multiBack.d), 4); // max(4, 56 - 54 = 2) = 4
  assert.ok(parseCtrlY(multiBack.d) < parseCtrlY(singleBack.d));
});

test('v121 Carbon A/B fixes: selectedMsgId inspects historical failed attempt, review_pending converges on completed, and group brief drops ATX headings while keeping balanced inline code/bold', () => {
  // 1. A-P1-3: Retry-recovered step supports inspecting superseded historical failed message via selectedMsgId
  const retryPlan = makePlanMsg({
    id: 'plan-v121-retry',
    batchId: 'batch-v121-retry',
    missionTitle: '重试恢复精确回看',
    status: 'completed',
    steps: [
      {
        stepIndex: 0,
        stepId: 'step-1',
        title: '开发排查与修复',
        roles: ['developer'],
        dependsOn: [],
        status: 'done',
        autoRetryCount: 1,
        failedWorkerMsgIds: ['w-v121-fail'],
        workerMsgIds: ['w-v121-ok'],
        handoffSummary: '重试后排查闭环',
      },
      {
        stepIndex: 1,
        stepId: 'step-2',
        title: '安全复核',
        roles: ['guardian'],
        dependsOn: ['step-1'],
        status: 'done',
        workerMsgIds: ['w-v121-gu'],
        handoffSummary: '安全复核通过',
      },
    ],
  });

  const retryMessages = [
    retryPlan,
    {
      id: 'w-v121-fail',
      senderType: 'agent',
      roleId: 'developer',
      status: 'expired',
      content: '首次尝试失败：上游 RPC timeout after 120s',
      createdAt: '2026-12-11T09:00:00.000Z',
      updatedAt: '2026-12-11T09:02:00.000Z',
      traces: [
        { type: 'thought', detail: '首次尝试连接测试环境拉取日志' },
        { type: 'tool_call', callId: 'c-fail-1', tool: 'shell_exec', title: 'curl rpc-health', status: 'failed' },
      ],
      meta: { collabBatchId: 'batch-v121-retry', collabStepIndex: 0, modelUsed: 'gpt-5-fail' },
    },
    {
      id: 'w-v121-ok',
      senderType: 'agent',
      roleId: 'developer',
      status: 'completed',
      content: '第二次重试成功：已定位连接池配置并修复。',
      createdAt: '2026-12-11T09:02:10.000Z',
      updatedAt: '2026-12-11T09:02:40.000Z',
      traces: [
        { type: 'thought', detail: '重试后改用备用入口完成诊断' },
      ],
      meta: { collabBatchId: 'batch-v121-retry', collabStepIndex: 0, modelUsed: 'gpt-5-ok' },
    },
    {
      id: 'w-v121-gu',
      senderType: 'agent',
      roleId: 'guardian',
      status: 'completed',
      content: '安全复核无高危项。',
      meta: { collabBatchId: 'batch-v121-retry', collabStepIndex: 1, modelUsed: 'claude-sonnet-4' },
    },
    {
      id: 'synth-v121',
      senderType: 'agent',
      roleId: 'chief',
      routeMode: 'steward_synthesis',
      status: 'completed',
      content: '总验收通过。',
      meta: { collabBatchId: 'batch-v121-retry', collabStage: 'synthesis', collabPlanMsgId: 'plan-v121-retry' },
    },
  ];

  const mission = extractActiveChiefMission(retryMessages, ROLES);
  assert.ok(mission);
  assert.equal(mission.nodesByKey['step-0'].msg.id, 'w-v121-ok');
  assert.equal(mission.nodesByKey['step-0'].failedMsgs.length, 1);
  assert.equal(mission.nodesByKey['step-0'].failedMsgs[0].id, 'w-v121-fail');
  assert.equal(mission.allMsgsById.get('w-v121-fail')?.id, 'w-v121-fail');
  assert.equal(mission.msgById.get('w-v121-fail')?.id, 'w-v121-fail');

  // Split workbench with selectedMsgId pointing to historical failed attempt
  const splitFailOut = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'step-0',
    selectedMsgId: 'w-v121-fail',
    activeDetailTab: 'output',
  });
  assert.ok(splitFailOut.includes('data-mc-drawer-msg="w-v121-fail"'));
  assert.ok(splitFailOut.includes('data-jump-msg="w-v121-fail"'));
  assert.ok(splitFailOut.includes('首次尝试失败：上游 RPC timeout after 120s'));
  assert.ok(splitFailOut.includes('class="ac-mc-fail-card"'));
  assert.equal(splitFailOut.includes('class="ac-mc-fail-retry-btn"'), false); // step already recovered
  assert.equal(splitFailOut.includes('第二次重试成功'), false);

  const splitFailTrace = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'step-0',
    selectedMsgId: 'w-v121-fail',
    activeDetailTab: 'trace',
  });
  assert.ok(splitFailTrace.includes('data-mc-drawer-msg="w-v121-fail"'));
  assert.ok(splitFailTrace.includes('首次尝试连接测试环境拉取日志'));
  assert.ok(splitFailTrace.includes('curl rpc-health'));

  // Drawer modal also supports selectedMsgId for historical failed attempt
  const drawerFailOut = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'step-0',
    selectedMsgId: 'w-v121-fail',
    activeTab: 'output',
  });
  assert.ok(drawerFailOut.includes('data-mc-drawer-msg="w-v121-fail"'));
  assert.ok(drawerFailOut.includes('首次尝试失败：上游 RPC timeout after 120s'));

  // Without selectedMsgId, step-0 renders the active recovered message
  const splitActiveOut = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'step-0',
    activeDetailTab: 'output',
  });
  assert.ok(splitActiveOut.includes('data-mc-drawer-msg="w-v121-ok"'));
  assert.ok(splitActiveOut.includes('第二次重试成功：已定位连接池配置并修复。'));

  // Unrelated selectedMsgId from another step does NOT hijack step-1
  const splitMismatch = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'step-1',
    selectedMsgId: 'w-v121-fail',
    activeDetailTab: 'output',
  });
  assert.ok(splitMismatch.includes('data-mc-drawer-msg="w-v121-gu"'));
  assert.ok(splitMismatch.includes('安全复核无高危项'));

  // 2. A-P1-5 / B-P1-2: review_pending status convergence
  const rpQueued = renderGroupInteractionBadgeHtml(
    { senderType: 'agent', status: 'queued', meta: { interaction: { type: 'review_pending', replyToRoleName: '开发员' } } },
    { roles: ROLES }
  );
  assert.ok(rpQueued.includes('is-live'));
  assert.ok(rpQueued.includes('◌'));
  assert.ok(rpQueued.includes('审查 开发员 · 核验中'));

  const rpCompleted = renderGroupInteractionBadgeHtml(
    { senderType: 'agent', status: 'completed', meta: { interaction: { type: 'review_pending', replyToRoleName: '开发员' } } },
    { roles: ROLES }
  );
  assert.ok(rpCompleted.includes('is-handoff'));
  assert.ok(rpCompleted.includes('✓'));
  assert.ok(rpCompleted.includes('审查 开发员 · 已核验'));
  assert.equal(rpCompleted.includes('核验中'), false);
  assert.equal(rpCompleted.includes('is-live'), false);

  const rpEmptyStatus = renderGroupInteractionBadgeHtml(
    { senderType: 'agent', meta: { interaction: { type: 'review_pending', replyToRoleId: 'office' } } },
    { roles: [] }
  );
  assert.ok(rpEmptyStatus.includes('is-handoff'));
  assert.ok(rpEmptyStatus.includes('✓'));
  assert.ok(rpEmptyStatus.includes('审查 办公助理 · 已核验'));
  assert.equal(rpEmptyStatus.includes('核验中'), false);

  const rpFailed = renderGroupInteractionBadgeHtml(
    { senderType: 'agent', status: 'cancelled', meta: { interaction: { type: 'review_pending', replyToRoleName: '开发员' } } },
    { roles: ROLES }
  );
  assert.ok(rpFailed.includes('is-report'));
  assert.ok(rpFailed.includes('●'));
  assert.ok(rpFailed.includes('审查未完成'));

  // 3. A-P2-2: cleanTextForGroupChatBrief drops standalone ATX headings, preserves paired inline code/bold, and clips safely
  const atxInput = [
    '## 一、核心指标与网络延迟分析',
    '### 1.2 Nginx 代理链路排查',
    '#### Upstream 502 Root Cause',
    '- 检测到 **gateway** 的 `proxy_read_timeout` 仅 15s，导致批量导出超时。',
    '### 阶段二：整改建议',
    '- 建议在 `nginx.conf` 中调整为 **60s** 并开启重试退避。',
  ].join('\n');
  const atxBrief = extractKeyBriefForGroupChat({ status: 'completed', content: atxInput });
  assert.equal(atxBrief.isTruncated, true);
  assert.equal(atxBrief.lines.length, 2);
  assert.equal(atxBrief.text.includes('核心指标与网络延迟分析'), false);
  assert.equal(atxBrief.text.includes('Nginx 代理链路排查'), false);
  assert.equal(atxBrief.text.includes('Upstream 502 Root Cause'), false);
  assert.equal(atxBrief.text.includes('阶段二：整改建议'), false);
  assert.ok(atxBrief.lines[0].includes('**gateway**'));
  assert.ok(atxBrief.lines[0].includes('`proxy_read_timeout`'));
  assert.ok(atxBrief.lines[1].includes('`nginx.conf`'));
  assert.ok(atxBrief.lines[1].includes('**60s**'));

  // Heading containing long body prose after colon/period is preserved as prose
  const longHeadingProse = extractKeyBriefForGroupChat({
    status: 'completed',
    content: '## 根因：检测到上游容器内存飙升至 `2.1GB` 并触发持续 **OOM** 重启，需立即扩容。',
  });
  assert.equal(longHeadingProse.lines.length, 1);
  assert.ok(longHeadingProse.lines[0].includes('`2.1GB`'));
  assert.ok(longHeadingProse.lines[0].includes('**OOM**'));
  assert.equal(longHeadingProse.lines[0].includes('##'), false);

  // Truncation within maxChars inside inline `code` or **bold** leaves zero unbalanced markers
  const countUnbalanced = (txt) => {
    let inCode = false;
    let inBold = false;
    for (let i = 0; i < txt.length; i += 1) {
      if (txt[i] === '`') {
        inCode = !inCode;
      } else if (!inCode && txt[i] === '*' && txt[i + 1] === '*') {
        inBold = !inBold;
        i += 1;
      }
    }
    return inCode || inBold;
  };

  // Case A: cut inside mid-line `code` span rolls back cleanly before opening backtick
  const clipMidCode = extractKeyBriefForGroupChat(
    { status: 'completed', content: '检测到核心配置文件 `very-long-upstream-gateway-config.conf` 存在超时风险。' },
    { maxChars: 24, maxLines: 1 }
  );
  assert.ok(clipMidCode.charCount <= 24);
  assert.ok(clipMidCode.text.endsWith('…'));
  assert.equal(countUnbalanced(clipMidCode.text), false);
  assert.equal(clipMidCode.text.includes('`'), false);

  // Case B: cut inside leading **bold** span closes ** cleanly before ellipsis
  const clipLeadingBold = extractKeyBriefForGroupChat(
    { status: 'completed', content: '**高并发场景下上游容器持续触发连接池耗尽并引发重试风暴**导致全站超时。' },
    { maxChars: 20, maxLines: 1 }
  );
  assert.ok(clipLeadingBold.charCount <= 20);
  assert.ok(clipLeadingBold.text.endsWith('**…'));
  assert.equal(countUnbalanced(clipLeadingBold.text), false);

  // Case C: cut right between the two asterisks of `**` leaves no dangling single `*`
  const clipSplitStar = extractKeyBriefForGroupChat(
    { status: 'completed', content: '检测到关键服务超时 **nginx-upstream-cluster** 需立即重启恢复。' },
    { maxChars: 12, maxLines: 1 }
  );
  assert.ok(clipSplitStar.charCount <= 12);
  assert.equal(countUnbalanced(clipSplitStar.text), false);
  assert.equal(clipSplitStar.text.endsWith('*…'), false);
});

test('Live Channel Collaboration Synthesis: single-role 1:1 room without concurrent runs still returns null', () => {
  // Single role completed + 1 running turn -> not concurrent, only 1 role -> null
  const singleRoleMsgs = [
    { id: 'u1', senderType: 'user', content: '帮我查一下电视样式 CSS' },
    {
      id: 'a1',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      routeMode: 'mention',
      status: 'completed',
      content: '已定位电视主题 CSS 文件。',
    },
    { id: 'u2', senderType: 'user', content: '把字体加大一点' },
    {
      id: 'a2',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      routeMode: 'continuous',
      status: 'running',
      content: '正在修改样式…',
    },
    // System noise should NOT count as a second collaborating role
    {
      id: 'sys-1',
      senderType: 'system',
      roleId: 'system',
      content: '已切换默认模型',
    },
  ];
  assert.equal(extractActiveChiefMission(singleRoleMsgs, ROLES), null);
});

test('Live Channel Collaboration Synthesis: multi-role channel without steward_plan synthesizes DAG, empty foldedBatchMsgIds, and split workbench HTML', () => {
  const channelRoles = [
    ...ROLES,
    { id: 'researcher', name: '调研员', title: '调研员', avatarUrl: '/img/researcher.png' },
  ];

  const messages = [
    { id: 'u-old', senderType: 'user', content: '历史旧话题' },
    { id: 'a-old', senderType: 'agent', roleId: 'guardian', status: 'completed', content: '历史安全回复' },
    { id: 'div-topic', senderType: 'topic_divider', content: '新话题：电视样式重新定制' },
    { id: 'u-1', senderType: 'user', content: '先调研电视大屏 UI 样式规范，再确认当前容器服务状态' },
    {
      id: 'm-res-1',
      senderType: 'agent',
      roleId: 'researcher',
      senderName: '调研员',
      routeMode: 'steward',
      status: 'completed',
      replyToMsgId: 'u-1',
      content: '已整理电视大屏 10-foot UI 规范：焦点边框 3px、安全边距 48px、最小字号 24px。',
      elapsedMs: 4200,
      usage: { inputTokens: 800, outputTokens: 320, totalTokens: 1120 },
      createdAt: '2026-12-12T08:50:00.000Z',
      updatedAt: '2026-12-12T08:50:04.200Z',
      meta: { modelUsed: 'gpt-5' },
    },
    {
      id: 'm-op-1',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      routeMode: 'continuous',
      status: 'completed',
      content: '已检查前端静态资源服务，当前版本在线且热重载正常。',
      elapsedMs: 2100,
      usage: { totalTokens: 640 },
      createdAt: '2026-12-12T08:51:00.000Z',
      updatedAt: '2026-12-12T08:51:02.100Z',
      meta: { modelUsed: 'claude-sonnet-4' },
    },
    { id: 'u-2', senderType: 'user', content: '群管家和开发员同时开始定制电视样式并核对交付清单' },
    {
      id: 'm-chief-run',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '群管家',
      routeMode: 'steward',
      status: 'running',
      replyToMsgId: 'u-2',
      content: '正在思考中…',
      thinkingText: '汇总调研员规范与运维状态，核对定制交付清单',
      traces: [
        { type: 'thought', detail: '对齐电视焦点导航和色彩对比度验收标准' },
        { type: 'tool_call', callId: 'tc-chief-1', tool: 'read_file', title: '读取样式清单', status: 'running' },
      ],
      createdAt: '2026-12-12T08:52:00.000Z',
      updatedAt: '2026-12-12T08:52:10.000Z',
      meta: { modelUsed: 'gpt-5', liveThought: '正在对齐交付标准' },
    },
    {
      id: 'm-dev-run',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      routeMode: 'mention',
      status: 'running',
      replyToMsgId: 'u-2',
      content: '正在执行中…',
      thinkingText: '修改电视端焦点卡片与遥控器导航样式',
      traces: [
        { type: 'thought', detail: '更新 tv-theme.css 中的安全边距与高亮态' },
        { type: 'tool_call', callId: 'tc-dev-1', tool: 'edit_file', title: '编辑 tv-theme.css', status: 'running' },
      ],
      createdAt: '2026-12-12T08:52:01.000Z',
      updatedAt: '2026-12-12T08:52:12.000Z',
      meta: { modelUsed: 'claude-sonnet-4' },
    },
  ];

  const mission = extractActiveChiefMission(messages, channelRoles, { usedTokens: 3200, budgetTokens: 16000 });
  assert.ok(mission);
  assert.equal(mission.isChannelLiveCollab, true);
  assert.equal(mission.foldedBatchMsgIds.size, 0);
  assert.equal(mission.isHistoricalOnly, undefined);
  assert.equal(mission.batchId, 'live-collab:div-topic');
  assert.equal(mission.title, '频道多角色协同（4 角色）');
  assert.equal(mission.missionTitle, '频道多角色协同（4 角色）');
  assert.equal(mission.phase, 'running');
  assert.equal(mission.hasRunning, true);
  assert.equal(mission.isDone, false);
  assert.equal(mission.isCompleted, false);
  assert.equal(mission.runningCount, 2);
  assert.equal(mission.doneCount, 2);
  assert.equal(mission.failedCount, 0);
  assert.equal(mission.totalCount, 4);
  assert.equal(mission.nodes.length, 4);
  assert.equal(mission.batches.length, 1);
  assert.equal(mission.featuredBatch.batchId, mission.batchId);

  // Pre-divider guardian turn must NOT leak into the active topic window
  assert.equal(mission.nodes.some((n) => n.roleId === 'guardian'), false);

  // Verify participating role nodes & metadata
  const resNode = mission.nodes.find((n) => n.roleId === 'researcher');
  const opNode = mission.nodes.find((n) => n.roleId === 'operator');
  const chiefNode = mission.nodes.find((n) => n.roleId === 'chief');
  const devNode = mission.nodes.find((n) => n.roleId === 'developer');
  assert.ok(resNode && opNode && chiefNode && devNode);
  assert.equal(resNode.key, 'live_m-res-1');
  assert.equal(resNode.avatarUrl, '/img/researcher.png');
  assert.equal(resNode.status, 'done');
  assert.equal(resNode.usageTokens, 1120);
  assert.equal(resNode.elapsedMs, 4200);
  assert.equal(resNode.routeMode, 'steward');
  assert.match(resNode.userPrompt, /调研电视大屏/);
  assert.equal(resNode.message, resNode.msg);
  assert.deepEqual(resNode.messages, [resNode.msg]);

  // Parallel peer branches: both concurrent running nodes attach to the preceding completed node (opNode)
  assert.deepEqual(opNode.dependsOn, [resNode.key]);
  assert.deepEqual(chiefNode.dependsOn, [opNode.key]);
  assert.deepEqual(devNode.dependsOn, [opNode.key]);
  assert.equal(mission.interactions.length, 3);

  const layout = computeDagLayout(mission.nodes, mission.interactions, { asymmetric: true });
  assert.equal(layout.nodesByKey[resNode.key].col, 0);
  assert.equal(layout.nodesByKey[opNode.key].col, 1);
  assert.equal(layout.nodesByKey[chiefNode.key].col, 2);
  assert.equal(layout.nodesByKey[devNode.key].col, 2);
  assert.notEqual(layout.nodesByKey[chiefNode.key].y, layout.nodesByKey[devNode.key].y);
  assert.ok(layout.edges.length >= 3);

  // Lookup maps resolve by key and by message id
  assert.equal(mission.allNodesByKey.get(devNode.key), devNode);
  assert.equal(mission.allNodesByMsgId.get('m-dev-run'), devNode);

  // Render split workbench right pane: Role Card Rail + Unified Continuous Role Stream
  const splitAutoRunningHtml = renderSplitWorkbenchRightPaneHtml(mission);
  assert.ok(splitAutoRunningHtml.includes('id="acSplitWorkbench"'));
  assert.ok(splitAutoRunningHtml.includes('class="ac-split-workbench is-role-cards-layout"'));
  assert.ok(splitAutoRunningHtml.includes('class="ac-collab-split-shell is-role-cards"'));
  assert.ok(splitAutoRunningHtml.includes('class="ac-collab-role-rail"'));
  assert.ok(splitAutoRunningHtml.includes('class="ac-collab-role-stream-pane ac-split-detail-sec"'));
  assert.ok(splitAutoRunningHtml.includes('class="ac-cr-card '));
  assert.ok(splitAutoRunningHtml.includes('class="ac-rs-stream ac-split-detail-body"'));
  // Zero 2-level turn-splitting tree, zero top 4-card overview grid, zero horizontal S1~S8 stepper, zero SVG DAG
  assert.equal(splitAutoRunningHtml.includes('ac-collab-tree-pane'), false);
  assert.equal(splitAutoRunningHtml.includes('ac-ct-role-children'), false);
  assert.equal(splitAutoRunningHtml.includes('ac-lc-board'), false);
  assert.equal(splitAutoRunningHtml.includes('ac-mc-modal-stepper'), false);
  assert.equal(splitAutoRunningHtml.includes('ac-split-stepper'), false);
  assert.equal(splitAutoRunningHtml.includes('ac-mc-dag-wrap'), false);
  assert.equal(splitAutoRunningHtml.includes('<svg class="ac-mc-svg"'), false);
  assert.equal(splitAutoRunningHtml.includes('ac-split-inter-badge'), false);
  // Rail header summary
  assert.ok(splitAutoRunningHtml.includes('2 思考中'));
  assert.ok(splitAutoRunningHtml.includes('4 角色 · 4 轮'));
  // Running roles sorted ahead of completed roles in role rail
  assert.ok(
    splitAutoRunningHtml.indexOf('data-collab-select-role="chief"') <
      splitAutoRunningHtml.indexOf('data-collab-select-role="researcher"')
  );
  assert.ok(
    splitAutoRunningHtml.indexOf('data-collab-select-role="developer"') <
      splitAutoRunningHtml.indexOf('data-collab-select-role="operator"')
  );
  // Exactly 4 standalone role cards with select hooks
  const cardMatches = splitAutoRunningHtml.match(/class="ac-cr-card\s/g) || [];
  assert.equal(cardMatches.length, 4);
  assert.ok(splitAutoRunningHtml.includes('data-collab-select-role="chief"'));
  assert.ok(splitAutoRunningHtml.includes('data-collab-select-role="developer"'));
  assert.ok(splitAutoRunningHtml.includes('data-collab-select-role="researcher"'));
  assert.ok(splitAutoRunningHtml.includes('data-collab-select-role="operator"'));
  assert.ok(splitAutoRunningHtml.includes('data-mc-modal-switch="live_m-res-1"'));
  assert.ok(splitAutoRunningHtml.includes('data-mc-modal-switch="live_m-chief-run"'));
  assert.ok(splitAutoRunningHtml.includes('data-mc-modal-switch="live_m-dev-run"'));
  // Running & done SVG status icons + short pills present
  assert.ok(splitAutoRunningHtml.includes('class="ac-ct-ico is-running"'));
  assert.ok(splitAutoRunningHtml.includes('class="ac-ct-ico is-done"'));
  assert.ok(splitAutoRunningHtml.includes('<span>思考中</span>'));
  assert.ok(splitAutoRunningHtml.includes('<span>已回复</span>'));
  // Active running role stream opens its thinking/tools accordion and displays live running indicator
  assert.ok(splitAutoRunningHtml.includes('data-collab-active-role="chief"'));
  assert.ok(splitAutoRunningHtml.includes('class="ac-mc-fold-sec ac-rs-think-fold"'));
  assert.ok(splitAutoRunningHtml.includes('data-mc-fold-key="rs-think-m-chief-run" open'));
  assert.ok(splitAutoRunningHtml.includes('读取样式清单'));
  assert.ok(splitAutoRunningHtml.includes('class="ac-rs-running-live"'));
  assertNoNestedButtons(splitAutoRunningHtml, 'LiveChannelSplitAutoRunning');

  // Selecting a completed role via `selectedRoleId` renders its continuous stream directly with output visible
  const splitSelectedRoleHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'researcher',
  });
  assert.ok(splitSelectedRoleHtml.includes('data-collab-active-role="researcher"'));
  assert.ok(splitSelectedRoleHtml.includes('data-collab-role-stream="researcher"'));
  assert.ok(splitSelectedRoleHtml.includes('data-split-pane="output"'));
  assert.ok(splitSelectedRoleHtml.includes('10-foot UI'));
  assert.ok(splitSelectedRoleHtml.includes('data-jump-msg="m-res-1"'));
  assert.ok(splitSelectedRoleHtml.includes('data-mc-copy-msg="m-res-1"'));
  assertNoNestedButtons(splitSelectedRoleHtml, 'LiveChannelSplitSelectedRole');

  // Selecting by `selectedNodeKey` also activates that node's role card and continuous stream
  const splitSelectedNodeHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'live_m-dev-run',
  });
  assert.ok(splitSelectedNodeHtml.includes('data-collab-active-role="developer"'));
  assert.ok(splitSelectedNodeHtml.includes('群管家和开发员同时开始定制电视样式'));
  assert.ok(splitSelectedNodeHtml.includes('编辑 tv-theme.css'));
  assertNoNestedButtons(splitSelectedNodeHtml, 'LiveChannelSplitSelectedNode');
});

test('Live Channel Collaboration Synthesis: role card rail aggregates multi-turn roles, streams all turns chronologically with deduplicated prompts, and renders unread badges', () => {
  const channelRoles = [
    ...ROLES,
    { id: 'researcher', name: '调研员', title: '调研员' },
  ];

  const messages = [
    { id: 'u-tv-1', senderType: 'user', content: '; @调研员 调研电视控制中心布局规范' },
    {
      id: 'm-res-a',
      senderType: 'agent',
      roleId: 'researcher',
      senderName: '调研员',
      status: 'completed',
      replyToMsgId: 'u-tv-1',
      content: '### 结论\n\n**桌面：** 控制中心采用 2 列卡片网格与大字号焦点态，示意图见 [cur.png](/api/files/cur.png)。',
      elapsedMs: 12000,
      createdAt: '2026-12-12T09:01:00.000Z',
      traces: [{ type: 'tool_call', callId: 't-r1', tool: 'web_search', title: '查询电视规范', status: 'completed' }],
    },
    { id: 'u-tv-2', senderType: 'user', content: '；@开发员 ，把电视端控制中心页面重做并备份' },
    {
      id: 'm-dev-1',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      status: 'completed',
      replyToMsgId: 'u-tv-2',
      content: 'Authorized. Back up the page first.\nFocus is on the control center panel.\nLet me inspect styles now.',
      elapsedMs: 45000,
      createdAt: '2026-12-12T09:02:00.000Z',
      meta: { modelUsed: 'anthropic/claude-sonnet-4' },
      traces: [
        { type: 'thought', detail: '先备份电视控制中心页面再检查样式' },
        { type: 'tool_call', callId: 't-d1', tool: 'run_command', title: '备份页面', status: 'completed' },
        { type: 'tool_call', callId: 't-d2', tool: 'read_file', title: '读取样式', status: 'completed' },
        { type: 'tool_call', callId: 't-d3', tool: 'edit_file', title: '调整布局', status: 'completed' },
      ],
    },
    {
      id: 'm-dev-2',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      status: 'completed',
      replyToMsgId: 'u-tv-2',
      content: '### 当前画面\n\n| 模块 | 状态 |\n| --- | --- |\n| 控制中心 | 已更新 |\n\n已完成控制中心焦点边框与遥控器按键导航改造。',
      elapsedMs: 68000,
      createdAt: '2026-12-12T09:05:00.000Z',
      meta: { modelUsed: 'anthropic/claude-sonnet-4' },
      traces: [
        { type: 'tool_call', callId: 't-d4', tool: 'edit_file', title: '更新焦点态', status: 'completed' },
        { type: 'tool_call', callId: 't-d5', tool: 'run_command', title: '校验构建', status: 'completed' },
      ],
    },
    {
      id: 'm-dev-3',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      status: 'completed',
      replyToMsgId: 'u-tv-2',
      content: 'Authorized. Back up complete.\n\n### 本次补充核验\n**当前状态：**\n电视端 1080p 与 4K 截图均已通过对比验收。',
      elapsedMs: 100000,
      createdAt: '2026-12-12T09:08:00.000Z',
      meta: { modelUsed: 'anthropic/claude-sonnet-4' },
      traces: [
        { type: 'tool_call', callId: 't-d6', tool: 'run_command', title: '生成截图', status: 'completed' },
      ],
    },
    {
      id: 'm-op-a',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'completed',
      content: '### 摘要\n静态资源已刷新至容器，访问延迟 18ms。',
      elapsedMs: 8500,
      createdAt: '2026-12-12T09:09:00.000Z',
    },
    {
      id: 'm-chief-a',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '群管家',
      status: 'completed',
      content: '### 总结\n四方协同已完成，控制中心电视样式已上线可验收。',
      elapsedMs: 5200,
      createdAt: '2026-12-12T09:10:00.000Z',
    },
    {
      id: 'm-op-b',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'completed',
      content: '已完成线上缓存清理并确认 200 正常。',
      elapsedMs: 3100,
      createdAt: '2026-12-12T09:11:00.000Z',
    },
  ];

  const mission = extractActiveChiefMission(messages, channelRoles);
  assert.ok(mission);
  assert.equal(mission.isChannelLiveCollab, true);
  assert.equal(mission.nodes.length, 7);

  // Verify title & summary never leak bare headings (`结论`, `当前画面`, `本次补充核验`) or raw English narration
  const resNode = mission.nodesByKey['live_m-res-a'];
  const dev1 = mission.nodesByKey['live_m-dev-1'];
  const dev2 = mission.nodesByKey['live_m-dev-2'];
  const dev3 = mission.nodesByKey['live_m-dev-3'];
  const opNode = mission.nodesByKey['live_m-op-a'];
  const chiefNode = mission.nodesByKey['live_m-chief-a'];

  assert.notEqual(resNode.title, '结论');
  assert.ok(resNode.summary.includes('桌面：控制中心采用 2 列卡片网格') || resNode.summary.includes('桌面： 控制中心采用 2 列卡片网格'));
  assert.ok(resNode.summary.includes('cur.png'));
  assert.equal(resNode.summary.includes('/api/files/'), false);
  assert.equal(resNode.summary.includes('**'), false);

  assert.equal(dev1.title.includes('Authorized'), false);
  assert.equal(dev1.title.includes('Focus is on'), false);
  assert.ok(dev1.title.includes('把电视端控制中心页面重做并备份'));
  assert.equal(dev1.title.startsWith(';'), false);
  assert.equal(dev1.title.includes('@开发员'), false);
  assert.equal(dev1.summary, '已完成 · 调用 3 次工具');

  assert.equal(dev2.title, '已完成控制中心焦点边框与遥控器按键导航改造。');
  assert.equal(dev2.summary, '已完成控制中心焦点边框与遥控器按键导航改造。');
  assert.equal(dev2.summary.includes('---'), false);

  assert.equal(dev3.summary.includes('Authorized'), false);
  assert.equal(dev3.summary.includes('本次补充核验'), false);
  assert.equal(dev3.summary.includes('当前状态'), false);
  assert.equal(dev3.summary, '电视端 1080p 与 4K 截图均已通过对比验收。');

  assert.notEqual(opNode.title, '摘要');
  assert.notEqual(chiefNode.title, '总结');

  // Verify groupLiveCollabNodesByRole aggregation & ordering
  const groups = groupLiveCollabNodesByRole(mission.nodes);
  assert.equal(groups.length, 4);
  assert.equal(groups[0].roleId, 'operator'); // most recently active (m-op-b)
  const devGroup = groups.find((g) => g.roleId === 'developer');
  assert.ok(devGroup);
  assert.equal(devGroup.roleTurns.length, 3);
  assert.equal(devGroup.totalTools, 6);
  assert.equal(devGroup.modelName, 'anthropic/claude-sonnet-4');
  assert.deepEqual(
    devGroup.roleTurns.map((t) => t.turnNumber),
    [1, 2, 3]
  );

  // Render split pane with `live_m-dev-2` selected & 2 unread developer turns (`m-dev-2`, `m-dev-3`) + 1 unread operator turn (`m-op-b`)
  const html = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'live_m-dev-2',
    unreadMsgIds: new Set(['m-dev-2', 'm-dev-3', 'm-op-b']),
  });
  assert.ok(html.includes('class="ac-split-workbench is-role-cards-layout"'));
  assert.ok(html.includes('class="ac-collab-split-shell is-role-cards"'));
  assert.ok(html.includes('class="ac-collab-role-rail"'));
  assert.ok(html.includes('4 个角色'));
  assert.ok(html.includes('共 7 轮对话'));
  assert.ok(html.includes('3 新回复'));
  assert.ok(html.includes('data-split-pane="output"'));
  assert.equal(html.includes('ac-mc-dag-wrap'), false);
  assert.equal(html.includes('ac-lc-board'), false);
  assert.equal(html.includes('ac-mc-modal-stepper'), false);
  assert.equal(html.includes('ac-split-inter-badge'), false);
  assert.equal(html.includes('ac-collab-tree-pane'), false);

  // Exactly 4 standalone role cards (developer aggregated into ONE card with count unread badge `2`, operator with dot badge)
  const roleCardMatches = html.match(/class="ac-cr-card\s/g) || [];
  assert.equal(roleCardMatches.length, 4);
  assert.ok(html.includes('class="ac-cr-unread-badge is-count"'));
  assert.ok(html.includes('>2</span>'));
  assert.ok(html.includes('class="ac-cr-unread-badge is-dot"'));
  // Left role card preview for developer uses clean Chinese conclusion, strips provider prefix on model name (`claude-sonnet-4`)
  const railSlice = html.slice(0, html.indexOf('class="ac-collab-role-stream-pane'));
  assert.ok(railSlice.includes('电视端 1080p 与 4K 截图均已通过对比验收。'));
  assert.ok(railSlice.includes('共 3 轮 · 6 工具 · claude-sonnet-4'));
  assert.equal(railSlice.includes('Authorized. Back up'), false);
  assert.equal(railSlice.includes('Focus is on'), false);

  // Right continuous stream pane shows ALL 3 developer turns chronologically (#1 -> #2 -> #3)
  const streamSlice = html.slice(html.indexOf('class="ac-collab-role-stream-pane'));
  assert.ok(streamSlice.includes('data-collab-active-role="developer"'));
  assert.ok(streamSlice.includes('共 3 轮 · 6 次工具 · anthropic/claude-sonnet-4'));
  const idxTurn1 = streamSlice.indexOf('data-rs-msg="m-dev-1"');
  const idxTurn2 = streamSlice.indexOf('data-rs-msg="m-dev-2"');
  const idxTurn3 = streamSlice.indexOf('data-rs-msg="m-dev-3"');
  assert.ok(idxTurn1 > 0 && idxTurn2 > idxTurn1 && idxTurn3 > idxTurn2);
  // Deduplicated user prompt: first turn renders full user question context card, turns #2 & #3 render compact continuation tag
  assert.equal((streamSlice.match(/class="ac-rs-ctx-card is-user-question ac-rs-trigger is-user"/g) || []).length, 1);
  assert.equal((streamSlice.match(/class="ac-rs-trigger is-continuation"/g) || []).length, 2);
  assert.ok(streamSlice.includes('↳ 承接上轮继续'));
  // Completed turn folds are collapsed by default (no ` open>`), with clean 1-line summary previews
  assert.ok(streamSlice.includes('data-mc-fold-key="rs-turn-m-dev-1">'));
  assert.ok(streamSlice.includes('data-mc-fold-key="rs-turn-m-dev-2">'));
  assert.ok(streamSlice.includes('data-mc-fold-key="rs-turn-m-dev-3">'));
  assert.ok(streamSlice.includes('class="ac-rs-turn-summary-preview"'));
  // Completed thinking/tools accordions exist and are collapsed by default (no ` open>`)
  assert.ok(streamSlice.includes('data-mc-fold-key="rs-think-m-dev-1">'));
  assert.ok(streamSlice.includes('先备份电视控制中心页面再检查样式'));
  assert.ok(streamSlice.includes('class="ac-mc-tool-list"'));
  assert.ok(streamSlice.includes('备份页面'));
  assert.ok(streamSlice.includes('已完成控制中心焦点边框与遥控器按键导航改造。'));
  assert.ok(streamSlice.includes('电视端 1080p 与 4K 截图均已通过对比验收。'));

  // Direct renderCollabRoleCardRailHtml & renderCollabRoleStreamPaneHtml sanity + zero nested buttons
  assertNoNestedButtons(html, 'LiveChannelRoleCardsSplit');
  const directRailHtml = renderCollabRoleCardRailHtml(mission.nodes, {
    batchId: mission.batchId,
    selectedRoleId: 'chief',
    unreadMsgIds: new Set(['m-dev-3']),
  });
  assert.ok(directRailHtml.includes('data-collab-select-role="chief"'));
  assert.ok(directRailHtml.includes('aria-current="true"'));
  assertNoNestedButtons(directRailHtml, 'DirectRoleCardRail');

  const directStreamHtml = renderCollabRoleStreamPaneHtml(mission, devGroup, {
    batchId: mission.batchId,
    messages,
  });
  assert.ok(directStreamHtml.includes('data-collab-role-stream="developer"'));
  assertNoNestedButtons(directStreamHtml, 'DirectRoleStreamPane');

  // Legacy exports remain intact & valid
  const legacyTreeHtml = renderCollabTreePaneHtml(mission.nodes, {
    batchId: mission.batchId,
    selectedNodeKey: 'live_m-dev-2',
    collapsedRoleIds: new Set(['developer']),
    expandedRoleIds: new Set(['operator']),
  });
  assert.ok(legacyTreeHtml.includes('data-collab-toggle-role="developer" aria-expanded="false"'));
  assert.ok(legacyTreeHtml.includes('data-collab-toggle-role="operator" aria-expanded="true"'));
  assertNoNestedButtons(legacyTreeHtml, 'LegacyTreePane');

  const directBoardHtml = renderLiveCollabBoardHtml(mission.nodes, {
    batchId: mission.batchId,
    selectedNodeKey: 'live_m-dev-1',
  });
  assert.ok(directBoardHtml.includes('已完成 · 调用 3 次工具'));
  assertNoNestedButtons(directBoardHtml, 'LiveCollabBoardDirect');
});

test('Live Channel Collaboration Synthesis: resolveDefaultSplitNodeKey, resolveDefaultSplitTab, SVG status icons, and failed/alert turns', () => {
  // 1. Concurrent running agents -> side-by-side roots + picks running node
  const concurrentMsgs = [
    { id: 'u-par', senderType: 'user', content: '并行跑两个巡检任务' },
    {
      id: 'm-run-1',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '群管家',
      routeMode: 'steward',
      status: 'running',
      content: '正在执行任务 A…',
      traces: [{ type: 'thought', detail: '分析分支 A' }],
    },
    {
      id: 'm-run-2',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      routeMode: 'mention',
      status: 'queued',
      content: '排队中…',
    },
  ];
  const parMission = extractActiveChiefMission(concurrentMsgs, ROLES);
  assert.ok(parMission);
  assert.equal(parMission.isChannelLiveCollab, true);
  assert.equal(parMission.foldedBatchMsgIds.size, 0);
  assert.equal(parMission.runningCount, 2);
  assert.deepEqual(parMission.nodes[0].dependsOn, []);
  assert.deepEqual(parMission.nodes[1].dependsOn, []);
  assert.ok(parMission.interactions.length >= 1);
  assert.equal(resolveDefaultSplitNodeKey(parMission), 'live_m-run-1');

  // 2. resolveDefaultSplitTab A2 rules:
  //    - running with placeholder text -> `trace`
  //    - running once real output text arrives -> `output`
  //    - completed node -> `output`
  //    - user manual pin always wins
  assert.equal(hasRealNodeOutput({ status: 'running', msg: { status: 'running', content: '正在思考中…' } }), false);
  assert.equal(
    resolveDefaultSplitTab({ status: 'running', msg: { status: 'running', content: '正在思考中…' } }),
    'trace'
  );
  assert.equal(
    resolveDefaultSplitTab(
      { status: 'running', msg: { status: 'running', content: '正在思考中…' } },
      { userSelectedTab: 'output' }
    ),
    'output'
  );
  assert.equal(
    hasRealNodeOutput({ status: 'running', msg: { status: 'running', content: '已完成前 2 项检查，结论如下：' } }),
    true
  );
  assert.equal(
    resolveDefaultSplitTab({ status: 'running', msg: { status: 'running', content: '已完成前 2 项检查，结论如下：' } }),
    'output'
  );
  assert.equal(
    resolveDefaultSplitTab({ status: 'done', msg: { status: 'completed', content: '全部通过。' } }),
    'output'
  );
  assert.equal(
    resolveDefaultSplitTab(
      { status: 'done', msg: { status: 'completed', content: '全部通过。' } },
      { userSelectedTab: 'context' }
    ),
    'handoff'
  );

  // Running node WITH streamed real output renders `output` (思考结果) by default in split workbench
  const streamingRealMsgs = [
    { id: 'u-st', senderType: 'user', content: '核查电视布局' },
    { id: 'm-op-st', senderType: 'agent', roleId: 'operator', status: 'completed', content: '容器正常。' },
    {
      id: 'm-dev-st',
      senderType: 'agent',
      roleId: 'developer',
      status: 'running',
      content: '已定位到 1080p 电视端卡片间距偏小的问题，正在补充 4K 适配样式。',
    },
  ];
  const streamMission = extractActiveChiefMission(streamingRealMsgs, ROLES);
  const streamSplitHtml = renderSplitWorkbenchRightPaneHtml(streamMission);
  assert.ok(streamSplitHtml.includes('data-split-pane="output"'));
  assert.ok(streamSplitHtml.includes('已定位到 1080p 电视端卡片间距偏小的问题'));
  assertNoNestedButtons(streamSplitHtml, 'LiveChannelStreamingRealOutput');

  // 3. All 4 SVG status icons render properly
  assert.ok(renderCollabStatusIconSvg('running').includes('class="ac-ct-ico is-running"'));
  assert.ok(renderCollabStatusIconSvg('alert').includes('class="ac-ct-ico is-alert"'));
  assert.ok(renderCollabStatusIconSvg('failed').includes('class="ac-ct-ico is-failed"'));
  assert.ok(renderCollabStatusIconSvg('blocked').includes('class="ac-ct-ico is-failed"'));
  assert.ok(renderCollabStatusIconSvg('done').includes('class="ac-ct-ico is-done"'));

  // 4. Completed + running mix -> resolveDefaultSplitNodeKey picks the running node over earlier completed nodes
  const mixedMsgs = [
    { id: 'u-m1', senderType: 'user', content: '先排查网络再改代码' },
    { id: 'm-done-1', senderType: 'agent', roleId: 'operator', status: 'completed', content: '网络链路正常。' },
    { id: 'm-run-dev', senderType: 'agent', roleId: 'developer', status: 'running', content: '正在生成补丁…' },
  ];
  const mixedMission = extractActiveChiefMission(mixedMsgs, ROLES);
  assert.ok(mixedMission);
  assert.equal(resolveDefaultSplitNodeKey(mixedMission), 'live_m-run-dev');

  // 5. Failed & alert turns in live channel collab render crisp status icons, failure card cleanly without steward retry button, stepper, or horizontal DAG
  const failedMsgs = [
    { id: 'u-f1', senderType: 'user', content: '同步部署配置' },
    {
      id: 'm-chief-alert',
      senderType: 'agent',
      roleId: 'chief',
      status: 'completed',
      content: '需要确认是否重启网关服务。',
      meta: { pendingApproval: { risk: '短时断网', reason: '需审批' } },
    },
    { id: 'm-dev-err', senderType: 'agent', roleId: 'developer', status: 'failed', content: '执行失败：远端 SSH 拒绝连接' },
  ];
  const failMission = extractActiveChiefMission(failedMsgs, ROLES);
  assert.ok(failMission);
  assert.equal(failMission.phase, 'failed');
  assert.equal(failMission.failedCount, 1);
  assert.equal(failMission.nodes[1].status, 'failed');
  assert.equal(failMission.interactions[0].label, '分派');
  const failSplitHtml = renderSplitWorkbenchRightPaneHtml(failMission, {
    selectedNodeKey: 'live_m-dev-err',
    unreadMsgIds: new Set(['m-dev-err']),
  });
  assert.ok(failSplitHtml.includes('class="ac-collab-split-shell is-role-cards"'));
  assert.ok(failSplitHtml.includes('class="ac-collab-role-rail"'));
  assert.ok(failSplitHtml.includes('class="ac-ct-ico is-failed"'));
  assert.ok(failSplitHtml.includes('class="ac-ct-ico is-alert"'));
  assert.ok(failSplitHtml.includes('class="ac-cr-unread-badge is-dot"'));
  assert.ok(failSplitHtml.includes('data-split-pane="output"'));
  assert.equal(failSplitHtml.includes('ac-lc-board'), false);
  assert.equal(failSplitHtml.includes('ac-mc-dag-wrap'), false);
  assert.equal(failSplitHtml.includes('ac-mc-modal-stepper'), false);
  assert.ok(failSplitHtml.includes('class="ac-mc-fail-card"'));
  assert.equal(failSplitHtml.includes('data-mc-retry-step="1"'), false);
  assertNoNestedButtons(failSplitHtml, 'LiveChannelSplitFailed');

  // Selecting the alert role (`chief`) renders inline redline approve/reject actions in stream header
  const alertRoleSplitHtml = renderSplitWorkbenchRightPaneHtml(failMission, {
    selectedRoleId: 'chief',
  });
  assert.ok(alertRoleSplitHtml.includes('data-collab-active-role="chief"'));
  assert.ok(alertRoleSplitHtml.includes('data-redline-decide="approve"'));
  assert.ok(alertRoleSplitHtml.includes('data-redline-decide="reject"'));
  assert.ok(alertRoleSplitHtml.includes('data-redline-msg="m-chief-alert"'));
  assertNoNestedButtons(alertRoleSplitHtml, 'LiveChannelSplitAlertRole');
});

test('Live Channel Collaboration Synthesis: role card sorting (running > alert > recency), 9+ unread badge cap, agent handoff trigger, and empty guards', () => {
  assert.deepEqual(groupLiveCollabNodesByRole([]), []);
  assert.equal(renderCollabRoleCardRailHtml([]), '');
  assert.equal(renderCollabRoleStreamPaneHtml({}, null), '');

  const syntheticNodes = [
    {
      key: 'live_m-run',
      stepIndex: 0,
      roleId: 'chief',
      roleName: '群管家',
      status: 'running',
      msgId: 'm-run',
      msg: { id: 'm-run', status: 'running', content: '正在思考中…', traces: [{ type: 'thought', detail: '正在汇总各端检查结果' }] },
    },
    {
      key: 'live_m-alert',
      stepIndex: 1,
      roleId: 'guardian',
      roleName: '安全官',
      status: 'alert',
      liveText: '需确认开放 8443 端口',
      msgId: 'm-alert',
      msg: { id: 'm-alert', status: 'completed', content: '请确认端口策略', meta: { pendingApproval: { risk: '开放 8443 端口' } } },
    },
    ...Array.from({ length: 10 }, (_, idx) => ({
      key: `live_m-dev-${idx}`,
      stepIndex: 2 + idx,
      roleId: 'developer',
      roleName: '开发员',
      status: 'done',
      summary: `第 ${idx + 1} 次代码核验通过。`,
      msgId: `m-dev-${idx}`,
      msg: {
        id: `m-dev-${idx}`,
        senderType: 'agent',
        roleId: 'developer',
        senderName: '开发员',
        status: 'completed',
        replyToMsgId: idx === 0 ? 'm-alert' : 'u-hand',
        content: `已完成第 ${idx + 1} 项修改。`,
        createdAt: `2026-12-12T10:${String(idx).padStart(2, '0')}:00.000Z`,
      },
    })),
  ];

  const groups = groupLiveCollabNodesByRole(syntheticNodes);
  assert.deepEqual(
    groups.map((g) => g.roleId),
    ['chief', 'guardian', 'developer']
  );

  const unreadIds = new Set(Array.from({ length: 10 }, (_, idx) => `m-dev-${idx}`));
  const railHtml = renderCollabRoleCardRailHtml(syntheticNodes, {
    batchId: 'live-collab:sort-test',
    unreadMsgIds: unreadIds,
  });
  assert.ok(railHtml.includes('10 新回复'));
  assert.ok(railHtml.includes('class="ac-cr-unread-badge is-count"'));
  assert.ok(railHtml.includes('>9+</span>'));
  assert.ok(railHtml.includes('<span>待确认</span>'));
  assertNoNestedButtons(railHtml, 'LiveChannelRoleRailSortCap');

  const allMsgsById = new Map([
    ['m-alert', { id: 'm-alert', senderType: 'agent', senderName: '安全官', content: '已核查防火墙规则，建议开发员同步更新端口配置。' }],
    ['u-hand', { id: 'u-hand', senderType: 'user', senderName: '杰', content: '继续完成剩余修改' }],
  ]);
  const devGroup = groups.find((g) => g.roleId === 'developer');
  const streamHtml = renderCollabRoleStreamPaneHtml({ batchId: 'live-collab:sort-test', allMsgsById }, devGroup, {
    batchId: 'live-collab:sort-test',
  });
  assert.ok(streamHtml.includes('class="ac-rs-ctx-card is-role-handoff ac-rs-trigger is-handoff"'));
  assert.ok(streamHtml.includes('安全官 · 角色交接'));
  assert.ok(streamHtml.includes('class="ac-rs-ctx-card is-user-question ac-rs-trigger is-user"'));
  assert.ok(streamHtml.includes('class="ac-rs-trigger is-continuation"'));
  assertNoNestedButtons(streamHtml, 'LiveChannelRoleStreamHandoff');
});

test('Live Channel Collaboration Synthesis: cancelled turn with stale placeholder strips 正在思考中..., hides copy, shows 已中止, and uses live-collab copy without retry hint', () => {
  assert.ok(renderCollabStatusIconSvg('cancelled').includes('class="ac-ct-ico is-cancelled"'));

  const cancelledMsgs = [
    { id: 'u-c1', senderType: 'user', senderName: '杰', content: '查一下 NAS 磁盘健康状态' },
    {
      id: 'm-chief-cancel',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '群管家',
      routeMode: 'steward',
      status: 'cancelled',
      content: '正在思考中...',
      replyToMsgId: 'u-c1',
      createdAt: '2026-12-12T10:00:00.000Z',
      updatedAt: '2026-12-12T10:00:06.000Z',
      traces: [
        { type: 'tool_call', tool: 'ssh_exec', detail: 'smartctl -H /dev/sda', status: 'done', durationMs: 1200 },
      ],
    },
    {
      id: 'm-op-ok',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维官',
      routeMode: 'mention',
      status: 'completed',
      content: '已完成巡检：所有磁盘健康。',
      replyToMsgId: 'u-c1',
      createdAt: '2026-12-12T10:00:02.000Z',
      updatedAt: '2026-12-12T10:00:08.000Z',
    },
  ];

  const mission = extractActiveChiefMission(cancelledMsgs, ROLES);
  assert.ok(mission);
  assert.equal(mission.isChannelLiveCollab, true);

  const splitHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'chief',
    messages: cancelledMsgs,
  });

  // Never leaks stale placeholder content or renders bogus output / copy buttons
  assert.equal(splitHtml.includes('正在思考中...'), false);
  assert.equal(splitHtml.includes('class="ac-rs-output"'), false);
  assert.equal(splitHtml.includes('data-mc-copy-output="1"'), false);

  // Shows calm 已中止 status and 已手动中止 preview instead of alarming 异常
  assert.ok(splitHtml.includes('class="ac-cr-status-pill is-cancelled"'));
  assert.ok(splitHtml.includes('<span>已中止</span>'));
  assert.ok(splitHtml.includes('class="ac-rs-turn-status is-cancelled">已中止</span>'));
  assert.ok(splitHtml.includes('<div class="ac-cr-preview">已手动中止</div>'));
  assert.equal(splitHtml.includes('>异常</span>'), false);

  // Failure card summary does not tell user to click a non-existent retry button
  assert.ok(splitHtml.includes('⚠️ 已手动中止'));
  assert.equal(splitHtml.includes('点击重试重新派发'), false);
  assert.ok(splitHtml.includes('可在左侧群聊继续追问或重新发起'));
  assert.equal(splitHtml.includes('data-mc-retry-step="1"'), false);
  assertNoNestedButtons(splitHtml, 'LiveChannelSplitCancelledPlaceholder');

  // Multi-turn role: turn #1 has real output, turn #2 is cancelled with placeholder ->
  // header copy falls back to turn #1's msgId while turn #2 has no copy button
  const multiTurnCancelledMsgs = [
    ...cancelledMsgs,
    {
      id: 'm-op-cancel-2',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维官',
      routeMode: 'mention',
      status: 'cancelled',
      content: '正在思考中...',
      replyToMsgId: 'u-c1',
      createdAt: '2026-12-12T10:01:00.000Z',
      updatedAt: '2026-12-12T10:01:05.000Z',
    },
  ];
  const multiMission = extractActiveChiefMission(multiTurnCancelledMsgs, ROLES);
  const opSplitHtml = renderSplitWorkbenchRightPaneHtml(multiMission, {
    selectedRoleId: 'operator',
    messages: multiTurnCancelledMsgs,
  });
  assert.equal(opSplitHtml.includes('正在思考中...'), false);
  assert.ok(opSplitHtml.includes('data-mc-copy-msg="m-op-ok"'));
  assert.equal(opSplitHtml.includes('data-mc-copy-msg="m-op-cancel-2"'), false);
  assert.ok(opSplitHtml.includes('已完成巡检：所有磁盘健康。'));
  assertNoNestedButtons(opSplitHtml, 'LiveChannelSplitMultiTurnCancelled');
});

test('Live Channel Collaboration Synthesis: condenseContextForHuman, typed context cards (user/chief/peer/steer), and collapsible turn folds', () => {
  // 1. condenseContextForHuman strips AI boilerplate, code blocks, JSON, mentions, markdown, and English preamble
  const noisyAiDispatch = [
    '[dispatch] 【系统指令】',
    '你是资深运维专家，请严格按照以下格式输出。',
    '【输出格式】',
    '- 必须使用 JSON 格式',
    '- 不要输出多余寒暄',
    '【任务目标】',
    'I will inspect the NAS first.',
    '### 核心任务',
    '@运维专员 请根据以上上下文，**排查 NAS 磁盘 `/dev/sda` SMART 告警**并确认是否需要更换硬盘。',
    '```json',
    '{"disk": "/dev/sda", "action": "smartctl"}',
    '```',
    '【注意事项】',
    '严禁重启宿主机。',
  ].join('\n');

  const condensedDispatch = condenseContextForHuman(noisyAiDispatch, { kind: 'dispatch', maxLen: 130 });
  assert.ok(condensedDispatch.includes('排查 NAS 磁盘 /dev/sda SMART 告警并确认是否需要更换硬盘'));
  assert.equal(condensedDispatch.includes('系统指令'), false);
  assert.equal(condensedDispatch.includes('你是资深运维专家'), false);
  assert.equal(condensedDispatch.includes('JSON'), false);
  assert.equal(condensedDispatch.includes('@运维专员'), false);
  assert.equal(condensedDispatch.includes('```'), false);
  assert.equal(condensedDispatch.includes('**'), false);
  assert.equal(condensedDispatch.includes('###'), false);
  assert.equal(condensedDispatch.includes('I will inspect'), false);
  assert.equal(condensedDispatch.includes('严禁重启'), false);

  // User question mode strips leading @mention when question follows, preserves natural wording
  assert.equal(
    condenseContextForHuman('; @开发员 ，帮我把电视端控制中心布局重做并做好备份', { kind: 'user', maxLen: 220 }),
    '帮我把电视端控制中心布局重做并做好备份'
  );
  assert.equal(condenseContextForHuman('正在思考中...', { kind: 'handoff' }), '');

  // 2. Typed context cards + collapsible turn folds in renderCollabRoleStreamPaneHtml
  const channelMsgs = [
    {
      id: 'u-q1',
      senderType: 'user',
      senderName: '杰',
      content: '@群管家 排查网关 502 异常并顺便升级健康检查脚本',
      createdAt: '2026-12-12T10:00:00.000Z',
    },
    {
      id: 'm-chief-dispatch',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '群管家',
      routeMode: 'steward',
      status: 'completed',
      replyToMsgId: 'u-q1',
      content:
        '【系统指令】\n你是运维官。\n【任务目标】\n@运维专员 请根据以上上下文，检查反代容器 upstream 端口和最近 502 错误日志。',
      createdAt: '2026-12-12T10:00:05.000Z',
    },
    {
      id: 'm-op-done',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      routeMode: 'steward_dispatch',
      status: 'completed',
      replyToMsgId: 'm-chief-dispatch',
      content: '已定位 502 根因：upstream 指向旧端口 8081，建议开发员同步更新健康检查端口配置。',
      createdAt: '2026-12-12T10:00:15.000Z',
      updatedAt: '2026-12-12T10:00:25.000Z',
      meta: {
        guided_notes: [
          { text: '优先看 nginx error.log' },
          { text: '不要重启主网关' },
        ],
      },
    },
    {
      id: 'm-dev-running',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      routeMode: 'mention',
      status: 'running',
      replyToMsgId: 'm-op-done',
      content: '正在思考中...',
      createdAt: '2026-12-12T10:00:30.000Z',
      traces: [{ type: 'tool_call', callId: 'tc-1', tool: 'edit_file', title: '更新健康检查脚本', status: 'running' }],
      meta: {
        steering: { latestText: '顺便把超时改成 5s' },
      },
    },
    {
      id: 'm-dev-finished',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      routeMode: 'mention',
      status: 'completed',
      replyToMsgId: 'm-op-done',
      content: '健康检查脚本已更新为 8082 端口且超时调整为 5 秒。',
      createdAt: '2026-12-12T10:01:00.000Z',
      updatedAt: '2026-12-12T10:01:12.000Z',
    },
  ];

  const mission = extractActiveChiefMission(channelMsgs, ROLES);
  assert.ok(mission);

  // 2a. Operator stream: shows BOTH user question card (walked up 2 hops to u-q1!) AND condensed chief dispatch card AND mid-run steer card; completed turn is collapsed by default
  const opHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'operator',
    messages: channelMsgs,
  });
  assert.ok(opHtml.includes('class="ac-rs-ctx-stack"'));
  assert.ok(opHtml.includes('class="ac-rs-ctx-card is-user-question ac-rs-trigger is-user"'));
  assert.ok(opHtml.includes('<span class="ac-rs-ctx-badge is-user">我的提问</span>'));
  assert.ok(opHtml.includes('排查网关 502 异常并顺便升级健康检查脚本'));
  assert.ok(opHtml.includes('class="ac-rs-ctx-card is-chief-dispatch ac-rs-trigger is-handoff"'));
  assert.ok(opHtml.includes('<span class="ac-rs-ctx-badge is-chief">群管家 · 任务派发</span>'));
  assert.ok(opHtml.includes('检查反代容器 upstream 端口和最近 502 错误日志'));
  assert.equal(opHtml.includes('【系统指令】'), false);
  assert.ok(opHtml.includes('class="ac-rs-ctx-card is-user-steer"'));
  assert.ok(opHtml.includes('中途补充引导 · 2 条'));
  assert.ok(opHtml.includes('优先看 nginx error.log；不要重启主网关'));
  // Completed turn card is collapsed by default (no ` open>`) with 1-line summary preview
  assert.ok(opHtml.includes('data-mc-fold-key="rs-turn-m-op-done">'));
  assert.equal(opHtml.includes('data-mc-fold-key="rs-turn-m-op-done" open>'), false);
  assert.ok(opHtml.includes('class="ac-rs-turn-summary-preview"'));
  assert.ok(opHtml.includes('已定位 502 根因'));
  assertNoNestedButtons(opHtml, 'LiveChannelTypedCtxOperator');

  // 2b. Operator turn explicitly selected via `selectedMsgId` -> expanded (` open>`)!
  const opSelectedHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'operator',
    selectedMsgId: 'm-op-done',
    messages: channelMsgs,
  });
  assert.ok(opSelectedHtml.includes('data-mc-fold-key="rs-turn-m-op-done" open>'));
  assertNoNestedButtons(opSelectedHtml, 'LiveChannelTypedCtxOperatorSelected');

  // 2c. Developer stream: shows user question (walked up 3 hops!), peer role handoff from 运维专员, steering fallback from steering.latestText; running turn is OPEN with `.ac-mc-live-pill`, completed turn #2 is COLLAPSED
  const devHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'developer',
    messages: channelMsgs,
  });
  assert.ok(devHtml.includes('class="ac-rs-ctx-card is-user-question ac-rs-trigger is-user"'));
  assert.ok(devHtml.includes('排查网关 502 异常并顺便升级健康检查脚本'));
  assert.ok(devHtml.includes('class="ac-rs-ctx-card is-role-handoff ac-rs-trigger is-handoff"'));
  assert.ok(devHtml.includes('运维专员 · 角色交接'));
  assert.ok(devHtml.includes('已定位 502 根因'));
  assert.ok(devHtml.includes('class="ac-rs-ctx-card is-user-steer"'));
  assert.ok(devHtml.includes('顺便把超时改成 5s'));
  // Running turn #1 is open + has .ac-mc-live-pill
  assert.ok(devHtml.includes('data-mc-fold-key="rs-turn-m-dev-running" open>'));
  assert.ok(devHtml.includes('ac-mc-live-pill'));
  // Completed turn #2 is collapsed by default
  assert.ok(devHtml.includes('data-mc-fold-key="rs-turn-m-dev-finished">'));
  assert.equal(devHtml.includes('data-mc-fold-key="rs-turn-m-dev-finished" open>'), false);
  assertNoNestedButtons(devHtml, 'LiveChannelTypedCtxDeveloper');

  // 2d. Chief dispatch deduplication: when dispatch text duplicates the user question verbatim, render clean compact dispatch note instead of duplicate sentence
  const dupDispatchMsgs = [
    { id: 'u-dup', senderType: 'user', senderName: '杰', content: '检查所有 Docker 容器内存占用' },
    {
      id: 'm-op-dup',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      routeMode: 'steward_dispatch',
      status: 'completed',
      replyToMsgId: 'u-dup',
      content: '已检查完毕，内存占用均在 45% 以下。',
      meta: { taskGoal: '检查所有 Docker 容器内存占用' },
    },
    {
      id: 'm-chief-dup',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '群管家',
      status: 'completed',
      replyToMsgId: 'u-dup',
      content: '已派发运维专员核查。',
    },
  ];
  const dupMission = extractActiveChiefMission(dupDispatchMsgs, ROLES);
  const dupOpHtml = renderSplitWorkbenchRightPaneHtml(dupMission, {
    selectedRoleId: 'operator',
    messages: dupDispatchMsgs,
  });
  assert.ok(dupOpHtml.includes('已由群管家分派给运维专员执行此问题'));
  assertNoNestedButtons(dupOpHtml, 'LiveChannelTypedCtxDupDispatch');
});

test('Live Channel Collaboration Synthesis: hasUnresolvedUserInteraction keeps unanswered interactive turns alert/open with dismiss button and flips to done when answered, acted, or dismissed', () => {
  const baseChoiceMsg = {
    id: 'm-choice-1',
    senderType: 'agent',
    roleId: 'developer',
    senderName: '开发员',
    status: 'completed',
    content: '请选择你要使用的部署策略：',
    createdAt: '2026-12-12T11:00:00.000Z',
    updatedAt: '2026-12-12T11:00:10.000Z',
    meta: {
      uiBlocks: [
        {
          type: 'choice_card',
          title: '部署策略选择',
          options: [
            { id: 'blue_green', label: '蓝绿发布' },
            { id: 'rolling', label: '滚动更新' },
          ],
        },
      ],
    },
  };

  const passiveInfoMsg = {
    id: 'm-info-1',
    senderType: 'agent',
    roleId: 'operator',
    senderName: '运维专员',
    status: 'completed',
    content: '当前节点指标摘要如下。',
    createdAt: '2026-12-12T11:00:02.000Z',
    updatedAt: '2026-12-12T11:00:08.000Z',
    meta: {
      uiBlocks: [
        { type: 'info_card', title: '节点状态', items: [{ label: 'CPU', value: '18%' }] },
      ],
    },
  };

  const secretReqMsg = {
    id: 'm-secret-1',
    senderType: 'agent',
    roleId: 'guardian',
    status: 'completed',
    content: '请提供 API Token。',
    createdAt: '2026-12-12T11:00:00.000Z',
    updatedAt: '2026-12-12T11:00:05.000Z',
    meta: { secretRequest: { status: 'pending', key: 'API_TOKEN' } },
  };

  // Passive info card is NOT an unresolved interaction
  assert.equal(hasUnresolvedUserInteraction(passiveInfoMsg, [passiveInfoMsg]), false);
  // User messages are never flagged
  assert.equal(hasUnresolvedUserInteraction({ id: 'u1', senderType: 'user', meta: { uiBlocks: [{ type: 'action_bar' }] } }, []), false);
  // Pending secretRequest & interactive choice_card ARE flagged
  assert.equal(hasUnresolvedUserInteraction(secretReqMsg, [secretReqMsg]), true);
  assert.equal(
    hasUnresolvedUserInteraction({ ...secretReqMsg, meta: { secretRequest: { status: 'submitted' } } }, []),
    false
  );
  assert.equal(hasUnresolvedUserInteraction(baseChoiceMsg, [baseChoiceMsg]), true);

  // Absorbed mid-run steering note does NOT clear unresolved interaction
  const steerNote = {
    id: 'u-steer-1',
    senderType: 'user',
    content: '优先低停机方案',
    createdAt: '2026-12-12T11:00:12.000Z',
    meta: { steerTargetMsgId: 'm-choice-1' },
  };
  assert.equal(hasUnresolvedUserInteraction(baseChoiceMsg, [baseChoiceMsg, steerNote]), true);

  // Acted msg ID (Set or Array) clears it
  assert.equal(hasUnresolvedUserInteraction(baseChoiceMsg, [baseChoiceMsg], new Set(['m-choice-1'])), false);
  assert.equal(hasUnresolvedUserInteraction(baseChoiceMsg, [baseChoiceMsg], ['m-choice-1']), false);

  // meta.interactionDismissed === true immediately clears it
  const dismissedMsg = { ...baseChoiceMsg, meta: { ...baseChoiceMsg.meta, interactionDismissed: true } };
  assert.equal(hasUnresolvedUserInteraction(dismissedMsg, [dismissedMsg]), false);

  // Subsequent user reply strictly after settled timestamp clears it
  const userAnswer = {
    id: 'u-ans-1',
    senderType: 'user',
    senderName: 'admin',
    content: '选蓝绿发布',
    createdAt: '2026-12-12T11:00:25.000Z',
  };
  assert.equal(hasUnresolvedUserInteraction(baseChoiceMsg, [baseChoiceMsg, userAnswer]), false);

  // End-to-end in extractActiveChiefMission + renderSplitWorkbenchRightPaneHtml
  const unansweredMsgs = [
    { id: 'u-init', senderType: 'user', senderName: 'admin', content: '准备发版', createdAt: '2026-12-12T10:59:50.000Z' },
    passiveInfoMsg,
    baseChoiceMsg,
  ];
  const alertMission = extractActiveChiefMission(unansweredMsgs, ROLES);
  assert.ok(alertMission);
  const devAlertNode = alertMission.nodesByKey['live_m-choice-1'];
  const opDoneNode = alertMission.nodesByKey['live_m-info-1'];
  assert.equal(devAlertNode.status, 'alert');
  assert.equal(devAlertNode.hasPendingInteraction, true);
  assert.equal(devAlertNode.liveText, '等待你交互确认');
  assert.equal(opDoneNode.status, 'done');

  const alertSplitHtml = renderSplitWorkbenchRightPaneHtml(alertMission, {
    selectedRoleId: 'developer',
    messages: unansweredMsgs,
  });
  assert.ok(alertSplitHtml.includes('<span>待交互</span>'));
  assert.ok(alertSplitHtml.includes('等待你交互确认'));
  // Unanswered interactive turn NEVER collapses out of sight and shows dismiss button
  assert.ok(alertSplitHtml.includes('data-mc-fold-key="rs-turn-m-choice-1" open>'));
  assert.ok(alertSplitHtml.includes('class="ac-rs-mini-btn is-dismiss-ask"'));
  assert.ok(alertSplitHtml.includes('data-dismiss-interaction-msg="m-choice-1"'));
  assert.ok(alertSplitHtml.includes('暂不回答 · 结束'));
  assertNoNestedButtons(alertSplitHtml, 'LiveChannelUnresolvedInteractionAlert');

  // Once acted via actedInteractiveMsgIds -> flips back to done & collapses by default without dismiss button
  const actedMission = extractActiveChiefMission(unansweredMsgs, ROLES, null, {
    actedInteractiveMsgIds: new Set(['m-choice-1']),
  });
  assert.equal(actedMission.nodesByKey['live_m-choice-1'].status, 'done');
  const actedHtml = renderSplitWorkbenchRightPaneHtml(actedMission, {
    selectedRoleId: 'developer',
    messages: unansweredMsgs,
  });
  assert.ok(actedHtml.includes('data-mc-fold-key="rs-turn-m-choice-1">'));
  assert.equal(actedHtml.includes('data-dismiss-interaction-msg="m-choice-1"'), false);

  // Once answered by a later user message -> flips back to done
  const answeredMission = extractActiveChiefMission([...unansweredMsgs, userAnswer], ROLES);
  assert.equal(answeredMission.nodesByKey['live_m-choice-1'].status, 'done');

  // Once dismissed via meta.interactionDismissed === true -> flips back to done
  const dismissedMission = extractActiveChiefMission(
    [unansweredMsgs[0], passiveInfoMsg, dismissedMsg],
    ROLES
  );
  assert.equal(dismissedMission.nodesByKey['live_m-choice-1'].status, 'done');
});

test('Live Channel Collaboration Synthesis: left/right chat layout with real avatars, left role card subagent badges, and T3 subagent pill bar + drill-down view', () => {
  const customRoles = [
    { id: 'chief', name: '群管家', avatarUrl: '/img/chief.png' },
    { id: 'operator', name: '运维专员', avatarUrl: '/img/op.png' },
    { id: 'developer', name: '开发员', avatarUrl: '/img/dev.png' },
  ];
  const mockAvatar = (role, size) =>
    `<img class="role-av-${size}" data-av-role="${role?.id || ''}" src="${role?.avatarUrl || '/img/default.png'}" alt="${role?.name || ''}" />`;

  const msgs = [
    {
      id: 'u-lr-1',
      senderType: 'user',
      senderName: 'admin',
      content: '@群管家 帮我分析网关日志并优化前端面板',
      createdAt: '2026-12-12T11:10:00.000Z',
    },
    {
      id: 'm-lr-chief',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '群管家',
      status: 'completed',
      replyToMsgId: 'u-lr-1',
      content: '【任务目标】请开发员完成右侧面板左右布局重构。',
      createdAt: '2026-12-12T11:10:04.000Z',
    },
    {
      id: 'm-lr-dev',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      routeMode: 'steward_dispatch',
      status: 'completed',
      replyToMsgId: 'm-lr-chief',
      content: '已完成左右聊天气泡布局与角色头像渲染。',
      createdAt: '2026-12-12T11:10:15.000Z',
      updatedAt: '2026-12-12T11:10:22.000Z',
      meta: {
        guided_notes: [{ text: '确保手机端也能自适应' }],
      },
    },
    {
      id: 'm-lr-op',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'completed',
      replyToMsgId: 'm-lr-dev',
      content: '静态构建产物已验证无误。',
      createdAt: '2026-12-12T11:10:30.000Z',
    },
  ];

  const subagents = [
    {
      id: 'sub-dev-run',
      name: 'CSS 样式修复器',
      ownerRoleId: 'developer',
      subagentState: 'running',
      runningCount: 1,
      reuseCount: 2,
      model: 'anthropic/claude-sonnet-4',
      updatedAt: '2026-12-12T11:12:00.000Z',
    },
    {
      id: 'sub-dev-cache',
      name: '单测验证子代理',
      ownerRoleId: 'developer',
      subagentState: 'standby',
      reuseCount: 3,
      model: 'openai/gpt-5',
      subagentSummary: '已缓存 12 条单测上下文',
      updatedAt: '2026-12-12T11:11:00.000Z',
    },
    {
      id: 'sub-dev-archived',
      name: '已归档子代理',
      ownerRoleId: 'developer',
      subagentState: 'standby',
      archived: true,
    },
    {
      id: 'sub-op-readonly',
      name: 'ACP 观察会话',
      ownerRoleId: 'operator',
      subagentSource: 'acp_observed',
      subagentState: 'standby',
    },
  ];

  const mission = extractActiveChiefMission(msgs, customRoles);
  assert.ok(mission);

  // 1. Normal role view: left role card subagent badges + right left/right chat rows + avatars + subagent pill bar
  const html = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'developer',
    messages: msgs,
    roles: customRoles,
    subagents,
    renderRoleAvatar: mockAvatar,
  });

  // Left role rail: subagent running/cached badges + rail summary count (archived excluded!)
  const railSlice = html.slice(0, html.indexOf('class="ac-collab-role-stream-pane'));
  assert.ok(railSlice.includes('1 子代理运行中'));
  assert.ok(railSlice.includes('class="ac-cr-sub-strip"'));
  assert.ok(railSlice.includes('class="ac-cr-sub-badge is-running"'));
  assert.ok(railSlice.includes('<span>子代理 1 运行中</span>'));
  assert.ok(railSlice.includes('class="ac-cr-sub-badge is-cached"'));
  assert.ok(railSlice.includes('<span>缓存 1</span>'));
  assert.equal(railSlice.includes('已归档子代理'), false);

  // Right role stream: left/right chat rows with real avatars & cue classes
  const streamSlice = html.slice(html.indexOf('class="ac-collab-role-stream-pane'));
  // User question + mid-run steer are right-aligned with 'A' avatar (initial of admin)
  assert.ok(streamSlice.includes('class="ac-rs-msg-row is-right"'));
  assert.ok(streamSlice.includes('<span class="ac-rs-row-av is-user" title="admin" aria-hidden="true">A</span>'));
  // Chief dispatch is left-aligned with chief's real avatar
  assert.ok(streamSlice.includes('class="ac-rs-msg-row is-left is-ctx-row"'));
  assert.ok(streamSlice.includes('data-av-role="chief"'));
  // Developer reply turn fold is left-aligned with developer's real avatar & explicit open/close cues
  assert.ok(streamSlice.includes('class="ac-rs-msg-row is-left is-reply-row"'));
  assert.ok(streamSlice.includes('data-av-role="developer"'));
  assert.ok(streamSlice.includes('<span class="ac-rs-turn-cue-open">展开详情 ▾</span>'));
  assert.ok(streamSlice.includes('<span class="ac-rs-turn-cue-close">收起 ▴</span>'));

  // T3 Subagent pill bar below role stream head (sorted: running first, then standby; archived excluded)
  assert.ok(streamSlice.includes('class="ac-rs-sub-bar"'));
  assert.ok(streamSlice.includes('<span class="ac-rs-sub-bar-label">子代理</span>'));
  assert.ok(streamSlice.includes('data-collab-open-subagent="sub-dev-run"'));
  assert.ok(streamSlice.includes('data-collab-open-subagent="sub-dev-cache"'));
  assert.ok(streamSlice.includes('<span class="ac-rs-sub-reuse">×2</span>'));
  assert.ok(streamSlice.includes('<span class="ac-rs-sub-reuse">×3</span>'));
  assert.ok(streamSlice.includes('data-collab-spawn-subagent="developer"'));
  assert.ok(streamSlice.includes('+ 派发子代理'));
  assert.ok(
    streamSlice.indexOf('data-collab-open-subagent="sub-dev-run"') <
      streamSlice.indexOf('data-collab-open-subagent="sub-dev-cache"')
  );
  assert.equal(streamSlice.includes('sub-dev-archived'), false);
  assertNoNestedButtons(html, 'LiveChannelLeftRightAndSubagentBar');

  // 2. Drill-down view (standby cached subagent): back button, destroy cache, sibling pill bar, left/right messages, enabled composer
  const drillStandbyHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedRoleId: 'developer',
    messages: msgs,
    roles: customRoles,
    subagents,
    activeSubagentId: 'sub-dev-cache',
    activeSubagentMessages: [
      { id: 'sm-1', senderType: 'user', senderName: 'admin', content: '跑一下单测确认无回归', createdAt: '2026-12-12T11:11:01.000Z' },
      {
        id: 'sm-2',
        senderType: 'agent',
        senderName: '单测验证子代理',
        status: 'completed',
        content: '全部 9 项 Live Channel Collaboration 测试通过。',
        createdAt: '2026-12-12T11:11:10.000Z',
        traces: [{ type: 'thought', detail: '执行 node --test 检查' }],
      },
    ],
    renderRoleAvatar: mockAvatar,
  });
  // Left rail stays visible!
  assert.ok(drillStandbyHtml.includes('class="ac-collab-role-rail"'));
  // Drill-down subagent view replaces role stream header/body
  assert.ok(drillStandbyHtml.includes('class="ac-rs-sub-view"'));
  assert.ok(drillStandbyHtml.includes('data-collab-close-subagent="1"'));
  assert.ok(drillStandbyHtml.includes('← 返回「开发员」'));
  assert.ok(drillStandbyHtml.includes('class="ac-rs-sub-title"'));
  assert.ok(drillStandbyHtml.includes('<span>待命缓存</span>'));
  assert.ok(drillStandbyHtml.includes('复用 ×3'));
  assert.ok(drillStandbyHtml.includes('data-collab-destroy-subagent="sub-dev-cache"'));
  assert.ok(drillStandbyHtml.includes('销毁缓存'));
  assert.ok(drillStandbyHtml.includes('data-collab-subagent-stream="sub-dev-cache"'));
  assert.ok(drillStandbyHtml.includes('跑一下单测确认无回归'));
  assert.ok(drillStandbyHtml.includes('全部 9 项 Live Channel Collaboration 测试通过。'));
  assert.ok(drillStandbyHtml.includes('class="ac-rs-sub-composer"'));
  assert.ok(drillStandbyHtml.includes('data-collab-subagent-input="sub-dev-cache"'));
  assert.ok(drillStandbyHtml.includes('data-collab-subagent-send="sub-dev-cache"'));
  assert.equal(drillStandbyHtml.includes('data-collab-stop-subagent='), false);
  assertNoNestedButtons(drillStandbyHtml, 'LiveChannelSubagentDrillStandby');

  // 3. Direct renderCollabSubagentDrillViewHtml: running subagent shows stop button & disabled composer; acp_observed hides composer & destroy
  const runningDrillHtml = renderCollabSubagentDrillViewHtml(subagents[0], {
    roleGroup: { roleId: 'developer', roleName: '开发员' },
    roleSubagents: [subagents[0], subagents[1]],
    messages: [],
    subagentLoading: false,
  });
  assert.ok(runningDrillHtml.includes('data-collab-stop-subagent="sub-dev-run"'));
  assert.ok(runningDrillHtml.includes('停止'));
  assert.ok(runningDrillHtml.includes('子代理正在运行中，可稍后追问…'));
  assert.ok(runningDrillHtml.includes(' disabled'));
  assertNoNestedButtons(runningDrillHtml, 'LiveChannelSubagentDrillRunning');

  const observedDrillHtml = renderCollabSubagentDrillViewHtml(subagents[3], {
    roleGroup: { roleId: 'operator', roleName: '运维专员' },
    roleSubagents: [subagents[3]],
    messages: [],
  });
  assert.ok(observedDrillHtml.includes('<span>只读</span>'));
  assert.equal(observedDrillHtml.includes('ac-rs-sub-composer'), false);
  assert.equal(observedDrillHtml.includes('data-collab-destroy-subagent'), false);
  assertNoNestedButtons(observedDrillHtml, 'LiveChannelSubagentDrillObserved');
});
