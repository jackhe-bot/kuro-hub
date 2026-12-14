import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import {
  ANCHORED_COMPACTION_SECTIONS,
  MAX_ROLE_FROZEN_SUMMARY_TOKENS,
  buildAnchoredRoleCompactedSummary,
  createHarnessAnchoredSummarizer,
  estimateCompactionTokens,
  extractSafeKeyIdentifiers,
  formatAnchoredDeterministicSummary,
  hasAllAnchoredSections,
  parseAnchoredSections,
} from '../server/lib/anchored-compaction.mjs';
import {
  compactRolesInRoom,
  ensureAgentChatSchema,
} from '../server/routes/agent-chat.mjs';
import {
  ensureProactiveSchema,
  listMemories,
} from '../server/lib/proactive-assistant.mjs';
import { compactMessagesIfNeeded } from '../core/server/agent-harness/compaction.mjs';
import {
  buildGeminiNativeBody,
  buildOpenAiChatBody,
  sanitizeToolSchemaForProvider,
} from '../server/lib/model-gateway/protocols.mjs';
import {
  MEMORY_MCP_TOOLS,
  MEMORY_TOOL_DEFINITIONS,
} from '../server/lib/memory-tools.mjs';
import { containsSensitiveSecret } from '../server/lib/secret-redaction.mjs';

function createTempDb(prefix = 'kuro-anchored-compact-') {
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
  ensureAgentChatSchema(db);
  ensureProactiveSchema(db);
  return {
    dir,
    db,
    cleanup() {
      try {
        db.close();
      } catch {
        // ignore
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function insertRoom(db, id = 'room-compact-test') {
  const ts = new Date().toISOString();
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (
        id, name, description, default_role_id, member_role_ids_json,
        auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
        idle_split_minutes, last_active_role_id, last_user_msg_at, divider_msg_id,
        dsh_conversation_id, pinned, kind, origin, parent_room_id, spawned_by_msg_id,
        archived, session_group_id, last_read_at, created_at, updated_at
      ) VALUES (?, ?, '', 'developer', ?, 0, 0, 12000, 180, 0, 'developer', ?, '', ?, 0, 'channel', 'manual', '', '', 0, '', ?, ?, ?)`
    )
    .run(id, '锚点压缩测试室', JSON.stringify(['chief', 'developer', 'operator']), ts, `conv-${id}`, ts, ts, ts);
  return {
    id,
    name: '锚点压缩测试室',
    kind: 'channel',
    defaultRoleId: 'developer',
    memberRoleIds: ['chief', 'developer', 'operator'],
    contextBudgetTokens: 12000,
    dividerMsgId: '',
  };
}

const TEST_ROLES = [
  { id: 'chief', name: '小黑', enabled: true },
  { id: 'developer', name: '开发员', enabled: true },
  { id: 'operator', name: '运维员', enabled: true },
];

function collectEmptyEnums(node, pathPrefix = '$', hits = []) {
  if (!node || typeof node !== 'object') return hits;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => collectEmptyEnums(item, `${pathPrefix}[${idx}]`, hits));
    return hits;
  }
  if (Array.isArray(node.enum)) {
    node.enum.forEach((val, idx) => {
      if (val === '' || val === null || val === undefined) {
        hits.push(`${pathPrefix}.enum[${idx}]`);
      }
    });
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'enum') continue;
    collectEmptyEnums(v, `${pathPrefix}.${k}`, hits);
  }
  return hits;
}

// =============================================================================
// 1. Deterministic 5-Section Anchored Summary + Multi-Round Carry-Forward + Secret Redaction
// =============================================================================

test('L1 Deterministic anchored summary: preserves 5 headings, extracts identifiers/TODOs, carries forward across rounds, redacts secrets', () => {
  assert.equal(ANCHORED_COMPACTION_SECTIONS.length, 5);
  assert.equal(MAX_ROLE_FROZEN_SUMMARY_TOKENS, 650);

  const round1Messages = [
    {
      msg: {
        id: 'm1',
        senderType: 'user',
        content:
          '@developer 请排查 server/routes/agent-chat.mjs 中 room-alpha-01 的连接池阻塞，硬约束：禁止修改 SQLite 表结构，也不要动 agent_chat_role_contexts 的主键。另外登录口令 password=SuperSecret#2026 和 sk-proj-abcdef1234567890abcd 绝对不要泄露。',
      },
    },
    {
      msg: {
        id: 'm2',
        senderType: 'agent',
        roleId: 'developer',
        senderName: '开发员',
        content:
          '已确认根因：VMID 108 上的代理端口 8080/tcp 出现 ECONNREFUSED 导致重试风暴。已完成 server/lib/model-gateway/protocols.mjs 补丁（commit a1b2c3d4e）。待补充：需要验证 deepseek-chat 在 provider-demo-1 下的流式超时。',
        traces: [
          {
            id: 'tr-1',
            tool: 'code_edit',
            output: 'Updated server/lib/model-gateway/protocols.mjs for HTTP 502 retry guard',
          },
          {
            id: 'tr-noise',
            tool: 'dispatch',
            output: 'routed to developer',
          },
        ],
      },
    },
  ];

  const summary1 = formatAnchoredDeterministicSummary({
    existingSummary: '',
    relatedMessages: round1Messages,
    roleName: '开发员',
  });

  // Must contain all 5 exact anchored headings
  assert.equal(hasAllAnchoredSections(summary1), true);
  for (const sec of ANCHORED_COMPACTION_SECTIONS) {
    assert.ok(summary1.includes(sec.heading), `missing heading: ${sec.heading}`);
  }

  // Must extract key technical identifiers into Section 5
  const parsed1 = parseAnchoredSections(summary1);
  const idText1 = parsed1[5].join(' ');
  assert.ok(idText1.includes('server/routes/agent-chat.mjs'), 'should retain file path');
  assert.ok(idText1.includes('VMID 108'), 'should retain VMID');
  assert.ok(idText1.includes('a1b2c3d4e'), 'should retain commit SHA');
  assert.ok(idText1.includes('ECONNREFUSED'), 'should retain error code');
  assert.ok(idText1.includes('room-alpha-01'), 'should retain room ID');
  assert.ok(idText1.includes('agent_chat_role_contexts'), 'should retain table name');

  // Must preserve open TODO / blocker in Section 4
  assert.ok(parsed1[4].some((b) => b.includes('待补充') || b.includes('验证')), 'should capture TODO in section 4');

  // Must NEVER leak secrets anywhere
  assert.equal(summary1.includes('SuperSecret#2026'), false);
  assert.equal(summary1.includes('sk-proj-abcdef1234567890abcd'), false);
  assert.equal(containsSensitiveSecret(summary1), false);

  // Round 2 incremental compaction: earlier hard constraints & identifiers MUST survive!
  const round2Messages = [
    {
      msg: {
        id: 'm3',
        senderType: 'user',
        content: '@developer 继续补一下 tests/anchored-compaction.test.mjs 的回归用例，#密钥 MY_PRIVATE_TOKEN=topsecret999 不要写入摘要。',
      },
    },
    {
      msg: {
        id: 'm4',
        senderType: 'agent',
        roleId: 'developer',
        senderName: '开发员',
        content: '已新增 tests/anchored-compaction.test.mjs 并通过单元测试，剩余待跟进：线上灰度观察 24 小时。',
        traces: [{ id: 'tr-2', tool: 'run_tests', output: 'All 12 tests passed' }],
      },
    },
  ];

  const summary2 = formatAnchoredDeterministicSummary({
    existingSummary: summary1,
    relatedMessages: round2Messages,
    roleName: '开发员',
  });

  assert.equal(hasAllAnchoredSections(summary2), true);
  assert.ok(estimateCompactionTokens(summary2) <= MAX_ROLE_FROZEN_SUMMARY_TOKENS);
  const parsed2 = parseAnchoredSections(summary2);
  // Prior hard constraint from Round 1 is carried forward!
  assert.ok(
    parsed2[1].some((b) => b.includes('禁止修改 SQLite 表结构')),
    'must carry forward earlier hard constraint across compactions'
  );
  // Both old and new identifiers coexist in Section 5!
  const idText2 = parsed2[5].join(' ');
  assert.ok(idText2.includes('server/routes/agent-chat.mjs'), 'old path retained');
  assert.ok(idText2.includes('tests/anchored-compaction.test.mjs'), 'new path added');
  assert.ok(idText2.includes('VMID 108'), 'old VMID retained');
  // Secrets from Round 2 never leak
  assert.equal(summary2.includes('topsecret999'), false);
  assert.equal(summary2.includes('#密钥'), false);

  // Direct extractSafeKeyIdentifiers check
  const safeIds = extractSafeKeyIdentifiers([
    'path server/db.mjs port=8080 sk-live-1234567890abcdef123456 VMID 204 SQLITE_BUSY',
  ]);
  assert.ok(safeIds.includes('server/db.mjs'));
  assert.ok(safeIds.includes('VMID 204'));
  assert.ok(safeIds.includes('SQLITE_BUSY'));
  assert.equal(safeIds.some((x) => x.includes('sk-live-')), false);
});

// =============================================================================
// 2. LLM-Backed buildAnchoredRoleCompactedSummary + Graceful Deterministic Fallback
// =============================================================================

test('L1 LLM-backed buildAnchoredRoleCompactedSummary: merges via triage caller and falls back seamlessly on error/invalid output', async () => {
  const existingSummary = [
    '### 1. 当前目标与硬约束',
    '- 严禁破坏历史 /compact 响应结构',
    '### 2. 已确认事实与根因',
    '- 旧版扁平摘要在二次压缩后容易丢失硬约束',
    '### 3. 已执行变更与产物',
    '- （暂无）',
    '### 4. 未完成事项与阻塞点',
    '- 待接入低成本 triage 槽位',
    '### 5. 关键标识符索引',
    '- server/routes/agent-chat.mjs',
  ].join('\n');

  const newTurns = [
    {
      msg: {
        id: 'u1',
        senderType: 'user',
        content: '请完成 anchored-compaction.mjs 并接入 compactRolesInRoom，密码=LeakTest#9988 勿落盘。',
      },
    },
    {
      msg: {
        id: 'a1',
        senderType: 'agent',
        roleId: 'developer',
        content: '已创建 server/lib/anchored-compaction.mjs 并接好回退路径，待补单测。',
      },
    },
  ];

  // 2a) Happy path via injected llmCaller
  let capturedCall = null;
  const llmMergedOutput = [
    '### 1. 当前目标与硬约束',
    '- 严禁破坏历史 /compact 响应结构',
    '- 完成 5 节锚点迭代压缩并接入 compactRolesInRoom',
    '### 2. 已确认事实与根因',
    '- 旧版扁平摘要在二次压缩后容易丢失硬约束',
    '### 3. 已执行变更与产物',
    '- 已创建 server/lib/anchored-compaction.mjs 并接好回退路径',
    '### 4. 未完成事项与阻塞点',
    '- 待补齐单测覆盖',
    '### 5. 关键标识符索引',
    '- server/routes/agent-chat.mjs、server/lib/anchored-compaction.mjs',
  ].join('\n');

  const okRes = await buildAnchoredRoleCompactedSummary({
    existingSummary,
    relatedMessages: newTurns,
    roleName: '开发员',
    roleId: 'developer',
    llmCaller: async (payload) => {
      capturedCall = payload;
      return {
        ok: true,
        content: llmMergedOutput,
        modelUsed: 'triage-fast-test',
      };
    },
  });

  assert.equal(okRes.mode, 'llm');
  assert.equal(okRes.model, 'triage-fast-test');
  assert.equal(hasAllAnchoredSections(okRes.summaryText), true);
  assert.ok(okRes.summaryText.includes('严禁破坏历史 /compact 响应结构'));
  assert.ok(okRes.summaryText.includes('server/lib/anchored-compaction.mjs'));
  assert.equal(capturedCall.purpose, 'context_compaction');
  assert.equal(capturedCall.userPrompt.includes('LeakTest#9988'), false, 'userPrompt sent to LLM must already be redacted');

  // 2b) Fallback when LLM throws
  const throwRes = await buildAnchoredRoleCompactedSummary({
    existingSummary,
    relatedMessages: newTurns,
    roleName: '开发员',
    roleId: 'developer',
    llmCaller: async () => {
      throw new Error('triage upstream 503');
    },
  });
  assert.equal(throwRes.mode, 'deterministic');
  assert.equal(throwRes.model, '');
  assert.equal(hasAllAnchoredSections(throwRes.summaryText), true);
  assert.ok(throwRes.summaryText.includes('严禁破坏历史 /compact 响应结构'));

  // 2c) Fallback when LLM returns malformed non-anchored output
  const malformedRes = await buildAnchoredRoleCompactedSummary({
    existingSummary,
    relatedMessages: newTurns,
    roleName: '开发员',
    roleId: 'developer',
    llmCaller: async () => ({
      ok: true,
      content: '好的，我已经帮您总结完了：主要是改了个文件。',
      modelUsed: 'triage-bad',
    }),
  });
  assert.equal(malformedRes.mode, 'deterministic');
  assert.equal(hasAllAnchoredSections(malformedRes.summaryText), true);

  // 2d) Fallback when LLM output contains hard #密钥 marker
  const secretLeakRes = await buildAnchoredRoleCompactedSummary({
    existingSummary,
    relatedMessages: newTurns,
    roleName: '开发员',
    roleId: 'developer',
    llmCaller: async () => ({
      ok: true,
      content: llmMergedOutput + '\n#密钥 raw-secret',
      modelUsed: 'triage-leak',
    }),
  });
  assert.equal(secretLeakRes.mode, 'deterministic');
  assert.equal(secretLeakRes.summaryText.includes('#密钥'), false);
});

// =============================================================================
// 3. compactRolesInRoom: Pre-Compaction Memory Flush + Anchored Summary + Auto-Compact Tail Preservation
// =============================================================================

test('L1+L2 compactRolesInRoom: triggers non-blocking Pre-Compaction Memory Flush, persists 5-section summary, reduces tokens, and preserves tail on auto-compact', async () => {
  const { db, cleanup } = createTempDb();
  try {
    const room = insertRoom(db, 'room-compact-flush');
    const now = Date.parse('2026-12-14T10:00:00.000Z');
    const messages = [
      {
        id: 'msg-1',
        roomId: room.id,
        senderType: 'user',
        senderId: 'admin',
        senderName: 'admin',
        roleId: '',
        content:
          '@developer 以后记得所有 Node 后端脚本统一使用原生 fetch 和 node:test。现在请帮我重构 server/routes/agent-chat.mjs 的压缩引擎，硬约束：禁止修改外部 API 字段名。' +
          '背景说明补充'.repeat(40),
        status: 'completed',
        traces: [],
        createdAt: new Date(now).toISOString(),
      },
      {
        id: 'msg-2',
        roomId: room.id,
        senderType: 'agent',
        senderId: 'developer',
        senderName: '开发员',
        roleId: 'developer',
        content:
          '已确认根因：原有 320 token 扁平摘要缺少锚点章节。已完成 server/lib/anchored-compaction.mjs 初版实现，待补充回归测试。' +
          '详细分析记录'.repeat(55),
        status: 'completed',
        traces: [{ id: 'tr-c1', tool: 'write_file', output: 'Created server/lib/anchored-compaction.mjs ' + 'X'.repeat(300) }],
        createdAt: new Date(now + 1000).toISOString(),
      },
    ];

    // 3a) Non-blocking spy flusher check: even a slow flusher must NOT delay compactRolesInRoom
    let flushCalledWith = null;
    let slowFlushFinished = false;
    const startMs = Date.now();
    const res = await compactRolesInRoom({
      db,
      room,
      messages,
      roles: TEST_ROLES,
      roleId: 'developer',
      actor: 'admin',
      auditAction: 'compact_role_context',
      memoryFlusher: async (_db, msgs, opts) => {
        flushCalledWith = { msgs, opts };
        await new Promise((r) => setTimeout(r, 120));
        slowFlushFinished = true;
      },
    });
    const elapsedMs = Date.now() - startMs;

    assert.equal(res.ok, true);
    assert.ok(elapsedMs < 90, `compactRolesInRoom must NOT block on Pre-Compaction Memory Flush (took ${elapsedMs}ms)`);
    assert.equal(slowFlushFinished, false, 'slow flusher should still be running in background');
    assert.ok(res.savedTokens > 0, 'token usage must decrease after compaction');
    assert.equal(res.compactedRoles.length, 1);
    assert.equal(res.compactedRoles[0].compactionMode, 'deterministic');
    assert.equal(res.compactedRoles[0].memoryFlushed, true);

    // Wait a tick for microtask flush invocation to register
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(flushCalledWith, 'Pre-Compaction Memory Flush must be triggered');
    assert.equal(flushCalledWith.msgs.length, 2);
    assert.equal(flushCalledWith.opts.roleId, 'developer');
    assert.equal(flushCalledWith.opts.sourceType, 'pre_compact_flush');
    assert.deepEqual(flushCalledWith.opts.allowedRoleIds.sort(), ['chief', 'developer', 'operator']);

    // Stored summary_text in SQLite must follow 5-section anchored schema
    const storedRow = db.db
      .prepare('SELECT * FROM agent_chat_role_contexts WHERE room_id = ? AND role_id = ?')
      .get(room.id, 'developer');
    assert.ok(storedRow);
    assert.equal(hasAllAnchoredSections(storedRow.summary_text), true);
    assert.ok(storedRow.summary_text.includes('server/routes/agent-chat.mjs'));

    // 3b) Real default Pre-Compaction Memory Flush persists deterministic preference memory with sourceType='pre_compact_flush'
    const room2 = insertRoom(db, 'room-real-flush');
    const room2Messages = [
      {
        id: 'msg-pref-1',
        roomId: room2.id,
        senderType: 'user',
        senderId: 'admin',
        senderName: 'admin',
        roleId: '',
        content: '@developer 以后记得所有 Node 后端脚本统一使用原生 fetch 和 node:test。',
        status: 'completed',
        traces: [],
        createdAt: new Date(now - 1000).toISOString(),
      },
      ...messages.map((m) => ({ ...m, roomId: room2.id })),
    ];
    const resRealFlush = await compactRolesInRoom({
      db,
      room: room2,
      messages: room2Messages,
      roles: TEST_ROLES,
      roleId: 'developer',
      actor: 'admin',
      auditAction: 'compact_role_context',
    });
    assert.equal(resRealFlush.ok, true);
    assert.equal(resRealFlush.compactedRoles[0].memoryFlushed, true);
    await new Promise((r) => setTimeout(r, 30));
    const savedMemories = listMemories(db, { scope: 'role', roleId: 'developer' });
    assert.ok(
      savedMemories.some((m) => m.sourceType === 'pre_compact_flush' && m.content.includes('原生 fetch')),
      'default Pre-Compaction Memory Flush should persist preference memory with sourceType=pre_compact_flush'
    );

    // 3c) Auto-compaction preserves recent tail turns when > 6 messages exist
    const roomAuto = insertRoom(db, 'room-auto-tail');
    const longMessages = [];
    for (let i = 1; i <= 8; i++) {
      const isUser = i % 2 === 1;
      longMessages.push({
        id: `auto-m${i}`,
        roomId: roomAuto.id,
        senderType: isUser ? 'user' : 'agent',
        senderId: isUser ? 'admin' : 'developer',
        senderName: isUser ? 'admin' : '开发员',
        roleId: isUser ? '' : 'developer',
        content: isUser
          ? `@developer 第 ${i} 轮任务：请检查 server/routes/agent-chat.mjs 第 ${i} 个检查项。` + '详情'.repeat(45)
          : `第 ${i} 轮已完成检查项 ${i}，确认模块状态正常。` + '检查明细'.repeat(45),
        status: 'completed',
        traces: [],
        createdAt: new Date(now + i * 1000).toISOString(),
      });
    }

    const autoRes = await compactRolesInRoom({
      db,
      room: roomAuto,
      messages: longMessages,
      roles: TEST_ROLES,
      roleId: 'developer',
      actor: 'auto-context',
      auditAction: 'auto_compact_role_context',
      memoryFlusher: async () => {},
    });

    assert.equal(autoRes.ok, true);
    assert.ok(autoRes.savedTokens > 0, 'auto-compact should reduce token usage');
    // With 8 messages & default keepTailMessages=4, compactedAfterMsgId should stop at auto-m4 (leaving auto-m5..m8 live!)
    assert.equal(autoRes.compactedRoles[0].compactedAfterMsgId, 'auto-m4');
    const devAfterAuto = autoRes.contextStats.roleContexts.find((r) => r.roleId === 'developer');
    assert.equal(devAfterAuto.activeMessageCount, 4, 'auto-compact must preserve the 4 most recent tail messages');
  } finally {
    cleanup();
  }
});

// =============================================================================
// 4. createHarnessAnchoredSummarizer Integration with compactMessagesIfNeeded Stage 2
// =============================================================================

test('L1 Harness Stage 2: createHarnessAnchoredSummarizer integrates with compactMessagesIfNeeded and merges iteratively', async () => {
  const summarizer = createHarnessAnchoredSummarizer({
    roleId: 'developer',
    roleName: '开发员',
  });

  const makeHeavyTurn = (idx) => [
    {
      role: 'user',
      content: `第 ${idx} 轮需求：优化 server/lib/model-gateway/protocols.mjs，约束：禁止修改外部协议名。${'需求细节说明'.repeat(40)}`,
    },
    {
      role: 'assistant',
      content: `第 ${idx} 轮确认根因：VMID 10${idx} 返回 HTTP 502，已完成重试保护，待补充流式压测。${'排查细节'.repeat(40)}`,
    },
  ];

  const messages = [
    { role: 'system', content: '你是开发员，遵循工程规范。' },
    ...makeHeavyTurn(1),
    ...makeHeavyTurn(2),
    ...makeHeavyTurn(3),
    ...makeHeavyTurn(4),
    ...makeHeavyTurn(5),
  ];

  const stage2Out = await compactMessagesIfNeeded(messages, {
    contextWindowTokens: 1000,
    triggerRatio: 0.5,
    keepRecentMessages: 4,
    summarizer,
  });

  assert.equal(stage2Out.compacted, true);
  assert.equal(stage2Out.stage, 2);
  assert.ok(stage2Out.afterTokens < stage2Out.beforeTokens);

  const handoffMsg = stage2Out.messages[1];
  assert.equal(handoffMsg.role, 'system');
  assert.ok(handoffMsg.content.includes('[自动上下文交接摘要 · 锚点迭代'));
  assert.equal(hasAllAnchoredSections(handoffMsg.content), true);
  assert.ok(handoffMsg.content.includes('server/lib/model-gateway/protocols.mjs'));

  // Second Stage 2 compaction pass: prior anchored handoff sits in middleMessages and gets merged iteratively!
  const secondPassMessages = [
    ...stage2Out.messages,
    ...makeHeavyTurn(6),
    ...makeHeavyTurn(7),
  ];
  const stage2Pass2 = await compactMessagesIfNeeded(secondPassMessages, {
    contextWindowTokens: 1000,
    triggerRatio: 0.5,
    keepRecentMessages: 4,
    summarizer,
  });
  assert.equal(stage2Pass2.compacted, true);
  assert.equal(stage2Pass2.stage, 2);
  const handoff2 = stage2Pass2.messages[1];
  assert.equal(hasAllAnchoredSections(handoff2.content), true);
  assert.ok(handoff2.content.includes('禁止修改外部协议名'), 'earlier hard constraint must survive iterative Stage 2 compaction');
});

// =============================================================================
// 5. Defensive Gemini Empty-Enum Guard in protocols.mjs + Memory Tool Schema Audit
// =============================================================================

test('Defensive Gemini Empty-Enum Guard: sanitizes nested enums without mutating input & verifies all MEMORY_TOOL schemas are clean', () => {
  const dirtySchema = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    properties: {
      category: {
        type: 'string',
        enum: ['preference', '', 'fact', null, undefined, 'fact'],
      },
      emptyOnly: {
        type: 'string',
        enum: ['', null, undefined],
      },
      nestedList: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            mode: {
              type: 'string',
              enum: ['', 'fast', 'deep'],
            },
          },
        },
      },
      unionField: {
        anyOf: [
          { type: 'string', enum: ['', 'alpha'] },
          { type: 'string', enum: [''] },
        ],
      },
    },
  };

  const snapshotBefore = JSON.stringify(dirtySchema);

  // 5a) Gemini native sanitizer strips empty enum values, deletes empty-only enum, and removes unsupported keywords
  const geminiClean = sanitizeToolSchemaForProvider(dirtySchema, { protocol: 'gemini-native' });
  assert.equal(JSON.stringify(dirtySchema), snapshotBefore, 'must NOT mutate original schema object');
  assert.deepEqual(geminiClean.properties.category.enum, ['preference', 'fact']);
  assert.equal('enum' in geminiClean.properties.emptyOnly, false, 'empty-only enum key must be deleted');
  assert.deepEqual(geminiClean.properties.nestedList.items.properties.mode.enum, ['fast', 'deep']);
  assert.deepEqual(geminiClean.properties.unionField.anyOf[0].enum, ['alpha']);
  assert.equal('enum' in geminiClean.properties.unionField.anyOf[1], false);
  assert.equal('$schema' in geminiClean, false);
  assert.equal('additionalProperties' in geminiClean, false);
  assert.equal('additionalProperties' in geminiClean.properties.nestedList.items, false);
  assert.deepEqual(collectEmptyEnums(geminiClean), []);

  // 5b) buildGeminiNativeBody & buildOpenAiChatBody both sanitize outgoing tool declarations
  const dirtyTools = [
    {
      type: 'function',
      function: {
        name: 'demo_tool',
        description: 'Test tool with empty enum',
        parameters: dirtySchema,
      },
    },
  ];

  const geminiBody = buildGeminiNativeBody({
    model: 'gemini-2.5-flash',
    messages: [{ role: 'user', content: 'hi' }],
    tools: dirtyTools,
  });
  const gemDecl = geminiBody.tools[0].functionDeclarations[0];
  assert.deepEqual(gemDecl.parameters.properties.category.enum, ['preference', 'fact']);
  assert.equal('enum' in gemDecl.parameters.properties.emptyOnly, false);
  assert.equal('additionalProperties' in gemDecl.parameters, false);
  assert.deepEqual(collectEmptyEnums(geminiBody.tools), []);

  const openaiBody = buildOpenAiChatBody(
    {
      model: 'gemini-2.5-pro',
      messages: [{ role: 'user', content: 'hi' }],
      tools: dirtyTools,
    },
    false
  );
  const oaiParams = openaiBody.tools[0].function.parameters;
  assert.deepEqual(oaiParams.properties.category.enum, ['preference', 'fact']);
  assert.equal('enum' in oaiParams.properties.emptyOnly, false);
  assert.equal(oaiParams.additionalProperties, false, 'OpenAI-compat keeps additionalProperties');
  assert.deepEqual(collectEmptyEnums(openaiBody.tools), []);

  // Original dirtyTools remains completely unmutated
  assert.equal(JSON.stringify(dirtySchema), snapshotBefore);

  // 5c) Audit every built-in MEMORY_TOOL_DEFINITIONS and MEMORY_MCP_TOOLS schema for zero empty-string enums
  assert.ok(MEMORY_TOOL_DEFINITIONS.length > 0);
  assert.ok(MEMORY_MCP_TOOLS.length > 0);
  for (const def of MEMORY_TOOL_DEFINITIONS) {
    assert.deepEqual(
      collectEmptyEnums(def.function.parameters),
      [],
      `MEMORY_TOOL_DEFINITIONS.${def.function.name} must not contain empty enum entries`
    );
  }
  for (const mcpTool of MEMORY_MCP_TOOLS) {
    assert.deepEqual(
      collectEmptyEnums(mcpTool.inputSchema),
      [],
      `MEMORY_MCP_TOOLS.${mcpTool.name} must not contain empty enum entries`
    );
  }
});
