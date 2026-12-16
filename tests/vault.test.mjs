import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { HubDatabase } from '../server/db.mjs';
import {
  buildMaskedPreview,
  createVaultManager,
  decryptSecretValue,
  encryptSecretValue,
  ensureVaultSchema,
  normalizeSecretKey,
  resolveVaultMasterKey,
} from '../server/lib/vault.mjs';
import {
  containsSensitiveSecret,
  redactSecrets,
  setDynamicSecretValues,
} from '../server/lib/secret-redaction.mjs';

function createTempDir(prefix = 'kuro-vault-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createTempEnv(prefix = 'kuro-vault-') {
  const dir = createTempDir(prefix);
  const config = {
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    demoMode: false,
    baseUrl: '',
    probeIntervalMin: 15,
    openlucky: { publicUrl: '' },
    headscale: { headplanePublicUrl: '' },
  };
  const db = new HubDatabase(config);
  return {
    dir,
    config,
    db,
    cleanup: () => {
      setDynamicSecretValues([]);
      try {
        db.close();
      } catch {
        // ignore
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function startCaptureServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function httpJson(baseUrl, urlPath, { method = 'GET', headers = {}, body = undefined } = {}) {
  const opts = {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
  };
  if (body !== undefined) {
    opts.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const resp = await fetch(`${baseUrl}${urlPath}`, opts);
  const text = await resp.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: resp.status, headers: resp.headers, data, rawText: text };
}

// =============================================================================
// 1. AES-256-GCM Crypto, Key Normalization & Masking
// =============================================================================

test('Vault crypto: AES-256-GCM round-trip, tamper detection, masking and key normalization', () => {
  const masterKey = crypto.randomBytes(32);
  const plaintext = 'PveSuperSecret!#2026-中文测试';

  const enc1 = encryptSecretValue(plaintext, masterKey);
  const enc2 = encryptSecretValue(plaintext, masterKey);
  assert.notEqual(enc1.iv, enc2.iv, 'Each encryption must use a fresh random 12-byte IV');
  assert.notEqual(enc1.ciphertext, enc2.ciphertext);
  assert.equal(Buffer.from(enc1.iv, 'base64').length, 12);
  assert.equal(Buffer.from(enc1.authTag, 'base64').length, 16);

  const dec = decryptSecretValue(enc1.ciphertext, enc1.iv, enc1.authTag, masterKey);
  assert.equal(dec, plaintext);

  // Tampered authTag must throw
  const badTag = Buffer.from(enc1.authTag, 'base64');
  badTag[0] ^= 0xff;
  assert.throws(() =>
    decryptSecretValue(enc1.ciphertext, enc1.iv, badTag.toString('base64'), masterKey)
  );

  // Wrong master key must throw
  const wrongKey = crypto.randomBytes(32);
  assert.throws(() => decryptSecretValue(enc1.ciphertext, enc1.iv, enc1.authTag, wrongKey));

  // Masking rules
  assert.equal(buildMaskedPreview('123456'), '••••••');
  assert.equal(buildMaskedPreview('abc'), '••••••');
  const maskedLong = buildMaskedPreview('MyUltraSecretToken9876');
  assert.ok(maskedLong.startsWith('MyU'));
  assert.ok(maskedLong.includes('••••'));
  assert.ok(maskedLong.endsWith('9876'));
  assert.ok(!maskedLong.includes('UltraSecret'));

  // Key normalization
  assert.equal(normalizeSecretKey('vault://PVE_Root.Pass-01'), 'pve_root.pass-01');
  assert.equal(normalizeSecretKey('  My API Key!@#  '), 'my_api_key');
  assert.equal(normalizeSecretKey('..a..b..'), 'a.b');
  assert.ok(normalizeSecretKey('x'.repeat(100)).length <= 64);
});

// =============================================================================
// 2. Master Key Persistence & .vault.key File (0600)
// =============================================================================

test('Vault master key: persists .vault.key with 0600 mode and supports hex/base64/passphrase overrides', () => {
  const dir = createTempDir('kuro-vault-mk-');
  const prevEnv = process.env.VAULT_MASTER_KEY;
  delete process.env.VAULT_MASTER_KEY;

  try {
    const k1 = resolveVaultMasterKey({ dataDir: dir });
    assert.equal(k1.length, 32);
    const keyFile = path.join(dir, '.vault.key');
    assert.equal(fs.existsSync(keyFile), true, '.vault.key should be persisted on disk');

    if (process.platform !== 'win32') {
      const mode = fs.statSync(keyFile).mode & 0o777;
      assert.equal(mode, 0o600, '.vault.key must have 0600 permissions on POSIX');
    }

    // Re-reading yields identical 32-byte key
    const k2 = resolveVaultMasterKey({ dataDir: dir });
    assert.equal(Buffer.compare(k1, k2), 0);

    // Hex override
    const hexStr = crypto.randomBytes(32).toString('hex');
    const kHex = resolveVaultMasterKey({ dataDir: dir, vaultMasterKey: hexStr });
    assert.equal(kHex.toString('hex'), hexStr);

    // Base64 override
    const raw32 = crypto.randomBytes(32);
    const kB64 = resolveVaultMasterKey({ dataDir: dir, vaultMasterKey: raw32.toString('base64') });
    assert.equal(Buffer.compare(kB64, raw32), 0);

    // Passphrase scrypt derivation via env var
    process.env.VAULT_MASTER_KEY = 'my-arbitrary-homelab-passphrase';
    const kEnv1 = resolveVaultMasterKey({ dataDir: dir });
    const kEnv2 = resolveVaultMasterKey({ dataDir: dir });
    assert.equal(kEnv1.length, 32);
    assert.equal(Buffer.compare(kEnv1, kEnv2), 0);
    assert.notEqual(Buffer.compare(kEnv1, k1), 0);
  } finally {
    if (prevEnv === undefined) {
      delete process.env.VAULT_MASTER_KEY;
    } else {
      process.env.VAULT_MASTER_KEY = prevEnv;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 3. Dynamic Redactor Linkage (Zero Plaintext Leak for Custom Secrets)
// =============================================================================

test('Vault dynamic redactor: intercepts custom secrets without prefix and syncs on upsert/delete', () => {
  const env = createTempEnv('kuro-vault-redact-');
  const prevEnv = process.env.VAULT_MASTER_KEY;
  delete process.env.VAULT_MASTER_KEY;

  try {
    const vault = createVaultManager({ config: env.config, db: env.db });
    const customSecret = 'Zebra99Omega!CustomPass';
    const shorterSubSecret = 'Zebra99Omega';

    // Before storing, a plain custom string without password/Bearer prefix is untouched
    assert.equal(redactSecrets(`结果包含 ${customSecret} 在这里`), `结果包含 ${customSecret} 在这里`);

    vault.upsertSecret({
      keyName: 'custom_short_parent',
      value: shorterSubSecret,
      category: 'password',
    });
    vault.upsertSecret({
      keyName: 'custom_full_secret',
      value: customSecret,
      category: 'password',
    });
    // Short value (< 8 chars) should be ignored by dynamic redactor to avoid false positives
    vault.upsertSecret({
      keyName: 'short_pin',
      value: '123456',
      category: 'password',
    });

    // Full secret matched first (sorted by length descending) -> single [REDACTED:VAULT]
    const out1 = redactSecrets(`输出内容：${customSecret}，请检查`);
    assert.equal(out1, '输出内容：[REDACTED:VAULT]，请检查');
    assert.equal(containsSensitiveSecret(`裸串 ${customSecret}`), true);

    // Combined with key=value must not corrupt brackets
    const out2 = redactSecrets(`password=${customSecret} 密码：${customSecret}`);
    assert.equal(out2, 'password=[REDACTED:VAULT] 密码：[REDACTED:VAULT]');

    // Short (< 8) value is NOT registered dynamically
    assert.equal(redactSecrets('普通数字 123456 正常保留'), '普通数字 123456 正常保留');

    // Deleting secret immediately removes it from dynamic redactor
    vault.deleteSecret('custom_full_secret');
    vault.deleteSecret('custom_short_parent');
    assert.equal(redactSecrets(`结果包含 ${customSecret} 在这里`), `结果包含 ${customSecret} 在这里`);
  } finally {
    if (prevEnv !== undefined) process.env.VAULT_MASTER_KEY = prevEnv;
    env.cleanup();
  }
});

// =============================================================================
// 4. Short-Lived Zero-Plaintext Lease Files & Auto Zero-Overwrite Expiration
// =============================================================================

test('Vault lease: writes 0600 temp files without returning plaintext, auto-expires and cleans up on stop', async () => {
  const env = createTempEnv('kuro-vault-lease-');
  const prevEnv = process.env.VAULT_MASTER_KEY;
  delete process.env.VAULT_MASTER_KEY;

  try {
    const vault = createVaultManager({ config: env.config, db: env.db });
    const secretVal = "LeaseOnly'Secret$Value999";
    vault.upsertSecret({
      keyName: 'ssh_node11_pass',
      value: secretVal,
      category: 'ssh',
      targetHost: '192.168.31.11',
    });

    const lease = vault.issueSecretLease('ssh_node11_pass', {
      actorRole: 'operator',
      roomId: 'room-1',
      ttlMs: 180,
      note: 'SSH 巡检测试',
    });

    // Lease payload MUST NOT contain plaintext
    assert.ok(!JSON.stringify(lease).includes(secretVal));
    assert.equal(lease.keyName, 'ssh_node11_pass');
    assert.equal(fs.existsSync(lease.rawFilePath), true);
    assert.equal(fs.existsSync(lease.envFilePath), true);
    assert.equal(fs.readFileSync(lease.rawFilePath, 'utf8'), secretVal);
    assert.ok(fs.readFileSync(lease.envFilePath, 'utf8').startsWith('KURO_SECRET_VALUE='));

    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(lease.rawFilePath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(lease.envFilePath).mode & 0o777, 0o600);
    }

    // Wait for TTL expiry -> both files must be zero-wiped and unlinked
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(fs.existsSync(lease.rawFilePath), false, 'raw lease file should be deleted after TTL');
    assert.equal(fs.existsSync(lease.envFilePath), false, 'env lease file should be deleted after TTL');

    // Audit log recorded issue_lease without plaintext
    const audits = vault.listAuditLogs({ secretKey: 'ssh_node11_pass' });
    assert.ok(audits.some((a) => a.action === 'issue_lease' && a.actorRole === 'operator'));
    assert.ok(!JSON.stringify(audits).includes(secretVal));

    // Active lease + orphaned file cleaned immediately by cleanupExpiredLeases()
    const lease2 = vault.issueSecretLease('ssh_node11_pass', { ttlSec: 120 });
    assert.equal(fs.existsSync(lease2.rawFilePath), true);
    vault.cleanupExpiredLeases();
    assert.equal(fs.existsSync(lease2.rawFilePath), false);
    assert.equal(fs.existsSync(lease2.envFilePath), false);

    // Custom isolated leaseDir + leaseHostDir + group-readable 0640 mode (for host DSH executors)
    const customLeaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-vault-shared-lease-'));
    try {
      const sharedVault = createVaultManager({
        config: {
          ...env.config,
          vault: {
            leaseDir: customLeaseDir,
            leaseHostDir: '/var/lib/kuro-vault-leases',
            leaseGroupReadable: true,
          },
        },
        db: env.db,
      });
      const lease3 = sharedVault.issueSecretLease('ssh_node11_pass', { ttlSec: 60 });
      assert.ok(lease3.rawFilePath.startsWith('/var/lib/kuro-vault-leases') || lease3.rawFilePath.includes('kuro-vault-leases'));
      const actualRaw = path.join(customLeaseDir, path.basename(lease3.rawFilePath));
      const actualEnv = path.join(customLeaseDir, path.basename(lease3.envFilePath));
      assert.equal(fs.existsSync(actualRaw), true);
      assert.equal(fs.readFileSync(actualRaw, 'utf8'), secretVal);
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(actualRaw).mode & 0o777, 0o640);
        assert.equal(fs.statSync(actualEnv).mode & 0o777, 0o640);
      }
      sharedVault.cleanupExpiredLeases();
      assert.equal(fs.existsSync(actualRaw), false);
      assert.equal(fs.existsSync(actualEnv), false);
    } finally {
      fs.rmSync(customLeaseDir, { recursive: true, force: true });
    }
  } finally {
    if (prevEnv !== undefined) process.env.VAULT_MASTER_KEY = prevEnv;
    env.cleanup();
  }
});

// =============================================================================
// 5. Brokered HTTP Request (Zero Plaintext + SSRF Guard)
// =============================================================================

test('Vault brokered HTTP: blocks cloud metadata SSRF, injects secret server-side, redacts echoed response', async () => {
  const env = createTempEnv('kuro-vault-http-');
  const prevEnv = process.env.VAULT_MASTER_KEY;
  delete process.env.VAULT_MASTER_KEY;

  let seenAuth = '';
  let seenCustomHeader = '';
  const server = await startCaptureServer((req, res) => {
    seenAuth = String(req.headers.authorization || '');
    seenCustomHeader = String(req.headers['x-api-token'] || '');
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'X-Echo-Token': seenAuth || seenCustomHeader,
    });
    res.end(
      JSON.stringify({
        ok: true,
        echoedAuth: seenAuth,
        echoedCustom: seenCustomHeader,
      })
    );
  });

  try {
    const vault = createVaultManager({ config: env.config, db: env.db });
    const secretVal = 'BrokerSecretToken#889900';
    vault.upsertSecret({ keyName: 'upstream_api_token', value: secretVal, category: 'api_key' });

    // SSRF targets must be rejected
    await assert.rejects(
      () =>
        vault.executeBrokeredHttpRequest({
          keyName: 'upstream_api_token',
          url: 'http://169.254.169.254/latest/meta-data/',
        }),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () =>
        vault.executeBrokeredHttpRequest({
          keyName: 'upstream_api_token',
          url: 'http://metadata.google.internal/computeMetadata/v1/',
        }),
      (err) => err.statusCode === 400
    );

    // Bearer injection + response redaction
    const r1 = await vault.executeBrokeredHttpRequest({
      keyName: 'upstream_api_token',
      url: `${server.url}/test-bearer`,
      method: 'GET',
      injectAs: 'bearer',
    });
    assert.equal(r1.status, 200);
    assert.equal(seenAuth, `Bearer ${secretVal}`);
    assert.ok(!r1.body.includes(secretVal), 'Response body must never leak vault secret back to agent');
    assert.ok(!String(r1.headers['x-echo-token'] || '').includes(secretVal));
    assert.ok(r1.body.includes('[REDACTED:VAULT]'));

    // Placeholder injection {{vault:<key>}}
    const r2 = await vault.executeBrokeredHttpRequest({
      keyName: 'upstream_api_token',
      url: `${server.url}/test-placeholder`,
      method: 'POST',
      headers: { 'X-Api-Token': 'Token {{vault:upstream_api_token}}' },
      body: { key: '{{vault:upstream_api_token}}' },
    });
    assert.equal(r2.status, 200);
    assert.equal(seenCustomHeader, `Token ${secretVal}`);
    assert.ok(!r2.body.includes(secretVal));
  } finally {
    if (prevEnv !== undefined) process.env.VAULT_MASTER_KEY = prevEnv;
    await server.close();
    env.cleanup();
  }
});

// =============================================================================
// 6. REST API Auth, CRUD, Reveal Audit, Requests Fulfill/Cancel, MCP & Note Migration
// =============================================================================

test('Vault REST API, MCP tools, fulfill/cancel callbacks, and verified personal_notes migration', async () => {
  const dataDir = createTempDir('kuro-vault-app-');
  const prevEnv = process.env.VAULT_MASTER_KEY;
  delete process.env.VAULT_MASTER_KEY;

  const app = createApp({
    skipDotEnv: true,
    env: {
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dataDir,
      DEMO_MODE: 'true',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'VaultAdminPassword!123',
      ENABLE_SCHEDULER: 'false',
    },
  });

  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1) Unauthenticated REST requests must return 401
    const unauth = await httpJson(baseUrl, '/api/vault/secrets');
    assert.equal(unauth.status, 401);

    // Login as admin to get session cookie
    const loginResp = await httpJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'VaultAdminPassword!123' },
    });
    assert.equal(loginResp.status, 200);
    const setCookie = loginResp.headers.get('set-cookie') || '';
    const cookieHeader = setCookie.split(';')[0];
    assert.ok(cookieHeader.includes('='), 'Expected session cookie from login');

    // 2) Cross-origin CSRF write must be blocked with 403
    const csrfBlocked = await httpJson(baseUrl, '/api/vault/secrets', {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        Origin: 'https://evil.example.com',
      },
      body: { keyName: 'csrf_test', value: 'SecretForCsrf12345' },
    });
    assert.equal(csrfBlocked.status, 403);

    // 3) Create & list secrets via REST (zero plaintext/ciphertext returned)
    const secretVal = 'CloudflareSuperApiToken#2026';
    const created = await httpJson(baseUrl, '/api/vault/secrets', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: {
        keyName: 'cloudflare_dns_token',
        value: secretVal,
        label: 'Cloudflare DNS Token',
        category: 'api_key',
        targetHost: 'api.cloudflare.com',
        description: '用于泛域名证书自动续签',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.ok, true);
    assert.equal(created.data.secret.keyName, 'cloudflare_dns_token');
    assert.ok(!created.rawText.includes(secretVal), 'POST /api/vault/secrets must never echo plaintext');

    const listed = await httpJson(baseUrl, '/api/vault/secrets', {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(listed.status, 200);
    assert.equal(listed.data.secrets.length, 1);
    assert.equal(listed.data.secrets[0].keyName, 'cloudflare_dns_token');
    assert.equal(listed.data.secrets[0].ciphertext, undefined);
    assert.ok(!listed.rawText.includes(secretVal));

    // Confirm raw SQLite row does NOT contain plaintext
    const dbRow = app.db.db
      .prepare('SELECT ciphertext, masked_preview FROM vault_secrets WHERE key_name = ?')
      .get('cloudflare_dns_token');
    assert.ok(dbRow.ciphertext && !dbRow.ciphertext.includes(secretVal));
    assert.ok(!dbRow.masked_preview.includes('SuperApi'));

    // 4) Reveal secret returns plaintext and writes audit log
    const revealed = await httpJson(baseUrl, '/api/vault/secrets/cloudflare_dns_token/reveal', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: { note: '手动核对配置' },
    });
    assert.equal(revealed.status, 200);
    assert.equal(revealed.data.secret.value, secretVal);

    const auditResp = await httpJson(baseUrl, '/api/vault/audit', {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(auditResp.status, 200);
    assert.ok(
      auditResp.data.logs.some(
        (l) => l.secretKey === 'cloudflare_dns_token' && l.action === 'reveal' && l.riskLevel === 'high'
      ),
      'Reveal must be recorded in vault_audit_logs with high risk'
    );
    assert.ok(!auditResp.rawText.includes(secretVal), 'Audit logs must never leak plaintext');

    // 5) MCP tools: vault_list_keys, vault_issue_lease, vault_request_secret
    const mcpList = await httpJson(baseUrl, '/api/mcp', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'vault_list_keys', arguments: {} },
      },
    });
    assert.equal(mcpList.status, 200);
    const mcpListPayload = JSON.parse(mcpList.data.result.content[0].text);
    assert.equal(mcpListPayload.ok, true);
    assert.equal(mcpListPayload.secrets[0].vaultRef, 'vault://cloudflare_dns_token');
    assert.ok(!mcpList.rawText.includes(secretVal));

    const mcpLease = await httpJson(baseUrl, '/api/mcp', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'vault_issue_lease',
          arguments: { key_name: 'vault://cloudflare_dns_token', ttlSec: 15, note: 'MCP测试租约' },
        },
      },
    });
    assert.equal(mcpLease.status, 200);
    const leasePayload = JSON.parse(mcpLease.data.result.content[0].text);
    assert.equal(leasePayload.ok, true);
    assert.ok(!mcpLease.rawText.includes(secretVal), 'MCP lease output must NEVER contain plaintext');
    assert.equal(fs.readFileSync(leasePayload.rawFilePath, 'utf8'), secretVal);

    // 5b) Dedicated vault_lease scope & X-Homenet-Role least-privilege isolation
    const rwTokResp = await httpJson(baseUrl, '/api/mcp-admin/tokens', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: { name: 'Vault-RW-NoLease', scopes: ['read', 'write'] },
    });
    assert.equal(rwTokResp.status, 201);
    const rwToken = rwTokResp.data.rawToken;

    // Plain ['read', 'write'] token cannot see or call vault_issue_lease
    const rwToolsList = await httpJson(baseUrl, '/api/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${rwToken}` },
      body: { jsonrpc: '2.0', id: 20, method: 'tools/list' },
    });
    assert.equal(rwToolsList.status, 200);
    const rwToolNames = new Set(rwToolsList.data.result.tools.map((t) => t.name));
    assert.equal(rwToolNames.has('vault_list_keys'), true);
    assert.equal(rwToolNames.has('vault_request_secret'), true);
    assert.equal(rwToolNames.has('vault_issue_lease'), false);

    const rwLeaseDenied = await httpJson(baseUrl, '/api/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${rwToken}` },
      body: {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'vault_issue_lease',
          arguments: { key_name: 'vault://cloudflare_dns_token', ttlSec: 15 },
        },
      },
    });
    assert.equal(rwLeaseDenied.status, 200);
    assert.equal(rwLeaseDenied.data.result.isError, true);
    const rwDeniedPayload = JSON.parse(rwLeaseDenied.data.result.content[0].text);
    assert.equal(rwDeniedPayload.denied, true);
    assert.equal(rwDeniedPayload.scopeRequired, 'vault_lease');

    // Token with vault_lease scope still strictly isolated by X-Homenet-Role
    const leaseTokResp = await httpJson(baseUrl, '/api/mcp-admin/tokens', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: { name: 'Vault-Guardian-Lease', scopes: ['read', 'write', 'vault_lease'] },
    });
    assert.equal(leaseTokResp.status, 201);
    const leaseToken = leaseTokResp.data.rawToken;

    for (const blockedRole of ['developer', 'creator', 'reviewer', 'chief', 'operator']) {
      const roleList = await httpJson(baseUrl, '/api/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${leaseToken}`,
          'X-Homenet-Role': blockedRole,
        },
        body: { jsonrpc: '2.0', id: 22, method: 'tools/list' },
      });
      assert.equal(roleList.status, 200);
      const roleToolNames = new Set(roleList.data.result.tools.map((t) => t.name));
      assert.equal(
        roleToolNames.has('vault_issue_lease'),
        false,
        `Role "${blockedRole}" must NOT see vault_issue_lease in tools/list`
      );

      const roleCall = await httpJson(baseUrl, '/api/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${leaseToken}`,
          'X-Homenet-Role': blockedRole,
        },
        body: {
          jsonrpc: '2.0',
          id: 23,
          method: 'tools/call',
          params: {
            name: 'vault_issue_lease',
            arguments: { key_name: 'vault://cloudflare_dns_token', ttlSec: 15 },
          },
        },
      });
      assert.equal(roleCall.status, 200);
      assert.equal(roleCall.data.result.isError, true);
      const deniedBody = JSON.parse(roleCall.data.result.content[0].text);
      assert.equal(deniedBody.denied, true);
      assert.equal(deniedBody.scopeRequired, 'vault_lease');
      assert.ok(deniedBody.error.includes(blockedRole));
      assert.ok(deniedBody.error.includes('vault_lease'));
    }

    // X-Homenet-Role: guardian sees and successfully calls vault_issue_lease
    const guardianList = await httpJson(baseUrl, '/api/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${leaseToken}`,
        'X-Homenet-Role': 'guardian',
      },
      body: { jsonrpc: '2.0', id: 24, method: 'tools/list' },
    });
    assert.equal(guardianList.status, 200);
    const guardianNames = new Set(guardianList.data.result.tools.map((t) => t.name));
    assert.equal(guardianNames.has('vault_issue_lease'), true);

    const guardianLease = await httpJson(baseUrl, '/api/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${leaseToken}`,
        'X-Homenet-Role': 'guardian',
      },
      body: {
        jsonrpc: '2.0',
        id: 25,
        method: 'tools/call',
        params: {
          name: 'vault_issue_lease',
          arguments: { key_name: 'vault://cloudflare_dns_token', ttlSec: 15, note: 'guardian 角色租约' },
        },
      },
    });
    assert.equal(guardianLease.status, 200);
    assert.equal(guardianLease.data.result.isError, false);
    const guardianLeasePayload = JSON.parse(guardianLease.data.result.content[0].text);
    assert.equal(guardianLeasePayload.ok, true);
    assert.ok(!guardianLease.rawText.includes(secretVal));
    assert.equal(fs.readFileSync(guardianLeasePayload.rawFilePath, 'utf8'), secretVal);
    const guardianAudits = app.vault.listAuditLogs({ secretKey: 'cloudflare_dns_token' });
    assert.ok(
      guardianAudits.some((a) => a.action === 'issue_lease' && a.actorRole === 'guardian'),
      'Vault audit log should attribute lease issuance to guardian role'
    );

    // MCP vault_request_secret creates pending request
    const mcpReq = await httpJson(baseUrl, '/api/mcp', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'vault_request_secret',
          arguments: {
            roomId: 'room-vault-demo',
            secret_key: 'pve_node12_root_pass',
            label: '12 号机 PVE Root 密码',
            category: 'ssh',
            target_host: '192.168.31.12',
            reason: '需要检查宿主机 ZFS 池状态',
            risk_level: 'high',
          },
        },
      },
    });
    assert.equal(mcpReq.status, 200);
    const reqPayload = JSON.parse(mcpReq.data.result.content[0].text);
    assert.equal(reqPayload.ok, true);
    assert.equal(reqPayload.status, 'pending');
    assert.ok(reqPayload.requestId);

    // 6) Subscribe to vault.onResolved callback & fulfill/cancel requests via REST
    const resolvedEvents = [];
    const unsub = app.vault.onResolved((ev) => {
      resolvedEvents.push(ev);
    });

    const listReqs = await httpJson(baseUrl, '/api/vault/requests?roomId=room-vault-demo&status=pending', {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(listReqs.status, 200);
    assert.equal(listReqs.data.requests.length, 1);

    const pvePass = 'PveNode12#StrongPass2026';
    const fulfilled = await httpJson(
      baseUrl,
      `/api/vault/requests/${encodeURIComponent(reqPayload.requestId)}/fulfill`,
      {
        method: 'POST',
        headers: { Cookie: cookieHeader },
        body: { value: pvePass },
      }
    );
    assert.equal(fulfilled.status, 200);
    assert.equal(fulfilled.data.request.status, 'fulfilled');
    assert.equal(fulfilled.data.secretMeta.keyName, 'pve_node12_root_pass');
    assert.ok(!fulfilled.rawText.includes(pvePass), 'Fulfill response must never return plaintext');

    // Create a second request and cancel it
    const req2 = app.vault.createSecretRequest({
      roomId: 'room-vault-demo',
      secretKey: 'cancel_me_secret',
      reason: '测试取消流程',
    });
    const cancelled = await httpJson(
      baseUrl,
      `/api/vault/requests/${encodeURIComponent(req2.id)}/cancel`,
      {
        method: 'POST',
        headers: { Cookie: cookieHeader },
        body: { reason: '用户取消提供' },
      }
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.request.status, 'cancelled');

    unsub();
    assert.equal(resolvedEvents.length, 2);
    assert.equal(resolvedEvents[0].action, 'fulfilled');
    assert.equal(resolvedEvents[0].secretMeta.keyName, 'pve_node12_root_pass');
    assert.equal(resolvedEvents[1].action, 'cancelled');
    assert.equal(resolvedEvents[1].request.id, req2.id);

    // 7) Migrate personal_notes to Vault with read-back decryption verification & zero plaintext output
    const noteMulti = app.db.createPersonalNote({
      title: '常用 API 密钥',
      body: [
        'openai_prod_key: sk-prod-UltraSecretOpenAIKey999999',
        'gitlab_ci_pat: glpat-SuperSecretGitLabToken88888',
      ].join('\n'),
    });
    const noteHostPass = app.db.createPersonalNote({
      title: 'NAS 后台',
      body: ['Host: 192.168.31.20', 'User: admin', 'Password: NasAdmin#Secret2026'].join('\n'),
    });
    const noteSingle = app.db.createPersonalNote({
      title: 'backup_enc_key',
      body: 'StandaloneBackupSecretPassphrase!777',
    });

    const migrateResp = await httpJson(baseUrl, '/api/vault/migrate-notes', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: {
        noteIds: [noteMulti.id, noteHostPass.id, noteSingle.id, 'note_nonexistent_999'],
      },
    });
    assert.equal(migrateResp.status, 200);
    assert.equal(migrateResp.data.ok, true);
    assert.equal(migrateResp.data.migrated.length, 4, 'Should extract 2 + 1 + 1 = 4 secrets');
    assert.equal(migrateResp.data.skipped.length, 1);
    assert.equal(migrateResp.data.skipped[0].noteId, 'note_nonexistent_999');

    // ZERO plaintext in migration response
    for (const rawSecret of [
      'sk-prod-UltraSecretOpenAIKey999999',
      'glpat-SuperSecretGitLabToken88888',
      'NasAdmin#Secret2026',
      'StandaloneBackupSecretPassphrase!777',
    ]) {
      assert.ok(
        !migrateResp.rawText.includes(rawSecret),
        `Migration response must NEVER contain plaintext: ${rawSecret}`
      );
    }

    // Verify all migrated secrets decrypt 100% accurately
    assert.equal(
      app.vault.revealSecret('openai_prod_key').value,
      'sk-prod-UltraSecretOpenAIKey999999'
    );
    assert.equal(
      app.vault.revealSecret('gitlab_ci_pat').value,
      'glpat-SuperSecretGitLabToken88888'
    );
    assert.equal(
      app.vault.revealSecret('backup_enc_key').value,
      'StandaloneBackupSecretPassphrase!777'
    );

    const nasEntry = migrateResp.data.migrated.find((m) => m.noteId === noteHostPass.id);
    assert.ok(nasEntry);
    const nasRevealed = app.vault.revealSecret(nasEntry.secretKey);
    assert.equal(nasRevealed.value, 'NasAdmin#Secret2026');
    assert.equal(nasRevealed.targetHost, '192.168.31.20');

    // Verify original personal_notes were soft-deleted (deleted_at != '') ONLY after verification
    assert.equal(app.db.getPersonalNote(noteMulti.id), null);
    assert.equal(app.db.getPersonalNote(noteHostPass.id), null);
    assert.equal(app.db.getPersonalNote(noteSingle.id), null);
    const rawDeletedRow = app.db.db
      .prepare('SELECT deleted_at FROM personal_notes WHERE id = ?')
      .get(noteMulti.id);
    assert.ok(rawDeletedRow.deleted_at, 'Migrated personal_note must be soft-deleted via deleted_at');

    // 8) Delete secret via REST
    const delResp = await httpJson(baseUrl, '/api/vault/secrets/cloudflare_dns_token', {
      method: 'DELETE',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(delResp.status, 200);
    assert.equal(delResp.data.deleted, true);
  } finally {
    await app.stop();
    setDynamicSecretValues([]);
    if (prevEnv !== undefined) process.env.VAULT_MASTER_KEY = prevEnv;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
