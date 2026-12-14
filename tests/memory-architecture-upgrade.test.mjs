import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import {
  ASSISTANT_ROOM_ID,
  applyMemoryMutationOp,
  buildProactivePromptContext,
  clearProactiveTimers,
  consolidateRoleMemorySummary,
  createConcern,
  createMemory,
  createOpenLoop,
  deleteMemory,
  ensureProactiveSchema,
  extractMemoriesFromMessageList,
  isProactiveLlmReady,
  listMemories,
  memorySimilarity,
  postProactiveAssistantMessage,
  runChatMemoryExtractionNow,
  saveProactiveConfig,
  saveRoleMemoryProfile,
  scheduleChatMemoryExtraction,
  searchMemoriesHybrid,
  setProactiveRuntimeDeps,
  updateConcern,
} from '../server/lib/proactive-assistant.mjs';
import {
  MEMORY_MCP_TOOLS,
  MEMORY_TOOL_DEFINITIONS,
  MEMORY_TOOL_NAMES,
  createMemoryToolExecutor,
} from '../server/lib/memory-tools.mjs';

function createTempDb(prefix = 'kuro-mem-upgrade-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const db = new HubDatabase({
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    demoMode: false,
    baseUrl: '',
    probeIntervalMin: 15,
    openlucky: { publicUrl: '' },
    headscale: { headplanePublicUrl: '' },
  });
  ensureProactiveSchema(db);
  return {
    dir,
    db,
    cleanup() {
      clearProactiveTimers();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// =============================================================================
// 1. Dynamic Model Gateway Readiness Gate (without legacy modelGatewayKey)
// =============================================================================

test('1. Dynamic Model Gateway readiness gate invokes LLM extraction & consolidation without modelGatewayKey', async () => {
  const { db, cleanup } = createTempDb();
  const prevEnvKey = process.env.MODEL_GATEWAY_API_KEY;
  delete process.env.MODEL_GATEWAY_API_KEY;
  try {
    // Initially neither modelGatewayKey nor dynamic gateway is ready
    assert.equal(isProactiveLlmReady(db), false);

    // Register dynamic Model Gateway with isReady() === true and chatCompletion()
    const gatewayCalls = [];
    const mockGateway = {
      isReady: () => true,
      async chatCompletion(req) {
        gatewayCalls.push(req);
        const sys = String(req?.messages?.[0]?.content || '');
        if (sys.includes('记忆整合器')) {
          return {
            model: 'dynamic-gateway-flash',
            content: '- [锁定] 优先使用动态模型网关执行记忆整合。',
          };
        }
        return {
          model: 'dynamic-gateway-flash',
          content: JSON.stringify({
            memoryOps: [
              {
                op: 'ADD',
                targetId: '',
                scope: 'global',
                roleId: '',
                category: 'fact',
                content: '家庭主路由使用 iStoreOS 网关承载旁路分流',
                confidence: 0.93,
              },
            ],
            openLoops: [],
          }),
        };
      },
    };
    setProactiveRuntimeDeps(db, { modelGateway: mockGateway });
    assert.equal(isProactiveLlmReady(db), true);

    // 1a. Extraction must invoke dynamic gateway instead of falling back to regex!
    // Notice this user message does NOT contain regex keywords like "我喜欢/我偏好",
    // so ONLY the dynamic LLM gateway can extract this fact.
    const extRes = await extractMemoriesFromMessageList(db, [
      { sender_type: 'user', content: '家里主路由换成了 iStoreOS 网关做旁路分流' },
      { sender_type: 'agent', role_id: 'chief', content: '明白了，已记下当前网络拓扑。' },
    ], {
      roomId: ASSISTANT_ROOM_ID,
      roleId: 'chief',
    });

    assert.equal(extRes.ok, true);
    assert.equal(extRes.memoriesAdded, 1);
    assert.equal(gatewayCalls.length, 1);
    const active = listMemories(db, { scope: 'global' });
    assert.equal(active.length, 1);
    assert.ok(active[0].content.includes('iStoreOS'));

    // 1b. Consolidation must ALSO invoke dynamic gateway (NOT deterministic_fallback)
    createMemory(db, {
      scope: 'global',
      category: 'preference',
      content: '优先使用动态模型网关执行记忆整合',
      pinned: true,
    });
    const consRes = await consolidateRoleMemorySummary(db, { roleId: 'global' });
    assert.equal(consRes.ok, true);
    assert.equal(consRes.modelUsed, 'dynamic-gateway-flash');
    assert.notEqual(consRes.modelUsed, 'deterministic_fallback');
    assert.equal(gatewayCalls.length, 2);
    assert.ok(consRes.profile.summaryMd.includes('动态模型网关'));
  } finally {
    if (prevEnvKey !== undefined) process.env.MODEL_GATEWAY_API_KEY = prevEnvKey;
    cleanup();
  }
});

// =============================================================================
// 2. Wire rule_type = 'memory' Concern Rules
// =============================================================================

test('2. rule_type=memory concern rules: disabled skips extraction; enabled criteria injected into LLM prompt', async () => {
  const { db, cleanup } = createTempDb();
  try {
    const rule = createConcern(db, {
      title: '技术架构决策记忆提炼',
      criteria: '重点提炼数据库选型、网络拓扑和部署规范，忽略临时寒暄和一次性测试命令。',
      sources: ['chat'],
      ruleType: 'memory',
      enabled: false,
    });
    assert.equal(rule.ruleType, 'memory');
    assert.equal(rule.enabled, false);

    let llmInvoked = 0;
    const mockLlm = async () => {
      llmInvoked++;
      return { ok: true, content: '{"memoryOps":[],"openLoops":[]}', modelUsed: 'mock' };
    };

    // 2a. All memory rules disabled -> extractMemoriesFromMessageList skips cleanly
    const skippedRes = await extractMemoriesFromMessageList(db, {
      messages: [{ sender_type: 'user', content: '我喜欢使用 PostgreSQL 16 做数据分析' }],
      roomId: ASSISTANT_ROOM_ID,
      roleId: 'chief',
      llmCaller: mockLlm,
    });
    assert.equal(skippedRes.ok, true);
    assert.equal(skippedRes.skipped, true);
    assert.equal(skippedRes.reason, 'memory_rules_disabled');
    assert.equal(skippedRes.extracted, 0);
    assert.equal(llmInvoked, 0);

    // 2b. scheduleChatMemoryExtraction also respects disabled memory rules
    const schedSkipped = scheduleChatMemoryExtraction(db, ASSISTANT_ROOM_ID, {
      delayMs: 50,
      llmCaller: mockLlm,
    });
    assert.equal(schedSkipped.skipped, true);
    assert.equal(schedSkipped.reason, 'memory_rules_disabled');
    assert.equal(schedSkipped.extracted, 0);

    // 2c. Explicit ignoreMemoryRules: true bypasses disabled check
    const forcedRes = await extractMemoriesFromMessageList(db, {
      messages: [{ sender_type: 'user', content: '测试强制提炼开关' }],
      roomId: ASSISTANT_ROOM_ID,
      roleId: 'chief',
      ignoreMemoryRules: true,
      llmCaller: mockLlm,
    });
    assert.equal(forcedRes.ok, true);
    assert.equal(forcedRes.skipped, undefined);
    assert.equal(llmInvoked, 1);

    // 2d. Enable memory rule -> title + criteria injected into LLM prompt under 【用户自定义记忆提炼标准】
    updateConcern(db, rule.id, { enabled: true });
    let capturedUserPrompt = '';
    let capturedSystemPrompt = '';
    await extractMemoriesFromMessageList(db, {
      messages: [{ sender_type: 'user', content: '生产环境统一使用 Docker Compose + SQLite WAL' }],
      roomId: ASSISTANT_ROOM_ID,
      roleId: 'chief',
      llmCaller: async ({ systemPrompt, userPrompt }) => {
        capturedSystemPrompt = systemPrompt;
        capturedUserPrompt = userPrompt;
        return {
          ok: true,
          modelUsed: 'mock',
          content: JSON.stringify({
            memoryOps: [
              {
                op: 'ADD',
                scope: 'global',
                category: 'fact',
                content: '生产环境统一使用 Docker Compose + SQLite WAL',
                confidence: 0.9,
              },
            ],
            openLoops: [],
          }),
        };
      },
    });
    assert.ok(capturedUserPrompt.includes('【用户自定义记忆提炼标准】'));
    assert.ok(capturedUserPrompt.includes('技术架构决策记忆提炼'));
    assert.ok(capturedUserPrompt.includes('重点提炼数据库选型、网络拓扑和部署规范'));
    assert.ok(capturedSystemPrompt.includes('用户自定义记忆提炼标准'));
  } finally {
    cleanup();
  }
});

// =============================================================================
// 3. FTS5 Hybrid Search + CJK 2-gram + Time Decay + Access Tracking + Expiry
// =============================================================================

test('3. FTS5 hybrid search, CJK 2-gram recall, time decay, pinned resistance, access_count & expiry', () => {
  const { db, cleanup } = createTempDb();
  try {
    const nowMs = Date.parse('2026-12-14T10:00:00.000Z');
    const stale120DaysIso = new Date(nowMs - 120 * 86_400_000).toISOString();
    const freshIso = new Date(nowMs - 1 * 86_400_000).toISOString();
    const expiredIso = new Date(nowMs - 2 * 86_400_000).toISOString();

    const staleProject = createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: '重构 Kubernetes 集群监控告警管道服务',
      confidence: 0.85,
      pinned: false,
    });
    const freshProject = createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: '升级 Kubernetes 集群监控告警管道版本',
      confidence: 0.85,
      pinned: false,
    });
    const pinnedOldProject = createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: '锁定核心规范：Kubernetes 集群监控告警必须双活备份',
      confidence: 0.85,
      pinned: true,
    });
    const expiredMem = createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'fact',
      content: 'Kubernetes 临时演练节点测试记录',
      expiresAt: expiredIso,
    });
    const cjkOnlyMem = createMemory(db, {
      scope: 'global',
      category: 'preference',
      content: '周末早晨习惯手冲埃塞俄比亚浅烘咖啡豆',
      confidence: 0.9,
    });
    const otherRoleSecret = createMemory(db, {
      scope: 'role',
      roleId: 'operator',
      category: 'project',
      content: 'Kubernetes 运维专属绝密节点清单 OPERATOR_ONLY_99',
    });

    // Backdate staleProject and pinnedOldProject to 120 days ago
    db.db
      .prepare('UPDATE assistant_memories SET created_at = ?, updated_at = ? WHERE id = ?')
      .run(stale120DaysIso, stale120DaysIso, staleProject.id);
    db.db
      .prepare('UPDATE assistant_memories SET created_at = ?, updated_at = ? WHERE id = ?')
      .run(stale120DaysIso, stale120DaysIso, pinnedOldProject.id);
    db.db
      .prepare('UPDATE assistant_memories SET created_at = ?, updated_at = ? WHERE id = ?')
      .run(freshIso, freshIso, freshProject.id);

    // 3a. Hybrid search for Kubernetes as developer:
    // - pinnedOldProject resists decay and ranks #1
    // - freshProject outranks staleProject (120d decay on 45d half-life)
    // - expiredMem is excluded
    // - operator's private memory NEVER leaks
    const k8sResults = searchMemoriesHybrid(db, {
      query: 'Kubernetes 集群监控告警',
      roleId: 'developer',
      scope: 'combined',
      limit: 10,
      touchAccess: true,
      nowMs,
    });
    const resultIds = k8sResults.map((r) => r.id);
    assert.ok(!resultIds.includes(expiredMem.id), 'Expired memory must be excluded');
    assert.ok(!resultIds.includes(otherRoleSecret.id), 'Other role private memory must never leak');
    assert.equal(resultIds[0], pinnedOldProject.id, 'Pinned memory resists 120-day decay and stays #1');
    assert.ok(
      resultIds.indexOf(freshProject.id) < resultIds.indexOf(staleProject.id),
      `Fresh project (${resultIds.indexOf(freshProject.id)}) must outrank 120-day stale project (${resultIds.indexOf(staleProject.id)})`
    );

    // Verify FTS5 actually matched ASCII term
    assert.equal(k8sResults[0].ftsMatched, true);

    // 3b. Access tracking incremented access_count and set last_accessed_at in SQLite!
    const refreshedFresh = db.db
      .prepare('SELECT access_count, last_accessed_at FROM assistant_memories WHERE id = ?')
      .get(freshProject.id);
    assert.equal(refreshedFresh.access_count, 1);
    assert.equal(refreshedFresh.last_accessed_at, new Date(nowMs).toISOString());

    // 3c. Pure CJK 2-gram recall works cleanly even with partial Chinese query
    const cjkRes = searchMemoriesHybrid(db, {
      query: '浅烘咖啡',
      roleId: 'developer',
      scope: 'combined',
      limit: 5,
      touchAccess: false,
      nowMs,
    });
    assert.ok(cjkRes.some((r) => r.id === cjkOnlyMem.id), 'CJK 2-gram recall must find Chinese preference memory');

    // 3d. Delete removes row from FTS5 index cleanly
    deleteMemory(db, freshProject.id);
    const afterDelete = searchMemoriesHybrid(db, {
      query: 'Kubernetes 集群监控告警',
      roleId: 'developer',
      scope: 'combined',
      limit: 10,
      nowMs,
    });
    assert.ok(!afterDelete.some((r) => r.id === freshProject.id));
  } finally {
    cleanup();
  }
});

// =============================================================================
// 4. Fix memorySimilarity Short-String False Merges
// =============================================================================

test('4. memorySimilarity Dice + length-ratio gate stops short fact from falsely merging into unrelated long memory', () => {
  const { db, cleanup } = createTempDb();
  try {
    const longUnrelated =
      '家庭网络拓扑说明：主路由位于客厅弱电箱，负责 PPPoE 拨号、DHCP 分配和千兆局域网交换，同时旁边放置了 Synology NAS 存家庭照片备份';
    const shortSpecific = 'NAS 备份策略每周日运行';

    const sim = memorySimilarity(shortSpecific, longUnrelated);
    assert.ok(sim < 0.4, `Expected low Dice similarity for unrelated short vs long string, got ${sim}`);

    // Pure substring of 6 chars inside 80+ chars must NOT return 0.85!
    const tinySubstring = '千兆局域网';
    const subSim = memorySimilarity(tinySubstring, longUnrelated);
    assert.ok(subSim < 0.5, `Short substring inside long unrelated memory must not score >= 0.5, got ${subSim}`);

    // Near-duplicate with >= 0.55 length ratio STILL matches cleanly
    const base = '杰偏好在晚上 23:00 之后保持静默，不接收非紧急私聊提醒';
    const nearDup = '杰偏好在晚上 23:00 之后保持静默，不接收非紧急私聊提醒（确认）';
    assert.ok(memorySimilarity(base, nearDup) >= 0.85);

    // End-to-end via applyMemoryMutationOp: adding short fact does NOT get silently swallowed by long memory
    const m1 = applyMemoryMutationOp(db, {
      op: 'ADD',
      scope: 'global',
      category: 'fact',
      content: longUnrelated,
    });
    assert.equal(m1.action, 'added');

    const m2 = applyMemoryMutationOp(db, {
      op: 'ADD',
      scope: 'global',
      category: 'routine',
      content: shortSpecific,
    });
    assert.equal(m2.action, 'added', 'Short specific memory must be added separately, not merged into long memory');
    assert.equal(listMemories(db, { scope: 'global' }).length, 2);
  } finally {
    cleanup();
  }
});

// =============================================================================
// 5. Expanded Conflict Window (40 Hybrid + Recent) & Multi-Role Attribution
// =============================================================================

test('5. Conflict window surfaces old conflicting memory beyond #25 via hybrid search & supports multi-role allowedRoleIds', async () => {
  const { db, cleanup } = createTempDb();
  try {
    const baseMs = Date.parse('2026-11-01T00:00:00.000Z');
    // Seed 1 old memory (#30 oldest) about Redis cache port
    const oldMem = createMemory(db, {
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: 'Kuro Hub 本地缓存服务运行在 Redis 6379 端口',
    });
    db.db
      .prepare('UPDATE assistant_memories SET created_at = ?, updated_at = ? WHERE id = ?')
      .run(new Date(baseMs).toISOString(), new Date(baseMs).toISOString(), oldMem.id);

    // Seed 30 newer unrelated filler memories so oldMem is pushed way beyond #25 newest!
    for (let i = 1; i <= 30; i++) {
      const m = createMemory(db, {
        scope: 'role',
        roleId: 'developer',
        category: 'fact',
        content: `常规日常研发备忘条目编号-${i}-记录模块编译与代码审查进度`,
      });
      const ts = new Date(baseMs + i * 60_000).toISOString();
      db.db
        .prepare('UPDATE assistant_memories SET created_at = ?, updated_at = ? WHERE id = ?')
        .run(ts, ts, m.id);
    }

    // Seed an operator memory & verify multi-role attribution in channel
    let capturedPrompt = '';
    const extRes = await extractMemoriesFromMessageList(db, {
      messages: [
        { sender_type: 'user', content: '我们把本地缓存从 Redis 6379 迁到 Valkey 6380 了，另外运维记得每天凌晨 3 点巡检 PVE 温度' },
        { sender_type: 'agent', role_id: 'developer', content: '研发已更新连接配置到 Valkey 6380。' },
        { sender_type: 'agent', role_id: 'operator', content: '运维已收到，将纳入凌晨 3 点 PVE 温度巡检。' },
      ],
      roomId: 'room-channel-infra',
      roleId: 'developer',
      allowedRoleIds: ['developer', 'operator'],
      llmCaller: async ({ userPrompt }) => {
        capturedPrompt = userPrompt;
        return {
          ok: true,
          modelUsed: 'mock-mem0',
          content: JSON.stringify({
            memoryOps: [
              {
                op: 'UPDATE',
                targetId: oldMem.id,
                scope: 'role',
                roleId: 'developer',
                category: 'project',
                content: 'Kuro Hub 本地缓存服务已迁移至 Valkey 6380 端口',
                confidence: 0.95,
              },
              {
                op: 'ADD',
                targetId: '',
                scope: 'role',
                roleId: 'operator',
                category: 'routine',
                content: '每天凌晨 3 点巡检 PVE 宿主机温度',
                confidence: 0.9,
              },
              {
                // Hallucinated disallowed roleId -> must fall back strictly to primaryRoleId ('developer')
                op: 'ADD',
                targetId: '',
                scope: 'role',
                roleId: 'finance',
                category: 'fact',
                content: '缓存迁移变更已在研发群确认',
                confidence: 0.85,
              },
            ],
            openLoops: [],
          }),
        };
      },
    });

    // Old memory #31 beyond #25 MUST be visible in LLM prompt via hybrid search!
    assert.ok(
      capturedPrompt.includes(oldMem.id),
      'Conflict check window must include old relevant memory beyond top 25 newest'
    );
    assert.ok(capturedPrompt.includes('【本对话参与角色列表】'));
    assert.equal(extRes.memoriesUpdated, 1);
    assert.equal(extRes.memoriesAdded, 2);

    // Verify UPDATE superseded oldMem
    const oldRow = db.db.prepare('SELECT status FROM assistant_memories WHERE id = ?').get(oldMem.id);
    assert.equal(oldRow.status, 'superseded');

    // Verify operator got its own memory, and hallucinated 'finance' fell back to 'developer'
    const opMems = listMemories(db, { scope: 'role', roleId: 'operator' });
    assert.equal(opMems.length, 1);
    assert.ok(opMems[0].content.includes('PVE 宿主机温度'));

    const financeMems = listMemories(db, { scope: 'role', roleId: 'finance' });
    assert.equal(financeMems.length, 0, 'Disallowed roleId must never be written');
    const devMems = listMemories(db, { scope: 'role', roleId: 'developer', limit: 50 });
    assert.ok(devMems.some((m) => m.content.includes('Valkey 6380')));
    assert.ok(devMems.some((m) => m.content.includes('缓存迁移变更已在研发群确认')));
  } finally {
    cleanup();
  }
});

// =============================================================================
// 6. First-Class AI Memory Tools (memory_save / memory_search / memory_delete)
// =============================================================================

test('6. First-class AI memory tools: contract, strict role isolation, secret rejection, pinned protection & dedup', async () => {
  const { db, cleanup } = createTempDb();
  try {
    // 6a. Contract checks
    assert.deepEqual([...MEMORY_TOOL_NAMES], ['memory_save', 'memory_search', 'memory_delete']);
    assert.equal(MEMORY_TOOL_DEFINITIONS.length, 3);
    assert.equal(MEMORY_MCP_TOOLS.length, 3);
    for (const def of MEMORY_TOOL_DEFINITIONS) {
      assert.equal(def.type, 'function');
      assert.ok(MEMORY_TOOL_NAMES.includes(def.function.name));
      assert.equal(def.function.parameters.type, 'object');
    }
    for (const mcpTool of MEMORY_MCP_TOOLS) {
      assert.ok(MEMORY_TOOL_NAMES.includes(mcpTool.name));
      assert.equal(mcpTool.inputSchema.type, 'object');
    }

    const chiefExec = createMemoryToolExecutor({ db, roleId: 'chief', roomId: 'room-assistant-main', roomKind: 'assistant' });
    const devExec = createMemoryToolExecutor({ db, roleId: 'developer', roomId: 'room-dm-developer', roomKind: 'dm' });
    const opExec = createMemoryToolExecutor({ db, roleId: 'operator', roomId: 'room-dm-operator', roomKind: 'dm' });

    assert.equal(chiefExec.canHandle('memory_save'), true);
    assert.equal(chiefExec.canHandle('memory_search'), true);
    assert.equal(chiefExec.canHandle('memory_delete'), true);
    assert.equal(chiefExec.canHandle('other_tool'), false);

    // 6b. Secret rejection (API keys & passwords)
    const secretRes1 = await devExec.execute('memory_save', {
      content: 'OpenAI key 是 sk-proj-abc1234567890XYZ999',
      scope: 'role',
    });
    assert.equal(secretRes1.ok, false);
    assert.ok(secretRes1.error.includes('Vault'));

    const secretRes2 = await devExec.execute('memory_save', {
      content: '数据库 root 密码=SuperSecretPass123!',
      scope: 'global',
    });
    assert.equal(secretRes2.ok, false);
    assert.ok(secretRes2.error.includes('Vault'));

    // 6c. Save global, chief-private, operator-private, developer-private memories
    const globalSave = await chiefExec.execute('memory_save', {
      content: '回复尽量简明扼要，直接给可执行结论',
      category: 'preference',
      scope: 'global',
      pinned: true,
    });
    assert.equal(globalSave.ok, true);
    assert.equal(globalSave.action, 'added');
    assert.equal(globalSave.memory.scope, 'global');
    assert.equal(globalSave.memory.pinned, true);

    const chiefPriv = await chiefExec.execute('memory_save', {
      content: 'CHIEF_PRIVATE_PROTOCOL_77 晨报在 08:30 推送',
      category: 'routine',
      scope: 'role',
    });
    assert.equal(chiefPriv.ok, true);
    assert.equal(chiefPriv.memory.roleId, 'chief');

    const opPriv = await opExec.execute('memory_save', {
      content: 'OPERATOR_PRIVATE_PVE_88 节点维护窗口周日凌晨',
      category: 'routine',
      scope: 'role',
    });
    assert.equal(opPriv.ok, true);
    assert.equal(opPriv.memory.roleId, 'operator');

    // Developer attempts to spoof roleId:'operator' in args -> MUST be forced to 'developer'!
    const devSave = await devExec.execute('memory_save', {
      content: 'Node.js 服务端统一使用原生 ESM 与 node:test',
      category: 'routine',
      scope: 'role',
      roleId: 'operator',
    });
    assert.equal(devSave.ok, true);
    assert.equal(devSave.memory.scope, 'role');
    assert.equal(devSave.memory.roleId, 'developer');

    // 6d. Dedup on repeat save
    const devDup = await devExec.execute('memory_save', {
      content: 'Node.js 服务端统一使用原生 ESM 与 node:test',
      category: 'routine',
      scope: 'role',
    });
    assert.equal(devDup.ok, true);
    assert.equal(devDup.action, 'merged');
    assert.equal(devDup.memory.id, devSave.memory.id);

    // Save summaries for global & developer
    saveRoleMemoryProfile(db, 'global', { summaryMd: '- 偏好简明结论。' });
    saveRoleMemoryProfile(db, 'developer', { summaryMd: '- 使用 Node.js ESM + SQLite。' });

    // 6e. Role isolation on memory_search: developer NEVER sees chief or operator private memories
    const devSearchAll = await devExec.execute('memory_search', { query: '', scope: 'combined', limit: 20 });
    assert.equal(devSearchAll.ok, true);
    const devContents = devSearchAll.memories.map((m) => m.content).join('\n');
    assert.ok(devContents.includes('Node.js 服务端'));
    assert.ok(devContents.includes('简明扼要'));
    assert.ok(!devContents.includes('CHIEF_PRIVATE_PROTOCOL_77'), 'developer must NEVER read chief private memory');
    assert.ok(!devContents.includes('OPERATOR_PRIVATE_PVE_88'), 'developer must NEVER read operator private memory');
    assert.ok(devSearchAll.summaries?.global?.includes('简明结论'));
    assert.ok(devSearchAll.summaries?.developer?.includes('SQLite'));

    // Even explicit search for operator's secret keyword returns 0 hits for developer
    const devProbeOp = await devExec.execute('memory_search', { query: 'OPERATOR_PRIVATE_PVE_88' });
    assert.equal(devProbeOp.ok, true);
    assert.equal(devProbeOp.memories.length, 0);

    // 6f. Role isolation on memory_delete: developer CANNOT delete chief's or operator's private memory!
    const crossDel1 = await devExec.execute('memory_delete', { memoryId: chiefPriv.memory.id });
    assert.equal(crossDel1.ok, false);
    const crossDel2 = await devExec.execute('memory_delete', { memoryId: opPriv.memory.id });
    assert.equal(crossDel2.ok, false);

    // 6g. Pinned delete protection
    const delPinned = await chiefExec.execute('memory_delete', { memoryId: globalSave.memory.id });
    assert.equal(delPinned.ok, false);
    assert.ok(delPinned.error.includes('pinned'));

    // 6h. Developer CAN delete its own unpinned memory (and FTS5 index is cleaned up)
    const delOwn = await devExec.execute('memory_delete', { memoryId: devSave.memory.id });
    assert.equal(delOwn.ok, true);
    assert.equal(delOwn.deleted, true);

    const afterDelSearch = await devExec.execute('memory_search', { query: '原生 ESM', scope: 'role' });
    assert.equal(afterDelSearch.ok, true);
    assert.equal(afterDelSearch.memories.length, 0);

    // 6i. Delete by high-match query works on own unpinned memory
    const tempSave = await devExec.execute('memory_save', {
      content: '临时排查端口 8787 占用问题',
      category: 'fact',
      scope: 'role',
      expiresInDays: 7,
    });
    assert.equal(tempSave.ok, true);
    assert.ok(tempSave.memory.expiresAt);

    const delByQuery = await devExec.execute('memory_delete', { query: '临时排查端口 8787 占用问题' });
    assert.equal(delByQuery.ok, true);
    assert.equal(delByQuery.memoryId, tempSave.memory.id);
  } finally {
    cleanup();
  }
});

// =============================================================================
// 7. buildProactivePromptContext Balanced Budgets (No Tail Truncation)
// =============================================================================

test('7. buildProactivePromptContext preserves focusInstructions, concerns, and openLoops even when summaries are very long', () => {
  const { db, cleanup } = createTempDb();
  try {
    // Write very long global & chief summaries (> 1200 chars each)
    saveRoleMemoryProfile(db, 'global', {
      summaryMd: Array.from({ length: 24 }, (_, i) => `- 全局长期偏好条目 ${i + 1}：记录日常工作与沟通习惯细节描述内容`).join('\n'),
    });
    saveRoleMemoryProfile(db, 'chief', {
      summaryMd: Array.from({ length: 24 }, (_, i) => `- 小黑主助理长期协作规范 ${i + 1}：汇总多渠道事件分诊与汇报准则内容`).join('\n'),
    });

    // Seed fine-grained memories
    for (let i = 1; i <= 10; i++) {
      createMemory(db, {
        scope: 'global',
        category: 'fact',
        content: `细粒度知识事实-${i}：关于家庭网络 PVE 与 Synology 存储监控告警配置`,
        pinned: i === 1,
      });
    }

    // Seed focusInstructions, concerns, and openLoops
    saveProactiveConfig(db, {
      focusInstructions: '重点盯紧阿里云域名续费邮件\n忽略所有营销推广与社区周报',
    });
    createConcern(db, {
      title: '账单与续费高优监控',
      criteria: '持续关注域名、VPS 与云服务器续费账单与到期通知',
      sources: ['gmail', 'ledger'],
      priority: 'high',
    });
    createOpenLoop(db, {
      title: '周五前核对 NAS 磁盘 SMART 健康报告',
      priority: 'high',
    });

    const ctx = buildProactivePromptContext(db, {
      roleId: 'chief',
      query: 'PVE Synology 监控告警',
    });

    assert.ok(ctx.length > 0 && ctx.length <= 2600, `Expected length <= 2600, got ${ctx.length}`);
    assert.ok(ctx.includes('[全局个人习惯摘要]'), 'Global summary must be included');
    assert.ok(ctx.includes('[chief 专属长期经验]'), 'Role summary must be included');
    assert.ok(ctx.includes('[相关细粒度记忆召回]'), 'Hybrid recalled memories must be included');
    assert.ok(ctx.includes('【用户手写动态关注清单（最高优先级）】'), 'focusInstructions must NEVER be chopped off');
    assert.ok(ctx.includes('重点盯紧阿里云域名续费邮件'));
    assert.ok(ctx.includes('【长期关注清单】'), 'concerns must NEVER be chopped off');
    assert.ok(ctx.includes('账单与续费高优监控'));
    assert.ok(ctx.includes('【待跟进事项】'), 'openLoops must NEVER be chopped off');
    assert.ok(ctx.includes('周五前核对 NAS 磁盘 SMART 健康报告'));

    // Also verify tight maxChars (e.g. 900) still preserves all tail sections without chopping them!
    const tightCtx = buildProactivePromptContext(db, {
      roleId: 'chief',
      query: 'PVE Synology',
      maxChars: 900,
    });
    assert.ok(tightCtx.length <= 900);
    assert.ok(tightCtx.includes('【用户手写动态关注清单（最高优先级）】'));
    assert.ok(tightCtx.includes('【长期关注清单】'));
    assert.ok(tightCtx.includes('【待跟进事项】'));
  } finally {
    cleanup();
  }
});
