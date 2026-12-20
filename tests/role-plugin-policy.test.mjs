import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { loadConfig } from '../server/config.mjs';
import { HubDatabase } from '../server/db.mjs';
import { AuthManager } from '../server/auth.mjs';
import { DshAdapter } from '../server/adapters/dsh.mjs';
import { createPersonalLockManager } from '../server/routes/personal.mjs';
import { sendError } from '../server/http-utils.mjs';
import {
  createMcpToken,
  ensureMcpSchema,
  handleMcpRoutes,
} from '../server/routes/mcp.mjs';
import {
  ALL_EXTERNAL_MCPS,
  ALL_HOMENET_SCOPES,
  BUILTIN_MODULE_PLUGINS,
  CORE_HUB_SCOPES,
  CORE_HUB_SCOPES_META,
  ROLE_MCP_SETTING_KEY,
  buildRolePluginCatalog,
  collectAllowedExternalMcpIds,
  getDefaultRoleMcpPolicy,
  isPluginAllowedForRole,
  isValidExternalMcpId,
  loadRoleMcpPolicy,
  normalizePluginId,
  normalizeRoleMcpPolicy,
  resolveEffectiveScopesForRole,
  saveRoleMcpPolicy,
} from '../server/lib/role-mcp-policy.mjs';
import {
  buildRolePluginMatrixDiffStats,
  renderRolePluginPermissionSection,
} from '../public/js/components/role-plugin-matrix.js';

function makeTempTestHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-role-plugin-'));
  const config = loadConfig({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: tmpDir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: 'test-plugin-policy-admin-token-999',
  });

  const db = new HubDatabase(config);
  const auth = new AuthManager(config, db);
  const dsh = new DshAdapter(config, db);
  const personalLock = createPersonalLockManager(db);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const user = auth.authenticateRequest(req);
      const ctx = {
        req,
        res,
        url,
        pathname,
        config,
        db,
        auth,
        dsh,
        personalLock,
        user,
        startedAt: Date.now() - 1000,
      };
      const handled = await handleMcpRoutes(ctx);
      if (handled !== false) return;
      sendError(res, 404, 'Not found');
    } catch (err) {
      sendError(res, Number(err?.statusCode || 500), err?.message || 'Internal error', err?.extra || {});
    }
  });

  return { tmpDir, config, db, server };
}

describe('Pluginized Role Permission Policy (Two-Layer Model & Dynamic Catalog)', () => {
  let harness;
  let baseUrl;
  let fullScopeRawToken;

  before(async () => {
    harness = makeTempTestHarness();
    ensureMcpSchema(harness.db);
    fullScopeRawToken = createMcpToken(harness.db, {
      name: 'plugin-policy-full-token',
      scopes: [...ALL_HOMENET_SCOPES],
    }).rawToken;

    await new Promise((resolve) => {
      harness.server.listen(0, '127.0.0.1', resolve);
    });
    const addr = harness.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => harness.server.close(resolve));
    try {
      harness.db.close?.();
    } catch {
      // ignore
    }
    fs.rmSync(harness.tmpDir, { recursive: true, force: true });
  });

  test('Layer 1 core scopes & Layer 2 declarative builtin module plugins expose exact metadata', () => {
    assert.deepEqual([...CORE_HUB_SCOPES], ['read', 'write', 'high_risk', 'vault_lease']);
    assert.equal(CORE_HUB_SCOPES_META.length, 4);
    assert.equal(CORE_HUB_SCOPES_META.find((c) => c.key === 'vault_lease')?.isVault, true);

    assert.deepEqual(
      BUILTIN_MODULE_PLUGINS.map((p) => p.id),
      ['personal_notes', 'personal_ledger']
    );
    for (const bp of BUILTIN_MODULE_PLUGINS) {
      assert.equal(bp.kind, 'builtin');
      assert.equal(bp.category, '个人空间');
      assert.ok(bp.scopeKey);
      assert.ok(Array.isArray(bp.defaultRoles));
    }

    const defaults = getDefaultRoleMcpPolicy();
    assert.deepEqual(defaults.chief.coreScopes, ['read', 'write']);
    assert.deepEqual(defaults.chief.plugins, [
      'personal_notes',
      'personal_ledger',
      'fnos',
      'gitlab',
      'github',
      'gmail',
      'media-hub',
    ]);
    assert.deepEqual(defaults.chief.homenetScopes, [
      'read',
      'write',
      'personal_notes',
      'personal_ledger',
    ]);
    assert.deepEqual(defaults.guardian.coreScopes, ['read', 'write', 'vault_lease']);
    assert.deepEqual(defaults.guardian.plugins, ['fnos', 'gitlab', 'github']);
  });

  test('loads legacy persisted role_mcp_policy (homenetScopes + externalMcps only) with full backward compatibility', () => {
    const legacyPayload = {
      developer: {
        homenetScopes: ['read', 'write', 'personal_notes'],
        externalMcps: ['gitlab', 'github', 'notion-workspace'],
      },
      office: {
        homenetScopes: ['read', 'personal_ledger'],
        externalMcps: ['gmail'],
      },
    };
    harness.db.db
      .prepare(
        `INSERT INTO settings (key, value_json) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
      )
      .run(ROLE_MCP_SETTING_KEY, JSON.stringify(legacyPayload));

    const loaded = loadRoleMcpPolicy(harness.db);
    assert.deepEqual(loaded.developer.coreScopes, ['read', 'write']);
    assert.deepEqual(loaded.developer.plugins, ['personal_notes', 'gitlab', 'github', 'notion-workspace']);
    assert.deepEqual(loaded.developer.homenetScopes, ['read', 'write', 'personal_notes']);
    assert.deepEqual(loaded.developer.externalMcps, ['gitlab', 'github', 'notion-workspace']);

    assert.deepEqual(loaded.office.coreScopes, ['read']);
    assert.deepEqual(loaded.office.plugins, ['personal_ledger', 'gmail']);
    assert.deepEqual(loaded.office.homenetScopes, ['read', 'personal_ledger']);

    // Unmentioned roles keep least-privilege defaults
    assert.deepEqual(loaded.guardian.coreScopes, ['read', 'write', 'vault_lease']);
    assert.equal(isPluginAllowedForRole(harness.db, 'developer', 'notion-workspace'), true);
    assert.equal(isPluginAllowedForRole(harness.db, 'developer', 'personal_notes'), true);
    assert.equal(isPluginAllowedForRole(harness.db, 'developer', 'personal_ledger'), false);
  });

  test('preserves dynamic newly-installed external MCP IDs across normalize, save, and reload', () => {
    const dynamicPolicy = {
      researcher: {
        coreScopes: ['read'],
        plugins: ['personal_notes', 'github', 'feishu-docs', 'custom-a1b2c3d4', 'mcp.weather_v2'],
      },
    };

    const saved = saveRoleMcpPolicy(harness.db, dynamicPolicy);
    assert.deepEqual(saved.researcher.coreScopes, ['read']);
    assert.deepEqual(saved.researcher.homenetScopes, ['read', 'personal_notes']);
    assert.deepEqual(saved.researcher.externalMcps, [
      'github',
      'feishu-docs',
      'custom-a1b2c3d4',
      'mcp.weather_v2',
    ]);
    assert.deepEqual(saved.researcher.plugins, [
      'personal_notes',
      'github',
      'feishu-docs',
      'custom-a1b2c3d4',
      'mcp.weather_v2',
    ]);

    const reloaded = loadRoleMcpPolicy(harness.db);
    assert.deepEqual(reloaded.researcher, saved.researcher);

    // Runtime scope resolution reflects builtin plugin personal_notes synced to homenetScopes
    const effective = resolveEffectiveScopesForRole(
      harness.db,
      'researcher',
      ALL_HOMENET_SCOPES
    );
    assert.deepEqual(effective, ['read', 'personal_notes']);
  });

  test('rejects dangerous keys, excluded core IDs, and unsafe plugin/role identifiers', () => {
    assert.equal(normalizePluginId('__proto__'), '');
    assert.equal(normalizePluginId('constructor'), '');
    assert.equal(normalizePluginId('prototype'), '');
    assert.equal(normalizePluginId('homenet'), '');
    assert.equal(normalizePluginId('dsh-remote-mcp'), '');
    assert.equal(normalizePluginId('../etc/passwd'), '');
    assert.equal(normalizePluginId('bad plugin!'), '');
    assert.equal(normalizePluginId('-leading-dash'), '');
    assert.equal(normalizePluginId('custom-1a2b3c4d'), 'custom-1a2b3c4d');
    assert.equal(isValidExternalMcpId('personal_notes'), false);
    assert.equal(isValidExternalMcpId('read'), false);
    assert.equal(isValidExternalMcpId('feishu.bot_1'), true);

    const polluted = JSON.parse(
      '{"__proto__":{"coreScopes":["vault_lease"]},"constructor":{"coreScopes":["high_risk"]},"developer":{"coreScopes":["read","__proto__","invalid_scope"],"plugins":["personal_notes","homenet","dsh-remote-mcp","__proto__","../evil","valid-plugin"]}}'
    );
    const normalized = normalizeRoleMcpPolicy(polluted);

    assert.equal(Object.prototype.hasOwnProperty.call(normalized, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(normalized, 'constructor'), false);
    assert.deepEqual(normalized.developer.coreScopes, ['read']);
    assert.deepEqual(normalized.developer.plugins, ['personal_notes', 'valid-plugin']);
    assert.deepEqual(normalized.developer.homenetScopes, ['read', 'personal_notes']);
    assert.deepEqual(normalized.developer.externalMcps, ['valid-plugin']);
  });

  test('buildRolePluginCatalog merges builtin plugins + installed external MCPs + persisted offline IDs cleanly', () => {
    const installed = [
      { id: 'homenet', name: 'Kuro Hub 内置工具', status: 'online' },
      { id: 'dsh-remote-mcp', name: '12 号机外部 MCP 服务', status: 'offline' },
      {
        id: 'fnos',
        name: '飞牛 NAS（fnOS）',
        status: 'online',
        statusLabel: '运行中',
        toolsSummary: ['系统状态', '存储卷', '文件检索'],
      },
      {
        id: 'custom-9f8e7d6c',
        name: '家庭相册 MCP',
        description: '检索 Immich 相册与人脸标签',
        isCustom: true,
        status: 'online',
        statusLabel: '192.168.31.12:8090/mcp',
        toolsSummary: ['搜索相册', '最近照片'],
      },
    ];
    const policy = normalizeRoleMcpPolicy({
      developer: {
        coreScopes: ['read'],
        plugins: ['gitlab', 'legacy-offline-mcp'],
      },
    });

    const catalog = buildRolePluginCatalog(installed, {
      builtinToolCounts: { personal_notes: 1, personal_ledger: 2 },
      policy,
    });
    const ids = catalog.map((p) => p.id);

    // Excludes homenet and dsh-remote-mcp placeholder
    assert.equal(ids.includes('homenet'), false);
    assert.equal(ids.includes('dsh-remote-mcp'), false);

    // Builtins first with real tool counts
    const notes = catalog.find((p) => p.id === 'personal_notes');
    const ledger = catalog.find((p) => p.id === 'personal_ledger');
    assert.equal(notes.kind, 'builtin');
    assert.equal(notes.toolCount, 1);
    assert.equal(ledger.kind, 'builtin');
    assert.equal(ledger.toolCount, 2);

    // Live installed custom MCP included with metadata
    const custom = catalog.find((p) => p.id === 'custom-9f8e7d6c');
    assert.equal(custom.kind, 'external_mcp');
    assert.equal(custom.category, '自定义 MCP');
    assert.equal(custom.installed, true);
    assert.equal(custom.toolCount, 2);
    assert.equal(custom.status, 'online');

    // Persisted offline MCP kept visible so admin can revoke it
    const legacy = catalog.find((p) => p.id === 'legacy-offline-mcp');
    assert.equal(legacy.kind, 'external_mcp');
    assert.equal(legacy.installed, false);
    assert.equal(legacy.status, 'offline');

    const allowedSet = collectAllowedExternalMcpIds(installed, policy);
    assert.equal(allowedSet.has('custom-9f8e7d6c'), true);
    assert.equal(allowedSet.has('legacy-offline-mcp'), true);
    assert.equal(allowedSet.has('homenet'), false);
  });

  test('GET/PUT /api/mcp-admin/role-policy dynamically discovers newly installed MCP servers and enforces synced builtin scopes', async () => {
    const adminHeaders = {
      'Content-Type': 'application/json',
      'X-Admin-Token': harness.config.adminToken,
    };

    // Reset to clean defaults first
    const resetInit = await fetch(`${baseUrl}/api/mcp-admin/role-policy`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ reset: true }),
    });
    assert.equal(resetInit.status, 200);

    // Install a new custom external MCP server via POST /api/mcp-admin/servers
    const createSrvRes = await fetch(`${baseUrl}/api/mcp-admin/servers`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: '飞书多维表格 MCP',
        endpoint: 'https://192.168.31.12:9443/mcp',
        description: '查询和写入飞书多维表格记录',
        toolsSummary: ['查表', '写记录', '建视图'],
      }),
    });
    assert.equal(createSrvRes.status, 201);
    const createdSrv = (await createSrvRes.json()).server;
    assert.ok(createdSrv?.id?.startsWith('custom-'));

    // GET /api/mcp-admin/role-policy now exposes pluginCatalog & coreScopesMeta & dynamic custom server
    const getRes = await fetch(`${baseUrl}/api/mcp-admin/role-policy`, {
      headers: { 'X-Admin-Token': harness.config.adminToken },
    });
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();

    assert.equal(getData.ok, true);
    assert.equal(getData.coreScopesMeta.length, 4);
    assert.ok(Array.isArray(getData.pluginCatalog));
    assert.ok(getData.allExternalMcps.includes(createdSrv.id));
    for (const canonical of ALL_EXTERNAL_MCPS) {
      assert.ok(getData.allExternalMcps.includes(canonical));
    }

    const customPlugin = getData.pluginCatalog.find((p) => p.id === createdSrv.id);
    assert.ok(customPlugin, 'Newly installed custom MCP must appear in pluginCatalog');
    assert.equal(customPlugin.kind, 'external_mcp');
    assert.equal(customPlugin.name, '飞书多维表格 MCP');
    assert.equal(customPlugin.toolCount, 3);
    assert.equal(customPlugin.installed, true);

    // PUT /api/mcp-admin/role-policy grants the newly installed custom MCP + personal_notes to creator,
    // while filtering out fabricated uninstalled ID 'ghost_uninstalled_mcp'
    const putRes = await fetch(`${baseUrl}/api/mcp-admin/role-policy`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        policyFormat: 'pluginized',
        policy: {
          creator: {
            coreScopes: ['read'],
            plugins: ['personal_notes', createdSrv.id, 'ghost_uninstalled_mcp'],
          },
        },
      }),
    });
    assert.equal(putRes.status, 200);
    const putData = await putRes.json();
    assert.deepEqual(putData.policy.creator.coreScopes, ['read']);
    assert.deepEqual(putData.policy.creator.plugins, ['personal_notes', createdSrv.id]);
    assert.deepEqual(putData.policy.creator.homenetScopes, ['read', 'personal_notes']);
    assert.deepEqual(putData.policy.creator.externalMcps, [createdSrv.id]);

    // Verify runtime MCP tools/list immediately sees personal_notes_manage for creator!
    const rpcRes = await fetch(`${baseUrl}/api/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullScopeRawToken}`,
        'X-Homenet-Role': 'creator',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 901, method: 'tools/list' }),
    });
    assert.equal(rpcRes.status, 200);
    const rpcJson = await rpcRes.json();
    const creatorTools = new Set(rpcJson.result.tools.map((t) => t.name));
    assert.equal(creatorTools.has('personal_notes_manage'), true);
    assert.equal(creatorTools.has('personal_ledger_read'), false);

    // Reload via GET confirms dynamic custom MCP survived persistence
    const reloadRes = await fetch(`${baseUrl}/api/mcp-admin/role-policy`, {
      headers: { 'X-Admin-Token': harness.config.adminToken },
    });
    const reloadData = await reloadRes.json();
    assert.deepEqual(reloadData.policy.creator.externalMcps, [createdSrv.id]);
    assert.deepEqual(reloadData.policy.creator.plugins, ['personal_notes', createdSrv.id]);
  });

  test('frontend component pure helpers compute diff stats and placeholder HTML cleanly in Node', () => {
    const defaults = getDefaultRoleMcpPolicy();
    const draft = normalizeRoleMcpPolicy({
      developer: {
        coreScopes: ['read', 'write'], // +1 core diff
        plugins: ['personal_notes', 'gitlab', 'github'], // +1 plugin diff
      },
    });
    const catalog = buildRolePluginCatalog([], { policy: draft });
    const stats = buildRolePluginMatrixDiffStats(
      draft,
      defaults,
      catalog,
      Object.keys(defaults),
      [...CORE_HUB_SCOPES]
    );
    assert.equal(stats.coreDiffCount, 1);
    assert.equal(stats.pluginDiffCount, 1);
    assert.equal(stats.totalDiffCount, 2);
    assert.equal(stats.diffPluginIds.has('personal_notes'), true);
    assert.equal(stats.diffPluginIds.has('gitlab'), false);

    const placeholder = renderRolePluginPermissionSection({ id: 'myMatrixHost' });
    assert.ok(placeholder.includes('id="myMatrixHost"'));
    assert.ok(placeholder.includes('rpm-mount-host'));
  });
});
