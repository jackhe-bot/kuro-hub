import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import { DshAdapter, resolveDshSchedulableModelAndEffort } from '../server/adapters/dsh.mjs';
import {
  TRUNCATED_DSH_PREAMBLE_NOTE,
  cleanupAgentChatTimers,
  detectTruncatedDshPreamble,
  ensureAgentChatSchema,
  handleAgentChatRoutes,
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
