import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { HubDatabase } from '../server/db.mjs';
import { DshAdapter, resolveDshSchedulableModelAndEffort } from '../server/adapters/dsh.mjs';
import {
  cleanupAgentChatTimers,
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
