import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../server/config.mjs';
import { createApp } from '../server/index.mjs';
import {
  BUILTIN_DSH_ROLES,
  DEFAULT_ACP_MODEL,
  DshAdapter,
  GEMINI_QUOTA_COOLDOWN_MS,
  buildAcpTaskSpec,
  decoratePlanModels,
  fetchGeminiOfficialQuota,
  parseAgyUsageOutput,
  pickPreferredAcpModel,
} from '../server/adapters/dsh.mjs';
import {
  ASSISTANT_ROOM_ID,
  DEFAULT_ROOM_ID,
  allocateSubagentSeq,
  assembleRoomContext,
  buildProviderQuotas,
  computeRoleContexts,
  deriveSpawnedChannelName,
  ensureAgentChatSchema,
  evaluateAssistantChannelSpawn,
  evaluateAutoDivider,
  resolveInFlightPolicy,
  resolveRouting,
} from '../server/routes/agent-chat.mjs';
import { AcpPoolManager, resolveAcpSpawnSpec } from '../server/adapters/acp-client.mjs';

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type'] && typeof body === 'object' && !Buffer.isBuffer(body)) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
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
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function loginSession(port, username = 'admin', password = 'TestPassword123!') {
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(res.status, 200);
  const cookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean);
  const sess = cookies.find((c) => c.startsWith('homenet_session='));
  assert.ok(sess, 'expected session cookie');
  return sess.split(';')[0];
}

function createTestApp(dir, extraOverrides = {}) {
  return createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    ...extraOverrides,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startMockDshServer(expectedToken = 'dsh-secret-token-123456') {
  const requests = [];
  const tasks = new Map();
  let taskSeq = 1;

  const server = http.createServer(async (req, res) => {
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'authentication required' }));
      return;
    }

    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? JSON.parse(rawBody) : {};
    const url = new URL(req.url, 'http://127.0.0.1');
    const idempotencyKey = req.headers['idempotency-key'] || '';

    requests.push({
      method: req.method,
      path: url.pathname + url.search,
      idempotencyKey,
      body,
    });

    const respond = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'POST' && url.pathname === '/v1/tasks/desk') {
      assert.match(String(idempotencyKey), /^[a-zA-Z0-9_.-]{1,100}$/);
      const { op, args = {} } = body;
      if (op === 'bootstrap') {
        return respond(200, { pending: 1, tasks: [{ id: 't0' }], chats: [{ id: 'c0' }] });
      }
      if (op === 'plan-models') {
        return respond(200, {
          goalLimit: 6000,
          options: [
            { id: 'gpt-5', provider: 'gpt', available: false, reason: '未订阅', efforts: ['low', 'high'] },
            { id: 'gpt-5-codex', provider: 'openai', available: true, reason: '', efforts: ['low', 'high'] },
            { id: 'deepseek/deepseek-chat', provider: 'deepseek', available: true, reason: '', efforts: [] },
            { id: 'antigravity/gemini-4-neon', provider: 'antigravity', executor: 'google', available: true, reason: '', efforts: ['low', 'medium', 'high'] },
            { id: 'antigravity/gemini-4-carbon', provider: 'antigravity', executor: 'google', available: true, reason: '', efforts: ['low', 'medium', 'high'] },
            { id: 'antigravity/gemini-4-hydrogen', provider: 'antigravity', executor: 'google', available: true, reason: '', efforts: ['low', 'medium'] },
            { id: 'antigravity/gemini-2.5-pro', provider: 'antigravity', executor: 'google', available: true, reason: '', efforts: [] },
            { id: 'antigravity/gemini-2.5-flash', provider: 'antigravity', executor: 'google', available: true, reason: '', efforts: [] },
          ],
        });
      }
      if (op === 'gateway-usage') {
        const reqDays = Number(args.days || 7);
        return respond(200, {
          source: 'litellm',
          period: { days: reqDays, start: '2026-11-28', end: '2026-12-04', timezone: 'Asia/Shanghai', endExclusive: '2026-12-05' },
          status: 'ready',
          totals: {
            requests: 42,
            successfulRequests: 38,
            failedRequests: 4,
            inputTokens: 84000,
            outputTokens: 26000,
            totalTokens: 110000,
            cacheReadTokens: 33600,
            cacheWriteTokens: 6000,
            cacheEligibleInputTokens: 84000,
            cacheReadSamples: 25,
            cacheWriteSamples: 8,
            cacheHitRate: 0.4,
          },
          models: [
            {
              model: 'antigravity/gemini-4-neon',
              requests: 26,
              successfulRequests: 26,
              failedRequests: 0,
              inputTokens: 52000,
              outputTokens: 18000,
              totalTokens: 70000,
              cacheReadTokens: 24000,
              cacheWriteTokens: 4000,
              cacheEligibleInputTokens: 52000,
              cacheHitRate: 0.4615,
            },
            {
              model: 'deepseek/deepseek-chat',
              requests: 10,
              successfulRequests: 10,
              failedRequests: 0,
              inputTokens: 24000,
              outputTokens: 6000,
              totalTokens: 30000,
              cacheReadTokens: 9600,
              cacheWriteTokens: 2000,
              cacheEligibleInputTokens: 24000,
              cacheHitRate: 0.4,
            },
            {
              model: 'gpt-5-codex',
              requests: 6,
              successfulRequests: 2,
              failedRequests: 4,
              inputTokens: 8000,
              outputTokens: 2000,
              totalTokens: 10000,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              cacheEligibleInputTokens: 8000,
              cacheHitRate: 0,
            },
          ],
          daily: [
            { date: '2026-12-03', requests: 20, successfulRequests: 18, failedRequests: 2, inputTokens: 40000, outputTokens: 12000, totalTokens: 52000, cacheReadTokens: 16000, cacheWriteTokens: 3000, cacheEligibleInputTokens: 40000, cacheHitRate: 0.4 },
            { date: '2026-12-04', requests: 22, successfulRequests: 20, failedRequests: 2, inputTokens: 44000, outputTokens: 14000, totalTokens: 58000, cacheReadTokens: 17600, cacheWriteTokens: 3000, cacheEligibleInputTokens: 44000, cacheHitRate: 0.4 },
          ],
        });
      }
      if (op === 'task-resume-quota') {
        return respond(200, { ok: true, id: args.id, status: 'queued' });
      }
      if (op === 'task-member-model') {
        return respond(200, { ok: true, id: args.id, role: args.role || '', model: args.model || '', effort: args.effort || null });
      }
      if (op === 'profiles') {
        return respond(200, {
          items: [
            { id: 'qx-11112222333344445555666677778888', name: '网络架构师', desc: '远端自定义角色', definition: '负责家庭网络规划', avatar: 'net' },
          ],
        });
      }
      if (op === 'profile') {
        return respond(200, { ok: true, id: args.id });
      }
      if (op === 'rules') {
        return respond(200, { grants: [{ asset: 'nas', operation: 'access' }], editable: true, registered: true });
      }
      if (op === 'task-detail') {
        return respond(200, { id: args.id, detail: 'mock-detail' });
      }
      if (op === 'task-guide') {
        return respond(200, { ok: true, id: args.id, text: args.text });
      }
      if (op === 'task-artifacts') {
        return respond(200, { items: [{ title: 'DSH 执行产物', kind: 'markdown', content: '# Live Artifact\nOK' }] });
      }
      if (op === 'task-usage') {
        return respond(200, { inputTokens: 320, outputTokens: 180, totalTokens: 500 });
      }
      return respond(400, { error: `unknown desk op ${op}` });
    }

    if (req.method === 'POST' && url.pathname === '/v1/tasks') {
      assert.match(String(idempotencyKey), /^[a-zA-Z0-9_.-]{1,100}$/);
      // Enforce real DSH schedule_model.validate_spec rule!
      if ('scheduled_model' in body) {
        const extraKeys = Object.keys(body).filter((k) => !['prompt', 'role', 'scheduled_model', 'ttl'].includes(k));
        if (extraKeys.length > 0) {
          return respond(400, { error: `scheduled model runs only accept a text prompt (unexpected: ${extraKeys.join(',')})` });
        }
        const smKeys = Object.keys(body.scheduled_model || {}).sort().join(',');
        if (smKeys !== 'effort,model') {
          return respond(400, { error: 'invalid schedule model configuration' });
        }
      }
      const tid = String(taskSeq++).padStart(32, 'a');
      tasks.set(tid, {
        id: tid,
        status: 'running',
        digest: 'digest-' + tid.slice(0, 8),
        spec: body,
        result: null,
      });
      return respond(200, { id: tid });
    }

    const taskMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)(?:\/([^/]+))?$/);
    if (taskMatch) {
      const tid = taskMatch[1];
      const sub = taskMatch[2] || '';
      const task = tasks.get(tid);
      if (!task) return respond(404, { error: 'task not found' });

      if (req.method === 'GET' && !sub) {
        return respond(200, task);
      }
      if (req.method === 'GET' && sub === 'dashboard') {
        return respond(200, { status: task.status, summary: 'EGM 双路复核完成', review: { summary: 'Passed' } });
      }
      if (req.method === 'GET' && sub === 'events') {
        return respond(200, [{ seq: 1, status: task.status, detail: 'step executed', at: Math.floor(Date.now() / 1000) }]);
      }
      if (req.method === 'GET' && sub === 'plan') {
        return respond(200, { steps: [{ id: 's1', title: '执行任务', status: task.status }] });
      }
      if (req.method === 'POST' && sub === 'decision') {
        assert.match(String(idempotencyKey), /^[a-zA-Z0-9_.-]{1,100}$/);
        task.status = body.decision === 'approve' ? 'queued' : 'denied';
        return respond(200, { id: tid, status: task.status, scope: body.scope });
      }
      if (req.method === 'POST' && sub === 'feedback') {
        assert.match(String(idempotencyKey), /^[a-zA-Z0-9_.-]{1,100}$/);
        return respond(200, { id: tid, status: 'queued' });
      }
      if (req.method === 'POST' && sub === 'cancel') {
        assert.match(String(idempotencyKey), /^[a-zA-Z0-9_.-]{1,100}$/);
        task.status = 'cancelled';
        return respond(200, { id: tid, status: 'cancelled' });
      }
    }

    respond(404, { error: 'not found' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        tasks,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function startMockModelGatewayServer({ models = ['deepseek/deepseek-chat'], expectedKey = '', chatHandler = null } = {}) {
  const requests = [];
  const deployments = new Map();
  // Seed initial deployments (YAML static by default)
  for (const m of models) {
    const id = typeof m === 'string' ? `yaml-${m.replace(/[^a-zA-Z0-9]/g, '-')}` : m.model_info.id;
    const entry =
      typeof m === 'string'
        ? {
            model_name: m,
            litellm_params: {
              model: m,
              api_base: 'https://api.deepseek.com/v1',
              api_key: 'sk-upstream-secret-must-never-leak',
              aws_secret_access_key: 'aws-secret-must-never-leak',
            },
            model_info: {
              id,
              db_model: false,
              blocked: false,
              base_model: m,
              created_at: '2026-12-01T00:00:00Z',
              updated_at: '2026-12-01T00:00:00Z',
            },
          }
        : m;
    deployments.set(id, entry);
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? JSON.parse(rawBody) : null;
    requests.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization || '',
      litellmKey: req.headers['x-litellm-api-key'] || '',
      body,
    });

    const respond = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    const checkAuth = () => {
      if (!expectedKey) return true;
      return (
        req.headers.authorization === `Bearer ${expectedKey}` &&
        req.headers['x-litellm-api-key'] === expectedKey
      );
    };

    if (req.url === '/health/liveliness' && req.method === 'GET') {
      return respond(200, { status: 'ok' });
    }
    if (req.url === '/v1/models' && req.method === 'GET') {
      if (expectedKey && req.headers.authorization !== `Bearer ${expectedKey}`) {
        return respond(401, { error: 'unauthorized' });
      }
      return respond(200, {
        data: Array.from(deployments.values())
          .filter((d) => !d.model_info?.blocked)
          .map((d) => ({ id: d.model_name })),
      });
    }
    if ((req.url === '/model/info' || req.url === '/v1/model/info') && req.method === 'GET') {
      if (!checkAuth()) return respond(401, { error: 'invalid master key' });
      return respond(200, { data: Array.from(deployments.values()) });
    }
    if (req.url === '/model/new' && req.method === 'POST') {
      if (!checkAuth()) return respond(401, { error: 'invalid master key' });
      if (!body?.model_name || !body?.litellm_params?.model || !body?.model_info?.id) {
        return respond(422, { detail: 'model_name, litellm_params.model, and model_info.id are required' });
      }
      const id = String(body.model_info.id);
      const created = {
        model_name: body.model_name,
        litellm_params: { ...body.litellm_params },
        model_info: {
          ...body.model_info,
          id,
          db_model: true,
          blocked: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      };
      deployments.set(id, created);
      return respond(200, created);
    }
    const patchMatch = req.url.match(/^\/model\/([^/]+)\/update$/);
    if (patchMatch && req.method === 'PATCH') {
      if (!checkAuth()) return respond(401, { error: 'invalid master key' });
      const id = decodeURIComponent(patchMatch[1]);
      const existing = deployments.get(id);
      if (!existing) return respond(404, { detail: 'model not found' });
      if (body?.model_name) existing.model_name = body.model_name;
      if (body?.litellm_params) {
        existing.litellm_params = { ...existing.litellm_params, ...body.litellm_params };
      }
      if (body?.model_info) {
        existing.model_info = { ...existing.model_info, ...body.model_info, updated_at: new Date().toISOString() };
      }
      return respond(200, existing);
    }
    if (req.url === '/model/update' && req.method === 'POST') {
      if (!checkAuth()) return respond(401, { error: 'invalid master key' });
      const id = String(body?.model_info?.id || '');
      const existing = deployments.get(id);
      if (!existing) return respond(404, { detail: 'model not found' });
      if (body?.model_name) existing.model_name = body.model_name;
      if (body?.litellm_params) {
        existing.litellm_params = { ...existing.litellm_params, ...body.litellm_params };
      }
      if (body?.model_info) {
        existing.model_info = { ...existing.model_info, ...body.model_info, updated_at: new Date().toISOString() };
      }
      return respond(200, existing);
    }
    if (req.url === '/model/delete' && req.method === 'POST') {
      if (!checkAuth()) return respond(401, { error: 'invalid master key' });
      const id = String(body?.id || '');
      if (!deployments.has(id)) return respond(404, { detail: 'model not found' });
      deployments.delete(id);
      return respond(200, { message: `Model ${id} deleted` });
    }
    if ((req.url === '/model/block' || req.url === '/model/unblock') && req.method === 'POST') {
      if (!checkAuth()) return respond(401, { error: 'invalid master key' });
      const id = String(body?.model_id || '');
      const existing = deployments.get(id);
      if (!existing) return respond(404, { detail: 'model not found' });
      existing.model_info.blocked = req.url === '/model/block';
      return respond(200, { id, blocked: existing.model_info.blocked });
    }
    if ((req.url === '/v1/chat/completions' || req.url === '/chat/completions') && req.method === 'POST') {
      if (expectedKey && req.headers.authorization !== `Bearer ${expectedKey}`) {
        return respond(401, { error: { message: 'invalid api key' } });
      }
      if (typeof chatHandler === 'function') {
        const custom = await chatHandler(body, req);
        if (custom && typeof custom === 'object') {
          return respond(custom.status || 200, custom.body ?? {});
        }
      }
      const userMsg = [...(body?.messages || [])].reverse().find((m) => m.role === 'user')?.content || '';
      const replyModel = String(body?.model || 'deepseek/deepseek-chat');
      return respond(200, {
        id: 'chatcmpl-mock-001',
        object: 'chat.completion',
        model: replyModel,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: `[Gateway LLM 回复] 已收到：${String(userMsg).slice(0, 60)}`,
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 88,
          completion_tokens: 34,
          total_tokens: 122,
        },
      });
    }

    return respond(404, { error: 'not found' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        deployments,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// =============================================================================
// 1. Config & DshAdapter & ACP strict spec tests
// =============================================================================

test('loadConfig: dsh defaults, modelGatewayUrl, env overrides & token file loading', () => {
  const defCfg = loadConfig({ skipDotEnv: true, env: {} });
  assert.equal(defCfg.dsh.url, '');
  assert.equal(defCfg.dsh.apiToken, '');
  assert.equal(defCfg.dsh.tlsInsecure, false);
  assert.equal(defCfg.dsh.timeoutMs, 15000);
  assert.equal(defCfg.dsh.modelGatewayUrl, '');
  assert.equal(defCfg.dsh.modelGatewayKey, '');
  assert.equal(defCfg.dsh.deepseekApiKey, '');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-dsh-cfg-'));
  const tokenFile = path.join(tmpDir, 'dsh.token');
  fs.writeFileSync(tokenFile, '  file-token-xyz-9999  \n', 'utf8');
  try {
    const fileCfg = loadConfig({
      skipDotEnv: true,
      env: {
        DSH_URL: 'https://192.168.31.12:4414/',
        DSH_API_TOKEN_FILE: tokenFile,
        DSH_TLS_INSECURE: 'false',
        DSH_TIMEOUT_MS: '22000',
        MODEL_GATEWAY_URL: 'https://192.168.31.12:4400/',
        MODEL_GATEWAY_API_KEY: 'gw-key-secret-123',
        DEEPSEEK_API_KEY: 'ds-key-readonly',
      },
    });
    assert.equal(fileCfg.dsh.url, 'https://192.168.31.12:4414');
    assert.equal(fileCfg.dsh.apiToken, 'file-token-xyz-9999');
    assert.equal(fileCfg.dsh.tlsInsecure, false);
    assert.equal(fileCfg.dsh.timeoutMs, 22000);
    assert.equal(fileCfg.dsh.modelGatewayUrl, 'https://192.168.31.12:4400');
    assert.equal(fileCfg.dsh.modelGatewayKey, 'gw-key-secret-123');
    assert.equal(fileCfg.dsh.deepseekApiKey, 'ds-key-readonly');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DshAdapter: builtin roles, ACP model selection, strict 3-key ACP payload & mock DSH RPCs', async () => {
  const roleIds = BUILTIN_DSH_ROLES.map((r) => r.id);
  for (const required of ['chief', 'developer', 'reviewer', 'operator', 'researcher', 'office', 'creator', 'guardian']) {
    assert.ok(roleIds.includes(required), `missing builtin role ${required}`);
  }

  // All 8 builtin roles must default to Gemini ACP models (never Codex/GPT/dsh-auto)
  for (const role of BUILTIN_DSH_ROLES) {
    assert.ok(role.defaultModel.startsWith('antigravity/gemini-'), `expected Gemini default for ${role.id}`);
  }
  assert.equal(DEFAULT_ACP_MODEL, 'antigravity/gemini-4-neon');

  const mock = await startMockDshServer('dsh-live-token-abcdef');
  try {
    const cfg = loadConfig({
      skipDotEnv: true,
      env: {
        DSH_URL: mock.url,
        DSH_API_TOKEN: 'dsh-live-token-abcdef',
        DSH_TLS_INSECURE: 'true',
      },
    });
    const adapter = new DshAdapter(cfg, null);

    // Public config must never leak raw token
    const pub = adapter.getPublicConfig();
    assert.equal(pub.hasToken, true);
    assert.equal(pub.tokenMask, 'dsh-****cdef');
    assert.equal('apiToken' in pub, false);
    assert.equal(pub.executionMode, 'dsh_role');

    // Connectivity probe
    const probe = await adapter.testConnection();
    assert.equal(probe.ok, true);
    assert.equal(probe.reachable, true);
    assert.equal(probe.pending, 1);

    // Models decoration & preferred Antigravity/Gemini auto-pick
    const models = await adapter.fetchModels({ forceRefresh: true });
    const gemini = models.find((m) => m.id === 'antigravity/gemini-4-neon');
    assert.ok(gemini);
    assert.equal(gemini.isAcp, true);
    assert.equal(gemini.provider, 'antigravity');
    assert.equal(pickPreferredAcpModel(models), 'antigravity/gemini-4-neon');
    assert.equal(decoratePlanModels(probe.planModels).some((m) => m.isAcp), true);

    // Strict ACP spec builder: { prompt, role, scheduled_model, ttl }
    const acpSpec = buildAcpTaskSpec({
      role: BUILTIN_DSH_ROLES.find((r) => r.id === 'developer'),
      promptContext: '[系统上下文] 测试',
      userContent: '检查 Node.js 路由逻辑',
      acpModelId: 'antigravity/gemini-2.5-pro',
      ttl: 900,
    });
    assert.deepEqual(Object.keys(acpSpec).sort(), ['prompt', 'role', 'scheduled_model', 'ttl']);
    assert.equal(acpSpec.role, 'developer');
    assert.deepEqual(acpSpec.scheduled_model, { model: 'antigravity/gemini-2.5-pro', effort: null });
    assert.equal(acpSpec.ttl, 900);
    assert.ok(acpSpec.prompt.includes('开发员'));

    // Even if caller passes extra team field with scheduled_model, adapter strips team while preserving valid role!
    const createdAcp = await adapter.createTask({
      role: 'developer',
      team: false,
      prompt: acpSpec.prompt,
      scheduled_model: acpSpec.scheduled_model,
      ttl: 900,
    });
    assert.ok(createdAcp.id);
    const acpReq = mock.requests.find((r) => r.method === 'POST' && r.path === '/v1/tasks');
    assert.deepEqual(Object.keys(acpReq.body).sort(), ['prompt', 'role', 'scheduled_model', 'ttl']);
    assert.equal(acpReq.body.role, 'developer');
    assert.equal('team' in acpReq.body, false);

    // Other DSH endpoints
    const teamCreated = await adapter.createTask({ role: 'chief', team: true, review_mode: 'egm', prompt: '全流程联调' });
    assert.ok(teamCreated.id);
    assert.ok((await adapter.getTask(teamCreated.id)).status);
    assert.ok((await adapter.getTaskDashboard(teamCreated.id)).summary);
    assert.ok(Array.isArray(await adapter.getTaskEvents(teamCreated.id, 0)));
    assert.ok(Array.isArray((await adapter.getTaskPlan(teamCreated.id)).steps));
    assert.equal((await adapter.guideTask(teamCreated.id, '补充端口 4414')).ok, true);
    assert.equal((await adapter.getTaskDetail(teamCreated.id)).detail, 'mock-detail');
    assert.ok((await adapter.getTaskArtifacts(teamCreated.id)).items.length > 0);
    assert.equal((await adapter.getTaskUsage(teamCreated.id)).totalTokens, 500);
    assert.equal((await adapter.getRoleRules('developer')).registered, true);
    assert.equal((await adapter.sendFeedback(teamCreated.id, '请补充边界检查')).status, 'queued');
    assert.equal((await adapter.decideTask(teamCreated.id, { decision: 'approve', digest: 'd1', scope: 'once' })).status, 'queued');
    assert.equal((await adapter.cancelTask(teamCreated.id)).status, 'cancelled');

    // Role merge: builtin + remote profiles
    const roles = await adapter.fetchRoles({ includeRemote: true });
    assert.ok(roles.some((r) => r.id === 'qx-11112222333344445555666677778888' && r.name === '网络架构师'));
  } finally {
    await mock.close();
  }
});

// =============================================================================
// 2. Core domain pure-function unit tests
// =============================================================================

test('evaluateAutoDivider: guards (pending approval, quote, short followup) & triggers (idle timeout, domain shift)', () => {
  const baseMs = Date.parse('2026-12-04T10:00:00.000Z');
  const prevMsgs = [
    { id: 'u1', senderType: 'user', content: '帮我重构 Node.js 接口和测试代码', createdAt: new Date(baseMs).toISOString() },
    { id: 'a1', senderType: 'agent', roleId: 'developer', status: 'completed', content: '已完成接口代码检查', createdAt: new Date(baseMs + 5000).toISOString() },
  ];

  // Guard: pending approval card -> never split
  const withApproval = [
    ...prevMsgs,
    { id: 'a2', senderType: 'agent', roleId: 'operator', status: 'approval_required', approval: { state: 'pending' }, content: '等待审批', createdAt: new Date(baseMs + 10000).toISOString() },
  ];
  assert.equal(
    evaluateAutoDivider({ messages: withApproval, newContent: '今天吃什么菜谱', nowMs: baseMs + 60 * 60 * 1000 }).shouldSplit,
    false
  );

  // Guard: explicit quote reply -> never split
  assert.equal(
    evaluateAutoDivider({ messages: prevMsgs, newContent: '写一篇小红书宣传文案', replyToMsgId: 'a1', nowMs: baseMs + 60 * 60 * 1000 }).shouldSplit,
    false
  );

  // Guard: within 2 minutes short follow-up -> never split
  assert.equal(
    evaluateAutoDivider({ messages: prevMsgs, newContent: '继续详细说说', nowMs: baseMs + 45 * 1000 }).shouldSplit,
    false
  );

  // Guard (P1-2): anaphoric continuation follow-ups ("继续看刚才的代码") do NOT split on idle_timeout
  assert.equal(
    evaluateAutoDivider({
      messages: prevMsgs,
      newContent: '继续看刚才的代码',
      nowMs: baseMs + 35 * 60 * 1000,
      idleSplitMinutes: 30,
    }).shouldSplit,
    false
  );

  // Trigger A: silence >= 30 minutes with non-anaphoric new prompt -> auto divider
  const idleRes = evaluateAutoDivider({
    messages: prevMsgs,
    newContent: '帮我检查下 Nginx 反代配置与证书状态',
    nowMs: baseMs + 35 * 60 * 1000,
    idleSplitMinutes: 30,
  });
  assert.equal(idleRes.shouldSplit, true);
  assert.equal(idleRes.reason, 'idle_timeout');
  assert.ok(idleRes.summary.includes('上段要点'));

  // Guard: active multi-topic interleaving (< 15 min & < 65% budget) -> soft isolation, NEVER hard split!
  const softInterleaveRes = evaluateAutoDivider({
    messages: prevMsgs,
    newContent: '帮我整理下本月的随礼账本和还款记录',
    nowMs: baseMs + 5 * 60 * 1000,
    idleSplitMinutes: 30,
    contextBudgetTokens: 12000,
  });
  assert.equal(softInterleaveRes.shouldSplit, false);
  assert.equal(softInterleaveRes.reason, 'interleaved_soft_isolation');

  // Trigger B: high budget pressure (>= 65%) AND completely disjoint domain/terms -> domain_shift divider
  const shiftRes = evaluateAutoDivider({
    messages: prevMsgs,
    newContent: '帮我整理下本月的随礼账本和还款记录',
    nowMs: baseMs + 5 * 60 * 1000,
    idleSplitMinutes: 30,
    contextBudgetTokens: 35,
  });
  assert.equal(shiftRes.shouldSplit, true);
  assert.equal(shiftRes.reason, 'topic_shift');
  assert.ok(shiftRes.summary.length > 0);

  // Same domain after 5 minutes -> do not split
  const sameRes = evaluateAutoDivider({
    messages: prevMsgs,
    newContent: '再帮我补一下这个 API 的单元测试脚本',
    nowMs: baseMs + 5 * 60 * 1000,
    idleSplitMinutes: 30,
  });
  assert.equal(sameRes.shouldSplit, false);
});

test('assembleRoomContext: post-divider slicing, OpenClaw Soft Trim / Hard Clear & strict Token budget', () => {
  const baseMs = Date.parse('2026-12-04T10:00:00.000Z');
  const longOutput = 'HEAD_MARKER_' + 'X'.repeat(400) + '_TAIL_MARKER';

  const messages = [
    { id: 'old1', senderType: 'user', content: '分割线前的旧消息不应出现在上下文', createdAt: new Date(baseMs).toISOString() },
    { id: 'div1', senderType: 'divider', content: '话题切分', meta: { summary: '上段聊完 PVE' }, createdAt: new Date(baseMs + 1000).toISOString() },
    // Turn 1 (4 turns from end -> Hard Clear)
    { id: 'u1', senderType: 'user', content: '第1轮提问', createdAt: new Date(baseMs + 2000).toISOString() },
    { id: 'a1', senderType: 'agent', roleId: 'developer', senderName: '开发员', content: '第1轮回复', traces: [{ id: 'tr-1', tool: 'shell_exec', output: longOutput }], createdAt: new Date(baseMs + 3000).toISOString() },
    // Turn 2 (3 turns from end -> Soft Trim)
    { id: 'u2', senderType: 'user', content: '第2轮提问', createdAt: new Date(baseMs + 4000).toISOString() },
    { id: 'a2', senderType: 'agent', roleId: 'developer', senderName: '开发员', content: '第2轮回复', traces: [{ id: 'tr-2', tool: 'git_diff', output: longOutput }], createdAt: new Date(baseMs + 5000).toISOString() },
    // Turn 3 (2 turns from end -> Soft Trim)
    { id: 'u3', senderType: 'user', content: '第3轮提问', createdAt: new Date(baseMs + 6000).toISOString() },
    { id: 'a3', senderType: 'agent', roleId: 'developer', senderName: '开发员', content: '第3轮回复', traces: [{ id: 'tr-3', tool: 'test_run', output: longOutput }], createdAt: new Date(baseMs + 7000).toISOString() },
    // Turn 4 (latest -> Keep full)
    { id: 'u4', senderType: 'user', content: '第4轮提问', createdAt: new Date(baseMs + 8000).toISOString() },
    { id: 'a4', senderType: 'agent', roleId: 'developer', senderName: '开发员', content: '第4轮回复', traces: [{ id: 'tr-4', tool: 'lint_check', output: longOutput }], createdAt: new Date(baseMs + 9000).toISOString() },
  ];

  const { promptContext, contextMessages, contextStats } = assembleRoomContext({
    room: {
      name: '测试房',
      defaultRoleId: 'developer',
      dividerMsgId: 'div1',
      contextBudgetTokens: 4000,
      continuousWindowSec: 180,
      lastUserMsgAt: new Date(baseMs + 8000).toISOString(),
    },
    messages,
    roles: BUILTIN_DSH_ROLES,
    nowMs: baseMs + 28000,
  });

  // Old message before divider excluded
  assert.equal(promptContext.includes('分割线前的旧消息不应出现在上下文'), false);
  assert.equal(contextStats.dividerMsgId, 'div1');
  assert.equal(contextStats.hardCleared, 1);
  assert.equal(contextStats.softTrimmed, 2);
  assert.equal(contextStats.continuousRemainingSec, 160);
  assert.equal(contextStats.defaultRoleId, 'developer');
  assert.ok(contextStats.usedTokens <= contextStats.budgetTokens);

  const a1 = contextMessages.find((m) => m.id === 'a1');
  const a2 = contextMessages.find((m) => m.id === 'a2');
  const a4 = contextMessages.find((m) => m.id === 'a4');
  assert.equal(a1.traces[0].output, '[已调用 shell_exec，详见 trace:tr-1]');
  assert.ok(a2.traces[0].output.includes('HEAD_MARKER_'));
  assert.ok(a2.traces[0].output.includes('_TAIL_MARKER'));
  assert.ok(a2.traces[0].output.includes('soft-trimmed'));
  assert.equal(a4.traces[0].output, longOutput);

  // Tight budget hard control test
  const tight = assembleRoomContext({
    room: { name: '紧凑房', defaultRoleId: 'developer', dividerMsgId: 'div1', contextBudgetTokens: 220 },
    messages,
    roles: BUILTIN_DSH_ROLES,
    nowMs: baseMs + 28000,
  });
  assert.ok(tight.contextStats.usedTokens <= 220);
  assert.ok(tight.contextStats.droppedMessages > 0);
});

test('resolveRouting & allocateSubagentSeq & resolveInFlightPolicy: 4-tier routing + concurrent subagents + in-flight policies', () => {
  const baseMs = Date.parse('2026-12-04T10:00:00.000Z');
  const room = {
    defaultRoleId: 'developer',
    lastActiveRoleId: 'operator',
    lastUserMsgAt: new Date(baseMs).toISOString(),
    continuousWindowSec: 180,
    autoEgmReview: true,
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };
  const history = [
    { id: 'u1', senderType: 'user', content: '查一下 PVE 内存', createdAt: new Date(baseMs).toISOString() },
    { id: 'a1', senderType: 'agent', roleId: 'operator', senderName: '运维专员', content: 'PVE 内存占用 62%', status: 'running', subagentSeq: 1, replyToMsgId: 'u1', createdAt: new Date(baseMs + 1000).toISOString() },
    { id: 'a2', senderType: 'agent', roleId: 'guardian', senderName: '安全守卫', content: 'WAF 规则正常', status: 'completed', subagentSeq: 1, createdAt: new Date(baseMs + 2000).toISOString() },
  ];

  // Priority 1: @mention
  const rMention = resolveRouting({ room, content: '@安全守卫 检查一下端口暴露', roles: BUILTIN_DSH_ROLES, messages: history, nowMs: baseMs + 10000 });
  assert.equal(rMention.routeMode, 'mention');
  assert.deepEqual(rMention.targetRoleIds, ['guardian']);

  // Priority 2: Quote reply
  const rQuote = resolveRouting({ room, content: '这条细讲一下', roles: BUILTIN_DSH_ROLES, messages: history, replyToMsgId: 'a2', nowMs: baseMs + 10000 });
  assert.equal(rQuote.routeMode, 'quote');
  assert.deepEqual(rQuote.targetRoleIds, ['guardian']);
  assert.equal(rQuote.replyQuote.id, 'a2');
  assert.equal(rQuote.replyQuote.sender, '安全守卫');

  // Priority 3: Continuous reply silent pass-through within 180s
  const rCont = resolveRouting({ room, content: '顺便把磁盘也看下', roles: BUILTIN_DSH_ROLES, messages: history, nowMs: baseMs + 60 * 1000 });
  assert.equal(rCont.routeMode, 'continuous');
  assert.deepEqual(rCont.targetRoleIds, ['operator']);
  assert.equal(rCont.routeReason, '连续回复直通（群管家后台静默分配）');

  // Priority 4a: Steward keyword dispatch after continuous window expires
  const rSteward = resolveRouting({ room, content: '帮我检查一下 WAF 防火墙拦截日志', roles: BUILTIN_DSH_ROLES, messages: history, nowMs: baseMs + 5 * 60 * 1000 });
  assert.equal(rSteward.routeMode, 'steward');
  assert.deepEqual(rSteward.targetRoleIds, ['guardian']);

  // Priority 4b: Steward multi-step -> Chief team + EGM review
  const rTeam = resolveRouting({ room, content: '先开发新接口再做代码审核并发布上线', roles: BUILTIN_DSH_ROLES, messages: history, nowMs: baseMs + 5 * 60 * 1000 });
  assert.equal(rTeam.routeMode, 'team_egm');
  assert.deepEqual(rTeam.targetRoleIds, ['chief']);
  assert.equal(rTeam.useTeam, true);
  assert.equal(rTeam.reviewMode, 'egm');

  // Concurrent subagent sequence allocation
  const seqNew = allocateSubagentSeq({ messages: history, roleId: 'operator' });
  assert.equal(seqNew.subagentSeq, 2);
  assert.equal(seqNew.isConcurrent, true);
  const seqQuoteRunning = allocateSubagentSeq({ messages: history, roleId: 'operator', replyToMsgId: 'a1' });
  assert.equal(seqQuoteRunning.subagentSeq, 1);
  assert.equal(seqQuoteRunning.guideTargetMsgId, 'a1');

  // In-flight policy resolution (3-way semantic discrimination in 'auto' mode)
  const pAutoGuideSameTopic = resolveInFlightPolicy({ inFlightPolicy: 'auto', messages: history, roleId: 'operator', newContent: '顺便把 PVE 磁盘也查下' });
  assert.equal(pAutoGuideSameTopic.action, 'guide');
  assert.equal(pAutoGuideSameTopic.targetMsg.id, 'a1');

  const pAutoInterrupt = resolveInFlightPolicy({ inFlightPolicy: 'auto', messages: history, roleId: 'operator', newContent: '不对，停一下别查内存了，重来改成查宿主机磁盘 SMART' });
  assert.equal(pAutoInterrupt.action, 'interrupt_merge');
  assert.equal(pAutoInterrupt.targetMsg.id, 'a1');

  const pAutoParallel = resolveInFlightPolicy({ inFlightPolicy: 'auto', messages: history, roleId: 'operator', newContent: '帮我写一份宣传海报文案' });
  assert.equal(pAutoParallel.action, 'parallel');

  const teamHistory = [
    { id: 'ut', senderType: 'user', content: '全流程优化网关', createdAt: new Date(baseMs).toISOString() },
    { id: 'at', senderType: 'agent', roleId: 'chief', dshTeam: true, status: 'running', subagentSeq: 1, replyToMsgId: 'ut', createdAt: new Date(baseMs + 500).toISOString() },
  ];
  const pAutoGuide = resolveInFlightPolicy({ inFlightPolicy: 'auto', messages: teamHistory, roleId: 'chief', newContent: '补充：不要改 443 端口' });
  assert.equal(pAutoGuide.action, 'guide');
  assert.equal(pAutoGuide.targetMsg.id, 'at');
});

// =============================================================================
// 3. End-to-End REST API Integration Tests (Demo + Live Mock DSH)
// =============================================================================

test('Agent Chat REST API: auth, config, roles, rooms, inFlight(interrupt_merge/guide/parallel), divider undo, approval, cancel & export-note', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-agent-chat-e2e-'));
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();

  try {
    // Unauthenticated blocked with 401
    const unauth = await sendHttp(port, { path: '/api/agent-chat/bootstrap' });
    assert.equal(unauth.status, 401);

    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1. Bootstrap returns default room & 8 builtin roles & ACP models
    const boot = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(boot.status, 200);
    assert.equal(boot.json.ok, true);
    assert.equal(boot.json.defaultRoomId, ASSISTANT_ROOM_ID);
    assert.equal(boot.json.config.executionMode, 'dsh_role');
    assert.ok(boot.json.roles.length >= 8);
    assert.ok(boot.json.models.some((m) => m.isAcp === true && m.provider === 'antigravity'));
    const defRoom = boot.json.rooms.find((r) => r.id === DEFAULT_ROOM_ID);
    assert.ok(defRoom);
    assert.equal(defRoom.defaultRoleId, 'developer');
    assert.equal(defRoom.autoEgmReview, true);

    // 2. Role create & update
    const createRole = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/roles',
      headers: authHeaders,
      body: { name: '数据师', desc: 'SQL 报表分析', keywords: ['报表', 'bi'] },
    });
    assert.equal(createRole.status, 201);
    const customRoleId = createRole.json.role.id;
    assert.ok(customRoleId.startsWith('qx-'));

    const updateRole = await sendHttp(port, {
      method: 'PUT',
      path: `/api/agent-chat/roles/${customRoleId}`,
      headers: authHeaders,
      body: { defaultModel: 'antigravity/gemini-2.5-pro', keywords: ['报表', 'bi', '指标'] },
    });
    assert.equal(updateRole.status, 200);
    assert.equal(updateRole.json.role.defaultModel, 'antigravity/gemini-2.5-pro');

    // 3. Room CRUD
    const createRoom = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: { name: '临时测试房', defaultRoleId: 'developer', autoEgmReview: true },
    });
    assert.equal(createRoom.status, 201);
    const roomId = createRoom.json.room.id;

    const updateRoom = await sendHttp(port, {
      method: 'PUT',
      path: `/api/agent-chat/rooms/${roomId}`,
      headers: authHeaders,
      body: { name: '并发验证房' },
    });
    assert.equal(updateRoom.status, 200);
    assert.equal(updateRoom.json.room.name, '并发验证房');

    // 4. In-flight policy: interrupt_merge (send second message while first is running)
    const t0 = Date.now();
    const m1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
      body: { content: '@developer 帮我分析这个 Node.js API 接口性能', nowMs: t0 },
    });
    assert.equal(m1.status, 201);
    assert.equal(m1.json.inFlightAction, 'normal');
    const firstAgentId = m1.json.agentMessages[0].id;
    assert.equal(m1.json.agentMessages[0].status, 'running');
    assert.equal(m1.json.agentMessages[0].subagentSeq, 1);

    const m2 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
      body: { content: '补充一下，重点排查 sqlite 慢查询', inFlightPolicy: 'interrupt_merge', nowMs: t0 + 1000 },
    });
    assert.equal(m2.status, 201);
    assert.equal(m2.json.inFlightAction, 'interrupt_merge');
    assert.equal(m2.json.affectedMsgId, firstAgentId);
    assert.equal(m2.json.routing.routeMode, 'continuous');
    assert.equal(m2.json.agentMessages[0].subagentSeq, 1); // Inherited seq #1

    // Verify first agent message was marked cancelled with proper reason
    const listAfterInterrupt = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
    });
    const cancelledFirst = listAfterInterrupt.json.messages.find((m) => m.id === firstAgentId);
    assert.equal(cancelledFirst.status, 'cancelled');
    assert.equal(cancelledFirst.routeReason, '已被后续连续追问打断并合并重跑');

    // 5. In-flight policy: parallel spawns concurrent subagent #2
    const m3 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
      body: { content: '@developer 再并行跑一份代码覆盖率检查', inFlightPolicy: 'parallel', nowMs: t0 + 2000 },
    });
    assert.equal(m3.status, 201);
    assert.equal(m3.json.inFlightAction, 'parallel');
    assert.equal(m3.json.agentMessages[0].subagentSeq, 2);

    // 6. In-flight policy: guide attaches guided_notes without interrupting running message
    const seq2Id = m3.json.agentMessages[0].id;
    const m4 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
      body: { content: '补充：覆盖率只需要关注 routes 目录', replyToMsgId: seq2Id, inFlightPolicy: 'guide', nowMs: t0 + 2500 },
    });
    assert.equal(m4.status, 201);
    assert.equal(m4.json.inFlightAction, 'guide');
    assert.equal(m4.json.affectedMsgId, seq2Id);
    assert.ok(Array.isArray(m4.json.agentMessages[0].meta.guided_notes));
    assert.equal(m4.json.agentMessages[0].meta.guided_notes.length, 1);

    // Wait for demo timers to finish
    await sleep(120);

    // 7. Auto-divider trigger (explicitly configure idleSplitMinutes=30, silence >= 30min) & DELETE undo divider
    const setIdleRes = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${roomId}`,
      headers: authHeaders,
      body: { idleSplitMinutes: 30 },
    });
    assert.equal(setIdleRes.status, 200);

    const m5 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
      body: { content: '先开发新模块再做审核上线', teamMode: true, nowMs: t0 + 40 * 60 * 1000 },
    });
    assert.equal(m5.status, 201);
    assert.ok(m5.json.dividerMessage, 'expected auto divider after 40min silence');
    assert.equal(m5.json.routing.routeMode, 'team_egm');
    assert.equal(m5.json.routing.reviewMode, 'egm');

    const dividerId = m5.json.dividerMessage.id;
    const undoRes = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${roomId}/divider/${dividerId}`,
      headers: authHeaders,
    });
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.json.removedDividerId, dividerId);
    assert.equal(undoRes.json.dividerMsgId, '');

    await sleep(120);

    // 8. Export artifact to personal_notes and verify via /api/personal/notes
    const msgsWithArt = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
    });
    assert.ok(msgsWithArt.json.artifacts.length > 0, 'expected generated artifacts');
    const artId = msgsWithArt.json.artifacts[0].id;
    const expRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/artifacts/${artId}/export-note`,
      headers: authHeaders,
      body: {},
    });
    assert.equal(expRes.status, 201);
    assert.ok(expRes.json.note.id);
    assert.equal(expRes.json.artifact.exportedNoteId, expRes.json.note.id);

    const personalNotesRes = await sendHttp(port, { path: '/api/personal/notes', headers: authHeaders });
    assert.equal(personalNotesRes.status, 200);
    assert.ok(personalNotesRes.json.notes.some((n) => n.id === expRes.json.note.id));

    // 9. High-risk approval flow + cancel flow
    const riskMsg = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
      body: { content: '@operator 重启服务器上的 nginx 服务', nowMs: t0 + 41 * 60 * 1000 },
    });
    assert.equal(riskMsg.status, 201);
    const riskAgentId = riskMsg.json.agentMessages[0].id;
    await sleep(90);

    const approveRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${riskAgentId}/approve`,
      headers: authHeaders,
      body: { decision: 'approve', scope: 'once', note: '已确认维护窗口' },
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.message.status, 'completed');
    assert.equal(approveRes.json.message.approval.state, 'approved');

    const cancelTarget = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
      body: { content: '@researcher 对比五个网关方案', nowMs: t0 + 42 * 60 * 1000 },
    });
    const cancelRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${cancelTarget.json.agentMessages[0].id}/cancel`,
      headers: authHeaders,
      body: {},
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.message.status, 'cancelled');

    // 10. Delete temporary room AND default #channel (only resident main assistant is protected with 409)
    const delRoom = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${roomId}`,
      headers: authHeaders,
    });
    assert.equal(delRoom.status, 200);
    assert.equal(delRoom.json.deletedId, roomId);

    const delLastChannel = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}`,
      headers: authHeaders,
    });
    assert.equal(delLastChannel.status, 200);
    assert.equal(delLastChannel.json.artifactsPreserved, true);

    const delAssistant = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}`,
      headers: authHeaders,
    });
    assert.equal(delAssistant.status, 409);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Agent Chat Live DSH ACP & Team Guide integration: strict 3-key ACP POST /v1/tasks + live interrupt_merge + live team task-guide', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-agent-chat-live-'));
  const mock = await startMockDshServer('live-acp-token-8888');
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // Save live DSH config with dsh_acp mode
    const cfgRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: {
        url: mock.url,
        apiToken: 'live-acp-token-8888',
        tlsInsecure: true,
        executionMode: 'dsh_acp',
        defaultAcpModel: '',
      },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json.config.mode, 'live');
    assert.equal(cfgRes.json.config.hasToken, true);
    assert.equal(cfgRes.json.config.executionMode, 'dsh_acp');
    assert.equal('apiToken' in cfgRes.json.config, false);

    // Test connection endpoint against mock DSH
    const testConn = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/test-connection',
      headers: authHeaders,
      body: {},
    });
    assert.equal(testConn.status, 200);
    assert.equal(testConn.json.ok, true);
    assert.equal(testConn.json.reachable, true);

    // Send single-role message in dsh_acp mode -> MUST send strictly { prompt, scheduled_model, ttl } with dynamic Gemini tier
    const t0 = Date.now();
    const acpMsg = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '@developer 帮我写一个零依赖限流函数并补充边界单元测试用例确保高并发稳定性', nowMs: t0 },
    });
    assert.equal(acpMsg.status, 201);
    const createdTaskId = acpMsg.json.agentMessages[0].dshTaskId;
    assert.ok(createdTaskId);
    assert.equal(acpMsg.json.agentMessages[0].meta.executionMode, 'dsh_acp');
    assert.equal(acpMsg.json.agentMessages[0].meta.acpModel, 'antigravity/gemini-4-neon');
    assert.equal(acpMsg.json.agentMessages[0].thoughtLevel, 'medium');
    assert.equal(acpMsg.json.agentMessages[0].autoModelSelected, true);

    const postTaskReq = mock.requests.find((r) => r.method === 'POST' && r.path === '/v1/tasks');
    assert.ok(postTaskReq);
    assert.deepEqual(Object.keys(postTaskReq.body).sort(), ['prompt', 'role', 'scheduled_model', 'ttl']);
    assert.equal(postTaskReq.body.role, 'developer');
    assert.deepEqual(postTaskReq.body.scheduled_model, { model: 'antigravity/gemini-4-neon', effort: 'medium' });
    assert.equal(postTaskReq.body.ttl, 7200);
    assert.equal('team' in postTaskReq.body, false);

    // Mid-answer model & thoughtLevel switch calls DSH task-member-model and appends model_switch trace
    const switchRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/messages/${acpMsg.json.agentMessages[0].id}/switch-model`,
      headers: authHeaders,
      body: { model: 'antigravity/gemini-4-carbon', thoughtLevel: 'high', reason: '需要更深层次并发分析' },
    });
    assert.equal(switchRes.status, 200);
    assert.equal(switchRes.json.message.modelUsed, 'antigravity/gemini-4-carbon');
    assert.equal(switchRes.json.message.thoughtLevel, 'high');
    assert.ok(switchRes.json.message.traces.some((t) => t.tool === 'model_switch'));
    assert.ok(
      mock.requests.some(
        (r) =>
          r.method === 'POST' &&
          r.path === '/v1/tasks/desk' &&
          r.body.op === 'task-member-model' &&
          r.body.args?.model === 'antigravity/gemini-4-carbon'
      )
    );

    // Interrupt & merge against live task -> calls POST /v1/tasks/:tid/cancel and submits new ACP task
    const followMsg = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '补充：采用令牌桶算法并支持突发流量', inFlightPolicy: 'interrupt_merge', nowMs: t0 + 1000 },
    });
    assert.equal(followMsg.status, 201);
    assert.equal(followMsg.json.inFlightAction, 'interrupt_merge');
    assert.ok(mock.requests.some((r) => r.method === 'POST' && r.path === `/v1/tasks/${createdTaskId}/cancel`));

    // Team task + live guide -> calls POST /v1/tasks with { role: 'chief', team: true, review_mode: 'egm' }, then desk('task-guide')
    const teamMsg = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '全流程重构路由并做审核上线', teamMode: true, nowMs: t0 + 2000 },
    });
    assert.equal(teamMsg.status, 201);
    const teamTaskId = teamMsg.json.agentMessages[0].dshTaskId;
    assert.ok(teamTaskId);
    const teamReq = mock.requests.filter((r) => r.method === 'POST' && r.path === '/v1/tasks').at(-1);
    assert.equal(teamReq.body.role, 'chief');
    assert.equal(teamReq.body.team, true);
    assert.equal(teamReq.body.review_mode, 'egm');

    const guideMsg = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '补充：保持原有 API 路径兼容', replyToMsgId: teamMsg.json.agentMessages[0].id, inFlightPolicy: 'guide', nowMs: t0 + 3000 },
    });
    assert.equal(guideMsg.status, 201);
    assert.equal(guideMsg.json.inFlightAction, 'guide');
    assert.ok(
      mock.requests.some(
        (r) =>
          r.method === 'POST' &&
          r.path === '/v1/tasks/desk' &&
          r.body.op === 'task-guide' &&
          r.body.args?.id === teamTaskId
      )
    );
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 4. Gemini Official Quota Parser, 30s Cooldown & 3-Family Provider Quotas
// =============================================================================

test('parseAgyUsageOutput & fetchGeminiOfficialQuota: JSON/ANSI parsing, 5m cache & 30s anti-rate-limit cooldown', async () => {
  const baseMs = Date.parse('2026-12-04T12:00:00.000Z');

  // 1. Structured JSON quota format
  const jsonOut = JSON.stringify({
    plan_tier: 'Google AI Pro',
    quota: {
      'gemini-5h': { remaining_percent: 82.5, reset_in_seconds: 7500 },
      'gemini-weekly': { used_percent: 36, reset_in: '4d 6h' },
    },
  });
  const pJson = parseAgyUsageOutput(jsonOut, baseMs);
  assert.equal(pJson.ok, true);
  assert.equal(pJson.planTier, 'AI Pro');
  assert.equal(pJson.fiveHour.remainingPct, 82.5);
  assert.equal(pJson.fiveHour.resetLabel, '2h 5m后重置');
  assert.equal(pJson.weekly.remainingPct, 64);
  assert.equal(pJson.weekly.resetLabel, '4天 6h后重置');

  // 2. ANSI-colored plain text with "% used" inversion
  const ansiText = [
    '\x1b[1mPlan: Google AI Ultra\x1b[0m',
    'Gemini Models',
    '\x1b[32m5-hour quota: 25% used (resets in 1h 45m)\x1b[0m',
    'Weekly quota: 90% remaining (resets in 5d 2h)',
    'Claude / 3P',
    '5h: 10% remaining',
  ].join('\n');
  const pAnsi = parseAgyUsageOutput(ansiText, baseMs);
  assert.equal(pAnsi.ok, true);
  assert.equal(pAnsi.planTier, 'AI Ultra');
  assert.equal(pAnsi.fiveHour.remainingPct, 75);
  assert.equal(pAnsi.fiveHour.resetLabel, '1h 45m后重置');
  assert.equal(pAnsi.weekly.remainingPct, 90);
  assert.equal(pAnsi.weekly.resetLabel, '5天 2h后重置');

  // 3. Cache & 30-second cooldown protection
  let execCalls = 0;
  const state = { cache: null, cachedAt: 0, lastManualAt: 0 };
  const execFn = async () => {
    execCalls += 1;
    return { stdout: jsonOut, stderr: '' };
  };

  const r1 = await fetchGeminiOfficialQuota({ force: true, execFn, nowMs: baseMs, state });
  assert.equal(r1.status, 'ready');
  assert.equal(r1.cooldownBlocked, false);
  assert.equal(execCalls, 1);

  // Manual refresh within 30s must be blocked by cooldown without calling execFn
  const r2 = await fetchGeminiOfficialQuota({ force: true, execFn, nowMs: baseMs + 10_000, state });
  assert.equal(r2.cooldownBlocked, true);
  assert.equal(r2.cooldownRemainingSec, 20);
  assert.equal(execCalls, 1);

  // Passive read within 5m hits memory cache without calling execFn
  const r3 = await fetchGeminiOfficialQuota({ force: false, execFn, nowMs: baseMs + 60_000, state });
  assert.equal(r3.cached, true);
  assert.equal(r3.status, 'ready');
  assert.equal(execCalls, 1);

  // Manual refresh after 30s succeeds
  const r4 = await fetchGeminiOfficialQuota({ force: true, execFn, nowMs: baseMs + GEMINI_QUOTA_COOLDOWN_MS + 1000, state });
  assert.equal(r4.cooldownBlocked, false);
  assert.equal(execCalls, 2);

  // Graceful ENOENT fallback
  const missingState = { cache: null, cachedAt: 0, lastManualAt: 0 };
  const rMissing = await fetchGeminiOfficialQuota({
    force: false,
    execFn: async () => {
      const e = new Error('spawn agy ENOENT');
      e.code = 'ENOENT';
      throw e;
    },
    nowMs: baseMs,
    state: missingState,
  });
  assert.equal(rMissing.status, 'unavailable');
  assert.ok(rMissing.reason.includes('agy'));
});

test('buildProviderQuotas: covers gemini/codex/deepseek healthStatus (healthy, disabled, degraded, drift)', () => {
  const quotas = buildProviderQuotas({
    catalog: [
      { id: 'antigravity/gemini-4-neon', provider: 'antigravity', available: true, isAcp: true, gatewaySynced: true },
      { id: 'gpt-5-codex', provider: 'openai', available: true, isAcp: false, gatewaySynced: false },
      { id: 'deepseek/deepseek-chat', provider: 'deepseek', available: false, isAcp: false, gatewaySynced: true },
    ],
    gatewayUsage: {
      models: [
        { model: 'antigravity/gemini-4-neon', requests: 20, successfulRequests: 20, failedRequests: 0, totalTokens: 50000, inputTokens: 40000, outputTokens: 10000, cacheReadTokens: 20000, cacheEligibleInputTokens: 40000 },
        { model: 'gpt-5-codex', requests: 4, successfulRequests: 1, failedRequests: 3, totalTokens: 4000, inputTokens: 3000, outputTokens: 1000, cacheReadTokens: 0, cacheEligibleInputTokens: 3000 },
      ],
    },
    quotaLimitedTasks: [],
  });

  assert.deepEqual(quotas.map((q) => q.family), ['gemini', 'codex', 'deepseek']);
  assert.equal(quotas[0].healthStatus, 'healthy');
  assert.equal(quotas[1].healthStatus, 'degraded'); // 75% failure rate -> suspected expired subscription
  assert.deepEqual(quotas[1].unsyncedModels, ['gpt-5-codex']);
  assert.equal(quotas[2].healthStatus, 'disabled'); // all models unavailable
});

// =============================================================================
// 5. Usage & Quota REST API E2E Tests (Demo + Live Mock DSH + Mock Gateway)
// =============================================================================

test('Agent Chat Usage & Quota REST API: days validation, local aggregation, gateway probe & drift, live usage, set-default-model & resume-quota', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-agent-usage-e2e-'));
  const mockDsh = await startMockDshServer('usage-live-token-7777');
  const mockGw = await startMockModelGatewayServer({
    models: ['deepseek/deepseek-chat'], // intentionally missing gpt-5-codex to test drift!
    expectedKey: 'gw-secret-key',
  });
  const app = createTestApp(dir, {
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: 'gw-secret-key',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1. Invalid days returns 400
    const badDays = await sendHttp(port, { path: '/api/agent-chat/usage?days=14', headers: authHeaders });
    assert.equal(badDays.status, 400);

    // 2. Generate a local chat message so localUsage has real SQLite rows
    await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '@developer 帮我分析一下架构设计与性能瓶颈' },
    });
    await sleep(90);

    // 3. Demo mode GET /api/agent-chat/usage?days=7
    const demoUsage = await sendHttp(port, { path: '/api/agent-chat/usage?days=7', headers: authHeaders });
    assert.equal(demoUsage.status, 200);
    assert.equal(demoUsage.json.ok, true);
    assert.equal(demoUsage.json.days, 7);
    assert.equal(demoUsage.json.sourceMode, 'demo');
    assert.equal(demoUsage.json.gatewayUrl, mockGw.url);
    assert.equal(demoUsage.json.gatewayUsage.daily.length, 7);
    assert.deepEqual(demoUsage.json.providerQuotas.map((p) => p.family), ['gemini', 'codex', 'deepseek']);
    assert.ok(demoUsage.json.localUsage.totals.messages >= 1);
    assert.ok(demoUsage.json.localUsage.byRole.some((r) => r.roleId === 'developer'));
    assert.ok(demoUsage.json.localUsage.byModel.length >= 1);

    // 4. Probe model gateway -> caches /v1/models list
    const probeRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/usage/probe-gateway',
      headers: authHeaders,
      body: {},
    });
    assert.equal(probeRes.status, 200);
    assert.equal(probeRes.json.ok, true);
    assert.equal(probeRes.json.reachable, true);
    assert.equal(probeRes.json.modelCount, 1);

    // 5. Switch to Live DSH mode + persist modelGatewayUrl
    const cfgRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: {
        url: mockDsh.url,
        apiToken: 'usage-live-token-7777',
        modelGatewayUrl: mockGw.url,
      },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json.config.modelGatewayUrl, mockGw.url);

    // 6. Live mode GET /api/agent-chat/usage?days=30 -> live gateway-usage + drift detection
    const liveUsage = await sendHttp(port, { path: '/api/agent-chat/usage?days=30', headers: authHeaders });
    assert.equal(liveUsage.status, 200);
    assert.equal(liveUsage.json.sourceMode, 'live');
    assert.equal(liveUsage.json.gatewayUsage.totals.requests, 42);
    assert.equal(liveUsage.json.gatewayUsage.totals.totalTokens, 110000);
    assert.equal(liveUsage.json.gatewayUsage.totals.cacheHitRate, 0.4);
    const codexCat = liveUsage.json.catalog.find((m) => m.id === 'gpt-5-codex');
    assert.equal(codexCat.gatewaySynced, false); // Not present in mockGw /v1/models
    const dsCat = liveUsage.json.catalog.find((m) => m.id === 'deepseek/deepseek-chat');
    assert.equal(dsCat.gatewaySynced, true);
    const codexFam = liveUsage.json.providerQuotas.find((p) => p.family === 'codex');
    assert.equal(codexFam.healthStatus, 'degraded');

    // 7. set-default-model: global default & specific role binding
    const setGlobal = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/usage/set-default-model',
      headers: authHeaders,
      body: { model: 'antigravity/gemini-4-carbon' },
    });
    assert.equal(setGlobal.status, 200);
    assert.equal(setGlobal.json.config.defaultAcpModel, 'antigravity/gemini-4-carbon');

    const setRole = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/usage/set-default-model',
      headers: authHeaders,
      body: { model: 'deepseek/deepseek-chat', roleId: 'researcher' },
    });
    assert.equal(setRole.status, 200);
    const boundResearcher = setRole.json.roles.find((r) => r.id === 'researcher');
    assert.equal(boundResearcher.defaultModel, 'deepseek/deepseek-chat');

    // 8. resume-quota/:tid calls mock DSH task-resume-quota
    const resumeRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/usage/resume-quota/task_quota_001',
      headers: authHeaders,
      body: {},
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.json.ok, true);
    assert.ok(
      mockDsh.requests.some(
        (r) => r.method === 'POST' && r.path === '/v1/tasks/desk' && r.body.op === 'task-resume-quota' && r.body.args?.id === 'task_quota_001'
      )
    );
  } finally {
    await app.stop();
    await mockDsh.close();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 6. LiteLLM Proxy v1.112 Bidirectional Model Management E2E Tests
// =============================================================================

test('LiteLLM Gateway Bidirectional Model Sync: key guard, GET /model/info redaction, POST /model/new -> /models sync, PATCH, block/unblock, DELETE & out-of-band refresh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-litellm-sync-'));
  const masterKey = 'sk-litellm-master-secret-998877';
  const mockGw = await startMockModelGatewayServer({
    models: ['deepseek/deepseek-chat'],
    expectedKey: masterKey,
  });
  // Start WITHOUT modelGatewayKey configured
  const app = createTestApp(dir, {
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1. Without modelGatewayKey, GET returns configured=false and write operations MUST return 400 (never fake success)
    const unconfGet = await sendHttp(port, { path: '/api/agent-chat/gateway-models', headers: authHeaders });
    assert.equal(unconfGet.status, 200);
    assert.equal(unconfGet.json.configured, false);
    assert.equal(unconfGet.json.synced, false);

    const unconfAdd = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/gateway-models',
      headers: authHeaders,
      body: { modelName: 'qwen-max', providerModel: 'openai/qwen-max' },
    });
    assert.equal(unconfAdd.status, 400);
    assert.ok(unconfAdd.json.error.includes('Master Key'));

    // 2. Save modelGatewayKey via PUT /api/agent-chat/config -> never leaks plaintext key
    const saveKeyRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: { modelGatewayUrl: mockGw.url, modelGatewayKey: masterKey },
    });
    assert.equal(saveKeyRes.status, 200);
    assert.equal(saveKeyRes.json.config.hasModelGatewayKey, true);
    assert.equal('modelGatewayKey' in saveKeyRes.json.config, false);
    assert.equal(saveKeyRes.text.includes(masterKey), false);

    // 3. GET /api/agent-chat/gateway-models sends both Authorization & x-litellm-api-key and strips upstream secrets
    const list1 = await sendHttp(port, { path: '/api/agent-chat/gateway-models?refresh=1', headers: authHeaders });
    assert.equal(list1.status, 200);
    assert.equal(list1.json.synced, true);
    assert.equal(list1.json.models.length, 1);
    assert.equal(list1.json.models[0].dbModel, false);
    assert.equal(list1.text.includes('sk-upstream-secret-must-never-leak'), false);
    assert.equal(list1.text.includes('aws-secret-must-never-leak'), false);
    const infoReq = mockGw.requests.find((r) => r.method === 'GET' && r.url === '/model/info');
    assert.ok(infoReq);
    assert.equal(infoReq.auth, `Bearer ${masterKey}`);
    assert.equal(infoReq.litellmKey, masterKey);

    // 4. POST /api/agent-chat/gateway-models -> calls POST /model/new with generated model_info.id & immediately syncs into GET /api/agent-chat/models
    const addRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/gateway-models',
      headers: authHeaders,
      body: {
        modelName: 'deepseek-reasoner',
        providerModel: 'deepseek/deepseek-reasoner',
        apiBase: 'https://api.deepseek.com/v1',
        apiKey: 'os.environ/DEEPSEEK_API_KEY',
        customLlmProvider: 'deepseek',
        rpm: 60,
        tpm: 100000,
        timeout: 120,
      },
    });
    assert.equal(addRes.status, 201);
    assert.equal(addRes.json.ok, true);
    const createdId = addRes.json.id;
    assert.ok(createdId);
    const newReq = mockGw.requests.find((r) => r.method === 'POST' && r.url === '/model/new');
    assert.ok(newReq);
    assert.equal(newReq.body.model_name, 'deepseek-reasoner');
    assert.equal(newReq.body.litellm_params.model, 'deepseek/deepseek-reasoner');
    assert.equal(newReq.body.model_info.id, createdId);

    const modelsAfterAdd = await sendHttp(port, { path: '/api/agent-chat/models', headers: authHeaders });
    assert.equal(modelsAfterAdd.status, 200);
    const syncedModel = modelsAfterAdd.json.models.find((m) => m.id === 'deepseek-reasoner');
    assert.ok(syncedModel, 'expected newly added gateway model to sync into /api/agent-chat/models');
    assert.equal(syncedModel.gatewayManaged, true);
    assert.equal(syncedModel.dbModel, true);

    // 5. PATCH /api/agent-chat/gateway-models/:id -> calls PATCH /model/:id/update & omits api_key when blank
    const patchRes = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/gateway-models/${encodeURIComponent(createdId)}`,
      headers: authHeaders,
      body: { modelName: 'deepseek-r1-fast', rpm: 120, apiKey: '' },
    });
    assert.equal(patchRes.status, 200);
    const patchReq = mockGw.requests.find((r) => r.method === 'PATCH' && r.url === `/model/${encodeURIComponent(createdId)}/update`);
    assert.ok(patchReq);
    assert.equal(patchReq.body.model_name, 'deepseek-r1-fast');
    assert.equal(patchReq.body.litellm_params.rpm, 120);
    assert.equal('api_key' in patchReq.body.litellm_params, false);

    // 6. Block & Unblock -> calls POST /model/block and POST /model/unblock and reflects in /api/agent-chat/models
    const blockRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/gateway-models/${encodeURIComponent(createdId)}/block`,
      headers: authHeaders,
      body: { blocked: true },
    });
    assert.equal(blockRes.status, 200);
    assert.equal(blockRes.json.blocked, true);
    assert.ok(mockGw.requests.some((r) => r.method === 'POST' && r.url === '/model/block' && r.body.model_id === createdId));

    const modelsWhileBlocked = await sendHttp(port, { path: '/api/agent-chat/models', headers: authHeaders });
    const blockedEntry = modelsWhileBlocked.json.models.find((m) => m.id === 'deepseek-r1-fast');
    assert.ok(blockedEntry, 'expected blocked gateway model in catalog with available=false');
    assert.equal(blockedEntry.available, false);
    assert.equal(blockedEntry.blocked, true);
    assert.equal(blockedEntry.reason, '已在模型网关停用');

    const unblockRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/gateway-models/${encodeURIComponent(createdId)}/block`,
      headers: authHeaders,
      body: { blocked: false },
    });
    assert.equal(unblockRes.status, 200);
    assert.equal(unblockRes.json.blocked, false);
    assert.ok(mockGw.requests.some((r) => r.method === 'POST' && r.url === '/model/unblock' && r.body.model_id === createdId));

    // 7. DELETE /api/agent-chat/gateway-models/:id -> calls POST /model/delete { id }
    const delRes = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/gateway-models/${encodeURIComponent(createdId)}`,
      headers: authHeaders,
    });
    assert.equal(delRes.status, 200);
    assert.ok(mockGw.requests.some((r) => r.method === 'POST' && r.url === '/model/delete' && r.body.id === createdId));
    assert.equal(delRes.json.models.some((m) => m.id === createdId), false);

    // 8. Out-of-band addition directly on gateway is reflected via GET /api/agent-chat/gateway-models?refresh=1
    mockGw.deployments.set('ext-gw-001', {
      model_name: 'qwen3-coder-plus',
      litellm_params: { model: 'openai/qwen3-coder-plus', api_base: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      model_info: { id: 'ext-gw-001', db_model: true, blocked: false },
    });
    const refreshRes = await sendHttp(port, { path: '/api/agent-chat/gateway-models?refresh=1', headers: authHeaders });
    assert.equal(refreshRes.status, 200);
    assert.ok(refreshRes.json.models.some((m) => m.id === 'ext-gw-001' && m.modelName === 'qwen3-coder-plus'));
  } finally {
    await app.stop();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 7. QA Fixes Regression Suite (P0 / P1 / P2)
// =============================================================================

test('QA Regression: role tone/shortLabel, remote role cache across routes, fallback on block/delete, 422/nested/504/502 gateway errors, slash/at/plus IDs, subagent/approval/room fields & clearToken', async () => {
  // 1. Builtin role tones & shortLabels
  const expectedLabels = {
    chief: '管',
    developer: '发',
    reviewer: '审',
    operator: '维',
    researcher: '研',
    office: '办',
    creator: '创',
    guardian: '安',
  };
  const validTones = new Set(['indigo', 'blue', 'teal', 'green', 'amber', 'rose']);
  for (const r of BUILTIN_DSH_ROLES) {
    assert.equal(r.shortLabel, expectedLabels[r.id]);
    assert.ok(validTones.has(r.tone), `invalid tone for ${r.id}: ${r.tone}`);
  }

  // 2. Gateway error extraction: FastAPI 422 array + deeply nested error + 504 timeout + 502 disconnect + slash/at/plus IDs
  const errCfg = loadConfig({ skipDotEnv: true, env: { MODEL_GATEWAY_API_KEY: 'sk-test' } });
  const errAdapter = new DshAdapter(errCfg, null);
  const msg422 = errAdapter._extractGatewayError(
    {
      json: {
        detail: [
          { loc: ['body', 'litellm_params', 'model'], msg: 'Field required' },
          { loc: ['body', 'rpm'], msg: 'Input should be a valid integer' },
        ],
      },
      text: '',
    },
    'fallback'
  );
  assert.equal(msg422.includes('[object Object]'), false);
  assert.ok(msg422.includes('litellm_params.model: Field required'));
  assert.ok(msg422.includes('rpm: Input should be a valid integer'));

  const msgNested = errAdapter._extractGatewayError(
    {
      json: { detail: { error: { message: 'Invalid upstream credentials' } } },
      text: '',
    },
    'fallback'
  );
  assert.equal(msgNested, '模型网关: Invalid upstream credentials');
  assert.equal(msgNested.includes('[object Object]'), false);

  // Slow gateway server -> 504 timeout; closed port -> 502 network error
  const slowServer = http.createServer((_req, res) => {
    const t = setTimeout(() => {
      res.writeHead(200);
      res.end('{}');
    }, 3000);
    t.unref?.();
  });
  await new Promise((r) => slowServer.listen(0, '127.0.0.1', r));
  const slowPort = slowServer.address().port;
  try {
    const slowAdapter = new DshAdapter(
      loadConfig({
        skipDotEnv: true,
        env: { MODEL_GATEWAY_URL: `http://127.0.0.1:${slowPort}`, MODEL_GATEWAY_API_KEY: 'sk-master' },
      }),
      null
    );
    await assert.rejects(
      () =>
        slowAdapter.addGatewayModel(
          { modelName: 'slow-model', providerModel: 'openai/slow' },
          { timeoutMs: 1000 }
        ),
      (err) => err?.statusCode === 504
    );
  } finally {
    await new Promise((r) => slowServer.close(r));
  }

  const deadAdapter = new DshAdapter(
    loadConfig({
      skipDotEnv: true,
      env: { MODEL_GATEWAY_URL: `http://127.0.0.1:${slowPort}`, MODEL_GATEWAY_API_KEY: 'sk-master' },
    }),
    null
  );
  await assert.rejects(
    () => deadAdapter.deleteGatewayModel('dead-id', { timeoutMs: 1500 }),
    (err) => err?.statusCode === 502
  );
  assert.throws(() => deadAdapter._sanitizeGatewayModelId('bad..id'), (err) => err?.statusCode === 400);
  assert.equal(deadAdapter._sanitizeGatewayModelId('deepseek/deepseek-chat@v3+fp8'), 'deepseek/deepseek-chat@v3+fp8');

  // 3. Full App E2E: fallback on block/delete, slash ID update via POST /model/update, alias sync, remote roles & clearToken
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-qa-reg-'));
  const mockDsh = await startMockDshServer('qa-dsh-token-1234');
  const masterKey = 'sk-qa-master-key';
  const mockGw = await startMockModelGatewayServer({
    models: [
      {
        model_name: 'custom-ds-alias',
        litellm_params: { model: 'deepseek/deepseek-chat', api_base: 'https://api.deepseek.com/v1' },
        model_info: { id: 'org/model@v1+pro', db_model: true, blocked: false },
      },
    ],
    expectedKey: masterKey,
  });
  const app = createTestApp(dir, {
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: masterKey,
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // Configure live DSH
    await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: { url: mockDsh.url, apiToken: 'qa-dsh-token-1234' },
    });

    // Remote custom role `qx-1111...` preserved in /usage & cached within 30s
    const usage1 = await sendHttp(port, { path: '/api/agent-chat/usage?days=7', headers: authHeaders });
    assert.equal(usage1.status, 200);
    assert.ok(usage1.json.roles.some((r) => r.id === 'qx-11112222333344445555666677778888' && r.shortLabel === '网'));
    // Custom gateway alias `custom-ds-alias` with providerModel `deepseek/deepseek-chat` marks `deepseek/deepseek-chat` synced!
    const dsInCatalog = usage1.json.catalog.find((m) => m.id === 'deepseek/deepseek-chat');
    assert.ok(dsInCatalog);
    assert.equal(dsInCatalog.gatewaySynced, true);

    const profilesBefore = mockDsh.requests.filter((r) => r.body?.op === 'profiles').length;
    await sendHttp(port, { path: '/api/agent-chat/roles', headers: authHeaders });
    const profilesAfter = mockDsh.requests.filter((r) => r.body?.op === 'profiles').length;
    assert.equal(profilesAfter, profilesBefore, 'expected 30s profiles memory cache hit');

    // Update slash-containing model ID `org/model@v1+pro` -> uses POST /model/update with model_info.id
    const patchSlash = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/gateway-models/${encodeURIComponent('org/model@v1+pro')}`,
      headers: authHeaders,
      body: { modelName: 'custom-ds-alias', providerModel: 'deepseek/deepseek-chat', rpm: 88 },
    });
    assert.equal(patchSlash.status, 200);
    assert.ok(
      mockGw.requests.some(
        (r) => r.method === 'POST' && r.url === '/model/update' && r.body?.model_info?.id === 'org/model@v1+pro'
      )
    );

    // Bind global defaultAcpModel & developer default_model to `custom-ds-alias`, then block it -> auto fallback to DEFAULT_ACP_MODEL!
    await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/usage/set-default-model',
      headers: authHeaders,
      body: { model: 'custom-ds-alias' },
    });
    await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/usage/set-default-model',
      headers: authHeaders,
      body: { model: 'custom-ds-alias', roleId: 'developer' },
    });

    const blockSlash = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/gateway-models/${encodeURIComponent('org/model@v1+pro')}/block`,
      headers: authHeaders,
      body: { blocked: true },
    });
    assert.equal(blockSlash.status, 200);
    assert.equal(blockSlash.json.config.defaultAcpModel, DEFAULT_ACP_MODEL);
    assert.equal(blockSlash.json.roles.find((r) => r.id === 'developer').defaultModel, DEFAULT_ACP_MODEL);

    // Clear saved DSH token -> switches back to demo mode cleanly
    const clearTokRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: { clearToken: true },
    });
    assert.equal(clearTokRes.status, 200);
    assert.equal(clearTokRes.json.config.hasToken, false);
    assert.equal(clearTokRes.json.config.mode, 'demo');

    // Subagent fields (msgId + messageId, roleName + senderName, elapsedMs), room counts & approval desc/scopes (in demoMode)
    const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-qa-reg-demo-'));
    const demoApp = createTestApp(demoDir, { DEMO_MODE: 'true' });
    const { port: demoPort } = await demoApp.start();
    try {
      const demoCookie = await loginSession(demoPort);
      const demoHeaders = { Cookie: demoCookie };
      const sendRun = await sendHttp(demoPort, {
        method: 'POST',
        path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
        headers: demoHeaders,
        body: { content: '@operator 重启 nginx 网关服务' },
      });
      assert.equal(sendRun.status, 201);
      const active0 = sendRun.json.activeSubagents[0];
      assert.equal(active0.msgId, active0.messageId);
      assert.equal(active0.roleName, active0.senderName);
      assert.equal(typeof active0.elapsedMs, 'number');

      await sleep(70);
      const roomPoll = await sendHttp(demoPort, {
        path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}/messages`,
        headers: demoHeaders,
      });
      assert.equal(roomPoll.json.room.pendingApprovalCount, 1);
      const pendingMsg = roomPoll.json.messages.find((m) => m.id === active0.messageId);
      assert.ok(pendingMsg.approval.desc.length > 0);
      assert.deepEqual(pendingMsg.approval.scopes, ['once', 'session', 'all']);
    } finally {
      await demoApp.stop();
      fs.rmSync(demoDir, { recursive: true, force: true });
    }
  } finally {
    await app.stop();
    await mockDsh.close();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('QA Regression: AcpClient Windows agy.exe/agy.cmd resolution & stable prefixHash incremental hit', async () => {
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-agy-win-'));
  try {
    const cmdFile = path.join(tmpBin, 'agy.cmd');
    fs.writeFileSync(cmdFile, '@echo off\r\n', 'utf8');
    const specCmd = resolveAcpSpawnSpec('agy', ['acp'], { PATH: tmpBin, ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, 'win32');
    assert.equal(specCmd.command, 'C:\\Windows\\System32\\cmd.exe');
    assert.equal(specCmd.windowsVerbatimArguments, true);
    assert.ok(specCmd.args[3].includes('agy.cmd'));

    // When agy.exe also exists, prefer agy.exe directly without cmd.exe wrapper
    const exeFile = path.join(tmpBin, 'agy.exe');
    fs.writeFileSync(exeFile, '', 'utf8');
    const specExe = resolveAcpSpawnSpec('agy', ['acp'], { PATH: tmpBin }, 'win32');
    assert.equal(specExe.command, exeFile);
    assert.equal(specExe.windowsVerbatimArguments, false);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }

  // Verify stable base prefixHash hits incremental delta on Turn 2
  const miniMock = `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
      if (m.method === 'initialize') return out({ jsonrpc: '2.0', id: m.id, result: { agentCapabilities: { sessionCapabilities: { resume: true } } } });
      if (m.method === 'session/new' || m.method === 'session/resume') return out({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', configOptions: [] } });
      if (m.method === 'session/prompt') {
        out({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'SEEN:' + m.params.prompt[0].text } } } });
        return out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
      }
    });
  `;
  const pool = new AcpPoolManager();
  try {
    const t1 = await pool.runPrompt({
      sessionKey: 'stable-hash-sess',
      command: process.execPath,
      args: ['-e', miniMock],
      fullPrompt: 'SYS+TURN1',
      deltaPrompt: 'TURN1',
      prefixHash: 'stable-room-divider-hash',
    });
    assert.equal(t1.usedIncrementalDelta, false);
    assert.equal(t1.text, 'SEEN:SYS+TURN1');

    const t2 = await pool.runPrompt({
      sessionKey: 'stable-hash-sess',
      command: process.execPath,
      args: ['-e', miniMock],
      fullPrompt: 'SYS+TURN1+TURN2',
      deltaPrompt: 'ONLY_TURN2',
      prefixHash: 'stable-room-divider-hash',
    });
    assert.equal(t2.usedIncrementalDelta, true);
    assert.equal(t2.text, 'SEEN:ONLY_TURN2');
  } finally {
    await pool.shutdown();
  }
});

test('Luo Xiaohei 19-variant role avatar library: 384x384 PNG assets, look-key resolution & DSH 12 native sync', async () => {
  const hadWindow = 'window' in globalThis;
  if (!hadWindow) {
    globalThis.window = {
      location: { hash: '', pathname: '/', search: '' },
      addEventListener() {},
      removeEventListener() {},
    };
  }
  const {
    ROLE_AVATAR_COLLECTIONS,
    ROLE_AVATAR_PRESETS,
    normalizeRoleLookKey,
    resolveRoleLookKey,
    resolveRoleAvatarUrl,
  } = await import('../public/js/views/agent-chat.js');
  if (!hadWindow) {
    delete globalThis.window;
  }

  assert.equal(ROLE_AVATAR_PRESETS.length, 19);
  assert.deepEqual(ROLE_AVATAR_COLLECTIONS, ['全部', '统筹协作', '观察守护', '探索创造', '整理日常']);

  const rolesDir = path.resolve(process.cwd(), 'public', 'avatars', 'roles');
  for (const preset of ROLE_AVATAR_PRESETS) {
    const pngPath = path.join(rolesDir, `${preset.id}.png`);
    assert.equal(fs.existsSync(pngPath), true, `Missing Xiaohei avatar PNG: ${pngPath}`);
    const buf = fs.readFileSync(pngPath);
    // PNG IHDR width & height at bytes 16..23 (big-endian uint32)
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(buf.readUInt32BE(16), 384, `${preset.id}.png width should be 384`);
    assert.equal(buf.readUInt32BE(20), 384, `${preset.id}.png height should be 384`);
  }

  // Legacy alias mapping & look resolution
  assert.equal(normalizeRoleLookKey('/avatars/roles/architect.png'), 'planner');
  assert.equal(normalizeRoleLookKey('/avatars/roles/analyst.png'), 'treasurer');
  assert.equal(resolveRoleLookKey({ id: 'developer', avatar: 'developer' }), 'developer');
  assert.equal(resolveRoleLookKey({ id: 'qx-abcd', avatar: 'responder' }), 'responder');
  assert.equal(resolveRoleLookKey({ id: 'qx-abcd', avatar: 'unknown_slug' }), 'custom');
  assert.equal(resolveRoleAvatarUrl({ id: 'chief', avatar: 'chief' }), '/avatars/roles/chief.png?v=xiaohei1');
  assert.equal(resolveRoleAvatarUrl({ id: 'qx-abcd', avatar: '🔥' }), '');

  // Verify live DSH 12 profile sync transmits clean native Qixu look key (e.g. 'planner')
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-xiaohei-'));
  const mock = await startMockDshServer('xiaohei-sync-token');
  const app = createTestApp(dataDir);
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };
    const cfgRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: {
        url: mock.url,
        apiToken: 'xiaohei-sync-token',
        tlsInsecure: true,
        executionMode: 'dsh_acp',
      },
    });
    assert.equal(cfgRes.status, 200);

    const createRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/roles',
      headers: authHeaders,
      body: {
        name: '罗盘架构官',
        desc: '负责全局路径规划',
        definition: '把模糊目标拆成路径和里程碑',
        avatar: '/avatars/roles/planner.png?v=xiaohei1',
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.json.role.avatar, 'planner');
    assert.equal(createRes.json.remoteSynced, true);
    const profileCall = mock.requests.find((r) => r.path === '/v1/tasks/desk' && r.body?.op === 'profile');
    assert.ok(profileCall);
    assert.equal(profileCall.body.args.avatar, 'planner');
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 8. Resident Main Assistant + Dynamic #Channel Lifecycle & Auto-Spawn Suite
// =============================================================================

test('Main Assistant & #Channel unit: legacy SQLite smooth migration, deriveSpawnedChannelName & evaluateAssistantChannelSpawn', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const memDb = new DatabaseSync(':memory:');
  try {
    // Simulate legacy pre-migration agent_chat_rooms table with an existing custom room
    memDb.exec(`
      CREATE TABLE agent_chat_rooms (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        default_role_id TEXT NOT NULL DEFAULT 'developer',
        member_role_ids_json TEXT NOT NULL DEFAULT '[]',
        auto_egm_review INTEGER NOT NULL DEFAULT 1,
        team_mode INTEGER NOT NULL DEFAULT 0,
        context_budget_tokens INTEGER NOT NULL DEFAULT 12000,
        continuous_window_sec INTEGER NOT NULL DEFAULT 180,
        idle_split_minutes INTEGER NOT NULL DEFAULT 30,
        last_active_role_id TEXT NOT NULL DEFAULT '',
        last_user_msg_at TEXT NOT NULL DEFAULT '',
        divider_msg_id TEXT NOT NULL DEFAULT '',
        dsh_conversation_id TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO agent_chat_rooms (id, name, created_at, updated_at)
      VALUES ('room-legacy-1', '旧版现存频道', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    `);

    ensureAgentChatSchema({ db: memDb });

    const cols = memDb.prepare('PRAGMA table_info(agent_chat_rooms)').all().map((c) => c.name);
    for (const col of ['kind', 'origin', 'parent_room_id', 'spawned_by_msg_id', 'archived']) {
      assert.ok(cols.includes(col), `expected migrated column ${col}`);
    }

    const assistantRow = memDb.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(ASSISTANT_ROOM_ID);
    assert.ok(assistantRow, 'expected resident room-assistant-main even on non-empty legacy DB');
    assert.equal(assistantRow.kind, 'assistant');
    assert.equal(assistantRow.origin, 'system');
    assert.equal(assistantRow.pinned, 1);
    assert.equal(assistantRow.name, '主助理 · 小黑');
  } finally {
    memDb.close();
  }

  // deriveSpawnedChannelName cleans prefixes & leading '#' within 4..20 chars
  const cleanName = deriveSpawnedChannelName('帮我联合排查 PVE 宿主机与反代证书异常');
  assert.equal(cleanName.startsWith('#'), false);
  assert.ok(cleanName.length >= 4 && cleanName.length <= 20);
  assert.ok(cleanName.includes('PVE'));

  // Single-intent short commands stay 1v1
  for (const singlePrompt of [
    '帮我看下 PVE 状态',
    '记一条随手记：买网线',
    '你好',
    '@operator 帮我看一下宿主机内存',
  ]) {
    const res = evaluateAssistantChannelSpawn({ content: singlePrompt, roles: BUILTIN_DSH_ROLES });
    assert.equal(res.shouldSpawn, false, `expected no spawn for "${singlePrompt}"`);
  }

  // Multi-role / multi-domain / explicit @2+ / forceSpawnChannel triggers spawn
  const multiDomain = evaluateAssistantChannelSpawn({
    content: 'PVE 宿主机反代异常，请帮我编写自动恢复脚本并做安全审计加固',
    roles: BUILTIN_DSH_ROLES,
  });
  assert.equal(multiDomain.shouldSpawn, true);
  assert.ok(multiDomain.specialistRoleIds.length >= 2);
  assert.ok(multiDomain.memberRoleIds.includes('chief'));

  const multiMention = evaluateAssistantChannelSpawn({
    content: '@developer @guardian 看下鉴权漏洞',
    roles: BUILTIN_DSH_ROLES,
  });
  assert.equal(multiMention.shouldSpawn, true);
  assert.equal(multiMention.trigger, 'multi_mention');
  assert.deepEqual(multiMention.specialistRoleIds.slice(0, 2), ['developer', 'guardian']);
});

test('Main Assistant & #Channel E2E: bootstrap resident room, PATCH/PUT #rename & archive, 1v1 short chat, auto-spawn multi-role #channel & live card sync', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-assistant-spawn-'));
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) Bootstrap initializes room-assistant-main first & marks assistantRoomId
    const boot = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(boot.status, 200);
    assert.equal(boot.json.assistantRoomId, ASSISTANT_ROOM_ID);
    assert.equal(boot.json.defaultRoomId, ASSISTANT_ROOM_ID);
    assert.equal(boot.json.rooms[0].id, ASSISTANT_ROOM_ID);
    assert.equal(boot.json.rooms[0].kind, 'assistant');
    assert.equal(boot.json.rooms[0].origin, 'system');
    assert.equal(boot.json.rooms[0].pinned, true);

    // Resident main assistant cannot be deleted (409), while default #channel CAN be disbanded (200)
    const delAssistant = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}`,
      headers: authHeaders,
    });
    assert.equal(delAssistant.status, 409);
    assert.ok(delAssistant.json.error.includes('主助理'));

    const delOnlyChannel = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}`,
      headers: authHeaders,
    });
    assert.equal(delOnlyChannel.status, 200);
    assert.equal(delOnlyChannel.json.artifactsPreserved, true);

    // 2) POST / PATCH / PUT #channel strips leading '#' & supports archived + sorting
    const createdCh = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: { name: '  #PVE排障  ' },
    });
    assert.equal(createdCh.status, 201);
    assert.equal(createdCh.json.room.name, 'PVE排障');
    assert.equal(createdCh.json.room.kind, 'channel');
    assert.equal(createdCh.json.room.archived, false);
    const manualChId = createdCh.json.room.id;

    const badHashOnly = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${manualChId}`,
      headers: authHeaders,
      body: { name: '###' },
    });
    assert.equal(badHashOnly.status, 400);

    const patchedCh = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${manualChId}`,
      headers: authHeaders,
      body: { name: '#网络巡检专线', archived: true },
    });
    assert.equal(patchedCh.status, 200);
    assert.equal(patchedCh.json.room.name, '网络巡检专线');
    assert.equal(patchedCh.json.room.archived, true);

    const putUnarchive = await sendHttp(port, {
      method: 'PUT',
      path: `/api/agent-chat/rooms/${manualChId}`,
      headers: authHeaders,
      body: { name: '#核心网络专线', archived: false },
    });
    assert.equal(putUnarchive.status, 200);
    assert.equal(putUnarchive.json.room.name, '核心网络专线');
    assert.equal(putUnarchive.json.room.archived, false);

    // Re-archive manualChId and verify default list hides archived while ?includeArchived=1 sorts assistant first, archived last
    await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${manualChId}`,
      headers: authHeaders,
      body: { archived: true, pinned: true },
    });
    const roomsDefault = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(roomsDefault.status, 200);
    assert.equal(roomsDefault.json.rooms.some((r) => r.id === manualChId), false);
    const roomsOrdered = await sendHttp(port, { path: '/api/agent-chat/rooms?includeArchived=1', headers: authHeaders });
    assert.equal(roomsOrdered.status, 200);
    assert.equal(roomsOrdered.json.rooms[0].id, ASSISTANT_ROOM_ID);
    assert.equal(roomsOrdered.json.rooms.at(-1).id, manualChId);

    // 3) 1v1 short query in room-assistant-main stays in room-assistant-main without spawning a #channel
    const roomsBefore1v1 = roomsDefault.json.rooms.length;
    const msg1v1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '帮我看下 PVE 状态' },
    });
    assert.equal(msg1v1.status, 201);
    assert.equal(msg1v1.json.spawnedChannel, null);
    assert.equal(msg1v1.json.agentMessages.length, 1);
    assert.equal(msg1v1.json.agentMessages[0].roleId, 'chief');

    const roomsAfter1v1 = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(roomsAfter1v1.json.rooms.length, roomsBefore1v1);
    await sleep(80);

    // 4) Complex multi-role task in room-assistant-main auto-spawns #channel & runs multi-role background execution
    const spawnRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '帮我联合排查 PVE 宿主机与 OpenLucky 反代异常，编写自动恢复脚本并做安全审计',
        pageContext: { view: 'pve', label: '虚拟机 PVE', enabled: true },
      },
    });
    assert.equal(spawnRes.status, 201);
    assert.ok(spawnRes.json.spawnedChannel, 'expected newly spawned channel object');
    const spawnedRoom = spawnRes.json.spawnedChannel;
    assert.equal(spawnedRoom.kind, 'channel');
    assert.equal(spawnedRoom.origin, 'assistant_spawn');
    assert.equal(spawnedRoom.parentRoomId, ASSISTANT_ROOM_ID);
    assert.equal(spawnedRoom.autoEgmReview, true);
    assert.equal(spawnedRoom.teamMode, false);
    assert.equal(spawnedRoom.name.startsWith('#'), false);
    assert.ok(spawnedRoom.runningCount >= 2, 'expected multi-role specialists immediately running in background');

    const cardMsg = spawnRes.json.agentMessages[0];
    assert.equal(cardMsg.status, 'completed');
    assert.equal(cardMsg.roleId, 'chief');
    assert.equal(spawnedRoom.spawnedByMsgId, cardMsg.id);
    assert.ok(cardMsg.spawnedChannel);
    assert.equal(cardMsg.spawnedChannel.roomId, spawnedRoom.id);
    assert.equal(cardMsg.spawnedChannel.exists, true);
    assert.ok(cardMsg.spawnedChannel.memberRoles.length >= 3); // chief + >=2 specialists

    // Wait for background specialist tasks in spawnedRoom to finish
    await sleep(120);

    // Verify new channel actually ran multiple specialist replies!
    const chMsgsRes = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${spawnedRoom.id}/messages`,
      headers: authHeaders,
    });
    assert.equal(chMsgsRes.status, 200);
    const chAgentMsgs = chMsgsRes.json.messages.filter((m) => m.senderType === 'agent');
    assert.ok(chAgentMsgs.length >= 2, 'expected >=2 specialist replies in spawned channel');
    assert.ok(
      chAgentMsgs.every((m) => ['completed', 'waiting_approval'].includes(m.status)),
      'expected background specialist execution to settle'
    );

    // Rename spawned channel via PATCH -> verify assistant message's spawnedChannel.name & live stats sync immediately!
    const renameSpawned = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${spawnedRoom.id}`,
      headers: authHeaders,
      body: { name: '#PVE反代联合会诊室' },
    });
    assert.equal(renameSpawned.status, 200);
    assert.equal(renameSpawned.json.room.name, 'PVE反代联合会诊室');

    const pollAssistant = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    assert.equal(pollAssistant.status, 200);
    const syncedCardMsg = pollAssistant.json.messages.find((m) => m.id === cardMsg.id);
    assert.ok(syncedCardMsg);
    assert.equal(syncedCardMsg.spawnedChannel.name, 'PVE反代联合会诊室');
    assert.equal(syncedCardMsg.meta.spawnedChannel.name, 'PVE反代联合会诊室');
    assert.equal(syncedCardMsg.spawnedChannel.exists, true);
    assert.equal(syncedCardMsg.spawnedChannel.runningCount, 0);
    assert.ok(syncedCardMsg.spawnedChannel.messageCount >= 3);
    assert.ok(syncedCardMsg.spawnedChannel.lastMessagePreview.length > 0);

    // Also verify forceSpawnChannel: true works on short prompt
    const forcedSpawn = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '紧急排障', forceSpawnChannel: true },
    });
    assert.equal(forcedSpawn.status, 201);
    assert.ok(forcedSpawn.json.spawnedChannel?.id);
    assert.equal(forcedSpawn.json.spawnedChannel.origin, 'assistant_spawn');
    await sleep(100);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Production unconfigured guard, direct Model Gateway /v1/chat/completions, chief neon+high floor, chitchat guard & structured panelCards', async () => {
  // 1) Production mode (DEMO_MODE=false) with NO DSH token & NO model gateway key -> honest unconfigured guidance, zero fake traces/replies
  const dirUnconf = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-prod-unconf-'));
  const appUnconf = createTestApp(dirUnconf, {
    DEMO_MODE: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port: portUnconf } = await appUnconf.start();
  try {
    const cookie = await loginSession(portUnconf);
    const authHeaders = { Cookie: cookie };

    const boot = await sendHttp(portUnconf, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(boot.status, 200);
    assert.deepEqual(boot.json.aiEngineStatus, {
      mode: 'unconfigured',
      liveReady: false,
      gatewayReady: false,
      demoMode: false,
    });

    const hiRes = await sendHttp(portUnconf, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '你好',
        pageContext: { view: 'home', label: '首页概览', enabled: true },
      },
    });
    assert.equal(hiRes.status, 201);
    assert.equal(hiRes.json.spawnedChannel, null);
    const reply = hiRes.json.agentMessages[0];
    assert.equal(reply.status, 'completed');
    assert.equal(reply.senderName, '小黑');
    assert.equal(reply.meta.aiNotConfigured, true);
    assert.equal(reply.meta.executionMode, 'unconfigured');
    assert.equal(reply.meta.mode, 'unconfigured');
    assert.deepEqual(reply.traces, []);
    assert.equal(reply.modelUsed, '');
    assert.equal(reply.usage, null);
    assert.deepEqual(reply.panelCards, []);
    assert.equal(reply.content.includes('已处理请求'), false);
    assert.equal(reply.content.includes('实时面板数据快照'), false);
    assert.ok(reply.content.includes('尚未连接可用的 AI 引擎'));

    // Even a multi-role prompt MUST NOT auto-spawn a fake #channel in unconfigured production mode
    const complexRes = await sendHttp(portUnconf, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '帮我联合排查 PVE 宿主机与 OpenLucky 反代异常，编写自动恢复脚本并做安全审计',
      },
    });
    assert.equal(complexRes.status, 201);
    assert.equal(complexRes.json.spawnedChannel, null);
    assert.equal(complexRes.json.agentMessages[0].meta.aiNotConfigured, true);
  } finally {
    await appUnconf.stop();
    fs.rmSync(dirUnconf, { recursive: true, force: true });
  }

  // 2) Production mode (DEMO_MODE=false) with ONLY Model Gateway URL + API Key (NO DSH Token) -> real /v1/chat/completions + panelCards + error handling
  let failNextGatewayCall = false;
  const mockGw = await startMockModelGatewayServer({
    models: ['deepseek/deepseek-chat'],
    expectedKey: 'sk-direct-gw-key-999',
    chatHandler: (body) => {
      if (failNextGatewayCall) {
        return { status: 500, body: { error: { message: 'upstream model overloaded' } } };
      }
      const userContent = [...(body?.messages || [])].reverse().find((m) => m.role === 'user')?.content || '';
      return {
        status: 200,
        body: {
          id: 'chatcmpl-real-001',
          model: body?.model || 'deepseek/deepseek-chat',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: `真实网关回复：已收到「${userContent}」，一切运行平稳。`,
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 135,
            completion_tokens: 42,
            total_tokens: 177,
          },
        },
      };
    },
  });
  const dirGw = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-prod-gw-'));
  const appGw = createTestApp(dirGw, {
    DEMO_MODE: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: 'sk-direct-gw-key-999',
  });
  const { port: portGw } = await appGw.start();
  try {
    const cookie = await loginSession(portGw);
    const authHeaders = { Cookie: cookie };

    const bootGw = await sendHttp(portGw, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(bootGw.status, 200);
    assert.deepEqual(bootGw.json.aiEngineStatus, {
      mode: 'model_gateway',
      liveReady: false,
      gatewayReady: true,
      demoMode: false,
    });

    // 2a) PVE panel query via direct Model Gateway -> returns real LLM text, real token usage AND structured panelCards
    const pveSend = await sendHttp(portGw, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '帮我看下当前 PVE 状态',
        pageContext: { view: 'pve', label: '虚拟机 PVE', enabled: true },
      },
    });
    assert.equal(pveSend.status, 201);
    const pveMsgId = pveSend.json.agentMessages[0].id;
    assert.equal(pveSend.json.agentMessages[0].senderName, '小黑');
    assert.equal(pveSend.json.agentMessages[0].thoughtLevel, 'high');

    await sleep(120);
    const pvePoll = await sendHttp(portGw, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const pveDone = pvePoll.json.messages.find((m) => m.id === pveMsgId);
    assert.equal(pveDone.status, 'completed');
    assert.equal(pveDone.meta.executionMode, 'model_gateway');
    assert.equal(pveDone.modelUsed, 'deepseek/deepseek-chat');
    assert.ok(pveDone.content.includes('真实网关回复'));
    assert.equal(pveDone.usage.inputTokens, 135);
    assert.equal(pveDone.usage.outputTokens, 42);
    assert.equal(pveDone.usage.totalTokens, 177);
    assert.ok(Array.isArray(pveDone.panelCards) && pveDone.panelCards.length === 1);
    assert.equal(pveDone.panelCards[0].view, 'pve');
    assert.ok(pveDone.panelCards[0].kpis.length >= 2);
    assert.ok(
      mockGw.requests.some(
        (r) => r.method === 'POST' && r.url === '/v1/chat/completions' && r.auth === 'Bearer sk-direct-gw-key-999'
      )
    );

    // 2b) Casual greeting "你好" via Model Gateway -> does NOT attach homepage snapshot or panelCards
    const gwHi = await sendHttp(portGw, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '你好',
        pageContext: { view: 'home', label: '首页概览', enabled: true },
      },
    });
    assert.equal(gwHi.status, 201);
    const gwHiId = gwHi.json.agentMessages[0].id;
    await sleep(120);
    const gwHiPoll = await sendHttp(portGw, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const gwHiDone = gwHiPoll.json.messages.find((m) => m.id === gwHiId);
    assert.equal(gwHiDone.status, 'completed');
    assert.deepEqual(gwHiDone.panelCards, []);
    assert.equal(gwHiDone.traces.some((t) => t.tool === 'mcp_read_snapshot'), false);
    const lastChatReq = [...mockGw.requests].reverse().find((r) => r.url === '/v1/chat/completions');
    assert.equal(String(lastChatReq?.body?.messages?.[0]?.content || '').includes('门户站点'), false);

    // 2c) Upstream error -> settles to status='failed' with clear Chinese error (never faking a demo reply)
    failNextGatewayCall = true;
    const gwErr = await sendHttp(portGw, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '帮我查一下异常日志' },
    });
    assert.equal(gwErr.status, 201);
    const gwErrId = gwErr.json.agentMessages[0].id;
    await sleep(120);
    const gwErrPoll = await sendHttp(portGw, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const gwErrDone = gwErrPoll.json.messages.find((m) => m.id === gwErrId);
    assert.equal(gwErrDone.status, 'failed');
    assert.ok(gwErrDone.content.includes('模型网关调用失败'));
    assert.ok(gwErrDone.content.includes('upstream model overloaded'));
  } finally {
    await appGw.stop();
    await mockGw.close();
    fs.rmSync(dirGw, { recursive: true, force: true });
  }

  // 3) Demo mode (DEMO_MODE=true): chief floor (gemini-4-neon + high), natural chitchat reply, zero fake tools/snapshots
  const dirDemo = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-demo-chitchat-'));
  const appDemo = createTestApp(dirDemo, { DEMO_MODE: 'true' });
  const { port: portDemo } = await appDemo.start();
  try {
    const cookie = await loginSession(portDemo);
    const authHeaders = { Cookie: cookie };

    const bootDemo = await sendHttp(portDemo, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(bootDemo.status, 200);
    assert.deepEqual(bootDemo.json.aiEngineStatus, {
      mode: 'demo',
      liveReady: false,
      gatewayReady: false,
      demoMode: true,
    });

    const demoHi = await sendHttp(portDemo, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '你好',
        pageContext: { view: 'home', label: '首页概览', enabled: true },
      },
    });
    assert.equal(demoHi.status, 201);
    const hiMsgId = demoHi.json.agentMessages[0].id;
    assert.equal(demoHi.json.agentMessages[0].senderName, '小黑');
    assert.equal(demoHi.json.agentMessages[0].modelUsed, 'antigravity/gemini-4-neon');
    assert.equal(demoHi.json.agentMessages[0].thoughtLevel, 'high');

    await sleep(90);
    const demoPoll = await sendHttp(portDemo, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    const hiDone = demoPoll.json.messages.find((m) => m.id === hiMsgId);
    assert.equal(hiDone.status, 'completed');
    assert.equal(hiDone.senderName, '小黑');
    assert.equal(hiDone.modelUsed, 'antigravity/gemini-4-neon');
    assert.equal(hiDone.thoughtLevel, 'high');
    assert.deepEqual(hiDone.traces, []);
    assert.deepEqual(hiDone.panelCards, []);
    assert.equal(hiDone.content.includes('已处理请求'), false);
    assert.equal(hiDone.content.includes('180 秒内群管家自动直通'), false);
    assert.equal(hiDone.content.includes('实时面板数据快照'), false);
    assert.ok(hiDone.content.includes('小黑'));
  } finally {
    await appDemo.stop();
    fs.rmSync(dirDemo, { recursive: true, force: true });
  }
});

// =============================================================================
// 11. Per-role Context Stats, Real Role Compaction & Prompt Cache Hit Rate
// =============================================================================

test('assembleRoomContext + computeRoleContexts: roleContextRow cut point, Layer 2 summary injection & cacheHitRate', () => {
  const baseMs = Date.parse('2026-12-05T07:00:00.000Z');
  const messages = [
    {
      id: 'm1',
      senderType: 'user',
      content: '@developer 请帮我深度排查 Node.js 内存泄漏问题并给出完整堆快照分析步骤' + '细节'.repeat(80),
      createdAt: new Date(baseMs).toISOString(),
    },
    {
      id: 'm2',
      senderType: 'agent',
      roleId: 'developer',
      senderName: '开发员',
      status: 'completed',
      content: '已完成开发员深度分析：定位到缓存 Map 未做 LRU 清理导致持续增长' + '详情'.repeat(90),
      traces: [{ id: 'tr-dev-1', tool: 'heap_profile', output: 'HEAP_TRACE_' + 'A'.repeat(260) }],
      usage: { inputTokens: 1000, cachedTokens: 600, outputTokens: 200, totalTokens: 1200 },
      createdAt: new Date(baseMs + 1000).toISOString(),
    },
    {
      id: 'm3',
      senderType: 'user',
      content: '@operator 检查下 PVE 节点内存',
      createdAt: new Date(baseMs + 2000).toISOString(),
    },
    {
      id: 'm4',
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维员',
      status: 'completed',
      content: 'PVE 内存占用 62%，正常。',
      usage: { inputTokens: 500, cachedTokens: 150, outputTokens: 50, totalTokens: 550 },
      createdAt: new Date(baseMs + 3000).toISOString(),
    },
    {
      id: 'm5',
      senderType: 'user',
      content: '@developer 继续给出最小修复补丁',
      createdAt: new Date(baseMs + 4000).toISOString(),
    },
  ];

  const room = {
    id: 'room-ctx-unit',
    name: '上下文单测房',
    defaultRoleId: 'developer',
    memberRoleIds: ['chief', 'developer', 'operator'],
    contextBudgetTokens: 12000,
  };

  // Before compaction: developer has highest usedTokens, cacheHitRate = (600+150)/(1000+500) = 50%
  const statsBefore = computeRoleContexts({ room, messages, roles: BUILTIN_DSH_ROLES });
  assert.equal(statsBefore.inputTokens, 1500);
  assert.equal(statsBefore.cachedTokens, 750);
  assert.equal(statsBefore.cacheHitRate, 50);
  assert.equal(statsBefore.roleContexts[0].roleId, 'developer');
  assert.equal(statsBefore.roleContexts[0].cacheHitRate, 60);
  const opCtx = statsBefore.roleContexts.find((r) => r.roleId === 'operator');
  assert.equal(opCtx.cacheHitRate, 30);
  assert.ok(statsBefore.roleContexts[0].usedTokens > opCtx.usedTokens);

  // assembleRoomContext with roleContextRow compacted after m2 excludes m1/m2 and injects Layer 2 frozen summary
  const withoutCompact = assembleRoomContext({
    room,
    messages,
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'developer',
    nowMs: baseMs + 5000,
  });
  const withCompact = assembleRoomContext({
    room,
    messages,
    roles: BUILTIN_DSH_ROLES,
    targetRoleId: 'developer',
    roleContextRow: {
      compacted_after_msg_id: 'm2',
      summary_text: '已定位 Node.js 内存泄漏源自未设上限的缓存 Map，待补充 LRU 淘汰补丁。',
    },
    nowMs: baseMs + 5000,
  });
  assert.equal(withCompact.promptContext.includes('HEAP_TRACE_'), false);
  assert.ok(withCompact.promptContext.includes('[角色冻结摘要]'));
  assert.ok(withCompact.promptContext.includes('缓存 Map'));
  assert.ok(withCompact.contextStats.usedTokens < withoutCompact.contextStats.usedTokens);
});

test('HTTP API: GET messages returns sorted roleContexts & POST /compact supports single-role and all-roles compaction', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-role-compact-'));
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // Create a clean multi-role channel
    const createRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: {
        name: '上下文压缩联调室',
        memberRoleIds: ['chief', 'developer', 'operator', 'reviewer'],
        defaultRoleId: 'developer',
      },
    });
    assert.equal(createRes.status, 201);
    const roomId = createRes.json.room.id;

    // Seed long developer turn + medium operator turn directly with real usage/traces for deterministic assertions
    const t0 = Date.parse('2026-12-05T07:10:00.000Z');
    const insertMsg = app.db.db.prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'completed', '', 'null', 'mention', 'test', '', 0, '', ?, 'null', 'null', ?, '{}', ?, ?)
    `);

    insertMsg.run(
      'msg-dev-u1',
      roomId,
      'user',
      'admin',
      'admin',
      '',
      '@developer 请重构 SQLite 索引与连接池逻辑，并给出完整压测与回归脚本。' + '需求补充内容'.repeat(60),
      '[]',
      'null',
      new Date(t0).toISOString(),
      new Date(t0).toISOString()
    );
    insertMsg.run(
      'msg-dev-a1',
      roomId,
      'agent',
      'developer',
      '开发员',
      'developer',
      '已完成 SQLite 连接池重构与索引优化，写入延迟从 42ms 降至 8ms。' + '实现细节说明'.repeat(80),
      JSON.stringify([
        { id: 'tr-1', tool: 'code_edit', output: 'DIFF_SUMMARY_' + 'B'.repeat(420) },
      ]),
      JSON.stringify({ inputTokens: 2000, cachedTokens: 1200, outputTokens: 350, totalTokens: 2350 }),
      new Date(t0 + 1000).toISOString(),
      new Date(t0 + 1000).toISOString()
    );
    insertMsg.run(
      'msg-op-u1',
      roomId,
      'user',
      'admin',
      'admin',
      '',
      '@operator 巡检一下 PVE 宿主机磁盘健康与反向代理证书到期时间。' + '巡检项'.repeat(25),
      '[]',
      'null',
      new Date(t0 + 2000).toISOString(),
      new Date(t0 + 2000).toISOString()
    );
    insertMsg.run(
      'msg-op-a1',
      roomId,
      'agent',
      'operator',
      '运维员',
      'operator',
      'PVE 磁盘 SMART 全部健康，证书剩余 68 天有效。' + '巡检结果明细'.repeat(30),
      JSON.stringify([
        { id: 'tr-2', tool: 'pve_check', output: 'PVE_SMART_OK_' + 'C'.repeat(160) },
      ]),
      JSON.stringify({ inputTokens: 1000, cachedTokens: 300, outputTokens: 120, totalTokens: 1120 }),
      new Date(t0 + 3000).toISOString(),
      new Date(t0 + 3000).toISOString()
    );

    // 1) GET messages returns contextStats.roleContexts sorted by usedTokens descending + cache metrics
    const getRes = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${roomId}/messages`,
      headers: authHeaders,
    });
    assert.equal(getRes.status, 200);
    const stats0 = getRes.json.contextStats;
    assert.ok(Array.isArray(stats0.roleContexts) && stats0.roleContexts.length >= 4);
    assert.equal(stats0.inputTokens, 3000);
    assert.equal(stats0.cachedTokens, 1500);
    assert.equal(stats0.cacheHitRate, 50);

    for (let i = 1; i < stats0.roleContexts.length; i++) {
      assert.ok(
        stats0.roleContexts[i - 1].usedTokens >= stats0.roleContexts[i].usedTokens,
        'roleContexts must be sorted by usedTokens descending'
      );
    }
    const devBefore = stats0.roleContexts.find((r) => r.roleId === 'developer');
    const opBefore = stats0.roleContexts.find((r) => r.roleId === 'operator');
    assert.equal(stats0.roleContexts[0].roleId, 'developer');
    assert.equal(devBefore.canCompact, true);
    assert.equal(devBefore.compactCount, 0);
    assert.equal(devBefore.cacheHitRate, 60);
    assert.equal(opBefore.canCompact, true);
    assert.equal(opBefore.compactCount, 0);
    assert.equal(opBefore.cacheHitRate, 30);

    // 2) POST /compact { roleId: 'developer' } compacts ONLY developer
    const compactDevRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/compact`,
      headers: authHeaders,
      body: { roleId: 'developer' },
    });
    assert.equal(compactDevRes.status, 200);
    assert.equal(compactDevRes.json.ok, true);
    assert.equal(compactDevRes.json.scope, 'role');
    assert.equal(compactDevRes.json.targetRoleId, 'developer');
    assert.ok(compactDevRes.json.savedTokens > 0);
    assert.equal(compactDevRes.json.compactedRoles.length, 1);
    assert.equal(compactDevRes.json.compactedRoles[0].roleId, 'developer');

    const devAfterSingle = compactDevRes.json.contextStats.roleContexts.find((r) => r.roleId === 'developer');
    const opAfterSingle = compactDevRes.json.contextStats.roleContexts.find((r) => r.roleId === 'operator');
    assert.ok(devAfterSingle.usedTokens < devBefore.usedTokens, 'developer usedTokens should drop significantly');
    assert.equal(devAfterSingle.compactCount, 1);
    assert.equal(devAfterSingle.activeMessageCount, 0);
    assert.equal(devAfterSingle.canCompact, false);
    assert.ok(devAfterSingle.savedTokensTotal > 0);
    assert.ok(devAfterSingle.summaryExcerpt.length > 0 && devAfterSingle.summaryExcerpt.length <= 100);
    assert.ok(devAfterSingle.lastCompactedAt.length > 0);
    // Operator must remain untouched
    assert.equal(opAfterSingle.usedTokens, opBefore.usedTokens);
    assert.equal(opAfterSingle.compactCount, 0);
    assert.equal(opAfterSingle.canCompact, true);

    // 3) POST /compact without roleId compacts ALL remaining compactable roles (operator)
    const compactAllRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${roomId}/compact`,
      headers: authHeaders,
      body: {},
    });
    assert.equal(compactAllRes.status, 200);
    assert.equal(compactAllRes.json.ok, true);
    assert.equal(compactAllRes.json.scope, 'all');
    assert.equal(compactAllRes.json.targetRoleId, '');
    assert.ok(compactAllRes.json.savedTokens >= 0);
    assert.ok(compactAllRes.json.compactedRoles.some((r) => r.roleId === 'operator'));

    const opAfterAll = compactAllRes.json.contextStats.roleContexts.find((r) => r.roleId === 'operator');
    const devAfterAll = compactAllRes.json.contextStats.roleContexts.find((r) => r.roleId === 'developer');
    assert.equal(opAfterAll.compactCount, 1);
    assert.equal(opAfterAll.canCompact, false);
    assert.ok(opAfterAll.usedTokens < opBefore.usedTokens);
    // Developer already had canCompact=false so it wasn't redundantly re-compacted
    assert.equal(devAfterAll.compactCount, 1);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 12. 1v1 Role Direct Message (DM): POST /api/agent-chat/dm
// =============================================================================

test('POST /api/agent-chat/dm: idempotent creation, chief reuse, strict 1v1 routing & unrestricted DM deletion', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-dm-'));
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) chief reuses resident assistant room without creating a duplicate
    const chiefDm = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/dm',
      headers: authHeaders,
      body: { roleId: 'chief' },
    });
    assert.equal(chiefDm.status, 200);
    assert.equal(chiefDm.json.ok, true);
    assert.equal(chiefDm.json.created, false);
    assert.equal(chiefDm.json.room.id, ASSISTANT_ROOM_ID);
    assert.equal(chiefDm.json.room.kind, 'assistant');

    // 2) Creating DM with developer -> 201 with deterministic room-dm-developer
    const devDm1 = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/dm',
      headers: authHeaders,
      body: { roleId: 'developer' },
    });
    assert.equal(devDm1.status, 201);
    assert.equal(devDm1.json.ok, true);
    assert.equal(devDm1.json.created, true);
    assert.equal(devDm1.json.room.id, 'room-dm-developer');
    assert.equal(devDm1.json.room.kind, 'dm');
    assert.equal(devDm1.json.room.origin, 'direct');
    assert.equal(devDm1.json.room.defaultRoleId, 'developer');
    assert.deepEqual(devDm1.json.room.memberRoleIds, ['developer']);
    assert.equal(devDm1.json.room.autoEgmReview, false);
    assert.equal(devDm1.json.room.teamMode, false);

    // 3) Archive and re-open same DM -> idempotent 200, created=false, auto-unarchived
    const archiveRes = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/rooms/room-dm-developer',
      headers: authHeaders,
      body: { archived: true },
    });
    assert.equal(archiveRes.status, 200);
    assert.equal(archiveRes.json.room.archived, true);

    const devDm2 = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/dm',
      headers: authHeaders,
      body: { roleId: 'developer' },
    });
    assert.equal(devDm2.status, 200);
    assert.equal(devDm2.json.created, false);
    assert.equal(devDm2.json.room.id, 'room-dm-developer');
    assert.equal(devDm2.json.room.archived, false);

    // 4) Sending a message in DM room forces 100% routing to defaultRoleId even with @operator / ops keywords
    const sendDm = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms/room-dm-developer/messages',
      headers: authHeaders,
      body: {
        content: '@operator 帮我巡检一下 PVE 容器和 WAF 防火墙，多角色会诊并建群排查',
        teamMode: true,
      },
    });
    assert.equal(sendDm.status, 201);
    assert.equal(sendDm.json.spawnedChannel, null);
    assert.deepEqual(sendDm.json.routing.targetRoleIds, ['developer']);
    assert.equal(sendDm.json.routing.primaryRoleId, 'developer');
    assert.equal(sendDm.json.routing.routeMode, 'direct_dm');
    assert.equal(sendDm.json.agentMessages.length, 1);
    assert.equal(sendDm.json.agentMessages[0].roleId, 'developer');

    // 5) Deleting DM room succeeds even when only 1 normal #channel room exists
    const delDm = await sendHttp(port, {
      method: 'DELETE',
      path: '/api/agent-chat/rooms/room-dm-developer',
      headers: authHeaders,
    });
    assert.equal(delDm.status, 200);
    assert.equal(delDm.json.ok, true);
    assert.equal(delDm.json.deletedId, 'room-dm-developer');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 13. Channel Member Management (Manual Add/Remove + Chief Guard + Auto-Join)
// =============================================================================

test('Channel members: PATCH/PUT memberRoleIds & addRoleId/removeRoleId, chief protection & dynamic Auto-Join on dispatch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-channel-members-'));
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) Create a focused #channel with only chief + developer
    const chRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: {
        name: '动态拉人协作频道',
        memberRoleIds: ['chief', 'developer'],
        defaultRoleId: 'developer',
      },
    });
    assert.equal(chRes.status, 201);
    const chId = chRes.json.room.id;
    assert.deepEqual(chRes.json.room.memberRoleIds, ['chief', 'developer']);

    // 2) Manual addRoleId & removeRoleId via PATCH
    const addRev = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${chId}`,
      headers: authHeaders,
      body: { addRoleId: 'reviewer' },
    });
    assert.equal(addRev.status, 200);
    assert.deepEqual(addRev.json.room.memberRoleIds, ['chief', 'developer', 'reviewer']);

    const remRev = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${chId}`,
      headers: authHeaders,
      body: { removeRoleId: 'reviewer' },
    });
    assert.equal(remRev.status, 200);
    assert.deepEqual(remRev.json.room.memberRoleIds, ['chief', 'developer']);

    // 3) Chief (group steward) cannot be removed via removeRoleId OR direct memberRoleIds array
    const tryRemChief = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${chId}`,
      headers: authHeaders,
      body: { removeRoleId: 'chief' },
    });
    assert.equal(tryRemChief.status, 200);
    assert.ok(tryRemChief.json.room.memberRoleIds.includes('chief'));

    const putWithoutChief = await sendHttp(port, {
      method: 'PUT',
      path: `/api/agent-chat/rooms/${chId}`,
      headers: authHeaders,
      body: { memberRoleIds: ['developer'] },
    });
    assert.equal(putWithoutChief.status, 200);
    assert.deepEqual(putWithoutChief.json.room.memberRoleIds, ['chief', 'developer']);

    // Non-channel room rejects addRoleId
    const addOnAssistant = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}`,
      headers: authHeaders,
      body: { addRoleId: 'operator' },
    });
    assert.equal(addOnAssistant.status, 400);

    // 4) Strict channel scoping: outside @mention & outside keywords MUST NOT silently auto-join non-members
    const t0 = Date.parse('2026-12-05T09:00:00.000Z');
    const mentionOutsideRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/messages`,
      headers: authHeaders,
      body: { content: '@operator 请检查一下 PVE 宿主机负载', nowMs: t0 },
    });
    assert.equal(mentionOutsideRes.status, 201);
    assert.deepEqual(mentionOutsideRes.json.autoJoinedRoleIds, []);
    assert.equal(mentionOutsideRes.json.room.memberRoleIds.includes('operator'), false);
    assert.ok(mentionOutsideRes.json.routing.targetRoleIds.every((id) => ['chief', 'developer'].includes(id)));

    const keywordOutsideRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/messages`,
      headers: authHeaders,
      body: {
        content: '帮我检查一下 WAF 防火墙拦截日志和漏洞风险',
        nowMs: t0 + 10 * 60 * 1000, // beyond continuous window
        skipAutoDivider: true,
      },
    });
    assert.equal(keywordOutsideRes.status, 201);
    assert.deepEqual(keywordOutsideRes.json.autoJoinedRoleIds, []);
    assert.equal(keywordOutsideRes.json.room.memberRoleIds.includes('guardian'), false);

    // 5) Once explicitly added via PATCH addRoleId, @operator routes directly to operator and persists
    const addOp = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${chId}`,
      headers: authHeaders,
      body: { addRoleId: 'operator' },
    });
    assert.equal(addOp.status, 200);
    assert.ok(addOp.json.room.memberRoleIds.includes('operator'));

    const mentionMemberRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/messages`,
      headers: authHeaders,
      body: { content: '@operator 请检查一下 PVE 宿主机负载', nowMs: t0 + 11 * 60 * 1000, skipAutoDivider: true },
    });
    assert.equal(mentionMemberRes.status, 201);
    assert.deepEqual(mentionMemberRes.json.routing.targetRoleIds, ['operator']);

    // Verify persistence via GET /api/agent-chat/rooms
    const roomsList = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    const persisted = roomsList.json.rooms.find((r) => r.id === chId);
    assert.ok(persisted.memberRoleIds.includes('chief'));
    assert.ok(persisted.memberRoleIds.includes('developer'));
    assert.ok(persisted.memberRoleIds.includes('operator'));
    assert.equal(persisted.memberRoleIds.includes('guardian'), false);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 14. Cross-device Unread Count: last_read_at, unreadCount, totalUnreadCount, POST /read & ?markRead=1
// =============================================================================

test('Unread count: async agent replies increment unreadCount & totalUnreadCount, cleared by POST /read and GET /messages?markRead=1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-unread-'));
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) Fresh bootstrap & rooms start with 0 unread
    const initRooms = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(initRooms.status, 200);
    assert.equal(initRooms.json.totalUnreadCount, 0);
    for (const r of initRooms.json.rooms) {
      assert.equal(r.unreadCount, 0);
      assert.ok(r.lastReadAt.length > 0);
    }

    // 2) Create a background #channel + a 1v1 DM, send async messages to both
    const chRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: { name: '后台告警巡检群', memberRoleIds: ['chief', 'developer'] },
    });
    assert.equal(chRes.status, 201);
    const chId = chRes.json.room.id;

    const dmRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/dm',
      headers: authHeaders,
      body: { roleId: 'operator' },
    });
    assert.equal(dmRes.status, 201);
    const dmId = dmRes.json.room.id;

    // Sleep briefly so message completion timestamps are strictly after room creation last_read_at
    await sleep(15);

    const sendCh = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/messages`,
      headers: authHeaders,
      body: { content: '@developer 请检查接口响应耗时' },
    });
    assert.equal(sendCh.status, 201);

    const sendDm = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmId}/messages`,
      headers: authHeaders,
      body: { content: '帮我看一下 PVE 负载状态' },
    });
    assert.equal(sendDm.status, 201);

    // Wait for async demo replies to transition from running -> completed
    await sleep(120);

    const roomsWithUnread = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(roomsWithUnread.status, 200);
    const chRoom = roomsWithUnread.json.rooms.find((r) => r.id === chId);
    const dmRoom = roomsWithUnread.json.rooms.find((r) => r.id === dmId);
    assert.ok(chRoom.unreadCount >= 1, `expected channel unreadCount >= 1, got ${chRoom.unreadCount}`);
    assert.ok(dmRoom.unreadCount >= 1, `expected DM unreadCount >= 1, got ${dmRoom.unreadCount}`);
    assert.equal(
      roomsWithUnread.json.totalUnreadCount,
      roomsWithUnread.json.rooms.reduce((s, r) => s + (r.archived ? 0 : r.unreadCount), 0)
    );
    assert.ok(roomsWithUnread.json.totalUnreadCount >= 2);

    // 3) POST /api/agent-chat/rooms/:id/read clears chId unreadCount to 0
    const markChRead = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/read`,
      headers: authHeaders,
    });
    assert.equal(markChRead.status, 200);
    assert.equal(markChRead.json.ok, true);
    assert.equal(markChRead.json.roomId, chId);
    assert.equal(markChRead.json.unreadCount, 0);
    assert.ok(markChRead.json.lastReadAt.length > 0);

    const roomsAfterChRead = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(roomsAfterChRead.json.rooms.find((r) => r.id === chId).unreadCount, 0);
    assert.ok(roomsAfterChRead.json.rooms.find((r) => r.id === dmId).unreadCount >= 1);

    // 4) GET /api/agent-chat/rooms/:id/messages?markRead=1 automatically clears dmId unreadCount
    const getDmMarkRead = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${dmId}/messages?markRead=1`,
      headers: authHeaders,
    });
    assert.equal(getDmMarkRead.status, 200);
    assert.equal(getDmMarkRead.json.room.unreadCount, 0);

    const roomsFinal = await sendHttp(port, { path: '/api/agent-chat/rooms', headers: authHeaders });
    assert.equal(roomsFinal.json.rooms.find((r) => r.id === dmId).unreadCount, 0);
    assert.equal(roomsFinal.json.totalUnreadCount, 0);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 15. Full-Catalog Model Enable/Disable Switches (POST /api/agent-chat/models/toggle)
// =============================================================================

test('Model toggles: single & batch disable/enable, persistence, default fallback, at-least-1 guard & auto-selection skip', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-model-toggle-'));
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) Initially no models are user-disabled
    const initModels = await sendHttp(port, { path: '/api/agent-chat/models', headers: authHeaders });
    assert.equal(initModels.status, 200);
    assert.deepEqual(initModels.json.config.disabledModelIds, []);
    assert.ok(initModels.json.managedModels.every((m) => m.enabled === true && m.userDisabled === false));
    assert.ok(initModels.json.availableModels.some((m) => m.id === DEFAULT_ACP_MODEL));

    // 2) Disable default model (antigravity/gemini-4-neon) -> persists & auto-falls back defaultAcpModel
    const disableNeon = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/models/toggle',
      headers: authHeaders,
      body: { modelId: DEFAULT_ACP_MODEL, enabled: false },
    });
    assert.equal(disableNeon.status, 200);
    assert.equal(disableNeon.json.ok, true);
    assert.equal(disableNeon.json.changedCount, 1);
    assert.ok(disableNeon.json.disabledModelIds.includes(DEFAULT_ACP_MODEL));
    assert.ok(
      disableNeon.json.defaultModelFallback && disableNeon.json.defaultModelFallback !== DEFAULT_ACP_MODEL,
      'default model should auto-fallback when disabled'
    );

    // Verify GET /models, /bootstrap & /usage all reflect enabled=false, userDisabled=true & exclude from availableModels
    for (const ep of ['/api/agent-chat/models', '/api/agent-chat/bootstrap', '/api/agent-chat/usage?days=7']) {
      const r = await sendHttp(port, { path: ep, headers: authHeaders });
      assert.equal(r.status, 200);
      assert.ok(r.json.config.disabledModelIds.includes(DEFAULT_ACP_MODEL), `${ep} config.disabledModelIds`);
      const neonEntry = r.json.managedModels.find((m) => m.id === DEFAULT_ACP_MODEL);
      assert.equal(neonEntry.enabled, false, `${ep} neon.enabled`);
      assert.equal(neonEntry.userDisabled, true, `${ep} neon.userDisabled`);
      assert.equal(
        r.json.availableModels.some((m) => m.id === DEFAULT_ACP_MODEL),
        false,
        `${ep} availableModels must exclude disabled model`
      );
    }

    // 3) Auto-selection & dispatch skips disabled model (even for chief whose default was neon)
    const dispatchRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '帮我分析一下当前系统的整体健康度', disableAutoSpawn: true },
    });
    assert.equal(dispatchRes.status, 201);
    const chosenModel = dispatchRes.json.agentMessages[0].modelUsed;
    assert.ok(chosenModel && chosenModel !== DEFAULT_ACP_MODEL, `expected enabled fallback model, got ${chosenModel}`);

    // 4) Batch disable two models -> changedCount=2, then batch re-enable -> changedCount=2
    const batchDisable = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/models/toggle',
      headers: authHeaders,
      body: { modelIds: ['antigravity/gemini-2.5-pro', 'antigravity/gemini-2.5-flash'], enabled: false },
    });
    assert.equal(batchDisable.status, 200);
    assert.equal(batchDisable.json.changedCount, 2);
    assert.ok(batchDisable.json.disabledModelIds.includes('antigravity/gemini-2.5-pro'));
    assert.ok(batchDisable.json.disabledModelIds.includes('antigravity/gemini-2.5-flash'));

    // 5) Guard: cannot disable ALL remaining available models (409)
    const allAvailIds = initModels.json.availableModels.map((m) => m.id);
    const tryDisableAll = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/models/toggle',
      headers: authHeaders,
      body: { modelIds: allAvailIds, enabled: false },
    });
    assert.equal(tryDisableAll.status, 409);

    // 6) Batch re-enable restores enabled=true cleanly
    const batchEnable = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/models/toggle',
      headers: authHeaders,
      body: {
        modelIds: [DEFAULT_ACP_MODEL, 'antigravity/gemini-2.5-pro', 'antigravity/gemini-2.5-flash'],
        enabled: true,
      },
    });
    assert.equal(batchEnable.status, 200);
    assert.equal(batchEnable.json.changedCount, 3);
    assert.deepEqual(batchEnable.json.disabledModelIds, []);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Model alignment (effectiveModel & same-family ACP fallback), PATCH role autoModel=false, failure placeholder replacement & multi-quote reply', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-align-'));
  const app = createTestApp(dir, { DEMO_MODE: 'false' });
  const { port } = await app.start();

  // Custom mock DSH server where antigravity/claude-opus-4-6-thinking is listed FIRST
  // and gemini-4-* does NOT exist (only antigravity/gemini-2.5-pro & antigravity/gemini-2.5-flash).
  const mockRequests = [];
  const taskStates = new Map();
  let taskSeq = 0;

  const mockDshServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    mockRequests.push({ method: req.method, path: url.pathname + url.search, body });

    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'POST' && url.pathname === '/v1/tasks/desk') {
      const { op } = body;
      if (op === 'bootstrap') return reply(200, { pending: 0, tasks: [], chats: [] });
      if (op === 'plan-models') {
        return reply(200, {
          goalLimit: 6000,
          options: [
            {
              id: 'antigravity/claude-opus-4-6-thinking',
              provider: 'antigravity',
              executor: 'anthropic',
              available: true,
              efforts: ['high'],
            },
            {
              id: 'antigravity/gemini-2.5-pro',
              provider: 'antigravity',
              executor: 'google',
              available: true,
              efforts: ['low', 'medium', 'high'],
            },
            {
              id: 'antigravity/gemini-2.5-flash',
              provider: 'antigravity',
              executor: 'google',
              available: true,
              efforts: ['low', 'medium'],
            },
          ],
        });
      }
      if (op === 'profiles-list') return reply(200, []);
      if (op === 'profile-save') return reply(200, { ok: true });
      return reply(200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/v1/tasks') {
      taskSeq += 1;
      const tid = `t-align-${taskSeq}`;
      const promptStr = String(body.prompt || '');
      const state = promptStr.includes('TRIGGER_FAIL_WITH_ERR')
        ? { id: tid, status: 'failed', error: 'fatal schema mismatch', result: null }
        : promptStr.includes('TRIGGER_FAIL_EMPTY')
          ? { id: tid, status: 'failed', result: null }
          : { id: tid, status: 'completed', result: { answer: `收到（模型=${body.scheduled_model?.model || ''}）` } };
      taskStates.set(tid, state);
      return reply(200, { id: tid, status: 'queued' });
    }

    const getTaskMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)$/);
    if (req.method === 'GET' && getTaskMatch) {
      const tid = decodeURIComponent(getTaskMatch[1]);
      return reply(200, taskStates.get(tid) || { id: tid, status: 'running' });
    }

    const eventsMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/events$/);
    if (req.method === 'GET' && eventsMatch) {
      return reply(200, []);
    }
    const usageMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/usage$/);
    if (req.method === 'GET' && usageMatch) {
      return reply(200, { totalTokens: 120 });
    }
    const artMatch = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/artifacts$/);
    if (req.method === 'GET' && artMatch) {
      return reply(200, []);
    }
    return reply(404, { error: 'not found' });
  });

  await new Promise((resolve) => mockDshServer.listen(0, '127.0.0.1', resolve));
  const mockDshPort = mockDshServer.address().port;

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // Configure live DSH pointing to our custom mock
    const cfgRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: {
        url: `http://127.0.0.1:${mockDshPort}`,
        apiToken: 'test-token-align',
        executionMode: 'dsh_acp',
      },
    });
    assert.equal(cfgRes.status, 200);

    // 1) Bootstrap & GET /roles MUST return effectiveModel/resolvedModel = antigravity/gemini-2.5-pro
    //    (same Gemini family, NEVER jumping to antigravity/claude-opus-4-6-thinking even though Claude is listed first!)
    const bootRes = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(bootRes.status, 200);
    const devBoot = bootRes.json.roles.find((r) => r.id === 'developer');
    assert.equal(devBoot.effectiveModel, 'antigravity/gemini-2.5-pro');
    assert.equal(devBoot.resolvedModel, 'antigravity/gemini-2.5-pro');

    const rolesRes = await sendHttp(port, { path: '/api/agent-chat/roles', headers: authHeaders });
    assert.equal(rolesRes.status, 200);
    const devRole = rolesRes.json.roles.find((r) => r.id === 'developer');
    assert.equal(devRole.effectiveModel, 'antigravity/gemini-2.5-pro');

    // Open 1v1 DM with developer and send "你好": executed model MUST equal effectiveModel!
    const dmRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/dm',
      headers: authHeaders,
      body: { roleId: 'developer' },
    });
    assert.equal(dmRes.status, 201);
    const dmRoomId = dmRes.json.room.id;

    const hiRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '你好' },
    });
    assert.equal(hiRes.status, 201);
    const hiAgent = hiRes.json.agentMessages[0];
    assert.equal(hiAgent.modelUsed, devBoot.effectiveModel);
    assert.equal(hiAgent.modelUsed, 'antigravity/gemini-2.5-pro');
    const hiTaskReq = mockRequests.filter((r) => r.method === 'POST' && r.path === '/v1/tasks').at(-1);
    assert.equal(hiTaskReq.body.scheduled_model.model, 'antigravity/gemini-2.5-pro');

    // Sync GET /messages so hiAgent settles to 'completed' before next turn
    const settleHi = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
    });
    assert.equal(settleHi.status, 200);
    assert.equal(settleHi.json.messages.find((m) => m.id === hiAgent.id).status, 'completed');

    // 2) PATCH /api/agent-chat/roles/developer with explicit defaultModel -> persists autoModel=false
    //    and clamps effort to model's supported efforts (['high']) instead of sending unsupported 'low'!
    const patchDev = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { defaultModel: 'antigravity/claude-opus-4-6-thinking' },
    });
    assert.equal(patchDev.status, 200);
    assert.equal(patchDev.json.role.defaultModel, 'antigravity/claude-opus-4-6-thinking');
    assert.equal(patchDev.json.role.effectiveModel, 'antigravity/claude-opus-4-6-thinking');
    assert.equal(patchDev.json.role.autoModel, false);

    const pinnedHi = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '你好呀' },
    });
    assert.equal(pinnedHi.status, 201);
    assert.equal(pinnedHi.json.agentMessages[0].modelUsed, 'antigravity/claude-opus-4-6-thinking');
    assert.equal(pinnedHi.json.agentMessages[0].autoModelSelected, false);
    assert.equal(pinnedHi.json.agentMessages[0].thoughtLevel, 'high');

    // Settle pinnedHi before next dispatches
    await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders });

    // Restore developer back to auto (dsh-auto) -> autoModel=true & effectiveModel returns to gemini-2.5-pro
    const resetDev = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { defaultModel: 'dsh-auto' },
    });
    assert.equal(resetDev.status, 200);
    assert.equal(resetDev.json.role.autoModel, true);
    assert.equal(resetDev.json.role.effectiveModel, 'antigravity/gemini-2.5-pro');

    // 3) Failure bubble placeholder replacement in syncLiveRoomTasks (with error & with empty error)
    const failWithErrRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '请执行 TRIGGER_FAIL_WITH_ERR 检查' },
    });
    assert.equal(failWithErrRes.status, 201);
    const failErrMsgId = failWithErrRes.json.agentMessages[0].id;

    // Settle first failure before triggering second failure
    const syncedFirstFail = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
    });
    assert.equal(syncedFirstFail.status, 200);

    const failEmptyRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '请执行 TRIGGER_FAIL_EMPTY 检查' },
    });
    assert.equal(failEmptyRes.status, 201);
    const failEmptyMsgId = failEmptyRes.json.agentMessages[0].id;

    // GET /messages triggers syncLiveRoomTasks -> replaces "正在思考与执行…" with readable error & populates meta.error
    const syncedMsgsRes = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
    });
    assert.equal(syncedMsgsRes.status, 200);
    const failErrMsg = syncedMsgsRes.json.messages.find((m) => m.id === failErrMsgId);
    assert.equal(failErrMsg.status, 'failed');
    assert.equal(failErrMsg.content.includes('正在思考与执行'), false);
    assert.match(failErrMsg.content, /执行失败：fatal schema mismatch/);
    assert.equal(failErrMsg.meta.error, 'fatal schema mismatch');
    assert.equal(failErrMsg.error, 'fatal schema mismatch');

    const failEmptyMsg = syncedMsgsRes.json.messages.find((m) => m.id === failEmptyMsgId);
    assert.equal(failEmptyMsg.status, 'failed');
    assert.equal(failEmptyMsg.content.includes('正在思考与执行'), false);
    assert.match(failEmptyMsg.content, /执行失败/);
    assert.ok(failEmptyMsg.meta.error && failEmptyMsg.meta.error.length > 0);

    // 4) Multi-Quote Reply (replyToMessageIds): dedupe, persistence, readback & ordered prompt injection
    const q1Id = hiRes.json.userMessage.id;
    const q2Id = hiRes.json.agentMessages[0].id;

    // Invalid ID -> 404
    const badQuoteRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '引用不存在的消息', replyToMessageIds: [q1Id, 'msg-does-not-exist'] },
    });
    assert.equal(badQuoteRes.status, 404);

    const multiQuoteRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: {
        content: '请结合上面两条消息给出总结',
        replyToMessageIds: [q1Id, q2Id, q1Id], // duplicate q1Id should be deduped
      },
    });
    assert.equal(multiQuoteRes.status, 201);
    const mqUser = multiQuoteRes.json.userMessage;
    assert.deepEqual(mqUser.replyToMessageIds, [q1Id, q2Id]);
    assert.equal(mqUser.replyToMsgId, q1Id);
    assert.equal(mqUser.replyToMessageId, q1Id);
    assert.equal(mqUser.replyToSnapshots.length, 2);
    assert.equal(mqUser.replyToSnapshots[0].id, q1Id);
    assert.equal(mqUser.replyToSnapshots[1].id, q2Id);
    assert.deepEqual(mqUser.replyToSnapshot, mqUser.replyToSnapshots[0]);

    // Verify GET /messages returns persisted multi-quote fields cleanly
    const readBackMq = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
    });
    const mqStored = readBackMq.json.messages.find((m) => m.id === mqUser.id);
    assert.deepEqual(mqStored.replyToMessageIds, [q1Id, q2Id]);
    assert.equal(mqStored.replyToSnapshots.length, 2);

    // Verify DSH prompt contains BOTH quoted messages in exact order!
    const mqTaskReq = mockRequests.filter((r) => r.method === 'POST' && r.path === '/v1/tasks').at(-1);
    const idx1 = mqTaskReq.body.prompt.indexOf('【用户引用的第 1 条消息（');
    const idx2 = mqTaskReq.body.prompt.indexOf('【用户引用的第 2 条消息（');
    assert.ok(idx1 >= 0, 'prompt must inject 1st quoted message');
    assert.ok(idx2 > idx1, 'prompt must inject 2nd quoted message after 1st');
    assert.ok(mqTaskReq.body.prompt.includes('你好'), '1st quoted message text missing');
    assert.ok(mqTaskReq.body.prompt.includes('收到（模型=antigravity/gemini-2.5-pro）'), '2nd quoted message text missing');
  } finally {
    await new Promise((resolve) => mockDshServer.close(resolve));
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Per-role thoughtLevel persistence & dispatch, model efforts/defaultEffort normalization, suffix alignment & legacy failed row fallback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-thought-level-'));
  const app = createTestApp(dir, { DEMO_MODE: 'false' });
  const { port } = await app.start();

  const mockRequests = [];
  let seq = 0;
  const mockDshServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    mockRequests.push({ method: req.method, path: url.pathname + url.search, body });

    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'POST' && url.pathname === '/v1/tasks/desk') {
      const { op } = body;
      if (op === 'bootstrap') return reply(200, { pending: 0, tasks: [], chats: [] });
      if (op === 'plan-models') {
        return reply(200, {
          goalLimit: 6000,
          options: [
            { id: 'antigravity/gemini-3.8-flash-high', provider: 'antigravity', executor: 'google', available: true },
            { id: 'antigravity/gemini-2.5-pro', provider: 'antigravity', executor: 'google', available: true },
            { id: 'openai/gpt-5-codex', provider: 'openai', executor: 'opencode', available: true },
            { id: 'deepseek/deepseek-chat', provider: 'deepseek', executor: 'litellm', available: true },
          ],
        });
      }
      if (op === 'profiles-list') return reply(200, []);
      if (op === 'profile-save') return reply(200, { ok: true });
      return reply(200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/v1/tasks') {
      seq += 1;
      return reply(200, { id: `t-tl-${seq}`, status: 'queued' });
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+$/.test(url.pathname)) {
      return reply(200, { id: url.pathname.split('/').pop(), status: 'completed', result: { answer: 'ok' } });
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/(events|artifacts)$/.test(url.pathname)) {
      return reply(200, []);
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/usage$/.test(url.pathname)) {
      return reply(200, { totalTokens: 60 });
    }
    return reply(404, { error: 'not found' });
  });

  await new Promise((resolve) => mockDshServer.listen(0, '127.0.0.1', resolve));
  const mockDshPort = mockDshServer.address().port;

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    const cfgRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: {
        url: `http://127.0.0.1:${mockDshPort}`,
        apiToken: 'test-token-tl',
        executionMode: 'dsh_acp',
      },
    });
    assert.equal(cfgRes.status, 200);

    // 1) Verify model efforts & defaultEffort normalization across /bootstrap, /models, /usage
    for (const ep of ['/api/agent-chat/bootstrap', '/api/agent-chat/models', '/api/agent-chat/usage?days=7']) {
      const r = await sendHttp(port, { path: ep, headers: authHeaders });
      assert.equal(r.status, 200);
      const list = r.json.managedModels || r.json.models || [];
      const flashHigh = list.find((m) => m.id === 'antigravity/gemini-3.8-flash-high');
      const gemPro = list.find((m) => m.id === 'antigravity/gemini-2.5-pro');
      const codex = list.find((m) => m.id === 'openai/gpt-5-codex');
      const dsChat = list.find((m) => m.id === 'deepseek/deepseek-chat');

      assert.deepEqual(flashHigh.efforts, ['high'], `${ep} flash-high efforts`);
      assert.equal(flashHigh.defaultEffort, 'high', `${ep} flash-high defaultEffort`);
      assert.deepEqual(gemPro.efforts, ['low', 'medium', 'high'], `${ep} gemini-2.5-pro efforts`);
      assert.equal(gemPro.defaultEffort, 'medium', `${ep} gemini-2.5-pro defaultEffort`);
      assert.deepEqual(codex.efforts, ['low', 'medium', 'high', 'xhigh'], `${ep} codex efforts`);
      assert.equal(codex.defaultEffort, 'medium', `${ep} codex defaultEffort`);
      assert.deepEqual(dsChat.efforts, [], `${ep} deepseek-chat efforts`);
      assert.equal(dsChat.defaultEffort, '', `${ep} deepseek-chat defaultEffort`);
    }

    // 2) Auto mode with suffix-based model (gemini-3.8-flash-high) MUST align thoughtLevel='high' on short "你好"
    const dmRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/dm',
      headers: authHeaders,
      body: { roleId: 'developer' },
    });
    assert.equal(dmRes.status, 201);
    const dmRoomId = dmRes.json.room.id;

    const suffixHi = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '你好' },
    });
    assert.equal(suffixHi.status, 201);
    assert.equal(suffixHi.json.agentMessages[0].modelUsed, 'antigravity/gemini-3.8-flash-high');
    assert.equal(suffixHi.json.agentMessages[0].thoughtLevel, 'high');
    await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders });

    // 3) PATCH /roles/developer: pin gemini-2.5-pro + manual thoughtLevel='high' -> short "你好" MUST run 'high'
    const patchHigh = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { defaultModel: 'antigravity/gemini-2.5-pro', thoughtLevel: 'high' },
    });
    assert.equal(patchHigh.status, 200);
    assert.equal(patchHigh.json.role.thoughtLevel, 'high');
    assert.equal(patchHigh.json.role.effectiveModel, 'antigravity/gemini-2.5-pro');

    const hiHigh = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '你好' },
    });
    assert.equal(hiHigh.status, 201);
    assert.equal(hiHigh.json.agentMessages[0].thoughtLevel, 'high');
    assert.equal(mockRequests.filter((r) => r.method === 'POST' && r.path === '/v1/tasks').at(-1).body.scheduled_model.effort, 'high');
    await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders });

    // 4) PATCH /roles/developer -> thoughtLevel='low', even complex architectural prompt honors manual 'low'
    const patchLow = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { thoughtLevel: 'low' },
    });
    assert.equal(patchLow.status, 200);
    assert.equal(patchLow.json.role.thoughtLevel, 'low');

    const complexLow = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '请做一次完整的系统架构与根因深度分析并给出重构方案' },
    });
    assert.equal(complexLow.status, 201);
    assert.equal(complexLow.json.agentMessages[0].thoughtLevel, 'low');
    await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders });

    // 5) PATCH /roles/developer -> thoughtLevel='xhigh' on codex persists & invalid value falls back to 'auto'
    const patchXhigh = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { defaultModel: 'openai/gpt-5-codex', thoughtLevel: 'xhigh' },
    });
    assert.equal(patchXhigh.status, 200);
    assert.equal(patchXhigh.json.role.thoughtLevel, 'xhigh');

    const patchInvalid = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { thoughtLevel: 'ultra-invalid' },
    });
    assert.equal(patchInvalid.status, 200);
    assert.equal(patchInvalid.json.role.thoughtLevel, 'auto');

    // 6) Legacy failed row in DB with placeholder content & empty meta.error -> GET /messages extracts trace error & replaces placeholder
    const legacyId = 'msg-legacy-failed-placeholder';
    const ts = new Date().toISOString();
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'developer', '开发员', 'developer', 1, '开发员 正在思考与执行…', 'failed', '', 'null', 'dm', 'dm', '', 0, '', ?, 'null', 'null', 'null', '{}', ?, ?)
      `)
      .run(
        legacyId,
        dmRoomId,
        JSON.stringify([{ id: 'tr-legacy-1', tool: 'error', output: 'legacy upstream timeout 504', at: ts }]),
        ts,
        ts
      );

    const legacyRead = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
    });
    assert.equal(legacyRead.status, 200);
    const legacyMsg = legacyRead.json.messages.find((m) => m.id === legacyId);
    assert.equal(legacyMsg.status, 'failed');
    assert.equal(legacyMsg.error, 'legacy upstream timeout 504');
    assert.equal(legacyMsg.content.includes('正在思考与执行'), false);
    assert.match(legacyMsg.content, /执行失败：legacy upstream timeout 504/);
  } finally {
    await new Promise((resolve) => mockDshServer.close(resolve));
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DSH 12 real contract: preserve upstream efforts:[], effort=null for antigravity/* & deepseek-*, effort=high for gpt-6-luna, and suffixed auto-tier match', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-dsh12-contract-'));
  const app = createTestApp(dir, { DEMO_MODE: 'false' });
  const { port } = await app.start();

  const dshPlanOptions = [
    { id: 'antigravity/claude-opus-5-5-high', provider: 'antigravity', available: true, efforts: [] },
    { id: 'antigravity/gemini-4-carbon-high', provider: 'antigravity', available: true, efforts: [] },
    { id: 'antigravity/gemini-4-neon-high', provider: 'antigravity', available: true, efforts: [] },
    { id: 'antigravity/gemini-4-neon-medium', provider: 'antigravity', available: true, efforts: [] },
    { id: 'deepseek-flash', provider: 'deepseek', available: true, efforts: [] },
    { id: 'deepseek-v4-pro', provider: 'deepseek', available: true, efforts: [] },
    { id: 'gpt-5.6-luna', provider: 'openai', available: true, efforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gpt-6-luna', provider: 'openai', available: true, efforts: ['low', 'medium', 'high', 'xhigh'] },
  ];
  const optionById = new Map(dshPlanOptions.map((o) => [o.id, o]));
  const postedTasks = [];
  let seq = 0;

  const mockDsh12 = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'POST' && url.pathname === '/v1/tasks/desk') {
      if (body.op === 'bootstrap') return reply(200, { pending: 0, tasks: [], chats: [] });
      if (body.op === 'plan-models') return reply(200, { goalLimit: 6000, options: dshPlanOptions });
      if (body.op === 'profiles-list') return reply(200, []);
      if (body.op === 'profile-save') return reply(200, { ok: true });
      return reply(200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/v1/tasks') {
      // Enforce real DSH 12 scheduled_model validation strictly!
      const sm = body.scheduled_model;
      if (!sm || typeof sm !== 'object' || !Object.prototype.hasOwnProperty.call(sm, 'effort')) {
        return reply(400, { error: 'invalid request: scheduled_model.effort is required' });
      }
      const catalogEntry = optionById.get(sm.model);
      if (!catalogEntry) {
        return reply(400, { error: `schedule model unavailable: ${sm.model}` });
      }
      if (catalogEntry.efforts.length === 0) {
        if (sm.effort !== null) {
          return reply(400, { error: 'schedule model unavailable' });
        }
      } else if (!catalogEntry.efforts.includes(sm.effort)) {
        return reply(400, { error: 'schedule model unavailable' });
      }
      seq += 1;
      const tid = `t-dsh12-${seq}`;
      postedTasks.push({ tid, body });
      return reply(200, { id: tid, status: 'queued' });
    }

    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+$/.test(url.pathname)) {
      return reply(200, { id: url.pathname.split('/').pop(), status: 'completed', result: { answer: 'OK' } });
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/(events|artifacts)$/.test(url.pathname)) {
      return reply(200, []);
    }
    if (req.method === 'GET' && /^\/v1\/tasks\/[^/]+\/usage$/.test(url.pathname)) {
      return reply(200, { totalTokens: 40 });
    }
    return reply(404, { error: 'not found' });
  });

  await new Promise((resolve) => mockDsh12.listen(0, '127.0.0.1', resolve));
  const dsh12Port = mockDsh12.address().port;

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    const cfgRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/config',
      headers: authHeaders,
      body: {
        url: `http://127.0.0.1:${dsh12Port}`,
        apiToken: 'token-dsh12',
        executionMode: 'dsh_acp',
      },
    });
    assert.equal(cfgRes.status, 200);

    // 1) Upstream efforts: [] MUST be preserved verbatim (never overwritten with ['high'] or ['low','medium','high'])
    const bootRes = await sendHttp(port, { path: '/api/agent-chat/bootstrap', headers: authHeaders });
    assert.equal(bootRes.status, 200);
    const carbonModel = bootRes.json.models.find((m) => m.id === 'antigravity/gemini-4-carbon-high');
    const dsFlashModel = bootRes.json.models.find((m) => m.id === 'deepseek-flash');
    const gpt6Model = bootRes.json.models.find((m) => m.id === 'gpt-6-luna');
    assert.deepEqual(carbonModel.efforts, []);
    assert.equal(carbonModel.defaultEffort, '');
    assert.deepEqual(dsFlashModel.efforts, []);
    assert.equal(dsFlashModel.defaultEffort, '');
    assert.deepEqual(gpt6Model.efforts, ['low', 'medium', 'high', 'xhigh']);
    assert.equal(gpt6Model.defaultEffort, 'medium');

    // Chief's unsuffixed default (antigravity/gemini-4-neon) resolves to antigravity/gemini-4-neon-high
    const chiefBoot = bootRes.json.roles.find((r) => r.id === 'chief');
    assert.equal(chiefBoot.effectiveModel, 'antigravity/gemini-4-neon-high');

    // 2) Auto-tier chief message -> DSH ACP prefers full-tool Antigravity model (antigravity/gemini-4-neon-medium + effort: null)
    const chiefMsg = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '你好', disableAutoSpawn: true },
    });
    assert.equal(chiefMsg.status, 201);
    assert.equal(chiefMsg.json.agentMessages[0].status, 'queued');
    assert.equal(chiefMsg.json.agentMessages[0].modelUsed, 'antigravity/gemini-4-neon-medium');
    assert.deepEqual(postedTasks.at(-1).body.scheduled_model, {
      model: 'antigravity/gemini-4-neon-medium',
      effort: null,
    });
    await sendHttp(port, { path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`, headers: authHeaders });

    // 2b) Pin chief to suffixed Antigravity model -> MUST send effort: null to satisfy DSH 12 efforts:[] contract
    const patchChiefNeon = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/chief',
      headers: authHeaders,
      body: { defaultModel: 'antigravity/gemini-4-neon-high', autoModel: false },
    });
    assert.equal(patchChiefNeon.status, 200);
    const chiefNeon = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: { content: '测试 neon-high 契约', disableAutoSpawn: true },
    });
    assert.equal(chiefNeon.status, 201);
    assert.equal(chiefNeon.json.agentMessages[0].status, 'queued');
    assert.equal(chiefNeon.json.agentMessages[0].modelUsed, 'antigravity/gemini-4-neon-high');
    assert.deepEqual(postedTasks.at(-1).body.scheduled_model, {
      model: 'antigravity/gemini-4-neon-high',
      effort: null,
    });
    await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/chief',
      headers: authHeaders,
      body: { autoModel: true },
    });

    // 3) Deep architectural prompt to developer -> 4-pool router L4 flagship matches
    //    antigravity/claude-opus-5-5-high (or gemini-4-carbon-high) and sends effort: null -> 200 OK
    const dmRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/dm',
      headers: authHeaders,
      body: { roleId: 'developer' },
    });
    assert.equal(dmRes.status, 201);
    const dmRoomId = dmRes.json.room.id;

    const deepDev = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '请做一次完整的系统架构与根因深度分析并输出优化设计方案' },
    });
    assert.equal(deepDev.status, 201);
    assert.equal(deepDev.json.agentMessages[0].status, 'queued');
    assert.equal(deepDev.json.agentMessages[0].modelUsed, 'antigravity/claude-opus-5-5-high');
    assert.deepEqual(postedTasks.at(-1).body.scheduled_model, {
      model: 'antigravity/claude-opus-5-5-high',
      effort: null,
    });
    await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders });

    // 4) Pin developer to deepseek-flash (efforts: []) -> dispatches via DSH with effort: null -> 200 OK
    const patchDs = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { defaultModel: 'deepseek-flash' },
    });
    assert.equal(patchDs.status, 200);
    assert.equal(patchDs.json.role.effectiveModel, 'deepseek-flash');

    const dsMsg = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '测试 deepseek-flash 连通性' },
    });
    assert.equal(dsMsg.status, 201);
    assert.equal(dsMsg.json.agentMessages[0].status, 'queued');
    assert.equal(dsMsg.json.agentMessages[0].modelUsed, 'deepseek-flash');
    assert.deepEqual(postedTasks.at(-1).body.scheduled_model, {
      model: 'deepseek-flash',
      effort: null,
    });
    await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders });

    // 5) Pin developer to gpt-6-luna + thoughtLevel='high' -> dispatches via DSH with effort: 'high' -> 200 OK
    const patchGpt6 = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { defaultModel: 'gpt-6-luna', thoughtLevel: 'high' },
    });
    assert.equal(patchGpt6.status, 200);
    assert.equal(patchGpt6.json.role.effectiveModel, 'gpt-6-luna');
    assert.equal(patchGpt6.json.role.thoughtLevel, 'high');

    const gpt6Msg = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages`,
      headers: authHeaders,
      body: { content: '测试 gpt-6-luna high 档位' },
    });
    assert.equal(gpt6Msg.status, 201);
    assert.equal(gpt6Msg.json.agentMessages[0].status, 'queued');
    assert.equal(gpt6Msg.json.agentMessages[0].modelUsed, 'gpt-6-luna');
    assert.equal(gpt6Msg.json.agentMessages[0].thoughtLevel, 'high');
    assert.deepEqual(postedTasks.at(-1).body.scheduled_model, {
      model: 'gpt-6-luna',
      effort: 'high',
    });

    // 6) One-click retry (POST /rooms/:id/messages/:msgId/retry):
    //    a) Retry a failed agent message after switching developer to deepseek-flash -> uses latest model, cleans dead failed shell, zero duplicate user msg!
    await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders });
    const origUserMsgId = gpt6Msg.json.userMessage.id;
    const deadFailedId = 'msg-dead-failed-retry';
    const tsFail = new Date().toISOString();
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'developer', '开发员', 'developer', 1, '执行失败：old failure', 'failed', ?, 'null', 'dm', 'dm', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(deadFailedId, dmRoomId, origUserMsgId, JSON.stringify({ triggerMessageId: origUserMsgId, error: 'old failure' }), tsFail, tsFail);

    // Switch developer to deepseek-flash before retrying
    const switchBeforeRetry = await sendHttp(port, {
      method: 'PATCH',
      path: '/api/agent-chat/roles/developer',
      headers: authHeaders,
      body: { defaultModel: 'deepseek-flash' },
    });
    assert.equal(switchBeforeRetry.status, 200);

    const beforeRetryCount = (await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders }))
      .json.messages.filter((m) => m.senderType === 'user').length;

    const retryFailedRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages/${deadFailedId}/retry`,
      headers: authHeaders,
      body: {},
    });
    assert.equal(retryFailedRes.status, 200);
    assert.equal(retryFailedRes.json.ok, true);
    assert.equal(retryFailedRes.json.retriedFromMsgId, deadFailedId);
    assert.equal(retryFailedRes.json.triggerMessageId, origUserMsgId);
    assert.equal(retryFailedRes.json.cleanedFailedMsgId, deadFailedId);
    assert.equal(retryFailedRes.json.agentMessages.length, 1);
    assert.equal(retryFailedRes.json.agentMessages[0].modelUsed, 'deepseek-flash');
    assert.deepEqual(postedTasks.at(-1).body.scheduled_model, { model: 'deepseek-flash', effort: null });

    const afterRetryMsgs = (await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders })).json.messages;
    // Dead failed message cleaned up; no duplicate user message inserted!
    assert.equal(afterRetryMsgs.some((m) => m.id === deadFailedId), false);
    assert.equal(afterRetryMsgs.filter((m) => m.senderType === 'user').length, beforeRetryCount);

    //    b) Retry a completed agent message -> replaces superseded answer in-place with a fresh answer
    const completedAgentId = retryFailedRes.json.agentMessages[0].id;
    const retryCompletedRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages/${completedAgentId}/retry`,
      headers: authHeaders,
      body: {},
    });
    assert.equal(retryCompletedRes.status, 200);
    assert.equal(retryCompletedRes.json.cleanedFailedMsgId, completedAgentId);
    assert.equal(retryCompletedRes.json.triggerMessageId, origUserMsgId);
    const afterCompletedRetry = (await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders })).json.messages;
    assert.equal(afterCompletedRetry.some((m) => m.id === completedAgentId), false);
    assert.equal(afterCompletedRetry.some((m) => m.id === retryCompletedRes.json.agentMessages[0].id), true);

    //    c) Retry directly on a user message -> re-dispatches without duplicating the user message
    const retryUserRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${dmRoomId}/messages/${origUserMsgId}/retry`,
      headers: authHeaders,
      body: {},
    });
    assert.equal(retryUserRes.status, 200);
    assert.equal(retryUserRes.json.triggerMessageId, origUserMsgId);
    assert.equal(retryUserRes.json.agentMessages.length, 1);
    const afterUserRetry = (await sendHttp(port, { path: `/api/agent-chat/rooms/${dmRoomId}/messages`, headers: authHeaders })).json.messages;
    assert.equal(afterUserRetry.filter((m) => m.senderType === 'user').length, beforeRetryCount);
  } finally {
    await new Promise((resolve) => mockDsh12.close(resolve));
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
