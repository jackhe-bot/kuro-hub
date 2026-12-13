import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import {
  appendThoughtChunk,
  assembleRoomContext,
  coalesceThoughtTraces,
  computeLiveProgressSummary,
  computeRoleContexts,
  ensureAgentChatSchema,
  estimateTokens,
  isPromptNoiseTraceEntry,
  syncLiveRoomTasks,
} from '../server/routes/agent-chat.mjs';

test('1. Trace hygiene: drops thought/progress/tool_call/steering bloat and caps 18KB tool_result on turnsFromEnd=1', () => {
  const baseMs = Date.parse('2026-12-07T01:00:00.000Z');
  const noiseTraces = [];
  for (let i = 0; i < 40; i++) {
    noiseTraces.push({
      id: `th-${i + 1}`,
      kind: 'thought',
      tool: 'thought',
      output: `思考片段 #${i + 1}：` + '分析集群状态与排查路径细节'.repeat(12),
    });
  }
  noiseTraces.push(
    { id: 'pr-1', kind: 'progress', tool: 'progress', output: '正在准备调用工具...' },
    { id: 'tc-1', kind: 'tool_call', tool: 'hub_vps_nodes_list', output: '{"action":"list"}' },
    { id: 'st-1', kind: 'info', tool: 'steering', output: '补充指令：顺便看一下北京节点' },
    { id: 'hd-1', kind: 'info', tool: 'dsh_handoff', output: '已移交 12 号机执行引擎处理' }
  );

  const hugeJsonResult = JSON.stringify({
    nodes: Array.from({ length: 180 }, (_, idx) => ({
      id: `vps-${idx + 1}`,
      name: `node-${idx + 1}`,
      ip: `49.233.74.${(idx % 250) + 1}`,
      region: idx === 0 ? 'beijing' : 'shanghai',
      payload: 'X'.repeat(60),
    })),
  });
  assert.ok(hugeJsonResult.length >= 18000, 'fixture should be >= 18KB');

  const realTraces = [
    { id: 'tr-r1', kind: 'tool_result', tool: 'tool_1', output: 'EARLY_TOOL_SHOULD_BE_DROPPED_BY_CAP' },
    { id: 'tr-r2', kind: 'tool_result', tool: 'tool_2', output: 'SECOND_TOOL_DROPPED_BY_CAP' },
    { id: 'tr-r3', kind: 'tool_result', tool: 'hub_system_overview', output: 'overview ok' },
    { id: 'tr-r4', kind: 'tool_result', tool: 'hub_subscriptions_list', output: 'subs ok' },
    { id: 'tr-r5', kind: 'tool_result', tool: 'hub_vps_nodes_list', output: hugeJsonResult },
  ];

  const allTraces = [...noiseTraces, ...realTraces];
  const rawTraceTokens = allTraces.reduce((sum, tr) => sum + estimateTokens(tr.output), 0);

  // Verify classifier directly
  assert.equal(isPromptNoiseTraceEntry(noiseTraces[0]), true);
  assert.equal(isPromptNoiseTraceEntry({ kind: 'tool_call', tool: 'shell_exec', output: 'ls' }), true);
  assert.equal(isPromptNoiseTraceEntry({ tool: 'steering', output: 'note' }), true);
  assert.equal(isPromptNoiseTraceEntry({ tool: 'dsh_handoff', output: 'handoff' }), true);
  assert.equal(isPromptNoiseTraceEntry(realTraces[4]), false);

  const originalTraceCount = allTraces.length;
  const messages = [
    {
      id: 'u-1',
      senderType: 'user',
      content: '查一下 VPS 节点 IP 列表',
      createdAt: new Date(baseMs).toISOString(),
    },
    {
      id: 'a-1',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      status: 'completed',
      content: '已核查完成：beijing 节点公网 IP 为 203.0.113.67，运行正常。',
      traces: allTraces,
      createdAt: new Date(baseMs + 2000).toISOString(),
    },
  ];

  const room = {
    id: 'room-hygiene-1',
    name: '测试房',
    defaultRoleId: 'developer',
    memberRoleIds: ['chief', 'developer'],
    contextBudgetTokens: 12000,
  };

  const assembled = assembleRoomContext({
    room,
    messages,
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'developer',
    nowMs: baseMs + 4000,
  });

  // Original traces must remain untouched (DB/UI preservation)
  assert.equal(messages[1].traces.length, originalTraceCount);

  const agentInCtx = assembled.contextMessages.find((m) => m.id === 'a-1');
  assert.ok(agentInCtx, 'agent message should be in context');
  assert.equal(agentInCtx.content, messages[1].content, 'message content must remain intact');
  assert.ok(agentInCtx.traces.length <= 3, 'at most 3 most recent real tool traces kept');
  assert.equal(
    agentInCtx.traces.some((tr) => tr.output.includes('EARLY_TOOL_SHOULD_BE_DROPPED_BY_CAP')),
    false
  );
  assert.equal(assembled.promptContext.includes('思考片段 #1'), false);
  assert.equal(assembled.promptContext.includes('已移交 12 号机'), false);

  const keptHuge = agentInCtx.traces.find((tr) => tr.id === 'tr-r5');
  assert.ok(keptHuge, 'most recent tool_result should be kept');
  assert.ok(keptHuge.output.includes('soft-trimmed'), '18KB tool_result must be soft-trimmed');
  assert.ok(keptHuge.output.length < 300, 'soft-trimmed trace should be concise');

  const prunedTraceTokens = agentInCtx.traces.reduce((sum, tr) => sum + estimateTokens(tr.output), 0);
  const traceDropRatio = (rawTraceTokens - prunedTraceTokens) / rawTraceTokens;
  assert.ok(
    traceDropRatio > 0.85,
    `expected >85% trace token reduction, got ${(traceDropRatio * 100).toFixed(1)}% (raw=${rawTraceTokens}, pruned=${prunedTraceTokens})`
  );

  // computeRoleContexts must also drop noise traces & cap 18KB tool_result
  const roleStats = computeRoleContexts({ room, messages, roles: BUILTIN_DSH_ROLES });
  const devStats = roleStats.roleContexts.find((r) => r.roleId === 'developer');
  assert.ok(devStats);
  assert.ok(
    devStats.toolTokens < rawTraceTokens * 0.15,
    `computeRoleContexts toolTokens (${devStats.toolTokens}) should drop >85% from raw (${rawTraceTokens})`
  );
});

test('2. Progressive skill disclosure: compact 1-line catalog for unmatched query, full instruction on match', () => {
  const mkInstruction = (topic) =>
    `针对 ${topic} 场景的标准作业规程：` +
    `第一步采集实时状态指标与日志上下文，第二步核对基线配置并识别异常项，第三步输出结构化根因定位与最小回滚预案。`.repeat(7);

  const sevenSkills = [
    { id: 'sk-1', name: '架构图绘制', command: '/archify', description: '生成系统架构图与数据流拓扑', instruction: mkInstruction('架构图绘制'), enabled: true },
    { id: 'sk-2', name: 'WAF防护', command: '/waf', description: '排查 WAF 防火墙拦截规则与攻击日志', instruction: mkInstruction('WAF安全防护'), enabled: true },
    { id: 'sk-3', name: 'MR评审', command: '/mr', description: '代码变更 Merge Request 质量审查', instruction: mkInstruction('MR评审'), enabled: true },
    { id: 'sk-4', name: 'TDD测试', command: '/tdd', description: '编写单元测试与回归自动化断言', instruction: mkInstruction('TDD测试'), enabled: true },
    { id: 'sk-5', name: 'NAS巡检', command: '/nas', description: '检查群晖存储池磁盘 SMART 与挂载', instruction: mkInstruction('NAS巡检'), enabled: true },
    { id: 'sk-6', name: 'PVE运维', command: '/pve', description: 'Proxmox 虚拟机容器迁移与资源诊断', instruction: mkInstruction('PVE运维'), enabled: true },
    { id: 'sk-7', name: '周报汇总', command: '/weekly', description: '汇总研发与运维工作周报提纲', instruction: mkInstruction('周报汇总'), enabled: true },
  ];

  const totalRawSkillChars = sevenSkills.reduce((s, sk) => s + sk.instruction.length, 0);
  assert.ok(totalRawSkillChars > 2400, `expected >2400 chars of raw skill instructions, got ${totalRawSkillChars}`);
  const rawAllSkillsTokens = estimateTokens(
    sevenSkills.map((sk) => `${sk.name} (${sk.command}) — ${sk.description}\n指令：${sk.instruction}`).join('\n')
  );

  const roles = BUILTIN_DSH_ROLES.map((r) =>
    r.id === 'operator' ? { ...r, skills: sevenSkills } : r
  );
  const room = {
    id: 'room-skill-prog',
    name: '技能渐进披露房',
    defaultRoleId: 'operator',
    memberRoleIds: ['chief', 'operator'],
    contextBudgetTokens: 12000,
  };

  // Unmatched query: "查一下 VPS IP"
  const unmatchedCtx = assembleRoomContext({
    room,
    messages: [{ id: 'u1', senderType: 'user', content: '查一下 VPS IP' }],
    roles,
    targetRoleId: 'operator',
    currentQuery: '查一下 VPS IP',
  });

  assert.ok(
    unmatchedCtx.promptContext.includes('[角色可用技能目录（未命中当前话题，仅按需触发）]'),
    'unmatched query should inject compact 1-line catalog'
  );
  assert.ok(unmatchedCtx.promptContext.includes('/waf(WAF防护)'));
  assert.ok(unmatchedCtx.promptContext.includes('/archify(架构图绘制)'));
  assert.equal(
    unmatchedCtx.promptContext.includes('标准作业规程'),
    false,
    'unmatched query must NOT inject full skill instructions'
  );

  // Measure skill section tokens vs raw all-skills tokens
  const catalogLine = unmatchedCtx.promptContext
    .split('\n')
    .find((line) => line.includes('[角色可用技能目录'));
  assert.ok(catalogLine);
  const catalogTokens = estimateTokens(catalogLine);
  const skillSavedRatio = (rawAllSkillsTokens - catalogTokens) / rawAllSkillsTokens;
  assert.ok(
    skillSavedRatio > 0.7,
    `expected >70% skill token savings, got ${(skillSavedRatio * 100).toFixed(1)}% (raw=${rawAllSkillsTokens}, catalog=${catalogTokens})`
  );

  // Matched by slash command: /waf
  const slashCtx = assembleRoomContext({
    room,
    messages: [{ id: 'u2', senderType: 'user', content: '用 /waf 查一下最近的拦截规则' }],
    roles,
    targetRoleId: 'operator',
    currentQuery: '用 /waf 查一下最近的拦截规则',
  });
  assert.ok(slashCtx.promptContext.includes('[角色已装配技能 Skills'));
  assert.ok(slashCtx.promptContext.includes('针对 WAF安全防护 场景的标准作业规程'));
  assert.equal(slashCtx.promptContext.includes('针对 架构图绘制 场景的标准作业规程'), false);
  assert.ok(slashCtx.promptContext.includes('/archify(架构图绘制)'));

  // Matched by keyword overlap (without slash command)
  const kwCtx = assembleRoomContext({
    room,
    messages: [{ id: 'u3', senderType: 'user', content: '检查一下 WAF 防火墙异常拦截日志' }],
    roles,
    targetRoleId: 'operator',
    currentQuery: '检查一下 WAF 防火墙异常拦截日志',
  });
  assert.ok(kwCtx.promptContext.includes('针对 WAF安全防护 场景的标准作业规程'));
  assert.equal(kwCtx.promptContext.includes('针对 周报汇总 场景的标准作业规程'), false);
});

test('3. Dead historical messages (failed/cancelled/interrupted) excluded unless quoted, and proactive briefings collapsed', () => {
  const baseMs = Date.parse('2026-12-07T02:00:00.000Z');
  const bulkyBriefingBody =
    '【早安补送 · 夜间免打扰汇总】昨夜共有 6 条系统巡检动态：' +
    'PVE 节点负载平稳、备份任务成功完成、WAF 拦截 14 次扫描探测、SSL 证书剩余 62 天、Headscale 隧道正常。'.repeat(8);

  const messages = [
    { id: 'u1', senderType: 'user', content: '检查节点', createdAt: new Date(baseMs).toISOString() },
    {
      id: 'a-failed',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'failed',
      content: 'DEAD_FAILED_PAYLOAD_SHOULD_NOT_APPEAR',
      createdAt: new Date(baseMs + 1000).toISOString(),
    },
    {
      id: 'a-cancelled',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'cancelled',
      content: 'DEAD_CANCELLED_PAYLOAD_SHOULD_NOT_APPEAR',
      createdAt: new Date(baseMs + 2000).toISOString(),
    },
    {
      id: 'a-restarted',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'completed',
      content: '服务刚刚重启更新，该条回复被中断。点击下方 ↻ 重试即可重新生成。',
      createdAt: new Date(baseMs + 3000).toISOString(),
    },
    {
      id: 'a-gw-err',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'completed',
      content: '模型网关调用失败：upstream timeout 504',
      createdAt: new Date(baseMs + 4000).toISOString(),
    },
    {
      id: 'a-briefing',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '小黑',
      status: 'completed',
      meta: { routeMode: 'proactive_briefing' },
      content: bulkyBriefingBody,
      createdAt: new Date(baseMs + 5000).toISOString(),
    },
    {
      id: 'a-good',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'completed',
      content: 'GOOD_LIVE_ANSWER_SHOULD_STAY',
      createdAt: new Date(baseMs + 6000).toISOString(),
    },
    { id: 'u2', senderType: 'user', content: '继续确认一下节点状态', createdAt: new Date(baseMs + 7000).toISOString() },
  ];

  const room = {
    id: 'room-dead-filter',
    name: '过滤测试房',
    defaultRoleId: 'operator',
    memberRoleIds: ['chief', 'operator'],
    contextBudgetTokens: 12000,
  };

  // Without quote: all dead messages dropped, briefing collapsed
  const normalCtx = assembleRoomContext({
    room,
    messages,
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'operator',
    currentQuery: '继续确认一下节点状态',
    nowMs: baseMs + 8000,
  });

  assert.equal(normalCtx.promptContext.includes('DEAD_FAILED_PAYLOAD_SHOULD_NOT_APPEAR'), false);
  assert.equal(normalCtx.promptContext.includes('DEAD_CANCELLED_PAYLOAD_SHOULD_NOT_APPEAR'), false);
  assert.equal(normalCtx.promptContext.includes('服务刚刚重启更新，该条回复被中断'), false);
  assert.equal(normalCtx.promptContext.includes('模型网关调用失败'), false);
  assert.ok(normalCtx.promptContext.includes('GOOD_LIVE_ANSWER_SHOULD_STAY'));
  assert.ok(normalCtx.promptContext.includes('[历史简报摘要]'));
  assert.equal(
    normalCtx.promptContext.includes(bulkyBriefingBody),
    false,
    'bulky proactive briefing must be collapsed to <= 120 char summary'
  );

  // With explicit quote on failed message & briefing: both preserved!
  const quotedCtx = assembleRoomContext({
    room,
    messages,
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'operator',
    currentQuery: '解释一下刚才失败的原因和早安补送详情',
    replyToMessageIds: ['a-failed', 'a-briefing'],
    nowMs: baseMs + 8000,
  });

  assert.ok(
    quotedCtx.promptContext.includes('DEAD_FAILED_PAYLOAD_SHOULD_NOT_APPEAR'),
    'explicitly quoted failed message must be preserved'
  );
  assert.ok(
    quotedCtx.promptContext.includes(bulkyBriefingBody),
    'explicitly quoted proactive briefing must be preserved in full'
  );
});

test('4. Multi-role collab synthesis folding: folds same-batch plan/worker messages once synthesis is completed', () => {
  const baseMs = Date.parse('2026-12-07T03:00:00.000Z');
  const batchId = 'collab-batch-99';

  const baseMessages = [
    { id: 'u1', senderType: 'user', content: '全流程排查并加固 OpenLucky 网关', createdAt: new Date(baseMs).toISOString() },
    {
      id: 'm-plan',
      senderType: 'agent',
      roleId: 'chief',
      senderName: '小黑',
      status: 'completed',
      meta: { collabBatchId: batchId, collabStage: 'plan' },
      content: 'COLLAB_PLAN_RAW_DETAIL: 本次分工安排开发员查代码、运维员查节点、安全守卫查规则。',
      createdAt: new Date(baseMs + 1000).toISOString(),
    },
    {
      id: 'm-w1',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      status: 'completed',
      meta: { collabBatchId: batchId, collabStage: 'worker' },
      content: 'WORKER_DEV_ESSAY_1: ' + '详细代码调用栈与中间件超时分析。'.repeat(30),
      createdAt: new Date(baseMs + 2000).toISOString(),
    },
    {
      id: 'm-w2',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'completed',
      meta: { collabBatchId: batchId, collabStage: 'worker' },
      content: 'WORKER_OPS_ESSAY_2: ' + '系统连接数与内核参数调优原始采集表。'.repeat(30),
      createdAt: new Date(baseMs + 3000).toISOString(),
    },
  ];

  const synthesisMsg = {
    id: 'm-synth',
    senderType: 'agent',
    roleId: 'chief',
    senderName: '小黑',
    status: 'completed',
    meta: { collabBatchId: batchId, collabStage: 'synthesis' },
    content: 'FINAL_SYNTHESIS_CONCLUSION: 综合排查确认超时源于上游 keepalive 过期，已完成加固。',
    createdAt: new Date(baseMs + 4000).toISOString(),
  };

  const followUpUser = {
    id: 'u2',
    senderType: 'user',
    content: '接下来按这个汇总结论安排一下回归验证',
    createdAt: new Date(baseMs + 5000).toISOString(),
  };

  const room = {
    id: 'room-collab-fold',
    name: '协同折叠房',
    defaultRoleId: 'chief',
    memberRoleIds: ['chief', 'developer', 'operator'],
    contextBudgetTokens: 12000,
  };

  // Before synthesis completes: worker essays remain available
  const beforeSynth = assembleRoomContext({
    room,
    messages: [...baseMessages, followUpUser],
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'chief',
    currentQuery: followUpUser.content,
    nowMs: baseMs + 6000,
  });
  assert.ok(beforeSynth.promptContext.includes('WORKER_DEV_ESSAY_1'));
  assert.ok(beforeSynth.promptContext.includes('WORKER_OPS_ESSAY_2'));

  // After synthesis completes: plan & worker raw essays are folded out, synthesis stays!
  const afterSynth = assembleRoomContext({
    room,
    messages: [...baseMessages, synthesisMsg, followUpUser],
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'chief',
    currentQuery: followUpUser.content,
    nowMs: baseMs + 6000,
  });
  assert.ok(afterSynth.promptContext.includes('FINAL_SYNTHESIS_CONCLUSION'));
  assert.equal(afterSynth.promptContext.includes('COLLAB_PLAN_RAW_DETAIL'), false);
  assert.equal(afterSynth.promptContext.includes('WORKER_DEV_ESSAY_1'), false);
  assert.equal(afterSynth.promptContext.includes('WORKER_OPS_ESSAY_2'), false);
  assert.ok(
    afterSynth.contextStats.usedTokens < beforeSynth.contextStats.usedTokens,
    'folding synthesized plan/worker essays must reduce usedTokens'
  );
});

test('5. Side-topic compression inversion fix: preserves recent substantive cross-role report (203.0.113.67 -> beijing) while collapsing missing-tool refusals', () => {
  const baseMs = Date.parse('2026-12-07T04:00:00.000Z');

  const operatorRefusal =
    '抱歉，当前对话环境中我没有可调用的 homenet 工具，也无法实际查询实时日志或主机状态。' +
    '如果你希望我继续排查，请手动登录服务器执行命令并把完整输出日志粘贴发给我，我再帮你做静态分析。'.repeat(3);

  const devSubstantiveReport =
    '已完成全部 VPS 节点实时核查，以下是确认的公网节点与路由表状态：' +
    '节点清单（实时验证）：| 节点名 | 公网 IP | 区域 | 延迟 | 状态 | ' +
    '| beijing-edge | 203.0.113.67 | beijing | 18ms | online | ' +
    '| tokyo-edge | 103.88.45.12 | tokyo | 46ms | online | ' +
    '所有核心探针均返回 200 OK，Clash 订阅出口路由指向正常，未发现丢包异常。';
  assert.ok(devSubstantiveReport.length >= 200);

  const messages = [
    // Turn 1: operator dead-end refusal (turnsFromEnd = 3, same role as target -> high-affinity)
    { id: 'u1', senderType: 'user', content: '查一下节点实时日志', createdAt: new Date(baseMs).toISOString() },
    {
      id: 'a1-refusal',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'completed',
      content: operatorRefusal,
      createdAt: new Date(baseMs + 1000).toISOString(),
    },
    // Turn 2: developer substantive verified report (turnsFromEnd = 2, side topic for operator!)
    { id: 'u2', senderType: 'user', content: '@developer 帮我拉取 VPS 节点和公网地址清单', createdAt: new Date(baseMs + 2000).toISOString() },
    {
      id: 'a2-dev-report',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      status: 'completed',
      content: devSubstantiveReport,
      createdAt: new Date(baseMs + 3000).toISOString(),
    },
    // Turn 3: operator next turn on a different topic so Turn 2 is classified as !isHighAffinity side topic
    { id: 'u3', senderType: 'user', content: '@operator 检查一下本地 Nginx 反向代理证书续期计划', createdAt: new Date(baseMs + 4000).toISOString() },
  ];

  const room = {
    id: 'room-side-inversion',
    name: '跨角色协作房',
    defaultRoleId: 'operator',
    memberRoleIds: ['chief', 'developer', 'operator'],
    contextBudgetTokens: 12000,
  };

  const ctx = assembleRoomContext({
    room,
    messages,
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'operator',
    currentQuery: '检查一下本地 Nginx 反向代理证书续期计划',
    nowMs: baseMs + 5000,
  });

  // Turn 2 is a side turn for operator, so it is summarized — BUT because turnsFromEnd <= 2 & substantive >= 200 chars,
  // up to 260 chars are preserved so 203.0.113.67 and beijing survive!
  assert.equal(ctx.contextStats.compressedSideTurns, 1);
  assert.ok(ctx.promptContext.includes('[旁支话题摘要 · @开发员]'));
  assert.ok(
    ctx.promptContext.includes('203.0.113.67'),
    'recent substantive cross-role report IP 203.0.113.67 must survive side-topic summary'
  );
  assert.ok(
    ctx.promptContext.includes('beijing'),
    'recent substantive cross-role report region beijing must survive side-topic summary'
  );

  // Turn 1 operator missing-tool dead-end refusal is collapsed cleanly to <= 70 char snippet
  assert.ok(ctx.promptContext.includes('[缺工具未查到]'));
  assert.equal(
    ctx.promptContext.includes('我再帮你做静态分析'),
    false,
    'verbose missing-tool dead-end refusal tail must be collapsed'
  );
});

test('6. syncLiveRoomTasks persists fallback estimated usage when remote DSH getTaskUsage is empty/null', async () => {
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb };
  ensureAgentChatSchema(db);

  const ts = '2026-12-07T05:00:00.000Z';
  const roomId = 'room-dsh-usage-fallback';
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, default_role_id, member_role_ids_json, created_at, updated_at)
       VALUES (?, ?, 'channel', 'developer', '["chief","developer"]', ?, ?)`
    )
    .run(roomId, 'DSH Usage 测试房', ts, ts);

  const msgId1 = 'msg-dsh-empty-usage';
  const meta1 = {
    executionMode: 'dsh_acp',
    acpModel: 'gpt-5.4',
    contextAudit: { usedTokens: 1450, budgetTokens: 12000 },
  };
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, role_id, sender_name, content, status,
         dsh_task_id, traces_json, usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'agent', 'developer', '开发员', '正在执行...', 'running', ?, '[]', '{}', ?, ?, ?)`
    )
    .run(msgId1, roomId, 'task-dsh-fallback-1', JSON.stringify(meta1), ts, ts);

  const finalAnswer1 = '已完成 12 号机全面排查：VPS 节点 203.0.113.67 (beijing) 运行正常，所有接口 200 OK。';
  const mockDshEmptyUsage = {
    isLiveReady: () => true,
    getTask: async () => ({
      id: 'task-dsh-fallback-1',
      status: 'completed',
      result: { result: finalAnswer1 },
    }),
    getTaskEvents: async () => [],
    getTaskUsage: async () => null,
    getTaskArtifacts: async () => null,
  };

  await syncLiveRoomTasks(
    db,
    mockDshEmptyUsage,
    roomId,
    [
      {
        id: msgId1,
        senderType: 'agent',
        roleId: 'developer',
        senderName: '开发员',
        content: '正在执行...',
        status: 'running',
        dshTaskId: 'task-dsh-fallback-1',
        traces: [],
        approval: null,
        reviewCard: null,
        usage: {},
        meta: meta1,
      },
    ],
    { force: true, awaitPostHooks: true }
  );

  const row1 = sqliteDb
    .prepare('SELECT status, content, usage_json FROM agent_chat_messages WHERE id = ?')
    .get(msgId1);
  assert.equal(row1.status, 'completed');
  const savedUsage1 = JSON.parse(row1.usage_json);
  const expectedOut1 = estimateTokens(finalAnswer1);
  assert.equal(savedUsage1.inputTokens, 1450);
  assert.equal(savedUsage1.outputTokens, expectedOut1);
  assert.equal(savedUsage1.totalTokens, 1450 + expectedOut1);
  assert.equal(savedUsage1.model, 'gpt-5.4');
  assert.equal(savedUsage1.estimated, true);

  // Also verify real non-empty remote usage is NOT overwritten by fallback estimate
  const msgId2 = 'msg-dsh-real-usage';
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, role_id, sender_name, content, status,
         dsh_task_id, traces_json, usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'agent', 'developer', '开发员', '正在执行...', 'running', ?, '[]', '{}', ?, ?, ?)`
    )
    .run(msgId2, roomId, 'task-dsh-real-2', JSON.stringify(meta1), ts, ts);

  const mockDshRealUsage = {
    isLiveReady: () => true,
    getTask: async () => ({
      id: 'task-dsh-real-2',
      status: 'completed',
      result: { result: finalAnswer1 },
    }),
    getTaskEvents: async () => [],
    getTaskUsage: async () => ({ inputTokens: 2100, outputTokens: 320, totalTokens: 2420, model: 'gpt-5.4' }),
    getTaskArtifacts: async () => null,
  };

  await syncLiveRoomTasks(
    db,
    mockDshRealUsage,
    roomId,
    [
      {
        id: msgId2,
        senderType: 'agent',
        roleId: 'developer',
        senderName: '开发员',
        content: '正在执行...',
        status: 'running',
        dshTaskId: 'task-dsh-real-2',
        traces: [],
        approval: null,
        reviewCard: null,
        usage: {},
        meta: meta1,
      },
    ],
    { force: true, awaitPostHooks: true }
  );

  const row2 = sqliteDb
    .prepare('SELECT usage_json FROM agent_chat_messages WHERE id = ?')
    .get(msgId2);
  const savedUsage2 = JSON.parse(row2.usage_json);
  assert.equal(savedUsage2.inputTokens, 2100);
  assert.equal(savedUsage2.outputTokens, 320);
  assert.equal(savedUsage2.totalTokens, 2420);
  assert.equal(savedUsage2.estimated, undefined);

  sqliteDb.close();
});

test('7. appendThoughtChunk cleanly joins real ACP thought chunks, contractions, CJK, sentence boundaries, and deduplicates repeats', () => {
  // Exact real ACP streaming chunks
  let acc = '';
  acc = appendThoughtChunk(acc, '\n\nI');
  assert.equal(acc, 'I');
  acc = appendThoughtChunk(acc, "'m pulling the remaining VMs and storage from the PVE output, and");
  assert.equal(acc, "I'm pulling the remaining VMs and storage from the PVE output, and");
  acc = appendThoughtChunk(acc, "I'll also get the openlucky rules list in a compact form using jq.");
  assert.equal(
    acc,
    "I'm pulling the remaining VMs and storage from the PVE output, and I'll also get the openlucky rules list in a compact form using jq."
  );

  // Sentence punctuation spacing (ASCII -> space; CJK -> direct)
  assert.equal(
    appendThoughtChunk(acc, 'Next I will verify the firewall routes.'),
    "I'm pulling the remaining VMs and storage from the PVE output, and I'll also get the openlucky rules list in a compact form using jq. Next I will verify the firewall routes."
  );
  assert.equal(appendThoughtChunk('Done.', '继续检查路由表。'), 'Done. 继续检查路由表。');
  assert.equal(appendThoughtChunk('检查完成。', '开始分析结果。'), '检查完成。开始分析结果。');
  assert.equal(appendThoughtChunk('正在查询', '集群节点状态'), '正在查询集群节点状态');

  // Contractions & punctuation & open delimiters
  assert.equal(appendThoughtChunk('do', "n't retry"), "don't retry");
  assert.equal(appendThoughtChunk('They', "'re online"), "They're online");
  assert.equal(appendThoughtChunk('checking', ', then verifying'), 'checking, then verifying');
  assert.equal(appendThoughtChunk('sub-', 'agent'), 'sub-agent');
  assert.equal(appendThoughtChunk('https://', 'pve.local'), 'https://pve.local');

  // Duplicate suffix deduplication
  assert.equal(
    appendThoughtChunk("I'm pulling the remaining VMs", 'pulling the remaining VMs'),
    "I'm pulling the remaining VMs"
  );
  assert.equal(
    appendThoughtChunk("I'm pulling the remaining VMs ", 'the remaining VMs'),
    "I'm pulling the remaining VMs "
  );
});

test('8. coalesceThoughtTraces preserves tool boundaries, caps at 4000 chars tail, and is idempotent on re-poll', async () => {
  const rawTraces = [
    { id: 't-ev-1', kind: 'thought', tool: 'thought', output: 'I', at: '2026-12-07T06:00:01.000Z' },
    {
      id: 't-ev-2',
      kind: 'thought',
      tool: 'thought',
      output: "'m pulling the remaining VMs and storage from the PVE output, and",
      at: '2026-12-07T06:00:02.000Z',
    },
    {
      id: 't-ev-3',
      kind: 'thought',
      tool: 'thought',
      output: "I'll also get the openlucky rules list in a compact form using jq.",
      at: '2026-12-07T06:00:03.000Z',
    },
    {
      id: 't-ev-4',
      kind: 'tool_call',
      tool: 'shell_exec',
      title: '查询 OpenLucky 规则',
      status: 'running',
      output: 'jq . /etc/openlucky/rules.json',
      at: '2026-12-07T06:00:04.000Z',
    },
    {
      id: 't-ev-5',
      kind: 'tool_result',
      tool: 'shell_exec',
      title: '查询 OpenLucky 规则',
      status: 'completed',
      output: '{"rules": 12}',
      at: '2026-12-07T06:00:05.000Z',
    },
    {
      id: 't-ev-6',
      kind: 'thought',
      tool: 'thought',
      output: 'Found 12 active rules,',
      at: '2026-12-07T06:00:06.000Z',
    },
    {
      id: 't-ev-7',
      kind: 'thought',
      tool: 'thought',
      output: 'summarizing the topology now.',
      at: '2026-12-07T06:00:07.000Z',
    },
  ];

  const coalesced = coalesceThoughtTraces(rawTraces);
  assert.equal(coalesced.length, 4);
  assert.equal(coalesced[0].kind, 'thought');
  assert.equal(coalesced[0].id, 't-ev-1');
  assert.deepEqual(coalesced[0].mergedIds, ['t-ev-1', 't-ev-2', 't-ev-3']);
  assert.equal(coalesced[0].at, '2026-12-07T06:00:03.000Z');
  assert.equal(
    coalesced[0].output,
    "I'm pulling the remaining VMs and storage from the PVE output, and I'll also get the openlucky rules list in a compact form using jq."
  );
  assert.equal(coalesced[1].kind, 'tool_call');
  assert.equal(coalesced[2].kind, 'tool_result');
  assert.equal(coalesced[3].kind, 'thought');
  assert.deepEqual(coalesced[3].mergedIds, ['t-ev-6', 't-ev-7']);
  assert.equal(coalesced[3].output, 'Found 12 active rules, summarizing the topology now.');

  // 100% idempotent when called again or concatenated with re-polled raw IDs
  assert.deepEqual(coalesceThoughtTraces(coalesced), coalesced);
  assert.deepEqual(coalesceThoughtTraces([...coalesced, ...rawTraces]), coalesced);

  // 4000-char tail cap on coalesced thought
  const longCoalesced = coalesceThoughtTraces([
    { id: 'big-1', kind: 'thought', output: 'A'.repeat(2500), at: '2026-12-07T06:01:00.000Z' },
    { id: 'big-2', kind: 'thought', output: 'B'.repeat(2500), at: '2026-12-07T06:01:01.000Z' },
  ]);
  assert.equal(longCoalesced.length, 1);
  assert.equal(longCoalesced[0].output.length, 4000);
  assert.ok(longCoalesced[0].output.endsWith('B'.repeat(2500)));

  // computeLiveProgressSummary joins separate segments with \n\n and caps at 2400 chars tail
  const summary = computeLiveProgressSummary(rawTraces, { isTerminal: false });
  assert.equal(
    summary.liveThought,
    "I'm pulling the remaining VMs and storage from the PVE output, and I'll also get the openlucky rules list in a compact form using jq.\n\nFound 12 active rules, summarizing the topology now."
  );
  assert.equal(summary.liveStage, '');

  const runningSummary = computeLiveProgressSummary(rawTraces.slice(0, 4), { isTerminal: false });
  assert.equal(runningSummary.liveStage, '查询 OpenLucky 规则');
  assert.equal(
    runningSummary.liveThought,
    "I'm pulling the remaining VMs and storage from the PVE output, and I'll also get the openlucky rules list in a compact form using jq."
  );
  assert.equal(computeLiveProgressSummary(rawTraces.slice(0, 4), { isTerminal: true }).liveStage, '');

  const hugeLiveSummary = computeLiveProgressSummary(
    [
      { id: 'lt-1', kind: 'thought', output: 'X'.repeat(1600) },
      { id: 'lt-2', kind: 'tool_call', tool: 'bash', title: 'Run', status: 'running' },
      { id: 'lt-3', kind: 'thought', output: 'Y'.repeat(1600) },
    ],
    { isTerminal: false }
  );
  assert.equal(hugeLiveSummary.liveThought.length, 2400);
  assert.ok(hugeLiveSummary.liveThought.endsWith('Y'.repeat(1600)));

  // End-to-end syncLiveRoomTasks idempotency across repeated polls with same DSH event IDs
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb };
  ensureAgentChatSchema(db);
  const ts = '2026-12-07T06:05:00.000Z';
  const roomId = 'room-thought-coalesce-sync';
  const msgId = 'msg-thought-coalesce-1';
  const taskId = 'task-thought-coalesce-1';
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, default_role_id, member_role_ids_json, created_at, updated_at)
       VALUES (?, ?, 'channel', 'developer', '["chief","developer"]', ?, ?)`
    )
    .run(roomId, 'Thought Coalesce 测试房', ts, ts);
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, role_id, sender_name, content, status,
         dsh_task_id, traces_json, usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'agent', 'developer', '开发员', '正在执行...', 'running', ?, '[]', '{}', '{}', ?, ?)`
    )
    .run(msgId, roomId, taskId, ts, ts);

  let currentEvents = [
    { seq: 1, status: 'thought', detail: 'I', at: 1796623501 },
    { seq: 2, status: 'thought', detail: "'m pulling the remaining VMs and storage from the PVE output, and", at: 1796623502 },
  ];
  const mockDsh = {
    isLiveReady: () => true,
    getTask: async () => ({ id: taskId, status: 'running', result: null }),
    // Intentionally returns ALL events ignoring `after` to verify repeated-poll idempotency
    getTaskEvents: async () => currentEvents.map((e) => ({ ...e })),
    getTaskUsage: async () => null,
    getTaskArtifacts: async () => null,
  };

  const readMsg = () => {
    const row = sqliteDb
      .prepare('SELECT status, content, traces_json, meta_json FROM agent_chat_messages WHERE id = ?')
      .get(msgId);
    return {
      id: msgId,
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      content: row.content,
      status: row.status,
      dshTaskId: taskId,
      traces: JSON.parse(row.traces_json),
      approval: null,
      reviewCard: null,
      usage: {},
      meta: JSON.parse(row.meta_json),
    };
  };

  // Poll 1: chunks 1 + 2 coalesced
  await syncLiveRoomTasks(db, mockDsh, roomId, [readMsg()], { force: true });
  const afterPoll1 = readMsg();
  assert.equal(afterPoll1.traces.length, 1);
  assert.equal(afterPoll1.traces[0].output, "I'm pulling the remaining VMs and storage from the PVE output, and");
  assert.equal(afterPoll1.meta.liveThought, "I'm pulling the remaining VMs and storage from the PVE output, and");

  // Poll 2: exact same DSH events re-polled -> zero duplication
  await syncLiveRoomTasks(db, mockDsh, roomId, [readMsg()], { force: true });
  const afterPoll2 = readMsg();
  assert.deepEqual(afterPoll2.traces, afterPoll1.traces);
  assert.equal(afterPoll2.meta.liveThought, afterPoll1.meta.liveThought);

  // Poll 3: chunk 3 + tool_call + tool_result + new thought segment arrive
  currentEvents = [
    ...currentEvents,
    { seq: 3, status: 'thought', detail: "I'll also get the openlucky rules list in a compact form using jq.", at: 1796623503 },
    { seq: 4, status: 'tool_call', detail: JSON.stringify({ tool: 'bash', title: '查询 OpenLucky 规则', status: 'running', detail: 'jq .' }), at: 1796623504 },
    { seq: 5, status: 'tool_result', detail: JSON.stringify({ tool: 'bash', title: '查询 OpenLucky 规则', status: 'completed', detail: 'ok' }), at: 1796623505 },
    { seq: 6, status: 'thought', detail: 'Done checking,', at: 1796623506 },
    { seq: 7, status: 'thought', detail: 'preparing summary.', at: 1796623507 },
  ];
  await syncLiveRoomTasks(db, mockDsh, roomId, [readMsg()], { force: true });
  const afterPoll3 = readMsg();
  assert.equal(afterPoll3.traces.length, 4);
  assert.equal(
    afterPoll3.traces[0].output,
    "I'm pulling the remaining VMs and storage from the PVE output, and I'll also get the openlucky rules list in a compact form using jq."
  );
  assert.equal(afterPoll3.traces[1].kind, 'tool_call');
  assert.equal(afterPoll3.traces[2].kind, 'tool_result');
  assert.equal(afterPoll3.traces[3].output, 'Done checking, preparing summary.');
  assert.equal(
    afterPoll3.meta.liveThought,
    "I'm pulling the remaining VMs and storage from the PVE output, and I'll also get the openlucky rules list in a compact form using jq.\n\nDone checking, preparing summary."
  );

  // Poll 4: repeat poll 3 -> still 100% idempotent
  await syncLiveRoomTasks(db, mockDsh, roomId, [readMsg()], { force: true });
  const afterPoll4 = readMsg();
  assert.deepEqual(afterPoll4.traces, afterPoll3.traces);
  assert.equal(afterPoll4.meta.liveThought, afterPoll3.meta.liveThought);

  sqliteDb.close();
});
