import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../server/index.mjs';
import { sanitizeNextPath } from '../server/auth.mjs';
import { createNodeAdapter } from '../server/adapters/vps-providers.mjs';
import { isValidWafDomain, isValidUpstreamUrl } from '../server/adapters/waf.mjs';
import { esc, safeUrl, safeHttpsDomainUrl } from '../public/js/components.js';

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function makeTempDir(prefix = 'homenet-hub-e2e-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractCookies(setCookieHeaders = []) {
  const jar = {};
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
  for (const header of list) {
    if (!header) continue;
    const firstPart = String(header).split(';')[0];
    const eq = firstPart.indexOf('=');
    if (eq > 0) {
      const k = firstPart.slice(0, eq).trim();
      const v = firstPart.slice(eq + 1).trim();
      jar[k] = v;
    }
  }
  return jar;
}

async function reqJson(baseUrl, pathname, options = {}) {
  const headers = {
    Accept: 'application/json',
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.cookie ? { Cookie: options.cookie } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    redirect: options.redirect || 'manual',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const rawSetCookie = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie')].filter(Boolean);
  return {
    status: res.status,
    headers: res.headers,
    cookies: extractCookies(rawSetCookie),
    rawSetCookie,
    text,
    json,
  };
}

// =============================================================================
// 1. Auth, First-Run Setup, Session, Password Change, Rate Limit, Admin Token
// =============================================================================
test('Auth lifecycle: setupRequired -> 401 gate -> setup -> duplicate 403 -> password change -> logout -> rate limit', async () => {
  const dataDir = makeTempDir();
  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DEMO_MODE: 'false',
    ADMIN_TOKEN: 'test-static-admin-token-001',
    WEBHOOK_SECRET: 'test-webhook-secret-001',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Health & auth status before setup
    const health = await reqJson(baseUrl, '/healthz');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.setupRequired, true);

    // Stable asset names must not retain an older UI after a deployment.
    for (const [asset, expectedCache] of [
      ['/', 'no-cache, no-store, must-revalidate'],
      ['/js/app.js', 'no-cache'],
      ['/js/components.js', 'no-cache'],
      ['/styles/app.css', 'no-cache'],
    ]) {
      const response = await fetch(`${baseUrl}${asset}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), expectedCache, asset);
      await response.arrayBuffer();
    }

    const status0 = await reqJson(baseUrl, '/api/auth/status');
    assert.equal(status0.status, 200);
    assert.equal(status0.json.authenticated, false);
    assert.equal(status0.json.setupRequired, true);

    // Unauthenticated access to protected endpoints must return 401
    for (const protectedPath of ['/api/overview', '/api/vps/nodes', '/api/mesh/overview', '/api/openlucky/overview']) {
      const r = await reqJson(baseUrl, protectedPath);
      assert.equal(r.status, 401, `Expected 401 for ${protectedPath}`);
    }

    // Weak password rejected
    const weakSetup = await reqJson(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: { username: 'admin', password: '123' },
    });
    assert.equal(weakSetup.status, 400);

    // Valid initial setup
    const setupRes = await reqJson(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: { username: 'admin', password: 'StrongPassword#123' },
    });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.json.ok, true);
    assert.ok(setupRes.cookies.homenet_session, 'Must issue homenet_session cookie');
    const sessionCookie1 = `homenet_session=${setupRes.cookies.homenet_session}`;

    // Repeat setup must return 403
    const repeatSetup = await reqJson(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: { username: 'attacker', password: 'AnotherPassword#123' },
    });
    assert.equal(repeatSetup.status, 403);

    // Second login creates second session
    const login2 = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'StrongPassword#123' },
    });
    assert.equal(login2.status, 200);
    const sessionCookie2 = `homenet_session=${login2.cookies.homenet_session}`;

    // Change password via session 1 -> revokes session 2
    const pwRes = await reqJson(baseUrl, '/api/auth/password', {
      method: 'PUT',
      cookie: sessionCookie1,
      body: {
        currentPassword: 'StrongPassword#123',
        newPassword: 'UpdatedPassword#456',
      },
    });
    assert.equal(pwRes.status, 200);

    // Session 2 must now be revoked (401)
    const revokedCheck = await reqJson(baseUrl, '/api/overview', { cookie: sessionCookie2 });
    assert.equal(revokedCheck.status, 401);

    // Session 1 still works
    const activeCheck = await reqJson(baseUrl, '/api/overview', { cookie: sessionCookie1 });
    assert.equal(activeCheck.status, 200);

    // Admin token works
    const tokenCheck = await reqJson(baseUrl, '/api/overview', {
      headers: { 'X-Admin-Token': 'test-static-admin-token-001' },
    });
    assert.equal(tokenCheck.status, 200);

    // Logout revokes session 1
    const logoutRes = await reqJson(baseUrl, '/api/auth/logout', {
      method: 'POST',
      cookie: sessionCookie1,
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await reqJson(baseUrl, '/api/overview', { cookie: sessionCookie1 });
    assert.equal(afterLogout.status, 401);

    // Login with new password succeeds
    const loginNew = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'UpdatedPassword#456' },
    });
    assert.equal(loginNew.status, 200);

    // Rate limiting: 10 failed attempts -> 11th returns 429
    for (let i = 0; i < 10; i++) {
      const fail = await reqJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'wrong-password' },
      });
      assert.equal(fail.status, 401);
    }
    const blocked = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'UpdatedPassword#456' },
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


// =============================================================================
// 2. VPS Nodes, Secret Masking, Parse-Import, Real TCP Probe, Subscriptions & Webhook
// =============================================================================
test('VPS & Subscriptions: CRUD, masking, parse-import, TCP probe, Clash YAML, circuit-break, webhook, sanitized share', async () => {
  const dataDir = makeTempDir();
  // Start a local ephemeral TCP echo listener to validate real TCP probe
  const tcpTarget = net.createServer((sock) => sock.end());
  await new Promise((resolve) => tcpTarget.listen(0, '127.0.0.1', resolve));
  const tcpPort = tcpTarget.address().port;

  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'BootstrapPassword#1',
    WEBHOOK_SECRET: 'wh-secret-xyz',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const login = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'BootstrapPassword#1' },
    });
    assert.equal(login.status, 200);
    const cookie = `homenet_session=${login.cookies.homenet_session}`;

    // Parse-import: VLESS Reality URI
    const vlessUri =
      'vless://11111111-2222-4333-8444-555555555555@us.example.com:20443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.example.com&fp=chrome&pbk=DemoPubKeyAbc123456&sid=a1b2c3d4&type=tcp#US-Reality';
    const parsedVless = await reqJson(baseUrl, '/api/vps/parse-import', {
      method: 'POST',
      cookie,
      body: { raw: vlessUri },
    });
    assert.equal(parsedVless.status, 200);
    assert.equal(parsedVless.json.parsed.protocol, 'vless');
    assert.equal(parsedVless.json.parsed.domain, 'us.example.com');
    assert.equal(parsedVless.json.parsed.port, 20443);
    assert.equal(parsedVless.json.parsed.realityPublicKey, 'DemoPubKeyAbc123456');
    assert.equal(parsedVless.json.parsed.realityShortId, 'a1b2c3d4');
    assert.equal(parsedVless.json.parsed.flow, 'xtls-rprx-vision');

    // Parse-import: Clash Proxy YAML snippet
    const yamlSnippet = `
  - name: "HK-YAML"
    type: vless
    server: "hk.example.com"
    port: 443
    uuid: "22222222-3333-4444-8555-666666666666"
    network: tcp
    tls: true
    servername: "cdn.example.com"
    client-fingerprint: "firefox"
    reality-opts:
      public-key: "DemoYamlPubKey999"
      short-id: "ff00ee11"
`;
    const parsedYaml = await reqJson(baseUrl, '/api/vps/parse-import', {
      method: 'POST',
      cookie,
      body: { raw: yamlSnippet },
    });
    assert.equal(parsedYaml.status, 200);
    assert.equal(parsedYaml.json.parsed.name, 'HK-YAML');
    assert.equal(parsedYaml.json.parsed.domain, 'hk.example.com');
    assert.equal(parsedYaml.json.parsed.realityPublicKey, 'DemoYamlPubKey999');
    assert.equal(parsedYaml.json.parsed.realityShortId, 'ff00ee11');

    // Create VPS Node 1 (node_static credential + adapter secret)
    const secretUuid = 'aaaa1111-bbbb-4ccc-8ddd-eeee22223333';
    const adapterSecret = 'super-secret-panel-password';
    const createNode1 = await reqJson(baseUrl, '/api/vps/nodes', {
      method: 'POST',
      cookie,
      body: {
        name: 'Local-Probe-Node',
        region: 'US',
        provider: 'Example Cloud',
        domain: '127.0.0.1',
        publicIp: '198.51.100.10',
        port: tcpPort,
        protocol: 'vless',
        network: 'tcp',
        tls: true,
        flow: 'xtls-rprx-vision',
        sni: 'us.example.com',
        realityPublicKey: 'TestPubKey001',
        realityShortId: 'abcd1234',
        credentialMode: 'node_static',
        staticCredential: secretUuid,
        adapterType: '3x-ui',
        adapterEndpoint: 'http://10.0.0.10:2053',
        adapterUsername: 'panel-admin',
        adapterSecret,
      },
    });
    assert.equal(createNode1.status, 201);
    const node1 = createNode1.json.node;

    // Verify strict secret masking on read responses
    assert.equal(node1.hasStaticCredential, true);
    assert.equal(node1.staticCredentialMasked, 'aaaa****3333');
    assert.equal(node1.hasAdapterSecret, true);
    assert.equal(node1.staticCredential, undefined);
    assert.equal(node1.adapterSecret, undefined);
    assert.equal(node1.adapterUsername, undefined);
    assert.ok(!JSON.stringify(node1).includes(secretUuid));
    assert.ok(!JSON.stringify(node1).includes(adapterSecret));

    // Create VPS Node 2 (per_subscription mode)
    const createNode2 = await reqJson(baseUrl, '/api/vps/nodes', {
      method: 'POST',
      cookie,
      body: {
        name: 'HK-PerSub',
        region: 'HK',
        domain: 'hk.example.com',
        publicIp: '203.0.113.10',
        port: 8443,
        protocol: 'hysteria2',
        credentialMode: 'per_subscription',
      },
    });
    assert.equal(createNode2.status, 201);
    const node2 = createNode2.json.node;

    // Real TCP probe against local listener
    const probeRes = await reqJson(baseUrl, `/api/vps/nodes/${node1.id}/probe`, {
      method: 'POST',
      cookie,
    });
    assert.equal(probeRes.status, 200);
    assert.equal(probeRes.json.reachable, true);
    assert.ok(probeRes.json.latencyMs >= 1);
    assert.equal(probeRes.json.node.status, 'online');

    // Traffic accounting: add -> reset
    const trAdd = await reqJson(baseUrl, `/api/vps/nodes/${node1.id}/traffic`, {
      method: 'POST',
      cookie,
      body: { mode: 'add', uploadBytes: 1000, downloadBytes: 5000 },
    });
    assert.equal(trAdd.status, 200);
    assert.equal(trAdd.json.node.uploadBytes, 1000);
    assert.equal(trAdd.json.node.downloadBytes, 5000);

    const trReset = await reqJson(baseUrl, `/api/vps/nodes/${node1.id}/traffic`, {
      method: 'POST',
      cookie,
      body: { mode: 'reset' },
    });
    assert.equal(trReset.json.node.uploadBytes, 0);
    assert.equal(trReset.json.node.downloadBytes, 0);

    // Create Subscription bound to both nodes (quota 100 MB)
    const subCreate = await reqJson(baseUrl, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Primary-Test-Sub',
        email: 'primary@example.com',
        quotaBytes: 100 * 1024 * 1024,
        nodeIds: [node1.id, node2.id],
        ruleTemplate: 'standard',
      },
    });
    assert.equal(subCreate.status, 201);
    const sub = subCreate.json.subscription;

    // Public Clash subscription pull: GET /sub/:token
    const pullRes = await reqJson(baseUrl, `/sub/${sub.token}`);
    assert.equal(pullRes.status, 200);
    assert.ok(pullRes.headers.get('content-type').includes('text/yaml'));
    assert.ok(pullRes.headers.get('subscription-userinfo').includes('total=104857600'));
    assert.equal(pullRes.headers.get('profile-update-interval'), '12');
    assert.ok(pullRes.headers.get('content-disposition').includes('attachment;'));
    assert.ok(pullRes.headers.get('profile-web-page-url').includes(`/share/${sub.token}`));
    assert.equal(pullRes.headers.get('x-subscription-status'), 'active');
    // Verify dual credential modes inside generated YAML
    assert.ok(pullRes.text.includes(`uuid: "${secretUuid}"`), 'node_static should use staticCredential');
    assert.ok(pullRes.text.includes(`password: "${sub.uuid}"`), 'per_subscription should use sub.uuid');
    assert.ok(pullRes.text.includes('MATCH,PROXY'));

    // Sanitized public share endpoint: GET /api/share/:token
    const shareRes = await reqJson(baseUrl, `/api/share/${sub.token}`);
    assert.equal(shareRes.status, 200);
    assert.equal(shareRes.json.subscription.name, 'Primary-Test-Sub');
    assert.equal(shareRes.json.subscription.uuid, undefined);
    assert.ok(!shareRes.text.includes(sub.uuid), 'Share endpoint must NOT leak subscription uuid');
    assert.ok(!shareRes.text.includes(secretUuid), 'Share endpoint must NOT leak node staticCredential');

    // Webhook usage: reject bad secret
    const badWh = await reqJson(baseUrl, '/api/webhook/usage', {
      method: 'POST',
      headers: { 'X-Webhook-Secret': 'wrong' },
      body: { subscriptionId: sub.id, downloadMb: 50 },
    });
    assert.equal(badWh.status, 401);

    // Webhook usage: valid incremental report (60 MB)
    const okWh = await reqJson(baseUrl, '/api/webhook/usage', {
      method: 'POST',
      headers: { 'X-Webhook-Secret': 'wh-secret-xyz' },
      body: { subscriptionId: sub.id, uploadMb: 10, downloadMb: 50 },
    });
    assert.equal(okWh.status, 200);
    assert.equal(okWh.json.newlyExhausted, false);

    // Consume additional 50 MB -> exceeds 100 MB quota -> auto circuit-break!
    const consumeRes = await reqJson(baseUrl, `/api/subscriptions/${sub.id}/consume`, {
      method: 'POST',
      cookie,
      body: { downloadMb: 50 },
    });
    assert.equal(consumeRes.status, 200);
    assert.equal(consumeRes.json.newlyExhausted, true);
    assert.equal(consumeRes.json.subscription.status, 'exhausted');

    // Blocked pull returns 403 by default, and 200 placeholder YAML with ?fallback=notice
    const blockedPull = await reqJson(baseUrl, `/sub/${sub.token}`);
    assert.equal(blockedPull.status, 403);
    assert.equal(blockedPull.headers.get('x-subscription-status'), 'exhausted');

    const fallbackPull = await reqJson(baseUrl, `/sub/${sub.token}?fallback=notice`);
    assert.equal(fallbackPull.status, 200);
    assert.ok(fallbackPull.text.includes('Quota Exhausted'));
    assert.ok(fallbackPull.text.includes('MATCH,DIRECT'));

    // Reset restores active status
    const resetSub = await reqJson(baseUrl, `/api/subscriptions/${sub.id}/reset`, {
      method: 'POST',
      cookie,
    });
    assert.equal(resetSub.status, 200);
    assert.equal(resetSub.json.subscription.status, 'active');

    // Rotate token invalidates old token
    const rotated = await reqJson(baseUrl, `/api/subscriptions/${sub.id}/rotate-token`, {
      method: 'POST',
      cookie,
    });
    assert.equal(rotated.status, 200);
    const newToken = rotated.json.subscription.token;
    assert.notEqual(newToken, sub.token);
    assert.equal((await reqJson(baseUrl, `/sub/${sub.token}`)).status, 404);
    assert.equal((await reqJson(baseUrl, `/sub/${newToken}`)).status, 200);

    // Delete Node 2 -> cascade clean from subscription nodeIds
    const delNode2 = await reqJson(baseUrl, `/api/vps/nodes/${node2.id}`, {
      method: 'DELETE',
      cookie,
    });
    assert.equal(delNode2.status, 200);
    const subListAfter = await reqJson(baseUrl, '/api/subscriptions', { cookie });
    const updatedSub = subListAfter.json.subscriptions.find((s) => s.id === sub.id);
    assert.deepEqual(updatedSub.nodeIds, [node1.id]);
  } finally {
    tcpTarget.close();
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 3. Headscale Mesh + OpenLucky (with mandatory pre-write backup) + Overview + Audits
// =============================================================================
test('Demo mode: Headscale whitelist & 6-platform commands, OpenLucky pre-write backup & paired domains, Overview & Audits', async () => {
  const dataDir = makeTempDir();
  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'DemoPassword#123',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const login = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'DemoPassword#123' },
    });
    assert.equal(login.status, 200);
    const cookie = `homenet_session=${login.cookies.homenet_session}`;

    // --- Headscale ---
    const meshOv1 = await reqJson(baseUrl, '/api/mesh/overview', { cookie });
    assert.equal(meshOv1.status, 200);
    assert.equal(meshOv1.json.mode, 'demo');
    assert.ok(meshOv1.json.nodes.length >= 4);
    for (const k of meshOv1.json.preAuthKeys) {
      assert.equal(k.key, undefined, 'preAuthKeys list must NEVER leak plaintext key');
    }
    const usMeshNode = meshOv1.json.nodes.find((n) => n.id === '103');
    assert.ok(usMeshNode, 'Demo node 103 should exist');
    assert.ok(Array.isArray(usMeshNode.ipAddresses) && usMeshNode.ipAddresses.includes('100.64.0.10'));
    assert.equal(usMeshNode.linkedVps?.id, 'node_us_demo');
    assert.equal(usMeshNode.linkedVps?.publicIp, '198.51.100.10');
    assert.equal(usMeshNode.linkedVps?.domain, 'us.example.com');
    assert.equal(usMeshNode.linkedVps?.staticCredential, undefined, 'linkedVps must never expose VPS credentials');
    assert.equal(usMeshNode.linkedVps?.adapterSecret, undefined, 'linkedVps must never expose VPS adapterSecret');
    assert.ok(Array.isArray(usMeshNode.allIps));
    assert.ok(usMeshNode.allIps.some((i) => i.type === 'tailscale_v4' && i.value === '100.64.0.10'));
    assert.ok(usMeshNode.allIps.some((i) => i.type === 'tailscale_v6' && i.value.startsWith('fd7a:')));
    assert.ok(usMeshNode.allIps.some((i) => i.type === 'public_ip' && i.value === '198.51.100.10' && i.meta === 'us.example.com'));
    assert.ok(usMeshNode.allIps.some((i) => i.type === 'subnet' && i.value === '198.51.100.0/24' && i.approved === false));

    // Create PreAuthKey -> returns one-time key + 6 platform commands
    const createKey = await reqJson(baseUrl, '/api/mesh/preauthkeys', {
      method: 'POST',
      cookie,
      body: { user: 'homelab', reusable: true, ephemeral: false, expirationHours: 48, aclTags: ['tag:client'] },
    });
    assert.equal(createKey.status, 201);
    const oneTimeKey = createKey.json.preAuthKey.key;
    assert.ok(oneTimeKey && oneTimeKey.startsWith('hskey-demo-'));
    for (const platform of ['linux', 'macos', 'windows', 'docker', 'subnetRouter', 'exitNode']) {
      assert.ok(createKey.json.commands[platform].includes(oneTimeKey), `Missing key in ${platform} command`);
    }

    // Confirm subsequent list STILL strips the newly created key plaintext
    const meshOv2 = await reqJson(baseUrl, '/api/mesh/overview', { cookie });
    assert.ok(!meshOv2.text.includes(oneTimeKey), 'Newly created preAuthKey must NOT leak in overview');

    // Approve routes & rename node
    const approveRes = await reqJson(baseUrl, '/api/mesh/nodes/103/approve-routes', {
      method: 'POST',
      cookie,
      body: { routes: ['198.51.100.0/24'] },
    });
    assert.equal(approveRes.status, 200);
    assert.deepEqual(approveRes.json.node.approvedRoutes, ['198.51.100.0/24']);
    assert.deepEqual(approveRes.json.node.pendingRoutes, []);

    const renameRes = await reqJson(baseUrl, '/api/mesh/nodes/103/rename', {
      method: 'POST',
      cookie,
      body: { name: 'us-edge-renamed' },
    });
    assert.equal(renameRes.status, 200);
    assert.equal(renameRes.json.node.givenName, 'us-edge-renamed');
    assert.equal(renameRes.json.node.name, 'debian-us-lax01', 'Renaming givenName must preserve original device hostname');

    // --- OpenLucky ---
    const backupDir = path.join(dataDir, 'backups', 'openlucky');
    assert.equal(fs.readdirSync(backupDir).length, 0);

    // Dual-listener create must write backup snapshot BEFORE creating 2 rules
    const createDual = await reqJson(baseUrl, '/api/openlucky/web', {
      method: 'POST',
      cookie,
      body: {
        name: 'Git Service',
        domain: 'git.example.com',
        listener: 'both',
        defaultTarget: 'http://10.0.0.30:3000',
        homeTarget: 'http://10.0.0.30:3000',
        certificateId: 'cert_wildcard',
        groupId: 'grp_core',
        sanitizeLanAuthHeader: true,
      },
    });
    assert.equal(createDual.status, 201);
    assert.equal(createDual.json.created.length, 2);
    assert.ok(createDual.json.backupFile, 'Must return pre-write backup filename');
    const backupPath = path.join(backupDir, createDual.json.backupFile);
    assert.ok(fs.existsSync(backupPath), 'Backup file must exist on disk');
    const parsedSnap = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    assert.ok(Array.isArray(parsedSnap.web));

    const extRule = createDual.json.created.find((r) => r.listener === 'default');
    assert.equal(extRule.requestHeaders['X-Lan-Auth-Bypass'], '');

    // Verify pairedDomains aggregation
    const luckyOv = await reqJson(baseUrl, '/api/openlucky/overview', { cookie });
    assert.equal(luckyOv.status, 200);
    const gitPair = luckyOv.json.pairedDomains.find((d) => d.domain === 'git.example.com');
    assert.ok(gitPair);
    assert.ok(gitPair.defaultRule);
    assert.ok(gitPair.homeRule);
    assert.equal(gitPair.allEnabled, true);

    // Update rule (toggle disabled) -> triggers another backup
    const updRule = await reqJson(baseUrl, `/api/openlucky/web/${extRule.id}`, {
      method: 'PUT',
      cookie,
      body: { enabled: false },
    });
    assert.equal(updRule.status, 200);
    assert.equal(updRule.json.rule.enabled, false);
    assert.ok(fs.existsSync(path.join(backupDir, updRule.json.backupFile)));

    // Renew certificate -> triggers backup & updates daysLeft
    const renewRes = await reqJson(baseUrl, '/api/openlucky/certificates/cert_edge/renew', {
      method: 'POST',
      cookie,
    });
    assert.equal(renewRes.status, 200);
    assert.ok(renewRes.json.result.certificate.daysLeft >= 89);

    // Delete rule -> triggers backup
    const delRule = await reqJson(baseUrl, `/api/openlucky/web/${extRule.id}`, {
      method: 'DELETE',
      cookie,
    });
    assert.equal(delRule.status, 200);

    const backupsList = await reqJson(baseUrl, '/api/openlucky/backups', { cookie });
    assert.equal(backupsList.status, 200);
    assert.ok(backupsList.json.backups.length >= 4);

    // --- Overview, Settings, Audit Logs, Export, Path Traversal ---
    const demoSubs = await reqJson(baseUrl, '/api/subscriptions', { cookie });
    assert.equal(demoSubs.status, 200);
    const mainDemoSub = demoSubs.json.subscriptions.find((s) => s.id === 'sub_main_demo');
    const mobileDemoSub = demoSubs.json.subscriptions.find((s) => s.id === 'sub_mobile_demo');
    assert.equal(mainDemoSub.maxDevices, 3);
    assert.equal(mainDemoSub.activeDeviceCount, 2);
    assert.equal(mobileDemoSub.maxDevices, 2);
    assert.equal(mobileDemoSub.activeDeviceCount, 1);

    const ov = await reqJson(baseUrl, '/api/overview', { cookie });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.summary.vpsTotal, 3);
    assert.equal(ov.json.summary.subTotal, 2);
    assert.equal(ov.json.trafficSeries.h24.length, 24);
    assert.equal(ov.json.trafficSeries.d7.length, 7);
    assert.ok(Array.isArray(ov.json.recentAudits) && ov.json.recentAudits.length > 0);

    const patchSettings = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { profileUpdateInterval: 6, customDirectDomains: ['intranet.example.com'] },
    });
    assert.equal(patchSettings.status, 200);
    assert.equal(patchSettings.json.settings.profileUpdateInterval, 6);

    const exported = await reqJson(baseUrl, '/api/export-config', { cookie });
    assert.equal(exported.status, 200);
    assert.equal(exported.json.sanitized, true);

    const audits = await reqJson(baseUrl, '/api/audit-logs?limit=20&module=openlucky', { cookie });
    assert.equal(audits.status, 200);
    assert.ok(audits.json.logs.length >= 4);

    // Static path traversal must be blocked
    const traversal = await reqJson(baseUrl, '/..%2fpackage.json');
    assert.equal(traversal.status, 403);
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


// =============================================================================
// 4. OIDC PKCE (S256) End-to-End Flow with Local Mock OIDC Provider
// =============================================================================
test('OIDC PKCE S256 login + callback + allowlist enforcement', async () => {
  const dataDir = makeTempDir();
  let lastAuthChallenge = '';
  let lastNonce = '';
  let oidcBaseUrl = '';

  const mockOidc = http.createServer(async (req, res) => {
    const u = new URL(req.url, oidcBaseUrl);
    if (u.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          issuer: oidcBaseUrl,
          authorization_endpoint: `${oidcBaseUrl}/authorize`,
          token_endpoint: `${oidcBaseUrl}/token`,
          userinfo_endpoint: `${oidcBaseUrl}/userinfo`,
        })
      );
      return;
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      const verifier = form.get('code_verifier') || '';
      const computedChallenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      if (computedChallenge !== lastAuthChallenge) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      const idPayload = Buffer.from(
        JSON.stringify({
          sub: 'user-oidc-1',
          iss: oidcBaseUrl,
          aud: 'homenet-test-client',
          exp: Math.floor(Date.now() / 1000) + 300,
          nonce: lastNonce,
          preferred_username: 'admin',
        })
      ).toString('base64url');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'mock-access-token',
          id_token: `eyJhbGciOiJub25lIn0.${idPayload}.sig`,
        })
      );
      return;
    }
    if (u.pathname === '/userinfo') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sub: 'user-oidc-1', preferred_username: 'admin', email: 'admin@example.com' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockOidc.listen(0, '127.0.0.1', resolve));
  oidcBaseUrl = `http://127.0.0.1:${mockOidc.address().port}`;

  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DEMO_MODE: 'false',
    OIDC_ISSUER: oidcBaseUrl,
    OIDC_CLIENT_ID: 'homenet-test-client',
    OIDC_CLIENT_SECRET: 'homenet-test-secret',
    OIDC_PROVIDER_NAME: 'MockSSO',
    OIDC_ALLOWED_USERS: 'admin@example.com',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const loginInit = await reqJson(baseUrl, '/auth/oidc/login');
    assert.equal(loginInit.status, 302);
    const loc = new URL(loginInit.headers.get('location'));
    assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
    lastAuthChallenge = loc.searchParams.get('code_challenge');
    lastNonce = loc.searchParams.get('nonce');
    const state = loc.searchParams.get('state');
    const txCookie = `homenet_oidc_tx=${loginInit.cookies.homenet_oidc_tx}`;

    const cb = await reqJson(
      baseUrl,
      `/auth/oidc/callback?code=mock-code-123&state=${encodeURIComponent(state)}`,
      { cookie: txCookie }
    );
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get('location'), '/');
    assert.ok(cb.cookies.homenet_session, 'OIDC callback must issue homenet_session');

    const st = await reqJson(baseUrl, '/api/auth/status', {
      cookie: `homenet_session=${cb.cookies.homenet_session}`,
    });
    assert.equal(st.status, 200);
    assert.equal(st.json.authenticated, true);
    assert.equal(st.json.user.authMethod, 'oidc');
    assert.equal(st.json.user.username, 'admin');
  } finally {
    mockOidc.close();
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 5. Subscription Concurrent Device Limit, Tracking, Kick, Clear, 3x-ui Sync & DB Migration
// =============================================================================
test('Device limit & tracking: maxDevices enforcement, fallback notice, kick, clear, 3x-ui sync, webhook, settings & DB migration', async () => {
  const dataDir = makeTempDir();
  const dbPath = path.join(dataDir, 'homenet-hub.sqlite');

  // 5a. Pre-create legacy subscriptions table WITHOUT max_devices to verify zero-data-loss migration
  {
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE subscriptions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        token TEXT NOT NULL UNIQUE,
        uuid TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        quota_bytes INTEGER NOT NULL DEFAULT 536870912000,
        upload_bytes INTEGER NOT NULL DEFAULT 0,
        download_bytes INTEGER NOT NULL DEFAULT 0,
        expire_at TEXT,
        node_ids_json TEXT NOT NULL DEFAULT '[]',
        rule_template TEXT NOT NULL DEFAULT 'standard',
        pull_count INTEGER NOT NULL DEFAULT 0,
        last_pull_at TEXT,
        revoked_at TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO subscriptions (
        id, name, email, token, uuid, status, quota_bytes, created_at, updated_at
      ) VALUES (
        'sub_legacy_keep', 'Legacy-Sub', 'legacy@example.com', 'legacy_tok_001',
        '00000000-0000-4000-8000-000000000099', 'active', 1073741824,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
    `);
    legacyDb.close();
  }

  // Start mock 3x-ui server to verify syncDeviceLimit(subscription)
  const syncedUpdates = [];
  let mock3xuiClientUuid = '';
  const mock3xui = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && u.pathname === '/login') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': '3x-ui=mock-cookie-abc; Path=/',
      });
      res.end(JSON.stringify({ success: true }));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/panel/api/inbounds/get/7') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: true,
          obj: {
            id: 7,
            settings: JSON.stringify({
              clients: [
                {
                  id: mock3xuiClientUuid,
                  email: 'devlimit@example.com',
                  enable: true,
                  limitIp: 0,
                },
              ],
            }),
          },
        })
      );
      return;
    }
    if (req.method === 'POST' && u.pathname.startsWith('/panel/api/inbounds/updateClient/')) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const parsedSettings = JSON.parse(payload.settings);
      syncedUpdates.push({
        pathname: u.pathname,
        inboundId: payload.id,
        client: parsedSettings.clients[0],
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => mock3xui.listen(0, '127.0.0.1', resolve));
  const mock3xuiUrl = `http://127.0.0.1:${mock3xui.address().port}`;

  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'DeviceLimit#123',
    WEBHOOK_SECRET: 'wh-dev-secret',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const login = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'DeviceLimit#123' },
    });
    assert.equal(login.status, 200);
    const cookie = `homenet_session=${login.cookies.homenet_session}`;

    // Verify legacy row survived migration with default maxDevices = 0 and activeDeviceCount = 0
    const subListInit = await reqJson(baseUrl, '/api/subscriptions', { cookie });
    assert.equal(subListInit.status, 200);
    const legacyRow = subListInit.json.subscriptions.find((s) => s.id === 'sub_legacy_keep');
    assert.ok(legacyRow, 'Legacy subscription must be preserved after schema migration');
    assert.equal(legacyRow.maxDevices, 0);
    assert.equal(legacyRow.activeDeviceCount, 0);

    // Non-3x-ui adapters return control-plane-only for syncDeviceLimit
    const manualSync = await createNodeAdapter({ adapterType: 'manual' }).syncDeviceLimit(legacyRow);
    assert.deepEqual(manualSync, { ok: true, mode: 'control-plane-only' });
    const xraySync = await createNodeAdapter({ adapterType: 'xray-stats' }).syncDeviceLimit(legacyRow);
    assert.deepEqual(xraySync, { ok: true, mode: 'control-plane-only' });
    const whSync = await createNodeAdapter({ adapterType: 'webhook' }).syncDeviceLimit(legacyRow);
    assert.deepEqual(whSync, { ok: true, mode: 'control-plane-only' });

    // Create a 3x-ui node pointing to mock server
    const nodeRes = await reqJson(baseUrl, '/api/vps/nodes', {
      method: 'POST',
      cookie,
      body: {
        name: 'Mock-3xUI-Node',
        region: 'HK',
        domain: 'hk.example.com',
        publicIp: '203.0.113.20',
        port: 443,
        protocol: 'vless',
        credentialMode: 'per_subscription',
        adapterType: '3x-ui',
        adapterEndpoint: mock3xuiUrl,
        adapterInboundId: 7,
        adapterUsername: 'admin',
        adapterSecret: 'mock-pass',
      },
    });
    assert.equal(nodeRes.status, 201);
    const node = nodeRes.json.node;

    // Create subscription with maxDevices: 2
    const subRes = await reqJson(baseUrl, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Device-Limited-Sub',
        email: 'devlimit@example.com',
        quotaBytes: 200 * 1024 * 1024,
        nodeIds: [node.id],
        maxDevices: 2,
      },
    });
    assert.equal(subRes.status, 201);
    const sub = subRes.json.subscription;
    mock3xuiClientUuid = sub.uuid;
    assert.equal(sub.maxDevices, 2);
    assert.equal(sub.activeDeviceCount, 0);

    // 1. Device A pulls -> 200 (active 1/2)
    const pullA1 = await reqJson(baseUrl, `/sub/${sub.token}`, {
      headers: {
        'X-HWID': 'hwid-device-A',
        'User-Agent': 'clash-verge/v2.0.1',
      },
    });
    assert.equal(pullA1.status, 200);
    assert.equal(pullA1.headers.get('x-device-limit'), '2');
    assert.equal(pullA1.headers.get('x-active-devices'), '1');
    assert.equal(pullA1.headers.get('x-subscription-status'), 'active');

    // 2. Device B pulls -> 200 (active 2/2)
    const pullB1 = await reqJson(baseUrl, `/sub/${sub.token}`, {
      headers: {
        'X-Device-Id': 'devid-device-B',
        'User-Agent': 'Shadowrocket/2260 CFNetwork/1498',
      },
    });
    assert.equal(pullB1.status, 200);
    assert.equal(pullB1.headers.get('x-device-limit'), '2');
    assert.equal(pullB1.headers.get('x-active-devices'), '2');

    // 3. Device A pulls repeatedly -> 200 (still active 2/2)
    const pullA2 = await reqJson(baseUrl, `/sub/${sub.token}`, {
      headers: {
        'X-HWID': 'hwid-device-A',
        'User-Agent': 'clash-verge/v2.0.1',
      },
    });
    assert.equal(pullA2.status, 200);
    assert.equal(pullA2.headers.get('x-active-devices'), '2');

    // 4. Device C pulls -> 403 device_limit_exceeded
    const pullCBlocked = await reqJson(baseUrl, `/sub/${sub.token}?device=query-device-C`, {
      headers: { 'User-Agent': 'FlClash/v0.8.2' },
    });
    assert.equal(pullCBlocked.status, 403);
    assert.equal(pullCBlocked.json.error, 'device_limit_exceeded');
    assert.equal(pullCBlocked.json.activeDevices, 2);
    assert.equal(pullCBlocked.json.maxDevices, 2);
    assert.equal(pullCBlocked.headers.get('x-subscription-status'), 'device_limit');
    assert.equal(pullCBlocked.headers.get('x-device-limit'), '2');
    assert.equal(pullCBlocked.headers.get('x-active-devices'), '2');
    assert.ok(pullCBlocked.headers.get('subscription-userinfo'));

    // 5. Device C pulls with ?fallback=notice -> 200 Chinese notice YAML
    const pullCFallback = await reqJson(
      baseUrl,
      `/sub/${sub.token}?device=query-device-C&fallback=notice`,
      { headers: { 'User-Agent': 'FlClash/v0.8.2' } }
    );
    assert.equal(pullCFallback.status, 200);
    assert.equal(pullCFallback.headers.get('x-subscription-status'), 'device_limit');
    assert.ok(pullCFallback.text.includes('已达同时设备上限 (2/2)'));
    assert.ok(pullCFallback.text.includes('MATCH,DIRECT'));

    // Verify public share endpoint exposes maxDevices & activeDeviceCount, NOT IPs or UAs
    const shareRes = await reqJson(baseUrl, `/api/share/${sub.token}`);
    assert.equal(shareRes.status, 200);
    assert.equal(shareRes.json.subscription.maxDevices, 2);
    assert.equal(shareRes.json.subscription.activeDeviceCount, 2);
    assert.ok(!shareRes.text.includes('clash-verge'), 'Public share must not leak device UA');
    assert.ok(!shareRes.text.includes('hwid-device-A'), 'Public share must not leak device fingerprint');

    // Verify admin device list has only Device A & B (Device C was NOT inserted)
    const devList1 = await reqJson(baseUrl, `/api/subscriptions/${sub.id}/devices`, { cookie });
    assert.equal(devList1.status, 200);
    assert.equal(devList1.json.activeCount, 2);
    assert.equal(devList1.json.maxDevices, 2);
    assert.equal(devList1.json.deviceWindowHours, 24);
    assert.equal(devList1.json.devices.length, 2);
    const devA = devList1.json.devices.find((d) => d.deviceFingerprint === 'hwid-device-A');
    const devB = devList1.json.devices.find((d) => d.deviceFingerprint === 'devid-device-B');
    assert.ok(devA && devA.active && devA.pullCount === 2 && devA.clientApp === 'Clash Verge');
    assert.ok(devB && devB.active && devB.clientApp === 'Shadowrocket');

    // 6. Kick Device B -> activeCount drops to 1 -> Device C pull now succeeds (200)!
    const kickB = await reqJson(baseUrl, `/api/subscriptions/${sub.id}/devices/${devB.id}`, {
      method: 'DELETE',
      cookie,
    });
    assert.equal(kickB.status, 200);
    assert.equal(kickB.json.ok, true);
    assert.equal(kickB.json.activeCount, 1);

    const pullCSuccess = await reqJson(baseUrl, `/sub/${sub.token}?device=query-device-C`, {
      headers: { 'User-Agent': 'FlClash/v0.8.2' },
    });
    assert.equal(pullCSuccess.status, 200);
    assert.equal(pullCSuccess.headers.get('x-active-devices'), '2');

    // 7. PATCH maxDevices -> 5 (triggers 3x-ui syncDeviceLimit) -> new UA+IP device D succeeds
    const patchTo5 = await reqJson(baseUrl, `/api/subscriptions/${sub.id}`, {
      method: 'PATCH',
      cookie,
      body: { maxDevices: 5 },
    });
    assert.equal(patchTo5.status, 200);
    assert.equal(patchTo5.json.subscription.maxDevices, 5);
    assert.equal(syncedUpdates.length, 1);
    assert.equal(syncedUpdates[0].client.limitIp, 5);
    assert.ok(syncedUpdates[0].pathname.includes(sub.uuid));

    const pullD = await reqJson(baseUrl, `/sub/${sub.token}`, {
      headers: { 'User-Agent': 'Surge/5.0' },
    });
    assert.equal(pullD.status, 200);
    assert.equal(pullD.headers.get('x-device-limit'), '5');
    assert.equal(pullD.headers.get('x-active-devices'), '3');

    // 8. PATCH maxDevices -> 0 (unlimited)
    const patchTo0 = await reqJson(baseUrl, `/api/subscriptions/${sub.id}`, {
      method: 'PATCH',
      cookie,
      body: { maxDevices: 0 },
    });
    assert.equal(patchTo0.status, 200);
    assert.equal(patchTo0.json.subscription.maxDevices, 0);
    assert.equal(syncedUpdates.length, 2);
    assert.equal(syncedUpdates[1].client.limitIp, 0);

    const pullUnlimited = await reqJson(baseUrl, `/sub/${sub.token}`, {
      headers: { 'User-Agent': 'Stash/2.6' },
    });
    assert.equal(pullUnlimited.status, 200);
    assert.equal(pullUnlimited.headers.get('x-device-limit'), 'unlimited');
    assert.equal(pullUnlimited.headers.get('x-active-devices'), '4');

    // 9. Webhook usage reports optional deviceId/ip/clientApp
    const whDev = await reqJson(baseUrl, '/api/webhook/usage', {
      method: 'POST',
      headers: { 'X-Webhook-Secret': 'wh-dev-secret' },
      body: {
        subscriptionId: sub.id,
        downloadMb: 5,
        deviceId: 'wh-device-E',
        ip: '198.51.100.77',
        clientApp: 'Mihomo',
      },
    });
    assert.equal(whDev.status, 200);
    assert.equal(whDev.json.subscription.activeDeviceCount, 5);

    // 10. Settings whitelist for deviceWindowHours (0 ~ 720)
    const badSetting = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { deviceWindowHours: 999 },
    });
    assert.equal(badSetting.status, 400);

    const okSetting = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { deviceWindowHours: 48 },
    });
    assert.equal(okSetting.status, 200);
    assert.equal(okSetting.json.settings.deviceWindowHours, 48);

    // 11. Clear all devices -> removed = 5, activeCount = 0
    const clearRes = await reqJson(baseUrl, `/api/subscriptions/${sub.id}/devices/clear`, {
      method: 'POST',
      cookie,
    });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.json.ok, true);
    assert.equal(clearRes.json.removed, 5);

    const devListAfterClear = await reqJson(baseUrl, `/api/subscriptions/${sub.id}/devices`, {
      cookie,
    });
    assert.equal(devListAfterClear.status, 200);
    assert.equal(devListAfterClear.json.activeCount, 0);
    assert.equal(devListAfterClear.json.devices.length, 0);
    assert.equal(devListAfterClear.json.deviceWindowHours, 48);
  } finally {
    mock3xui.close();
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 6. WAF Integration (Demo + Dynamic Toggle + Injection/Loopback Guards) & SSL Auto-Renew
// =============================================================================
test('WAF & SSL Auto-Renew (Demo): waf status, cert autoRenew toggle, policy, auto-renew-check, dynamic toggle-waf on new rule & scheduler patrol', async () => {
  const dataDir = makeTempDir();
  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'WafCertPassword#123',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const backupDir = path.join(dataDir, 'backups', 'openlucky');

  try {
    // 6a. Input validation & anti-injection / anti-loopback unit assertions
    assert.equal(isValidWafDomain('app.example.com'), true);
    assert.equal(isValidWafDomain('sub-1.demo.example.com'), true);
    assert.equal(isValidWafDomain('bad domain.example.com'), false);
    assert.equal(isValidWafDomain('a.example.com;return 200;'), false);
    assert.equal(isValidWafDomain('a.example.com\nproxy_pass http://10.0.0.1;'), false);
    assert.equal(isValidWafDomain('localhost'), false);

    assert.equal(isValidUpstreamUrl('http://10.0.0.50:8080', ['http://127.0.0.1:25810']), true);
    assert.equal(isValidUpstreamUrl('https://10.0.0.50:8443', ['http://127.0.0.1:25810']), true);
    assert.equal(isValidUpstreamUrl('ftp://10.0.0.50:21', ['http://127.0.0.1:25810']), false);
    assert.equal(isValidUpstreamUrl('http://10.0.0.50:8080;evil', ['http://127.0.0.1:25810']), false);
    assert.equal(isValidUpstreamUrl('http://10.0.0.50:8080\r\nX', ['http://127.0.0.1:25810']), false);
    assert.equal(
      isValidUpstreamUrl('http://127.0.0.1:25810', ['http://127.0.0.1:25810', 'http://127.0.0.1:25811']),
      false,
      'Must block WAF default upstream loopback'
    );
    assert.equal(
      isValidUpstreamUrl('http://127.0.0.1:25811/path', ['http://127.0.0.1:25810', 'http://127.0.0.1:25811']),
      false,
      'Must block WAF home upstream loopback'
    );

    const login = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'WafCertPassword#123' },
    });
    assert.equal(login.status, 200);
    const cookie = `homenet_session=${login.cookies.homenet_session}`;

    // 6b. GET /api/openlucky/waf
    const wafRes = await reqJson(baseUrl, '/api/openlucky/waf', { cookie });
    assert.equal(wafRes.status, 200);
    assert.equal(wafRes.json.mode, 'demo');
    assert.equal(wafRes.json.status, 'demo');
    assert.equal(wafRes.json.engine, 'ModSecurity + OWASP CRS');
    assert.equal(wafRes.json.wafMode, 'blocking');
    assert.equal(wafRes.json.syncEnabled, true);
    assert.equal(wafRes.json.protectedCount, 3);
    assert.equal(wafRes.json.routes.length, 3);
    for (const r of wafRes.json.routes) {
      assert.ok(r.domain.endsWith('.example.com'));
      assert.ok(r.realUpstream.startsWith('http://10.0.0.'));
    }

    // 6c. GET /api/openlucky/overview includes waf, certPolicy, viaWaf & wafRealUpstream
    const ov1 = await reqJson(baseUrl, '/api/openlucky/overview', { cookie });
    assert.equal(ov1.status, 200);
    assert.equal(ov1.json.waf.status, 'demo');
    assert.deepEqual(ov1.json.certPolicy, {
      certAutoRenewEnabled: true,
      certRenewBeforeDays: 15,
    });
    const aiExt = ov1.json.webRules.find((r) => r.id === 'web_ai_default');
    assert.ok(aiExt);
    assert.equal(aiExt.viaWaf, true);
    assert.equal(aiExt.wafRealUpstream, 'http://10.0.0.31:3000');
    const aiPair = ov1.json.pairedDomains.find((d) => d.domain === 'ai.example.com');
    assert.equal(aiPair.defaultRule.viaWaf, true);
    assert.equal(aiPair.defaultRule.wafRealUpstream, 'http://10.0.0.31:3000');

    // 6d. PUT /api/openlucky/certificates/:id (toggle autoRenew with pre-write backup)
    const backupsBeforeCert = fs.readdirSync(backupDir).length;
    const certOff = await reqJson(baseUrl, '/api/openlucky/certificates/cert_edge', {
      method: 'PUT',
      cookie,
      body: { autoRenew: false },
    });
    assert.equal(certOff.status, 200);
    assert.equal(certOff.json.certificate.autoRenew, false);
    assert.ok(certOff.json.backupFile && certOff.json.backupFile.includes('update-cert-cert_edge'));
    assert.equal(fs.readdirSync(backupDir).length, backupsBeforeCert + 1);

    // Non-force auto-renew-check skips cert_edge while autoRenew is false
    const skipCheck = await reqJson(baseUrl, '/api/openlucky/certificates/auto-renew-check', {
      method: 'POST',
      cookie,
      body: { force: false },
    });
    assert.equal(skipCheck.status, 200);
    assert.equal(skipCheck.json.checked, 3);
    assert.equal(skipCheck.json.renewed.length, 0);
    assert.ok(
      skipCheck.json.skipped.some((s) => s.id === 'cert_edge' && s.reason === 'auto_renew_disabled')
    );

    // Re-enable autoRenew on cert_edge
    const certOn = await reqJson(baseUrl, '/api/openlucky/certificates/cert_edge', {
      method: 'PUT',
      cookie,
      body: { autoRenew: true },
    });
    assert.equal(certOn.status, 200);
    assert.equal(certOn.json.certificate.autoRenew, true);

    // 6e. PATCH /api/openlucky/certificates/policy (validation + valid update)
    const badPolicyLow = await reqJson(baseUrl, '/api/openlucky/certificates/policy', {
      method: 'PATCH',
      cookie,
      body: { certRenewBeforeDays: 2 },
    });
    assert.equal(badPolicyLow.status, 400);

    const badPolicyHigh = await reqJson(baseUrl, '/api/openlucky/certificates/policy', {
      method: 'PATCH',
      cookie,
      body: { certRenewBeforeDays: 61 },
    });
    assert.equal(badPolicyHigh.status, 400);

    const badPolicyBool = await reqJson(baseUrl, '/api/openlucky/certificates/policy', {
      method: 'PATCH',
      cookie,
      body: { certAutoRenewEnabled: 'yes' },
    });
    assert.equal(badPolicyBool.status, 400);

    const okPolicy = await reqJson(baseUrl, '/api/openlucky/certificates/policy', {
      method: 'PATCH',
      cookie,
      body: { certAutoRenewEnabled: false, certRenewBeforeDays: 15 },
    });
    assert.equal(okPolicy.status, 200);
    assert.deepEqual(okPolicy.json.certPolicy, {
      certAutoRenewEnabled: false,
      certRenewBeforeDays: 15,
    });

    // Scheduler patrol must skip when certAutoRenewEnabled === false
    const patrolDisabled = await app.scheduler.runCertAutoRenewTick();
    assert.equal(patrolDisabled.skipped, true);
    assert.equal(patrolDisabled.reason, 'policy_disabled');

    // Re-enable policy
    const reEnablePolicy = await reqJson(baseUrl, '/api/openlucky/certificates/policy', {
      method: 'PATCH',
      cookie,
      body: { certAutoRenewEnabled: true, certRenewBeforeDays: 15 },
    });
    assert.equal(reEnablePolicy.status, 200);

    // 6f. POST /api/openlucky/certificates/auto-renew-check renews cert_edge (daysLeft <= 15)
    const autoRenewRes = await reqJson(baseUrl, '/api/openlucky/certificates/auto-renew-check', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(autoRenewRes.status, 200);
    assert.equal(autoRenewRes.json.checked, 3);
    assert.equal(autoRenewRes.json.renewed.length, 1);
    assert.equal(autoRenewRes.json.renewed[0].id, 'cert_edge');
    assert.ok(autoRenewRes.json.renewed[0].daysLeft >= 89);
    assert.ok(fs.existsSync(path.join(backupDir, autoRenewRes.json.renewed[0].backupFile)));

    // Simulate cert_edge expiring soon again to verify 12h cooldown prevents ACME storm
    app.openlucky._demoCertificates.find((c) => c.id === 'cert_edge').expiresAt = new Date(
      Date.now() + 5 * 86400 * 1000
    ).toISOString();
    const cooldownRes = await reqJson(baseUrl, '/api/openlucky/certificates/auto-renew-check', {
      method: 'POST',
      cookie,
      body: { force: false },
    });
    assert.equal(cooldownRes.status, 200);
    assert.equal(cooldownRes.json.renewed.length, 0);
    assert.ok(
      cooldownRes.json.skipped.some((s) => s.id === 'cert_edge' && s.reason === 'cooldown_12h')
    );

    // Force bypasses cooldown
    const forceRes = await reqJson(baseUrl, '/api/openlucky/certificates/auto-renew-check', {
      method: 'POST',
      cookie,
      body: { force: true },
    });
    assert.equal(forceRes.status, 200);
    assert.equal(forceRes.json.renewed.length, 1);
    assert.equal(forceRes.json.renewed[0].id, 'cert_edge');

    // Scheduler patrol renews cert_ops when certRenewBeforeDays is expanded to 30 & writes audit log
    await reqJson(baseUrl, '/api/openlucky/certificates/policy', {
      method: 'PATCH',
      cookie,
      body: { certAutoRenewEnabled: true, certRenewBeforeDays: 30 },
    });
    const patrolHit = await app.scheduler.runCertAutoRenewTick();
    assert.equal(patrolHit.renewed.length, 1);
    assert.equal(patrolHit.renewed[0].id, 'cert_ops');
    const patrolAudits = await reqJson(baseUrl, '/api/audit-logs?limit=20&module=openlucky', { cookie });
    assert.ok(
      patrolAudits.json.logs.some((l) => l.actor === 'scheduler' && l.action === 'cert_auto_renew')
    );

    // 6g. Dynamic toggle-waf on a BRAND NEW rule not previously registered in WAF
    const createFresh = await reqJson(baseUrl, '/api/openlucky/web', {
      method: 'POST',
      cookie,
      body: {
        name: 'Fresh Service',
        domain: 'fresh.example.com',
        listener: 'default',
        target: 'http://10.0.0.88:9090',
        certificateId: 'cert_wildcard',
        groupId: 'grp_other',
      },
    });
    assert.equal(createFresh.status, 201);
    const freshRule = createFresh.json.created[0];
    assert.equal(freshRule.target, 'http://10.0.0.88:9090');

    // Enable WAF on fresh.example.com -> target becomes WAF upstream, wafRealUpstream restores real backend
    const enableFreshWaf = await reqJson(baseUrl, `/api/openlucky/web/${freshRule.id}/toggle-waf`, {
      method: 'POST',
      cookie,
      body: { enableWaf: true },
    });
    assert.equal(enableFreshWaf.status, 200);
    assert.equal(enableFreshWaf.json.ok, true);
    assert.equal(enableFreshWaf.json.viaWaf, true);
    assert.equal(enableFreshWaf.json.rule.target, 'http://127.0.0.1:25810');
    assert.equal(enableFreshWaf.json.wafRealUpstream, 'http://10.0.0.88:9090');
    assert.equal(enableFreshWaf.json.protectedCount, 4);
    assert.ok(fs.existsSync(path.join(backupDir, enableFreshWaf.json.backupFile)));

    const wafAfterEnable = await reqJson(baseUrl, '/api/openlucky/waf', { cookie });
    assert.equal(wafAfterEnable.json.protectedCount, 4);
    assert.ok(
      wafAfterEnable.json.routes.some(
        (r) =>
          r.listener === 'default' &&
          r.domain === 'fresh.example.com' &&
          r.realUpstream === 'http://10.0.0.88:9090'
      )
    );

    // Disable WAF on fresh.example.com -> target restored to real backend & removed from WAF
    const disableFreshWaf = await reqJson(baseUrl, `/api/openlucky/web/${freshRule.id}/toggle-waf`, {
      method: 'POST',
      cookie,
      body: { enableWaf: false },
    });
    assert.equal(disableFreshWaf.status, 200);
    assert.equal(disableFreshWaf.json.ok, true);
    assert.equal(disableFreshWaf.json.viaWaf, false);
    assert.equal(disableFreshWaf.json.rule.target, 'http://10.0.0.88:9090');
    assert.equal(disableFreshWaf.json.protectedCount, 3);
    assert.ok(fs.existsSync(path.join(backupDir, disableFreshWaf.json.backupFile)));

    const wafAfterDisable = await reqJson(baseUrl, '/api/openlucky/waf', { cookie });
    assert.equal(wafAfterDisable.json.protectedCount, 3);
    assert.ok(!wafAfterDisable.json.routes.some((r) => r.domain === 'fresh.example.com'));
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


// =============================================================================
// 7. Live WAF Sync Order (Zero-Downtime) + Read-Only Unregistered 400 Guard
// =============================================================================
test('WAF Live mode: healthz + routesFile + zero-downtime WAF_SYNC_URL order + readonly unregistered 400 block', async () => {
  const dataDir = makeTempDir();
  const routesFilePath = path.join(dataDir, 'waf-routes.json');
  const routeState = {
    cn: { 'portal.example.com': 'http://10.0.0.60:8080' },
    home: { 'lan.example.com': 'http://10.0.0.61:8081' },
  };
  fs.writeFileSync(routesFilePath, JSON.stringify(routeState, null, 2), 'utf8');

  const eventOrder = [];
  const syncAuthHeaders = [];
  let mockWebRules = [
    {
      id: 'live_portal_default',
      name: 'Portal External',
      domain: 'portal.example.com',
      listener: 'default',
      target: 'http://10.0.0.60:8080',
      enabled: true,
    },
    {
      id: 'live_new_default',
      name: 'Unregistered Service',
      domain: 'unreg.example.com',
      listener: 'default',
      target: 'http://10.0.0.70:7070',
      enabled: true,
    },
  ];

  // Mock OpenLucky Live server
  const mockLucky = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && u.pathname === '/api/v1/auth/login') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'openlucky_session=mock-ol-sess; Path=/',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/api/v1/backup/export') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ web: mockWebRules }));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/api/v1/resources/web') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: mockWebRules }));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/api/v1/resources/certificates') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: [] }));
      return;
    }
    if (req.method === 'GET' && (u.pathname === '/api/v1/resources/ddns' || u.pathname === '/api/v1/groups')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: [] }));
      return;
    }
    const putWebMatch = u.pathname.match(/^\/api\/v1\/resources\/web\/([^/]+)$/);
    if (req.method === 'PUT' && putWebMatch) {
      const id = decodeURIComponent(putWebMatch[1]);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const rule = mockWebRules.find((r) => r.id === id);
      if (!rule) {
        res.writeHead(404);
        res.end();
        return;
      }
      // Enforce real OpenLucky v0.1.0 full-PUT schema (rejects partial payloads missing name/domain/listener)
      if (!body.name || !body.domain || !body.listener || !body.target) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: '名称应为 1–100 个字符' }));
        return;
      }
      rule.name = body.name;
      rule.domain = body.domain;
      rule.listener = body.listener;
      rule.target = body.target;
      if (body.options !== undefined) rule.options = body.options;
      eventOrder.push(`openlucky:put:${id}:${rule.target}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ item: rule }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  // Mock WAF health + sync server
  const mockWaf = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/healthz') {
      const count = Object.keys(routeState.cn).length + Object.keys(routeState.home).length;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', protected_routes: count, mode: 'blocking' }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/sync') {
      syncAuthHeaders.push(req.headers.authorization || '');
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      eventOrder.push(`waf:sync:${body.action}:${body.listener}:${body.domain}`);
      const bucket = body.listener === 'home' ? routeState.home : routeState.cn;
      if (body.action === 'upsert') {
        bucket[body.domain] = body.upstream;
      } else if (body.action === 'remove') {
        delete bucket[body.domain];
      }
      fs.writeFileSync(routesFilePath, JSON.stringify(routeState, null, 2), 'utf8');
      const count = Object.keys(routeState.cn).length + Object.keys(routeState.home).length;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, protected_routes: count }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockLucky.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => mockWaf.listen(0, '127.0.0.1', resolve));
  const luckyUrl = `http://127.0.0.1:${mockLucky.address().port}`;
  const wafBaseUrl = `http://127.0.0.1:${mockWaf.address().port}`;

  // 7a. Live mode WITH WAF_SYNC_URL: verifies zero-downtime call order + Bearer auth
  const appWithSync = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: path.join(dataDir, 'with-sync'),
    DEMO_MODE: 'false',
    ADMIN_TOKEN: 'live-waf-token-1',
    OPENLUCKY_URL: luckyUrl,
    OPENLUCKY_USERNAME: 'admin',
    OPENLUCKY_PASSWORD: 'mock-password',
    WAF_HEALTH_URL: `${wafBaseUrl}/healthz`,
    WAF_PUBLIC_URL: `${wafBaseUrl}/`,
    WAF_ROUTES_FILE: routesFilePath,
    WAF_DEFAULT_UPSTREAM: 'http://127.0.0.1:25810',
    WAF_HOME_UPSTREAM: 'http://127.0.0.1:25811',
    WAF_SYNC_URL: `${wafBaseUrl}/sync`,
    WAF_SYNC_TOKEN: 'sync-secret-999',
    ENABLE_SCHEDULER: 'false',
  });

  const { port: syncPort } = await appWithSync.start();
  const syncApiBase = `http://127.0.0.1:${syncPort}`;

  // 7b. Live mode WITHOUT WAF_SYNC_URL: unregistered domain must be blocked with 400
  const appReadOnly = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: path.join(dataDir, 'readonly'),
    DEMO_MODE: 'false',
    ADMIN_TOKEN: 'live-waf-token-2',
    OPENLUCKY_URL: luckyUrl,
    OPENLUCKY_USERNAME: 'admin',
    OPENLUCKY_PASSWORD: 'mock-password',
    WAF_HEALTH_URL: `${wafBaseUrl}/healthz`,
    WAF_ROUTES_FILE: routesFilePath,
    WAF_DEFAULT_UPSTREAM: 'http://127.0.0.1:25810',
    WAF_HOME_UPSTREAM: 'http://127.0.0.1:25811',
    ENABLE_SCHEDULER: 'false',
  });

  const { port: roPort } = await appReadOnly.start();
  const roApiBase = `http://127.0.0.1:${roPort}`;

  try {
    // Check live WAF health + routesFile parsing
    const liveWaf = await reqJson(syncApiBase, '/api/openlucky/waf', {
      headers: { 'X-Admin-Token': 'live-waf-token-1' },
    });
    assert.equal(liveWaf.status, 200);
    assert.equal(liveWaf.json.mode, 'live');
    assert.equal(liveWaf.json.status, 'connected');
    assert.equal(liveWaf.json.wafMode, 'blocking');
    assert.equal(liveWaf.json.protectedCount, 2);
    assert.equal(liveWaf.json.syncEnabled, true);

    // Read-only instance MUST reject unregistered domain with 400 and NOT touch OpenLucky
    const roBlocked = await reqJson(roApiBase, '/api/openlucky/web/live_new_default/toggle-waf', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'live-waf-token-2' },
      body: { enableWaf: true },
    });
    assert.equal(roBlocked.status, 400);
    assert.equal(eventOrder.length, 0, 'Unregistered readonly toggle must not touch OpenLucky');

    // Sync-enabled instance enables WAF on unregistered live_new_default:
    // Order MUST be: waf:sync:upsert FIRST -> openlucky:put SECOND
    const enableRes = await reqJson(syncApiBase, '/api/openlucky/web/live_new_default/toggle-waf', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'live-waf-token-1' },
      body: { enableWaf: true },
    });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.json.syncMode, 'live-sync');
    assert.equal(enableRes.json.viaWaf, true);
    assert.equal(enableRes.json.wafRealUpstream, 'http://10.0.0.70:7070');
    assert.equal(enableRes.json.rule.target, 'http://127.0.0.1:25810');
    assert.deepEqual(eventOrder.slice(0, 2), [
      'waf:sync:upsert:cn:unreg.example.com',
      'openlucky:put:live_new_default:http://127.0.0.1:25810',
    ]);
    assert.equal(syncAuthHeaders[0], 'Bearer sync-secret-999');

    // Disable WAF on live_new_default:
    // Order MUST be: openlucky:put (restore direct) FIRST -> waf:sync:remove SECOND
    const disableRes = await reqJson(syncApiBase, '/api/openlucky/web/live_new_default/toggle-waf', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'live-waf-token-1' },
      body: { enableWaf: false },
    });
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.json.viaWaf, false);
    assert.equal(disableRes.json.rule.target, 'http://10.0.0.70:7070');
    assert.deepEqual(eventOrder.slice(2, 4), [
      'openlucky:put:live_new_default:http://10.0.0.70:7070',
      'waf:sync:remove:cn:unreg.example.com',
    ]);
    assert.equal(syncAuthHeaders[1], 'Bearer sync-secret-999');
  } finally {
    await appWithSync.stop();
    await appReadOnly.stop();
    mockLucky.close();
    mockWaf.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 8. Unified Security & Anomaly Logs Center, 7-Day Rolling vs Permanent Attack Retention
// =============================================================================
test('Security & Anomaly Logs: tiered 7-day rolling prune preserves permanent attacks & pinned logs, unified API, pin toggle, settings & overview hit counts', async () => {
  const dataDir = makeTempDir();
  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'LogsCenterPassword#123',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const login = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'LogsCenterPassword#123' },
    });
    assert.equal(login.status, 200);
    const cookie = `homenet_session=${login.cookies.homenet_session}`;

    const now = Date.now();
    const tenDaysAgo = new Date(now - 10 * 86400 * 1000).toISOString();
    const twoHoursAgo = new Date(now - 2 * 3600 * 1000).toISOString();
    const oneHourAgo = new Date(now - 1 * 3600 * 1000).toISOString();

    // Seed 4 controlled test events:
    // 1) 10-day-old standard (unpinned) -> MUST be deleted by prune
    const oldStd = app.db.recordSecurityEvent({
      id: 'evt_test_old_std',
      dedupeKey: 'test:old:std',
      createdAt: tenDaysAgo,
      category: 'proxy_error',
      source: 'openlucky',
      severity: 'warn',
      host: 'stale.example.com',
      method: 'GET',
      path: '/old-502',
      statusCode: 502,
      clientIp: '198.51.100.11',
      durationMs: 45,
      title: '10天前普通反代 502 错误',
      detail: 'Should be pruned after 7 days',
      retentionTier: 'standard',
      pinned: false,
    });
    assert.equal(oldStd.retentionTier, 'standard');

    // 2) 10-day-old attack (permanent iron rule even if standard requested!) -> MUST be kept forever
    const oldAttack = app.db.recordSecurityEvent({
      id: 'evt_test_old_attack',
      dedupeKey: 'test:old:attack',
      createdAt: tenDaysAgo,
      category: 'attack',
      source: 'waf',
      severity: 'danger',
      host: 'ai.example.com',
      method: 'GET',
      path: '/?q=union+select',
      statusCode: 403,
      clientIp: '203.0.113.88',
      durationMs: 3.1,
      title: '10天前 WAF SQLi 攻击拦截',
      detail: 'Attack event MUST be retained permanently',
      retentionTier: 'standard', // intentionally pass standard to verify iron rule overrides to permanent!
      pinned: false,
    });
    assert.equal(oldAttack.retentionTier, 'permanent', 'Attack events must always be forced to permanent');

    // 3) 10-day-old standard with pinned=1 -> MUST be kept forever
    const oldPinned = app.db.recordSecurityEvent({
      id: 'evt_test_old_pinned',
      dedupeKey: 'test:old:pinned',
      createdAt: tenDaysAgo,
      category: 'vps_offline',
      source: 'vps',
      severity: 'danger',
      host: 'jp.example.com',
      method: 'PROBE',
      path: 'tcp://jp.example.com:443',
      statusCode: 0,
      clientIp: '192.0.2.10',
      durationMs: 3500,
      title: '10天前标星节点掉线事件',
      detail: 'Pinned standard event MUST survive prune',
      retentionTier: 'standard',
      pinned: true,
    });
    assert.equal(oldPinned.retentionTier, 'standard');
    assert.equal(oldPinned.pinned, true);

    // 4) 2-hour-old standard (unpinned) -> within 7d window -> MUST be kept
    const recentStd = app.db.recordSecurityEvent({
      id: 'evt_test_recent_std',
      dedupeKey: 'test:recent:std',
      createdAt: twoHoursAgo,
      category: 'proxy_error',
      source: 'openlucky',
      severity: 'danger',
      host: 'ai.example.com',
      method: 'POST',
      path: '/api/v1/chat',
      statusCode: 504,
      clientIp: '198.51.100.22',
      durationMs: 60000,
      title: '近期反代 504 超时',
      detail: 'Recent standard event within 7d',
      retentionTier: 'standard',
      pinned: false,
    });
    assert.equal(recentStd.retentionTier, 'standard');

    // 5) 1-hour-old attack (within 24h) -> verify overview 24h attackHits24h
    const recentAttack = app.db.recordSecurityEvent({
      id: 'evt_test_recent_attack',
      dedupeKey: 'test:recent:attack',
      createdAt: oneHourAgo,
      category: 'attack',
      source: 'waf',
      severity: 'danger',
      host: 'ai.example.com',
      method: 'GET',
      path: '/.env',
      statusCode: 403,
      clientIp: '203.0.113.99',
      durationMs: 2.0,
      title: '近期 WAF 探测拦截',
      detail: 'Recent WAF probe',
    });
    assert.equal(recentAttack.retentionTier, 'permanent');

    // Insert an expired 10-day-old audit row to verify audit pruning too
    app.db.db
      .prepare(
        'INSERT INTO audit_logs (created_at, actor, module, action, target, detail, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(tenDaysAgo, 'system', 'system', 'old_audit', 'test', 'expired audit entry', 'ok');

    // Trigger POST /api/logs/prune
    const pruneRes = await reqJson(baseUrl, '/api/logs/prune', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(pruneRes.status, 200);
    assert.equal(pruneRes.json.ok, true);
    assert.equal(pruneRes.json.retentionDays, 7);
    assert.equal(pruneRes.json.prunedEvents, 1, 'Only the 10-day-old unpinned standard event should be pruned');
    assert.ok(pruneRes.json.prunedAudits >= 1, 'Expired audit log should be pruned');
    assert.equal(pruneRes.json.permanentKept, 3, '2 permanent attacks + 1 pinned event must remain');

    // Verify GET /api/logs/unified?hours=0 (all time) reflects exact surviving set
    const unifiedAll = await reqJson(baseUrl, '/api/logs/unified?hours=0&includeAudits=1', { cookie });
    assert.equal(unifiedAll.status, 200);
    const ids = unifiedAll.json.items.map((e) => e.id);
    assert.ok(!ids.includes('evt_test_old_std'), '10-day-old unpinned standard event must be deleted');
    assert.ok(ids.includes('evt_test_old_attack'), '10-day-old permanent attack must survive');
    assert.ok(ids.includes('evt_test_old_pinned'), '10-day-old pinned standard event must survive');
    assert.ok(ids.includes('evt_test_recent_std'), 'Recent standard event must survive');
    assert.ok(ids.includes('evt_test_recent_attack'), 'Recent attack event must survive');

    assert.equal(unifiedAll.json.retentionDays, 7);
    assert.equal(unifiedAll.json.summary.total, 4);
    assert.equal(unifiedAll.json.summary.attackCount, 2);
    assert.equal(unifiedAll.json.summary.proxyErrorCount, 1);
    assert.equal(unifiedAll.json.summary.infraLimitCount, 1);
    assert.equal(unifiedAll.json.summary.permanentCount, 3);
    assert.equal(unifiedAll.json.summary.topHosts[0].host, 'ai.example.com');
    assert.equal(unifiedAll.json.summary.topHosts[0].count, 3);
    assert.ok(unifiedAll.json.summary.statusCodes.some((s) => s.statusCode === 403 && s.count === 2));
    assert.ok(unifiedAll.json.summary.statusCodes.some((s) => s.statusCode === 504 && s.count === 1));
    assert.ok(Array.isArray(unifiedAll.json.audits) && unifiedAll.json.audits.length >= 1);

    // Toggle pin on recent standard event via POST /api/logs/:id/pin
    const pinOn = await reqJson(baseUrl, '/api/logs/evt_test_recent_std/pin', {
      method: 'POST',
      cookie,
      body: { pinned: true },
    });
    assert.equal(pinOn.status, 200);
    assert.equal(pinOn.json.ok, true);
    assert.equal(pinOn.json.event.pinned, true);

    const unifiedPermOnly = await reqJson(baseUrl, '/api/logs/unified?hours=0&retention=permanent', { cookie });
    assert.equal(unifiedPermOnly.status, 200);
    assert.equal(unifiedPermOnly.json.summary.permanentCount, 4);
    assert.equal(unifiedPermOnly.json.items.length, 4);

    const pinOff = await reqJson(baseUrl, '/api/logs/evt_test_recent_std/pin', {
      method: 'POST',
      cookie,
      body: { pinned: false },
    });
    assert.equal(pinOff.status, 200);
    assert.equal(pinOff.json.event.pinned, false);

    // Verify GET /api/overview exposes 24h hit counters for sidebar badge & tip
    const ov = await reqJson(baseUrl, '/api/overview', { cookie });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.summary.anomalyHits24h, 2);
    assert.equal(ov.json.summary.attackHits24h, 1);
    assert.equal(ov.json.summary.proxyErrors24h, 1);
    assert.equal(ov.json.summary.infraAuthErrors24h, 0);
    assert.equal(ov.json.summary.permanentAttackTotal, 2);

    // Verify PATCH /api/settings validates logRetentionDays (1~30)
    const badRet0 = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { logRetentionDays: 0 },
    });
    assert.equal(badRet0.status, 400);

    const badRet31 = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { logRetentionDays: 31 },
    });
    assert.equal(badRet31.status, 400);

    const okRet = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { logRetentionDays: 14 },
    });
    assert.equal(okRet.status, 200);
    assert.equal(okRet.json.settings.logRetentionDays, 14);

    // Verify live login failure (401 -> auth_fail/standard) & rate limit (429 -> attack/permanent) instrumentation
    for (let i = 0; i < 10; i++) {
      const badLogin = await reqJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'wrong-secret-password-never-log' },
      });
      assert.equal(badLogin.status, 401);
    }
    const rateLimited = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'wrong-secret-password-never-log' },
    });
    assert.equal(rateLimited.status, 429);

    const afterAuthLogs = await reqJson(baseUrl, '/api/logs/unified?hours=24', { cookie });
    assert.equal(afterAuthLogs.status, 200);
    assert.ok(!afterAuthLogs.text.includes('wrong-secret-password-never-log'), 'Passwords must never be logged');
    assert.ok(
      afterAuthLogs.json.items.some((e) => e.category === 'auth_fail' && e.statusCode === 401 && e.retentionTier === 'standard'),
      '401 auth failure should be recorded as standard auth_fail'
    );
    assert.ok(
      afterAuthLogs.json.items.some((e) => e.category === 'attack' && e.statusCode === 429 && e.retentionTier === 'permanent'),
      '429 login brute-force must be recorded as permanent attack'
    );
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 9. Red-Team Security Regression Suite
// =============================================================================
test('测试 9：红队安全回归测试（CSRF / 路径穿越 / 认证绕过 / Open Redirect / OIDC Claims / 限速防伪造 / 原型链污染 / XSS / 安全响应头 / 零凭据泄露）', async () => {
  const dataDir = makeTempDir('homenet-redteam-');
  let mockIdTokenMode = 'valid';
  let lastOidcNonce = '';
  let lastOidcChallenge = '';
  let oidcBaseUrl = '';

  const mockOidc = http.createServer(async (req, res) => {
    const u = new URL(req.url, oidcBaseUrl);
    if (u.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          issuer: oidcBaseUrl,
          authorization_endpoint: `${oidcBaseUrl}/authorize`,
          token_endpoint: `${oidcBaseUrl}/token`,
          userinfo_endpoint: `${oidcBaseUrl}/userinfo`,
        })
      );
      return;
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      const verifier = form.get('code_verifier') || '';
      const computed = crypto.createHash('sha256').update(verifier).digest('base64url');
      if (computed !== lastOidcChallenge) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const claimPresets = {
        valid: { sub: 'rt-1', iss: oidcBaseUrl, aud: 'rt-client', exp: nowSec + 300, nonce: lastOidcNonce, preferred_username: 'admin' },
        bad_iss: { sub: 'rt-1', iss: 'https://evil-idp.example', aud: 'rt-client', exp: nowSec + 300, nonce: lastOidcNonce, preferred_username: 'admin' },
        bad_aud: { sub: 'rt-1', iss: oidcBaseUrl, aud: 'wrong-client', exp: nowSec + 300, nonce: lastOidcNonce, preferred_username: 'admin' },
        expired: { sub: 'rt-1', iss: oidcBaseUrl, aud: 'rt-client', exp: nowSec - 600, nonce: lastOidcNonce, preferred_username: 'admin' },
        missing_nonce: { sub: 'rt-1', iss: oidcBaseUrl, aud: 'rt-client', exp: nowSec + 300, preferred_username: 'admin' },
      };
      const payload = Buffer.from(JSON.stringify(claimPresets[mockIdTokenMode] || claimPresets.valid)).toString('base64url');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'rt-access', id_token: `eyJhbGciOiJub25lIn0.${payload}.sig` }));
      return;
    }
    if (u.pathname === '/userinfo') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sub: 'rt-1', preferred_username: 'admin', email: 'admin@example.com' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockOidc.listen(0, '127.0.0.1', resolve));
  oidcBaseUrl = `http://127.0.0.1:${mockOidc.address().port}`;

  const app = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'RedTeamPassword!2026',
    ADMIN_TOKEN: 'rt-static-admin-token-999',
    WEBHOOK_SECRET: 'rt-webhook-secret-999',
    BASE_URL: 'https://hub.example.com',
    OPENLUCKY_PUBLIC_URL: 'https://lucky.example.com',
    HEADPLANE_PUBLIC_URL: 'https://headplane.example.com',
    OIDC_ISSUER: oidcBaseUrl,
    OIDC_CLIENT_ID: 'rt-client',
    OIDC_CLIENT_SECRET: 'rt-secret',
    OIDC_ALLOWED_USERS: 'admin@example.com',
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 9.1 Unauthenticated management endpoints + path normalization / case bypass MUST all return 401
    const protectedEndpoints = [
      '/api/overview',
      '//api/overview',
      '///api/settings',
      '/API/overview',
      '/Api/vps/nodes',
      '/api/vps/nodes',
      '/api/subscriptions',
      '/api/mesh/overview',
      '/api/openlucky/overview',
      '/api/logs/unified',
      '/api/export-config',
      '/api/settings',
    ];
    for (const ep of protectedEndpoints) {
      const r = await reqJson(baseUrl, ep);
      assert.equal(r.status, 401, `Unauthenticated GET ${ep} must be blocked with 401`);
    }

    // 9.2 Public /api/auth/status MUST NOT leak internal URLs when unauthenticated
    const unauthStatus = await reqJson(baseUrl, '/api/auth/status');
    assert.equal(unauthStatus.status, 200);
    assert.equal(unauthStatus.json.authenticated, false);
    assert.equal(unauthStatus.json.app.baseUrl, '');
    assert.equal(unauthStatus.json.app.openluckyPublicUrl, '');
    assert.equal(unauthStatus.json.app.headplanePublicUrl, '');

    // 9.3 Security Headers & strict CSP (script-src 'self', zero inline <script>) on HTML + API
    const indexRes = await reqJson(baseUrl, '/');
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(indexRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(indexRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(indexRes.headers.get('permissions-policy')?.includes('camera=()'));
    const htmlCsp = indexRes.headers.get('content-security-policy') || '';
    assert.ok(htmlCsp.includes("script-src 'self'"), 'HTML CSP must enforce script-src self');
    assert.ok(!/script-src[^;]*unsafe-inline/i.test(htmlCsp), 'HTML CSP must NOT allow unsafe-inline in script-src');
    assert.ok(htmlCsp.includes("frame-ancestors 'none'"));
    assert.ok(!/<script(?![^>]*\bsrc=)(?![^>]*\btype=["']importmap["'])[^>]*>/i.test(indexRes.text), 'index.html must not contain executable inline <script>');
    assert.ok(indexRes.text.includes('/js/theme-init.js'), 'index.html must load external /js/theme-init.js');

    const shareHtmlRes = await reqJson(baseUrl, '/share/test-token');
    assert.equal(shareHtmlRes.status, 200);
    assert.ok(!/<script(?![^>]*\bsrc=)(?![^>]*\btype=["']importmap["'])[^>]*>/i.test(shareHtmlRes.text), 'share.html must not contain executable inline <script>');
    assert.equal(shareHtmlRes.headers.get('x-frame-options'), 'DENY');

    const themeJsRes = await reqJson(baseUrl, '/js/theme-init.js');
    assert.equal(themeJsRes.status, 200);
    assert.equal(themeJsRes.headers.get('x-content-type-options'), 'nosniff');

    // 9.4 Path Traversal, Backslash, Null Byte & Dotfile Blocking (403/404)
    const traversalPayloads = [
      '/..%2fpackage.json',
      '/%2e%2e/%2e%2e/package.json',
      '/..\\package.json',
      '/%5c..%5cpackage.json',
      '/.env',
      '/.env.example',
      '/.git/config',
      '/js/..%2f..%2fpackage.json',
      '/index.html%00.png',
    ];
    for (const p of traversalPayloads) {
      const r = await reqJson(baseUrl, p);
      assert.ok(r.status === 403 || r.status === 404, `Traversal/dotfile payload ${p} must return 403/404, got ${r.status}`);
      assert.ok(!r.text.includes('"name": "kuro-hub"'), `Payload ${p} must never expose package.json`);
    }

    // 9.5 Login behind X-Forwarded-Proto: https -> Cookie has HttpOnly, SameSite=Lax, Secure
    const loginRes = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-Proto': 'https' },
      body: { username: 'admin', password: 'RedTeamPassword!2026' },
    });
    assert.equal(loginRes.status, 200);
    const sessionSetCookie = loginRes.rawSetCookie.find((c) => c.startsWith('homenet_session=')) || '';
    assert.ok(sessionSetCookie.includes('HttpOnly'), 'Session cookie must set HttpOnly');
    assert.ok(sessionSetCookie.includes('SameSite=Lax'), 'Session cookie must set SameSite=Lax');
    assert.ok(sessionSetCookie.includes('Secure'), 'Session cookie must set Secure behind HTTPS proxy');
    const cookie = `homenet_session=${loginRes.cookies.homenet_session}`;

    // 9.6 CSRF Origin / Referer Protection on Cookie-Authenticated Writes
    const csrfBadOrigin = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      headers: { Origin: 'https://evil-attacker.example' },
      body: { siteName: 'Hacked' },
    });
    assert.equal(csrfBadOrigin.status, 403, 'Cross-origin Origin header must be blocked with 403');

    const csrfNullOrigin = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      headers: { Origin: 'null' },
      body: { siteName: 'Hacked' },
    });
    assert.equal(csrfNullOrigin.status, 403, 'Null Origin header must be blocked with 403');

    const csrfBadReferer = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      headers: { Referer: 'https://evil-attacker.example/csrf.html' },
      body: { siteName: 'Hacked' },
    });
    assert.equal(csrfBadReferer.status, 403, 'Cross-origin Referer header must be blocked with 403');

    const csrfSameOrigin = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      headers: { Origin: baseUrl },
      body: { siteName: 'HomeNet Hub Verified' },
    });
    assert.equal(csrfSameOrigin.status, 200, 'Same-origin write must succeed');

    const apiTokenWrite = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      headers: { 'X-Admin-Token': 'rt-static-admin-token-999' },
      body: { siteName: 'HomeNet Hub' },
    });
    assert.equal(apiTokenWrite.status, 200, 'Explicit X-Admin-Token API write without cookie must succeed');

    // No wildcard ACAO header
    assert.equal(apiTokenWrite.headers.get('access-control-allow-origin'), null);

    // 9.7 Prototype Pollution Defense in readJsonBody
    const protoRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: baseUrl,
      },
      body: '{"__proto__":{"rtPolluted":true},"constructor":{"prototype":{"rtPolluted2":true}},"siteName":"SafeSite"}',
    });
    assert.equal(protoRes.status, 200);
    assert.equal(({}).rtPolluted, undefined, 'Object.prototype must not be polluted via __proto__');
    assert.equal(({}).rtPolluted2, undefined, 'Object.prototype must not be polluted via constructor.prototype');

    // 9.8 OIDC Open Redirect Blocking + Cookie Flags + Strict id_token Claims Validation
    assert.equal(sanitizeNextPath('//evil.com'), '/');
    assert.equal(sanitizeNextPath('https://evil.com/phish'), '/');
    assert.equal(sanitizeNextPath('/\\evil.com'), '/');
    assert.equal(sanitizeNextPath('/%5cevil.com'), '/');
    assert.equal(sanitizeNextPath('/ok\r\nSet-Cookie: a=1'), '/');
    assert.equal(sanitizeNextPath('/#settings'), '/#settings');

    for (const evilNext of ['//evil.com', 'https://evil.com', '/\\evil.com', '/%5cevil.com']) {
      mockIdTokenMode = 'valid';
      const initR = await reqJson(baseUrl, `/auth/oidc/login?next=${encodeURIComponent(evilNext)}`, {
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(initR.status, 302);
      const txSetCookie = initR.rawSetCookie.find((c) => c.startsWith('homenet_oidc_tx=')) || '';
      assert.ok(txSetCookie.includes('HttpOnly') && txSetCookie.includes('SameSite=Lax') && txSetCookie.includes('Secure'));
      const loc = new URL(initR.headers.get('location'));
      lastOidcChallenge = loc.searchParams.get('code_challenge');
      lastOidcNonce = loc.searchParams.get('nonce');
      const st = loc.searchParams.get('state');
      const cbR = await reqJson(baseUrl, `/auth/oidc/callback?code=c1&state=${encodeURIComponent(st)}`, {
        cookie: `homenet_oidc_tx=${initR.cookies.homenet_oidc_tx}`,
      });
      assert.equal(cbR.status, 302);
      assert.equal(cbR.headers.get('location'), '/', `Open redirect payload ${evilNext} must sanitize to /`);
    }

    for (const badMode of ['bad_iss', 'bad_aud', 'expired', 'missing_nonce']) {
      mockIdTokenMode = badMode;
      const initR = await reqJson(baseUrl, '/auth/oidc/login');
      const loc = new URL(initR.headers.get('location'));
      lastOidcChallenge = loc.searchParams.get('code_challenge');
      lastOidcNonce = loc.searchParams.get('nonce');
      const st = loc.searchParams.get('state');
      const cbR = await reqJson(baseUrl, `/auth/oidc/callback?code=c2&state=${encodeURIComponent(st)}`, {
        cookie: `homenet_oidc_tx=${initR.cookies.homenet_oidc_tx}`,
      });
      assert.equal(cbR.status, 401, `Invalid OIDC id_token (${badMode}) must be rejected with 401`);
    }

    // 9.9 XSS, Dangerous URL Schemes, CRLF & WAF Upstream Injection Defense
    const badSettingsUrl = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { openluckyPublicUrl: 'javascript:alert(1)' },
    });
    assert.equal(badSettingsUrl.status, 400, 'javascript: URL in settings must be rejected');

    const badSettingsDataUrl = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { headplanePublicUrl: 'data:text/html,<script>alert(1)</script>' },
    });
    assert.equal(badSettingsDataUrl.status, 400, 'data: URL in settings must be rejected');

    const badCustomDirect = await reqJson(baseUrl, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { customDirectDomains: ['ok.example.com', 'evil.com\n  - MATCH,DIRECT'] },
    });
    assert.equal(badCustomDirect.status, 400, 'CRLF injection in customDirectDomains must be rejected');

    const badRuleTarget = await reqJson(baseUrl, '/api/openlucky/web', {
      method: 'POST',
      cookie,
      body: { domain: 'xss.example.com', target: 'javascript:alert(1)' },
    });
    assert.equal(badRuleTarget.status, 400, 'Non-http target in OpenLucky rule must be rejected');

    const badNodeEndpoint = await reqJson(baseUrl, '/api/vps/nodes', {
      method: 'POST',
      cookie,
      body: { name: 'BadAdapter', adapterType: 'xray-stats', adapterEndpoint: 'file:///etc/passwd' },
    });
    assert.equal(badNodeEndpoint.status, 400, 'file:// adapterEndpoint must be rejected');

    // Frontend XSS & URL guard unit assertions
    assert.equal(esc('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    assert.equal(safeUrl('javascript:alert(1)'), '');
    assert.equal(safeUrl('data:text/html,<svg onload=alert(1)>'), '');
    assert.equal(safeUrl('vbscript:msgbox(1)'), '');
    assert.equal(safeUrl('clash://install-config?url=https%3A%2F%2Fexample.com'), '');
    assert.ok(safeUrl('clash://install-config?url=https%3A%2F%2Fexample.com', { allowClash: true }).startsWith('clash://'));
    assert.equal(safeUrl('https://safe.example.com/path'), 'https://safe.example.com/path');
    assert.equal(safeHttpsDomainUrl('evil.com"><script>alert(1)</script>'), '');
    assert.equal(safeHttpsDomainUrl('ai.example.com'), 'https://ai.example.com');

    // WAF upstream hardened checks (Nginx var/comment/creds/localhost loopback aliases)
    assert.equal(isValidUpstreamUrl('file:///etc/passwd'), false);
    assert.equal(isValidUpstreamUrl('gopher://127.0.0.1:6379/_INFO'), false);
    assert.equal(isValidUpstreamUrl('http://10.0.0.1:8080/$host'), false);
    assert.equal(isValidUpstreamUrl('http://10.0.0.1:8080/#comment'), false);
    assert.equal(isValidUpstreamUrl('http://user:pass@10.0.0.1:8080'), false);
    assert.equal(isValidUpstreamUrl('http://localhost:25810', ['http://127.0.0.1:25810']), false);
    assert.equal(isValidUpstreamUrl('http://[::1]:25810', ['http://127.0.0.1:25810']), false);

    // XSS payload stored in node name does not break YAML or leak raw HTML; CRLF stripped in Clash YAML
    const xssNode = await reqJson(baseUrl, '/api/vps/nodes', {
      method: 'POST',
      cookie,
      body: {
        name: '<script>alert("xss")</script>\r\nInjectedKey: bad',
        domain: 'xss-node.example.com',
        port: 443,
        protocol: 'vless',
        staticCredential: 'rt-secret-node-cred-123456',
        adapterSecret: 'rt-secret-adapter-key-123456',
      },
    });
    assert.equal(xssNode.status, 201);
    assert.ok(!xssNode.text.includes('rt-secret-node-cred-123456'), 'Node creation response must not leak plaintext staticCredential');
    assert.ok(!xssNode.text.includes('rt-secret-adapter-key-123456'), 'Node creation response must not leak plaintext adapterSecret');

    // 9.10 Sensitive Information Zero-Leakage Across All Core Endpoints
    const settingsRes = await reqJson(baseUrl, '/api/settings', { cookie });
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.json.system.dbPath, undefined, '/api/settings must not expose absolute dbPath');
    assert.ok(settingsRes.json.system.dbFile, '/api/settings should expose basename dbFile');

    const [nodesRes, meshRes, olRes, logsRes, exportRes] = await Promise.all([
      reqJson(baseUrl, '/api/vps/nodes', { cookie }),
      reqJson(baseUrl, '/api/mesh/overview', { cookie }),
      reqJson(baseUrl, '/api/openlucky/overview', { cookie }),
      reqJson(baseUrl, '/api/logs/unified', { cookie }),
      reqJson(baseUrl, '/api/export-config', { cookie }),
    ]);
    for (const [label, resp] of [
      ['nodes', nodesRes],
      ['mesh', meshRes],
      ['openlucky', olRes],
      ['logs', logsRes],
      ['export', exportRes],
    ]) {
      assert.equal(resp.status, 200, `${label} must return 200`);
      assert.ok(!resp.text.includes('RedTeamPassword!2026'), `${label} must not leak admin password`);
      assert.ok(!resp.text.includes('rt-static-admin-token-999'), `${label} must not leak admin token`);
      assert.ok(!resp.text.includes('rt-webhook-secret-999'), `${label} must not leak webhook secret`);
      assert.ok(!resp.text.includes('rt-secret-node-cred-123456'), `${label} must not leak node staticCredential`);
      assert.ok(!resp.text.includes('rt-secret-adapter-key-123456'), `${label} must not leak node adapterSecret`);
    }

    // 9.11 Brute-Force Rate Limit Cannot Be Bypassed via Spoofed X-Forwarded-For Without TRUSTED_PROXY_IPS
    for (let i = 0; i < 10; i++) {
      const r = await reqJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': `198.51.100.${i + 10}` },
        body: { username: 'admin', password: 'wrong-password-attempt' },
      });
      assert.equal(r.status, 401);
    }
    const spoofBlocked = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '203.0.113.99' },
      body: { username: 'admin', password: 'wrong-password-attempt' },
    });
    assert.equal(spoofBlocked.status, 429, 'Spoofed X-Forwarded-For must NOT bypass login rate limit');
  } finally {
    mockOidc.close();
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 10. Proxmox VE (PVE) Multi-Host Management, Core VM Lock, Snapshots & VNC CSWSH Security
// =============================================================================
function rawWsUpgrade(port, wsPath, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => {
      const wsKey = crypto.randomBytes(16).toString('base64');
      const lines = [
        `GET ${wsPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
      ];
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined && v !== null) {
          lines.push(`${k}: ${v}`);
        }
      }
      lines.push('', '');
      sock.write(lines.join('\r\n'));
    });

    let buf = Buffer.alloc(0);
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ statusCode: 0, headerText: buf.toString('latin1'), trailing: Buffer.alloc(0), timedOut: true });
    }, 3000);

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const sep = buf.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const headerText = buf.subarray(0, sep).toString('latin1');
      const trailing = buf.subarray(sep + 4);
      const statusMatch = headerText.match(/^HTTP\/1\.[01]\s+(\d{3})/);
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
      if (statusCode === 101 && trailing.length === 0) {
        // Wait briefly for initial RFB binary frame
        setTimeout(() => {
          const finalTrailing = buf.subarray(sep + 4);
          finish({ statusCode, headerText, trailing: finalTrailing });
        }, 120);
      } else {
        finish({ statusCode, headerText, trailing });
      }
    });

    sock.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

test('测试 10：PVE 虚拟机管理、核心保护锁、多主机配置与 VNC CSWSH 安全测试', async () => {
  const dataDirDemo = makeTempDir('homenet-pve-demo-');
  const dataDirLive = makeTempDir('homenet-pve-live-');
  const pveSecretToken = 'root@pam!homenet=super-secret-pve-token-never-leak';
  const host2Secret = 'ops@pve!hub=secret-token-value-999';

  const demoApp = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDirDemo,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'PveTestPassword#123',
    PVE_URL: 'https://10.0.0.10:8006',
    PVE_API_TOKEN: pveSecretToken,
    PVE_TLS_INSECURE: 'true',
    PVE_PUBLIC_URL: 'https://pve.example.com',
    PVE_PROTECTED_VMIDS: '101',
    PVE_VM_IP_HINTS: '100=10.0.0.1,101=10.0.0.11',
    ENABLE_SCHEDULER: 'false',
  });

  // Mock Live PVE server (HTTP + RFC 6455 WebSocket vncwebsocket)
  let mockPveCanPower = true;
  const mockPve = http.createServer((req, res) => {
    const authHdr = String(req.headers.authorization || '');
    if (authHdr !== `PVEAPIToken=${host2Secret}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Invalid PVE API token' }));
      return;
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    const json = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };

    if (u.pathname === '/api2/json/version') {
      return json({ version: '8.3.2', release: '8.3', repoid: 'live1234' });
    }
    if (u.pathname === '/api2/json/access/permissions') {
      return json({
        '/': {
          'Sys.Audit': 1,
          'VM.Audit': 1,
          ...(mockPveCanPower ? { 'VM.PowerMgmt': 1 } : {}),
          'VM.Snapshot': 1,
          'VM.Console': 1,
        },
      });
    }
    if (u.pathname === '/api2/json/nodes') {
      return json([{ node: 'pve-lab', status: 'online', cpu: 0.22, maxcpu: 8, mem: 9200000000, maxmem: 10000000000, uptime: 86400 }]);
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/status') {
      return json({
        cpu: 0.22,
        cpuinfo: { cpus: 8, model: 'Mock Xeon' },
        memory: { used: 9200000000, total: 10000000000 }, // 92% high water mark!
        rootfs: { used: 20000000000, total: 100000000000 },
        uptime: 86400,
        loadavg: ['0.40', '0.35', '0.30'],
        pveversion: 'pve-manager/8.3.2/mock',
      });
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/qemu') {
      return json([{ vmid: 105, name: 'live-app', status: 'running', cpus: 2, cpu: 0.1, mem: 1073741824, maxmem: 2147483648, maxdisk: 34359738368, uptime: 3600 }]);
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/lxc') {
      return json([]);
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/storage') {
      return json([{ storage: 'local-lvm', type: 'lvmthin', content: 'images', active: 1, enabled: 1, used: 1000, total: 10000, avail: 9000 }]);
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/tasks') {
      return json([]);
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/rrddata') {
      return json([{ time: Math.floor(Date.now() / 1000), cpu: 0.22, memused: 9200000000, memtotal: 10000000000, netin: 125000, netout: 62500, loadavg: 0.4 }]);
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/qemu/105/status/current') {
      return json({ vmid: 105, name: 'live-app', status: 'running', cpus: 2, cpu: 0.1, mem: 1073741824, maxmem: 2147483648, uptime: 3600 });
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/qemu/105/vncproxy' && req.method === 'POST') {
      return json({ port: 5901, ticket: 'PVEVNC:live-ticket-abc', upid: 'UPID:pve-lab:001:vncproxy' });
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not found' }));
  });

  mockPve.on('upgrade', (req, socket) => {
    const authHdr = String(req.headers.authorization || '');
    const key = String(req.headers['sec-websocket-key'] || '');
    if (authHdr !== `PVEAPIToken=${host2Secret}` || !key || !req.url.includes('vncwebsocket')) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n')
    );
    const payload = Buffer.from('RFB 003.008\n', 'ascii');
    socket.write(Buffer.concat([Buffer.from([0x82, payload.length]), payload]));
  });

  await new Promise((resolve) => mockPve.listen(0, '127.0.0.1', resolve));
  const mockPveUrl = `http://127.0.0.1:${mockPve.address().port}`;

  const liveApp = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDirLive,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'PveLivePassword#123',
    ENABLE_SCHEDULER: 'false',
  });

  const { port: demoPort } = await demoApp.start();
  const { port: livePort } = await liveApp.start();
  const demoBase = `http://127.0.0.1:${demoPort}`;
  const liveBase = `http://127.0.0.1:${livePort}`;

  try {
    // 10.1 Verify NODE_TLS_REJECT_UNAUTHORIZED is NEVER mutated globally
    assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined, 'Must never set global NODE_TLS_REJECT_UNAUTHORIZED');

    // 10.2 Healthz & CSP WebSocket allowance & 401 gate
    const health = await reqJson(demoBase, '/healthz');
    assert.equal(health.status, 200);
    assert.equal(health.json.integrations.pve, 'demo');

    const htmlRes = await reqJson(demoBase, '/');
    assert.ok((htmlRes.headers.get('content-security-policy') || '').includes("connect-src 'self' ws: wss:"));

    assert.equal((await reqJson(demoBase, '/api/pve/overview')).status, 401);
    assert.equal((await reqJson(demoBase, '/api/pve/hosts')).status, 401);

    const login = await reqJson(demoBase, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'PveTestPassword#123' },
    });
    assert.equal(login.status, 200);
    const cookie = `homenet_session=${login.cookies.homenet_session}`;

    // 10.3 Demo PVE Overview & Unified Overview Alerts (zero token leakage)
    const pveOv = await reqJson(demoBase, '/api/pve/overview', { cookie });
    assert.equal(pveOv.status, 200);
    assert.equal(pveOv.json.mode, 'demo');
    assert.equal(pveOv.json.summary.nodesTotal, 1);
    assert.equal(pveOv.json.summary.vmsTotal, 3);
    assert.equal(pveOv.json.summary.lxcTotal, 1);
    assert.equal(pveOv.json.summary.storageOffline, 1);
    assert.ok(pveOv.json.summary.tasksFailed >= 1);
    assert.equal(pveOv.json.rrd.length, 24);
    assert.equal(pveOv.json.capabilities.canPower, true);
    assert.equal(pveOv.json.capabilities.canSnapshot, true);
    assert.equal(pveOv.json.capabilities.canConsole, true);
    assert.ok(!pveOv.text.includes(pveSecretToken), 'PVE overview must NEVER leak PVE_API_TOKEN');
    assert.ok(!pveOv.text.includes('super-secret-pve-token-never-leak'), 'PVE overview must NEVER leak token secret');

    const vm101 = pveOv.json.vms.find((v) => v.vmid === 101);
    assert.ok(vm101 && vm101.protected === true, 'VM 101 must be marked protected');
    assert.equal(vm101.ipHint, '10.0.0.11');

    const unifiedOv = await reqJson(demoBase, '/api/overview', { cookie });
    assert.equal(unifiedOv.status, 200);
    assert.equal(unifiedOv.json.pveSummary.vmsTotal, 3);
    assert.ok(
      unifiedOv.json.alerts.some((a) => a.module === 'pve' && a.title.includes('pbs-offsite')),
      'Unified overview alerts must include offline PVE storage pool'
    );
    assert.ok(
      unifiedOv.json.alerts.some((a) => a.module === 'pve' && a.title.includes('vzdump')),
      'Unified overview alerts must include failed PVE task'
    );

    // 10.4 Guest Detail (VM 103: PCI passthrough + initial snapshot + zero token leakage)
    const detail103 = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/detail', { cookie });
    assert.equal(detail103.status, 200);
    assert.equal(detail103.json.pciDevices.length, 2);
    assert.equal(detail103.json.onboot, true);
    assert.ok(detail103.json.snapshots.some((s) => s.name === 'pre-upgrade'));
    assert.ok(!detail103.text.includes(pveSecretToken));

    // 10.5 Protected VM Lock Enforcement (403 protected_vm_locked -> 200 with exact confirmVmName)
    const lock1 = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/101/power', {
      method: 'POST',
      cookie,
      body: { action: 'shutdown' },
    });
    assert.equal(lock1.status, 403);
    assert.equal(lock1.json.error, 'protected_vm_locked');

    const lockWrongName = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/101/power', {
      method: 'POST',
      cookie,
      body: { action: 'shutdown', forceProtected: true, confirmVmName: 'wrong-name' },
    });
    assert.equal(lockWrongName.status, 403);
    assert.equal(lockWrongName.json.error, 'protected_vm_locked');

    const unlockShutdown = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/101/power', {
      method: 'POST',
      cookie,
      body: { action: 'shutdown', forceProtected: true, confirmVmName: 'core-services' },
    });
    assert.equal(unlockShutdown.status, 200);
    assert.equal(unlockShutdown.json.ok, true);
    assert.ok(unlockShutdown.json.upid);

    const startBack = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/101/power', {
      method: 'POST',
      cookie,
      body: { action: 'start' },
    });
    assert.equal(startBack.status, 200);

    // 10.6 Strict Input Validation (400 for invalid vmid / snapname / action / type)
    assert.equal((await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/99/detail', { cookie })).status, 400);
    assert.equal((await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/abc/detail', { cookie })).status, 400);
    assert.equal((await reqJson(demoBase, '/api/pve/nodes/pve-demo/openvz/103/detail', { cookie })).status, 400);
    assert.equal(
      (await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/power', {
        method: 'POST',
        cookie,
        body: { action: 'destroy' },
      })).status,
      400
    );
    assert.equal(
      (await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/snapshots', {
        method: 'POST',
        cookie,
        body: { snapname: '9invalid-snap' },
      })).status,
      400
    );

    // 10.7 Snapshot Full Lifecycle (Create -> Protected Rollback Lock -> Rollback -> Delete)
    const snapCreate = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/snapshots', {
      method: 'POST',
      cookie,
      body: { snapname: 'snap_e2e_01', description: 'Before E2E check' },
    });
    assert.equal(snapCreate.status, 201);
    assert.equal(snapCreate.json.ok, true);

    const protectedRollbackBlocked = await reqJson(
      demoBase,
      '/api/pve/nodes/pve-demo/qemu/101/snapshots/baseline-clean/rollback',
      { method: 'POST', cookie, body: {} }
    );
    assert.equal(protectedRollbackBlocked.status, 403);
    assert.equal(protectedRollbackBlocked.json.error, 'protected_vm_locked');

    const snapRollback = await reqJson(
      demoBase,
      '/api/pve/nodes/pve-demo/qemu/103/snapshots/snap_e2e_01/rollback',
      { method: 'POST', cookie, body: {} }
    );
    assert.equal(snapRollback.status, 200);
    assert.equal(snapRollback.json.ok, true);

    const snapDelete = await reqJson(
      demoBase,
      '/api/pve/nodes/pve-demo/qemu/103/snapshots/snap_e2e_01',
      { method: 'DELETE', cookie }
    );
    assert.equal(snapDelete.status, 200);
    const detailAfterDel = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/detail', { cookie });
    assert.ok(!detailAfterDel.json.snapshots.some((s) => s.name === 'snap_e2e_01'));

    // 10.8 VNC Session & WebSocket CSWSH / Cookie / Single-Use Replay Protection
    const vncRes = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/vnc-session', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(vncRes.status, 200);
    assert.ok(vncRes.json.wsPath.startsWith('/api/pve/vnc-ws/'));
    assert.ok(!vncRes.text.includes(pveSecretToken), 'vnc-session must NEVER leak PVE_API_TOKEN');
    assert.ok(!vncRes.text.includes('https://10.0.0.10:8006'), 'vnc-session must NEVER leak internal PVE_URL');
    assert.ok(!vncRes.text.includes('PVEVNC:'), 'vnc-session must NEVER leak raw vncTicket');

    // Cross-origin Origin -> 403
    const wsBadOrigin = await rawWsUpgrade(demoPort, vncRes.json.wsPath, {
      Origin: 'https://evil-attacker.example',
      Cookie: cookie,
    });
    assert.equal(wsBadOrigin.statusCode, 403, 'Cross-origin WebSocket upgrade must be rejected with 403');

    // Missing Origin -> 403
    const wsNoOrigin = await rawWsUpgrade(demoPort, vncRes.json.wsPath, {
      Cookie: cookie,
    });
    assert.equal(wsNoOrigin.statusCode, 403, 'Missing Origin WebSocket upgrade must be rejected with 403');

    // Missing Cookie -> 401
    const wsNoCookie = await rawWsUpgrade(demoPort, vncRes.json.wsPath, {
      Origin: demoBase,
    });
    assert.equal(wsNoCookie.statusCode, 401, 'WebSocket upgrade without homenet_session cookie must be rejected with 401');

    // Valid same-origin + valid session cookie -> 101 + RFB handshake
    const wsValid = await rawWsUpgrade(demoPort, vncRes.json.wsPath, {
      Origin: demoBase,
      Cookie: cookie,
    });
    assert.equal(wsValid.statusCode, 101, 'Valid WebSocket upgrade must return 101');
    assert.ok(wsValid.trailing.toString('latin1').includes('RFB 003.008'), 'Demo VNC must send RFB greeting frame');

    // Single-use token replay -> 401
    const wsReplay = await rawWsUpgrade(demoPort, vncRes.json.wsPath, {
      Origin: demoBase,
      Cookie: cookie,
    });
    assert.equal(wsReplay.statusCode, 401, 'Replaying single-use VNC token must return 401');

    // 10.9 Multi-Host PVE CRUD (file:// rejected 400, token masked, PATCH empty preserves secret, DELETE + audit)
    const badHostUrl = await reqJson(demoBase, '/api/pve/hosts', {
      method: 'POST',
      cookie,
      body: { name: 'BadHost', url: 'file:///etc/passwd', apiToken: host2Secret },
    });
    assert.equal(badHostUrl.status, 400, 'file:// PVE URL must be rejected with 400');

    const createHost = await reqJson(demoBase, '/api/pve/hosts', {
      method: 'POST',
      cookie,
      body: {
        name: 'Lab PVE-2',
        url: 'https://10.0.0.22:8006',
        apiToken: host2Secret,
        tlsInsecure: true,
        publicUrl: 'https://pve2.example.com',
        protectedVmids: [100, 101],
        vmIpHints: { '100': '10.0.0.2' },
        enabled: true,
      },
    });
    assert.equal(createHost.status, 201);
    const createdHostId = createHost.json.host.id;
    assert.equal(createHost.json.host.hasToken, true);
    assert.equal(createHost.json.host.tokenMasked, 'ops@pve!hub=****');
    assert.equal(createHost.json.host.apiToken, undefined);
    assert.ok(!createHost.text.includes('secret-token-value-999'), 'Create host response must NEVER leak raw token secret');

    const listHosts = await reqJson(demoBase, '/api/pve/hosts', { cookie });
    assert.equal(listHosts.status, 200);
    assert.ok(listHosts.json.hosts.some((h) => h.id === createdHostId));
    assert.ok(!listHosts.text.includes('secret-token-value-999'), 'List hosts must NEVER leak raw token secret');

    // PATCH with empty apiToken must preserve original secret
    const patchHost = await reqJson(demoBase, `/api/pve/hosts/${createdHostId}`, {
      method: 'PATCH',
      cookie,
      body: { name: 'Lab PVE-2 Updated', apiToken: '' },
    });
    assert.equal(patchHost.status, 200);
    assert.equal(patchHost.json.host.name, 'Lab PVE-2 Updated');
    assert.equal(patchHost.json.host.hasToken, true);
    assert.equal(demoApp.db.getPveHostWithSecret(createdHostId).apiToken, host2Secret, 'Empty apiToken in PATCH must NOT wipe saved secret');

    const delHost = await reqJson(demoBase, `/api/pve/hosts/${createdHostId}`, {
      method: 'DELETE',
      cookie,
    });
    assert.equal(delHost.status, 200);
    const listAfterDel = await reqJson(demoBase, '/api/pve/hosts', { cookie });
    assert.ok(!listAfterDel.json.hosts.some((h) => h.id === createdHostId));

    const pveAudits = await reqJson(demoBase, '/api/audit-logs?limit=30&module=pve', { cookie });
    assert.equal(pveAudits.status, 200);
    const auditActions = new Set(pveAudits.json.logs.map((l) => l.action));
    assert.ok(auditActions.has('create_host'));
    assert.ok(auditActions.has('update_host'));
    assert.ok(auditActions.has('delete_host'));
    assert.ok(auditActions.has('pve_power_shutdown'));
    assert.ok(auditActions.has('pve_snapshot_create'));
    assert.ok(auditActions.has('pve_vnc_open'));
    assert.ok(!pveAudits.text.includes('secret-token-value-999'), 'PVE audit logs must NEVER leak token secret');

    // 10.10 Live Mode Multi-Host: Test Connection, High-Water Alert (92% RAM), Permission Denied, Live VNC Proxy Relay
    const liveLogin = await reqJson(liveBase, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'PveLivePassword#123' },
    });
    assert.equal(liveLogin.status, 200);
    const liveCookie = `homenet_session=${liveLogin.cookies.homenet_session}`;

    const testConn = await reqJson(liveBase, '/api/pve/hosts/test', {
      method: 'POST',
      cookie: liveCookie,
      body: { url: mockPveUrl, apiToken: host2Secret, tlsInsecure: false },
    });
    assert.equal(testConn.status, 200);
    assert.equal(testConn.json.ok, true);
    assert.equal(testConn.json.version.version, '8.3.2');
    assert.equal(testConn.json.capabilities.canPower, true);

    const addLiveHost = await reqJson(liveBase, '/api/pve/hosts', {
      method: 'POST',
      cookie: liveCookie,
      body: { name: 'Live Mock PVE', url: mockPveUrl, apiToken: host2Secret, enabled: true },
    });
    assert.equal(addLiveHost.status, 201);
    const liveHostId = addLiveHost.json.host.id;

    const liveOv = await reqJson(liveBase, '/api/overview', { cookie: liveCookie });
    assert.equal(liveOv.status, 200);
    assert.equal(liveOv.json.pveSummary.status, 'connected');
    assert.equal(liveOv.json.pveSummary.memPct, 92);
    assert.ok(
      liveOv.json.alerts.some((a) => a.module === 'pve' && a.title.includes('内存高水位')),
      'PVE node >=90% memory must appear in unified overview alerts'
    );

    // Missing VM.PowerMgmt -> 403 pve_permission_denied
    mockPveCanPower = false;
    const permDenied = await reqJson(liveBase, '/api/pve/nodes/pve-lab/qemu/105/power', {
      method: 'POST',
      cookie: liveCookie,
      body: { action: 'reboot', hostId: liveHostId },
    });
    assert.equal(permDenied.status, 403);
    assert.equal(permDenied.json.error, 'pve_permission_denied');
    assert.equal(permDenied.json.missingPrivilege, 'VM.PowerMgmt');

    // Live VNC Proxy end-to-end RFC 6455 upstream relay
    const liveVnc = await reqJson(liveBase, '/api/pve/nodes/pve-lab/qemu/105/vnc-session', {
      method: 'POST',
      cookie: liveCookie,
      body: { hostId: liveHostId },
    });
    assert.equal(liveVnc.status, 200);
    assert.equal(liveVnc.json.isDemo, false);
    assert.ok(!liveVnc.text.includes('secret-token-value-999'));
    const liveWs = await rawWsUpgrade(livePort, liveVnc.json.wsPath, {
      Origin: liveBase,
      Cookie: liveCookie,
    });
    assert.equal(liveWs.statusCode, 101, 'Live VNC proxy must complete 101 upgrade with upstream PVE');
    assert.ok(liveWs.trailing.toString('latin1').includes('RFB 003.008'), 'Live VNC proxy must relay upstream RFB frame');
    assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
  } finally {
    mockPve.close();
    await demoApp.stop();
    await liveApp.stop();
    fs.rmSync(dataDirDemo, { recursive: true, force: true });
    fs.rmSync(dataDirLive, { recursive: true, force: true });
  }
});

// =============================================================================
// 11. PVE Full Control Plane: RRD, Guest Config/Resize/Clone/Destroy, Storage,
//     Backup/Restore/Jobs, Host Maintenance, Task Logs & TermProxy WS Security
// =============================================================================
function buildTestMaskedWsFrame(text, opcode = 0x02) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else {
    header = Buffer.alloc(8);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, masked]);
}

function rawWsInteractive(port, wsPath, extraHeaders = {}, sendAfterUpgrade = null) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => {
      const wsKey = crypto.randomBytes(16).toString('base64');
      const lines = [
        `GET ${wsPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
      ];
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined && v !== null) {
          lines.push(`${k}: ${v}`);
        }
      }
      lines.push('', '');
      sock.write(lines.join('\r\n'));
    });

    let buf = Buffer.alloc(0);
    let settled = false;
    let upgraded = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => {
      const sep = buf.indexOf('\r\n\r\n');
      const headerText = sep >= 0 ? buf.subarray(0, sep).toString('latin1') : buf.toString('latin1');
      const trailing = sep >= 0 ? buf.subarray(sep + 4) : Buffer.alloc(0);
      const m = headerText.match(/^HTTP\/1\.[01]\s+(\d{3})/);
      finish({ statusCode: m ? Number(m[1]) : 0, headerText, trailing });
    }, 3000);

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const sep = buf.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const headerText = buf.subarray(0, sep).toString('latin1');
      const statusMatch = headerText.match(/^HTTP\/1\.[01]\s+(\d{3})/);
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
      if (statusCode !== 101) {
        finish({ statusCode, headerText, trailing: buf.subarray(sep + 4) });
        return;
      }
      if (!upgraded) {
        upgraded = true;
        if (sendAfterUpgrade) {
          setTimeout(() => {
            if (!sock.destroyed) sock.write(sendAfterUpgrade);
          }, 50);
        }
        setTimeout(() => {
          finish({ statusCode, headerText, trailing: buf.subarray(sep + 4) });
        }, sendAfterUpgrade ? 260 : 160);
      }
    });

    sock.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

test('测试 11：PVE 全功能控制面（多周期 RRD、配置/扩容/克隆/销毁、存储、备份、主机运维与安全 Web 终端）', async () => {
  const dataDirDemo = makeTempDir('homenet-pve-full-demo-');
  const dataDirLive = makeTempDir('homenet-pve-full-live-');
  const liveToken = 'ops@pve!ctrl=live-secret-ctrl-token-777';
  const smbSecret = 'SuperSecretSmbPass#999';
  let liveTermAuthReceived = '';

  const demoApp = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDirDemo,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'PveFullPassword#123',
    ADMIN_TOKEN: 'pve-full-static-token-111',
    PVE_PROTECTED_VMIDS: '101',
    ENABLE_SCHEDULER: 'false',
  });

  // Mock Live PVE server for termproxy + RRD + system checks
  const mockLivePve = http.createServer((req, res) => {
    if (String(req.headers.authorization || '') !== `PVEAPIToken=${liveToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Unauthorized' }));
      return;
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    const json = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };

    if (u.pathname === '/api2/json/version') {
      return json({ version: '9.0.1', release: '9.0', repoid: 'live9001' });
    }
    if (u.pathname === '/api2/json/access/permissions') {
      return json({
        '/': {
          'Sys.Audit': 1,
          'Sys.Modify': 1,
          'Sys.Console': 1,
          'VM.Audit': 1,
          'VM.PowerMgmt': 1,
          'VM.Snapshot': 1,
          'VM.Console': 1,
          'VM.Config.CPU': 1,
          'VM.Config.Memory': 1,
          'VM.Config.Disk': 1,
          'VM.Config.Options': 1,
          'VM.Backup': 1,
          'VM.Allocate': 1,
          'VM.Clone': 1,
          'Datastore.Allocate': 1,
          'Datastore.AllocateSpace': 1,
        },
      });
    }
    if (u.pathname === '/api2/json/nodes') {
      return json([{ node: 'pve-lab', status: 'online', cpu: 0.15, maxcpu: 8, mem: 4e9, maxmem: 16e9, uptime: 50000 }]);
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/termproxy' && req.method === 'POST') {
      return json({
        port: 5902,
        ticket: 'PVETERM:live-term-secret-xyz',
        user: 'root@pam',
        upid: 'UPID:pve-lab:00009999:00112233:67000000:termproxy::root@pam:',
      });
    }
    if (u.pathname === '/api2/json/nodes/pve-lab/qemu/105/rrddata') {
      return json([
        {
          time: Math.floor(Date.now() / 1000) - 60,
          cpu: 0.25,
          mem: 1073741824,
          maxmem: 2147483648,
          netin: 1250000,
          netout: 625000,
          diskread: 2097152,
          diskwrite: 1048576,
        },
      ]);
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not found' }));
  });

  mockLivePve.on('upgrade', (req, socket) => {
    const authHdr = String(req.headers.authorization || '');
    const key = String(req.headers['sec-websocket-key'] || '');
    if (
      authHdr !== `PVEAPIToken=${liveToken}` ||
      !key ||
      !req.url.includes('/api2/json/nodes/pve-lab/vncwebsocket')
    ) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n')
    );

    socket.once('data', (chunk) => {
      // Unmask the first RFC 6455 client frame sent by our proxy: "<termUser>:<ticket>\n"
      if (chunk.length >= 6 && (chunk[1] & 0x80) !== 0) {
        const len = chunk[1] & 0x7f;
        const mask = chunk.subarray(2, 6);
        const raw = Buffer.alloc(len);
        for (let i = 0; i < len; i++) {
          raw[i] = chunk[6 + i] ^ mask[i & 3];
        }
        liveTermAuthReceived = raw.toString('utf8');
      }
      // Reply with PVE's 2-byte "OK" auth ack frame followed by actual shell prompt frame
      const okFrame = Buffer.from([0x82, 0x02, 0x4f, 0x4b]);
      const promptBuf = Buffer.from('root@pve-lab:~# ', 'utf8');
      const promptFrame = Buffer.concat([Buffer.from([0x82, promptBuf.length]), promptBuf]);
      socket.write(Buffer.concat([okFrame, promptFrame]));
    });
  });

  await new Promise((resolve) => mockLivePve.listen(0, '127.0.0.1', resolve));
  const mockLivePveUrl = `http://127.0.0.1:${mockLivePve.address().port}`;

  const liveApp = createApp({
    skipDotEnv: true,
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: dataDirLive,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'PveFullLivePassword#123',
    ENABLE_SCHEDULER: 'false',
  });

  const { port: demoPort } = await demoApp.start();
  const { port: livePort } = await liveApp.start();
  const demoBase = `http://127.0.0.1:${demoPort}`;
  const liveBase = `http://127.0.0.1:${livePort}`;

  try {
    const login = await reqJson(demoBase, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'PveFullPassword#123' },
    });
    assert.equal(login.status, 200);
    const cookie = `homenet_session=${login.cookies.homenet_session}`;

    // 11.0 Expanded capabilities in Demo overview
    const ov = await reqJson(demoBase, '/api/pve/overview', { cookie });
    assert.equal(ov.status, 200);
    for (const cap of [
      'canAudit',
      'canPower',
      'canSnapshot',
      'canConsole',
      'canConfig',
      'canBackup',
      'canStorage',
      'canSysModify',
      'canSysConsole',
      'canAllocate',
    ]) {
      assert.equal(ov.json.capabilities[cap], true, `Demo capabilities.${cap} must be true`);
    }

    // 11.1 Node & Guest RRD across timeframes (hour, day, week, month) + invalid timeframe 400
    for (const tf of ['hour', 'day', 'week', 'month']) {
      const nodeRrd = await reqJson(demoBase, `/api/pve/nodes/pve-demo/rrd?timeframe=${tf}`, { cookie });
      assert.equal(nodeRrd.status, 200);
      assert.equal(nodeRrd.json.timeframe, tf);
      assert.ok(Array.isArray(nodeRrd.json.points) && nodeRrd.json.points.length >= 24);
      assert.ok(typeof nodeRrd.json.points[0].label === 'string' && nodeRrd.json.points[0].label.length >= 5);

      const guestRrd = await reqJson(demoBase, `/api/pve/nodes/pve-demo/qemu/103/rrd?timeframe=${tf}`, { cookie });
      assert.equal(guestRrd.status, 200);
      assert.equal(guestRrd.json.timeframe, tf);
      assert.equal(guestRrd.json.vmid, 103);
      assert.ok(typeof guestRrd.json.points[0].diskReadMbps === 'number');
      assert.ok(typeof guestRrd.json.points[0].diskWriteMbps === 'number');
    }
    assert.equal((await reqJson(demoBase, '/api/pve/nodes/pve-demo/rrd?timeframe=century', { cookie })).status, 400);

    // 11.2 Guest Config PATCH, Disk Resize, NextID + Clone, Destroy safety locks
    const cfgPatch = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/config', {
      method: 'PATCH',
      cookie,
      body: {
        cores: 6,
        sockets: 1,
        memory: 12288,
        onboot: false,
        description: 'Updated NAS description',
        tags: 'storage;pci;verified',
        cdrom: 'local:iso/debian-12.7.0-amd64-netinst.iso',
        net0Bridge: 'vmbr1',
        net0Disconnect: true,
        net0Tag: 20,
      },
    });
    assert.equal(cfgPatch.status, 200);
    assert.equal(cfgPatch.json.ok, true);
    assert.ok(cfgPatch.json.updatedFields.includes('cores'));
    assert.ok(cfgPatch.json.updatedFields.includes('ide2'));
    assert.ok(cfgPatch.json.updatedFields.includes('net0'));

    const detailAfterCfg = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/detail', { cookie });
    assert.equal(detailAfterCfg.json.cores, 6);
    assert.equal(detailAfterCfg.json.memoryMb, 12288);
    assert.equal(detailAfterCfg.json.onboot, false);
    assert.equal(detailAfterCfg.json.tags, 'storage;pci;verified');
    assert.ok(detailAfterCfg.json.disks.some((d) => d.key === 'ide2' && d.volume.includes('debian-12.7.0')));
    assert.equal(detailAfterCfg.json.networks[0].bridge, 'vmbr1');
    assert.equal(detailAfterCfg.json.networks[0].tag, '20');
    assert.equal(detailAfterCfg.json.networks[0].linkDown, true);

    // Eject CDROM with 'none' & reject bad ISO
    assert.equal(
      (await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/config', {
        method: 'PATCH',
        cookie,
        body: { cdrom: 'none' },
      })).status,
      200
    );
    assert.equal(
      (await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/config', {
        method: 'PATCH',
        cookie,
        body: { cdrom: 'local:iso/../../etc/passwd' },
      })).status,
      400
    );

    // Disk resize: +10G succeeds, -5G & +0G rejected 400
    const badShrink = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/resize', {
      method: 'POST',
      cookie,
      body: { disk: 'scsi0', size: '-5G' },
    });
    assert.equal(badShrink.status, 400, 'Disk shrink must be rejected with 400');

    const badZero = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/resize', {
      method: 'POST',
      cookie,
      body: { disk: 'scsi0', size: '+0G' },
    });
    assert.equal(badZero.status, 400);

    const resizeOk = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/resize', {
      method: 'POST',
      cookie,
      body: { disk: 'scsi0', size: '+10G' },
    });
    assert.equal(resizeOk.status, 200);
    assert.equal(resizeOk.json.size, '+10G');
    const detailAfterResize = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/detail', { cookie });
    assert.equal(detailAfterResize.json.disks.find((d) => d.key === 'scsi0').size, '74G');

    // NextID & Clone (auto-assign newid)
    const nextIdRes = await reqJson(demoBase, '/api/pve/cluster/nextid', { cookie });
    assert.equal(nextIdRes.status, 200);
    assert.ok(nextIdRes.json.nextid >= 202);

    const cloneRes = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103/clone', {
      method: 'POST',
      cookie,
      body: { name: 'nas-clone-e2e', full: true, storage: 'local-lvm' },
    });
    assert.equal(cloneRes.status, 200);
    assert.equal(cloneRes.json.newid, nextIdRes.json.nextid);
    assert.equal(cloneRes.json.name, 'nas-clone-e2e');
    const clonedVmid = cloneRes.json.newid;

    // Destroy checks:
    // 1. Protected VM 101 -> 403 protected_vm_locked
    const destroyProtected = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/101', {
      method: 'DELETE',
      cookie,
      body: { confirmVmName: 'core-services' },
    });
    assert.equal(destroyProtected.status, 403);
    assert.equal(destroyProtected.json.error, 'protected_vm_locked');

    // 2. Running unprotected VM 103 with exact confirmVmName -> 409 must stop first
    const destroyRunning = await reqJson(demoBase, '/api/pve/nodes/pve-demo/qemu/103', {
      method: 'DELETE',
      cookie,
      body: { confirmVmName: 'nas-storage' },
    });
    assert.equal(destroyRunning.status, 409);

    // 3. Stopped unprotected clone without matching confirmVmName -> 400
    const destroyWrongName = await reqJson(demoBase, `/api/pve/nodes/pve-demo/qemu/${clonedVmid}`, {
      method: 'DELETE',
      cookie,
      body: { confirmVmName: 'wrong-clone-name' },
    });
    assert.equal(destroyWrongName.status, 400);

    // 4. Stopped unprotected clone with exact confirmVmName -> 200
    const destroyOk = await reqJson(demoBase, `/api/pve/nodes/pve-demo/qemu/${clonedVmid}`, {
      method: 'DELETE',
      cookie,
      body: { confirmVmName: 'nas-clone-e2e' },
    });
    assert.equal(destroyOk.status, 200);
    assert.equal(destroyOk.json.ok, true);
    assert.equal(
      (await reqJson(demoBase, `/api/pve/nodes/pve-demo/qemu/${clonedVmid}/detail`, { cookie })).status,
      404
    );

    // 11.3 Storage CRUD, Built-in Protection, Scan, Content Browser & Download-URL
    const stCfg0 = await reqJson(demoBase, '/api/pve/storages/config', { cookie });
    assert.equal(stCfg0.status, 200);
    assert.ok(stCfg0.json.storages.some((s) => s.storage === 'local' && s.builtin === true));

    // Reject invalid storage type
    assert.equal(
      (await reqJson(demoBase, '/api/pve/storages', {
        method: 'POST',
        cookie,
        body: { storage: 'bad-st', type: 'cephfs', content: 'backup' },
      })).status,
      400
    );

    // Create CIFS storage with password -> verify zero password leakage anywhere
    const createCifs = await reqJson(demoBase, '/api/pve/storages', {
      method: 'POST',
      cookie,
      body: {
        storage: 'nas-smb',
        type: 'cifs',
        content: 'backup,iso',
        server: '10.0.0.55',
        share: 'backups',
        username: 'smbuser',
        password: smbSecret,
        smbversion: '3.0',
      },
    });
    assert.equal(createCifs.status, 201);
    assert.ok(!createCifs.text.includes(smbSecret), 'Create storage response must NEVER leak SMB password');

    const createNfs = await reqJson(demoBase, '/api/pve/storages', {
      method: 'POST',
      cookie,
      body: {
        storage: 'nas-nfs',
        type: 'nfs',
        content: 'backup',
        server: '10.0.0.56',
        export: '/volume1/pve-backups',
      },
    });
    assert.equal(createNfs.status, 201);

    const stCfg1 = await reqJson(demoBase, '/api/pve/storages/config', { cookie });
    assert.ok(stCfg1.json.storages.some((s) => s.storage === 'nas-smb' && s.type === 'cifs'));
    assert.ok(!stCfg1.text.includes(smbSecret), 'Storage config list must NEVER leak SMB password');

    // Update storage & block built-in delete
    assert.equal(
      (await reqJson(demoBase, '/api/pve/storages/nas-smb', {
        method: 'PATCH',
        cookie,
        body: { content: 'backup', disable: true },
      })).status,
      200
    );
    assert.equal(
      (await reqJson(demoBase, '/api/pve/storages/local', { method: 'DELETE', cookie })).status,
      400,
      'Deleting built-in local storage must be blocked with 400'
    );
    assert.equal(
      (await reqJson(demoBase, '/api/pve/storages/local-lvm', { method: 'DELETE', cookie })).status,
      400,
      'Deleting built-in local-lvm storage must be blocked with 400'
    );
    assert.equal(
      (await reqJson(demoBase, '/api/pve/storages/nas-nfs', { method: 'DELETE', cookie })).status,
      200
    );

    // Scan storage shares
    const scanCifs = await reqJson(demoBase, '/api/pve/nodes/pve-demo/scan-storage', {
      method: 'POST',
      cookie,
      body: { type: 'cifs', server: '10.0.0.55', username: 'smbuser', password: smbSecret },
    });
    assert.equal(scanCifs.status, 200);
    assert.ok(scanCifs.json.items.some((i) => i.share === 'backups'));
    assert.ok(!scanCifs.text.includes(smbSecret));

    const scanNfs = await reqJson(demoBase, '/api/pve/nodes/pve-demo/scan-storage', {
      method: 'POST',
      cookie,
      body: { type: 'nfs', server: '10.0.0.56' },
    });
    assert.equal(scanNfs.status, 200);
    assert.ok(scanNfs.json.items.some((i) => i.path === '/volume1/pve-backups'));

    // Storage content list, ISO download-url validation & content delete
    const isoList = await reqJson(demoBase, '/api/pve/nodes/pve-demo/storage/local/content?content=iso', { cookie });
    assert.equal(isoList.status, 200);
    assert.ok(isoList.json.items.length >= 2);

    assert.equal(
      (await reqJson(demoBase, '/api/pve/nodes/pve-demo/storage/local/download-url', {
        method: 'POST',
        cookie,
        body: { url: 'file:///etc/passwd', filename: 'bad.iso', content: 'iso' },
      })).status,
      400
    );
    assert.equal(
      (await reqJson(demoBase, '/api/pve/nodes/pve-demo/storage/local/download-url', {
        method: 'POST',
        cookie,
        body: { url: 'https://releases.example.com/alpine.iso', filename: '../escape.iso', content: 'iso' },
      })).status,
      400
    );

    const dlOk = await reqJson(demoBase, '/api/pve/nodes/pve-demo/storage/local/download-url', {
      method: 'POST',
      cookie,
      body: { url: 'https://releases.example.com/alpine-3.20.iso', filename: 'alpine-3.20.iso', content: 'iso' },
    });
    assert.equal(dlOk.status, 200);
    assert.ok(dlOk.json.upid);

    const encodedVolid = encodeURIComponent('local:iso/alpine-3.20.iso');
    const delContent = await reqJson(
      demoBase,
      `/api/pve/nodes/pve-demo/storage/local/content/${encodedVolid}`,
      { method: 'DELETE', cookie }
    );
    assert.equal(delContent.status, 200);

    // 11.4 Backup (vzdump), Restore (new VMID + protected overwrite lock), Backup Jobs CRUD
    const backupRun = await reqJson(demoBase, '/api/pve/nodes/pve-demo/backup', {
      method: 'POST',
      cookie,
      body: { vmid: 103, storage: 'local', mode: 'snapshot', compress: 'zstd', notesTemplate: 'e2e-backup' },
    });
    assert.equal(backupRun.status, 200);
    assert.ok(backupRun.json.upid);
    assert.ok(backupRun.json.archive.startsWith('local:backup/vzdump-qemu-103-'));

    // Protected overwrite restore must be blocked with 403 protected_vm_locked
    const restoreProtectedBlocked = await reqJson(demoBase, '/api/pve/nodes/pve-demo/backup/restore', {
      method: 'POST',
      cookie,
      body: {
        archive: backupRun.json.archive,
        vmid: 101,
        storage: 'local-lvm',
        force: true,
      },
    });
    assert.equal(restoreProtectedBlocked.status, 403);
    assert.equal(restoreProtectedBlocked.json.error, 'protected_vm_locked');

    // Restore to new auto-assigned VMID succeeds
    const restoreNew = await reqJson(demoBase, '/api/pve/nodes/pve-demo/backup/restore', {
      method: 'POST',
      cookie,
      body: {
        archive: backupRun.json.archive,
        storage: 'local-lvm',
        start: false,
      },
    });
    assert.equal(restoreNew.status, 200);
    assert.equal(restoreNew.json.type, 'qemu');
    assert.ok(restoreNew.json.vmid >= 202);

    // Backup Jobs CRUD
    const jobs0 = await reqJson(demoBase, '/api/pve/backup-jobs', { cookie });
    assert.equal(jobs0.status, 200);
    assert.ok(jobs0.json.jobs.length >= 1);

    const jobCreate = await reqJson(demoBase, '/api/pve/backup-jobs', {
      method: 'POST',
      cookie,
      body: {
        schedule: 'daily',
        storage: 'local',
        all: false,
        vmid: '100,103',
        mode: 'snapshot',
        compress: 'zstd',
        enabled: true,
        keepLast: 7,
      },
    });
    assert.equal(jobCreate.status, 201);
    const jobId = jobCreate.json.id;
    assert.ok(jobId);

    const jobPatch = await reqJson(demoBase, `/api/pve/backup-jobs/${encodeURIComponent(jobId)}`, {
      method: 'PATCH',
      cookie,
      body: { enabled: false, keepLast: 14 },
    });
    assert.equal(jobPatch.status, 200);
    assert.equal(jobPatch.json.job.enabled, false);
    assert.equal(jobPatch.json.job.pruneBackups['keep-last'], 14);

    const jobDel = await reqJson(demoBase, `/api/pve/backup-jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
      cookie,
    });
    assert.equal(jobDel.status, 200);

    // 11.5 Host System (SMART disks, curated services, APT), Service Whitelist, APT Refresh, Task Logs
    const sysRes = await reqJson(demoBase, '/api/pve/nodes/pve-demo/system', { cookie });
    assert.equal(sysRes.status, 200);
    assert.ok(sysRes.json.disks.some((d) => d.health === 'PASSED' && d.wearout === 96));
    assert.equal(sysRes.json.services.length, 6);
    assert.equal(sysRes.json.aptUpdatesCount, 12);
    assert.equal(sysRes.json.aptUpdates.length, 12);

    // Service restart whitelist enforcement
    const badService = await reqJson(demoBase, '/api/pve/nodes/pve-demo/services/systemd-journald/restart', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(badService.status, 400, 'Non-whitelisted service restart must be rejected with 400');

    const okService = await reqJson(demoBase, '/api/pve/nodes/pve-demo/services/pveproxy/restart', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(okService.status, 200);
    assert.ok(okService.json.upid);

    const aptRefresh = await reqJson(demoBase, '/api/pve/nodes/pve-demo/apt/refresh', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(aptRefresh.status, 200);
    assert.ok(aptRefresh.json.upid);

    // Task log streaming & stop
    const taskLog = await reqJson(
      demoBase,
      `/api/pve/nodes/pve-demo/tasks/${encodeURIComponent(okService.json.upid)}/log?start=0&limit=50`,
      { cookie }
    );
    assert.equal(taskLog.status, 200);
    assert.ok(Array.isArray(taskLog.json.lines) && taskLog.json.lines.length >= 3);

    const taskStop = await reqJson(
      demoBase,
      `/api/pve/nodes/pve-demo/tasks/${encodeURIComponent(okService.json.upid)}`,
      { method: 'DELETE', cookie }
    );
    assert.equal(taskStop.status, 200);

    // 11.6 Secure Terminal WebSocket (Demo Mode): Cookie gate, CSWSH 403, Missing Cookie 401,
    //      Cross-Endpoint 401, Interactive Shell Output, Single-Use Replay 401
    const termNoCookie = await reqJson(demoBase, '/api/pve/nodes/pve-demo/term-session', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'pve-full-static-token-111' },
      body: { type: 'node' },
    });
    assert.equal(termNoCookie.status, 403, 'term-session without browser session cookie must return 403');

    const termRes = await reqJson(demoBase, '/api/pve/nodes/pve-demo/term-session', {
      method: 'POST',
      cookie,
      body: { type: 'node' },
    });
    assert.equal(termRes.status, 200);
    assert.ok(termRes.json.wsPath.startsWith('/api/pve/term-ws/'));
    assert.equal(termRes.json.type, 'node');
    assert.ok(!termRes.text.includes('PVETERM:'), 'term-session must NEVER leak termTicket');
    assert.ok(!termRes.text.includes('demo@pam'), 'term-session must NEVER leak termUser');

    // Cross-endpoint misuse: term token on /vnc-ws/ must fail 401 (without consuming? or rejected 401)
    const termToken = termRes.json.wsPath.split('/').pop();
    const wrongEndpoint = await rawWsInteractive(demoPort, `/api/pve/vnc-ws/${termToken}`, {
      Origin: demoBase,
      Cookie: cookie,
    });
    assert.equal(wrongEndpoint.statusCode, 401, 'Term token must be rejected on /vnc-ws/ endpoint');

    // Cross-origin CSWSH -> 403
    const termBadOrigin = await rawWsInteractive(demoPort, termRes.json.wsPath, {
      Origin: 'https://evil-attacker.example',
      Cookie: cookie,
    });
    assert.equal(termBadOrigin.statusCode, 403, 'Cross-origin term WS must return 403');

    // Missing cookie -> 401
    const termMissingCookie = await rawWsInteractive(demoPort, termRes.json.wsPath, {
      Origin: demoBase,
    });
    assert.equal(termMissingCookie.statusCode, 401, 'Term WS without cookie must return 401');

    // Valid handshake -> 101 + demo shell banner + interactive `uname -a` response
    const termValid = await rawWsInteractive(
      demoPort,
      termRes.json.wsPath,
      { Origin: demoBase, Cookie: cookie },
      buildTestMaskedWsFrame('0:9:uname -a\r')
    );
    assert.equal(termValid.statusCode, 101, 'Valid term WS upgrade must return 101');
    const termOut = termValid.trailing.toString('utf8');
    assert.ok(termOut.includes('Welcome to PVE Demo Terminal (pve-demo)'), 'Demo term must send welcome banner');
    assert.ok(termOut.includes('Linux pve-demo 6.8.12-4-pve'), 'Demo term must respond to uname -a');

    // Single-use replay -> 401
    const termReplay = await rawWsInteractive(demoPort, termRes.json.wsPath, {
      Origin: demoBase,
      Cookie: cookie,
    });
    assert.equal(termReplay.statusCode, 401, 'Replaying single-use term token must return 401');

    // Verify audit logs recorded mutations and NEVER leaked SMB password
    const fullAudits = await reqJson(demoBase, '/api/audit-logs?limit=50&module=pve', { cookie });
    assert.equal(fullAudits.status, 200);
    assert.ok(!fullAudits.text.includes(smbSecret), 'Audit logs must NEVER leak SMB password');
    const actions = new Set(fullAudits.json.logs.map((l) => l.action));
    for (const expectedAction of [
      'pve_config_update',
      'pve_disk_resize',
      'pve_guest_clone',
      'pve_guest_destroy',
      'pve_storage_create',
      'pve_storage_delete',
      'pve_backup_run',
      'pve_backup_restore',
      'pve_backup_job_create',
      'pve_service_restart',
      'pve_apt_refresh',
      'pve_term_open',
    ]) {
      assert.ok(actions.has(expectedAction), `Missing audit log for ${expectedAction}`);
    }

    // 11.7 Live Mode: Guest RRD & Server-Side TermProxy Auth Injection + OK Frame Stripping
    const liveLogin = await reqJson(liveBase, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'PveFullLivePassword#123' },
    });
    assert.equal(liveLogin.status, 200);
    const liveCookie = `homenet_session=${liveLogin.cookies.homenet_session}`;

    const addLive = await reqJson(liveBase, '/api/pve/hosts', {
      method: 'POST',
      cookie: liveCookie,
      body: { name: 'Live PVE 9', url: mockLivePveUrl, apiToken: liveToken, enabled: true },
    });
    assert.equal(addLive.status, 201);
    const liveHostId = addLive.json.host.id;

    const liveGuestRrd = await reqJson(
      liveBase,
      `/api/pve/nodes/pve-lab/qemu/105/rrd?timeframe=day&hostId=${encodeURIComponent(liveHostId)}`,
      { cookie: liveCookie }
    );
    assert.equal(liveGuestRrd.status, 200);
    assert.equal(liveGuestRrd.json.points.length, 1);
    assert.equal(liveGuestRrd.json.points[0].cpuPct, 25);
    assert.equal(liveGuestRrd.json.points[0].memPct, 50);
    assert.equal(liveGuestRrd.json.points[0].netInMbps, 10);
    assert.equal(liveGuestRrd.json.points[0].diskReadMbps, 2);
    assert.equal(liveGuestRrd.json.points[0].diskWriteMbps, 1);

    const liveTerm = await reqJson(liveBase, '/api/pve/nodes/pve-lab/term-session', {
      method: 'POST',
      cookie: liveCookie,
      body: { type: 'node', hostId: liveHostId },
    });
    assert.equal(liveTerm.status, 200);
    assert.equal(liveTerm.json.isDemo, false);
    assert.ok(!liveTerm.text.includes('PVETERM:live-term-secret-xyz'), 'Live term-session must NEVER leak ticket');
    assert.ok(!liveTerm.text.includes('root@pam'), 'Live term-session must NEVER leak termUser');
    assert.ok(!liveTerm.text.includes(liveToken), 'Live term-session must NEVER leak apiToken');

    const liveTermWs = await rawWsInteractive(livePort, liveTerm.json.wsPath, {
      Origin: liveBase,
      Cookie: liveCookie,
    });
    assert.equal(liveTermWs.statusCode, 101, 'Live term WS proxy must complete 101 handshake');
    assert.equal(
      liveTermAuthReceived,
      'root@pam:PVETERM:live-term-secret-xyz\n',
      'Proxy must inject masked <user>:<ticket>\\n frame server-side'
    );
    const liveTermOut = liveTermWs.trailing.toString('utf8');
    assert.ok(liveTermOut.includes('root@pve-lab:~# '), 'Proxy must relay shell prompt after stripping OK ack');
    assert.ok(!liveTermOut.includes('OK'), 'Proxy should strip initial 2-byte PVE OK auth ack frame');
    assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
  } finally {
    mockLivePve.close();
    await demoApp.stop();
    await liveApp.stop();
    fs.rmSync(dataDirDemo, { recursive: true, force: true });
    fs.rmSync(dataDirLive, { recursive: true, force: true });
  }
});

// =============================================================================
// Test Runner
// =============================================================================
let passed = 0;
let failed = 0;

for (const t of tests) {
  const start = Date.now();
  try {
    await t.fn();
    passed += 1;
    console.log(`PASS  ${t.name} (${Date.now() - start}ms)`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${t.name}`);
    console.error(err);
  }
}

console.log(`\nTotal: ${tests.length}, Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) {
  process.exit(1);
}
