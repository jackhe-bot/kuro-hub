import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { EventEmitter } from 'node:events';
import { HubDatabase } from '../server/db.mjs';
import { DshAdapter, resolveDshSchedulableModelAndEffort } from '../server/adapters/dsh.mjs';
import {
  attachAgentChatSseClient,
  closeAllAgentChatSseClients,
} from '../server/lib/agent-chat-events.mjs';
import {
  buildUnifiedInboxFeed,
  ensureInboxSchema,
} from '../server/lib/inbox-aggregator.mjs';
import { ensureProactiveSchema } from '../server/lib/proactive-assistant.mjs';
import {
  ROOM_LIVE_SYNC_COALESCE_MS,
  TRUNCATED_DSH_PREAMBLE_NOTE,
  acpPool,
  cleanupAgentChatTimers,
  computeLiveDshSyncDelayMs,
  detectTruncatedDshPreamble,
  ensureAgentChatSchema,
  handleAgentChatRoutes,
  maybePrewarmLocalAcp,
} from '../server/routes/agent-chat.mjs';

function createTempDb(prefix = 'kuro-p0-speedup-') {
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
  return {
    dir,
    db,
    cleanup() {
      cleanupAgentChatTimers();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function sendHttp(port, { method = 'GET', path: reqPath = '/', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Connection: 'close' };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // raw
        }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('P0-1: DshAdapter enables HTTP/HTTPS Keep-Alive pooling and reuses TCP sockets', async () => {
  const seenConnections = new Set();
  const seenConnHeaders = [];
  const server = http.createServer((req, res) => {
    seenConnections.add(req.socket);
    seenConnHeaders.push(String(req.headers.connection || '').toLowerCase());
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const dsh = new DshAdapter({
    dsh: {
      url: `http://127.0.0.1:${port}`,
      apiToken: 'test-token',
      timeoutMs: 3000,
    },
  });

  try {
    assert.equal(dsh._secureAgent.keepAlive, true);
    assert.equal(dsh._insecureAgent.keepAlive, true);
    assert.equal(dsh._httpAgent.keepAlive, true);

    const r1 = await dsh._request('GET', '/ping');
    const r2 = await dsh._request('GET', '/ping');
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(seenConnections.size, 1, 'sequential requests should reuse the kept-alive socket');
    assert.ok(
      seenConnHeaders.every((h) => h !== 'close'),
      `Connection header must not be "close", got: ${seenConnHeaders.join(', ')}`
    );
  } finally {
    dsh._httpAgent?.destroy();
    dsh._secureAgent?.destroy();
    dsh._insecureAgent?.destroy();
    await new Promise((r) => server.close(r));
  }
});

test('P0-2: DshAdapter retries stale keep-alive socket once for GET but never for POST', async () => {
  let getHits = 0;
  let postHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/flaky-get') {
      getHits += 1;
      if (getHits === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, attempt: getHits }));
      return;
    }
    if (req.url === '/flaky-post') {
      postHits += 1;
      req.socket.destroy();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const dsh = new DshAdapter({
    dsh: {
      url: `http://127.0.0.1:${port}`,
      apiToken: 'test-token',
      timeoutMs: 3000,
    },
  });

  try {
    const okGet = await dsh._request('GET', '/flaky-get');
    assert.equal(okGet.ok, true);
    assert.equal(getHits, 2, 'GET should retry once on premature keep-alive socket drop');

    await assert.rejects(
      () => dsh._request('POST', '/flaky-post', { a: 1 }),
      /socket hang up|ECONNRESET/i
    );
    assert.equal(postHits, 1, 'POST must NOT auto-retry on socket drop');
  } finally {
    dsh._httpAgent?.destroy();
    dsh._secureAgent?.destroy();
    dsh._insecureAgent?.destroy();
    await new Promise((r) => server.close(r));
  }
});

test('P0-3: fetchModels runs plan + gateway calls in parallel, attaches gatewayModels, and deduplicates in-flight calls', async () => {
  const dsh = new DshAdapter({
    dsh: {
      url: 'http://127.0.0.1:1',
      apiToken: 'test-token',
      modelGatewayKey: 'gw-test-key',
      timeoutMs: 2000,
    },
  });
  let planCalls = 0;
  let gwCalls = 0;
  dsh.listPlanModels = async () => {
    planCalls += 1;
    await new Promise((r) => setTimeout(r, 80));
    return {
      source: 'remote',
      options: [{ id: 'antigravity/gemini-3-flash', label: 'Gemini 3 Flash', tier: 'fast' }],
    };
  };
  dsh.listGatewayModels = async () => {
    gwCalls += 1;
    await new Promise((r) => setTimeout(r, 80));
    return {
      available: true,
      models: ['antigravity/gemini-3-flash', 'codex/gpt-5.4'],
      catalog: [
        { id: 'antigravity/gemini-3-flash', label: 'Gemini 3 Flash' },
        { id: 'codex/gpt-5.4', label: 'GPT 5.4' },
      ],
    };
  };

  const t0 = Date.now();
  const models = await dsh.fetchModels({ forceRefresh: true });
  const elapsed = Date.now() - t0;

  assert.equal(planCalls, 1);
  assert.equal(gwCalls, 1);
  assert.ok(Array.isArray(models), 'fetchModels must still return an Array');
  assert.ok(Array.isArray(models.gatewayModels), 'fetchModels should attach non-enumerable gatewayModels');
  assert.deepEqual(models.gatewayModels, ['antigravity/gemini-3-flash', 'codex/gpt-5.4']);
  assert.ok(elapsed < 150, `Expected parallel execution (~80ms), got ${elapsed}ms`);
});

test('P0-4: fetchGeminiOfficialQuota prefers Host-12 HTTP quota bridge before spawning local agy CLI', async () => {
  const dsh = new DshAdapter({
    dsh: {
      url: 'https://192.168.31.12:4414',
      apiToken: 'test-token',
      timeoutMs: 2000,
    },
  });

  let host12Calls = 0;
  dsh.fetchHost12QuotaSummary = async () => {
    host12Calls += 1;
    return {
      updated: new Date().toISOString(),
      google: {
        status: 'ok',
        as_of: new Date().toISOString(),
        data: {
          source: 'host12-quota',
          groups: [
            {
              name: 'Gemini',
              five_hour: {
                remaining_pct: 84,
                reset_time: new Date(Date.now() + 3600_000).toISOString(),
              },
            },
          ],
        },
      },
    };
  };

  const q1 = await dsh.fetchGeminiOfficialQuota();
  assert.equal(host12Calls, 1);
  assert.equal(q1.status, 'ready');
  assert.equal(q1.source, 'host12-quota');
  assert.equal(q1.fiveHour?.remainingPct, 84);

  // Subsequent call within TTL hits memory cache without re-fetching
  const q2 = await dsh.fetchGeminiOfficialQuota();
  assert.equal(host12Calls, 1);
  assert.equal(q2.status, 'ready');
  assert.equal(q2.cached, true);
});

test('P0-5: syncLiveRoomTasks uses incremental after=<lastSeq> cursor and coalesces duplicate GET /messages polls', async () => {
  const { db, cleanup } = createTempDb();
  const afterHistory = [];
  let getTaskCalls = 0;
  let usageCalls = 0;
  let artifactCalls = 0;
  let phase = 1;

  const mockDsh = {
    isConfigured: () => true,
    isLiveReady: () => true,
    getHealth: () => ({ status: 'online' }),
    fetchRoles: async () => [{ id: 'developer', name: '开发员' }],
    fetchModels: async () => [],
    listGatewayModels: async () => ({ available: false, models: [] }),
    getTask: async (tid) => {
      getTaskCalls += 1;
      return {
        id: tid,
        status: phase === 1 ? 'running' : 'completed',
        summary: phase === 1 ? '' : 'Done!',
      };
    },
    getTaskEvents: async (_tid, after = 0) => {
      afterHistory.push(after);
      const sec = Math.floor(Date.now() / 1000);
      if (after === 0) {
        return [
          { seq: 1, status: 'running', detail: 'step 1', at: sec },
          { seq: 2, status: 'running', detail: 'step 2', at: sec },
        ];
      }
      if (after === 2) {
        return [{ seq: 3, status: 'completed', detail: 'step 3', at: sec }];
      }
      return [];
    },
    getTaskUsage: async () => {
      usageCalls += 1;
      return { totalTokens: 120 };
    },
    getTaskArtifacts: async () => {
      artifactCalls += 1;
      return [];
    },
  };

  const roomId = 'room-p0-cursor-test';
  const now = new Date().toISOString();
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, created_at, updated_at)
       VALUES (?, ?, 'dm', ?, ?)`
    )
    .run(roomId, 'Cursor Test', now, now);
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (id, room_id, sender_type, sender_id, sender_name, content, status, dsh_task_id, created_at, updated_at)
       VALUES (?, ?, 'agent', 'developer', '开发员', '', 'running', 'tid-100', ?, ?)`
    )
    .run('msg-p0-1', roomId, now, now);

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    // Poll 1: fetches initial events (after=0)
    const r1 = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    assert.equal(r1.status, 200);
    assert.equal(getTaskCalls, 1);
    assert.deepEqual(afterHistory, [0]);

    // Poll 2 (immediately within 650ms coalesce window): must coalesce, 0 new DSH calls!
    const r2 = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    assert.equal(r2.status, 200);
    assert.equal(getTaskCalls, 1, 'Immediate back-to-back GET /messages should coalesce within 650ms');
    assert.deepEqual(afterHistory, [0]);

    // Wait past 650ms coalesce window and finish task -> must pass incremental cursor after=2
    await new Promise((r) => setTimeout(r, 720));
    phase = 2;
    const r3 = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    assert.equal(r3.status, 200);
    assert.equal(getTaskCalls, 2);
    assert.deepEqual(afterHistory, [0, 2], 'Second sync must advance event cursor to after=2');
    assert.equal(usageCalls, 1);
    assert.equal(artifactCalls, 1);
    const updatedMsg = r3.json?.messages?.find((m) => m.id === 'msg-p0-1');
    assert.equal(updatedMsg?.status, 'completed');
  } finally {
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});

test('P0-6: resolveDshSchedulableModelAndEffort maps canonical gateway/router IDs to concrete DSH plan-models IDs and valid effort', () => {
  const mixedCatalog = [
    // Gateway-only unsuffixed entries (isDshSchedulable: false)
    { id: 'antigravity/gemini-4-hydrogen', available: true, isDshSchedulable: false, efforts: ['low', 'medium', 'high'] },
    { id: 'antigravity/claude-sonnet-5-5', available: true, isDshSchedulable: false, efforts: ['low', 'medium', 'high'] },
    { id: 'codex/gpt-5.6-luna', available: false, isDshSchedulable: false, efforts: [] },
    // Real DSH plan-models entries (isDshSchedulable: true)
    { id: 'antigravity/gemini-4-hydrogen-low', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'antigravity/gemini-4-hydrogen-medium', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'antigravity/gemini-4-hydrogen-high', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'antigravity/claude-sonnet-5-5-high', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'gpt-5.6-luna', available: true, isDshSchedulable: true, efforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'deepseek-flash', available: true, isDshSchedulable: true, efforts: [] },
    { id: 'deepseek-v4-pro', available: true, isDshSchedulable: true, efforts: [] },
  ];

  const r1 = resolveDshSchedulableModelAndEffort({
    modelId: 'antigravity/gemini-4-hydrogen',
    effort: 'low',
    models: mixedCatalog,
  });
  assert.equal(r1.model, 'antigravity/gemini-4-hydrogen-low');
  assert.equal(r1.effort, null);

  const r2 = resolveDshSchedulableModelAndEffort({
    modelId: 'antigravity/claude-sonnet-5-5',
    effort: 'high',
    models: mixedCatalog,
  });
  assert.equal(r2.model, 'antigravity/claude-sonnet-5-5-high');
  assert.equal(r2.effort, null);

  const r3 = resolveDshSchedulableModelAndEffort({
    modelId: 'codex/gpt-5.6-luna',
    effort: 'medium',
    models: mixedCatalog,
  });
  assert.equal(r3.model, 'gpt-5.6-luna');
  assert.equal(r3.effort, 'medium');

  const r4 = resolveDshSchedulableModelAndEffort({
    modelId: 'codex/gpt-5.6-luna',
    effort: 'none',
    models: mixedCatalog,
  });
  assert.equal(r4.model, 'gpt-5.6-luna');
  assert.equal(r4.effort, 'low');

  const r5 = resolveDshSchedulableModelAndEffort({
    modelId: 'deepseek/deepseek-chat',
    effort: 'medium',
    models: mixedCatalog,
  });
  assert.equal(r5.model, 'deepseek-flash');
  assert.equal(r5.effort, null);

  const r6 = resolveDshSchedulableModelAndEffort({
    modelId: 'deepseek/deepseek-reasoner',
    effort: 'high',
    models: mixedCatalog,
  });
  assert.equal(r6.model, 'deepseek-v4-pro');
  assert.equal(r6.effort, null);
});

test('P0-7: detectTruncatedDshPreamble catches short 1-sentence preambles without tool traces and ignores normal replies', () => {
  const lifecycleOnlyTraces = [
    { tool: 'dispatch', output: '路由说明' },
    { tool: 'queued', output: 'queued' },
    { tool: 'running', output: 'running' },
    { tool: 'completed', output: 'completed' },
  ];

  // Positive cases: short (< 48 chars) opening preamble with zero real tool traces
  assert.equal(detectTruncatedDshPreamble('我先尝试读取公开来源核查这次失败。', lifecycleOnlyTraces), true);
  assert.equal(detectTruncatedDshPreamble('我先检查一下...', []), true);
  assert.equal(detectTruncatedDshPreamble('让我先查看...', [{ tool: 'dsh_handoff', output: '已切换 DSH 12' }]), true);
  assert.equal(detectTruncatedDshPreamble('好的，我先排查一下这次构建失败。', [{ status: 'queued' }, { status: 'completed' }]), true);
  assert.equal(detectTruncatedDshPreamble('先看一下仓库配置和报错详情。', null), true);
  assert.equal(detectTruncatedDshPreamble('Let me check the workflow logs first.', lifecycleOnlyTraces), true);

  // Negative cases: real tool traces present
  assert.equal(
    detectTruncatedDshPreamble('我先尝试读取公开来源核查这次失败。', [
      ...lifecycleOnlyTraces,
      { tool: 'bash', output: 'gh run view --log-failed' },
    ]),
    false
  );
  assert.equal(
    detectTruncatedDshPreamble('我先检查一下...', [
      { tool: 'running', output: '正在拉取 GitHub Actions 运行日志' },
      { tool: 'completed', output: 'completed' },
    ]),
    false
  );

  // Negative cases: normal short answers, greetings, conclusions, bullets, code, numbers, >= 48 chars
  assert.equal(detectTruncatedDshPreamble('你好！', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('OK', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('已完成', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('当前服务运行正常。', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('我先检查一下日志，结论是超时了。', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('我先查一下，一共 3 个失败用例。', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('我先检查一下 `server.mjs`。', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('- 我先检查一下日志', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('我先检查一下日志。\n再核对配置。', lifecycleOnlyTraces), false);
  assert.equal(detectTruncatedDshPreamble('我先查一下哪个仓库？', lifecycleOnlyTraces), false);
  assert.equal(
    detectTruncatedDshPreamble(
      '我先尝试读取公开来源核查这次失败，然后结合最近提交记录、构建日志和环境变量配置给出完整根因分析报告。',
      lifecycleOnlyTraces
    ),
    false
  );
  assert.equal(
    detectTruncatedDshPreamble(`我先尝试读取公开来源核查这次失败。${TRUNCATED_DSH_PREAMBLE_NOTE}`, lifecycleOnlyTraces),
    false
  );
});

test('P0-8: syncLiveRoomTasks appends non-destructive note and meta.truncatedPreamble on premature DSH preamble completion', async () => {
  const { db, cleanup } = createTempDb('kuro-p0-preamble-');
  const mockDsh = {
    isConfigured: () => true,
    isLiveReady: () => true,
    getHealth: () => ({ status: 'online' }),
    fetchRoles: async () => [{ id: 'developer', name: '开发员' }],
    fetchModels: async () => [],
    listGatewayModels: async () => ({ available: false, models: [] }),
    getTask: async (tid) => ({
      id: tid,
      status: 'completed',
      result: {
        answer: tid === 'tid-trunc-1' ? '我先尝试读取公开来源核查这次失败。' : '已完成。',
      },
    }),
    getTaskEvents: async () => {
      const sec = Math.floor(Date.now() / 1000);
      return [
        { seq: 1, status: 'queued', detail: 'queued', at: sec },
        { seq: 2, status: 'running', detail: 'running', at: sec },
        { seq: 3, status: 'completed', detail: 'completed', at: sec },
      ];
    },
    getTaskUsage: async () => ({ totalTokens: 42 }),
    getTaskArtifacts: async () => [],
  };

  const roomId = 'room-p0-preamble-test';
  const now = new Date().toISOString();
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, created_at, updated_at)
       VALUES (?, ?, 'dm', ?, ?)`
    )
    .run(roomId, 'Preamble Test', now, now);
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (id, room_id, sender_type, sender_id, sender_name, content, status, dsh_task_id, created_at, updated_at)
       VALUES (?, ?, 'agent', 'developer', '开发员', '正在思考中…', 'running', 'tid-trunc-1', ?, ?)`
    )
    .run('msg-trunc-1', roomId, now, now);
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (id, room_id, sender_type, sender_id, sender_name, content, status, dsh_task_id, created_at, updated_at)
       VALUES (?, ?, 'agent', 'developer', '开发员', '正在思考中…', 'running', 'tid-normal-2', ?, ?)`
    )
    .run('msg-normal-2', roomId, now, now);

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    const res = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    assert.equal(res.status, 200);
    const truncMsg = res.json?.messages?.find((m) => m.id === 'msg-trunc-1');
    const normalMsg = res.json?.messages?.find((m) => m.id === 'msg-normal-2');

    assert.equal(truncMsg?.status, 'completed');
    assert.equal(
      truncMsg?.content,
      `我先尝试读取公开来源核查这次失败。${TRUNCATED_DSH_PREAMBLE_NOTE}`
    );
    assert.equal(truncMsg?.meta?.truncatedPreamble, true);

    assert.equal(normalMsg?.status, 'completed');
    assert.equal(normalMsg?.content, '已完成。');
    assert.equal(normalMsg?.meta?.truncatedPreamble, undefined);
  } finally {
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});

test('P0-9: room workState reflects waiting_for_children/working/idle and PATCH settled=true returns 409 while active', async () => {
  const { db, cleanup } = createTempDb('kuro-p0-workstate-');
  const mockDsh = {
    isConfigured: () => false,
    isLiveReady: () => false,
    getHealth: () => ({ status: 'offline' }),
    fetchRoles: async () => [{ id: 'chief', name: '小黑' }, { id: 'developer', name: '开发员' }],
    fetchModels: async () => [],
    listGatewayModels: async () => ({ available: false, models: [] }),
  };

  const parentId = 'room-workstate-parent';
  const childId = 'room-workstate-sub-1';
  const now = new Date().toISOString();
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, created_at, updated_at)
       VALUES (?, ?, 'dm', ?, ?)`
    )
    .run(parentId, 'Parent Room', now, now);
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, parent_room_id, subagent_state, archived, created_at, updated_at)
       VALUES (?, ?, 'subagent', ?, 'running', 0, ?, ?)`
    )
    .run(childId, 'Child Subagent', parentId, now, now);

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    // 1) Child subagent running -> waiting_for_children, and settled=true blocked with 409
    const list1 = await sendHttp(port, { path: '/api/agent-chat/rooms' });
    assert.equal(list1.status, 200);
    const parent1 = list1.json?.rooms?.find((r) => r.id === parentId);
    assert.equal(parent1?.runningCount, 0);
    assert.equal(parent1?.runningChildSubagentCount, 1);
    assert.equal(parent1?.workState, 'waiting_for_children');

    const settleBlockedChild = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${parentId}`,
      body: { settled: true },
    });
    assert.equal(settleBlockedChild.status, 409);
    assert.equal(
      settleBlockedChild.json?.error,
      'Agent 或子代理仍在运行中，请等待返回结果后再收起或结束对话'
    );

    // 2) Child finishes, but parent itself has a running agent message -> working, still blocked with 409
    db.db
      .prepare("UPDATE agent_chat_rooms SET subagent_state = 'standby' WHERE id = ?")
      .run(childId);
    db.db
      .prepare(
        `INSERT INTO agent_chat_messages (id, room_id, sender_type, sender_id, sender_name, content, status, created_at, updated_at)
         VALUES (?, ?, 'agent', 'chief', '小黑', '正在思考中…', 'running', ?, ?)`
      )
      .run('msg-workstate-run', parentId, now, now);

    const list2 = await sendHttp(port, { path: '/api/agent-chat/rooms' });
    const parent2 = list2.json?.rooms?.find((r) => r.id === parentId);
    assert.equal(parent2?.runningCount, 1);
    assert.equal(parent2?.runningChildSubagentCount, 0);
    assert.equal(parent2?.workState, 'working');

    const settleBlockedAgent = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${parentId}`,
      body: { settled: true },
    });
    assert.equal(settleBlockedAgent.status, 409);

    // 3) Agent finishes -> idle, settled=true succeeds with 200
    db.db
      .prepare("UPDATE agent_chat_messages SET status = 'completed', content = '已完成。' WHERE id = ?")
      .run('msg-workstate-run');

    const list3 = await sendHttp(port, { path: '/api/agent-chat/rooms' });
    const parent3 = list3.json?.rooms?.find((r) => r.id === parentId);
    assert.equal(parent3?.runningCount, 0);
    assert.equal(parent3?.runningChildSubagentCount, 0);
    assert.equal(parent3?.workState, 'idle');

    const settleOk = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${parentId}`,
      body: { settled: true },
    });
    assert.equal(settleOk.status, 200);
    assert.equal(settleOk.json?.room?.settled, true);
    assert.equal(settleOk.json?.room?.workState, 'idle');
  } finally {
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});

function createMockSseRecorder() {
  const req = new EventEmitter();
  req.setTimeout = () => {};
  req.socket = { setKeepAlive() {}, setNoDelay() {} };
  const res = new EventEmitter();
  res.writableEnded = false;
  res.destroyed = false;
  res.setTimeout = () => {};
  res.writeHead = () => {};
  res.flushHeaders = () => {};
  const frames = [];
  res.write = (chunk) => {
    const text = String(chunk || '');
    for (const block of text.split('\n\n')) {
      const lines = block.split('\n');
      let event = '';
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event: ')) event = line.slice(7).trim();
        if (line.startsWith('data: ')) dataStr += line.slice(6);
      }
      if (event && dataStr) {
        try {
          frames.push({ event, data: JSON.parse(dataStr) });
        } catch {
          frames.push({ event, data: dataStr });
        }
      }
    }
    return true;
  };
  res.end = () => {
    res.writableEnded = true;
    res.emit('close');
  };
  attachAgentChatSseClient(req, res, { user: { id: 'u1', username: 'tester' } });
  return { req, res, frames };
}

test('P0-10: syncLiveRoomTasks parses rich thought/tool_call/tool_result/progress events into traces, meta.liveStage/liveThought, and broadcasts SSE while running', async () => {
  const { db, cleanup } = createTempDb('kuro-p0-rich-events-');
  const sse = createMockSseRecorder();
  const longThought = 'A'.repeat(450);
  let phase = 1;

  const mockDsh = {
    isConfigured: () => true,
    isLiveReady: () => true,
    getHealth: () => ({ status: 'online' }),
    fetchRoles: async () => [{ id: 'developer', name: '开发员' }],
    fetchModels: async () => [],
    listGatewayModels: async () => ({ available: false, models: [] }),
    getTask: async (tid) => ({
      id: tid,
      status: phase < 3 ? 'running' : 'completed',
      result: phase < 3 ? null : { answer: '所有单测已通过。' },
    }),
    getTaskEvents: async (_tid, after = 0) => {
      const sec = Math.floor(Date.now() / 1000);
      if (phase === 1 && after === 0) {
        return [
          {
            seq: 1,
            status: 'thought',
            detail: JSON.stringify({ title: '思考过程', detail: longThought }),
            at: sec,
          },
          {
            seq: 2,
            status: 'tool_call',
            detail: JSON.stringify({
              title: '运行命令 · npm test',
              tool: 'bash',
              status: 'running',
              detail: 'npm test',
            }),
            at: sec,
          },
        ];
      }
      if (phase === 2 && after === 2) {
        return [
          {
            seq: 3,
            status: 'tool_result',
            detail: JSON.stringify({
              title: '运行命令 · npm test',
              tool: 'bash',
              status: 'completed',
              detail: '12 passed',
            }),
            at: sec + 1,
          },
          {
            seq: 4,
            status: 'progress',
            detail: JSON.stringify({
              title: '汇总最终报告',
              detail: '正在整理结论',
            }),
            at: sec + 2,
          },
        ];
      }
      if (phase === 3 && after === 4) {
        return [{ seq: 5, status: 'completed', detail: 'completed', at: sec + 3 }];
      }
      return [];
    },
    getTaskUsage: async () => ({ totalTokens: 88 }),
    getTaskArtifacts: async () => [],
  };

  const roomId = 'room-p0-rich-live';
  const now = new Date().toISOString();
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, created_at, updated_at)
       VALUES (?, ?, 'dm', ?, ?)`
    )
    .run(roomId, 'Rich Live Progress', now, now);
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (id, room_id, sender_type, sender_id, sender_name, content, status, dsh_task_id, created_at, updated_at)
       VALUES (?, ?, 'agent', 'developer', '开发员', '正在思考中…', 'running', 'tid-rich-1', ?, ?)`
    )
    .run('msg-rich-1', roomId, now, now);

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    // Phase 1: running with thought + active tool_call
    const r1 = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    assert.equal(r1.status, 200);
    const m1 = r1.json?.messages?.find((m) => m.id === 'msg-rich-1');
    assert.equal(m1?.status, 'running');
    assert.equal(m1?.traces?.length, 2);
    assert.equal(m1.traces[0].kind, 'thought');
    assert.equal(m1.traces[0].tool, 'thought');
    assert.equal(m1.traces[0].title, '思考过程');
    assert.equal(m1.traces[0].output, longThought);
    assert.equal(m1.traces[1].kind, 'tool_call');
    assert.equal(m1.traces[1].tool, 'bash');
    assert.equal(m1.traces[1].title, '运行命令 · npm test');
    assert.equal(m1.traces[1].status, 'running');
    assert.equal(m1.traces[1].output, 'npm test');
    assert.equal(m1.meta?.liveStage, '运行命令 · npm test');
    assert.equal(m1.meta?.liveThought, longThought);
    assert.equal(m1.meta?.liveThought?.length, longThought.length);

    const sseUpdates1 = sse.frames.filter(
      (f) => f.event === 'message_updated' && f.data?.messageId === 'msg-rich-1'
    );
    assert.equal(sseUpdates1.length, 1);
    assert.equal(sseUpdates1[0].data.status, 'running');
    assert.equal(sseUpdates1[0].data.liveStage, '运行命令 · npm test');
    assert.equal(sseUpdates1[0].data.thinkingText, longThought);
    assert.equal(sseUpdates1[0].data.traces?.length, 2);

    // Phase 2: still running; tool_result finishes bash and progress updates liveStage
    await new Promise((r) => setTimeout(r, 720));
    phase = 2;
    const r2 = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    assert.equal(r2.status, 200);
    const m2 = r2.json?.messages?.find((m) => m.id === 'msg-rich-1');
    assert.equal(m2?.status, 'running');
    assert.equal(m2?.traces?.length, 4);
    assert.equal(m2.traces[2].kind, 'tool_result');
    assert.equal(m2.traces[2].tool, 'bash');
    assert.equal(m2.traces[2].status, 'completed');
    assert.equal(m2.traces[2].output, '12 passed');
    assert.equal(m2.traces[3].kind, 'progress');
    assert.equal(m2.traces[3].title, '汇总最终报告');
    assert.equal(m2.meta?.liveStage, '汇总最终报告');
    assert.equal(m2.meta?.liveThought, longThought);

    const sseUpdates2 = sse.frames.filter(
      (f) => f.event === 'message_updated' && f.data?.messageId === 'msg-rich-1'
    );
    assert.equal(sseUpdates2.length, 2);
    assert.equal(sseUpdates2[1].data.liveStage, '汇总最终报告');
    assert.equal(sseUpdates2[1].data.traces?.length, 4);

    // Phase 3: completed -> liveStage cleared, liveThought preserved
    await new Promise((r) => setTimeout(r, 720));
    phase = 3;
    const r3 = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    assert.equal(r3.status, 200);
    const m3 = r3.json?.messages?.find((m) => m.id === 'msg-rich-1');
    assert.equal(m3?.status, 'completed');
    assert.equal(m3?.content, '所有单测已通过。');
    assert.equal(m3?.meta?.liveStage, undefined);
    assert.equal(m3?.meta?.liveThought, longThought);
  } finally {
    closeAllAgentChatSseClients();
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});

test('P0-11: deleting a linked tracking room clears inbox_item_state.linked_room_id and buildUnifiedInboxFeed self-heals stale room refs', async () => {
  const { db, cleanup } = createTempDb('kuro-p0-delete-linked-room-');
  ensureProactiveSchema(db);
  ensureInboxSchema(db);
  const sse = createMockSseRecorder();

  const mockDsh = {
    isConfigured: () => false,
    isLiveReady: () => false,
    getHealth: () => ({ status: 'offline' }),
    fetchRoles: async () => [{ id: 'chief', name: '小黑' }],
    fetchModels: async () => [],
    listGatewayModels: async () => ({ available: false, models: [] }),
  };

  const now = new Date().toISOString();
  const roomId = 'room-linked-track-del';
  const itemKey1 = 'loop:open-loop-del-1';
  const itemKey2 = 'loop:open-loop-stale-2';

  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, created_at, updated_at)
       VALUES (?, ?, 'dm', ?, ?)`
    )
    .run(roomId, 'Inbox Tracking Room', now, now);

  // Seed two open loops so they appear in buildUnifiedInboxFeed
  db.db
    .prepare(
      `INSERT INTO assistant_open_loops (id, title, detail, status, due_at, created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?)`
    )
    .run('open-loop-del-1', '排查磁盘告警', 'PVE 存储池告警', now, now, now);
  db.db
    .prepare(
      `INSERT INTO assistant_open_loops (id, title, detail, status, due_at, created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?)`
    )
    .run('open-loop-stale-2', '核对备份日志', '昨日备份核对', now, now, now);

  // Item 1 points to the existing room we will delete via DELETE /api/agent-chat/rooms/:id
  db.db
    .prepare(
      `INSERT INTO inbox_item_state (item_key, status, linked_room_id, linked_todo_id, meta_json, updated_at)
       VALUES (?, 'in_progress', ?, 'todo-1', '{}', ?)`
    )
    .run(itemKey1, roomId, now);

  // Item 2 points to a non-existent (already deleted) room to verify buildUnifiedInboxFeed self-healing
  db.db
    .prepare(
      `INSERT INTO inbox_item_state (item_key, status, linked_room_id, linked_todo_id, meta_json, updated_at)
       VALUES (?, 'in_progress', 'room-already-gone-404', 'todo-gone', '{}', ?)`
    )
    .run(itemKey2, now);

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    // 1. Delete tracking room via HTTP API
    const delRes = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${roomId}`,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json?.ok, true);

    // Verify inbox_item_state row was cleanly reset in SQLite
    const row1 = db.db
      .prepare('SELECT status, linked_room_id, linked_todo_id FROM inbox_item_state WHERE item_key = ?')
      .get(itemKey1);
    assert.equal(row1?.status, 'pending');
    assert.equal(row1?.linked_room_id, '');
    assert.equal(row1?.linked_todo_id, '');

    // Verify notifications_updated SSE event was emitted
    const notifEvt = sse.frames.find(
      (f) => f.event === 'notifications_updated' && f.data?.roomId === roomId
    );
    assert.ok(notifEvt, 'DELETE room must emit notifications_updated SSE event');

    // 2. Verify buildUnifiedInboxFeed never exposes a dead/404 linkedSession for either item
    const feed = buildUnifiedInboxFeed(db, { includeResolved: true, limit: 100 });
    const feedItem1 = feed.items.find((it) => it.key === itemKey1);
    const feedItem2 = feed.items.find((it) => it.key === itemKey2);

    assert.ok(feedItem1);
    assert.equal(feedItem1.status, 'pending');
    assert.equal(feedItem1.linkedRoomId, '');
    assert.equal(feedItem1.linkedSession, null);

    assert.ok(feedItem2);
    assert.equal(feedItem2.status, 'pending');
    assert.equal(feedItem2.linkedRoomId, '');
    assert.equal(feedItem2.linkedSession, null);

    // Verify stale row in DB was also self-healed
    const row2 = db.db
      .prepare('SELECT status, linked_room_id, linked_todo_id FROM inbox_item_state WHERE item_key = ?')
      .get(itemKey2);
    assert.equal(row2?.status, 'pending');
    assert.equal(row2?.linked_room_id, '');
    assert.equal(row2?.linked_todo_id, '');
  } finally {
    closeAllAgentChatSseClients();
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});

test('P0-12: adaptive fast-polling (120ms first tick, 250/450/800ms backoff, 180ms coalesce), parallel multi-room sync & message_delta SSE', async () => {
  assert.equal(ROOM_LIVE_SYNC_COALESCE_MS, 180);
  assert.equal(computeLiveDshSyncDelayMs({ now: 10_000, startedAt: 8_000, lastDeltaAt: 0 }), 250);
  assert.equal(computeLiveDshSyncDelayMs({ now: 20_000, startedAt: 10_000, lastDeltaAt: 0 }), 450);
  assert.equal(computeLiveDshSyncDelayMs({ now: 40_000, startedAt: 10_000, lastDeltaAt: 0 }), 800);
  // Recent delta resets adaptive delay back to fast 250ms
  assert.equal(computeLiveDshSyncDelayMs({ now: 40_000, startedAt: 10_000, lastDeltaAt: 38_000 }), 250);

  const { db, cleanup } = createTempDb('kuro-p0-adaptive-pump-');
  const sse = createMockSseRecorder();
  const inFlightTasks = new Set();
  let maxParallelGetTask = 0;
  let firstTickAt = 0;

  const mockDsh = {
    isConfigured: () => true,
    isLiveReady: () => true,
    isModelGatewayChatReady: () => false,
    getHealth: () => ({ status: 'online' }),
    fetchRoles: async () => [{ id: 'developer', name: '开发员', defaultModel: 'antigravity/gemini-4-neon' }],
    fetchModels: async () => [{ id: 'antigravity/gemini-4-neon', available: true, isDshSchedulable: true }],
    resolveAcpModel: async () => 'antigravity/gemini-4-neon',
    listGatewayModels: async () => ({ available: false, models: [] }),
    createTask: async () => ({ id: 'tid-pump-room-a' }),
    getTask: async (tid) => {
      if (!firstTickAt) firstTickAt = Date.now();
      inFlightTasks.add(tid);
      if (inFlightTasks.size > maxParallelGetTask) {
        maxParallelGetTask = inFlightTasks.size;
      }
      await new Promise((r) => setTimeout(r, 80));
      inFlightTasks.delete(tid);
      return { id: tid, status: 'running', summary: '' };
    },
    getTaskEvents: async (tid, after = 0) => {
      if (after > 0) return [];
      const sec = Math.floor(Date.now() / 1000);
      return [
        {
          seq: 1,
          status: 'progress',
          detail: JSON.stringify({ title: `处理 ${tid}`, detail: '正在执行中' }),
          at: sec,
        },
      ];
    },
    getTaskUsage: async () => null,
    getTaskArtifacts: async () => [],
  };

  const now = new Date().toISOString();
  const roomA = 'room-pump-a';
  const roomB = 'room-pump-b';
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, default_role_id, created_at, updated_at)
       VALUES (?, ?, 'dm', 'developer', ?, ?)`
    )
    .run(roomA, 'Pump Room A', now, now);
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, default_role_id, created_at, updated_at)
       VALUES (?, ?, 'dm', 'developer', ?, ?)`
    )
    .run(roomB, 'Pump Room B', now, now);
  // Seed already-active DSH task in Room B before triggering Room A
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (id, room_id, sender_type, sender_id, sender_name, role_id, content, status, dsh_task_id, created_at, updated_at)
       VALUES (?, ?, 'agent', 'developer', '开发员', 'developer', '正在思考中…', 'running', 'tid-pump-room-b', ?, ?)`
    )
    .run('msg-pump-b', roomB, now, now);

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    const t0 = Date.now();
    const postRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomA}/messages`,
      body: { content: '检查节点状态', disableSemanticDispatch: true },
    });
    assert.equal(postRes.status, 201);
    const createdMsgId = postRes.json?.agentMessages?.[0]?.id;
    assert.ok(createdMsgId);

    // Wait up to 850ms (below legacy 900ms setInterval, tolerant of full-suite CPU contention) for first fast tick to sync BOTH rooms in parallel
    const deadline = Date.now() + 850;
    while (Date.now() < deadline) {
      const deltas = sse.frames.filter((f) => f.event === 'message_delta');
      if (deltas.length >= 2) break;
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.ok(firstTickAt > 0, 'adaptive pump should fire first tick promptly');
    assert.ok(
      firstTickAt - t0 < 850,
      `Expected initial tick well below legacy 900ms interval, got ${firstTickAt - t0}ms`
    );
    assert.equal(maxParallelGetTask, 2, 'active rooms should sync in parallel inside runLiveDshSyncTick');

    const deltaForA = sse.frames.find(
      (f) => f.event === 'message_delta' && f.data?.messageId === createdMsgId
    );
    assert.ok(deltaForA, 'running DSH task with progress delta must emit lightweight message_delta SSE');
    assert.equal(deltaForA.data.status, 'running');
    assert.equal(deltaForA.data.liveStage, '处理 tid-pump-room-a');
    assert.equal(deltaForA.data.content, undefined, 'placeholder content should be omitted from message_delta');

    const updatedForA = sse.frames.find(
      (f) => f.event === 'message_updated' && f.data?.messageId === createdMsgId
    );
    assert.ok(updatedForA, 'message_updated SSE should be emitted');
    assert.equal(typeof updatedForA.data.content, 'string');
    assert.equal(updatedForA.data.meta?.liveStage, '处理 tid-pump-room-a');
  } finally {
    closeAllAgentChatSseClients();
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});

test('P0-13: syncLiveRoomTasks delivers terminal content immediately without blocking on slow getTaskUsage/getTaskArtifacts', async () => {
  const { db, cleanup } = createTempDb('kuro-p0-nonblocking-terminal-');
  const sse = createMockSseRecorder();
  let usageStarted = false;
  let usageFinished = false;
  let artifactsStarted = false;
  let artifactsFinished = false;
  let releasePostHooks;
  const postHooksGate = new Promise((resolve) => {
    releasePostHooks = resolve;
  });

  const mockDsh = {
    isConfigured: () => true,
    isLiveReady: () => true,
    getHealth: () => ({ status: 'online' }),
    fetchRoles: async () => [{ id: 'developer', name: '开发员' }],
    fetchModels: async () => [],
    listGatewayModels: async () => ({ available: false, models: [] }),
    getTask: async (tid) => ({
      id: tid,
      status: 'completed',
      result: { answer: '极速终态交付内容，无需等待慢速 usage/artifacts 查询。' },
    }),
    getTaskEvents: async () => [{ seq: 1, status: 'completed', detail: 'completed', at: Math.floor(Date.now() / 1000) }],
    getTaskUsage: async () => {
      usageStarted = true;
      await postHooksGate;
      usageFinished = true;
      return { totalTokens: 777, inputTokens: 500, outputTokens: 277 };
    },
    getTaskArtifacts: async () => {
      artifactsStarted = true;
      await postHooksGate;
      artifactsFinished = true;
      return [{ title: 'Async Remote Report', kind: 'markdown', content: '# Report\nOK' }];
    },
  };

  const roomId = 'room-nonblocking-term';
  const now = new Date().toISOString();
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, created_at, updated_at)
       VALUES (?, ?, 'dm', ?, ?)`
    )
    .run(roomId, 'Nonblocking Terminal', now, now);
  db.db
    .prepare(
      `INSERT INTO agent_chat_messages (id, room_id, sender_type, sender_id, sender_name, role_id, content, status, dsh_task_id, created_at, updated_at)
       VALUES (?, ?, 'agent', 'developer', '开发员', 'developer', '正在思考中…', 'running', 'tid-nb-1', ?, ?)`
    )
    .run('msg-nb-1', roomId, now, now);

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    const t0 = Date.now();
    const r1 = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    const elapsed = Date.now() - t0;

    assert.equal(r1.status, 200);
    assert.equal(usageStarted, true);
    assert.equal(artifactsStarted, true);
    assert.equal(usageFinished, false, 'terminal HTTP response must return before slow getTaskUsage finishes');
    assert.equal(artifactsFinished, false, 'terminal HTTP response must return before slow getTaskArtifacts finishes');
    const m1 = r1.json?.messages?.find((m) => m.id === 'msg-nb-1');
    assert.equal(m1?.status, 'completed');
    assert.equal(m1?.content, '极速终态交付内容，无需等待慢速 usage/artifacts 查询。');

    const immediateEvt = sse.frames.find(
      (f) => f.event === 'message_updated' && f.data?.messageId === 'msg-nb-1' && f.data?.status === 'completed'
    );
    assert.ok(immediateEvt, 'immediate terminal message_updated SSE must be emitted');
    assert.equal(immediateEvt.data.content, '极速终态交付内容，无需等待慢速 usage/artifacts 查询。');
    assert.ok(immediateEvt.data.meta && typeof immediateEvt.data.meta === 'object');

    // Release gated background post-hooks and wait for persistence
    releasePostHooks();
    await new Promise((r) => setTimeout(r, 120));
    const rowAfter = db.db
      .prepare('SELECT usage_json FROM agent_chat_messages WHERE id = ?')
      .get('msg-nb-1');
    assert.equal(JSON.parse(rowAfter.usage_json)?.totalTokens, 777);
    const artRow = db.db
      .prepare('SELECT title FROM agent_chat_artifacts WHERE message_id = ?')
      .get('msg-nb-1');
    assert.equal(artRow?.title, 'Async Remote Report');
    const enrichedEvt = sse.frames.find(
      (f) => f.event === 'message_updated' && f.data?.messageId === 'msg-nb-1' && f.data?.usage?.totalTokens === 777
    );
    assert.ok(enrichedEvt, 'background enrichment should emit follow-up message_updated with usage');
  } finally {
    closeAllAgentChatSseClients();
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});

test('P0-14: pre-dispatch overlaps semantic + models prefetch (reusing preloadedModels), records timings, and parallelizes multi-role createTask', async () => {
  const { db, cleanup } = createTempDb('kuro-p0-overlap-parallel-');
  let fetchModelsCalls = 0;
  let preflightInFlight = 0;
  let maxPreflightConcurrency = 0;
  let createTaskInFlight = 0;
  let maxCreateTaskConcurrency = 0;
  const createTaskRoles = [];

  const mockDsh = {
    isConfigured: () => true,
    isLiveReady: () => true,
    isModelGatewayChatReady: () => false,
    getHealth: () => ({ status: 'online' }),
    fetchRoles: async () => [
      { id: 'developer', name: '开发员', defaultModel: 'antigravity/gemini-4-neon', enabled: true },
      { id: 'operator', name: '运维员', defaultModel: 'antigravity/gemini-4-neon', enabled: true },
    ],
    fetchModels: async () => {
      fetchModelsCalls += 1;
      preflightInFlight += 1;
      if (preflightInFlight > maxPreflightConcurrency) {
        maxPreflightConcurrency = preflightInFlight;
      }
      await new Promise((r) => setTimeout(r, 80));
      preflightInFlight -= 1;
      return [{ id: 'antigravity/gemini-4-neon', available: true, isDshSchedulable: true }];
    },
    resolveAcpModel: async () => 'antigravity/gemini-4-neon',
    listGatewayModels: async () => ({ available: false, models: [] }),
    createTask: async (spec) => {
      createTaskInFlight += 1;
      if (createTaskInFlight > maxCreateTaskConcurrency) {
        maxCreateTaskConcurrency = createTaskInFlight;
      }
      const roleHint = spec?.role || (String(spec?.prompt || '').includes('运维员') ? 'operator' : 'developer');
      createTaskRoles.push(roleHint);
      await new Promise((r) => setTimeout(r, 90));
      createTaskInFlight -= 1;
      return { id: `tid-${roleHint}-${createTaskRoles.length}` };
    },
  };

  const roomId = 'room-overlap-multi-role';
  const now = new Date().toISOString();
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, default_role_id, member_role_ids_json, created_at, updated_at)
       VALUES (?, ?, 'channel', 'developer', ?, ?, ?)`
    )
    .run(roomId, 'Multi-Role Parallel', JSON.stringify(['developer', 'operator']), now, now);

  const semanticCaller = async () => {
    preflightInFlight += 1;
    if (preflightInFlight > maxPreflightConcurrency) {
      maxPreflightConcurrency = preflightInFlight;
    }
    await new Promise((r) => setTimeout(r, 80));
    preflightInFlight -= 1;
    return JSON.stringify({
      dispatchMode: 'single_1v1',
      executionTarget: 'dsh_agent',
      primaryRoleId: 'developer',
      supportRoleIds: ['operator'],
      modelTier: 'L2',
      taskKind: 'ops',
      needsPostReview: false,
      reason: 'parallel_overlap_test',
    });
  };

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
        semanticDispatchLlmCaller: semanticCaller,
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    const t0 = Date.now();
    const res = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      body: { content: '@开发员 @运维员 请协同排查网关超时与内存占用' },
    });
    const totalElapsed = Date.now() - t0;

    assert.equal(res.status, 201);
    assert.equal(fetchModelsCalls, 1, 'preloadedModels must be reused without a second fetchModels() call');
    assert.equal(maxPreflightConcurrency, 2, 'fetchModels and dispatchSemantics must overlap concurrently');
    assert.equal(maxCreateTaskConcurrency, 2, 'multi-role dsh.createTask calls must run concurrently');
    assert.ok(totalElapsed < 800, `Expected bounded overlapped preflight + parallel createTask, got ${totalElapsed}ms`);

    const agentMsgs = res.json?.agentMessages || [];
    assert.equal(agentMsgs.length, 2);
    assert.deepEqual(
      agentMsgs.map((m) => m.roleId),
      ['developer', 'operator'],
      'agentMessages order must stay deterministic'
    );
    for (const m of agentMsgs) {
      assert.equal(m.status, 'queued');
      assert.ok(m.meta?.timings && typeof m.meta.timings === 'object', 'meta.timings must be recorded');
      assert.ok(Number.isFinite(m.meta.timings.semanticMs));
      assert.ok(Number.isFinite(m.meta.timings.preflightMs));
      assert.ok(m.meta.timings.createTaskMs >= 70, `Expected createTaskMs >= 70, got ${m.meta.timings.createTaskMs}`);
    }
  } finally {
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});

test('P0-15: local_acp is reachable even when liveReady=true, rehydrates nativeSessionId across turns, persists acpTimings, and guards prewarm by execution_mode', async () => {
  const { db, cleanup } = createTempDb('kuro-p0-local-acp-wire-');
  let dshCreateTaskCalls = 0;

  const mockDsh = {
    isConfigured: () => true,
    isLiveReady: () => true,
    isModelGatewayChatReady: () => false,
    getEffectiveConfig: () => ({ executionMode: 'dsh_acp' }),
    getPublicConfig: () => ({ mode: 'live', executionMode: 'dsh_acp' }),
    getHealth: () => ({ status: 'online' }),
    fetchRoles: async () => [{ id: 'developer', name: '开发员', defaultModel: 'antigravity/gemini-4-neon', enabled: true }],
    fetchModels: async () => [{ id: 'antigravity/gemini-4-neon', available: true, isDshSchedulable: true }],
    resolveAcpModel: async () => 'antigravity/gemini-4-neon',
    listGatewayModels: async () => ({ available: false, models: [] }),
    createTask: async () => {
      dshCreateTaskCalls += 1;
      return { id: 'should-never-be-called' };
    },
  };

  // Prewarm safety: NEVER prewarm in dsh_acp / dsh_role mode
  assert.equal(maybePrewarmLocalAcp(db, mockDsh), false);

  const origRunPrompt = acpPool.runPrompt.bind(acpPool);
  const origPrewarm = typeof acpPool.prewarm === 'function' ? acpPool.prewarm.bind(acpPool) : null;
  const capturedRunArgs = [];
  let prewarmCalls = 0;

  acpPool.prewarm = async () => {
    prewarmCalls += 1;
    return { warmed: 1 };
  };
  acpPool.runPrompt = async (opts) => {
    capturedRunArgs.push({
      sessionKey: opts.sessionKey,
      nativeSessionId: opts.nativeSessionId || '',
    });
    return {
      text: `Local ACP Reply #${capturedRunArgs.length}`,
      thinkingText: '',
      traces: [],
      stopReason: 'end_turn',
      sessionId: opts.nativeSessionId || 'native-rehydrate-sid-42',
      wireSource: capturedRunArgs.length === 1 ? 'warm_pool' : 'session_pool',
      usedIncrementalDelta: capturedRunArgs.length > 1,
      confirmedModel: 'gemini-4-neon',
      confirmedThoughtLevel: 'medium',
      timings: { totalMs: 37, spawnMs: 0, promptMs: 35 },
    };
  };

  const roomId = 'room-local-acp-live-override';
  const now = new Date().toISOString();
  db.db
    .prepare(
      `INSERT INTO agent_chat_rooms (id, name, kind, default_role_id, created_at, updated_at)
       VALUES (?, ?, 'dm', 'developer', ?, ?)`
    )
    .run(roomId, 'Local ACP Live Override', now, now);

  const appServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await handleAgentChatRoutes({
        req,
        res,
        url,
        pathname: url.pathname,
        db,
        dsh: mockDsh,
        user: { username: 'tester' },
      });
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end('not found');
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const { port } = appServer.address();

  try {
    // Switch executionMode to local_acp via PUT /config -> triggers non-blocking prewarm
    const cfgRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      body: { executionMode: 'local_acp' },
    });
    assert.equal(cfgRes.status, 200);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(prewarmCalls >= 1, 'switching executionMode to local_acp should trigger prewarm');

    // Turn 1: liveReady is TRUE, but explicit local_acp must route to local_acp and NOT call dsh.createTask!
    const t1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      body: { content: '帮我分析当前项目目录结构', disableSemanticDispatch: true },
    });
    assert.equal(t1.status, 201);
    assert.equal(dshCreateTaskCalls, 0, 'local_acp mode must NOT fall into DSH createTask even when liveReady=true');
    const msg1Id = t1.json?.agentMessages?.[0]?.id;
    assert.equal(t1.json?.agentMessages?.[0]?.meta?.executionMode, 'local_acp');

    // Wait for async scheduleLocalAcpExecution to complete
    await new Promise((r) => setTimeout(r, 60));
    const poll1 = await sendHttp(port, { path: `/api/agent-chat/rooms/${roomId}/messages` });
    const done1 = poll1.json?.messages?.find((m) => m.id === msg1Id);
    assert.equal(done1?.status, 'completed');
    assert.equal(done1?.content, 'Local ACP Reply #1');
    assert.equal(done1?.meta?.acpSessionId, 'native-rehydrate-sid-42');
    assert.equal(done1?.meta?.acpTimings?.totalMs, 37);
    assert.equal(capturedRunArgs[0]?.nativeSessionId, '');

    // Turn 2: must rehydrate persisted nativeSessionId from SQLite!
    const t2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      body: { content: '继续补充模块依赖图', disableSemanticDispatch: true },
    });
    assert.equal(t2.status, 201);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(capturedRunArgs.length, 2);
    assert.equal(
      capturedRunArgs[1]?.nativeSessionId,
      'native-rehydrate-sid-42',
      'Turn 2 must pass persisted nativeSessionId to acpPool.runPrompt'
    );
    assert.equal(capturedRunArgs[1]?.sessionKey, capturedRunArgs[0]?.sessionKey);
    assert.equal(dshCreateTaskCalls, 0);
  } finally {
    acpPool.runPrompt = origRunPrompt;
    if (origPrewarm) {
      acpPool.prewarm = origPrewarm;
    } else {
      delete acpPool.prewarm;
    }
    await new Promise((r) => appServer.close(r));
    cleanup();
  }
});
