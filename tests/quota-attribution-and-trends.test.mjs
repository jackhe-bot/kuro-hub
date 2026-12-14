import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../server/index.mjs';
import {
  ensureModelGatewaySchema,
  createModelGatewayManager,
} from '../server/lib/model-gateway/registry.mjs';
import {
  stripModelEffortSuffix,
  aggregateLocalMetering,
  collectAllProviderQuotas,
  invalidateQuotaCache,
} from '../server/lib/model-gateway/quota.mjs';
import { createOpenAiCompatGatewayHandler } from '../server/lib/model-gateway/openai-compat-server.mjs';

function makeTmpDir(prefix = 'kuro-quota-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  });
}

function isoDaysAgo(daysAgo) {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString();
}

function setupInMemoryMeteringDb() {
  const db = new DatabaseSync(':memory:');
  ensureModelGatewaySchema(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_chat_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL DEFAULT 'room_default',
      role_id TEXT NOT NULL DEFAULT 'developer',
      sender_type TEXT NOT NULL DEFAULT 'agent',
      sender_name TEXT NOT NULL DEFAULT 'Developer',
      content TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'done',
      usage_json TEXT DEFAULT '',
      meta_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_chat_role_prefs (
      role_id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );
  `);

  const now = new Date().toISOString();
  const insertProvider = db.prepare(`
    INSERT INTO model_providers (
      id, name, preset_id, enabled, protocol, base_url, api_key_ref,
      extra_headers_json, tls_insecure, allow_no_key, admin_extension,
      quota_config_json, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, 1, ?, ?, '', '{}', 0, 1, 'none', '{"mode":"local-metering"}', ?, ?, ?)
  `);

  insertProvider.run('prov_agy_acp_bridge', 'Antigravity ACP Bridge', 'cli-acp-bridge', 'openai-chat', 'http://127.0.0.1:4101', 10, now, now);
  insertProvider.run('prov_codex_oauth', 'Codex OAuth', 'openai-codex-oauth', 'openai-codex-oauth', 'http://127.0.0.1:4102', 20, now, now);
  insertProvider.run('prov_openai_direct', 'OpenAI Direct', 'openai', 'openai-chat', 'http://127.0.0.1:4103', 30, now, now);
  insertProvider.run('prov_deepseek_direct', 'DeepSeek Direct', 'deepseek', 'openai-chat', 'http://127.0.0.1:4104', 40, now, now);

  const insertCatalog = db.prepare(`
    INSERT INTO model_catalog (
      id, provider_id, model_id, upstream_model_id, label, enabled, source,
      context_window, tags_json, input_price_per_1m, output_price_per_1m, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, 'manual', 200000, '[]', ?, ?, ?, ?)
  `);

  insertCatalog.run('mdl_1', 'prov_agy_acp_bridge', 'antigravity/claude-sonnet-5-5', 'claude-sonnet-5-5-upstream', 'Claude Sonnet 5.5', 3, 15, now, now);
  insertCatalog.run('mdl_2', 'prov_codex_oauth', 'codex/gpt-5.6-codex', 'gpt-5.6-codex', 'GPT 5.6 Codex', 2, 8, now, now);
  insertCatalog.run('mdl_3', 'prov_deepseek_direct', 'deepseek/deepseek-chat', 'deepseek-chat', 'DeepSeek Chat', 0.27, 1.1, now, now);

  db.prepare("INSERT INTO agent_chat_role_prefs (role_id, name) VALUES ('developer', '开发工程师')").run();
  return db;
}

test('stripModelEffortSuffix strips trailing effort levels case-insensitively without mangling other names', () => {
  assert.equal(stripModelEffortSuffix('antigravity/claude-sonnet-5-5-medium'), 'antigravity/claude-sonnet-5-5');
  assert.equal(stripModelEffortSuffix('antigravity/gemini-4-hydrogen-HIGH'), 'antigravity/gemini-4-hydrogen');
  assert.equal(stripModelEffortSuffix('antigravity/claude-opus-5-5-minimal'), 'antigravity/claude-opus-5-5');
  assert.equal(stripModelEffortSuffix('codex/gpt-5.6-low'), 'codex/gpt-5.6');
  assert.equal(stripModelEffortSuffix('antigravity/gemini-4-neon-xhigh'), 'antigravity/gemini-4-neon');
  assert.equal(stripModelEffortSuffix('gpt-4o-mini'), 'gpt-4o-mini');
  assert.equal(stripModelEffortSuffix('antigravity/claude-sonnet-5-5'), 'antigravity/claude-sonnet-5-5');
  assert.equal(stripModelEffortSuffix(''), '');
});

test('aggregateLocalMetering: effort-suffix attribution, canonical byModel merging, deleted legacy provider re-attribution & todayTotals', async () => {
  const db = setupInMemoryMeteringDb();
  const todayIso = new Date().toISOString();
  const twoDaysAgoIso = isoDaysAgo(2);

  const insertMsg = db.prepare(`
    INSERT INTO agent_chat_messages (id, role_id, sender_name, usage_json, meta_json, created_at)
    VALUES (?, 'developer', 'Dev', ?, ?, ?)
  `);

  // 1) Effort-suffixed model matching catalog after stripping -> prov_agy_acp_bridge (today)
  insertMsg.run(
    'm1',
    JSON.stringify({ model: 'antigravity/claude-sonnet-5-5-medium', promptTokens: 1000, completionTokens: 500, totalTokens: 1500, cachedTokens: 200 }),
    JSON.stringify({ providerId: 'prov_legacy_gateway' }),
    todayIso
  );

  // 2) Same canonical model without suffix -> merges into single byModel row with variants (today)
  insertMsg.run(
    'm2',
    JSON.stringify({ model: 'antigravity/claude-sonnet-5-5', promptTokens: 2000, completionTokens: 1000, totalTokens: 3000 }),
    JSON.stringify({}),
    todayIso
  );

  // 3) Effort-suffixed Antigravity model NOT in catalog -> smart vendor fallback (^antigravity/) -> prov_agy_acp_bridge (2 days ago)
  insertMsg.run(
    'm3',
    JSON.stringify({ model: 'antigravity/gemini-4-hydrogen-high', promptTokens: 4000, completionTokens: 1000, totalTokens: 5000 }),
    JSON.stringify({ providerId: 'prov_legacy_gateway' }),
    twoDaysAgoIso
  );

  // 4) Deleted legacy provider ID with Codex model -> re-attributed to prov_codex_oauth (today)
  insertMsg.run(
    'm4',
    JSON.stringify({ model: 'gpt-5.6-xhigh', promptTokens: 500, completionTokens: 250, totalTokens: 750 }),
    JSON.stringify({ providerId: 'prov_legacy_gateway' }),
    todayIso
  );

  // 5) Upstream model ID lookup (with effort suffix) -> prov_agy_acp_bridge (2 days ago)
  insertMsg.run(
    'm5',
    JSON.stringify({ model: 'claude-sonnet-5-5-upstream-low', promptTokens: 600, completionTokens: 400, totalTokens: 1000 }),
    JSON.stringify({}),
    twoDaysAgoIso
  );

  // 6) openai-api/ prefix fallback -> prov_openai_direct (today)
  insertMsg.run(
    'm6',
    JSON.stringify({ model: 'openai-api/gpt-4.1', promptTokens: 300, completionTokens: 200, totalTokens: 500 }),
    JSON.stringify({ providerId: 'prov_legacy_gateway' }),
    todayIso
  );

  // 7) deepseek prefix fallback -> prov_deepseek_direct (today)
  insertMsg.run(
    'm7',
    JSON.stringify({ model: 'deepseek-reasoner', promptTokens: 400, completionTokens: 100, totalTokens: 500 }),
    JSON.stringify({ providerId: 'prov_legacy_gateway' }),
    todayIso
  );

  // 8) opencode/deepseek-r1 MUST NOT match deepseek fallback -> unattributed, STILL counted in todayTokens (today)
  insertMsg.run(
    'm8',
    JSON.stringify({ model: 'opencode/deepseek-r1', promptTokens: 700, completionTokens: 300, totalTokens: 1000 }),
    JSON.stringify({}),
    todayIso
  );

  const metering = aggregateLocalMetering(db, { days: 30 });

  // Verify prov_legacy_gateway does not appear anywhere
  assert.equal(metering.providerSliceMap.has('prov_legacy_gateway'), false);

  // Verify Antigravity attribution (m1 + m2 + m3 + m5 = 1500 + 3000 + 5000 + 1000 = 10500)
  const agySlice = metering.providerSliceMap.get('prov_agy_acp_bridge');
  assert.ok(agySlice);
  assert.equal(agySlice.requests, 4);
  assert.equal(agySlice.totalTokens, 10500);
  assert.equal(agySlice.todayTokens, 4500);

  // Verify Codex, OpenAI, DeepSeek, and unattributed slices
  assert.equal(metering.providerSliceMap.get('prov_codex_oauth')?.totalTokens, 750);
  assert.equal(metering.providerSliceMap.get('prov_openai_direct')?.totalTokens, 500);
  assert.equal(metering.providerSliceMap.get('prov_deepseek_direct')?.totalTokens, 500);
  assert.equal(metering.providerSliceMap.get('unattributed')?.totalTokens, 1000);

  // Verify canonical byModel merging for antigravity/claude-sonnet-5-5
  const sonnetRow = metering.byModel.find((m) => m.modelId === 'antigravity/claude-sonnet-5-5');
  assert.ok(sonnetRow);
  assert.equal(sonnetRow.providerId, 'prov_agy_acp_bridge');
  assert.equal(sonnetRow.requests, 2);
  assert.equal(sonnetRow.totalTokens, 4500);
  assert.deepEqual(sonnetRow.variants, [
    'antigravity/claude-sonnet-5-5',
    'antigravity/claude-sonnet-5-5-medium',
  ]);
  assert.equal(
    metering.byModel.some((m) => m.modelId === 'antigravity/claude-sonnet-5-5-medium'),
    false
  );

  // Verify todayTotals includes unattributed opencode/deepseek-r1 (m1+m2+m4+m6+m7+m8 = 1500+3000+750+500+500+1000 = 7250)
  assert.equal(metering.totals.todayTokens, 7250);
  assert.equal(metering.totals.todayRequests, 6);
  assert.equal(metering.totals.totalTokens, 13250);
  assert.equal(metering.totals.requests, 8);
  assert.ok(metering.totals.todayCostUsd > 0);

  // Verify collectAllProviderQuotas exposes summary.todayTokens / todayRequests / todayCostUsd
  invalidateQuotaCache();
  const manager = createModelGatewayManager({ db });
  const quotas = await collectAllProviderQuotas({ db, registry: manager, days: 30, forceRefresh: true });
  assert.equal(quotas.summary.todayTokens, 7250);
  assert.equal(quotas.summary.todayRequests, 6);
  assert.equal(quotas.summary.todayCostUsd, metering.totals.todayCostUsd);
});

test('model_gateway_usage_logs: openai-compat-server records non-stream/stream calls and aggregateLocalMetering merges them', async () => {
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');

    if (req.url === '/v1/chat/completions') {
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Stream OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { role: 'assistant', content: 'Chat OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 200, completion_tokens: 50, total_tokens: 250 },
        })
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  const upstreamUrl = await startServer(mockUpstream);
  const db = new DatabaseSync(':memory:');
  const manager = createModelGatewayManager({ db });

  const provider = manager.upsertProvider({
    id: 'prov_test_openai',
    name: 'Test OpenAI',
    presetId: 'openai',
    protocol: 'openai-chat',
    baseUrl: upstreamUrl,
    allowNoKey: true,
    enabled: true,
  });
  manager.upsertCatalogModel(provider.id, {
    modelId: 'openai-api/gpt-4o-mini',
    label: 'GPT-4o Mini',
    inputPricePer1M: 0.15,
    outputPricePer1M: 0.6,
  });

  const compatHandler = createOpenAiCompatGatewayHandler({
    modelGateway: manager,
    allowUnauthenticated: true,
  });
  const compatServer = http.createServer(compatHandler);
  const compatUrl = await startServer(compatServer);

  try {
    // 1. Non-streaming /v1/chat/completions
    const res1 = await fetch(`${compatUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai-api/gpt-4o-mini',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    assert.equal(res1.status, 200);
    await res1.json();

    // 2. Streaming /v1/chat/completions
    const res2 = await fetch(`${compatUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai-api/gpt-4o-mini',
        stream: true,
        messages: [{ role: 'user', content: 'stream hi' }],
      }),
    });
    assert.equal(res2.status, 200);
    await res2.text();

    // 3. Non-streaming /v1/responses
    const res3 = await fetch(`${compatUrl}/v1/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai-api/gpt-4o-mini',
        input: 'responses hi',
      }),
    });
    assert.equal(res3.status, 200);
    await res3.json();

    // 4. Streaming /v1/responses
    const res4 = await fetch(`${compatUrl}/v1/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai-api/gpt-4o-mini',
        stream: true,
        input: 'responses stream hi',
      }),
    });
    assert.equal(res4.status, 200);
    await res4.text();

    // Verify 4 rows written to model_gateway_usage_logs
    const logCount = db.prepare('SELECT COUNT(*) AS cnt FROM model_gateway_usage_logs').get().cnt;
    assert.equal(logCount, 4);

    // Verify aggregateLocalMetering aggregates them even without agent_chat_messages table!
    const metering = aggregateLocalMetering(db, { days: 7 });
    assert.equal(metering.totals.requests, 4);
    assert.equal(metering.totals.totalTokens, 250 + 150 + 250 + 150);
    assert.equal(metering.totals.todayTokens, 800);
    assert.equal(metering.totals.todayRequests, 4);
    assert.equal(metering.byDay.length, 1);
    assert.equal(metering.byDay[0].totalTokens, 800);
    assert.equal(metering.providerSliceMap.get('prov_test_openai')?.totalTokens, 800);
    assert.equal(metering.byRole.length, 1);
    assert.equal(metering.byRole[0].roleId, 'gateway_external');
    assert.equal(metering.byRole[0].roleName, '外部网关调用');
  } finally {
    await closeServer(compatServer);
    await closeServer(mockUpstream);
  }
});

test('aggregateLocalMetering works cleanly on legacy DB without model_gateway_usage_logs table', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agent_chat_messages (
      id TEXT PRIMARY KEY,
      role_id TEXT,
      sender_name TEXT,
      usage_json TEXT,
      meta_json TEXT,
      created_at TEXT
    );
  `);
  db.prepare(
    'INSERT INTO agent_chat_messages (id, role_id, sender_name, usage_json, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    'legacy_1',
    'developer',
    'Dev',
    JSON.stringify({ model: 'gpt-4o-mini', promptTokens: 100, completionTokens: 50, totalTokens: 150 }),
    JSON.stringify({ providerId: 'prov_custom' }),
    new Date().toISOString()
  );

  const metering = aggregateLocalMetering(db, { days: 7 });
  assert.equal(metering.totals.requests, 1);
  assert.equal(metering.totals.totalTokens, 150);
  assert.equal(metering.totals.todayTokens, 150);
  assert.equal(metering.providerSliceMap.get('prov_custom')?.totalTokens, 150);
});

test('GET /api/agent-chat/usage backfills empty live gatewayUsage.daily from dynamicQuotas.breakdown.byDay and honors days=7 vs 30', async () => {
  const mockDsh = http.createServer((req, res) => {
    if (req.url.startsWith('/api/v1/plan-models') || req.url.startsWith('/api/v1/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ id: 'antigravity/claude-sonnet-5-5', provider: 'antigravity', available: true }] }));
      return;
    }
    if (req.url.startsWith('/api/v1/roles')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ roles: [{ id: 'developer', name: '开发工程师' }] }));
      return;
    }
    if (req.url.startsWith('/api/v1/gateway-usage') || req.url.includes('gateway-usage')) {
      // Simulate retired LiteLLM Postgres returning empty daily: [] and zero totals
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          source: 'litellm',
          status: 'unavailable',
          error: 'LiteLLM Postgres retired',
          totals: { requests: 0, totalTokens: 0 },
          models: [],
          daily: [],
        })
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  const mockDshUrl = await startServer(mockDsh);
  const tmpDir = makeTmpDir('kuro-usage-trend-');
  const token = 'trend-test-admin-token';
  const app = createApp({
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: token,
    DSH_URL: mockDshUrl,
    DSH_API_TOKEN: 'dsh-test-token',
    MODEL_GATEWAY_URL: '',
    OPENLUCKY_URL: '',
    HEADSCALE_URL: '',
    PVE_URL: '',
    CLI_UPDATER_URL: '',
    GMAIL_CONTROL_PLANE_URL: '',
  });
  const baseUrl = await startServer(app.server);

  try {
    // Configure an active provider and insert usage logs at day 0 (today), day 3, and day 15
    app.modelGateway.upsertProvider({
      id: 'prov_agy_acp_bridge',
      name: 'Antigravity ACP Bridge',
      presetId: 'cli-acp-bridge',
      protocol: 'openai-chat',
      baseUrl: 'http://127.0.0.1:4199',
      allowNoKey: true,
      enabled: true,
    });
    app.modelGateway.recordGatewayUsage({
      providerId: 'prov_agy_acp_bridge',
      modelId: 'antigravity/claude-sonnet-5-5-medium',
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
      createdAt: isoDaysAgo(0),
    });
    app.modelGateway.recordGatewayUsage({
      providerId: 'prov_agy_acp_bridge',
      modelId: 'antigravity/claude-sonnet-5-5',
      promptTokens: 2000,
      completionTokens: 1000,
      totalTokens: 3000,
      createdAt: isoDaysAgo(3),
    });
    app.modelGateway.recordGatewayUsage({
      providerId: 'prov_agy_acp_bridge',
      modelId: 'antigravity/gemini-4-hydrogen-high',
      promptTokens: 4000,
      completionTokens: 1000,
      totalTokens: 5000,
      createdAt: isoDaysAgo(15),
    });

    // Query days=7 -> should backfill 2 daily entries (today & 3 days ago), totalTokens = 4500
    const res7 = await fetch(`${baseUrl}/api/agent-chat/usage?days=7&refresh=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res7.status, 200);
    const json7 = await res7.json();
    assert.equal(json7.sourceMode, 'live');
    assert.equal(json7.gatewayStatus.status, 'ready');
    assert.equal(json7.gatewayStatus.source, 'model-gateway');
    assert.equal(json7.gatewayUsage.daily.length, 2);
    assert.equal(json7.gatewayUsage.totals.totalTokens, 4500);
    assert.ok(json7.gatewayUsage.models.some((m) => m.model === 'antigravity/claude-sonnet-5-5'));
    assert.equal(json7.dynamicQuotas.summary.todayTokens, 1500);

    // Query days=30 -> should include the 15-days-ago entry too (3 daily entries, totalTokens = 9500)
    const res30 = await fetch(`${baseUrl}/api/agent-chat/usage?days=30&refresh=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res30.status, 200);
    const json30 = await res30.json();
    assert.equal(json30.sourceMode, 'live');
    assert.equal(json30.gatewayUsage.daily.length, 3);
    assert.equal(json30.gatewayUsage.totals.totalTokens, 9500);
    assert.equal(json30.dynamicQuotas.days, 30);
    assert.equal(json30.dynamicQuotas.summary.todayTokens, 1500);
  } finally {
    await app.stop();
    await closeServer(mockDsh);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
