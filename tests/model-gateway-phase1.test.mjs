import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { loadConfig } from '../server/config.mjs';
import {
  normalizeBaseUrl,
  resolveProtocolEndpoint,
  buildRequestHeaders,
} from '../server/lib/model-gateway/protocols.mjs';
import {
  extractJsonPath,
  registerQuotaExtensionHook,
  unregisterQuotaExtensionHook,
  invalidateQuotaCache,
} from '../server/lib/model-gateway/quota.mjs';
import { callHost12GmailControlPlane } from '../server/lib/proactive-assistant.mjs';

function makeTmpDir(prefix = 'kuro-phase1-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function reqJson(baseUrl, pathname, { method = 'GET', token = '', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

test('Phase 1: URL normalization & protocol header gating (no /v1/v1, no stray x-litellm-api-key)', () => {
  assert.equal(normalizeBaseUrl('https://api.openai.com/', 'openai-chat'), 'https://api.openai.com');
  assert.equal(normalizeBaseUrl('https://api.openai.com/v1/', 'openai-chat'), 'https://api.openai.com/v1');
  assert.equal(
    resolveProtocolEndpoint('https://api.openai.com', 'openai-chat', 'models'),
    'https://api.openai.com/v1/models'
  );
  assert.equal(
    resolveProtocolEndpoint('https://api.openai.com/v1/', 'openai-chat', 'models'),
    'https://api.openai.com/v1/models'
  );
  assert.equal(
    resolveProtocolEndpoint('https://open.bigmodel.cn/api/paas/v4/', 'openai-chat', 'chat'),
    'https://open.bigmodel.cn/api/paas/v4/chat/completions'
  );
  assert.equal(
    resolveProtocolEndpoint('http://127.0.0.1:11434/v1', 'ollama-native', 'models'),
    'http://127.0.0.1:11434/api/tags'
  );

  const oaiHeaders = buildRequestHeaders({ protocol: 'openai-chat', adminExtension: 'none' }, 'sk-test-123');
  assert.equal(oaiHeaders.Authorization, 'Bearer sk-test-123');
  assert.equal(oaiHeaders['x-litellm-api-key'], undefined);

  const liteHeaders = buildRequestHeaders({ protocol: 'openai-chat', adminExtension: 'litellm-admin' }, 'sk-lite-123');
  assert.equal(liteHeaders.Authorization, 'Bearer sk-lite-123');
  assert.equal(liteHeaders['x-litellm-api-key'], 'sk-lite-123');

  const antHeaders = buildRequestHeaders({ protocol: 'anthropic-messages' }, 'sk-ant-123');
  assert.equal(antHeaders['x-api-key'], 'sk-ant-123');
  assert.ok(antHeaders['anthropic-version']);

  const gemHeaders = buildRequestHeaders({ protocol: 'gemini-native' }, 'AIza-test');
  assert.equal(gemHeaders['x-goog-api-key'], 'AIza-test');

  const ollamaHeaders = buildRequestHeaders({ protocol: 'ollama-native', allowNoKey: true }, '');
  assert.equal(ollamaHeaders.Authorization, undefined);
});

test('Phase 1: JSONPath safe extraction & prototype pollution guard', () => {
  const sample = { data: { quota: { used: 12.5, total: 100 }, items: [{ name: 'a' }, { name: 'b' }] } };
  assert.equal(extractJsonPath(sample, '$.data.quota.used'), 12.5);
  assert.equal(extractJsonPath(sample, 'data.items[1].name'), 'b');
  assert.equal(extractJsonPath(sample, '__proto__.polluted'), undefined);
  assert.equal(extractJsonPath(sample, 'constructor.prototype'), undefined);
});

test('Phase 1: Day 1 zero-config defaults — zero private IPs, unconfigured adapters, /livez & Gmail skip', async () => {
  const tmpDir = makeTmpDir('kuro-day1-');
  const cfg = loadConfig({
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'day1-secret-token',
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
    OPENLUCKY_URL: '',
    HEADSCALE_URL: '',
    PVE_URL: '',
    CLI_UPDATER_URL: '',
    GMAIL_CONTROL_PLANE_URL: '',
  });
  assert.equal(cfg.dsh.url, '');
  assert.equal(cfg.dsh.modelGatewayUrl, '');
  assert.equal(cfg.dsh.tlsInsecure, false);

  const app = createApp({
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'day1-secret-token',
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
    OPENLUCKY_URL: '',
    HEADSCALE_URL: '',
    PVE_URL: '',
    CLI_UPDATER_URL: '',
    GMAIL_CONTROL_PLANE_URL: '',
  });
  const baseUrl = await startServer(app.server);
  try {
    // Public /livez returns 200 fast without auth
    const livez = await reqJson(baseUrl, '/livez');
    assert.equal(livez.status, 200);
    assert.equal(livez.json.ok, true);

    // /api/overview reports unconfigured with zero fake alerts
    const ov = await reqJson(baseUrl, '/api/overview', { token: 'day1-secret-token' });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.integrations?.headscale?.status, 'unconfigured');
    assert.equal(ov.json.integrations?.openlucky?.status, 'unconfigured');
    assert.equal(ov.json.integrations?.pve?.status, 'unconfigured');
    assert.equal((ov.json.alerts || []).length, 0);

    // /api/health/plugins works and isolates each adapter
    const hp = await reqJson(baseUrl, '/api/health/plugins', { token: 'day1-secret-token' });
    assert.equal(hp.status, 200);
    assert.equal(hp.json.plugins?.core?.status, 'ok');
    assert.equal(hp.json.plugins?.pve?.status, 'unconfigured');
    assert.equal(hp.json.plugins?.headscale?.status, 'unconfigured');
    assert.equal(hp.json.plugins?.openlucky?.status, 'unconfigured');

    // Gmail control plane skips immediately with zero network attempt
    const gmailRes = await callHost12GmailControlPlane(app.db, { tool: 'list', args: {} });
    assert.equal(gmailRes.ok, false);
    assert.equal(gmailRes.skipped, true);
    assert.equal(gmailRes.reason, 'unconfigured');
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1 E2E: 5 wire protocols, Vault encryption, 5-slot fallback, custom MCP encryption & dynamic quota wall', async () => {
  const recordedRequests = [];
  let failPrimaryCount = 0;

  const mockUpstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = bodyText ? JSON.parse(bodyText) : {};
    } catch {
      body = {};
    }
    recordedRequests.push({ method: req.method, url: req.url, headers: req.headers, body });

    // 1. OpenAI-chat endpoints
    if (req.url === '/oai/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini', owned_by: 'openai' }, { id: 'gpt-4o', owned_by: 'openai' }] }));
      return;
    }
    if (req.url === '/oai/v1/chat/completions') {
      if (body.model === 'fail-503-model') {
        failPrimaryCount += 1;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'upstream overloaded' } }));
        return;
      }
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OpenAI!' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: 'OpenAI OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      }));
      return;
    }

    // 2. OpenAI-responses endpoints
    if (req.url === '/resp/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'o4-mini' }] }));
      return;
    }
    if (req.url === '/resp/v1/responses') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: body.model,
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Responses OK' }] }],
        usage: { input_tokens: 8, output_tokens: 3, total_tokens: 11 },
      }));
      return;
    }

    // 3. Anthropic-messages endpoints
    if (req.url === '/ant/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' }] }));
      return;
    }
    if (req.url === '/ant/v1/messages') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: body.model,
        content: [{ type: 'text', text: 'Anthropic OK' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 15, output_tokens: 6 },
      }));
      return;
    }

    // 4. Gemini-native endpoints
    if (req.url === '/gem/v1beta/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' }] }));
      return;
    }
    if (req.url.startsWith('/gem/v1beta/models/') && req.url.includes(':generateContent')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Gemini OK' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, totalTokenCount: 13 },
      }));
      return;
    }

    // 5. Ollama-native keyless endpoints
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen3:8b', size: 5000000000 }] }));
      return;
    }
    if (req.url === '/api/chat') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: body.model,
        message: { role: 'assistant', content: 'Ollama Keyless OK' },
        done: true,
        prompt_eval_count: 11,
        eval_count: 7,
      }));
      return;
    }

    // 6. Custom HTTP Quota endpoint
    if (req.url === '/custom-quota') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ wallet: { used: 42.5, total: 100, remaining: 57.5, reset_at: '2027-01-01T00:00:00Z' } }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found', url: req.url }));
  });

  const mockUrl = await startServer(mockUpstream);
  const tmpDir = makeTmpDir('kuro-gw-e2e-');
  const token = 'gw-e2e-admin-token';
  const app = createApp({
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: token,
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
  });
  const baseUrl = await startServer(app.server);

  const extHookId = 'test-ext-quota-hook';
  registerQuotaExtensionHook({
    id: extHookId,
    name: 'Test Extension Quota',
    async fetch() {
      return {
        id: extHookId,
        name: 'Test Extension Quota',
        status: 'healthy',
        mode: 'extension-hook',
        unit: 'reqs',
        used: 25,
        total: 100,
        remaining: 75,
        percentUsed: 25,
      };
    },
  });

  try {
    // 1. Fetch presets
    const presetsRes = await reqJson(baseUrl, '/api/model-gateway/presets', { token });
    assert.equal(presetsRes.status, 200);
    assert.ok(presetsRes.json.presets.length >= 15);
    assert.equal(presetsRes.json.protocols.length, 5);

    // 2. Create all 5 fixed-protocol providers via REST API
    const createOai = await reqJson(baseUrl, '/api/model-gateway/providers', {
      method: 'POST',
      token,
      body: {
        id: 'prov_oai',
        name: 'Mock OpenAI',
        presetId: 'openai',
        protocol: 'openai-chat',
        baseUrl: `${mockUrl}/oai/v1`,
        apiKey: 'sk-super-secret-openai-9999',
        quotaConfig: {
          mode: 'custom-http-quota',
          customUrl: `${mockUrl}/custom-quota`,
          usedPath: '$.wallet.used',
          totalPath: '$.wallet.total',
          remainingPath: '$.wallet.remaining',
          resetAtPath: '$.wallet.reset_at',
          unit: 'USD',
        },
      },
    });
    assert.ok([200, 201].includes(createOai.status), `unexpected status ${createOai.status}: ${createOai.text}`);
    assert.equal(createOai.json.provider.hasApiKey, true);
    assert.ok(String(createOai.json.provider.apiKeyRef).startsWith('vault://'));
    assert.equal(createOai.json.provider.apiKey, undefined);

    // Verify ZERO plaintext API key in SQLite model_providers table
    const rawRow = app.db.db.prepare('SELECT api_key_ref FROM model_providers WHERE id = ?').get('prov_oai');
    assert.ok(rawRow.api_key_ref.startsWith('vault://'));
    assert.ok(!rawRow.api_key_ref.includes('sk-super-secret-openai-9999'));

    const createResp = await reqJson(baseUrl, '/api/model-gateway/providers', {
      method: 'POST',
      token,
      body: {
        id: 'prov_resp',
        name: 'Mock Responses',
        protocol: 'openai-responses',
        baseUrl: `${mockUrl}/resp/v1`,
        apiKey: 'sk-resp-secret',
      },
    });
    assert.ok([200, 201].includes(createResp.status));

    const createAnt = await reqJson(baseUrl, '/api/model-gateway/providers', {
      method: 'POST',
      token,
      body: {
        id: 'prov_ant',
        name: 'Mock Anthropic',
        presetId: 'anthropic',
        protocol: 'anthropic-messages',
        baseUrl: `${mockUrl}/ant`,
        apiKey: 'sk-ant-secret',
      },
    });
    assert.ok([200, 201].includes(createAnt.status));

    const createGem = await reqJson(baseUrl, '/api/model-gateway/providers', {
      method: 'POST',
      token,
      body: {
        id: 'prov_gem',
        name: 'Mock Gemini',
        presetId: 'gemini',
        protocol: 'gemini-native',
        baseUrl: `${mockUrl}/gem`,
        apiKey: 'AIza-gem-secret',
      },
    });
    assert.ok([200, 201].includes(createGem.status));

    // Ollama keyless!
    const createOllama = await reqJson(baseUrl, '/api/model-gateway/providers', {
      method: 'POST',
      token,
      body: {
        id: 'prov_ollama',
        name: 'Local Ollama',
        presetId: 'ollama',
        protocol: 'ollama-native',
        baseUrl: mockUrl,
        allowNoKey: true,
      },
    });
    assert.ok([200, 201].includes(createOllama.status));

    // 3. Sync models on all 5 providers
    for (const [id, expectedModel] of [
      ['prov_oai', 'gpt-4o-mini'],
      ['prov_resp', 'o4-mini'],
      ['prov_ant', 'claude-sonnet-4-5'],
      ['prov_gem', 'gemini-2.5-flash'],
      ['prov_ollama', 'qwen3:8b'],
    ]) {
      const syncRes = await reqJson(baseUrl, `/api/model-gateway/providers/${id}/models/sync`, {
        method: 'POST',
        token,
      });
      assert.equal(syncRes.status, 200, `sync failed for ${id}: ${syncRes.text}`);
      assert.ok(syncRes.json.models.some((m) => m.modelId === expectedModel), `missing ${expectedModel} for ${id}`);
    }

    // 4. Execute completions across all 5 protocols
    const oaiOut = await app.modelGateway.chatCompletion({
      providerId: 'prov_oai',
      modelId: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(oaiOut.content, 'OpenAI OK');

    const streamDeltas = [];
    const oaiStream = await app.modelGateway.streamCompletion(
      { providerId: 'prov_oai', modelId: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] },
      (chunk) => {
        if (chunk.delta) streamDeltas.push(chunk.delta);
      }
    );
    assert.equal(streamDeltas.join(''), 'Hello OpenAI!');
    assert.equal(oaiStream.usage.totalTokens, 17);

    const respOut = await app.modelGateway.chatCompletion({
      providerId: 'prov_resp',
      modelId: 'o4-mini',
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(respOut.content, 'Responses OK');

    const antOut = await app.modelGateway.chatCompletion({
      providerId: 'prov_ant',
      modelId: 'claude-sonnet-4-5',
      messages: [{ role: 'system', content: 'be concise' }, { role: 'user', content: 'hi' }],
    });
    assert.equal(antOut.content, 'Anthropic OK');

    const gemOut = await app.modelGateway.chatCompletion({
      providerId: 'prov_gem',
      modelId: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(gemOut.content, 'Gemini OK');

    const ollamaOut = await app.modelGateway.chatCompletion({
      providerId: 'prov_ollama',
      modelId: 'qwen3:8b',
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(ollamaOut.content, 'Ollama Keyless OK');

    // 5. Configure 5-slot routing with 503 fallback chain: primary fails -> fallback succeeds!
    const slotsRes = await reqJson(baseUrl, '/api/model-gateway/slots', {
      method: 'PUT',
      token,
      body: {
        slots: {
          balanced: {
            primaryProviderId: 'prov_oai',
            primaryModelId: 'fail-503-model',
            fallbacks: [{ providerId: 'prov_ollama', modelId: 'qwen3:8b' }],
          },
          fast: {
            primaryProviderId: 'prov_oai',
            primaryModelId: 'gpt-4o-mini',
            fallbacks: [],
          },
        },
      },
    });
    assert.equal(slotsRes.status, 200);
    const fallbackOut = await app.modelGateway.chatCompletion({
      slot: 'balanced',
      messages: [{ role: 'user', content: 'trigger fallback' }],
    });
    assert.equal(failPrimaryCount, 1);
    assert.equal(fallbackOut.content, 'Ollama Keyless OK');

    // 6. Dynamic Quota Wall + /api/agent-chat/usage live mode (NO fake demo!)
    invalidateQuotaCache();
    const quotaRes = await reqJson(baseUrl, '/api/model-gateway/quotas?days=30&refresh=1', { token });
    assert.equal(quotaRes.status, 200);
    assert.equal(quotaRes.json.sourceMode, 'live');
    const oaiQuota = quotaRes.json.providers.find((p) => p.providerId === 'prov_oai');
    assert.ok(oaiQuota);
    assert.equal(oaiQuota.used, 42.5);
    assert.equal(oaiQuota.total, 100);
    assert.equal(oaiQuota.remaining, 57.5);
    assert.ok(quotaRes.json.extensions.some((e) => e.id === extHookId && e.data?.remaining === 75));

    const usageRes = await reqJson(baseUrl, '/api/agent-chat/usage?days=7', { token });
    assert.equal(usageRes.status, 200);
    assert.equal(usageRes.json.sourceMode, 'live');
    assert.ok(usageRes.json.dynamicQuotas);
    assert.ok(usageRes.json.dynamicQuotas.providers.length >= 5);

    // 7. Custom MCP Server authToken encrypted into Vault (not plaintext in settings)
    const mcpAdd = await reqJson(baseUrl, '/api/mcp-admin/servers', {
      method: 'POST',
      token,
      body: {
        id: 'test-custom-mcp',
        name: 'Test Custom MCP',
        transport: 'streamable-http',
        endpoint: `${mockUrl}/mcp`,
        authToken: 'mcp-secret-token-7777',
      },
    });
    assert.ok([200, 201].includes(mcpAdd.status));
    const rawSettingsRow = app.db.db.prepare('SELECT * FROM settings WHERE key = ?').get('mcp_custom_servers');
    const serialized = JSON.stringify(rawSettingsRow || {});
    assert.ok(serialized.includes('vault://'), 'custom MCP token should store vault:// ref');
    assert.ok(!serialized.includes('mcp-secret-token-7777'), 'custom MCP token must NOT be plaintext in settings');
  } finally {
    unregisterQuotaExtensionHook(extHookId);
    await app.stop();
    await closeServer(mockUpstream);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1: Packaging & frontend hygiene checks (Dockerfile scripts/ + /livez, zero 192.168.31.12 in UI)', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /ARG APK_MIRROR/);
  assert.match(dockerfile, /COPY .*scripts/);
  assert.match(dockerfile, /\/livez/);

  const compose = fs.readFileSync(path.join(root, 'compose.yaml'), 'utf8');
  assert.ok(!compose.includes('change-me-webhook-secret'));

  for (const rel of [
    'public/js/components/model-gateway-panel.js',
    'public/js/views/settings.js',
    'public/js/views/agent-usage.js',
    'public/js/views/agent-chat.js',
  ]) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!content.includes('192.168.31.12'), `${rel} should not hardcode 192.168.31.12`);
  }
});

test('LiteLLM master-key /key/info 404 falls back to /user/info + /spend/logs, and HubScheduler periodically syncs models', async () => {
  const { fetchProviderQuota } = await import('../server/lib/model-gateway/quota.mjs');
  const { HubScheduler } = await import('../server/scheduler.mjs');

  const todayIso = new Date().toISOString();
  const mockServer = http.createServer((req, res) => {
    if (req.url === '/key/info') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Key not found in database', code: '404' } }));
      return;
    }
    if (req.url === '/user/info') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          user_id: 'default_user_id',
          user_info: {
            user_role: 'proxy_admin',
            spend: 0.425,
            max_budget: null,
          },
        })
      );
      return;
    }
    if (req.url === '/spend/logs') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify([
          { request_id: 'r1', spend: 0.125, total_tokens: 1500, startTime: todayIso },
          { request_id: 'r2', spend: 0.3, total_tokens: 2500, startTime: '2026-01-01T00:00:00Z' },
        ])
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${mockServer.address().port}`;

  try {
    const card = await fetchProviderQuota(
      {
        id: 'prov_legacy_gateway',
        name: '默认网关 (LiteLLM 迁移)',
        presetId: 'litellm',
        protocol: 'openai-chat',
        baseUrl: mockUrl,
        adminExtension: 'litellm-admin',
        quotaConfig: { mode: 'gateway-admin-api', adapterId: 'litellm-key-info' },
      },
      'sk-master-key-test',
      { requests: 0, totalTokens: 0, todayTokens: 0, estimatedCostUsd: 0 },
      { timeoutMs: 5000 }
    );

    assert.equal(card.status, 'healthy');
    assert.equal(card.error, '');
    assert.equal(card.used, 0.425);
    assert.equal(card.details.sourceEndpoint, '/user/info');
    assert.equal(card.localUsage.requests, 2);
    assert.equal(card.localUsage.totalTokens, 4000);
    assert.equal(card.localUsage.todayTokens, 1500);

    // HubScheduler.runModelCatalogSyncTick syncs enabled providers & refreshes DSH models/quotas
    const syncedIds = [];
    let quotaInvalidated = false;
    let dshModelsCalled = false;
    let dshQuotaCalled = false;
    const sched = new HubScheduler(
      { enableScheduler: false, demoMode: false },
      { getSettings: () => ({}), pruneExpiredLogs: () => {} },
      {
        modelGateway: {
          listProviders: () => [{ id: 'p1', enabled: true }, { id: 'p2', enabled: false }],
          syncProviderModels: async (id) => {
            syncedIds.push(id);
            return { ok: true };
          },
          invalidateQuotaCache: () => {
            quotaInvalidated = true;
          },
        },
        dsh: {
          isLiveReady: () => true,
          fetchModels: async () => {
            dshModelsCalled = true;
            return [];
          },
          fetchHost12QuotaSummary: async () => {
            dshQuotaCalled = true;
            return { ok: true };
          },
        },
      }
    );
    const tickRes = await sched.runModelCatalogSyncTick();
    assert.deepEqual(syncedIds, ['p1']);
    assert.equal(quotaInvalidated, true);
    assert.equal(dshModelsCalled, true);
    assert.equal(dshQuotaCalled, true);
    assert.equal(tickRes.providersSynced, 1);
    assert.equal(tickRes.dshModelsRefreshed, true);
    assert.equal(tickRes.dshQuotaRefreshed, true);

    // DshAdapter.fetchModels merges enabled dynamic ModelGateway providers into unified catalog (SSOT)
    const { DshAdapter } = await import('../server/adapters/dsh.mjs');
    const mockDsh = new DshAdapter(
      { demoMode: true, dsh: {} },
      null,
      {
        modelGateway: {
          listProviders: () => [
            {
              id: 'prov_cli_bridge',
              name: '本地 CLI 桥接',
              presetId: 'cli-acp-bridge',
              protocol: 'openai-chat',
              baseUrl: 'http://127.0.0.1:8788/v1',
              enabled: true,
              models: [
                { id: 'cat_1', modelId: 'cli/my-custom-model', label: 'My CLI Model', enabled: true },
                { id: 'cat_2', modelId: 'cli/disabled-model', label: 'Disabled Model', enabled: false },
              ],
            },
          ],
        },
      }
    );
    const mergedModels = await mockDsh.fetchModels({ forceRefresh: true });
    const foundEnabled = mergedModels.find((m) => m.id === 'cli/my-custom-model');
    const foundDisabled = mergedModels.find((m) => m.id === 'cli/disabled-model');
    assert.ok(foundEnabled, 'dynamic provider model should appear in unified fetchModels catalog');
    assert.equal(foundEnabled.available, true);
    assert.equal(foundEnabled.dynamicProviderId, 'prov_cli_bridge');
    assert.ok(foundDisabled, 'disabled dynamic model should retain blocked state');
    assert.equal(foundDisabled.available, false);
    assert.equal(foundDisabled.blocked, true);
  } finally {
    await closeServer(mockServer);
  }
});
