import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../server/config.mjs';
import { createApp } from '../server/index.mjs';
import { HubDatabase } from '../server/db.mjs';
import {
  HUB_READ_TOOL_OPENAI_DEFS,
  buildHubReadToolManifestPrompt,
  executeHubReadTool,
  isHubReadToolName,
} from '../server/lib/hub-read-tools.mjs';
import {
  ASSISTANT_ROOM_ID,
  extractPageSnapshot,
  inferQueriedPanelViews,
} from '../server/routes/agent-chat.mjs';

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

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-hub-read-tools-'));
  const config = loadConfig({ skipDotEnv: true, DATA_DIR: dir, DEMO_MODE: 'false' });
  const db = new HubDatabase(config);
  return {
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

function startMockDshLiveServer(token = 'dsh-hub-read-test-token') {
  const taskCreationCalls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    const respond = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.headers.authorization !== `Bearer ${token}`) {
      return respond(401, { error: 'unauthorized' });
    }
    if (req.method === 'POST' && req.url === '/v1/tasks/desk') {
      if (body.op === 'bootstrap') return respond(200, { pending: 0, tasks: [], chats: [] });
      if (body.op === 'plan-models') {
        return respond(200, {
          options: [
            { id: 'antigravity/gemini-4-neon', provider: 'antigravity', available: true, efforts: ['low', 'medium', 'high'] },
          ],
        });
      }
      if (body.op === 'profiles') return respond(200, { items: [] });
      if (body.op === 'rules') return respond(200, { grants: [], editable: false, registered: true });
      return respond(200, {});
    }
    if (req.method === 'POST' && req.url === '/v1/tasks') {
      taskCreationCalls.push(body);
      return respond(200, { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    }
    return respond(404, { error: 'not found' });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        token,
        taskCreationCalls,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function startMockHubToolsGateway({ rejectTools400 = false } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ method: req.method, url: req.url, body });

    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { id: 'antigravity/gemini-4-neon' },
            { id: 'antigravity/gemini-4-hydrogen' },
            { id: 'deepseek-flash' },
          ],
        })
      );
      return;
    }

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
            { model_name: 'antigravity/gemini-4-hydrogen', litellm_params: { model: 'antigravity/gemini-4-hydrogen' } },
            { model_name: 'deepseek-flash', litellm_params: { model: 'deepseek-flash' } },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = messages
        .filter((m) => m?.role === 'system')
        .map((m) => String(m.content || ''))
        .join('\n\n');
      const hasTools = Array.isArray(body?.tools) && body.tools.length > 0;
      const wantsStream = Boolean(body?.stream);
      const model = body?.model || 'antigravity/gemini-4-neon';

      // Semantic dispatcher lightweight JSON classification call
      if (!hasTools && !wantsStream && Number(body?.max_tokens || 0) <= 200 && body?.temperature === 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-sem',
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    executionTarget: 'direct_chat',
                    confidence: 0.98,
                    taskKind: 'hub_query',
                    dispatchMode: 'single',
                    primaryRoleId: 'chief',
                    supportRoleIds: [],
                    needsPostReview: false,
                    modelTier: 'L1',
                    reason: 'Kuro Hub 订阅状态只读查询',
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 30, total_tokens: 70 },
          })
        );
        return;
      }

      if (rejectTools400 && hasTools) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'tools not supported for this model' } }));
        return;
      }

      const toolResultMsg = [...messages].reverse().find((m) => m.role === 'tool');
      const userMsg = [...messages].reverse().find((m) => m.role === 'user');
      const userText = String(userMsg?.content || '');

      // Round 1: call hub_subscriptions_list
      if (hasTools && !toolResultMsg && userText.includes('订阅情况')) {
        const argStr = JSON.stringify({ includeDevices: true });
        if (wantsStream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-hub-tc-1',
              model,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_hub_subs_1',
                        type: 'function',
                        function: { name: 'hub_subscriptions_list', arguments: argStr },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })}\n\n`
          );
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-hub-tc-1',
              model,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 150, completion_tokens: 20, total_tokens: 170 },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-hub-tc-1',
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_hub_subs_1',
                      type: 'function',
                      function: { name: 'hub_subscriptions_list', arguments: argStr },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 150, completion_tokens: 20, total_tokens: 170 },
          })
        );
        return;
      }

      // Round 2 (or 400 fallback without tools): produce real answer
      let replyText = '当前暂无订阅信息。';
      if (toolResultMsg) {
        const parsed = JSON.parse(String(toolResultMsg.content || '{}'));
        const firstSub = parsed?.data?.subscriptions?.[0];
        replyText = firstSub
          ? `你的主力订阅「${firstSub.name}」（状态：${firstSub.effectiveStatus}，脱敏标识 ${firstSub.tokenMasked}）已用流量 ${firstSub.usedHuman} / ${firstSub.quotaHuman}（剩余 ${firstSub.remainingHuman}，占比 ${firstSub.usedPct}%），当前活跃设备 ${firstSub.activeDeviceCount}/${firstSub.maxDevices} 台，在线节点 ${firstSub.onlineBoundNodeCount}/${firstSub.boundNodeCount} 台。`
          : '当前没有活跃订阅。';
      } else if (rejectTools400) {
        replyText = sysText.includes('我的主力订阅')
          ? '已通过面板实时快照读取你的主力订阅：流量与到期状态正常。'
          : '未找到快照数据。';
      }

      if (wantsStream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-hub-final',
            model,
            choices: [{ index: 0, delta: { content: replyText }, finish_reason: null }],
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-hub-final',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 220, completion_tokens: 60, total_tokens: 280 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-hub-final',
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: replyText }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 220, completion_tokens: 60, total_tokens: 280 },
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('HUB_READ_TOOL_OPENAI_DEFS, isHubReadToolName, and buildHubReadToolManifestPrompt', () => {
  assert.equal(HUB_READ_TOOL_OPENAI_DEFS.length, 3);
  const names = HUB_READ_TOOL_OPENAI_DEFS.map((d) => d.function.name);
  assert.deepEqual(names, ['hub_subscriptions_list', 'hub_vps_nodes_list', 'hub_system_overview']);
  for (const name of names) {
    assert.equal(isHubReadToolName(name), true);
  }
  assert.equal(isHubReadToolName('session_list'), false);
  assert.equal(isHubReadToolName(''), false);

  const manifestPrompt = buildHubReadToolManifestPrompt();
  assert.ok(manifestPrompt.includes('hub_subscriptions_list'));
  assert.ok(manifestPrompt.includes('hub_vps_nodes_list'));
  assert.ok(manifestPrompt.includes('hub_system_overview'));
  assert.ok(manifestPrompt.includes('[[NEED_DSH_TOOLS]]'));
});

test('hub_subscriptions_list returns real traffic/expiry/devices/nodes and strictly omits raw token & uuid', async () => {
  const { db, cleanup } = createTempDb();
  try {
    const rawSecretToken1 = 'subtok-SUPER-SECRET-TOKEN-998877665544';
    const rawSecretUuid1 = '11112222-3333-4444-8555-666677778888';
    const rawSecretToken2 = 'subtok-ANOTHER-RAW-SECRET-1122334455';
    const rawSecretUuid2 = '99998888-7777-4666-8555-444433332222';

    const nodeJp = db.createNode({
      name: 'JP-Tokyo-01',
      region: 'JP',
      provider: 'Vultr',
      protocol: 'vless',
      port: 443,
      enabled: true,
      status: 'online',
      latencyMs: 42,
      staticCredential: 'STATIC-NODE-CRED-SECRET-XYZ',
      adapterUsername: 'panel-admin-secret',
      adapterSecret: 'panel-password-secret',
    });
    const nodeSg = db.createNode({
      name: 'SG-02',
      region: 'SG',
      provider: 'DO',
      protocol: 'hysteria2',
      port: 8443,
      enabled: true,
      status: 'offline',
      latencyMs: 0,
    });
    const nodeDisabled = db.createNode({
      name: 'US-Disabled',
      region: 'US',
      provider: 'Linode',
      enabled: false,
      status: 'online',
      latencyMs: 120,
    });

    const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const futureExpire = new Date(nowMs + 15 * 24 * 3600 * 1000).toISOString();
    const pastExpire = new Date(nowMs - 3 * 24 * 3600 * 1000).toISOString();

    const subMain = db.createSubscription({
      name: '主力家庭订阅',
      email: 'home@example.com',
      token: rawSecretToken1,
      uuid: rawSecretUuid1,
      status: 'active',
      quotaBytes: 200 * 1024 ** 3, // 200 GB
      uploadBytes: 10 * 1024 ** 3, // 10 GB
      downloadBytes: 40 * 1024 ** 3, // 40 GB -> total 50 GB = 25%
      expireAt: futureExpire,
      nodeIds: [], // empty => all enabled nodes (nodeJp + nodeSg, excluding nodeDisabled)
      maxDevices: 5,
      ruleTemplate: 'standard',
      notes: '主力全家共用',
    });
    db.recordOrCheckSubscriptionDevice(subMain.id, {
      fingerprint: 'RAW-HWID-FINGERPRINT-SECRET-001',
      deviceName: 'MacBook Pro',
      clientApp: 'Clash Verge',
      ip: '192.168.1.20',
      userAgent: 'Clash-Verge/2.0',
    });

    const subExpired = db.createSubscription({
      name: '临时访客订阅',
      email: 'guest@example.com',
      token: rawSecretToken2,
      uuid: rawSecretUuid2,
      status: 'active', // DB status still active, but expireAt is in the past -> effectiveStatus='expired'
      quotaBytes: 50 * 1024 ** 3,
      uploadBytes: 2 * 1024 ** 3,
      downloadBytes: 8 * 1024 ** 3,
      expireAt: pastExpire,
      nodeIds: [nodeJp.id],
      maxDevices: 2,
      ruleTemplate: 'minimal',
    });

    const res = await executeHubReadTool(
      'hub_subscriptions_list',
      { includeDevices: true },
      { db, roleId: 'chief', nowMs }
    );
    assert.equal(res.ok, true);
    assert.equal(typeof res.summary, 'string');
    assert.ok(res.data);

    // Strictly verify NO raw secrets leak anywhere in the JSON output
    const serialized = JSON.stringify(res);
    assert.equal(serialized.includes(rawSecretToken1), false, 'must never expose raw token 1');
    assert.equal(serialized.includes(rawSecretUuid1), false, 'must never expose raw uuid 1');
    assert.equal(serialized.includes(rawSecretToken2), false, 'must never expose raw token 2');
    assert.equal(serialized.includes(rawSecretUuid2), false, 'must never expose raw uuid 2');
    assert.equal(serialized.includes('RAW-HWID-FINGERPRINT-SECRET-001'), false, 'must never expose raw deviceFingerprint');
    assert.equal(serialized.includes('/sub/'), false, 'must never expose raw /sub/:token URL');
    assert.equal(serialized.includes('STATIC-NODE-CRED-SECRET-XYZ'), false, 'must never expose node static credential');

    assert.equal(res.data.subscriptions.length, 2);
    const s1 = res.data.subscriptions.find((s) => s.id === subMain.id);
    const s2 = res.data.subscriptions.find((s) => s.id === subExpired.id);
    assert.ok(s1 && s2);

    // Verify s1 fields
    assert.equal(s1.token, undefined);
    assert.equal(s1.uuid, undefined);
    assert.match(s1.tokenMasked, /^subt\*{4}5544$/);
    assert.equal(s1.effectiveStatus, 'active');
    assert.equal(s1.blockedReason, '');
    assert.equal(s1.usedBytes, 50 * 1024 ** 3);
    assert.equal(s1.quotaBytes, 200 * 1024 ** 3);
    assert.equal(s1.remainingBytes, 150 * 1024 ** 3);
    assert.equal(s1.usedPct, 25);
    assert.equal(s1.usedHuman, '50.00 GB');
    assert.equal(s1.quotaHuman, '200.00 GB');
    assert.equal(s1.remainingHuman, '150.00 GB');
    assert.equal(s1.isExpired, false);
    assert.equal(s1.daysRemaining, 15);
    assert.equal(s1.activeDeviceCount, 1);
    assert.equal(s1.maxDevices, 5);
    assert.equal(s1.boundNodeCount, 2);
    assert.equal(s1.onlineBoundNodeCount, 1);
    assert.deepEqual(s1.boundNodeNames, [nodeJp.name, nodeSg.name]);
    assert.equal(s1.boundNodeNames.includes(nodeDisabled.name), false);
    assert.equal(typeof s1.usageAccounting?.mode, 'string');
    assert.equal(s1.usageAccounting?.totalNodes, 2);
    assert.equal(Array.isArray(s1.devices), true);
    assert.equal(s1.devices.length, 1);
    assert.equal(s1.devices[0].deviceName, 'MacBook Pro');
    assert.equal(s1.devices[0].clientApp, 'Clash Verge');
    assert.equal(s1.devices[0].deviceFingerprint, undefined);

    // Verify s2 expired effectiveStatus & blockedReason
    assert.equal(s2.status, 'active');
    assert.equal(s2.effectiveStatus, 'expired');
    assert.equal(s2.isExpired, true);
    assert.equal(s2.daysRemaining, 0);
    assert.match(s2.blockedReason, /expired/i);
    assert.equal(s2.boundNodeCount, 1);
    assert.equal(s2.onlineBoundNodeCount, 1);

    // Verify top-level summary
    assert.equal(res.data.summary.totalSubscriptions, 2);
    assert.equal(res.data.summary.activeCount, 1);
    assert.equal(res.data.summary.expiredOrBlockedCount, 1);
    assert.equal(res.data.summary.totalUsedHuman, '60.00 GB');
    assert.equal(res.data.summary.totalQuotaHuman, '250.00 GB');
    assert.equal(res.data.summary.enabledNodeCount, 2);
    assert.equal(res.data.summary.onlineNodeCount, 2); // nodeJp + nodeDisabled both status='online'

    // Verify name filter
    const filtered = await executeHubReadTool('hub_subscriptions_list', { name: '主力' }, { db, roleId: 'chief', nowMs });
    assert.equal(filtered.ok, true);
    assert.equal(filtered.data.subscriptions.length, 1);
    assert.equal(filtered.data.subscriptions[0].id, subMain.id);
    assert.equal(filtered.data.subscriptions[0].devices, undefined);

    // Verify role permission check rejects unauthorized role
    db.db
      .prepare("INSERT INTO settings (key, value_json) VALUES ('mcp_homenet_allowed_roles', ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json")
      .run(JSON.stringify(['chief']));
    const denied = await executeHubReadTool('hub_subscriptions_list', {}, { db, roleId: 'creator', nowMs });
    assert.equal(denied.ok, false);
    assert.match(denied.error, /权限不足/);
  } finally {
    cleanup();
  }
});

test('hub_vps_nodes_list strips staticCredential, adapterUsername, adapterSecret and returns summary', async () => {
  const { db, cleanup } = createTempDb();
  try {
    const secretStatic = 'vless-static-secret-should-never-appear';
    const secretUser = 'xui-admin-secret-user';
    const secretPass = 'xui-super-secret-password-999';

    db.createNode({
      name: 'HK-BGP-01',
      region: 'HK',
      provider: 'DMIT',
      protocol: 'vless',
      port: 443,
      monthlyQuotaGb: 1000,
      uploadBytes: 20 * 1024 ** 3,
      downloadBytes: 80 * 1024 ** 3,
      renewalDate: '2027-01-15',
      credentialMode: 'node_static',
      staticCredential: secretStatic,
      adapterType: '3x-ui',
      adapterEndpoint: 'https://panel.example.com:2053',
      adapterUsername: secretUser,
      adapterSecret: secretPass,
      enabled: true,
      status: 'online',
      latencyMs: 28,
      notes: '主力高速节点',
    });

    db.createNode({
      name: 'US-Backup-02',
      region: 'US',
      provider: 'Bandwagon',
      protocol: 'trojan',
      port: 443,
      monthlyQuotaGb: 500,
      enabled: false,
      status: 'offline',
      latencyMs: 0,
    });

    // Spy on db to verify listNodesWithSecrets is NEVER called by hub_vps_nodes_list
    let secretMethodCalled = false;
    const origWithSecrets = db.listNodesWithSecrets.bind(db);
    db.listNodesWithSecrets = () => {
      secretMethodCalled = true;
      return origWithSecrets();
    };

    const res = await executeHubReadTool('hub_vps_nodes_list', {}, { db, roleId: 'chief' });
    assert.equal(res.ok, true);
    assert.equal(secretMethodCalled, false, 'hub_vps_nodes_list MUST use db.listNodes(), never listNodesWithSecrets()');

    const serialized = JSON.stringify(res);
    assert.equal(serialized.includes(secretStatic), false, 'must strip staticCredential');
    assert.equal(serialized.includes(secretUser), false, 'must strip adapterUsername');
    assert.equal(serialized.includes(secretPass), false, 'must strip adapterSecret');

    assert.equal(res.data.nodes.length, 2);
    const hk = res.data.nodes.find((n) => n.name === 'HK-BGP-01');
    assert.ok(hk);
    assert.equal(hk.region, 'HK');
    assert.equal(hk.provider, 'DMIT');
    assert.equal(hk.protocol, 'vless');
    assert.equal(hk.status, 'online');
    assert.equal(hk.latencyMs, 28);
    assert.equal(hk.usedHuman, '100.00 GB');
    assert.equal(hk.renewalDate, '2027-01-15');
    assert.equal(hk.staticCredential, undefined);
    assert.equal(hk.adapterUsername, undefined);
    assert.equal(hk.adapterSecret, undefined);

    assert.equal(res.data.summary.totalNodes, 2);
    assert.equal(res.data.summary.enabledNodes, 1);
    assert.equal(res.data.summary.onlineNodes, 1);
    assert.equal(res.data.summary.offlineNodes, 1);
    assert.equal(res.data.summary.avgLatencyMs, 28);
    assert.equal(res.data.summary.totalQuotaGb, 1500);

    // onlyEnabled filter
    const enabledOnly = await executeHubReadTool('hub_vps_nodes_list', { onlyEnabled: true }, { db, roleId: 'chief' });
    assert.equal(enabledOnly.ok, true);
    assert.equal(enabledOnly.data.nodes.length, 1);
    assert.equal(enabledOnly.data.nodes[0].name, 'HK-BGP-01');
  } finally {
    cleanup();
  }
});

test('hub_system_overview succeeds cleanly with minimal mock DB and optional failing adapters', async () => {
  // 1) Minimal mock DB (no optional modules, no getSecuritySummary24h)
  const minimalDb = {
    listNodes: () => [{ id: 'n1', name: 'JP-1', enabled: true, status: 'online', latencyMs: 35, uploadBytes: 0, downloadBytes: 0 }],
    listSubscriptions: () => [
      {
        id: 's1',
        name: '测试订阅',
        token: 'raw-token-hidden-123456',
        uuid: 'raw-uuid-hidden-123456',
        status: 'active',
        quotaBytes: 100 * 1024 ** 3,
        uploadBytes: 5 * 1024 ** 3,
        downloadBytes: 5 * 1024 ** 3,
        nodeIds: [],
      },
    ],
  };

  const resMinimal = await executeHubReadTool('hub_system_overview', {}, { db: minimalDb, roleId: 'chief' });
  assert.equal(resMinimal.ok, true);
  assert.equal(resMinimal.data.subscriptions.total, 1);
  assert.equal(resMinimal.data.subscriptions.active, 1);
  assert.equal(resMinimal.data.vpsNodes.online, 1);
  assert.equal(resMinimal.data.pve, undefined);
  assert.equal(JSON.stringify(resMinimal).includes('raw-token-hidden-123456'), false);

  // 2) With real temp DB + mix of working and throwing optional adapters
  const { db, cleanup } = createTempDb();
  try {
    const resMixed = await executeHubReadTool(
      'hub_system_overview',
      {},
      {
        db,
        roleId: 'chief',
        copilotCtx: {
          pve: {
            getOverview: async () => ({
              status: 'connected',
              summary: { nodesOnline: 1, nodesTotal: 1, vmsRunning: 3, vmsTotal: 4, lxcRunning: 2, lxcTotal: 2 },
            }),
          },
          headscale: {
            getOverview: async () => {
              throw new Error('headscale unreachable');
            },
          },
          waf: {
            getStatus: async () => ({ status: 'active', wafMode: 'block', protectedCount: 5 }),
          },
        },
      }
    );
    assert.equal(resMixed.ok, true);
    assert.equal(resMixed.data.pve.vmsRunning, 3);
    assert.equal(resMixed.data.waf.protectedCount, 5);
    assert.equal(resMixed.data.headscale, undefined);
    assert.ok(resMixed.data.securityLogs);
  } finally {
    cleanup();
  }
});

test('inferQueriedPanelViews matches subscription queries and avoids false positives, and extractPageSnapshot enriches vps-sub', async () => {
  assert.ok(inferQueriedPanelViews('你能把我的订阅情况发给我么').includes('vps-sub'));
  assert.ok(inferQueriedPanelViews('查一下我的订阅流量还剩多少').includes('vps-sub'));
  assert.ok(inferQueriedPanelViews('帮我看下代理节点情况').includes('vps-sub'));
  assert.ok(inferQueriedPanelViews('看看 VPS 节点延迟和订阅配额').includes('vps-sub'));

  // Avoid false positives on unrelated non-proxy subscriptions
  assert.equal(inferQueriedPanelViews('帮我整理一下邮件订阅列表').includes('vps-sub'), false);
  assert.equal(inferQueriedPanelViews('如何把博客添加到 RSS订阅 阅读器').includes('vps-sub'), false);
  assert.equal(inferQueriedPanelViews('微信订阅号排版有什么建议').includes('vps-sub'), false);

  // Enriched vps-sub snapshot includes real traffic/expiry/devices/nodes and masks secrets
  const { db, cleanup } = createTempDb();
  try {
    const rawToken = 'snap-raw-secret-token-abcdef123456';
    const rawUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    db.createNode({ name: 'SG-Snap', enabled: true, status: 'online', latencyMs: 31 });
    db.createSubscription({
      name: '家庭主力',
      token: rawToken,
      uuid: rawUuid,
      status: 'active',
      quotaBytes: 100 * 1024 ** 3,
      uploadBytes: 10 * 1024 ** 3,
      downloadBytes: 15 * 1024 ** 3,
      maxDevices: 4,
    });

    const snap = await extractPageSnapshot({ db }, 'vps-sub');
    assert.ok(snap);
    assert.ok(snap.summaryText.includes('家庭主力'));
    assert.ok(snap.summaryText.includes('25.00 GB'));
    assert.ok(snap.summaryText.includes('100.00 GB'));
    assert.ok(snap.summaryText.includes('snap****3456'));
    assert.equal(snap.summaryText.includes(rawToken), false, 'snapshot must never expose raw token');
    assert.equal(snap.summaryText.includes(rawUuid), false, 'snapshot must never expose raw uuid');
  } finally {
    cleanup();
  }
});

test('E2E Model Gateway tool-calling round-trip invokes hub_subscriptions_list without DSH handoff', async () => {
  const mockGw = await startMockHubToolsGateway();
  const mockDsh = await startMockDshLiveServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-e2e-hub-tools-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_URL: mockDsh.url,
    DSH_API_TOKEN: mockDsh.token,
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: 'sk-hub-tools-e2e',
  });
  const { port } = await app.start();

  try {
    const rawToken = 'e2e-raw-secret-token-777788889999';
    const rawUuid = '12345678-1234-4123-8123-123456789abc';
    app.db.createNode({
      name: 'JP-E2E-Node',
      region: 'JP',
      provider: 'Vultr',
      enabled: true,
      status: 'online',
      latencyMs: 39,
    });
    const sub = app.db.createSubscription({
      name: '我的主力订阅',
      email: 'me@example.com',
      token: rawToken,
      uuid: rawUuid,
      status: 'active',
      quotaBytes: 500 * 1024 ** 3,
      uploadBytes: 12 * 1024 ** 3,
      downloadBytes: 38 * 1024 ** 3, // 50 GB used = 10%
      maxDevices: 6,
    });
    app.db.recordOrCheckSubscriptionDevice(sub.id, {
      fingerprint: 'e2e-device-fp-secret',
      deviceName: 'iPhone 16',
      clientApp: 'Shadowrocket',
      ip: '10.0.0.8',
    });

    const cookie = await loginSession(port);
    const postRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: cookie },
      body: {
        content: '你能把我的订阅情况发给我么',
        disableAutoSpawn: true,
      },
    });
    assert.equal(postRes.status, 201);
    const msgId = postRes.json.agentMessages?.[0]?.id;
    assert.ok(msgId, 'expected assistant message id');

    const completed = await waitFor(() => {
      const row = app.db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId);
      return row && row.status === 'completed' ? row : null;
    });
    assert.ok(completed, 'expected gateway message to complete via hub_subscriptions_list');

    // Final reply contains real subscription data & masked token, NO raw secrets
    assert.ok(completed.content.includes('我的主力订阅'));
    assert.ok(completed.content.includes('50.00 GB'));
    assert.ok(completed.content.includes('500.00 GB'));
    assert.ok(completed.content.includes('e2e-****9999'));
    assert.equal(completed.content.includes(rawToken), false);
    assert.equal(completed.content.includes(rawUuid), false);

    // Verify NO DSH handoff occurred!
    assert.equal(mockDsh.taskCreationCalls.length, 0, 'must answer in-process without handing off to DSH 12');
    assert.equal(completed.dsh_task_id || '', '');

    // Verify trace entry recorded for hub_subscriptions_list
    const traces = JSON.parse(completed.traces_json || '[]');
    const hubTrace = traces.find((t) => t.tool === 'hub_subscriptions_list');
    assert.ok(hubTrace, 'expected hub_subscriptions_list trace entry');
    assert.equal(hubTrace.status, 'ok');
    assert.equal(hubTrace.name, '查询 Kuro Hub 订阅状态');
    assert.ok(String(hubTrace.output || '').includes('查询 Kuro Hub 订阅状态'));

    // Verify gateway round 1 & round 2 payloads
    const chatReqs = mockGw.requests.filter((r) => r.url === '/v1/chat/completions');
    const round1Req = chatReqs.find(
      (r) =>
        Array.isArray(r.body?.tools) &&
        r.body.tools.some((t) => t.function?.name === 'hub_subscriptions_list') &&
        !r.body.messages.some((m) => m.role === 'tool')
    );
    assert.ok(round1Req, 'expected round 1 gateway request exposing hub_subscriptions_list');
    const round1ToolNames = round1Req.body.tools.map((t) => t.function.name);
    assert.ok(round1ToolNames.includes('hub_subscriptions_list'));
    assert.ok(round1ToolNames.includes('hub_vps_nodes_list'));
    assert.ok(round1ToolNames.includes('hub_system_overview'));
    const round1Sys = String(round1Req.body.messages?.[0]?.content || '');
    assert.ok(round1Sys.includes('Kuro Hub 本机直连只读工具'));
    assert.ok(round1Sys.includes('领域指代消歧'));

    const round2Req = chatReqs.find((r) =>
      r.body?.messages?.some((m) => m.role === 'tool' && m.name === 'hub_subscriptions_list')
    );
    assert.ok(round2Req, 'expected round 2 gateway request carrying sanitized hub_subscriptions_list result');
    const toolMsg = round2Req.body.messages.find((m) => m.role === 'tool' && m.name === 'hub_subscriptions_list');
    assert.equal(String(toolMsg.content).includes(rawToken), false);
    assert.equal(String(toolMsg.content).includes(rawUuid), false);
    assert.equal(String(toolMsg.content).includes('e2e-device-fp-secret'), false);
  } finally {
    await app.stop();
    await mockGw.close();
    await mockDsh.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('E2E Model Gateway HTTP 400 tools-unsupported fallback still gets enriched masked vps-sub snapshot', async () => {
  const mockGw = await startMockHubToolsGateway({ rejectTools400: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-e2e-hub-400-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: 'sk-hub-tools-400',
  });
  const { port } = await app.start();

  try {
    const rawToken = 'fallback-raw-secret-token-44556677';
    const rawUuid = 'fedcba98-7654-4321-89ab-cdef01234567';
    app.db.createNode({ name: 'HK-400', enabled: true, status: 'online', latencyMs: 25 });
    app.db.createSubscription({
      name: '我的主力订阅',
      token: rawToken,
      uuid: rawUuid,
      status: 'active',
      quotaBytes: 300 * 1024 ** 3,
      uploadBytes: 15 * 1024 ** 3,
      downloadBytes: 15 * 1024 ** 3,
      maxDevices: 3,
    });

    const cookie = await loginSession(port);
    const postRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: cookie },
      body: {
        content: '你能把我的订阅情况发给我么',
        disableAutoSpawn: true,
      },
    });
    assert.equal(postRes.status, 201);
    const msgId = postRes.json.agentMessages?.[0]?.id;
    assert.ok(msgId);

    const completed = await waitFor(() => {
      const row = app.db.db.prepare('SELECT * FROM agent_chat_messages WHERE id = ?').get(msgId);
      return row && row.status === 'completed' ? row : null;
    });
    assert.ok(completed, 'expected 400 fallback message to complete');
    assert.ok(completed.content.includes('面板实时快照'));

    const fallbackReq = mockGw.requests
      .filter((r) => r.url === '/v1/chat/completions')
      .find((r) => !r.body?.tools && Boolean(r.body?.stream));
    assert.ok(fallbackReq, 'expected retry request without tools');
    const sysPrompt = (fallbackReq.body.messages || [])
      .filter((m) => m?.role === 'system')
      .map((m) => String(m.content || ''))
      .join('\n\n');
    assert.ok(sysPrompt.includes('我的主力订阅'));
    assert.ok(sysPrompt.includes('30.00 GB'));
    assert.ok(sysPrompt.includes('300.00 GB'));
    assert.ok(sysPrompt.includes('fall****6677'));
    assert.equal(sysPrompt.includes(rawToken), false);
    assert.equal(sysPrompt.includes(rawUuid), false);
  } finally {
    await app.stop();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
