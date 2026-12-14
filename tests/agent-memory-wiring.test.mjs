import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../server/config.mjs';
import { HubDatabase } from '../server/db.mjs';
import { DshAdapter, buildAcpTaskSpec } from '../server/adapters/dsh.mjs';
import {
  assembleCacheFriendlyMessages,
  compactMessagesIfNeeded,
  runAgentLoop,
} from '../core/server/agent-harness/index.mjs';
import {
  clearProactiveTimers,
  createConcern,
  createMemory,
  createOpenLoop,
  ensureProactiveSchema,
  listMemories,
  saveProactiveConfig,
} from '../server/lib/proactive-assistant.mjs';
import {
  askInboxItem,
  buildUnifiedInboxFeed,
  ensureInboxSchema,
} from '../server/lib/inbox-aggregator.mjs';
import { ensureNotificationSchema } from '../server/lib/assistant-notifications.mjs';
import {
  cleanupAgentChatTimers,
  ensureAgentChatSchema,
  handleAgentChatRoutes,
  packHistoryTurnsByBudget,
} from '../server/routes/agent-chat.mjs';
import {
  MCP_SCOPES,
  createMcpToken,
  ensureMcpSchema,
  getMcpToolsCatalog,
  handleMcpProtocolRoutes,
} from '../server/routes/mcp.mjs';

function createTempEnv(prefix = 'kuro-mem-wiring-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const config = loadConfig({
    skipDotEnv: true,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
  });
  const db = new HubDatabase(config);
  ensureProactiveSchema(db);
  ensureAgentChatSchema(db);
  ensureNotificationSchema(db);
  ensureInboxSchema(db);
  ensureMcpSchema(db);
  return {
    dir,
    config,
    db,
    cleanup() {
      clearProactiveTimers();
      cleanupAgentChatTimers();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function startJsonServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        await handler(req, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err?.message || err) }));
        }
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function readReqBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('waitFor timed out');
}

// ============================================================================
// 1. buildAcpTaskSpec preserves long-term memory block when promptContext > 25k
// ============================================================================
test('1. buildAcpTaskSpec preserves long-term memory block even when promptContext exceeds 25,000 chars', () => {
  const headNoise = `[房间头部信息]\n${'A'.repeat(11000)}`;
  const memoryBlock = [
    '[小黑主动中枢上下文（仅供参考，勿编造未提及事实）]',
    '[全局个人习惯摘要]',
    '- 用户偏好极简中文结论，先给结论再给命令',
    '[长期记忆]',
    '- 生产环境禁止直接执行 DROP TABLE 或未经确认的重启',
    '【用户手写动态关注清单】',
    '- 优先关注 homelab-pve-01 磁盘 SMART 告警',
  ].join('\n');
  const tailNoise = `[最近对话记录]\n${'Z'.repeat(14500)}\n用户最近问：检查一下 WAF 状态`;

  const oversizedContext = `${headNoise}\n\n${memoryBlock}\n\n${tailNoise}`;
  assert.ok(oversizedContext.length > 25000, 'promptContext fixture must exceed 25,000 chars');

  const spec = buildAcpTaskSpec({
    role: { id: 'chief', name: '小黑', title: '总管', desc: '全局统筹' },
    promptContext: oversizedContext,
    userContent: '帮我查一下当前 PVE 状态并按我的偏好输出',
    acpModelId: 'antigravity/gemini-4-neon',
    permissionMode: 'full_access',
  });

  assert.ok(spec.prompt.length <= 16000, `spec.prompt (${spec.prompt.length}) must stay within 16000 chars`);
  assert.ok(spec.prompt.includes('[全局个人习惯摘要]'), 'must preserve global memory summary header');
  assert.ok(
    spec.prompt.includes('生产环境禁止直接执行 DROP TABLE'),
    'must preserve long-term memory rule in middle of oversized context'
  );
  assert.ok(
    spec.prompt.includes('优先关注 homelab-pve-01 磁盘 SMART 告警'),
    'must preserve hand-written focus instructions'
  );
  assert.ok(spec.prompt.includes('[用户指令]'), 'must still preserve user instruction block');
  assert.ok(spec.prompt.includes('帮我查一下当前 PVE 状态并按我的偏好输出'));
});

// ============================================================================
// 2. inbox_task room with kind='assistant' & default_role_id='developer'
//    does NOT leak chief private concerns / focusInstructions / openLoops
// ============================================================================
test('2. inbox_task assistant room with developer role does NOT leak chief concerns, focusInstructions, or openLoops', async () => {
  const env = createTempEnv('kuro-boundary-');
  const capturedRequests = [];
  const gwMock = await startJsonServer(async (req, res) => {
    const raw = await readReqBody(req);
    const body = raw ? JSON.parse(raw) : {};
    capturedRequests.push({ url: req.url, body });
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'antigravity/gemini-4-neon' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-boundary-1',
        model: body.model || 'antigravity/gemini-4-neon',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '已完成代码排查。' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 },
      })
    );
  });

  let apiSrv = null;
  try {
    // Seed chief-private focusInstructions, concern, openLoop + global & developer memories
    saveProactiveConfig(env.db, {
      focusInstructions: 'CHIEF_PRIVATE_FOCUS_SECRET_9911',
    });
    createConcern(env.db, {
      title: 'CHIEF_PRIVATE_CONCERN_BILLING_8822',
      criteria: '关注个人账单与信用卡还款',
      sources: ['gmail'],
      notifyLevel: 'proactive_chat',
      priority: 'high',
    });
    createOpenLoop(env.db, {
      title: 'CHIEF_PRIVATE_OPENLOOP_7733',
      detail: '周五前核对家庭宽带发票',
      priority: 'high',
    });
    createMemory(env.db, {
      scope: 'global',
      category: 'preference',
      content: 'GLOBAL_PREF_BRIEF_CHINESE_4455',
    });
    createMemory(env.db, {
      scope: 'role',
      roleId: 'developer',
      category: 'project',
      content: 'DEV_ROLE_MEMORY_ESM_NODE22_6677',
    });

    // Create an inbox_task room with kind='assistant' and default_role_id='developer'
    const ts = new Date().toISOString();
    const inboxTaskRoomId = 'room-inbox-dev-test';
    env.db.db
      .prepare(
        `INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, dsh_conversation_id,
          pinned, kind, origin, parent_room_id, spawned_by_msg_id, session_group_id,
          archived, last_read_at, created_at, updated_at
        ) VALUES (
          ?, '自动处理 · CI 失败', 'test', 'developer', '["chief","developer"]',
          1, 0, 12000, 180,
          30, 'developer', ?, 'conv-inbox-dev',
          0, 'assistant', 'inbox_task', 'room-assistant-main', '', 'room-assistant-main',
          0, '', ?, ?
        )`
      )
      .run(inboxTaskRoomId, ts, ts, ts);

    const dsh = new DshAdapter(env.config, env.db);
    dsh.saveConfig({
      enabled: false,
      baseUrl: '',
      modelGatewayUrl: gwMock.baseUrl,
      modelGatewayKey: 'test-gw-key',
      defaultAcpModel: 'antigravity/gemini-4-neon',
    });

    apiSrv = await startJsonServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        method: req.method,
        db: env.db,
        config: env.config,
        dsh,
        user: { username: 'admin', role: 'admin' },
      });
      if (!handled) {
        res.writeHead(404);
        res.end('not found');
      }
    });

    process.env.KURO_DISABLE_SEMANTIC_DISPATCH = '1';
    const sendRes = await fetch(`${apiSrv.baseUrl}/api/agent-chat/rooms/${inboxTaskRoomId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '@developer 请帮我排查一下单元测试失败原因',
      }),
    });
    assert.equal(sendRes.status, 201);
    const sendJson = await sendRes.json();
    const agentMsgId = sendJson.agentMessages[0].id;
    assert.equal(sendJson.agentMessages[0].roleId, 'developer');

    await waitFor(() => {
      const row = env.db.db.prepare('SELECT status FROM agent_chat_messages WHERE id = ?').get(agentMsgId);
      return row?.status === 'completed';
    });

    const chatCalls = capturedRequests.filter((r) => r.url === '/v1/chat/completions');
    assert.ok(chatCalls.length >= 1, 'expected at least 1 gateway completion request');
    const allPromptText = chatCalls[0].body.messages.map((m) => String(m.content || '')).join('\n');

    // MUST NOT leak chief-only private data
    assert.equal(
      allPromptText.includes('CHIEF_PRIVATE_FOCUS_SECRET_9911'),
      false,
      'developer in inbox_task room must NOT receive chief focusInstructions'
    );
    assert.equal(
      allPromptText.includes('CHIEF_PRIVATE_CONCERN_BILLING_8822'),
      false,
      'developer in inbox_task room must NOT receive chief concerns'
    );
    assert.equal(
      allPromptText.includes('CHIEF_PRIVATE_OPENLOOP_7733'),
      false,
      'developer in inbox_task room must NOT receive chief openLoops'
    );

    // MUST still receive global + developer memories
    assert.ok(
      allPromptText.includes('GLOBAL_PREF_BRIEF_CHINESE_4455'),
      'developer should still receive global personal preference'
    );
    assert.ok(
      allPromptText.includes('DEV_ROLE_MEMORY_ESM_NODE22_6677'),
      'developer should still receive developer-scoped memory'
    );

    // Verify /btw for non-hub role ('creator') STILL gets global memory & does NOT leak chief concerns
    const creatorRoomId = 'room-dm-creator-btw';
    env.db.db
      .prepare(
        `INSERT INTO agent_chat_rooms (
          id, name, description, default_role_id, member_role_ids_json,
          auto_egm_review, team_mode, context_budget_tokens, continuous_window_sec,
          idle_split_minutes, last_active_role_id, last_user_msg_at, dsh_conversation_id,
          pinned, kind, origin, parent_room_id, spawned_by_msg_id, session_group_id,
          archived, last_read_at, created_at, updated_at
        ) VALUES (
          ?, '创作私聊', 'test', 'creator', '["creator"]',
          0, 0, 12000, 180,
          30, 'creator', ?, 'conv-creator',
          0, 'dm', 'manual', '', '', '',
          0, '', ?, ?
        )`
      )
      .run(creatorRoomId, ts, ts, ts);

    const beforeBtwCount = capturedRequests.filter((r) => r.url === '/v1/chat/completions').length;
    const btwRes = await fetch(`${apiSrv.baseUrl}/api/agent-chat/rooms/${creatorRoomId}/btw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '我平时偏好怎样的回答风格？' }),
    });
    assert.equal(btwRes.status, 200);
    const btwCalls = capturedRequests.filter((r) => r.url === '/v1/chat/completions').slice(beforeBtwCount);
    assert.ok(btwCalls.length >= 1, 'expected /btw to invoke gateway');
    const btwSysText = btwCalls[0].body.messages.map((m) => String(m.content || '')).join('\n');
    assert.ok(
      btwSysText.includes('GLOBAL_PREF_BRIEF_CHINESE_4455'),
      '/btw for non-hub role creator must still receive global memory'
    );
    assert.equal(
      btwSysText.includes('CHIEF_PRIVATE_FOCUS_SECRET_9911'),
      false,
      '/btw for creator must NOT leak chief focusInstructions'
    );
  } finally {
    delete process.env.KURO_DISABLE_SEMANTIC_DISPATCH;
    if (apiSrv) await apiSrv.close();
    await gwMock.close();
    env.cleanup();
  }
});

// ============================================================================
// 3. askInboxItem injects buildProactivePromptContext into system prompt
// ============================================================================
test('3. askInboxItem injects buildProactivePromptContext into system prompt and chatMessages', async () => {
  const env = createTempEnv('kuro-inbox-ask-');
  try {
    createMemory(env.db, {
      scope: 'global',
      category: 'preference',
      content: 'INBOX_ASK_MEMORY_TZ_SHANGHAI_3141',
    });
    saveProactiveConfig(env.db, {
      focusInstructions: 'INBOX_ASK_FOCUS_CLOUDFLARE_RENEWAL_2718',
    });
    createOpenLoop(env.db, {
      title: '核对 Cloudflare 域名续费账单',
      detail: '确认本月账单是否已自动扣款',
      priority: 'high',
    });

    const feed = buildUnifiedInboxFeed(env.db, { includeResolved: true, limit: 50 });
    assert.ok(feed.items.length >= 1, 'expected at least one inbox item');
    const targetItem = feed.items[0];

    let capturedLlmArgs = null;
    const askRes = await askInboxItem(env.db, targetItem.key, {
      prompt: '这条账单我之前有什么习惯或重点关注吗？',
      llmCaller: async (args) => {
        capturedLlmArgs = args;
        return { ok: true, content: '已结合你的偏好与重点关注核对完毕。', modelUsed: 'mock-triage' };
      },
    });

    assert.equal(askRes.ok, true);
    assert.ok(capturedLlmArgs, 'expected llmCaller to be invoked');
    assert.ok(
      capturedLlmArgs.systemPrompt.includes('INBOX_ASK_MEMORY_TZ_SHANGHAI_3141'),
      'askInboxItem systemPrompt must inject global memory'
    );
    assert.ok(
      capturedLlmArgs.systemPrompt.includes('INBOX_ASK_FOCUS_CLOUDFLARE_RENEWAL_2718'),
      'askInboxItem systemPrompt must inject chief focusInstructions'
    );
    assert.ok(
      capturedLlmArgs.messages[0].content.includes('INBOX_ASK_MEMORY_TZ_SHANGHAI_3141'),
      'chatMessages[0] must include proactive memory context'
    );
  } finally {
    env.cleanup();
  }
});

// ============================================================================
// 4. Harness Compaction + Budget-Aware History + KV Prompt Cache Assembly
// ============================================================================
test('4. packHistoryTurnsByBudget, assembleCacheFriendlyMessages, and runAgentLoop compaction work cleanly', async () => {
  // 4a. Budget-aware history packing respects contextBudgetTokens (clamped [6, 40])
  const thirtyTurns = Array.from({ length: 30 }, (_, idx) => ({
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: `Turn ${idx + 1}: ` + '测试上下文内容'.repeat(12),
  }));
  const largePacked = packHistoryTurnsByBudget(thirtyTurns, 32000);
  assert.equal(largePacked.length, 30, 'large budget should pack all 30 turns (no longer capped at 10!)');

  const smallPacked = packHistoryTurnsByBudget(thirtyTurns, 1200);
  assert.ok(
    smallPacked.length >= 6 && smallPacked.length < 30,
    `small budget should pack between 6 and 29 turns, got ${smallPacked.length}`
  );
  assert.equal(smallPacked[smallPacked.length - 1].content, thirtyTurns[29].content, 'newest turn must be preserved');

  // 4b. KV cache-friendly assembly: static prefix at [0], history in middle, dynamic before user
  const assembled = assembleCacheFriendlyMessages({
    staticSystemSections: ['你是小黑。', '[长期记忆工具] 说明'],
    dynamicContextSections: ['[当前面板实时数据快照] CPU 12%', '[全局个人习惯摘要] 简洁回答'],
    historyTurns: [
      { role: 'user', content: '上一轮问题' },
      { role: 'assistant', content: '上一轮回答' },
    ],
    userMessage: { role: 'user', content: '最新问题' },
  });
  assert.equal(assembled.length, 5);
  assert.equal(assembled[0].role, 'system');
  assert.ok(assembled[0].content.includes('你是小黑'));
  assert.equal(assembled[1].role, 'user');
  assert.equal(assembled[2].role, 'assistant');
  assert.equal(assembled[3].role, 'system');
  assert.ok(assembled[3].content.includes('[本轮动态上下文]'));
  assert.equal(assembled[4].role, 'user');
  assert.equal(assembled[4].content, '最新问题');

  // 4c. runAgentLoop with compaction auto-compacts bulky tool results across rounds
  let roundCallCount = 0;
  let secondRoundMessages = null;
  const loopRes = await runAgentLoop({
    roomId: 'room-compact-test',
    messageId: 'msg-compact-1',
    model: 'test-model',
    messages: assembled,
    tools: [
      {
        type: 'function',
        function: {
          name: 'big_reader',
          description: 'Returns large log text',
          parameters: { type: 'object', properties: {} },
        },
      },
    ],
    compaction: {
      enabled: true,
      contextWindowTokens: 1200,
      triggerRatio: 0.5,
      keepRecentMessages: 4,
    },
    modelCall: async ({ round, messages }) => {
      roundCallCount += 1;
      if (round === 0) {
        return {
          content: '',
          toolCalls: [
            { id: 'tc_1', type: 'function', function: { name: 'big_reader', arguments: '{}' } },
          ],
          model: 'test-model',
          latencyMs: 10,
        };
      }
      if (round === 1) {
        return {
          content: '',
          toolCalls: [
            { id: 'tc_2', type: 'function', function: { name: 'big_reader', arguments: '{"page":2}' } },
          ],
          model: 'test-model',
          latencyMs: 10,
        };
      }
      secondRoundMessages = messages.map((m) => ({ ...m }));
      return { content: '压缩后继续完成分析。', toolCalls: [], model: 'test-model', latencyMs: 10 };
    },
    toolExecutor: async () => ({
      result: { ok: true, summary: '日志读取成功', data: 'LOG_LINE_DATA '.repeat(400) },
    }),
  });

  assert.equal(loopRes.aborted, false);
  assert.equal(roundCallCount, 3);
  assert.ok(Array.isArray(secondRoundMessages));
  // Verify either stage 1 pruned older tool result or stage 2 folded middle turns
  const hasCompactedArtifact = secondRoundMessages.some(
    (m) =>
      String(m.content || '').includes('旧工具结果已自动折叠') ||
      String(m.content || '').includes('自动上下文交接摘要')
  );
  assert.equal(hasCompactedArtifact, true, 'runAgentLoop compaction must compact oversized multi-turn context');

  // Verify direct compactMessagesIfNeeded sanity
  const compCheck = await compactMessagesIfNeeded(assembled, { contextWindowTokens: 128000, triggerRatio: 0.75 });
  assert.equal(compCheck.compacted, false);
});

// ============================================================================
// 5. memory_save / memory_search / memory_delete wired in BOTH agent-chat & MCP
// ============================================================================
test('5a. agent-chat.mjs wires memory_save/search/delete into gatewayTools and executes memory_save end-to-end', async () => {
  const env = createTempEnv('kuro-gw-memtool-');
  const seenToolNames = new Set();
  let gwCallIndex = 0;

  const gwMock = await startJsonServer(async (req, res) => {
    const raw = await readReqBody(req);
    const body = raw ? JSON.parse(raw) : {};
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'antigravity/gemini-4-neon' }] }));
      return;
    }
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
    if (hasTools) {
      for (const t of body.tools) {
        if (t?.function?.name) seenToolNames.add(t.function.name);
      }
      gwCallIndex += 1;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (hasTools && gwCallIndex === 1) {
      // Round 0: model invokes memory_save
      res.end(
        JSON.stringify({
          id: 'chatcmpl-mem-1',
          model: body.model || 'antigravity/gemini-4-neon',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'call_mem_save_1',
                    type: 'function',
                    function: {
                      name: 'memory_save',
                      arguments: JSON.stringify({
                        content: '用户喜欢每次汇报都用三点式极简中文结论',
                        category: 'preference',
                        scope: 'global',
                      }),
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        })
      );
      return;
    }
    // Round 1 (or non-tool helper call): final confirmation reply
    res.end(
      JSON.stringify({
        id: 'chatcmpl-mem-2',
        model: body.model || 'antigravity/gemini-4-neon',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '好的，已经帮你记住这个偏好。' },
            finish_reason: 'stop',
          },
        ],
      })
    );
  });

  let apiSrv = null;
  try {
    const dsh = new DshAdapter(env.config, env.db);
    dsh.saveConfig({
      enabled: false,
      baseUrl: '',
      modelGatewayUrl: gwMock.baseUrl,
      modelGatewayKey: 'test-gw-key',
      defaultAcpModel: 'antigravity/gemini-4-neon',
    });

    apiSrv = await startJsonServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        method: req.method,
        db: env.db,
        config: env.config,
        dsh,
        user: { username: 'admin', role: 'admin' },
      });
      if (!handled) {
        res.writeHead(404);
        res.end('not found');
      }
    });

    process.env.KURO_DISABLE_SEMANTIC_DISPATCH = '1';
    const sendRes = await fetch(`${apiSrv.baseUrl}/api/agent-chat/rooms/room-assistant-main/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '记住：以后给我汇报进度时，优先用三点式极简中文结论' }),
    });
    assert.equal(sendRes.status, 201);
    const sendJson = await sendRes.json();
    const agentMsgId = sendJson.agentMessages[0].id;

    await waitFor(() => {
      const row = env.db.db.prepare('SELECT status FROM agent_chat_messages WHERE id = ?').get(agentMsgId);
      return row?.status === 'completed';
    });

    const completedRow = env.db.db
      .prepare('SELECT status, content, meta_json FROM agent_chat_messages WHERE id = ?')
      .get(agentMsgId);
    assert.equal(
      seenToolNames.has('memory_save'),
      true,
      `gatewayTools must expose memory_save (gwCallIndex=${gwCallIndex}, seen=[${[...seenToolNames].join(',')}], mode=${completedRow?.meta_json?.slice(0, 220)})`
    );
    assert.equal(seenToolNames.has('memory_search'), true, 'gatewayTools must expose memory_search');
    assert.equal(seenToolNames.has('memory_delete'), true, 'gatewayTools must expose memory_delete');

    const savedMemories = listMemories(env.db, { scope: 'global', status: 'active' });
    assert.ok(
      savedMemories.some((m) => m.content.includes('三点式极简中文结论')),
      'memory_save tool call inside agent-chat loop must persist memory to DB'
    );
  } finally {
    delete process.env.KURO_DISABLE_SEMANTIC_DISPATCH;
    if (apiSrv) await apiSrv.close();
    await gwMock.close();
    env.cleanup();
  }
});

test('5b. server/routes/mcp.mjs exposes memory tools for write/full tokens, preserves legacy read count=25 & catalog=56, and executes CRUD with role isolation', async () => {
  const env = createTempEnv('kuro-mcp-memtool-');
  let mcpSrv = null;
  try {
    // Legacy catalog count must remain untouched (56)
    assert.equal(getMcpToolsCatalog().length, 56);

    const readTok = createMcpToken(env.db, { name: 'ro-mem-test', scopes: ['read'] }).rawToken;
    const fullTok = createMcpToken(env.db, { name: 'full-mem-test', scopes: [...MCP_SCOPES] }).rawToken;

    mcpSrv = await startJsonServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const handled = await handleMcpProtocolRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        method: req.method,
        db: env.db,
        config: env.config,
        user: null,
      });
      if (!handled) {
        res.writeHead(404);
        res.end('not found');
      }
    });

    const rpc = async (token, payload, extraHeaders = {}) => {
      const r = await fetch(`${mcpSrv.baseUrl}/api/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...extraHeaders,
        },
        body: JSON.stringify(payload),
      });
      return { status: r.status, body: await r.json() };
    };

    // 1. Read-only token tools/list still returns exactly 25 tools
    const roList = await rpc(readTok, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(roList.status, 200);
    assert.equal(roList.body.result.tools.length, 25);

    // 2. Full-scope token tools/list includes memory_save, memory_search, memory_delete
    const fullList = await rpc(fullTok, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const fullNames = new Set(fullList.body.result.tools.map((t) => t.name));
    assert.equal(fullNames.has('memory_save'), true);
    assert.equal(fullNames.has('memory_search'), true);
    assert.equal(fullNames.has('memory_delete'), true);

    // 3. Call memory_save as operator (role-scoped) via X-Homenet-Role
    const saveRes = await rpc(
      fullTok,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'memory_save',
          arguments: {
            content: '运维变更前必须先在 pve-01 做快照并检查 WAF 日志',
            category: 'routine',
            scope: 'role',
          },
        },
      },
      { 'X-Homenet-Role': 'operator' }
    );
    assert.equal(saveRes.body.result.isError, false);
    const savePayload = JSON.parse(saveRes.body.result.content[0].text);
    assert.equal(savePayload.ok, true);
    assert.equal(savePayload.memory.roleId, 'operator');
    const savedId = savePayload.memory.id;

    // 4. Operator can search and find its own role memory; chief cannot read operator's private role memory
    const opSearch = await rpc(
      fullTok,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'memory_search', arguments: { query: 'pve-01 快照' } },
      },
      { 'X-Homenet-Role': 'operator' }
    );
    const opSearchPayload = JSON.parse(opSearch.body.result.content[0].text);
    assert.equal(opSearchPayload.ok, true);
    assert.ok(opSearchPayload.memories.some((m) => m.id === savedId));

    const chiefSearch = await rpc(
      fullTok,
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'memory_search', arguments: { query: 'pve-01 快照' } },
      },
      { 'X-Homenet-Role': 'chief' }
    );
    const chiefSearchPayload = JSON.parse(chiefSearch.body.result.content[0].text);
    assert.equal(
      chiefSearchPayload.memories.some((m) => m.id === savedId),
      false,
      'chief must NOT read operator role-scoped memory via MCP'
    );

    // 5. Read-only token is denied memory_save, but can call memory_search
    const roDeny = await rpc(readTok, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'memory_save', arguments: { content: '不应被只读令牌写入', scope: 'global' } },
    });
    assert.equal(roDeny.body.result.isError, true);

    // 6. Operator deletes its memory via memory_delete
    const delRes = await rpc(
      fullTok,
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'memory_delete', arguments: { memoryId: savedId } },
      },
      { 'X-Homenet-Role': 'operator' }
    );
    assert.equal(delRes.body.result.isError, false);
    const delPayload = JSON.parse(delRes.body.result.content[0].text);
    assert.equal(delPayload.ok, true);
    assert.equal(delPayload.deleted, true);
  } finally {
    if (mcpSrv) await mcpSrv.close();
    env.cleanup();
  }
});
