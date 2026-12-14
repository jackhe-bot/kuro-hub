import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';

function makeTmpDir(prefix = 'kuro-kc-bw-') {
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

/**
 * Independent raw `node:crypto` Bitwarden spec helpers for the mock Vaultwarden server
 * (verifies exact RFC 5869 HKDF-Expand + PBKDF2 / Argon2id + AES-256-CBC-HMAC-SHA256 interoperability).
 */
function bwHkdfExpand32(prk, infoStr) {
  return crypto
    .createHmac('sha256', prk)
    .update(Buffer.concat([Buffer.from(infoStr, 'utf8'), Buffer.from([1])]))
    .digest();
}

function bwEncryptType2(plainBufOrStr, encKey, macKey) {
  const plain = Buffer.isBuffer(plainBufOrStr)
    ? plainBufOrStr
    : Buffer.from(String(plainBufOrStr), 'utf8');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', encKey, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const mac = crypto.createHmac('sha256', macKey).update(Buffer.concat([iv, ct])).digest();
  return `2.${iv.toString('base64')}|${ct.toString('base64')}|${mac.toString('base64')}`;
}

function createMockVaultwarden({
  email,
  masterPassword,
  kdf = 0,
  kdfIterations = 5000,
  kdfMemory = 16,
  kdfParallelism = 2,
  clientId = 'user.test-client-1234',
  clientSecret = 'MockClientSecret_XYZ_987654',
  require2fa = false,
  validTotp = '654321',
  pascalCase = true,
}) {
  const cleanEmail = email.trim().toLowerCase();
  const pwBuf = Buffer.from(masterPassword, 'utf8');
  const masterKey =
    kdf === 1
      ? crypto.argon2Sync('argon2id', {
          message: pwBuf,
          nonce: crypto.createHash('sha256').update(cleanEmail, 'utf8').digest(),
          passes: kdfIterations,
          memory: kdfMemory * 1024,
          parallelism: kdfParallelism,
          tagLength: 32,
        })
      : crypto.pbkdf2Sync(pwBuf, Buffer.from(cleanEmail, 'utf8'), kdfIterations, 32, 'sha256');

  const expectedMasterPasswordHash = crypto.pbkdf2Sync(masterKey, pwBuf, 1, 32, 'sha256').toString('base64');
  const stretchedEncKey = bwHkdfExpand32(masterKey, 'enc');
  const stretchedMacKey = bwHkdfExpand32(masterKey, 'mac');

  // Random 64-byte user symmetric key (32B enc + 32B mac) wrapped by stretched master key
  const symEncKey = crypto.randomBytes(32);
  const symMacKey = crypto.randomBytes(32);
  const protectedSymmetricKey = bwEncryptType2(
    Buffer.concat([symEncKey, symMacKey]),
    stretchedEncKey,
    stretchedMacKey
  );

  // Mutable upstream vault state so tests can simulate password rotation on upstream NAS
  let primaryLoginPassword = 'Initial_Bitwarden_Pass!2026';
  const accessToken = `mock-bw-token-${crypto.randomBytes(8).toString('hex')}`;

  function buildSyncPayload() {
    const enc = (str) => bwEncryptType2(str, symEncKey, symMacKey);
    const folders = [
      { id: 'folder-homelab', name: enc('Homelab') },
      { id: 'folder-cloud', name: enc('Cloud API') },
    ];
    const ciphers = [
      {
        id: 'bw-cipher-github-1',
        type: 1,
        folderId: 'folder-homelab',
        name: enc('GitHub Production'),
        notes: enc('Main developer repo account'),
        favorite: true,
        deletedDate: null,
        organizationId: null,
        login: {
          username: enc('dev-user@example.com'),
          password: enc(primaryLoginPassword),
          totp: enc('JBSWY3DPEHPK3PXP'),
          uris: [{ uri: enc('https://github.com/login') }],
        },
        fields: [
          { name: enc('Recovery Code'), value: enc('REC-9988-7766'), type: 1 },
          { name: enc('Team'), value: enc('Infra'), type: 0 },
        ],
      },
      {
        id: 'bw-cipher-ssh-2',
        type: 1,
        folderId: 'folder-homelab',
        name: enc('Proxmox Host SSH'),
        notes: enc('Core hypervisor node'),
        favorite: false,
        deletedDate: null,
        organizationId: null,
        login: {
          username: enc('root'),
          password: enc('PVE_SSH_Root#Pass42'),
          totp: null,
          uris: [{ uri: enc('ssh://10.0.0.10:22') }],
        },
        fields: [],
      },
      {
        id: 'bw-cipher-note-3',
        type: 2,
        folderId: 'folder-cloud',
        name: enc('DeepSeek API Token'),
        notes: enc('Production API key for gateway'),
        favorite: false,
        deletedDate: null,
        organizationId: null,
        secureNote: { type: 0 },
        fields: [{ name: enc('API Key'), value: enc('sk-deepseek-mock-secret-001'), type: 1 }],
      },
      {
        // Trashed item -> MUST be skipped!
        id: 'bw-cipher-trashed-4',
        type: 1,
        folderId: null,
        name: enc('Old Trashed Entry'),
        deletedDate: '2026-01-01T00:00:00.000Z',
        login: { username: enc('old'), password: enc('oldpass'), uris: [] },
      },
      {
        // Undecryptable org cipher (no privateKey/orgKey provided) -> MUST be gracefully skipped!
        id: 'bw-cipher-org-5',
        type: 1,
        organizationId: 'org-unshared-999',
        name: bwEncryptType2('Org Secret', crypto.randomBytes(32), crypto.randomBytes(32)),
        deletedDate: null,
        login: { username: null, password: null, uris: [] },
      },
    ];

    if (pascalCase) {
      return {
        Profile: {
          Email: email,
          Key: protectedSymmetricKey,
        },
        Folders: folders.map((f) => ({ Id: f.id, Name: f.name })),
        Ciphers: ciphers,
      };
    }
    return {
      profile: {
        email,
        key: protectedSymmetricKey,
      },
      folders,
      ciphers,
    };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

      if (reqUrl.pathname === '/api/accounts/prelogin' && req.method === 'POST') {
        const body = pascalCase
          ? { Kdf: kdf, KdfIterations: kdfIterations, KdfMemory: kdfMemory, KdfParallelism: kdfParallelism }
          : { kdf, kdfIterations, kdfMemory, kdfParallelism };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
        return;
      }

      if (reqUrl.pathname === '/identity/connect/token' && req.method === 'POST') {
        const params = new URLSearchParams(rawBody);
        const grant = params.get('grant_type');
        if (grant === 'client_credentials') {
          if (params.get('client_id') !== clientId || params.get('client_secret') !== clientSecret) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_client', error_description: 'Invalid client credentials' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: accessToken,
              token_type: 'Bearer',
              expires_in: 3600,
              Key: protectedSymmetricKey,
              Kdf: kdf,
              KdfIterations: kdfIterations,
              KdfMemory: kdfMemory,
              KdfParallelism: kdfParallelism,
            })
          );
          return;
        }

        if (grant === 'password') {
          const username = String(params.get('username') || '').trim().toLowerCase();
          const passHash = String(params.get('password') || '');
          if (username !== cleanEmail || passHash !== expectedMasterPasswordHash) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Username or password is incorrect' }));
            return;
          }
          if (require2fa) {
            const totp = String(params.get('twoFactorToken') || '').trim();
            if (!totp) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  error: 'invalid_grant',
                  error_description: 'Two factor required.',
                  TwoFactorProviders: ['0'],
                  TwoFactorProviders2: { '0': null },
                })
              );
              return;
            }
            if (totp !== validTotp) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid TOTP code' }));
              return;
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: accessToken,
              token_type: 'Bearer',
              expires_in: 3600,
              Key: protectedSymmetricKey,
            })
          );
          return;
        }

        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unsupported_grant_type' }));
        return;
      }

      if (reqUrl.pathname === '/api/sync' && req.method === 'GET') {
        if (req.headers.authorization !== `Bearer ${accessToken}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Unauthorized' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(buildSyncPayload()));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Not found' }));
    });
  });

  return {
    server,
    setPrimaryLoginPassword(nextPw) {
      primaryLoginPassword = nextPw;
    },
  };
}

test('Personal Keychain Bitwarden/Vaultwarden E2E: PBKDF2-SHA256 + Argon2id, 2FA guidance, idempotent upsert preserving pin & custom icons, zero secret leak', async () => {
  const tmpDataDir = makeTmpDir('kuro-kc-bw-data-');
  const token = 'kc-bw-admin-token';

  const app = createApp({
    DATA_DIR: tmpDataDir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: token,
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
  });
  await app.pluginHostReady;
  const baseUrl = await startServer(app.server);

  // Mock Server 1: PBKDF2-SHA256 + API Key mode (PascalCase response)
  const pbkdfMock = createMockVaultwarden({
    email: 'VaultUser@Example.COM',
    masterPassword: 'PBKDF2_Master_Password!99',
    kdf: 0,
    kdfIterations: 5000,
    clientId: 'user.pbkdf-client-id-1001',
    clientSecret: 'PBKDF_Super_Client_Secret_ABC',
    pascalCase: true,
  });
  const pbkdfUrl = await startServer(pbkdfMock.server);

  // Mock Server 2: Argon2id + Password mode + 2FA challenge (camelCase response)
  const argonMock = createMockVaultwarden({
    email: 'argon@example.com',
    masterPassword: 'Argon2id_Master_Password!88',
    kdf: 1,
    kdfIterations: 2,
    kdfMemory: 16,
    kdfParallelism: 2,
    require2fa: true,
    validTotp: '654321',
    pascalCase: false,
  });
  const argonUrl = await startServer(argonMock.server);

  try {
    // 1. Locked Keychain MUST reject all Bitwarden endpoints with HTTP 423
    const lockedCfg = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/config', { token });
    assert.equal(lockedCfg.status, 423);
    assert.equal(lockedCfg.json.code, 'KEYCHAIN_LOCKED');

    // Setup PIN to unlock Keychain
    const setupRes = await reqJson(baseUrl, '/api/personal/keychain/pin/setup', {
      method: 'POST',
      token,
      body: { pin: '88482026', confirmPin: '88482026' },
    });
    assert.equal(setupRes.status, 200);
    assert.equal(setupRes.json.unlocked, true);

    // -----------------------------------------------------------------------
    // 2. PBKDF2-SHA256 + API Key Config Save, Zero Leak Check, Test & Sync
    // -----------------------------------------------------------------------
    const saveCfgRes = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/config', {
      method: 'PUT',
      token,
      body: {
        enabled: true,
        serverUrl: pbkdfUrl,
        authMode: 'api_key',
        email: 'VaultUser@Example.COM',
        masterPassword: 'PBKDF2_Master_Password!99',
        clientId: 'user.pbkdf-client-id-1001',
        clientSecret: 'PBKDF_Super_Client_Secret_ABC',
        tlsInsecure: false,
        autoSyncEnabled: true,
        syncIntervalMinutes: 120,
      },
    });
    assert.equal(saveCfgRes.status, 200);
    assert.equal(saveCfgRes.json.config.configured, true);
    assert.equal(saveCfgRes.json.config.hasMasterPassword, true);
    assert.equal(saveCfgRes.json.config.hasApiKey, true);
    assert.ok(!saveCfgRes.text.includes('PBKDF2_Master_Password!99'), 'PUT config must NEVER leak masterPassword');
    assert.ok(!saveCfgRes.text.includes('PBKDF_Super_Client_Secret_ABC'), 'PUT config must NEVER leak clientSecret');
    assert.ok(!saveCfgRes.text.includes('user.pbkdf-client-id-1001'), 'PUT config must mask clientId');

    // GET /bitwarden/config also never leaks secrets
    const getCfgRes = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/config', { token });
    assert.equal(getCfgRes.status, 200);
    assert.equal(getCfgRes.json.config.hasMasterPassword, true);
    assert.equal(getCfgRes.json.config.hasApiKey, true);
    assert.ok(!getCfgRes.text.includes('PBKDF2_Master_Password!99'));
    assert.ok(!getCfgRes.text.includes('PBKDF_Super_Client_Secret_ABC'));

    // Test connection (using saved encrypted credentials!)
    const testRes = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/test', {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.json.ok, true);
    assert.match(testRes.json.kdfLabel, /PBKDF2/);
    assert.equal(testRes.json.cipherCount, 3, 'Should count 3 decryptable active ciphers (excluding 1 trashed + 1 org)');
    assert.equal(testRes.json.folderCount, 2);
    assert.equal(testRes.json.skippedOrgCount, 1);
    assert.equal(testRes.json.skippedTrashedCount, 1);

    // Execute first pull sync
    const sync1 = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/sync', {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.json.ok, true);
    assert.equal(sync1.json.createdCount, 3);
    assert.equal(sync1.json.updatedCount, 0);
    assert.equal(sync1.json.totalSynced, 3);
    assert.equal(sync1.json.skippedOrgCount, 1);
    assert.equal(sync1.json.skippedTrashedCount, 1);

    // Verify mapped categories, tags, and zero plaintext in DB
    const ghSearch = await reqJson(baseUrl, '/api/personal/keychain/items?q=github', { token });
    assert.equal(ghSearch.status, 200);
    assert.equal(ghSearch.json.items.length, 1);
    const ghItem = ghSearch.json.items[0];
    assert.equal(ghItem.category, 'login');
    assert.equal(ghItem.externalSource, 'bitwarden');
    assert.equal(ghItem.externalId, 'bw-cipher-github-1');
    assert.ok(ghItem.tags.includes('Homelab'), 'Folder name must be mapped to tag');
    assert.ok(ghItem.tags.includes('Bitwarden'));
    assert.equal(ghItem.iconType, 'auto');
    assert.ok(!ghSearch.text.includes('Initial_Bitwarden_Pass!2026'));

    const sshSearch = await reqJson(baseUrl, '/api/personal/keychain/items?category=ssh', { token });
    assert.equal(sshSearch.status, 200);
    assert.equal(sshSearch.json.items.length, 1);
    assert.equal(sshSearch.json.items[0].title, 'Proxmox Host SSH');

    const apiSearch = await reqJson(baseUrl, '/api/personal/keychain/items?category=api_token', { token });
    assert.equal(apiSearch.status, 200);
    assert.equal(apiSearch.json.items.length, 1);
    assert.equal(apiSearch.json.items[0].title, 'DeepSeek API Token');

    // Verify raw SQLite file contains ZERO plaintext Bitwarden secrets
    const kcDbPath = path.join(tmpDataDir, 'plugins', 'personal-keychain', 'personal-keychain.sqlite');
    const rawDbBuf = fs.readFileSync(kcDbPath);
    assert.ok(!rawDbBuf.includes('Initial_Bitwarden_Pass!2026'), 'DB must store zero plaintext password');
    assert.ok(!rawDbBuf.includes('PVE_SSH_Root#Pass42'), 'DB must store zero plaintext SSH password');
    assert.ok(!rawDbBuf.includes('PBKDF2_Master_Password!99'), 'DB must store zero plaintext Bitwarden master password');
    assert.ok(!rawDbBuf.includes('PBKDF_Super_Client_Secret_ABC'), 'DB must store zero plaintext Bitwarden API secret');

    // Verify /reveal returns exact decrypted Bitwarden fields (username, password, TOTP, custom fields, notes)
    const rev1 = await reqJson(baseUrl, `/api/personal/keychain/items/${ghItem.id}/reveal`, {
      method: 'POST',
      token,
      body: { field: 'all', reason: 'view' },
    });
    assert.equal(rev1.status, 200);
    assert.equal(rev1.json.data.username, 'dev-user@example.com');
    assert.equal(rev1.json.data.secret, 'Initial_Bitwarden_Pass!2026');
    assert.equal(rev1.json.data.secondarySecret, 'JBSWY3DPEHPK3PXP');
    assert.equal(rev1.json.data.notes, 'Main developer repo account');
    assert.equal(rev1.json.data.customFields.length, 2);
    assert.deepEqual(rev1.json.data.customFields[0], {
      label: 'Recovery Code',
      value: 'REC-9988-7766',
      sensitive: true,
    });

    // -----------------------------------------------------------------------
    // 3. Pin Item + Customize Icon -> Second Sync Preserves BOTH Pin & Icon!
    // -----------------------------------------------------------------------
    const pinRes = await reqJson(baseUrl, `/api/personal/keychain/items/${ghItem.id}/pin`, {
      method: 'POST',
      token,
      body: { pinned: true },
    });
    assert.equal(pinRes.status, 200);
    assert.equal(pinRes.json.item.pinned, true);

    const iconUpdRes = await reqJson(baseUrl, `/api/personal/keychain/items/${ghItem.id}`, {
      method: 'PUT',
      token,
      body: {
        iconType: 'iconhub',
        iconValue: '/i/vaultwarden',
      },
    });
    assert.equal(iconUpdRes.status, 200);
    assert.equal(iconUpdRes.json.item.iconType, 'iconhub');
    assert.equal(iconUpdRes.json.item.iconValue, '/i/vaultwarden');

    // Also test emoji & URL icons on a manual item
    const emojiItemRes = await reqJson(baseUrl, '/api/personal/keychain/items', {
      method: 'POST',
      token,
      body: {
        title: 'Custom Emoji Entry',
        category: 'other',
        secret: 'emoji-secret',
        iconType: 'emoji',
        iconValue: '🚀',
      },
    });
    assert.equal(emojiItemRes.status, 201);
    assert.equal(emojiItemRes.json.item.iconType, 'emoji');
    assert.equal(emojiItemRes.json.item.iconValue, '🚀');

    // Rotate upstream Bitwarden password & run second sync
    pbkdfMock.setPrimaryLoginPassword('Rotated_Bitwarden_Pass!2027');
    const sync2 = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/sync', {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.json.createdCount, 0);
    assert.equal(sync2.json.updatedCount, 1);
    assert.equal(sync2.json.unchangedCount, 2);

    // Check rotated password + preserved `pinned = true` + preserved custom icon!
    const ghDetailAfter = await reqJson(baseUrl, `/api/personal/keychain/items/${ghItem.id}`, { token });
    assert.equal(ghDetailAfter.status, 200);
    assert.equal(ghDetailAfter.json.item.pinned, true, 'Re-sync MUST preserve local pinned = 1');
    assert.equal(ghDetailAfter.json.item.iconType, 'iconhub', 'Re-sync MUST preserve custom iconType');
    assert.equal(ghDetailAfter.json.item.iconValue, '/i/vaultwarden', 'Re-sync MUST preserve custom iconValue');

    const rev2 = await reqJson(baseUrl, `/api/personal/keychain/items/${ghItem.id}/reveal`, {
      method: 'POST',
      token,
      body: { field: 'secret', reason: 'view' },
    });
    assert.equal(rev2.status, 200);
    assert.equal(rev2.json.data.secret, 'Rotated_Bitwarden_Pass!2027');

    // Verify summary includes bitwardenSync status metadata without secrets
    const sumRes = await reqJson(baseUrl, '/api/personal/keychain/summary', { token });
    assert.equal(sumRes.status, 200);
    assert.equal(sumRes.json.bitwardenSync.configured, true);
    assert.equal(sumRes.json.bitwardenSync.lastSyncStatus, 'ok');
    assert.equal(sumRes.json.pinnedItems.length, 1);
    assert.equal(sumRes.json.pinnedItems[0].iconType, 'iconhub');
    assert.equal(sumRes.json.pinnedItems[0].iconValue, '/i/vaultwarden');

    // DELETE config clears credentials while keeping synced items intact
    const delCfg = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/config', {
      method: 'DELETE',
      token,
    });
    assert.equal(delCfg.status, 200);
    assert.equal(delCfg.json.deleted, true);
    assert.equal(delCfg.json.config.configured, false);
    const ghStillExists = await reqJson(baseUrl, `/api/personal/keychain/items/${ghItem.id}`, { token });
    assert.equal(ghStillExists.status, 200);

    // -----------------------------------------------------------------------
    // 4. Argon2id (KDF 1) + Password Mode + 2FA Detection & TOTP Flow
    // -----------------------------------------------------------------------
    const twoFaFail = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/test', {
      method: 'POST',
      token,
      body: {
        serverUrl: argonUrl,
        authMode: 'password',
        email: 'argon@example.com',
        masterPassword: 'Argon2id_Master_Password!88',
      },
    });
    assert.equal(twoFaFail.status, 400);
    assert.match(twoFaFail.json.error, /两步验证|2FA/);

    const argonTestOk = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/test', {
      method: 'POST',
      token,
      body: {
        serverUrl: argonUrl,
        authMode: 'password',
        email: 'argon@example.com',
        masterPassword: 'Argon2id_Master_Password!88',
        totpCode: '654321',
      },
    });
    assert.equal(argonTestOk.status, 200);
    assert.equal(argonTestOk.json.ok, true);
    assert.match(argonTestOk.json.kdfLabel, /Argon2id/);
    assert.equal(argonTestOk.json.cipherCount, 3);
    assert.equal(argonTestOk.json.folderCount, 2);

    // Save Argon2id config and sync with TOTP
    await reqJson(baseUrl, '/api/personal/keychain/bitwarden/config', {
      method: 'PUT',
      token,
      body: {
        enabled: true,
        serverUrl: argonUrl,
        authMode: 'password',
        email: 'argon@example.com',
        masterPassword: 'Argon2id_Master_Password!88',
      },
    });
    const argonSync = await reqJson(baseUrl, '/api/personal/keychain/bitwarden/sync', {
      method: 'POST',
      token,
      body: { totpCode: '654321' },
    });
    assert.equal(argonSync.status, 200);
    assert.equal(argonSync.json.ok, true);
    assert.match(argonSync.json.kdfLabel, /Argon2id/);
    assert.equal(argonSync.json.totalSynced, 3);

    // Reveal confirms Argon2id-decrypted password updated idempotently
    const revArgon = await reqJson(baseUrl, `/api/personal/keychain/items/${ghItem.id}/reveal`, {
      method: 'POST',
      token,
      body: { field: 'secret', reason: 'view' },
    });
    assert.equal(revArgon.status, 200);
    assert.equal(revArgon.json.data.secret, 'Initial_Bitwarden_Pass!2026');
  } finally {
    await closeServer(pbkdfMock.server);
    await closeServer(argonMock.server);
    await app.stop();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});
