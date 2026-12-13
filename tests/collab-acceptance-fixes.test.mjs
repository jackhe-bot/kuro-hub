import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import { HTML_CSP } from '../server/http-utils.mjs';
import { createApp } from '../server/index.mjs';
import {
  ensureAgentChatSchema,
  cleanupAgentChatTimers,
  stripPreToolNarrationPreamble,
  extractWorkflowHandoffSummary,
  applySynthesisSafetyFuse,
  buildConciseStepTitle,
  buildDeterministicCollabWorkPlan,
  extractPartialTraceFindings,
  normalizeTaskUsageStats,
  appendThoughtChunk,
  estimateTokens,
  syncLiveRoomTasks,
  parseAndStripWorkflowDirectives,
  inferReviewVerdictFromText,
  buildMessageReplyQuote,
  appendWorkflowInteractionEdge,
  buildSequentialStepWorkerPrompt,
  resolveRouting,
  advanceSequentialWorkflow,
  markWorkflowStatusForBatch,
  detectActionableAgentRelayPlan,
  assembleRoomContext,
  detectSensitiveCredentialIntent,
  buildVaultKeyIndexLine,
  bindVaultToAgentChat,
  handleAgentChatRoutes,
} from '../server/routes/agent-chat.mjs';
import { dispatchSemantics } from '../server/lib/semantic-dispatcher.mjs';

test('P0-1: stripPreToolNarrationPreamble removes English pre-tool narration while protecting short/CJK/structured texts', () => {
  const polluted = [
    "I'll start by checking the PVE cluster status and container list.",
    '',
    "Now I'll inspect the openlucky reverse proxy rules and headscale DNS records.",
    '',
    'Two more read-only checks on nginx upstream health and certificate expiry.',
    '',
    '### 集群只读体检结论',
    '1. PVE 三台宿主机均在线，CPU 利用率 16%，内存利用率 44%，存储空间充足。',
    '2. 反代规则与 Headscale DNS 解析一致，近 24 小时无 502/504 异常记录。',
  ].join('\n');

  const cleaned = stripPreToolNarrationPreamble(polluted);
  assert.ok(cleaned.startsWith('### 集群只读体检结论'), `expected Chinese heading at start, got: ${cleaned.slice(0, 80)}`);
  assert.equal(cleaned.includes("I'll start by"), false);
  assert.equal(cleaned.includes('Two more read-only checks'), false);

  // Single-newline boundary right before a heading
  const singleNewline = [
    'Checking the nginx upstream configuration on node-12.',
    '### 反代核查结果',
    '经过逐项核查全部 18 条反代规则，所有 upstream 端口与后端容器监听端口完全一致，未发现异常。',
  ].join('\n');
  const cleanedSingle = stripPreToolNarrationPreamble(singleNewline);
  assert.ok(cleanedSingle.startsWith('### 反代核查结果'));
  assert.equal(cleanedSingle.includes('Checking the nginx'), false);

  // Guard: remaining body < 60 chars -> keep original unchanged
  const tooShortRemaining = "I'll check the logs now.\n\n一切正常。";
  assert.equal(stripPreToolNarrationPreamble(tooShortRemaining), tooShortRemaining);

  // Guard: leading paragraph contains CJK -> keep original unchanged
  const cjkLeading = [
    '我先核查一下 PVE 和反代规则。',
    '',
    '### 核查报告',
    '所有节点运行正常，内存与磁盘水位健康，无待处理告警，业务访问延迟低于 12ms。',
  ].join('\n');
  assert.equal(stripPreToolNarrationPreamble(cjkLeading), cjkLeading);

  // Guard: markdown heading starting with Checking -> keep original unchanged
  const headingLeading = [
    '## Checking cluster health',
    '',
    '当前所有服务与容器均运行正常，磁盘空间使用率低于 55%，内存水位处于安全区间。',
  ].join('\n');
  assert.equal(stripPreToolNarrationPreamble(headingLeading), headingLeading);

  // extractWorkflowHandoffSummary strips preamble first & defaults to 900 chars (clamped 80..1200)
  const longChineseReport = `${polluted}\n${'补充核验明细：核心链路延迟正常且证书有效期大于 60 天。'.repeat(25)}`;
  const defaultSummary = extractWorkflowHandoffSummary(longChineseReport);
  assert.equal(defaultSummary.includes("I'll start by"), false);
  assert.ok(defaultSummary.includes('集群只读体检结论'));
  assert.ok(defaultSummary.length > 350 && defaultSummary.length <= 900, `expected 350 < len <= 900, got ${defaultSummary.length}`);

  const maxClampedSummary = extractWorkflowHandoffSummary(longChineseReport, 5000);
  assert.ok(maxClampedSummary.length <= 1200, `expected clamped <= 1200, got ${maxClampedSummary.length}`);
});

test('P0-2: applySynthesisSafetyFuse keeps normal 10k-char replies 100% verbatim and only fuses extreme runaway dumps', () => {
  // Normal 10,000-char Chinese report (+ leading English narration) -> stripped preamble, ZERO truncation
  const normalCore = '【详细核查项】'.padEnd(100, '正常配置验证通过。').repeat(100); // 10,000 chars
  assert.equal(normalCore.length, 10000);
  const normalWithPreamble = `Let me pull the logs first.\n\n${normalCore}`;
  const [fusedNormal] = applySynthesisSafetyFuse([normalWithPreamble]);
  assert.equal(fusedNormal, normalCore);
  assert.equal(fusedNormal.length, 10000);
  assert.equal(fusedNormal.includes('超长安全熔断'), false);

  // Multiple normal workers totaling 36,000 chars (<= 80,000) -> all verbatim
  const multiNormal = applySynthesisSafetyFuse([normalCore, normalCore, normalCore]);
  assert.equal(multiNormal.length, 3);
  for (const body of multiNormal) {
    assert.equal(body.length, 10000);
    assert.equal(body.includes('超长安全熔断'), false);
  }

  // Extreme 50,000-char runaway log dump (> 30,000 per-worker fuse) -> head 70% + tail 25% preserved!
  const headMarker = 'HEAD_FINDING_START_001 ';
  const tailMarker = ' FINAL_RECOMMENDATION_AND_VERIFICATION_END_999';
  const runawayLog = `${headMarker}${'2026-12-11 INFO verbose log line\n'.repeat(1600)}${tailMarker}`;
  assert.ok(runawayLog.length > 50000);
  const [fusedRunaway] = applySynthesisSafetyFuse([runawayLog]);
  assert.ok(fusedRunaway.startsWith(headMarker), 'head findings must be preserved');
  assert.ok(fusedRunaway.endsWith(tailMarker.trimStart()), 'concluding tail recommendations must NEVER be chopped off');
  assert.ok(fusedRunaway.includes('超长安全熔断'), 'must include runaway safety fuse marker');
  assert.ok(fusedRunaway.length <= 30000, `fused runaway report should be <= 30000, got ${fusedRunaway.length}`);

  // Cross-worker total > 80,000 chars (4 x 25,000 = 100,000) -> proportional fuse preserving each head & tail
  const chunk25k = (tag) => `${tag}_HEAD_${'日志明细。'.repeat(5000)}_${tag}_TAIL`;
  const crossFused = applySynthesisSafetyFuse([
    chunk25k('W1'),
    chunk25k('W2'),
    chunk25k('W3'),
    chunk25k('W4'),
  ]);
  const totalAfter = crossFused.reduce((s, x) => s + x.length, 0);
  assert.ok(totalAfter <= 80000, `cross-worker total should be <= 80000, got ${totalAfter}`);
  for (let i = 0; i < 4; i++) {
    assert.ok(crossFused[i].startsWith(`W${i + 1}_HEAD_`));
    assert.ok(crossFused[i].endsWith(`_W${i + 1}_TAIL`));
    assert.ok(crossFused[i].includes('超长安全熔断'));
  }
});

test('P1-3: buildConciseStepTitle & buildDeterministicCollabWorkPlan are read-only aware without breaking write tasks', () => {
  // Strict read-only prompt -> developer gets read-only title, never "定位配置与代码修复"
  const roTitle1 = buildConciseStepTitle({
    roleId: 'developer',
    roleTitle: '开发员',
    rawTitle: '',
    rawGoal: '只读体检集群配置，禁止修改任何文件，核查反代与代码一致性',
  });
  assert.equal(roTitle1, '核查代码与配置一致性');

  // Strict read-only guard overrides "修复" mention in prompt ("禁止修改/只读排查，不要执行修复")
  const roTitle2 = buildConciseStepTitle({
    roleId: 'developer',
    roleTitle: '开发员',
    rawTitle: '',
    rawGoal: '只读核查，禁止修改或执行修复，仅输出诊断建议',
  });
  assert.equal(roTitle2, '核查代码与配置一致性');

  // Soft audit/inspection prompt without write intent -> read-only
  const roTitle3 = buildConciseStepTitle({
    roleId: 'developer',
    roleTitle: '开发员',
    rawTitle: '',
    rawGoal: '对当前网关与服务做一次全面体检和配置审计',
  });
  assert.equal(roTitle3, '核查代码与配置一致性');

  // Explicit write/fix prompt -> keeps "定位配置与代码修复"
  const rwTitle = buildConciseStepTitle({
    roleId: 'developer',
    roleTitle: '开发员',
    rawTitle: '',
    rawGoal: '排查 headscale 502 异常并修复代码与反代配置',
  });
  assert.equal(rwTitle, '定位配置与代码修复');

  // Fallback deterministic work plan on read-only task
  const roPlan = buildDeterministicCollabWorkPlan({
    content: '请对全集群做一次只读体检和配置审计，禁止修改任何线上配置或代码，最后汇总报告。',
    workerRoleIds: ['operator', 'developer', 'guardian'],
  });
  const devStep = roPlan.steps.find((s) => s.roles.includes('developer'));
  assert.ok(devStep);
  assert.equal(devStep.title, '核查代码与配置一致性');
  assert.equal(devStep.goal.includes('执行修复'), false);
  assert.equal(devStep.goal.includes('缺陷修复'), false);
  assert.ok(devStep.goal.includes('只读核查'));
});

test('P1-4: extractPartialTraceFindings & normalizeTaskUsageStats + syncLiveRoomTasks timeout preservation & usage normalization', async () => {
  // Unit: extractPartialTraceFindings filters boilerplate, redacts secrets, keeps last 2-3 substantive chunks
  const sampleTraces = [
    { kind: 'progress', output: '正在启动执行引擎' },
    { kind: 'progress', output: '开始分析与排查' },
    { kind: 'thought', output: 'running' },
    { kind: 'tool_call', tool: 'shell_exec', output: 'docker ps -a' },
    { kind: 'thought', output: 'Checked PVE host pve-1: CPU 12%, RAM 41%, all 6 VMs running healthy.' },
    { kind: 'thought', output: 'Verified nginx upstream config with Authorization: Bearer sk-secret-token-1234567890abcdef and found 0 errors.' },
    { kind: 'progress', output: '已核查 Headscale DNS 全部 14 条记录，解析与反代目标一致，正在检查最后一项证书状态。' },
    { kind: 'progress', output: 'timeout' },
  ];
  const findings = extractPartialTraceFindings(sampleTraces, 600);
  assert.ok(findings.includes('Checked PVE host pve-1'));
  assert.ok(findings.includes('已核查 Headscale DNS 全部 14 条记录'));
  assert.equal(findings.includes('sk-secret-token-1234567890abcdef'), false, 'secrets must be redacted');
  assert.equal(findings.includes('正在启动执行引擎'), false, 'generic boilerplate must be ignored');
  assert.ok(findings.length <= 600);

  // Unit: normalizeTaskUsageStats
  assert.deepEqual(
    normalizeTaskUsageStats({ inputTokens: 100, outputTokens: 50, totalTokens: 150, model: 'gpt-5.4' }),
    { inputTokens: 100, outputTokens: 50, totalTokens: 150, model: 'gpt-5.4' }
  );
  assert.deepEqual(
    normalizeTaskUsageStats({
      totals: { inputTokens: 1200, outputTokens: 350, totalTokens: 1550 },
      models: [{ model: 'antigravity/gemini-4-neon' }],
      unmeteredExecutions: 0,
      members: [{ role: 'operator', raw: 'huge-blob' }],
    }),
    { inputTokens: 1200, outputTokens: 350, totalTokens: 1550, model: 'antigravity/gemini-4-neon' }
  );
  assert.deepEqual(
    normalizeTaskUsageStats(
      { totals: null, models: [], unmeteredExecutions: 1, members: [{ role: 'operator', huge: true }] },
      { fallbackModel: 'gpt-5.4' }
    ),
    { inputTokens: 0, outputTokens: 0, totalTokens: 0, model: 'gpt-5.4', unmetered: true }
  );

  // Integration: syncLiveRoomTasks on (a) completed DSH answer with English narration preamble,
  // and (b) timeout DSH task with partial thought traces & raw nested unmetered usage blob
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb };
  ensureAgentChatSchema(db);
  const ts = '2026-12-11T06:00:00.000Z';
  const roomId = 'room-p1-4-test';
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, default_role_id, member_role_ids_json, created_at, updated_at)
       VALUES (?, ?, 'channel', 'operator', '["chief","operator","developer"]', ?, ?)`
    )
    .run(roomId, 'P1-4 验收测试房', ts, ts);

  const metaTimeout = {
    executionMode: 'dsh_acp',
    acpModel: 'gpt-5.4',
    contextAudit: { usedTokens: 980, budgetTokens: 12000 },
  };
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, role_id, sender_name, content, status,
         dsh_task_id, traces_json, usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'agent', 'operator', '运维专员', '正在执行...', 'running', ?, '[]', 'null', ?, ?, ?)`
    )
    .run('msg-timeout-1', roomId, 'dsh-timeout-1', JSON.stringify(metaTimeout), ts, ts);

  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, role_id, sender_name, content, status,
         dsh_task_id, traces_json, usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'agent', 'developer', '开发员', '正在执行...', 'running', ?, '[]', 'null', ?, ?, ?)`
    )
    .run('msg-clean-1', roomId, 'dsh-clean-1', JSON.stringify(metaTimeout), ts, ts);

  const mockDsh = {
    isLiveReady: () => true,
    getTask: async (tid) => {
      if (tid === 'dsh-timeout-1') {
        return {
          id: tid,
          status: 'timeout',
          result: { error: 'timeout' },
        };
      }
      return {
        id: tid,
        status: 'completed',
        result: {
          answer: [
            "I'll pull the nginx config and verify upstream ports first.",
            '',
            '### 代码与配置一致性核查结论',
            '经过逐行核对 Nginx 站点配置与后端服务代码监听端口，确认 12 个服务映射全部一致，未发现配置漂移。',
          ].join('\n'),
        },
      };
    },
    getTaskEvents: async (tid) => {
      if (tid === 'dsh-timeout-1') {
        return [
          { seq: 1, status: 'progress', detail: '正在启动执行引擎', at: 1765432800 },
          {
            seq: 2,
            status: 'thought',
            detail: 'PVE 节点 pve-main 在线，6 台虚拟机 CPU 均低于 20%，内存使用率 43%。',
            at: 1765432805,
          },
          {
            seq: 3,
            status: 'thought',
            detail: 'OpenLucky 18 条反代规则均返回 200 OK，Headscale DNS 解析一致。',
            at: 1765432810,
          },
        ];
      }
      return [];
    },
    getTaskUsage: async (tid) => {
      if (tid === 'dsh-timeout-1') {
        return {
          totals: null,
          models: [],
          unmeteredExecutions: 1,
          members: [{ id: 'm1', debugBlob: 'should-not-be-saved-raw' }],
        };
      }
      return {
        totals: { inputTokens: 1600, outputTokens: 420, totalTokens: 2020 },
        models: ['gpt-5.4'],
        unmeteredExecutions: 0,
        members: [{ id: 'm2', debugBlob: 'should-not-be-saved-raw' }],
      };
    },
    getTaskArtifacts: async () => null,
  };

  await syncLiveRoomTasks(
    db,
    mockDsh,
    roomId,
    [
      {
        id: 'msg-timeout-1',
        senderType: 'agent',
        roleId: 'operator',
        senderName: '运维专员',
        content: '正在执行...',
        status: 'running',
        dshTaskId: 'dsh-timeout-1',
        traces: [],
        approval: null,
        reviewCard: null,
        usage: null,
        meta: metaTimeout,
      },
      {
        id: 'msg-clean-1',
        senderType: 'agent',
        roleId: 'developer',
        senderName: '开发员',
        content: '正在执行...',
        status: 'running',
        dshTaskId: 'dsh-clean-1',
        traces: [],
        approval: null,
        reviewCard: null,
        usage: null,
        meta: metaTimeout,
      },
    ],
    { force: true, awaitPostHooks: true }
  );

  // Verify timeout message preserved partial verified trace findings & normalized estimated usage
  const timeoutRow = sqliteDb
    .prepare('SELECT status, content, usage_json FROM agent_chat_messages WHERE id = ?')
    .get('msg-timeout-1');
  assert.equal(timeoutRow.status, 'timeout');
  assert.ok(timeoutRow.content.includes('执行失败：timeout'));
  assert.ok(timeoutRow.content.includes('中断前阶段性发现'));
  assert.ok(timeoutRow.content.includes('PVE 节点 pve-main 在线'));
  assert.ok(timeoutRow.content.includes('OpenLucky 18 条反代规则'));
  const timeoutUsage = JSON.parse(timeoutRow.usage_json);
  assert.equal(timeoutUsage.members, undefined, 'must NOT save raw nested DSH members blob');
  assert.equal(timeoutUsage.totals, undefined, 'must NOT save raw nested DSH totals blob');
  assert.equal(timeoutUsage.inputTokens, 980);
  assert.equal(timeoutUsage.outputTokens, estimateTokens(timeoutRow.content));
  assert.equal(timeoutUsage.totalTokens, 980 + timeoutUsage.outputTokens);
  assert.equal(timeoutUsage.model, 'gpt-5.4');
  assert.equal(timeoutUsage.estimated, true);
  assert.equal(timeoutUsage.unmetered, true);

  // Verify completed message stripped pre-tool English narration preamble & unwrapped nested usage totals
  const cleanRow = sqliteDb
    .prepare('SELECT status, content, usage_json FROM agent_chat_messages WHERE id = ?')
    .get('msg-clean-1');
  assert.equal(cleanRow.status, 'completed');
  assert.ok(cleanRow.content.startsWith('### 代码与配置一致性核查结论'));
  assert.equal(cleanRow.content.includes("I'll pull"), false);
  const cleanUsage = JSON.parse(cleanRow.usage_json);
  assert.deepEqual(cleanUsage, {
    inputTokens: 1600,
    outputTokens: 420,
    totalTokens: 2020,
    model: 'gpt-5.4',
  });

  sqliteDb.close();
});

test('P2-5: appendThoughtChunk restores English word boundaries (over two, because of) without breaking BPE subwords', () => {
  // Over-merged word boundaries fixed
  assert.equal(appendThoughtChunk('Checking latency over', 'two regions.'), 'Checking latency over two regions.');
  assert.equal(appendThoughtChunk('Skipped restart because', 'of read-only policy.'), 'Skipped restart because of read-only policy.');
  assert.equal(appendThoughtChunk('Pulled metrics from', 'the PVE cluster.'), 'Pulled metrics from the PVE cluster.');
  assert.equal(appendThoughtChunk('Because', 'of timeout constraints'), 'Because of timeout constraints');

  // BPE subwords & valid English compounds MUST remain intact
  assert.equal(appendThoughtChunk('Checking W', 'AF rules'), 'Checking WAF rules');
  assert.equal(appendThoughtChunk('We are tre', 'ating this as read-only'), 'We are treating this as read-only');
  assert.equal(appendThoughtChunk('Now cov', 'ering all upstream routes'), 'Now covering all upstream routes');
  assert.equal(appendThoughtChunk('Buffer over', 'flow detected'), 'Buffer overflow detected');
  assert.equal(appendThoughtChunk('Proceed with', 'out modifying files'), 'Proceed without modifying files');
  assert.equal(appendThoughtChunk('The over', 'all health is good'), 'The overall health is good');
  assert.equal(appendThoughtChunk('Stay with', 'in timeout budget'), 'Stay within timeout budget');
  assert.equal(appendThoughtChunk('Write in', 'to log file'), 'Write into log file');
  assert.equal(appendThoughtChunk('Mode is read', 'only'), 'Mode is readonly');
});

test('extractWorkflowHandoffSummary strips multi-column Markdown table dividers and formats table rows cleanly', () => {
  const mdWithTables = [
    '### 核查明细',
    '| 调用点 | 作用 | 影响 |',
    '|---|---|---|',
    '| `a.mjs:1` | 限流 | 预期 |',
    '',
    '---',
    '',
    '| 模块 | 状态 | 备注 |',
    '| :--- | :---: | ---: |',
    '| **gateway** | 正常 | 无告警 |',
    '***',
    '---|---',
  ].join('\n');

  const summary = extractWorkflowHandoffSummary(mdWithTables);
  assert.equal(summary.includes('---'), false, `summary must not leak table divider or HR dashes: ${summary}`);
  assert.equal(summary.includes('***'), false, `summary must not leak HR asterisks: ${summary}`);
  assert.equal(summary.includes(':---'), false, `summary must not leak alignment divider colons: ${summary}`);
  assert.ok(summary.includes('调用点 · 作用 · 影响'), `expected clean cell join for header row: ${summary}`);
  assert.ok(summary.includes('a.mjs:1 · 限流 · 预期'), `expected clean cell join for data row: ${summary}`);
  assert.ok(summary.includes('gateway · 正常 · 无告警'), `expected clean cell join for aligned table row: ${summary}`);
});

test('v115 regression: stripPreToolNarrationPreamble strips imperative English narrations & I\'m <verb>-ing without breaking guards', () => {
  const imperative = [
    'Now write the final summary report and verify all checks.',
    '',
    'Now add the missing SSE emission for the plan update.',
    '',
    'Next, check the workflow completion status in SQLite.',
    '',
    "I'm checking that the mutation handles retries properly.",
    '',
    "Let's inspect the nginx config first.",
    '',
    '### 最终核查结论',
    '所有 4 个步骤均已核验完成，未发现阻断性安全漏洞，系统当前处于健康运行状态，响应延迟与连接池水位均处于正常安全区间。',
  ].join('\n');
  const cleaned = stripPreToolNarrationPreamble(imperative);
  assert.ok(cleaned.startsWith('### 最终核查结论'), `expected Chinese heading at start, got: ${cleaned.slice(0, 80)}`);
  assert.equal(cleaned.includes('Now write'), false);
  assert.equal(cleaned.includes('Now add'), false);
  assert.equal(cleaned.includes('Next, check'), false);
  assert.equal(cleaned.includes("I'm checking"), false);
  assert.equal(cleaned.includes("Let's inspect"), false);

  // Legitimate English executive summary without narration verb must stay intact
  const realEnglishSummary = [
    'Executive summary: All cluster services passed read-only inspection with zero critical findings.',
    '',
    '### 核查明细',
    '三台 PVE 节点在线，反代规则与证书有效期全部健康，未见异常报错。',
  ].join('\n');
  assert.equal(stripPreToolNarrationPreamble(realEnglishSummary), realEnglishSummary);
});

test('v115 regression: extractWorkflowHandoffSummary strips bare section headings, double punctuation, file:// links, and borderless tables', () => {
  const noisy = [
    '### 结论',
    '没有 Critical 问题。',
    '另外发现问题集中在三处：',
    '### 缺陷定位',
    '1. 修复 [`agent-chat.mjs:8883`](file:///opt/docker/homenet-hub/app/server/routes/agent-chat.mjs#L8883) 的 LIMIT 8 查询漏查。',
    '```js title=sample',
    'const hidden = "secret-code-block";',
    '```',
    '模块 | 状态 | 备注',
    '---|---|---',
    'gateway | 正常 | 延迟<br/>12ms',
    '### 信任边界',
    '信任边界：',
  ].join('\n');

  const summary = extractWorkflowHandoffSummary(noisy);
  assert.equal(summary.startsWith('结论'), false, `bare heading "结论" must be stripped: ${summary}`);
  assert.equal(summary.includes('缺陷定位'), false, `bare heading "缺陷定位" must be stripped: ${summary}`);
  assert.equal(summary.includes('信任边界'), false, `bare heading "信任边界" must be stripped: ${summary}`);
  assert.equal(summary.includes('。；'), false, `must not produce double punctuation "。；": ${summary}`);
  assert.equal(summary.includes('：；'), false, `must not produce double punctuation "：；": ${summary}`);
  assert.equal(summary.includes('file:///'), false, `must strip file:// link targets: ${summary}`);
  assert.equal(summary.includes('secret-code-block'), false, `must strip fenced code blocks with info string spaces: ${summary}`);
  assert.equal(summary.includes('<br'), false, `must strip HTML <br/> tags: ${summary}`);
  assert.ok(summary.includes('agent-chat.mjs:8883'), `must preserve readable link label: ${summary}`);
  assert.ok(summary.includes('gateway · 正常 · 延迟'), `must format borderless pipe table rows: ${summary}`);
});

test('v115 regression: appendThoughtChunk restores live-observed ACP English word boundaries without breaking acronyms/compounds', () => {
  // All 12 live-runner observed merged-word glitches
  assert.equal(appendThoughtChunk("I'm", 'going to inspect the logs'), "I'm going to inspect the logs");
  assert.equal(appendThoughtChunk('We should run', 'a quick check'), 'We should run a quick check');
  assert.equal(appendThoughtChunk('Checking CSRF', 'protection headers'), 'Checking CSRF protection headers');
  assert.equal(appendThoughtChunk('All steps are', 'done now'), 'All steps are done now');
  assert.equal(appendThoughtChunk('Update status', 'to completed'), 'Update status to completed');
  assert.equal(appendThoughtChunk('Check the', 'LIMIT 8 query'), 'Check the LIMIT 8 query');
  assert.equal(appendThoughtChunk('Come back', 'with results'), 'Come back with results');
  assert.equal(appendThoughtChunk('Verify it', 'updates SQLite'), 'Verify it updates SQLite');
  assert.equal(appendThoughtChunk('Using an', 'incremental sync'), 'Using an incremental sync');
  assert.equal(appendThoughtChunk("That's", 'acceptable for read-only'), "That's acceptable for read-only");
  assert.equal(appendThoughtChunk('Plan says', "'synthesizing'"), "Plan says 'synthesizing'");
  assert.equal(appendThoughtChunk('Check active', 'workflows first'), 'Check active workflows first');

  // Plurals & compounds & BPE stems stay intact
  assert.equal(appendThoughtChunk('Checking API', 's and VM'), 'Checking APIs and VM');
  assert.equal(appendThoughtChunk('Try an', 'other route'), 'Try another route');
  assert.equal(appendThoughtChunk('Start work', 'flow now'), 'Start workflow now');
  assert.equal(appendThoughtChunk('Hit time', 'out limit'), 'Hit timeout limit');
});

test('v115 regression: dispatchSemantics allows reviewer when explicitly named without @ while preserving reviewer iron law', async () => {
  const roles = [
    { id: 'chief', name: '群管家', desc: '统筹' },
    { id: 'operator', name: '运维专员', desc: '运维' },
    { id: 'guardian', name: '安全守卫', desc: '安全' },
    { id: 'developer', name: '开发员', desc: '开发' },
    { id: 'reviewer', name: '自动审核员', desc: '复核' },
  ];

  // Explicit mention without @ -> reviewer MUST be allowed in supportRoleIds
  const explicitRes = await dispatchSemantics({
    text: '请 4 位协作只读验收：1. 运维专员查日志 2. 安全守卫查权限 3. 开发员查代码 4. 自动审核员做最终复核',
    roles,
    availableRoleIds: roles.map((r) => r.id),
    llmCaller: async () =>
      JSON.stringify({
        executionTarget: 'dsh_agent',
        confidence: 0.95,
        taskKind: 'debug_ops',
        dispatchMode: 'collab_channel',
        primaryRoleId: 'operator',
        supportRoleIds: ['guardian', 'developer', 'reviewer'],
        needsPostReview: true,
        modelTier: 'L3',
        intent: 'debug_ops',
        reason: '四角色协作验收',
      }),
  });
  assert.ok(
    explicitRes.supportRoleIds.includes('reviewer'),
    `expected reviewer preserved when 自动审核员 is explicitly named, got: ${JSON.stringify(explicitRes.supportRoleIds)}`
  );

  // Generic debugging prompt WITHOUT naming reviewer -> iron law still strips reviewer!
  const implicitRes = await dispatchSemantics({
    text: '帮我查一下反代 502 并顺便复核一下配置',
    roles,
    availableRoleIds: roles.map((r) => r.id),
    llmCaller: async () =>
      JSON.stringify({
        executionTarget: 'dsh_agent',
        confidence: 0.92,
        taskKind: 'debug_ops',
        dispatchMode: 'collab_channel',
        primaryRoleId: 'operator',
        supportRoleIds: ['developer', 'reviewer'],
        needsPostReview: false,
        modelTier: 'L3',
        intent: 'debug_ops',
        reason: '常规排障',
      }),
  });
  assert.equal(
    implicitRes.supportRoleIds.includes('reviewer'),
    false,
    `reviewer iron law must still strip unrequested reviewer: ${JSON.stringify(implicitRes.supportRoleIds)}`
  );
  assert.equal(implicitRes.needsPostReview, true);
});

test('Group-Chat Engine: parseAndStripWorkflowDirectives parses PEER_QUESTION & REVIEW_VERDICT alongside legacy directives + inferReviewVerdictFromText heuristics', () => {
  const longQ = `请帮忙核对一下 12 号机 nginx 容器 upstream 端口和日志错误码${'详细补充'.repeat(80)}`;
  const rawMixed = [
    '@运维专员 我刚看完配置代码，有个现场端口需要向你确认一下。',
    `[[PEER_QUESTION:{"targetRole":"operator","question":"${longQ}","resumeAfter":true}]]`,
    '[[HANDOFF_REQUEST:{"kind":"assist","targetRole":"guardian","reason":"顺便安全复核","resumeAfter":false}]]',
  ].join('\n');
  const parsedPeer = parseAndStripWorkflowDirectives(rawMixed);
  assert.equal(parsedPeer.cleanedText.includes('PEER_QUESTION'), false);
  assert.equal(parsedPeer.cleanedText.includes('HANDOFF_REQUEST'), false);
  assert.ok(parsedPeer.cleanedText.includes('@运维专员'));
  assert.equal(parsedPeer.peerQuestion?.targetRole, 'operator');
  assert.equal(parsedPeer.peerQuestion?.resumeAfter, true);
  assert.ok(
    parsedPeer.peerQuestion.question.length > 0 && parsedPeer.peerQuestion.question.length <= 260,
    `expected peerQuestion capped <= 260, got ${parsedPeer.peerQuestion.question.length}`
  );
  assert.equal(parsedPeer.handoffRequest?.targetRole, 'guardian');
  assert.equal(parsedPeer.handoffRequest?.resumeAfter, false);

  // REVIEW_VERDICT + APPROVAL_DECISION coexistence and normalization
  const rawReview = [
    '@开发员 收到你的改动，我核查了两处边界条件，发现缺少超时兜底。',
    '[[REVIEW_VERDICT:{"verdict":"changes_requested","summary":"请补充超时兜底和空值保护","targetRole":"developer"}]]',
    '[[APPROVAL_DECISION:{"decision":"approved","conditions":"修订后可合并"}]]',
  ].join('\n');
  const parsedRev = parseAndStripWorkflowDirectives(rawReview);
  assert.equal(parsedRev.cleanedText.includes('REVIEW_VERDICT'), false);
  assert.equal(parsedRev.cleanedText.includes('APPROVAL_DECISION'), false);
  assert.deepEqual(parsedRev.reviewVerdict, {
    verdict: 'changes_requested',
    summary: '请补充超时兜底和空值保护',
    targetRole: 'developer',
  });
  assert.equal(parsedRev.approvalDecision?.decision, 'approved');

  // Verdict alias normalization (pass -> approved, rejected -> blocked)
  const passAlias = parseAndStripWorkflowDirectives('结论通过。\n[[REVIEW_VERDICT:{"verdict":"pass","summary":"无阻断"}]]');
  assert.equal(passAlias.reviewVerdict?.verdict, 'approved');
  const blockAlias = parseAndStripWorkflowDirectives('存在高危漏洞。\n[[REVIEW_VERDICT:{"verdict":"rejected","summary":"阻断合入"}]]');
  assert.equal(blockAlias.reviewVerdict?.verdict, 'blocked');

  // Heuristic inference on reviewer/guardian text without explicit directive
  const strongChallenge = inferReviewVerdictFromText('经复核发现鉴权绕过漏洞，必须先修改并补测试后再合入，打回修订。');
  assert.equal(strongChallenge?.verdict, 'changes_requested');
  assert.equal(strongChallenge?.autoTriggerRevision, true);

  const softChallenge = inferReviewVerdictFromText('有条件通过：建议后续收窄配置范围，当前不影响主流程。');
  assert.equal(softChallenge?.verdict, 'changes_requested');
  assert.equal(softChallenge?.autoTriggerRevision, false);

  const approvedText = inferReviewVerdictFromText('逐项核验无阻断，结论：评审通过，可以放行。');
  assert.equal(approvedText?.verdict, 'approved');
  assert.equal(approvedText?.autoTriggerRevision, false);

  // Negated pass must NOT be misclassified as approved
  const negatedPass = inferReviewVerdictFromText('核心检查项未通过，暂不放行。');
  assert.notEqual(negatedPass?.verdict, 'approved');
});

test('Carbon B P0-3: secrets are redacted in directives, reply quotes, interaction edges, and resolveRouting', () => {
  const secretToken = 'sk-proj-secretTokenValue9876543210abcdef';
  const raw = [
    `请检查网关鉴权 Authorization: Bearer ${secretToken}`,
    `[[HANDOFF_REQUEST:{"kind":"permission_review","targetRole":"guardian","reason":"核对密钥 Authorization: Bearer ${secretToken}"}]]`,
    `[[APPROVAL_DECISION:{"decision":"require_user_confirmation","conditions":"轮换 Bearer ${secretToken}","risk":"泄露 ${secretToken}"}]]`,
    `[[PEER_QUESTION:{"targetRole":"operator","question":"查容器里 ${secretToken} 是否暴露"}]]`,
    `[[REVIEW_VERDICT:{"verdict":"changes_requested","summary":"请移除明文 ${secretToken}","targetRole":"developer"}]]`,
  ].join('\n');

  const parsed = parseAndStripWorkflowDirectives(raw);
  assert.equal(parsed.handoffRequest.reason.includes(secretToken), false);
  assert.equal(parsed.approvalDecision.conditions.includes(secretToken), false);
  assert.equal(parsed.approvalDecision.risk.includes(secretToken), false);
  assert.equal(parsed.peerQuestion.question.includes(secretToken), false);
  assert.equal(parsed.reviewVerdict.summary.includes(secretToken), false);

  // buildMessageReplyQuote strips workflow directives BEFORE slicing and redacts secrets
  const quote = buildMessageReplyQuote(
    {
      id: 'msg-sec-1',
      senderName: '开发员',
      roleId: 'developer',
      content: `[[PEER_QUESTION:{"targetRole":"operator","question":"hidden"}]]\n正文含凭据 Authorization: Bearer ${secretToken}`,
    },
    { senderName: '自定义发送者' }
  );
  assert.equal(quote.sender, '自定义发送者');
  assert.equal(quote.excerpt.includes('PEER_QUESTION'), false);
  assert.equal(quote.excerpt.includes(secretToken), false);
  assert.ok(quote.excerpt.includes('正文含凭据'));

  // appendWorkflowInteractionEdge redacts label
  const wf = { interactions: [] };
  appendWorkflowInteractionEdge(wf, {
    fromStepId: 'step-1',
    toStepId: 'step-2',
    type: 'peer_qa',
    label: `核查 ${secretToken}`,
  });
  assert.equal(wf.interactions.length, 1);
  assert.equal(wf.interactions[0].label.includes(secretToken), false);

  // resolveRouting redacts secrets in DM and Channel quote replies
  const quotedMsg = {
    id: 'msg-q-1',
    senderType: 'agent',
    roleId: 'operator',
    senderName: '运维专员',
    content: `日志含密钥 Authorization: Bearer ${secretToken} [[PEER_QUESTION:{"targetRole":"developer","question":"x"}]]`,
    createdAt: '2026-12-11T08:00:00.000Z',
  };
  const dmRoute = resolveRouting({
    room: { kind: 'dm', defaultRoleId: 'operator', memberRoleIds: ['operator'] },
    roles: BUILTIN_DSH_ROLES,
    messages: [quotedMsg],
    content: '再核查一下',
    replyToMsgId: 'msg-q-1',
  });
  assert.ok(dmRoute.replyQuote);
  assert.equal(dmRoute.replyQuote.excerpt.includes(secretToken), false);
  assert.equal(dmRoute.replyQuote.excerpt.includes('PEER_QUESTION'), false);

  const chRoute = resolveRouting({
    room: { kind: 'channel', defaultRoleId: 'chief', memberRoleIds: ['chief', 'operator', 'developer'] },
    roles: BUILTIN_DSH_ROLES,
    messages: [quotedMsg],
    content: '继续处理这条',
    replyToMsgId: 'msg-q-1',
  });
  assert.ok(chRoute.replyQuote);
  assert.equal(chRoute.replyQuote.excerpt.includes(secretToken), false);
  assert.equal(chRoute.replyQuote.excerpt.includes('PEER_QUESTION'), false);
});

test('Carbon B P2-1 & P2-2: inferReviewVerdictFromText precedence/lookbehind/narrowing + buildSequentialStepWorkerPrompt PEER_QUESTION gating', () => {
  // P2-1: REVIEW_BLOCKED_RE takes precedence over REVIEW_CHANGES_REQUESTED_RE (e.g. "不通过" + "高危阻断/禁止放行")
  const blockedAndFail = inferReviewVerdictFromText('存在高危阻断漏洞，不通过，禁止放行！');
  assert.equal(blockedAndFail?.verdict, 'blocked');
  assert.equal(blockedAndFail?.autoTriggerRevision, false);

  // P2-1: Negative lookbehind prevents false changes_requested on "无需打回修订" / "不必必须先修改"
  const noRevisionNeeded = inferReviewVerdictFromText('经逐项核查逻辑完备，无需打回修订，核验通过。');
  assert.equal(noRevisionNeeded?.verdict, 'approved');
  assert.equal(noRevisionNeeded?.autoTriggerRevision, false);

  const noModifyNeeded = inferReviewVerdictFromText('方案风险可控，不用必须先修改，审查通过。');
  assert.equal(noModifyNeeded?.verdict, 'approved');

  // P2-1: Bare "通过" / "放行" in technical prose must NOT falsely trigger approved
  const prosePass = inferReviewVerdictFromText('通过 SSH 登录节点查看防火墙放行规则，发现两处端口映射异常。');
  assert.equal(prosePass, null);

  // P2-1: Compound approval phrases still match approved
  assert.equal(inferReviewVerdictFromText('核验通过，可以放行。')?.verdict, 'approved');
  assert.equal(inferReviewVerdictFromText('审核通过，准予放行。')?.verdict, 'approved');

  // P2-2: buildSequentialStepWorkerPrompt hides [[PEER_QUESTION]] on peer_resume or peerQaCount >= 1
  const normalPrompt = buildSequentialStepWorkerPrompt({
    batchId: 'b1',
    step: { title: '排查日志', goal: '查日志', boundary: '仅运维', kind: 'planned', peerQaCount: 0 },
    stepIndex: 0,
    totalSteps: 2,
    originalGoal: '排查网关 502',
    roleId: 'operator',
    roleName: '运维专员',
  });
  assert.ok(normalPrompt.includes('[[PEER_QUESTION:'));

  const resumePrompt = buildSequentialStepWorkerPrompt({
    batchId: 'b1',
    step: { title: '继续排查日志', goal: '继续查日志', boundary: '仅运维', kind: 'peer_resume', peerQaCount: 1 },
    stepIndex: 2,
    totalSteps: 3,
    originalGoal: '排查网关 502',
    roleId: 'operator',
    roleName: '运维专员',
  });
  assert.equal(resumePrompt.includes('[[PEER_QUESTION:'), false);

  const usedCountPrompt = buildSequentialStepWorkerPrompt({
    batchId: 'b1',
    step: { title: '排查日志', goal: '查日志', boundary: '仅运维', kind: 'planned', peerQaCount: 1 },
    stepIndex: 0,
    totalSteps: 2,
    originalGoal: '排查网关 502',
    roleId: 'operator',
    roleName: '运维专员',
  });
  assert.equal(usedCountPrompt.includes('[[PEER_QUESTION:'), false);
});

function seedWorkflowRoom(sqliteDb, { roomId, batchId, planMsgId, workflow, messages = [] }) {
  const ts = '2026-12-11T09:00:00.000Z';
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, default_role_id, member_role_ids_json, created_at, updated_at)
       VALUES (?, ?, 'channel', 'chief', '["chief","operator","developer","guardian","reviewer"]', ?, ?)`
    )
    .run(roomId, `测试房-${roomId}`, ts, ts);
  sqliteDb
    .prepare(
      `INSERT INTO agent_chat_messages (
         id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
         content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
         dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
         usage_json, meta_json, created_at, updated_at
       ) VALUES (?, ?, 'agent', 'chief', '群管家', 'chief', 1, '已拆解协同任务', 'completed', '', 'null', 'steward_plan', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)`
    )
    .run(
      planMsgId,
      roomId,
      JSON.stringify({ collabBatchId: batchId, collabStage: 'plan', workflow }),
      ts,
      ts
    );
  for (const m of messages) {
    sqliteDb
      .prepare(
        `INSERT INTO agent_chat_messages (
           id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
           content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
           dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
           usage_json, meta_json, created_at, updated_at
         ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, ?, 'null', 'steward', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)`
      )
      .run(
        m.id,
        roomId,
        m.roleId,
        m.senderName || m.roleId,
        m.roleId,
        m.content,
        m.status || 'completed',
        m.replyToMsgId || planMsgId,
        JSON.stringify({
          collabBatchId: batchId,
          collabStage: 'worker',
          collabStepId: m.stepId,
          collabPlanMsgId: planMsgId,
          ...(m.meta || {}),
        }),
        ts,
        ts
      );
  }
}

function createMockDispatchDsh() {
  let seq = 0;
  return {
    config: { demoMode: false },
    isLiveReady: () => true,
    isModelGatewayChatReady: () => false,
    fetchRoles: async () => BUILTIN_DSH_ROLES,
    fetchModels: async () => ({ models: [] }),
    resolveAcpModel: async () => 'antigravity/gemini-4-neon',
    createTask: async () => ({ id: `dsh-mock-${++seq}`, status: 'queued' }),
    getTask: async (id) => ({ id, status: 'running' }),
    getTaskEvents: async () => [],
  };
}

test('Carbon B P1-1: nested peer_qa guard (peer_reply/review_revision/peerQaRounds<2) + maxSteps budget recalculation up to 24', async () => {
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb, addAudit: () => {} };
  ensureAgentChatSchema(db);
  const dsh = createMockDispatchDsh();

  try {
    // 1) peer_reply emitting [[PEER_QUESTION]] must NOT trigger nested peer_qa
    const batchNested = 'batch-nested-pqa';
    const planNested = 'msg-plan-nested';
    seedWorkflowRoom(sqliteDb, {
      roomId: 'room-p1-1-nested',
      batchId: batchNested,
      planMsgId: planNested,
      workflow: {
        batchId: batchNested,
        missionTitle: '嵌套问答防护测试',
        mode: 'dag',
        maxSteps: 8,
        status: 'running',
        originalGoal: '排查服务故障',
        currentStepIndex: 1,
        hopsExecuted: 1,
        peerQaRounds: 1,
        revisionRounds: 0,
        skipSynthesis: true,
        steps: [
          {
            stepIndex: 0,
            stepId: 'step-1',
            title: '开发排查',
            roles: ['developer'],
            goal: '排查',
            boundary: '仅开发',
            dependsOn: [],
            status: 'done',
            workerMsgIds: ['msg-w0'],
            todoIds: [],
          },
          {
            stepIndex: 1,
            stepId: 'step-peer-reply-1',
            title: '运维答复',
            roles: ['operator'],
            goal: '答复开发',
            boundary: '仅答复',
            dependsOn: ['step-1'],
            kind: 'peer_reply',
            peerQaCount: 0, // even if 0, kind === 'peer_reply' MUST block nested peer_qa!
            status: 'in_progress',
            workerMsgIds: ['msg-w-peer-reply'],
            todoIds: [],
          },
          {
            stepIndex: 2,
            stepId: 'step-2',
            title: '后续复核',
            roles: ['reviewer'],
            goal: '复核',
            boundary: '仅复核',
            dependsOn: ['step-peer-reply-1'],
            status: 'todo',
            workerMsgIds: [],
            todoIds: [],
          },
        ],
      },
      messages: [
        { id: 'msg-w0', roleId: 'developer', senderName: '开发员', stepId: 'step-1', content: '开发初查完毕' },
        {
          id: 'msg-w-peer-reply',
          roleId: 'operator',
          senderName: '运维专员',
          stepId: 'step-peer-reply-1',
          content: '端口是 8080。\n[[PEER_QUESTION:{"targetRole":"guardian","question":"再帮你问下防火墙"}]]',
        },
      ],
    });

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-p1-1-nested',
      collabBatchId: batchNested,
      completedMsgId: 'msg-w-peer-reply',
      roles: BUILTIN_DSH_ROLES,
    });

    const nestedPlanAfter = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planNested).meta_json
    ).workflow;
    assert.equal(
      nestedPlanAfter.steps.filter((s) => s.kind === 'peer_reply').length,
      1,
      'peer_reply step must NOT spawn a nested peer_reply'
    );
    assert.equal(
      nestedPlanAfter.steps.find((s) => s.stepId === 'step-2').status,
      'in_progress',
      'should advance directly to step-2 instead of nesting peer_qa'
    );

    // 2) Dynamic peer_qa insertion expands maxSteps beyond 12 (up to 24) using hopsExecuted + pendingCount,
    //    sets peerReplyStep.peerQaCount = 1, and increments workflow.peerQaRounds
    const batchBudget = 'batch-budget-24';
    const planBudget = 'msg-plan-budget';
    const steps11 = Array.from({ length: 8 }, (_, idx) => ({
      stepIndex: idx,
      stepId: `step-${idx + 1}`,
      title: `步骤 ${idx + 1}`,
      roles: [idx % 2 === 0 ? 'developer' : 'operator'],
      goal: `目标 ${idx + 1}`,
      boundary: '聚焦本步',
      dependsOn: idx === 0 ? [] : [`step-${idx}`],
      status: idx === 0 ? 'in_progress' : 'todo',
      workerMsgIds: idx === 0 ? ['msg-budget-w1'] : [],
      todoIds: [],
    }));
    seedWorkflowRoom(sqliteDb, {
      roomId: 'room-p1-1-budget',
      batchId: batchBudget,
      planMsgId: planBudget,
      workflow: {
        batchId: batchBudget,
        missionTitle: '预算动态扩容测试',
        mode: 'dag',
        maxSteps: 8,
        status: 'running',
        originalGoal: '完整修复与上线验证',
        currentStepIndex: 0,
        hopsExecuted: 6,
        peerQaRounds: 0,
        revisionRounds: 0,
        steps: steps11,
      },
      messages: [
        {
          id: 'msg-budget-w1',
          roleId: 'developer',
          senderName: '开发员',
          stepId: 'step-1',
          content: '需要运维确认监听端口。\n[[PEER_QUESTION:{"targetRole":"operator","question":"当前 nginx 监听端口是多少？","resumeAfter":true}]]',
        },
      ],
    });

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-p1-1-budget',
      collabBatchId: batchBudget,
      completedMsgId: 'msg-budget-w1',
      roles: BUILTIN_DSH_ROLES,
    });

    const budgetWf = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planBudget).meta_json
    ).workflow;
    assert.equal(budgetWf.peerQaRounds, 1);
    const insertedPeerReply = budgetWf.steps.find((s) => s.kind === 'peer_reply');
    assert.ok(insertedPeerReply, 'expected peer_reply step to be inserted');
    assert.equal(insertedPeerReply.peerQaCount, 1, 'peerReplyStep must initialize peerQaCount = 1');
    // hopsExecuted=7, pendingCount = 9 (1 in_progress peer_reply + 1 todo peer_resume + 7 remaining todo) => 16 (> 12!)
    assert.ok(
      budgetWf.maxSteps >= 16 && budgetWf.maxSteps <= 24,
      `expected maxSteps dynamically expanded to >=16 and <=24, got ${budgetWf.maxSteps}`
    );
  } finally {
    cleanupAgentChatTimers();
    sqliteDb.close();
  }
});

test('Carbon B P1-2 + P0-1 + P1-3: Chinese/@ alias targetRole normalization, reviewer re-target reply_quote_json, and review_pending initial state', async () => {
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb, addAudit: () => {} };
  ensureAgentChatSchema(db);
  const dsh = createMockDispatchDsh();

  try {
    // Part A: Chinese/@ alias in PEER_QUESTION ("@运维专员" -> "operator")
    const batchAlias = 'batch-alias-pqa';
    const planAlias = 'msg-plan-alias';
    seedWorkflowRoom(sqliteDb, {
      roomId: 'room-p1-2-alias',
      batchId: batchAlias,
      planMsgId: planAlias,
      workflow: {
        batchId: batchAlias,
        missionTitle: '别名归一化测试',
        mode: 'dag',
        maxSteps: 8,
        status: 'running',
        originalGoal: '修复反代并由审核员复核',
        currentStepIndex: 0,
        hopsExecuted: 0,
        peerQaRounds: 0,
        revisionRounds: 0,
        steps: [
          {
            stepIndex: 0,
            stepId: 'step-1',
            title: '开发排查代码',
            roles: ['developer'],
            goal: '查代码',
            boundary: '仅开发',
            dependsOn: [],
            status: 'in_progress',
            workerMsgIds: ['msg-dev-1'],
            todoIds: [],
          },
          {
            stepIndex: 1,
            stepId: 'step-2',
            title: '自动审核复核',
            roles: ['reviewer'],
            goal: '复核开发改动',
            boundary: '仅审核',
            dependsOn: ['step-1'],
            status: 'todo',
            workerMsgIds: [],
            todoIds: [],
          },
        ],
      },
      messages: [
        {
          id: 'msg-dev-1',
          roleId: 'developer',
          senderName: '开发员',
          stepId: 'step-1',
          content: '需要确认线上端口。\n[[PEER_QUESTION:{"targetRole":"@运维专员","question":"8080 端口是否正常监听？","resumeAfter":false}]]',
        },
      ],
    });

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-p1-2-alias',
      collabBatchId: batchAlias,
      completedMsgId: 'msg-dev-1',
      roles: BUILTIN_DSH_ROLES,
    });

    const aliasWf = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planAlias).meta_json
    ).workflow;
    const peerStep = aliasWf.steps.find((s) => s.kind === 'peer_reply');
    assert.ok(peerStep, 'expected @运维专员 to resolve to operator and insert peer_reply');
    assert.deepEqual(peerStep.roles, ['operator']);

    // Complete peer_reply so step-2 (reviewer) is dispatched and verify P1-3 initial interaction.type === 'review_pending'
    const peerReplyMsgId = peerStep.workerMsgIds[0];
    assert.ok(peerReplyMsgId);
    sqliteDb
      .prepare("UPDATE agent_chat_messages SET status = 'completed', content = '@开发员 已确认 8080 正常监听。' WHERE id = ?")
      .run(peerReplyMsgId);

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-p1-2-alias',
      collabBatchId: batchAlias,
      completedMsgId: peerReplyMsgId,
      roles: BUILTIN_DSH_ROLES,
    });

    const wfAfterPeer = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planAlias).meta_json
    ).workflow;
    const revStep = wfAfterPeer.steps.find((s) => s.stepId === 'step-2');
    const revMsgId = revStep.workerMsgIds[0];
    assert.ok(revMsgId, 'expected reviewer step-2 worker dispatched');
    const revRowBefore = sqliteDb
      .prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?')
      .get(revMsgId);
    const revMetaBefore = JSON.parse(revRowBefore.meta_json);
    assert.equal(
      revMetaBefore.interaction?.type,
      'review_pending',
      `P1-3: initial reviewer dispatch must have interaction.type='review_pending', got ${revMetaBefore.interaction?.type}`
    );

    // Part B: Reviewer finishes with Chinese alias targetRole "开发员" in [[REVIEW_VERDICT]]
    // Verify P1-2 normalizes "开发员" -> "developer" AND P0-1 updates reply_to_msg_id & reply_quote_json to msg-dev-1!
    sqliteDb
      .prepare(
        "UPDATE agent_chat_messages SET status = 'completed', content = ? WHERE id = ?"
      )
      .run(
        '@开发员 发现缺少空值兜底，请补充。\n[[REVIEW_VERDICT:{"verdict":"changes_requested","summary":"补充空值兜底","targetRole":"@开发员"}]]',
        revMsgId
      );

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-p1-2-alias',
      collabBatchId: batchAlias,
      completedMsgId: revMsgId,
      roles: BUILTIN_DSH_ROLES,
    });

    const revRowAfter = sqliteDb
      .prepare('SELECT reply_to_msg_id, reply_quote_json, meta_json FROM agent_chat_messages WHERE id = ?')
      .get(revMsgId);
    assert.equal(revRowAfter.reply_to_msg_id, 'msg-dev-1', 'P0-1: reviewer reply_to_msg_id must re-target authorMsg');
    const revQuoteAfter = JSON.parse(revRowAfter.reply_quote_json);
    assert.equal(revQuoteAfter?.id, 'msg-dev-1', 'P0-1: reviewer reply_quote_json must match authorMsg');
    assert.equal(revQuoteAfter?.excerpt?.includes('PEER_QUESTION'), false);
    const revMetaAfter = JSON.parse(revRowAfter.meta_json);
    assert.equal(revMetaAfter.interaction?.type, 'review_challenge');

    const wfAfterRev = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planAlias).meta_json
    ).workflow;
    const revisionStep = wfAfterRev.steps.find((s) => s.kind === 'review_revision');
    assert.ok(revisionStep, 'expected review_revision step created for normalized developer');
    assert.deepEqual(revisionStep.roles, ['developer']);
    assert.equal(revisionStep.peerQaCount, 1, 'P1-1: revisionStep must initialize peerQaCount = 1');
  } finally {
    cleanupAgentChatTimers();
    sqliteDb.close();
  }
});

test('Carbon B P1-4: read-only intent suppresses heuristic review_revision and constrains explicit review_revision to read-only report updates', async () => {
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb, addAudit: () => {} };
  ensureAgentChatSchema(db);
  const dsh = createMockDispatchDsh();

  try {
    // Case 1: Heuristic "必须先修改，打回修订" on read-only goal MUST NOT trigger review_revision
    const batchRo1 = 'batch-ro-heur';
    const planRo1 = 'msg-plan-ro-1';
    seedWorkflowRoom(sqliteDb, {
      roomId: 'room-p1-4-ro1',
      batchId: batchRo1,
      planMsgId: planRo1,
      workflow: {
        batchId: batchRo1,
        missionTitle: '集群只读体检',
        mode: 'dag',
        maxSteps: 8,
        status: 'running',
        originalGoal: '请对全集群做只读体检和配置核查，禁止修改任何文件或配置',
        currentStepIndex: 1,
        hopsExecuted: 1,
        revisionRounds: 0,
        skipSynthesis: true,
        steps: [
          {
            stepIndex: 0,
            stepId: 'step-1',
            title: '核查代码与配置',
            roles: ['developer'],
            goal: '只读核查',
            boundary: '只读',
            dependsOn: [],
            status: 'done',
            workerMsgIds: ['msg-ro1-dev'],
            todoIds: [],
          },
          {
            stepIndex: 1,
            stepId: 'step-2',
            title: '审核员复核',
            roles: ['reviewer'],
            goal: '复核报告',
            boundary: '只读',
            dependsOn: ['step-1'],
            status: 'in_progress',
            workerMsgIds: ['msg-ro1-rev'],
            todoIds: [],
          },
        ],
      },
      messages: [
        { id: 'msg-ro1-dev', roleId: 'developer', senderName: '开发员', stepId: 'step-1', content: '已完成只读核查' },
        {
          id: 'msg-ro1-rev',
          roleId: 'reviewer',
          senderName: '自动审核员',
          stepId: 'step-2',
          content: '发现配置存在缺陷，建议上线前必须先修改，打回修订。',
        },
      ],
    });

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-p1-4-ro1',
      collabBatchId: batchRo1,
      completedMsgId: 'msg-ro1-rev',
      roles: BUILTIN_DSH_ROLES,
    });

    const wfRo1 = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planRo1).meta_json
    ).workflow;
    assert.equal(
      wfRo1.steps.some((s) => s.kind === 'review_revision'),
      false,
      'heuristic changes_requested on read-only goal MUST NOT spawn review_revision'
    );
    assert.equal(wfRo1.status, 'completed');

    // Case 2: Explicit [[REVIEW_VERDICT:{"verdict":"changes_requested"}]] on read-only goal -> strictly read-only revisionStep & prompt
    const batchRo2 = 'batch-ro-explicit';
    const planRo2 = 'msg-plan-ro-2';
    seedWorkflowRoom(sqliteDb, {
      roomId: 'room-p1-4-ro2',
      batchId: batchRo2,
      planMsgId: planRo2,
      workflow: {
        batchId: batchRo2,
        missionTitle: '只读审计复核',
        mode: 'dag',
        maxSteps: 8,
        status: 'running',
        originalGoal: '只读排查反代配置，严禁修改任何文件、配置或数据库',
        currentStepIndex: 1,
        hopsExecuted: 1,
        revisionRounds: 0,
        steps: [
          {
            stepIndex: 0,
            stepId: 'step-1',
            title: '开发只读核查',
            roles: ['developer'],
            goal: '只读核查',
            boundary: '只读',
            dependsOn: [],
            status: 'done',
            workerMsgIds: ['msg-ro2-dev'],
            todoIds: [],
          },
          {
            stepIndex: 1,
            stepId: 'step-2',
            title: '审核员复核',
            roles: ['reviewer'],
            goal: '复核报告',
            boundary: '只读',
            dependsOn: ['step-1'],
            status: 'in_progress',
            workerMsgIds: ['msg-ro2-rev'],
            todoIds: [],
          },
        ],
      },
      messages: [
        { id: 'msg-ro2-dev', roleId: 'developer', senderName: '开发员', stepId: 'step-1', content: '已完成只读核查报告' },
        {
          id: 'msg-ro2-rev',
          roleId: 'reviewer',
          senderName: '自动审核员',
          stepId: 'step-2',
          content: '报告漏了 443 端口校验。\n[[REVIEW_VERDICT:{"verdict":"changes_requested","summary":"请补充 443 端口只读核验证据","targetRole":"developer"}]]',
        },
      ],
    });

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-p1-4-ro2',
      collabBatchId: batchRo2,
      completedMsgId: 'msg-ro2-rev',
      roles: BUILTIN_DSH_ROLES,
    });

    const wfRo2 = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planRo2).meta_json
    ).workflow;
    const roRevStep = wfRo2.steps.find((s) => s.kind === 'review_revision');
    assert.ok(roRevStep, 'explicit REVIEW_VERDICT should create read-only review_revision');
    assert.ok(roRevStep.goal.includes('严禁修改任何文件、配置或数据库'), `goal must enforce read-only: ${roRevStep.goal}`);
    assert.ok(roRevStep.boundary.includes('严禁修改任何文件、配置或数据库'), `boundary must enforce read-only: ${roRevStep.boundary}`);

    const roRevisionPrompt = buildSequentialStepWorkerPrompt({
      batchId: batchRo2,
      step: roRevStep,
      stepIndex: roRevStep.stepIndex,
      totalSteps: wfRo2.steps.length,
      originalGoal: wfRo2.originalGoal,
      roleId: 'developer',
      roleName: '开发员',
    });
    assert.ok(roRevisionPrompt.includes('严禁修改任何文件、配置或数据库'));

    const roReviewerPrompt = buildSequentialStepWorkerPrompt({
      batchId: batchRo2,
      step: { title: '复核报告', goal: '只读复核', boundary: '只读' },
      stepIndex: 1,
      totalSteps: 2,
      originalGoal: wfRo2.originalGoal,
      roleId: 'reviewer',
      roleName: '自动审核员',
    });
    assert.ok(roReviewerPrompt.includes('严禁修改任何文件、配置或数据库'));
  } finally {
    cleanupAgentChatTimers();
    sqliteDb.close();
  }
});

function sendJsonHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = JSON.stringify(body);
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders }, (res) => {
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
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('Carbon B P0-2 + P0-1 + P1-5: /stop during Fast Ack aborts planner without resurrection/ghost workers, populates reply_quote_json, and blocks workflow todos', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-carbon-b-p02-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: '',
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port } = await app.start();

  try {
    const loginRes = await sendJsonHttp(port, {
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'admin', password: 'TestPassword123!' },
    });
    assert.equal(loginRes.status, 200);
    const cookie = (Array.isArray(loginRes.headers['set-cookie'])
      ? loginRes.headers['set-cookie']
      : [loginRes.headers['set-cookie']]
    )
      .filter(Boolean)
      .find((c) => c.startsWith('homenet_session='))
      .split(';')[0];

    await sendJsonHttp(port, { method: 'GET', path: '/api/agent-chat/bootstrap', headers: { Cookie: cookie } });

    const chRes = await sendJsonHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: cookie },
      body: {
        name: 'FastAck Stop 回归频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'reviewer'],
      },
    });
    assert.equal(chRes.status, 201);
    const roomId = chRes.json.room.id;

    let plannerStartedResolve;
    const plannerStarted = new Promise((r) => {
      plannerStartedResolve = r;
    });
    let plannerAborted = false;
    let createTaskCalls = 0;

    app.dsh.isLiveReady = () => true;
    app.dsh.isModelGatewayChatReady = () => true;
    app.dsh.fetchModels = async () => ({
      models: [{ id: 'antigravity/gemini-4-neon', gatewayManaged: true, available: true }],
      gatewayModels: [{ modelName: 'antigravity/gemini-4-neon', blocked: false }],
    });
    app.dsh.listGatewayModels = async () => ({
      synced: true,
      models: [{ modelName: 'antigravity/gemini-4-neon', blocked: false }],
    });
    app.dsh.createTask = async () => {
      createTaskCalls += 1;
      return { id: `dsh-ghost-${createTaskCalls}`, status: 'queued' };
    };
    app.dsh.chatCompletionViaGateway = async ({ messages, signal }) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('拆解有序的、互不重叠的明确分工步骤')) {
        plannerStartedResolve();
        await new Promise((resolve, reject) => {
          if (signal?.aborted) {
            plannerAborted = true;
            reject(new Error('aborted'));
            return;
          }
          signal?.addEventListener(
            'abort',
            () => {
              plannerAborted = true;
              reject(new Error('aborted'));
            },
            { once: true }
          );
        });
      }
      return {
        content: JSON.stringify({
          executionTarget: 'dsh_agent',
          confidence: 0.96,
          taskKind: 'debug_ops',
          dispatchMode: 'collab_channel',
          primaryRoleId: 'operator',
          supportRoleIds: ['developer'],
          needsPostReview: false,
          modelTier: 'L3',
          intent: 'debug_ops',
          reason: '多角色协作排障',
        }),
        model: 'antigravity/gemini-4-neon',
      };
    };

    const postPromise = sendJsonHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: cookie },
      body: { content: '请运维和开发联合排查 502 异常' },
    });

    await plannerStarted;

    // Verify Fast Ack row exists with populated reply_quote_json (P0-1)
    const ackRow = app.db.db
      .prepare("SELECT id, status, reply_quote_json FROM agent_chat_messages WHERE room_id = ? AND route_mode = 'steward_plan'")
      .get(roomId);
    assert.ok(ackRow, 'expected Fast Ack steward_plan row');
    assert.equal(ackRow.status, 'running');
    const ackQuote = JSON.parse(ackRow.reply_quote_json);
    assert.ok(ackQuote && ackQuote.excerpt.includes('请运维和开发联合排查'), `P0-1: expected populated reply_quote_json, got ${ackRow.reply_quote_json}`);

    // Seed an open workflow todo in the same room to verify /stop marks workflow todos blocked (P1-5)
    app.db.db
      .prepare(
        `INSERT INTO agent_chat_todos (id, room_id, message_id, title, status, assignee_role_id, assignee_name, sort_order, meta_json, created_at, updated_at)
         VALUES ('todo-open-wf', ?, 'other-msg', '待执行步骤', 'todo', 'developer', '开发员', 0, '{"source":"workflow"}', '2026-12-11T09:00:00.000Z', '2026-12-11T09:00:00.000Z')`
      )
      .run(roomId);

    // Issue /stop while generateCollabWorkPlan is in-flight!
    const stopRes = await sendJsonHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/stop`,
      headers: { Cookie: cookie },
      body: {},
    });
    assert.equal(stopRes.status, 200);
    assert.ok(stopRes.json.cancelledIds.includes(ackRow.id));

    const postRes = await postPromise;
    assert.equal(postRes.status, 201);

    // P0-2 assertions: planner aborted, steward_plan stayed 'cancelled', ZERO ghost workers & ZERO new collab todos
    assert.equal(plannerAborted, true, 'P0-2: /stop must abort in-flight generateCollabWorkPlan AbortController');
    assert.equal(createTaskCalls, 0, 'P0-2: /stop during Fast Ack must NOT dispatch any Wave 1 workers');
    const planAfter = app.db.db
      .prepare('SELECT status FROM agent_chat_messages WHERE id = ?')
      .get(ackRow.id);
    assert.equal(planAfter.status, 'cancelled', 'P0-2: cancelled Fast Ack plan must NEVER resurrect to completed');
    const workerCount = app.db.db
      .prepare("SELECT COUNT(*) AS cnt FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent' AND id != ?")
      .get(roomId, ackRow.id).cnt;
    assert.equal(workerCount, 0, 'P0-2: must create zero ghost worker messages after /stop');

    // P1-5 assertion: unfinished workflow todo in room was marked 'blocked' by /stop
    const todoAfterStop = app.db.db
      .prepare("SELECT status FROM agent_chat_todos WHERE id = 'todo-open-wf'")
      .get();
    assert.equal(todoAfterStop.status, 'blocked', 'P1-5: /stop must mark open workflow todos as blocked');

    // P1-5 assertion: markWorkflowStatusForBatch(cancelled) blocks dependent todo steps in DAG
    const dagPlanId = 'msg-dag-cancel-test';
    const dagBatchId = 'batch-dag-cancel';
    app.db.db
      .prepare(
        `INSERT INTO agent_chat_messages (
           id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
           content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
           dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
           usage_json, meta_json, created_at, updated_at
         ) VALUES (?, ?, 'agent', 'chief', '群管家', 'chief', 1, 'plan', 'completed', '', 'null', 'steward_plan', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, '2026-12-11T09:00:00.000Z', '2026-12-11T09:00:00.000Z')`
      )
      .run(
        dagPlanId,
        roomId,
        JSON.stringify({
          collabBatchId: dagBatchId,
          collabStage: 'plan',
          workflow: {
            batchId: dagBatchId,
            mode: 'dag',
            status: 'running',
            steps: [
              { stepId: 'step-1', status: 'in_progress', dependsOn: [], todoIds: [] },
              { stepId: 'step-2', status: 'todo', dependsOn: ['step-1'], todoIds: [] },
            ],
          },
        })
      );
    markWorkflowStatusForBatch(app.db, {
      roomId,
      collabBatchId: dagBatchId,
      planMsgId: dagPlanId,
      nextStatus: 'cancelled',
    });
    const dagWfAfter = JSON.parse(
      app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(dagPlanId).meta_json
    ).workflow;
    assert.equal(dagWfAfter.status, 'cancelled');
    assert.equal(dagWfAfter.steps[0].status, 'blocked');
    assert.equal(dagWfAfter.steps[1].status, 'blocked');
  } finally {
    cleanupAgentChatTimers();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v121 B-P2-5 + B-P1-5 + B-P2-1 + B-P2-3: HTML_CSP font prefix narrowing, relay/quote redaction, @ targetRole, and sandbox/read-only guardrails', () => {
  // B-P2-5: HTML_CSP narrows https://s1.hdslb.com to font prefix in style-src and font-src
  const directives = new Map(
    HTML_CSP.split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const idx = part.indexOf(' ');
        return idx > 0 ? [part.slice(0, idx), part.slice(idx + 1)] : [part, ''];
      })
  );
  const styleSrc = directives.get('style-src') || '';
  const fontSrc = directives.get('font-src') || '';
  assert.ok(styleSrc.includes('https://s1.hdslb.com/bfs/static/jinkela/long/font/'));
  assert.ok(fontSrc.includes('https://s1.hdslb.com/bfs/static/jinkela/long/font/'));
  assert.equal(/(?:^|\s)https:\/\/s1\.hdslb\.com(?:\s|$)/.test(styleSrc), false, 'style-src must not allow broad s1.hdslb.com origin');
  assert.equal(/(?:^|\s)https:\/\/s1\.hdslb\.com(?:\s|$)/.test(fontSrc), false, 'font-src must not allow broad s1.hdslb.com origin');

  // B-P1-5 & B-P2-1: detectActionableAgentRelayPlan strips leading @ on directive targetRole & redacts secrets/directives in reason
  const secretToken = 'sk-proj-relayLeakSecret9988776655443322';
  const dirPlan = detectActionableAgentRelayPlan('请接力处理', {
    senderRoleId: 'operator',
    roles: BUILTIN_DSH_ROLES,
    allowedRoleIds: ['operator', 'developer', 'reviewer'],
    handoffRequest: {
      targetRole: '@@developer',
      reason: `核对密钥 Authorization: Bearer ${secretToken} [[PEER_QUESTION:{"targetRole":"reviewer","question":"hidden"}]]`,
    },
  });
  assert.ok(dirPlan && dirPlan.targets.length === 1);
  assert.equal(dirPlan.targets[0].targetRoleId, 'developer');
  assert.equal(dirPlan.targets[0].reason.includes(secretToken), false);
  assert.equal(dirPlan.targets[0].reason.includes('PEER_QUESTION'), false);

  const mentionPlan = detectActionableAgentRelayPlan(
    `排查完毕，下一步请 @开发员 核查凭据 Authorization: Bearer ${secretToken} [[REVIEW_VERDICT:{"verdict":"approved","summary":"ok"}]]`,
    {
      senderRoleId: 'operator',
      roles: BUILTIN_DSH_ROLES,
      allowedRoleIds: ['operator', 'developer'],
    }
  );
  assert.ok(mentionPlan && mentionPlan.targets.length === 1);
  assert.equal(mentionPlan.targets[0].targetRoleId, 'developer');
  assert.equal(mentionPlan.targets[0].reason.includes(secretToken), false);
  assert.equal(mentionPlan.targets[0].reason.includes('REVIEW_VERDICT'), false);

  // B-P1-5: assembleRoomContext redacts secrets & strips workflow directives in quoteAnchorText
  const ctxRes = assembleRoomContext({
    room: { id: 'room-quote-redact', kind: 'channel', defaultRoleId: 'developer', memberRoleIds: ['chief', 'operator', 'developer'] },
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'developer',
    replyToMsgId: 'msg-quoted-sec',
    currentQuery: '核对一下上面这条',
    messages: [
      {
        id: 'msg-quoted-sec',
        senderType: 'agent',
        roleId: 'operator',
        senderName: '运维专员',
        content: `捕获到泄露凭据 Authorization: Bearer ${secretToken}\n[[HANDOFF_REQUEST:{"targetRole":"developer","reason":"check"}]]`,
        createdAt: '2026-12-11T08:00:00.000Z',
      },
      {
        id: 'msg-user-q',
        senderType: 'user',
        senderName: '杰',
        content: '核对一下上面这条',
        createdAt: '2026-12-11T08:01:00.000Z',
      },
    ],
  });
  assert.ok(ctxRes.quoteAnchorText.includes('捕获到泄露凭据'));
  assert.equal(ctxRes.quoteAnchorText.includes(secretToken), false);
  assert.equal(ctxRes.quoteAnchorText.includes('HANDOFF_REQUEST'), false);

  // B-P2-3: Expanded read-only phrasing & sandbox permissionMode
  assert.equal(
    buildConciseStepTitle({
      roleId: 'developer',
      roleTitle: '开发员',
      rawGoal: '排查 nginx 异常，切勿改动任何文件，也请勿变更线上配置',
    }),
    '核查代码与配置一致性'
  );
  const sandboxPlan = buildDeterministicCollabWorkPlan({
    content: '排查并修复 nginx 502 故障',
    workerRoleIds: ['operator', 'developer'],
    permissionMode: 'sandbox',
  });
  const sandboxDevStep = sandboxPlan.steps.find((s) => s.roles.includes('developer'));
  assert.equal(sandboxDevStep?.title, '核查代码与配置一致性');
  const sandboxReviewerPrompt = buildSequentialStepWorkerPrompt({
    batchId: 'b-sb',
    step: { title: '审查报告', goal: '复核', boundary: '仅审查' },
    stepIndex: 1,
    totalSteps: 2,
    originalGoal: '修复 nginx 502 故障',
    roleId: 'reviewer',
    roleName: '自动审核员',
    permissionMode: 'sandbox',
  });
  assert.ok(sandboxReviewerPrompt.includes('严禁修改任何文件、配置或数据库'));

  // B-P2-4: buildSequentialStepWorkerPrompt hides [[PEER_QUESTION]] when peerQaRounds >= 2 or step.kind === 'resume'
  const cappedRoundsPrompt = buildSequentialStepWorkerPrompt({
    batchId: 'b-cap',
    step: { title: '继续排查', goal: '排查', boundary: '仅运维', kind: 'planned', peerQaCount: 0 },
    stepIndex: 0,
    totalSteps: 3,
    originalGoal: '排查集群',
    roleId: 'operator',
    roleName: '运维专员',
    peerQaRounds: 2,
  });
  assert.equal(cappedRoundsPrompt.includes('[[PEER_QUESTION:'), false);

  const resumeKindPrompt = buildSequentialStepWorkerPrompt({
    batchId: 'b-res',
    step: { title: '恢复执行', goal: '继续', boundary: '仅运维', kind: 'resume', peerQaCount: 0 },
    stepIndex: 2,
    totalSteps: 3,
    originalGoal: '排查集群',
    roleId: 'operator',
    roleName: '运维专员',
    peerQaRounds: 0,
  });
  assert.equal(resumeKindPrompt.includes('[[PEER_QUESTION:'), false);
});

test('v121 B-P1-1: 8-step workflow breaks past legacy 10-step cap to complete 2 peer Q&A rounds + 1 review revision round', async () => {
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb, addAudit: () => {} };
  ensureAgentChatSchema(db);
  const dsh = createMockDispatchDsh();

  try {
    const roomId = 'room-v121-8step';
    const batchId = 'batch-v121-8step';
    const planMsgId = 'msg-plan-v121-8step';
    const eightSteps = [
      { stepIndex: 0, stepId: 'step-1', title: '步骤1', roles: ['developer'], goal: '开发1', boundary: '仅1', dependsOn: [], status: 'in_progress', workerMsgIds: ['msg-s1'], todoIds: [] },
      { stepIndex: 1, stepId: 'step-2', title: '步骤2', roles: ['operator'], goal: '运维2', boundary: '仅2', dependsOn: ['step-1'], status: 'todo', workerMsgIds: [], todoIds: [] },
      { stepIndex: 2, stepId: 'step-3', title: '步骤3', roles: ['developer'], goal: '开发3', boundary: '仅3', dependsOn: ['step-2'], status: 'todo', workerMsgIds: [], todoIds: [] },
      { stepIndex: 3, stepId: 'step-4', title: '步骤4', roles: ['operator'], goal: '运维4', boundary: '仅4', dependsOn: ['step-3'], status: 'todo', workerMsgIds: [], todoIds: [] },
      { stepIndex: 4, stepId: 'step-5', title: '步骤5', roles: ['developer'], goal: '开发5', boundary: '仅5', dependsOn: ['step-4'], status: 'todo', workerMsgIds: [], todoIds: [] },
      { stepIndex: 5, stepId: 'step-6', title: '步骤6', roles: ['operator'], goal: '运维6', boundary: '仅6', dependsOn: ['step-5'], status: 'todo', workerMsgIds: [], todoIds: [] },
      { stepIndex: 6, stepId: 'step-7', title: '步骤7', roles: ['developer'], goal: '开发7', boundary: '仅7', dependsOn: ['step-6'], status: 'todo', workerMsgIds: [], todoIds: [] },
      { stepIndex: 7, stepId: 'step-8', title: '步骤8审查', roles: ['reviewer'], goal: '审查交付', boundary: '仅审查', dependsOn: ['step-7'], status: 'todo', workerMsgIds: [], todoIds: [] },
    ];
    seedWorkflowRoom(sqliteDb, {
      roomId,
      batchId,
      planMsgId,
      workflow: {
        batchId,
        missionTitle: '8步全链协同验证',
        mode: 'dag',
        maxSteps: 8,
        status: 'running',
        originalGoal: '完成 8 步服务改造与代码审查',
        currentStepIndex: 0,
        hopsExecuted: 0,
        peerQaRounds: 0,
        revisionRounds: 0,
        skipSynthesis: true,
        steps: eightSteps,
      },
      messages: [
        {
          id: 'msg-s1',
          roleId: 'developer',
          senderName: '开发员',
          stepId: 'step-1',
          content: '需要确认端口。\n[[PEER_QUESTION:{"targetRole":"operator","question":"请确认当前 8080 监听状态"}]]',
        },
      ],
    });

    const readWf = () =>
      JSON.parse(sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json).workflow;

    const completeCurrentInProgress = async (overrideContent = '') => {
      const wf = readWf();
      const activeStep = wf.steps.find((s) => s.status === 'in_progress');
      assert.ok(activeStep, 'expected an in_progress step');
      const workerId = activeStep.workerMsgIds?.[activeStep.workerMsgIds.length - 1];
      assert.ok(workerId, `expected workerMsgId on ${activeStep.stepId}`);
      sqliteDb
        .prepare("UPDATE agent_chat_messages SET status = 'completed', content = ? WHERE id = ?")
        .run(overrideContent || `已完成 ${activeStep.stepId}`, workerId);
      await advanceSequentialWorkflow({
        db,
        dsh,
        roomId,
        collabBatchId: batchId,
        completedMsgId: workerId,
        roles: BUILTIN_DSH_ROLES,
      });
      return readWf();
    };

    // Round 1 Peer Q&A on step-1 (8 -> 10 steps)
    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId,
      collabBatchId: batchId,
      completedMsgId: 'msg-s1',
      roles: BUILTIN_DSH_ROLES,
    });
    let wf = readWf();
    assert.equal(wf.peerQaRounds, 1);
    assert.equal(wf.steps.length, 10);
    assert.ok(wf.steps.some((s) => s.kind === 'peer_reply'));
    assert.ok(wf.steps.some((s) => s.kind === 'peer_resume'));

    // Finish peer_reply #1 -> peer_resume #1 -> launches step-2
    wf = await completeCurrentInProgress('8080 正常监听');
    wf = await completeCurrentInProgress('已结合答复完成 step-1');
    assert.equal(wf.steps.find((s) => s.stepId === 'step-2')?.status, 'in_progress');

    // Round 2 Peer Q&A on step-2 (10 -> 12 steps, breaking legacy steps.length < 10 cap!)
    wf = await completeCurrentInProgress(
      '需要开发确认配置路径。\n[[PEER_QUESTION:{"targetRole":"developer","question":"请核对 nginx.conf 路径"}]]'
    );
    assert.equal(wf.peerQaRounds, 2, 'must allow 2nd peer Q&A round even when steps.length >= 10');
    assert.equal(wf.steps.length, 12, `expected 12 steps after 2nd peer Q&A, got ${wf.steps.length}`);
    assert.ok(wf.maxSteps >= 12);

    // Finish peer_reply #2 -> peer_resume #2 -> steps 3..7
    wf = await completeCurrentInProgress('路径为 /etc/nginx/conf.d/app.conf');
    wf = await completeCurrentInProgress('已完成 step-2');
    for (const sid of ['step-3', 'step-4', 'step-5', 'step-6', 'step-7']) {
      assert.equal(wf.steps.find((s) => s.stepId === sid)?.status, 'in_progress', `expected ${sid} in_progress`);
      wf = await completeCurrentInProgress(`已完成 ${sid}`);
    }

    // Step 8 (reviewer) triggers Review Revision (12 -> 13 steps, breaking legacy steps.length < 10 cap!)
    assert.equal(wf.steps.find((s) => s.stepId === 'step-8')?.status, 'in_progress');
    wf = await completeCurrentInProgress(
      '发现缺少健康检查超时配置。\n[[REVIEW_VERDICT:{"verdict":"changes_requested","summary":"请补充 healthcheck timeout","targetRole":"developer"}]]'
    );
    assert.equal(wf.revisionRounds, 1, 'must allow review_revision round even when steps.length >= 12');
    assert.equal(wf.steps.length, 13, `expected 13 steps after review_revision, got ${wf.steps.length}`);
    const revStep = wf.steps.find((s) => s.kind === 'review_revision');
    assert.ok(revStep && revStep.status === 'in_progress');

    // Finish revision -> workflow completes cleanly!
    wf = await completeCurrentInProgress('已补充 healthcheck timeout 并验证通过');
    assert.equal(wf.status, 'completed', `expected workflow completed, got ${wf.status}`);
  } finally {
    cleanupAgentChatTimers();
    sqliteDb.close();
  }
});

test('v121 B-P2-2 + B-P1-2: positive review inference ("无高危阻断，审查通过") and tagless review_pending convergence (regular + redline-paused sibling)', async () => {
  // B-P2-2: Positive inference with negated risk/failure phrases
  const pos1 = inferReviewVerdictFromText('逐项核验完成，无高危阻断，审查通过。');
  assert.equal(pos1?.verdict, 'approved');
  assert.equal(pos1?.autoTriggerRevision, false);

  const pos2 = inferReviewVerdictFromText('未发现高危阻断，无不通过项，不需要打回修订，评审通过。');
  assert.equal(pos2?.verdict, 'approved');
  assert.equal(pos2?.autoTriggerRevision, false);

  const pos3 = inferReviewVerdictFromText('零高危阻断，不要必须先修改，审核通过。');
  assert.equal(pos3?.verdict, 'approved');

  const neg1 = inferReviewVerdictFromText('发现高危阻断漏洞，不通过，禁止放行。');
  assert.equal(neg1?.verdict, 'blocked');

  // B-P1-2: Tagless reviewer completion converges review_pending (both regular and paused-sibling branches)
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb, addAudit: () => {} };
  ensureAgentChatSchema(db);
  const dsh = createMockDispatchDsh();

  try {
    // 1) Regular branch: completed reviewer with review_pending and no directive/verdict cue
    const batchReg = 'batch-v121-tagless-reg';
    const planReg = 'msg-plan-v121-tagless-reg';
    seedWorkflowRoom(sqliteDb, {
      roomId: 'room-v121-tagless-reg',
      batchId: batchReg,
      planMsgId: planReg,
      workflow: {
        batchId: batchReg,
        missionTitle: '无 tag 审查收敛测试',
        mode: 'dag',
        maxSteps: 8,
        status: 'running',
        originalGoal: '核查网关配置',
        currentStepIndex: 1,
        hopsExecuted: 1,
        skipSynthesis: true,
        steps: [
          { stepIndex: 0, stepId: 'step-1', title: '开发核查', roles: ['developer'], goal: '核查', boundary: '仅开发', dependsOn: [], status: 'done', workerMsgIds: ['msg-reg-dev'], todoIds: [] },
          { stepIndex: 1, stepId: 'step-2', title: '安全审查', roles: ['reviewer'], goal: '审查', boundary: '仅审查', dependsOn: ['step-1'], status: 'in_progress', workerMsgIds: ['msg-reg-rev'], todoIds: [] },
        ],
      },
      messages: [
        { id: 'msg-reg-dev', roleId: 'developer', senderName: '开发员', stepId: 'step-1', content: '已完成配置核查' },
        {
          id: 'msg-reg-rev',
          roleId: 'reviewer',
          senderName: '自动审核员',
          stepId: 'step-2',
          content: '已逐行对照上游开发员提供的 Nginx 与上游端口清单，整理完毕可供汇总参考。',
          meta: {
            interaction: {
              type: 'review_pending',
              fromRoleId: 'reviewer',
              toRoleIds: ['developer'],
              replyToMsgId: 'msg-reg-dev',
              replyToRoleId: 'developer',
              replyToRoleName: '开发员',
              verdict: '',
              relationLabel: '审查 开发员',
            },
          },
        },
      ],
    });

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-v121-tagless-reg',
      collabBatchId: batchReg,
      completedMsgId: 'msg-reg-rev',
      roles: BUILTIN_DSH_ROLES,
    });
    const regRevMeta = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get('msg-reg-rev').meta_json
    );
    assert.notEqual(regRevMeta.interaction?.type, 'review_pending', 'completed tagless reviewer must not remain review_pending');
    assert.equal(regRevMeta.interaction?.type, 'handoff');
    assert.equal(regRevMeta.interaction?.relationLabel, '已完成审查');

    // 2) Redline-paused sibling branch: workflow is awaiting_user_approval while parallel reviewer finishes tagless
    const batchPaused = 'batch-v121-tagless-paused';
    const planPaused = 'msg-plan-v121-tagless-paused';
    seedWorkflowRoom(sqliteDb, {
      roomId: 'room-v121-tagless-paused',
      batchId: batchPaused,
      planMsgId: planPaused,
      workflow: {
        batchId: batchPaused,
        missionTitle: '暂停期并行审查收敛测试',
        mode: 'dag',
        maxSteps: 8,
        status: 'awaiting_user_approval',
        originalGoal: '并发检查与高危审批',
        currentStepIndex: 0,
        hopsExecuted: 1,
        skipSynthesis: true,
        pendingApproval: { stepId: 'step-1', roleId: 'guardian', risk: '高危操作确认' },
        steps: [
          { stepIndex: 0, stepId: 'step-1', title: '红线步骤', roles: ['guardian'], goal: '审批', boundary: '仅守卫', dependsOn: [], status: 'blocked', workerMsgIds: ['msg-p-guard'], todoIds: [] },
          { stepIndex: 1, stepId: 'step-2', title: '并行审查', roles: ['reviewer'], goal: '并行审查', boundary: '仅审查', dependsOn: [], status: 'in_progress', workerMsgIds: ['msg-p-rev'], todoIds: [] },
        ],
      },
      messages: [
        { id: 'msg-p-guard', roleId: 'guardian', senderName: '安全守卫', stepId: 'step-1', content: '触发红线确认' },
        {
          id: 'msg-p-rev',
          roleId: 'reviewer',
          senderName: '自动审核员',
          stepId: 'step-2',
          content: '已完成并行维度的日志与配置核对，整理好观察结果待后续合流。',
          meta: {
            interaction: {
              type: 'review_pending',
              fromRoleId: 'reviewer',
              toRoleIds: ['chief'],
              replyToMsgId: planPaused,
              replyToRoleId: 'chief',
              replyToRoleName: '群管家',
              verdict: '',
              relationLabel: '安全与质量审查',
            },
          },
        },
      ],
    });

    await advanceSequentialWorkflow({
      db,
      dsh,
      roomId: 'room-v121-tagless-paused',
      collabBatchId: batchPaused,
      completedMsgId: 'msg-p-rev',
      roles: BUILTIN_DSH_ROLES,
    });
    const pausedRevMeta = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get('msg-p-rev').meta_json
    );
    assert.notEqual(pausedRevMeta.interaction?.type, 'review_pending', 'paused-sibling tagless reviewer must converge away from review_pending');
    assert.equal(pausedRevMeta.interaction?.type, 'report');
    assert.equal(pausedRevMeta.interaction?.relationLabel, '已完成审查');
  } finally {
    cleanupAgentChatTimers();
    sqliteDb.close();
  }
});

test('v121 B-P0-1: /stop while createTask is in-flight AFTER steward_plan persisted cancels workflow, cancels late DSH task, and prevents ghost worker or CAS resurrection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-v121-bp01-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: '',
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port } = await app.start();

  try {
    const loginRes = await sendJsonHttp(port, {
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'admin', password: 'TestPassword123!' },
    });
    assert.equal(loginRes.status, 200);
    const cookie = (Array.isArray(loginRes.headers['set-cookie'])
      ? loginRes.headers['set-cookie']
      : [loginRes.headers['set-cookie']]
    )
      .filter(Boolean)
      .find((c) => c.startsWith('homenet_session='))
      .split(';')[0];

    await sendJsonHttp(port, { method: 'GET', path: '/api/agent-chat/bootstrap', headers: { Cookie: cookie } });

    const chRes = await sendJsonHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: cookie },
      body: {
        name: 'v121 createTask Stop 竞态回归频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer'],
      },
    });
    assert.equal(chRes.status, 201);
    const roomId = chRes.json.room.id;

    let createTaskEnteredResolve;
    const createTaskEntered = new Promise((r) => {
      createTaskEnteredResolve = r;
    });
    let releaseCreateTask;
    const createTaskGate = new Promise((r) => {
      releaseCreateTask = r;
    });
    const cancelledRemoteTaskIds = [];

    app.dsh.isLiveReady = () => true;
    app.dsh.isModelGatewayChatReady = () => true;
    app.dsh.fetchModels = async () => ({
      models: [{ id: 'antigravity/gemini-4-neon', gatewayManaged: true, available: true }],
      gatewayModels: [{ modelName: 'antigravity/gemini-4-neon', blocked: false }],
    });
    app.dsh.listGatewayModels = async () => ({
      synced: true,
      models: [{ modelName: 'antigravity/gemini-4-neon', blocked: false }],
    });
    app.dsh.createTask = async () => {
      createTaskEnteredResolve();
      await createTaskGate;
      return { id: 'dsh-late-ghost-task-1', status: 'queued' };
    };
    app.dsh.cancelTask = async (taskId) => {
      cancelledRemoteTaskIds.push(taskId);
      return { ok: true };
    };
    app.dsh.chatCompletionViaGateway = async ({ messages }) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('拆解有序的、互不重叠的明确分工步骤')) {
        return {
          content: JSON.stringify({
            missionTitle: '联合排查 502 异常',
            steps: [
              { stepId: 'step-1', title: '排查容器与反代', roleId: 'operator', goal: '查容器与反代', boundary: '仅运维', dependsOn: [] },
              { stepId: 'step-2', title: '核查源码路由', roleId: 'developer', goal: '核查源码', boundary: '仅开发', dependsOn: ['step-1'] },
            ],
          }),
          model: 'antigravity/gemini-4-neon',
        };
      }
      return {
        content: JSON.stringify({
          executionTarget: 'dsh_agent',
          confidence: 0.96,
          taskKind: 'debug_ops',
          dispatchMode: 'collab_channel',
          primaryRoleId: 'operator',
          supportRoleIds: ['developer'],
          needsPostReview: false,
          modelTier: 'L3',
          intent: 'debug_ops',
          reason: '多角色联合排障',
        }),
        model: 'antigravity/gemini-4-neon',
      };
    };

    const postPromise = sendJsonHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: { Cookie: cookie },
      body: { content: '请运维和开发联合排查 502 异常' },
    });

    // Wait until steward_plan has ALREADY persisted as completed (workflow.status=running) and Wave 1 createTask is in-flight!
    await createTaskEntered;

    const planBeforeStop = app.db.db
      .prepare("SELECT id, status, meta_json FROM agent_chat_messages WHERE room_id = ? AND route_mode = 'steward_plan'")
      .get(roomId);
    assert.ok(planBeforeStop, 'expected persisted steward_plan before /stop');
    assert.equal(planBeforeStop.status, 'completed', 'steward_plan must already be completed (so activeRows is empty)');
    assert.equal(JSON.parse(planBeforeStop.meta_json).workflow?.status, 'running');

    // Issue /stop when activeRows is EMPTY (plan already completed, worker not inserted yet)
    const stopRes = await sendJsonHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/stop`,
      headers: { Cookie: cookie },
      body: {},
    });
    assert.equal(stopRes.status, 200);

    const planRightAfterStop = app.db.db
      .prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?')
      .get(planBeforeStop.id);
    assert.equal(
      JSON.parse(planRightAfterStop.meta_json).workflow?.status,
      'cancelled',
      'B-P0-1: /stop with empty activeRows must still cancel running steward_plan workflow'
    );

    // Release in-flight createTask and let POST finish
    releaseCreateTask();
    const postRes = await postPromise;
    assert.equal(postRes.status, 201);

    // Verify remote ghost task was immediately cancelled, zero ghost worker inserted, zero resurrection!
    assert.ok(
      cancelledRemoteTaskIds.includes('dsh-late-ghost-task-1'),
      `B-P0-1: expected late DSH task to be cancelled, got ${JSON.stringify(cancelledRemoteTaskIds)}`
    );
    const ghostWorkers = app.db.db
      .prepare("SELECT id, status FROM agent_chat_messages WHERE room_id = ? AND sender_type = 'agent' AND id != ?")
      .all(roomId, planBeforeStop.id);
    assert.equal(ghostWorkers.length, 0, `B-P0-1: expected 0 ghost workers after /stop, got ${JSON.stringify(ghostWorkers)}`);

    const planFinal = app.db.db
      .prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?')
      .get(planBeforeStop.id);
    assert.equal(
      JSON.parse(planFinal.meta_json).workflow?.status,
      'cancelled',
      'B-P0-1: CAS update must NEVER resurrect cancelled workflow back to running'
    );

    const activeTodos = app.db.db
      .prepare("SELECT id, status FROM agent_chat_todos WHERE room_id = ? AND status IN ('todo', 'in_progress')")
      .all(roomId);
    assert.equal(activeTodos.length, 0, `B-P0-1: expected 0 active todos after /stop, got ${JSON.stringify(activeTodos)}`);
  } finally {
    cleanupAgentChatTimers();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Vault Workflow: parseAndStripWorkflowDirectives parses & strips [[SECRET_REQUEST:...]] with redaction and zero plaintext fields', () => {
  const leakedToken = 'sk-proj-secretReasonLeak9876543210abcdef';
  const raw = [
    '密钥库中暂未配置 Cloudflare Token，已向你发起一次性安全输入卡。',
    `[[SECRET_REQUEST:{"secretKey":"vault://cloudflare_api_token","label":"Cloudflare API Token ${leakedToken}","category":"token","targetHost":"api.cloudflare.com","reason":"查询 DNS 记录 Authorization: Bearer ${leakedToken}","riskLevel":"low","value":"must-never-be-kept"}]]`,
  ].join('\n');

  const parsed = parseAndStripWorkflowDirectives(raw);
  assert.equal(parsed.cleanedText.includes('SECRET_REQUEST'), false, 'directive tag must be stripped from visible text');
  assert.ok(parsed.cleanedText.includes('一次性安全输入卡'));
  assert.ok(parsed.secretRequest, 'expected secretRequest parsed');
  assert.equal(parsed.secretRequest.secretKey, 'cloudflare_api_token', 'vault:// prefix must be normalized');
  assert.equal(parsed.secretRequest.mode, 'create', 'default mode must be create');
  assert.equal(parsed.secretRequest.category, 'token');
  assert.equal(parsed.secretRequest.targetHost, 'api.cloudflare.com');
  assert.equal(parsed.secretRequest.riskLevel, 'low');
  assert.equal(parsed.secretRequest.reason.includes(leakedToken), false, 'reason must be redacted');
  assert.equal(parsed.secretRequest.label.includes(leakedToken), false, 'label must be redacted');
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.secretRequest, 'value'), false, 'must NEVER retain plaintext value field');

  // Optional mode normalization: update | refresh | rotate -> 'update', unknown -> 'create'
  const updateParsed = parseAndStripWorkflowDirectives(
    '原凭据鉴权失败。\n[[SECRET_REQUEST:{"secretKey":"cf_token","mode":"update","label":"CF Token","reason":"401 鉴权失败，请更新或删除"}]]'
  );
  assert.equal(updateParsed.secretRequest?.mode, 'update');
  const rotateParsed = parseAndStripWorkflowDirectives(
    '[[SECRET_REQUEST:{"secretKey":"cf_token","mode":"rotate","label":"CF Token"}]]'
  );
  assert.equal(rotateParsed.secretRequest?.mode, 'update');
  const refreshParsed = parseAndStripWorkflowDirectives(
    '[[SECRET_REQUEST:{"secretKey":"cf_token","mode":"refresh","label":"CF Token"}]]'
  );
  assert.equal(refreshParsed.secretRequest?.mode, 'update');
});

test('Vault Workflow: detectSensitiveCredentialIntent, deterministic reviewer->guardian routing, and vault key-name index injection', () => {
  // Positive credential intents
  assert.equal(detectSensitiveCredentialIntent('帮我用阿里云 AK/SK 查询一下域名解析记录'), true);
  assert.equal(detectSensitiveCredentialIntent('请用 Cloudflare API Token 查一下 DNS 记录'), true);
  assert.equal(detectSensitiveCredentialIntent('帮我配置一下 GitHub PAT 令牌'), true);
  assert.equal(detectSensitiveCredentialIntent('帮我登录 Unraid 检查磁盘，需要录入密码'), true);
  assert.equal(detectSensitiveCredentialIntent('录入 TMDB API Key 到密钥库'), true);
  assert.equal(detectSensitiveCredentialIntent('配置 Telegram Bot Token 推送告警'), true);
  assert.equal(detectSensitiveCredentialIntent('用 SSH 私钥登录 12 号机查配置'), true);
  assert.equal(detectSensitiveCredentialIntent('检查 vault://cf_api_token 凭据是否可用'), true);
  assert.equal(detectSensitiveCredentialIntent('帮我补录一个接口 Cookie 鉴权'), true);

  // Negative cases: casual chitchat, normal infra checks, LLM context token budgets
  assert.equal(detectSensitiveCredentialIntent('你好'), false);
  assert.equal(detectSensitiveCredentialIntent('早安，今天天气怎么样'), false);
  assert.equal(detectSensitiveCredentialIntent('帮我看看 PVE 集群 CPU 和内存水位'), false);
  assert.equal(detectSensitiveCredentialIntent('统计一下最近 7 天模型 token 消耗和预算'), false);
  assert.equal(detectSensitiveCredentialIntent('把上下文 token 预算调到 16000'), false);
  assert.equal(detectSensitiveCredentialIntent('排查一下 OpenLucky 反代 502 报错'), false);
  assert.equal(detectSensitiveCredentialIntent('查看 GitHub Actions 最近一次构建状态'), false);
  assert.equal(detectSensitiveCredentialIntent('检查 Unraid 容器运行状态'), false);

  // Deterministic plan enforces reviewer -> guardian -> execution role order for sensitive tasks
  const roleById = new Map(BUILTIN_DSH_ROLES.map((r) => [r.id, r]));
  const plan = buildDeterministicCollabWorkPlan({
    content: '帮我用 Cloudflare API Token 查询并核对域名 DNS 解析记录',
    workerRoleIds: ['operator'],
    roleById,
  });
  assert.equal(plan.steps.length, 3);
  assert.deepEqual(plan.steps[0].roles, ['reviewer']);
  assert.deepEqual(plan.steps[1].roles, ['guardian']);
  assert.deepEqual(plan.steps[2].roles, ['operator']);
  assert.deepEqual(plan.steps[1].dependsOn, ['step-1']);
  assert.deepEqual(plan.steps[2].dependsOn, ['step-2']);
  assert.ok(plan.steps[1].goal.includes('vault_list_keys'));
  assert.ok(plan.steps[1].goal.includes('SECRET_REQUEST'));

  // Vault key index caps at 20 keys and NEVER leaks plaintext values
  const fakeVault = {
    listSecrets: () =>
      Array.from({ length: 25 }, (_, i) => ({
        keyName: `key_${i + 1}`,
        label: `密钥 ${i + 1}`,
        category: 'api_key',
        targetHost: 'example.com',
        description: '',
        maskedPreview: '****',
        secretValue: `SHOULD_NEVER_APPEAR_${i + 1}`,
      })),
  };
  const indexLine = buildVaultKeyIndexLine(fakeVault);
  assert.ok(indexLine.includes('vault://key_1(密钥 1)'));
  assert.ok(indexLine.includes('vault://key_20(密钥 20)'));
  assert.equal(indexLine.includes('vault://key_21'), false, 'must cap key index at 20 items');
  assert.equal(indexLine.includes('SHOULD_NEVER_APPEAR'), false, 'must NEVER leak plaintext');

  // assembleRoomContext injects iron law + 1-line key index for guardian & chief
  const ctxGuardian = assembleRoomContext({
    room: { id: 'room-v', name: '安全室', kind: 'channel', defaultRoleId: 'chief', memberRoleIds: ['chief', 'guardian', 'reviewer', 'operator'] },
    messages: [],
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'guardian',
    currentQuery: '帮我查一下 Cloudflare API Token 配置',
    vault: fakeVault,
  });
  assert.ok(ctxGuardian.promptContext.includes('敏感凭据安全协作铁律'));
  assert.ok(ctxGuardian.promptContext.includes('失效凭据更新与删除提醒'));
  assert.ok(ctxGuardian.promptContext.includes('"mode":"update"'));
  assert.ok(ctxGuardian.promptContext.includes('vault://key_1(密钥 1)'));
  assert.equal(ctxGuardian.promptContext.includes('SHOULD_NEVER_APPEAR'), false);
});

test('Vault Workflow: guardian [[SECRET_REQUEST]] pauses workflow as awaiting_secret_input, fulfilled resumes running with zero plaintext, and GET /messages exposes pendingSecretRequests', async () => {
  const sqliteDb = new DatabaseSync(':memory:');
  const db = { db: sqliteDb, addAudit: () => {} };
  ensureAgentChatSchema(db);

  const dispatchedPrompts = [];
  let taskSeq = 0;
  const dsh = {
    config: { demoMode: false },
    isLiveReady: () => true,
    isModelGatewayChatReady: () => false,
    fetchRoles: async () => BUILTIN_DSH_ROLES,
    fetchModels: async () => ({ models: [] }),
    resolveAcpModel: async () => 'antigravity/gemini-4-neon',
    createTask: async (spec) => {
      dispatchedPrompts.push(String(spec?.prompt || ''));
      return { id: `dsh-vault-mock-${++taskSeq}`, status: 'queued' };
    },
    getTask: async (id) => ({ id, status: 'running' }),
    getTaskEvents: async () => [],
  };

  // Mock Vault adhering strictly to Subagent A contract
  const secretRequests = [];
  const storedSecrets = new Map();
  const resolvedListeners = [];
  const mockVault = {
    getSecretMeta: (keyName) => {
      const s = storedSecrets.get(String(keyName || '').trim());
      if (!s) return null;
      return {
        keyName: s.keyName,
        label: s.label,
        category: s.category,
        targetHost: s.targetHost,
        description: s.description,
        maskedPreview: s.maskedPreview,
      };
    },
    listSecrets: () =>
      [...storedSecrets.values()].map((s) => ({
        keyName: s.keyName,
        label: s.label,
        category: s.category,
        targetHost: s.targetHost,
        description: s.description,
        maskedPreview: '****9999',
      })),
    createSecretRequest: (params) => {
      const reqObj = {
        id: `sreq-${secretRequests.length + 1}`,
        roomId: params.roomId,
        batchId: params.batchId || '',
        stepId: params.stepId || '',
        planMsgId: params.planMsgId || '',
        promptMsgId: params.promptMsgId || '',
        secretKey: params.secretKey,
        mode: params.mode || 'create',
        label: params.label,
        category: params.category,
        targetHost: params.targetHost,
        reason: params.reason,
        requestedByRole: params.requestedByRole,
        riskLevel: params.riskLevel,
        status: 'pending',
        createdAt: '2026-12-12T06:00:00.000Z',
      };
      secretRequests.push(reqObj);
      return reqObj;
    },
    listSecretRequests: ({ roomId = '', status = '' } = {}) =>
      secretRequests.filter(
        (r) => (!roomId || r.roomId === roomId) && (!status || r.status === status)
      ),
    onResolved: (listener) => {
      resolvedListeners.push(listener);
    },
    async simulateFulfill(reqId, plaintextValue) {
      const reqObj = secretRequests.find((r) => r.id === reqId);
      assert.ok(reqObj, `request ${reqId} must exist`);
      reqObj.status = 'fulfilled';
      // Encrypted in vault; plaintext NEVER enters payload
      const meta = {
        keyName: reqObj.secretKey,
        label: reqObj.label,
        category: reqObj.category,
        targetHost: reqObj.targetHost,
        description: reqObj.reason,
        maskedPreview: `****${String(plaintextValue).slice(-4)}`,
      };
      storedSecrets.set(reqObj.secretKey, { ...meta, _encryptedCipher: `enc:${plaintextValue.length}` });
      for (const fn of resolvedListeners) {
        await fn({ action: 'fulfilled', request: { ...reqObj }, secretMeta: meta });
      }
    },
    async simulateCancel(reqId) {
      const reqObj = secretRequests.find((r) => r.id === reqId);
      assert.ok(reqObj, `request ${reqId} must exist`);
      reqObj.status = 'cancelled';
      for (const fn of resolvedListeners) {
        await fn({ action: 'cancelled', request: { ...reqObj }, secretMeta: null });
      }
    },
  };

  try {
    // Idempotent binding: calling bindVaultToAgentChat twice registers onResolved strictly ONCE
    bindVaultToAgentChat({ db, dsh, vault: mockVault });
    bindVaultToAgentChat({ db, dsh, vault: mockVault });
    assert.equal(resolvedListeners.length, 1, 'vault.onResolved listener must be registered idempotently ONCE');

    const roomId = 'room-vault-wf-1';
    const batchId = 'batch-vault-wf-1';
    const planMsgId = 'msg-plan-vault-1';
    const guardianMsgId = 'msg-guardian-req-1';

    seedWorkflowRoom(sqliteDb, {
      roomId,
      batchId,
      planMsgId,
      workflow: {
        batchId,
        missionTitle: 'Cloudflare DNS 凭据核查',
        mode: 'dag',
        maxSteps: 8,
        status: 'running',
        originalGoal: '用 Cloudflare API Token 查询域名 DNS 解析记录',
        currentStepIndex: 1,
        hopsExecuted: 1,
        peerQaRounds: 0,
        revisionRounds: 0,
        steps: [
          {
            stepIndex: 0,
            stepId: 'step-1',
            title: '敏感凭据风险判定',
            roles: ['reviewer'],
            goal: '判定风险等级',
            boundary: '仅审核',
            dependsOn: [],
            status: 'done',
            handoffSummary: '低危只读查询，放行交由安全守卫凭据托管。',
            workerMsgIds: ['msg-reviewer-ok-1'],
            todoIds: [],
          },
          {
            stepIndex: 1,
            stepId: 'step-2',
            title: '安全守卫凭据托管核验',
            roles: ['guardian'],
            goal: '核对密钥库并采集缺失凭据',
            boundary: '仅安全守卫',
            dependsOn: ['step-1'],
            status: 'in_progress',
            workerMsgIds: [guardianMsgId],
            todoIds: [],
          },
          {
            stepIndex: 2,
            stepId: 'step-3',
            title: '查询 DNS 解析记录',
            roles: ['operator'],
            goal: '使用 vault://cloudflare_api_token 查询 DNS 记录',
            boundary: '仅运维',
            dependsOn: ['step-2'],
            status: 'todo',
            workerMsgIds: [],
            todoIds: [],
          },
        ],
      },
      messages: [
        {
          id: 'msg-reviewer-ok-1',
          roleId: 'reviewer',
          senderName: '自动审核员',
          stepId: 'step-1',
          content: '该操作属低危只读 DNS 查询，准予放行交由安全守卫托管凭据。',
        },
        {
          id: guardianMsgId,
          roleId: 'guardian',
          senderName: '安全守卫',
          stepId: 'step-2',
          content:
            '经核对密钥库暂未录入 Cloudflare API Token，请在下方安全卡片输入，提交后我将加密入库并自动续跑。\n[[SECRET_REQUEST:{"secretKey":"cloudflare_api_token","label":"Cloudflare API Token","category":"token","targetHost":"cloudflare.com","reason":"查询 DNS 解析记录","riskLevel":"low"}]]',
        },
      ],
    });

    // Step A: advanceSequentialWorkflow processes guardian's [[SECRET_REQUEST:...]] -> pauses workflow!
    const createdReqId = await advanceSequentialWorkflow({
      db,
      dsh,
      vault: mockVault,
      roomId,
      collabBatchId: batchId,
      completedMsgId: guardianMsgId,
      roles: BUILTIN_DSH_ROLES,
    });
    assert.equal(createdReqId, 'sreq-1');
    assert.equal(secretRequests.length, 1);
    assert.equal(secretRequests[0].secretKey, 'cloudflare_api_token');
    assert.equal(secretRequests[0].promptMsgId, guardianMsgId);
    assert.equal(secretRequests[0].planMsgId, planMsgId);
    assert.equal(dispatchedPrompts.length, 0, 'downstream operator step MUST NOT run while awaiting_secret_input');

    const planWhilePaused = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    ).workflow;
    assert.equal(planWhilePaused.status, 'awaiting_secret_input');
    assert.equal(planWhilePaused.pendingSecretRequest?.requestId, 'sreq-1');
    assert.equal(planWhilePaused.steps[1].secretRequest?.status, 'pending');
    assert.equal(planWhilePaused.steps[2].status, 'todo');

    const guardianRowPaused = sqliteDb
      .prepare('SELECT content, meta_json FROM agent_chat_messages WHERE id = ?')
      .get(guardianMsgId);
    assert.equal(guardianRowPaused.content.includes('SECRET_REQUEST'), false, 'raw directive must be stripped');
    const guardianMetaPaused = JSON.parse(guardianRowPaused.meta_json);
    assert.equal(guardianMetaPaused.secretRequest?.id, 'sreq-1');
    assert.equal(guardianMetaPaused.secretRequest?.status, 'pending');

    // Step B: GET /api/agent-chat/rooms/:id/messages exposes pendingSecretRequests for page refresh recovery
    let capturedStatus = 0;
    let capturedBody = '';
    const mockRes = {
      writeHead(code) {
        capturedStatus = code;
      },
      end(chunk) {
        capturedBody = String(chunk || '');
      },
    };
    const handled = await handleAgentChatRoutes({
      req: { method: 'GET', headers: {} },
      res: mockRes,
      url: new URL(`http://localhost/api/agent-chat/rooms/${roomId}/messages`),
      pathname: `/api/agent-chat/rooms/${roomId}/messages`,
      db,
      dsh,
      user: { username: 'admin' },
      vault: mockVault,
    });
    assert.equal(handled, true);
    assert.equal(capturedStatus, 200);
    const msgsResp = JSON.parse(capturedBody);
    assert.equal(Array.isArray(msgsResp.pendingSecretRequests), true);
    assert.equal(msgsResp.pendingSecretRequests.length, 1);
    assert.equal(msgsResp.pendingSecretRequests[0].id, 'sreq-1');

    // Step C: User submits plaintext secret via Vault -> onResolved('fulfilled') resumes workflow with ZERO plaintext in DB!
    const plaintextSecret = 'cf-live-super-secret-plaintext-987654321';
    await mockVault.simulateFulfill('sreq-1', plaintextSecret);

    const guardianMetaFulfilled = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(guardianMsgId).meta_json
    );
    assert.equal(guardianMetaFulfilled.secretRequest?.status, 'fulfilled');

    const planAfterFulfill = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId).meta_json
    ).workflow;
    assert.equal(planAfterFulfill.status, 'running', 'workflow must resume to running after fulfilled');
    assert.ok(planAfterFulfill.readyVaultKeys.includes('cloudflare_api_token'));
    assert.equal(planAfterFulfill.steps[1].status, 'done');
    assert.equal(planAfterFulfill.steps[2].status, 'in_progress', 'step-3 operator must be dispatched automatically');
    assert.equal(dispatchedPrompts.length, 1, 'operator step must be dispatched once on resume');
    assert.ok(dispatchedPrompts[0].includes('vault://cloudflare_api_token'));
    assert.ok(dispatchedPrompts[0].includes('vault_issue_lease'));

    // Assert ZERO plaintext secret anywhere in agent_chat_messages!
    const allRows = sqliteDb
      .prepare('SELECT content, meta_json, traces_json FROM agent_chat_messages')
      .all();
    for (const r of allRows) {
      const combined = `${r.content || ''}\n${r.meta_json || ''}\n${r.traces_json || ''}`;
      assert.equal(
        combined.includes(plaintextSecret),
        false,
        'plaintext secret must NEVER appear anywhere in agent_chat_messages'
      );
    }

    // Step D: Cancelled secret request + auto mode='update' when vault.getSecretMeta(key) already exists!
    const cancelRoomId = 'room-vault-cancel-1';
    const cancelBatchId = 'batch-vault-cancel-1';
    const cancelPlanId = 'msg-plan-vault-cancel-1';
    const cancelGuardId = 'msg-guardian-cancel-1';
    seedWorkflowRoom(sqliteDb, {
      roomId: cancelRoomId,
      batchId: cancelBatchId,
      planMsgId: cancelPlanId,
      workflow: {
        batchId: cancelBatchId,
        missionTitle: '失效凭据更新与取消测试',
        mode: 'sequential',
        maxSteps: 6,
        status: 'running',
        originalGoal: '更新失效的 Cloudflare API Token',
        currentStepIndex: 0,
        hopsExecuted: 0,
        steps: [
          {
            stepIndex: 0,
            stepId: 'step-1',
            title: '安全守卫采集',
            roles: ['guardian'],
            goal: '提醒更新或删除失效凭据',
            boundary: '仅安全守卫',
            dependsOn: [],
            status: 'in_progress',
            workerMsgIds: [cancelGuardId],
            todoIds: [],
          },
        ],
      },
      messages: [
        {
          id: cancelGuardId,
          roleId: 'guardian',
          senderName: '安全守卫',
          stepId: 'step-1',
          // Omit explicit mode: since cloudflare_api_token already exists in mockVault, mode MUST auto-resolve to 'update'!
          content:
            '原 Cloudflare Token 鉴权返回 401，请更新新密钥或删除失效密钥。\n[[SECRET_REQUEST:{"secretKey":"cloudflare_api_token","label":"Cloudflare API Token","category":"token","targetHost":"cloudflare.com","reason":"401 鉴权失败，请更新或删除","riskLevel":"low"}]]',
        },
      ],
    });
    const cancelReqId = await advanceSequentialWorkflow({
      db,
      dsh,
      vault: mockVault,
      roomId: cancelRoomId,
      collabBatchId: cancelBatchId,
      completedMsgId: cancelGuardId,
      roles: BUILTIN_DSH_ROLES,
    });
    assert.equal(cancelReqId, 'sreq-2');
    const cancelGuardBeforeCancel = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(cancelGuardId).meta_json
    );
    assert.equal(
      cancelGuardBeforeCancel.secretRequest?.mode,
      'update',
      'existing secretKey in vault.getSecretMeta() must automatically set meta.secretRequest.mode to update'
    );
    await mockVault.simulateCancel('sreq-2');
    const cancelPlanAfter = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(cancelPlanId).meta_json
    ).workflow;
    assert.equal(cancelPlanAfter.status, 'cancelled');
    const cancelGuardMeta = JSON.parse(
      sqliteDb.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(cancelGuardId).meta_json
    );
    assert.equal(cancelGuardMeta.secretRequest?.status, 'cancelled');
    assert.equal(cancelGuardMeta.secretRequest?.mode, 'update');
  } finally {
    cleanupAgentChatTimers();
    sqliteDb.close();
  }
});
