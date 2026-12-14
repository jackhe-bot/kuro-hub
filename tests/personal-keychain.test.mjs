import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';

function makeTmpDir(prefix = 'kuro-keychain-') {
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

async function reqJson(baseUrl, pathname, { method = 'GET', token = '', headers: extraHeaders = {}, body } = {}) {
  const headers = { ...extraHeaders };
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

function assertNoEmptyEnumStrings(schema, pathLabel = 'root') {
  if (!schema || typeof schema !== 'object') return;
  if (Array.isArray(schema.enum)) {
    for (const val of schema.enum) {
      assert.notEqual(val, '', `Empty string "" found in JSON Schema enum at ${pathLabel}`);
    }
  }
  for (const [k, v] of Object.entries(schema)) {
    if (v && typeof v === 'object') {
      assertNoEmptyEnumStrings(v, `${pathLabel}.${k}`);
    }
  }
}

test('Personal Keychain E2E: isolated DB/key, PIN lock & brute-force protection, anti-peep CRUD, bulk import, migration & zero-plaintext MCP', async () => {
  const tmpDataDir = makeTmpDir('kuro-kc-data-');
  const token = 'kc-test-admin-token';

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

  // Spin up a local echo server for testing keychain_broker_http scrubbing
  let capturedAuthHeader = '';
  let capturedApiKeyHeader = '';
  const echoServer = http.createServer((req, res) => {
    capturedAuthHeader = String(req.headers.authorization || '');
    capturedApiKeyHeader = String(req.headers['x-custom-secret'] || '');
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'X-Echo-Secret': capturedAuthHeader || capturedApiKeyHeader,
    });
    res.end(
      JSON.stringify({
        ok: true,
        echoedAuth: capturedAuthHeader,
        echoedHeader: capturedApiKeyHeader,
        path: req.url,
      })
    );
  });
  const echoBaseUrl = await startServer(echoServer);

  try {
    // -----------------------------------------------------------------------
    // 1. Plugin auto-discovery, Panel nav under `personal`, isolated DB & key
    // -----------------------------------------------------------------------
    const pluginsRes = await reqJson(baseUrl, '/api/plugins', { token });
    assert.equal(pluginsRes.status, 200);
    const kcPlugin = (pluginsRes.json.plugins || []).find((p) => p.id === 'personal-keychain');
    assert.ok(kcPlugin, 'personal-keychain plugin must be auto-discovered');
    assert.equal(kcPlugin.enabled, true);
    assert.equal(kcPlugin.category, 'personal');
    assert.equal(kcPlugin.storage?.storageMode, 'data-root');

    // Check nav item exposed in /api/plugins/bootstrap under `personal` group
    const bootRes = await reqJson(baseUrl, '/api/plugins/bootstrap', { token });
    assert.equal(bootRes.status, 200);
    const views = bootRes.json.views || [];
    const kcView = views.find((v) => v.viewId === 'keychain' && v.pluginId === 'personal-keychain');
    assert.ok(kcView, 'Keychain view must be exposed in /api/plugins/bootstrap');
    assert.equal(kcView.zone, 'panel-group');
    assert.equal(kcView.hiddenInNav, false);
    assert.equal(kcView.group?.id || kcView.groupId, 'personal');
    assert.equal(kcView.render?.mode, 'native-esm');

    // Check README API
    const readmeRes = await reqJson(baseUrl, '/api/plugins/personal-keychain/readme', { token });
    assert.equal(readmeRes.status, 200);
    assert.ok(String(readmeRes.json.content || '').includes('个人钥匙串'));

    // -----------------------------------------------------------------------
    // 2. Independent PIN setup, HTTP 423 when locked, unlock, relock, change & lockout
    // -----------------------------------------------------------------------
    // Unauthenticated rejected 401
    const unauth = await reqJson(baseUrl, '/api/personal/keychain/lock-status');
    assert.equal(unauth.status, 401);

    // Initially not configured & locked
    const initLock = await reqJson(baseUrl, '/api/personal/keychain/lock-status', { token });
    assert.equal(initLock.status, 200);
    assert.equal(initLock.json.pinConfigured, false);
    assert.equal(initLock.json.unlocked, false);

    // Data endpoint returns 423 while locked
    const lockedSummary = await reqJson(baseUrl, '/api/personal/keychain/summary', { token });
    assert.equal(lockedSummary.status, 423);
    assert.equal(lockedSummary.json.code, 'KEYCHAIN_LOCKED');

    // Verify isolated DB + independent `.keychain.key` file created under `<DATA_DIR>/plugins/personal-keychain/`
    const kcStorageDir = path.join(tmpDataDir, 'plugins', 'personal-keychain');
    const kcDbPath = path.join(kcStorageDir, 'personal-keychain.sqlite');
    const kcKeyPath = path.join(kcStorageDir, '.keychain.key');
    const vaultKeyPath = path.join(tmpDataDir, '.vault.key');
    assert.ok(fs.existsSync(kcDbPath), 'isolated personal-keychain.sqlite must exist');
    assert.ok(fs.existsSync(kcKeyPath), 'independent .keychain.key must exist');
    if (fs.existsSync(vaultKeyPath)) {
      assert.notEqual(
        fs.readFileSync(kcKeyPath, 'utf8').trim(),
        fs.readFileSync(vaultKeyPath, 'utf8').trim(),
        '.keychain.key must be completely independent from .vault.key'
      );
    }

    // Core SQLite must NOT contain keychain tables
    const coreKcTable = app.db.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'keychain_%'")
      .all();
    assert.equal(coreKcTable.length, 0, 'Core DB must never contain keychain_* tables');

    // Setup PIN (mismatch rejected)
    const badSetup = await reqJson(baseUrl, '/api/personal/keychain/pin/setup', {
      method: 'POST',
      token,
      body: { pin: '246810', confirmPin: '999999' },
    });
    assert.equal(badSetup.status, 400);

    // Setup PIN succeeds & immediately unlocks
    const setupRes = await reqJson(baseUrl, '/api/personal/keychain/pin/setup', {
      method: 'POST',
      token,
      body: { pin: '246810', confirmPin: '246810', autoLockMinutes: 20 },
    });
    assert.equal(setupRes.status, 200);
    assert.equal(setupRes.json.pinConfigured, true);
    assert.equal(setupRes.json.unlocked, true);
    assert.equal(setupRes.json.autoLockMinutes, 20);
    assert.ok(setupRes.json.expiresAt);

    // Manual relock
    const lockRes = await reqJson(baseUrl, '/api/personal/keychain/pin/lock', {
      method: 'POST',
      token,
    });
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.json.unlocked, false);

    // Locked again -> 423
    const lockedAgain = await reqJson(baseUrl, '/api/personal/keychain/summary', { token });
    assert.equal(lockedAgain.status, 423);

    // Wrong PIN decrements remainingAttempts
    const wrong1 = await reqJson(baseUrl, '/api/personal/keychain/pin/unlock', {
      method: 'POST',
      token,
      body: { pin: '000000' },
    });
    assert.equal(wrong1.status, 401);
    assert.equal(wrong1.json.remainingAttempts, 9);
    assert.equal(wrong1.json.lockedUntil, null);

    // Correct PIN unlocks & resets counter
    const unlockOk = await reqJson(baseUrl, '/api/personal/keychain/pin/unlock', {
      method: 'POST',
      token,
      body: { pin: '246810' },
    });
    assert.equal(unlockOk.status, 200);
    assert.equal(unlockOk.json.unlocked, true);
    assert.equal(unlockOk.json.remainingAttempts, 10);

    // Change PIN
    const changeOk = await reqJson(baseUrl, '/api/personal/keychain/pin/change', {
      method: 'POST',
      token,
      body: { currentPin: '246810', newPin: 'MyNewPin#2026', autoLockMinutes: 15 },
    });
    assert.equal(changeOk.status, 200);
    assert.equal(changeOk.json.unlocked, true);
    assert.equal(changeOk.json.autoLockMinutes, 15);

    // -----------------------------------------------------------------------
    // 3. Anti-Peep Summary, On-Demand Search, CRUD, Max-6 Pin Cap & Reveal Audit
    // -----------------------------------------------------------------------
    const secretPw = 'SuperSecret!Pass#9988';
    const created1 = await reqJson(baseUrl, '/api/personal/keychain/items', {
      method: 'POST',
      token,
      body: {
        title: 'GitHub Main',
        category: 'login',
        siteUrl: 'https://github.com/login',
        username: 'jackhe@example.com',
        secret: secretPw,
        secondarySecret: 'JBSWY3DPEHPK3PXP',
        notes: 'Personal developer account',
        customFields: [{ label: '恢复邮箱', value: 'backup@example.com', sensitive: false }],
        tags: ['dev', 'git'],
        pinned: true,
      },
    });
    assert.equal(created1.status, 201);
    const ghId = created1.json.item.id;
    assert.equal(created1.json.item.domain, 'github.com');
    assert.equal(created1.json.item.usernamePreview, 'ja•••@example.com');
    assert.equal(created1.json.item.hasSecret, true);
    assert.equal(created1.json.item.hasSecondarySecret, true);
    assert.deepEqual(created1.json.item.customFieldNames, ['恢复邮箱']);
    assert.ok(!created1.text.includes(secretPw), 'Create response must NEVER echo plaintext secret');

    // Create 5 more pinned items (total 6 pinned)
    for (let i = 2; i <= 6; i += 1) {
      const r = await reqJson(baseUrl, '/api/personal/keychain/items', {
        method: 'POST',
        token,
        body: {
          title: `Pinned Service ${i}`,
          category: i % 2 === 0 ? 'ssh' : 'api_token',
          siteUrl: `https://svc${i}.internal`,
          username: `user${i}`,
          secret: `PassForService_${i}_XYZ`,
          pinned: true,
        },
      });
      assert.equal(r.status, 201);
    }

    // 7th pinned item MUST fail with 400 (max 6 pinned cap)
    const pin7Fail = await reqJson(baseUrl, '/api/personal/keychain/items', {
      method: 'POST',
      token,
      body: {
        title: 'Overflow Pinned 7',
        category: 'login',
        secret: 'overflow-secret',
        pinned: true,
      },
    });
    assert.equal(pin7Fail.status, 400);

    // Create 7th as unpinned, then try /pin -> 400
    const unpinned7 = await reqJson(baseUrl, '/api/personal/keychain/items', {
      method: 'POST',
      token,
      body: {
        title: 'Unpinned License',
        category: 'license_recovery',
        secret: 'LIC-AAAA-BBBB-CCCC',
        tags: ['license'],
        pinned: false,
      },
    });
    assert.equal(unpinned7.status, 201);
    const tryPin7 = await reqJson(baseUrl, `/api/personal/keychain/items/${unpinned7.json.item.id}/pin`, {
      method: 'POST',
      token,
      body: { pinned: true },
    });
    assert.equal(tryPin7.status, 400);

    // Summary check: zero plaintext, counts accurate, pinnedItems === 6
    const sumRes = await reqJson(baseUrl, '/api/personal/keychain/summary', { token });
    assert.equal(sumRes.status, 200);
    assert.equal(sumRes.json.totalCount, 7);
    assert.equal(sumRes.json.pinnedMax, 6);
    assert.equal(sumRes.json.pinnedItems.length, 6);
    assert.ok(!sumRes.text.includes(secretPw), 'Summary must NEVER contain plaintext secret');
    const loginCat = sumRes.json.categories.find((c) => c.id === 'login');
    assert.equal(loginCat.count, 1);

    // Anti-peep guard: unfiltered GET /items returns empty + antiPeepGuarded: true
    const unfilteredRes = await reqJson(baseUrl, '/api/personal/keychain/items', { token });
    assert.equal(unfilteredRes.status, 200);
    assert.equal(unfilteredRes.json.antiPeepGuarded, true);
    assert.equal(unfilteredRes.json.items.length, 0);

    // On-demand search by query -> zero plaintext
    const searchRes = await reqJson(baseUrl, '/api/personal/keychain/items?q=github', { token });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.json.items.length, 1);
    assert.equal(searchRes.json.items[0].id, ghId);
    assert.ok(!searchRes.text.includes(secretPw), 'Search results must NEVER contain plaintext secret');

    // Update item while preserving existing secret (keepSecret: true, secret: '')
    const updRes = await reqJson(baseUrl, `/api/personal/keychain/items/${ghId}`, {
      method: 'PUT',
      token,
      body: { title: 'GitHub Main Updated', secret: '', keepSecret: true },
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.json.item.title, 'GitHub Main Updated');

    // Reveal returns decrypted fields & preserves secret + writes audit log without plaintext
    const revealRes = await reqJson(baseUrl, `/api/personal/keychain/items/${ghId}/reveal`, {
      method: 'POST',
      token,
      body: { field: 'all', reason: 'copy' },
    });
    assert.equal(revealRes.status, 200);
    assert.equal(revealRes.json.ttlSec, 15);
    assert.equal(revealRes.json.data.username, 'jackhe@example.com');
    assert.equal(revealRes.json.data.secret, secretPw);
    assert.equal(revealRes.json.data.secondarySecret, 'JBSWY3DPEHPK3PXP');

    const auditRes = await reqJson(baseUrl, `/api/personal/keychain/items/${ghId}/audit`, { token });
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.json.logs.some((l) => l.action === 'copy'));
    assert.ok(!auditRes.text.includes(secretPw), 'Audit logs must NEVER store plaintext secret');

    // -----------------------------------------------------------------------
    // 4. Bulk Import (Chrome CSV + Bitwarden JSON + 1Password JSON)
    // -----------------------------------------------------------------------
    const chromeCsv =
      '\uFEFFname,url,username,password,note\r\n' +
      '"Cloudflare, Inc.",https://dash.cloudflare.com,cf@example.com,"CF#Pass,123","Line 1\r\nLine 2"\r\n' +
      'GitHub Main Updated,https://github.com,jackhe@example.com,DupPass999,Duplicate test\r\n';
    const csvParse = await reqJson(baseUrl, '/api/personal/keychain/import/parse', {
      method: 'POST',
      token,
      body: { format: 'auto', content: chromeCsv },
    });
    assert.equal(csvParse.status, 200);
    assert.equal(csvParse.json.detectedFormat, 'chrome_csv');
    assert.equal(csvParse.json.count, 2);
    assert.ok(csvParse.json.batchId);
    assert.ok(!csvParse.text.includes('CF#Pass,123'), 'Import preview must NEVER return plaintext passwords!');
    assert.ok(csvParse.json.entries[1].duplicateOfTitle, 'Duplicate entry must be flagged');

    const csvCommit = await reqJson(baseUrl, '/api/personal/keychain/import/commit', {
      method: 'POST',
      token,
      body: {
        batchId: csvParse.json.batchId,
        selectedTempIds: csvParse.json.entries.map((e) => e.tempId),
        skipDuplicates: true,
      },
    });
    assert.equal(csvCommit.status, 200);
    assert.equal(csvCommit.json.importedCount, 1);
    assert.equal(csvCommit.json.skippedCount, 1);

    // Verify imported Cloudflare entry decrypted properly including multiline note
    const cfSearch = await reqJson(baseUrl, '/api/personal/keychain/items?q=cloudflare', { token });
    assert.equal(cfSearch.json.items.length, 1);
    const cfReveal = await reqJson(baseUrl, `/api/personal/keychain/items/${cfSearch.json.items[0].id}/reveal`, {
      method: 'POST',
      token,
      body: { field: 'all', reason: 'view' },
    });
    assert.equal(cfReveal.json.data.secret, 'CF#Pass,123');
    assert.ok(cfReveal.json.data.notes.includes('Line 2'));

    // Bitwarden JSON parse & commit
    const bwJson = JSON.stringify({
      folders: [{ id: 'f1', name: 'Homelab' }],
      items: [
        {
          type: 1,
          folderId: 'f1',
          name: 'PVE Node 1',
          notes: 'Proxmox root login',
          login: {
            username: 'root@pam',
            password: 'BW_Secret_Password_42',
            totp: 'OTPSEED123',
            uris: [{ uri: 'https://pve.home.lan:8006' }],
          },
        },
      ],
    });
    const bwParse = await reqJson(baseUrl, '/api/personal/keychain/import/parse', {
      method: 'POST',
      token,
      body: { format: 'auto', content: bwJson },
    });
    assert.equal(bwParse.status, 200);
    assert.equal(bwParse.json.detectedFormat, 'bitwarden_json');
    assert.ok(!bwParse.text.includes('BW_Secret_Password_42'));
    const bwCommit = await reqJson(baseUrl, '/api/personal/keychain/import/commit', {
      method: 'POST',
      token,
      body: { batchId: bwParse.json.batchId, selectedTempIds: [bwParse.json.entries[0].tempId] },
    });
    assert.equal(bwCommit.status, 200);
    assert.equal(bwCommit.json.importedCount, 1);

    // 1Password JSON parse & commit
    const opJson = JSON.stringify({
      items: [
        {
          title: 'Tailscale API Token',
          category: 'API_CREDENTIAL',
          urls: [{ href: 'https://api.tailscale.com' }],
          fields: [
            { purpose: 'USERNAME', value: 'ts-admin' },
            { purpose: 'PASSWORD', value: 'tskey-api-1PasswordSecret99' },
          ],
          notesPlain: 'Managed API key',
          tags: ['network'],
        },
      ],
    });
    const opParse = await reqJson(baseUrl, '/api/personal/keychain/import/parse', {
      method: 'POST',
      token,
      body: { format: 'onepassword_json', content: opJson },
    });
    assert.equal(opParse.status, 200);
    assert.equal(opParse.json.detectedFormat, 'onepassword_json');
    assert.ok(!opParse.text.includes('tskey-api-1PasswordSecret99'));
    const opCommit = await reqJson(baseUrl, '/api/personal/keychain/import/commit', {
      method: 'POST',
      token,
      body: { batchId: opParse.json.batchId, selectedTempIds: [opParse.json.entries[0].tempId] },
    });
    assert.equal(opCommit.status, 200);
    assert.equal(opCommit.json.importedCount, 1);

    // -----------------------------------------------------------------------
    // 5. Selective Non-Destructive Migration (Personal Notes & Legacy Vault)
    // -----------------------------------------------------------------------
    const seededNote = app.db.createPersonalNote({
      title: '阿里云服务器登录信息 #cloud',
      body: '网址：https://ecs.aliyun.com\n账号：ops-admin\n密码：Aliyun#NotePass2026',
    });
    app.vault.upsertSecret({
      keyName: 'my_nas_token',
      label: '群晖 NAS Token',
      category: 'token',
      targetHost: 'https://nas.home.lan:5001',
      value: 'VaultPlainSecret_NAS_7788',
      source: 'manual',
    });

    const migSources = await reqJson(baseUrl, '/api/personal/keychain/migrate/sources', { token });
    assert.equal(migSources.status, 200);
    assert.ok(!migSources.text.includes('Aliyun#NotePass2026'), 'Migrate sources must NEVER leak note password');
    assert.ok(!migSources.text.includes('VaultPlainSecret_NAS_7788'), 'Migrate sources must NEVER leak vault secret');
    const noteCandidate = migSources.json.notes.find((n) => n.id === seededNote.id);
    assert.ok(noteCandidate);
    assert.equal(noteCandidate.looksLikeCredential, true);
    const vaultCandidate = migSources.json.vaultKeys.find((v) => v.keyName === 'my_nas_token');
    assert.ok(vaultCandidate);
    assert.equal(vaultCandidate.isSystemKey, false);

    const migCommit = await reqJson(baseUrl, '/api/personal/keychain/migrate/commit', {
      method: 'POST',
      token,
      body: { noteIds: [seededNote.id], vaultKeyNames: ['my_nas_token'] },
    });
    assert.equal(migCommit.status, 200);
    assert.equal(migCommit.json.migratedCount, 2);

    // Confirm non-destructive: original note & vault secret still exist!
    assert.ok(app.db.getPersonalNote(seededNote.id), 'Original personal note must remain intact');
    assert.ok(app.vault.getSecretMeta('my_nas_token'), 'Original vault secret must remain intact');

    // Confirm migrated items decrypted accurately in Keychain
    const migNoteSearch = await reqJson(baseUrl, '/api/personal/keychain/items?q=阿里云', { token });
    assert.equal(migNoteSearch.json.items.length, 1);
    const migNoteReveal = await reqJson(baseUrl, `/api/personal/keychain/items/${migNoteSearch.json.items[0].id}/reveal`, {
      method: 'POST',
      token,
      body: { field: 'all', reason: 'view' },
    });
    assert.equal(migNoteReveal.json.data.username, 'ops-admin');
    assert.equal(migNoteReveal.json.data.secret, 'Aliyun#NotePass2026');

    const migVaultSearch = await reqJson(baseUrl, '/api/personal/keychain/items?q=群晖', { token });
    assert.equal(migVaultSearch.json.items.length, 1);
    const migVaultReveal = await reqJson(baseUrl, `/api/personal/keychain/items/${migVaultSearch.json.items[0].id}/reveal`, {
      method: 'POST',
      token,
      body: { field: 'secret', reason: 'view' },
    });
    assert.equal(migVaultReveal.json.data.secret, 'VaultPlainSecret_NAS_7788');

    // -----------------------------------------------------------------------
    // 6. Zero-Plaintext MCP Tools + Zero Empty Strings in Any Tool `enum`
    // -----------------------------------------------------------------------
    const effectiveTools = app.pluginHost.mcpHub.listEffectiveTools({
      roleId: 'guardian',
      pluginIdFilter: 'personal-keychain',
    });
    assert.equal(effectiveTools.length, 5, 'Must register all 5 keychain MCP tools');
    for (const tool of effectiveTools) {
      assertNoEmptyEnumStrings(tool.inputSchema, tool.name);
    }

    // 6a) keychain_search (zero plaintext)
    const mcpSearch = await app.pluginHost.mcpHub.callTool(
      'keychain_search',
      { query: 'github' },
      { roleId: 'chief' }
    );
    assert.equal(mcpSearch.ok, true);
    assert.equal(mcpSearch.result.items.length, 1);
    assert.ok(!JSON.stringify(mcpSearch).includes(secretPw));

    // 6b) keychain_get_meta (zero plaintext)
    const mcpMeta = await app.pluginHost.mcpHub.callTool(
      'keychain_get_meta',
      { itemId: ghId },
      { roleId: 'chief' }
    );
    assert.equal(mcpMeta.ok, true);
    assert.equal(mcpMeta.result.item.hasSecret, true);
    assert.deepEqual(mcpMeta.result.item.customFieldNames, ['恢复邮箱']);
    assert.ok(!JSON.stringify(mcpMeta).includes(secretPw));

    // 6c) keychain_propose_save -> pending proposal -> user approves in Keychain UI
    const propSecret = 'Proposed_API_Secret_XYZ_888';
    const mcpProp = await app.pluginHost.mcpHub.callTool(
      'keychain_propose_save',
      {
        action: 'create',
        title: 'Local Echo API',
        category: 'api_token',
        siteUrl: echoBaseUrl,
        username: 'echo-user',
        secret: propSecret,
        tags: ['broker-test'],
        reason: 'Agent detected new local API token',
      },
      { roleId: 'chief' }
    );
    assert.equal(mcpProp.ok, true);
    assert.ok(!JSON.stringify(mcpProp).includes(propSecret), 'Proposal MCP response must NEVER echo secret');
    const proposalId = mcpProp.result.proposal.id;

    // Pending proposal visible in UI API (zero plaintext)
    const propList = await reqJson(baseUrl, '/api/personal/keychain/proposals?status=pending', { token });
    assert.equal(propList.status, 200);
    assert.equal(propList.json.proposals.length, 1);
    assert.ok(!propList.text.includes(propSecret));

    // Approve proposal -> materializes real keychain item
    const approveRes = await reqJson(baseUrl, `/api/personal/keychain/proposals/${proposalId}/approve`, {
      method: 'POST',
      token,
    });
    assert.equal(approveRes.status, 200);
    const echoItemId = approveRes.json.item.id;

    // Also verify proposal reject wipes secret_blob_enc
    const mcpPropRej = await app.pluginHost.mcpHub.callTool(
      'keychain_propose_save',
      {
        action: 'create',
        title: 'Rejected Secret Proposal',
        category: 'other',
        secret: 'ShouldBeWipedOnReject_999',
        reason: 'test reject flow',
      },
      { roleId: 'chief' }
    );
    assert.equal(mcpPropRej.ok, true);
    const rejRes = await reqJson(baseUrl, `/api/personal/keychain/proposals/${mcpPropRej.result.proposal.id}/reject`, {
      method: 'POST',
      token,
    });
    assert.equal(rejRes.status, 200);
    assert.equal(rejRes.json.proposal.status, 'rejected');

    // Verify DELETE item & global /audit endpoint
    const delRes = await reqJson(baseUrl, `/api/personal/keychain/items/${unpinned7.json.item.id}`, {
      method: 'DELETE',
      token,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);

    const globalAudit = await reqJson(baseUrl, '/api/personal/keychain/audit?limit=50', { token });
    assert.equal(globalAudit.status, 200);
    assert.ok(globalAudit.json.logs.some((l) => l.action === 'delete'));
    assert.ok(globalAudit.json.logs.some((l) => l.action === 'proposal_reject'));
    assert.ok(!globalAudit.text.includes('ShouldBeWipedOnReject_999'));

    // 6d) keychain_broker_http: SSRF block + real credential injection + 100% scrubbing
    await assert.rejects(
      () =>
        app.pluginHost.mcpHub.callTool(
          'keychain_broker_http',
          { itemId: echoItemId, url: 'http://169.254.169.254/latest/meta-data/' },
          { roleId: 'chief' }
        ),
      /SSRF|元数据|链路本地/
    );

    // Loopback URL blocked for item whose siteUrl is github.com (domain mismatch)
    await assert.rejects(
      () =>
        app.pluginHost.mcpHub.callTool(
          'keychain_broker_http',
          { itemId: ghId, url: `${echoBaseUrl}/ssrf-test` },
          { roleId: 'chief' }
        ),
      /SSRF|回环/
    );

    // Loopback URL ALLOWED when item's siteUrl explicitly matches 127.0.0.1, AND secret is injected & scrubbed!
    const brokerRes = await app.pluginHost.mcpHub.callTool(
      'keychain_broker_http',
      {
        itemId: echoItemId,
        url: `${echoBaseUrl}/v1/check`,
        method: 'GET',
        injectAs: 'bearer',
      },
      { roleId: 'chief' }
    );
    assert.equal(brokerRes.ok, true);
    assert.equal(brokerRes.result.status, 200);
    assert.equal(capturedAuthHeader, `Bearer ${propSecret}`, 'Outbound request must carry real decrypted Bearer token');
    assert.ok(
      !JSON.stringify(brokerRes).includes(propSecret),
      'keychain_broker_http MUST scrub secret plaintext from returned body & headers'
    );
    assert.ok(brokerRes.result.body.includes('[REDACTED:KEYCHAIN]'));

    // 6e) keychain_request_lease: ONLY guardian allowed, TTL capped at 120s
    await assert.rejects(
      () =>
        app.pluginHost.mcpHub.callTool(
          'keychain_request_lease',
          { itemId: ghId, purpose: 'deploy check', ttlSec: 60 },
          { roleId: 'chief' }
        ),
      /guardian/
    );

    const leaseRes = await app.pluginHost.mcpHub.callTool(
      'keychain_request_lease',
      { itemId: ghId, purpose: 'emergency rotation', ttlSec: 300 },
      { roleId: 'guardian' }
    );
    assert.equal(leaseRes.ok, true);
    assert.equal(leaseRes.result.lease.ttlSec, 120, 'Lease TTL must be capped at 120 seconds');
    assert.equal(leaseRes.result.lease.singleUse, true);
    assert.ok(!JSON.stringify(leaseRes).includes(secretPw), 'Lease must NEVER expose underlying password plaintext');

    // -----------------------------------------------------------------------
    // 7. Brute-force 10-attempt lockout verification (done at end so earlier calls stay unlocked)
    // -----------------------------------------------------------------------
    await reqJson(baseUrl, '/api/personal/keychain/pin/lock', { method: 'POST', token });
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      const r = await reqJson(baseUrl, '/api/personal/keychain/pin/unlock', {
        method: 'POST',
        token,
        body: { pin: `wrong-${attempt}` },
      });
      assert.equal(r.status, 401);
      assert.equal(r.json.remainingAttempts, 10 - attempt);
    }
    const lockoutRes = await reqJson(baseUrl, '/api/personal/keychain/pin/unlock', {
      method: 'POST',
      token,
      body: { pin: 'wrong-10' },
    });
    assert.equal(lockoutRes.status, 429);
    assert.equal(lockoutRes.json.remainingAttempts, 0);
    assert.ok(lockoutRes.json.lockedUntil, '10th failed attempt must set lockedUntil');
  } finally {
    await closeServer(echoServer);
    await app.stop();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});
