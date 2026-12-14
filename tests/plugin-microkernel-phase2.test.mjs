import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';

function makeTmpDir(prefix = 'kuro-phase2-') {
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

test('Phase 2 Zero-Core-Edit Proof: drop-in self-contained plugin runs isolated DB, API route, static assets, jobs, health, MCP & webhook with ZERO core edits', async () => {
  const tmpDataDir = makeTmpDir('kuro-p2-data-');
  const tmpExtRoot = makeTmpDir('kuro-p2-ext-');
  const pluginDir = path.join(tmpExtRoot, 'demo-zero-core');
  fs.mkdirSync(path.join(pluginDir, 'public'), { recursive: true });

  fs.writeFileSync(
    path.join(pluginDir, 'README.md'),
    '# Demo Zero Core\n\n## 1. 简介与协议类型\n零主框架改动证明插件。\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(pluginDir, 'public', 'view.js'),
    'export async function renderView(host) { host.textContent = "Zero-Core View"; }\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(pluginDir, 'public', 'style.css'),
    '.demo-zero-core { color: #0a84ff; }\n',
    'utf8'
  );
  fs.writeFileSync(path.join(pluginDir, 'public', '.secret'), 'SHOULD_NEVER_BE_SERVED', 'utf8');

  fs.writeFileSync(
    path.join(pluginDir, 'manifest.mjs'),
    `
export default {
  id: 'demo-zero-core',
  version: '1.0.0',
  protocol: 'native-fullstack',
  name: '零侵入验证插件',
  description: '用于证明不改主框架即可独立拥有隔离库、路由、资产、任务、健康、MCP与Webhook',
  category: 'extension',
  defaultEnabled: true,
  provides: ['demo.zero-core'],
  storage: { mode: 'plugin-dir' },
  migrations: [
    {
      version: 1,
      name: 'init_demo_items',
      sql: 'CREATE TABLE IF NOT EXISTS demo_items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL);'
    }
  ],
  routePrefixes: ['/api/demo-zero-core'],
  async handleRoute(ctx) {
    const { pathname, req, res, pluginCtx } = ctx;
    if (pathname === '/api/demo-zero-core/ping' && req.method === 'GET') {
      pluginCtx.pluginDb.prepare('INSERT INTO demo_items (title) VALUES (?)').run('ping-ok');
      const row = pluginCtx.pluginDb.prepare('SELECT COUNT(*) AS cnt FROM demo_items').get();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, count: Number(row.cnt), dbPath: pluginCtx.storage.dbPath }));
      return true;
    }
    return false;
  },
  jobs: [
    {
      id: 'boot-probe',
      intervalMs: 600000,
      runOnBoot: true,
      async run(pluginCtx) {
        pluginCtx.pluginDb.prepare('INSERT INTO demo_items (title) VALUES (?)').run('boot-job');
      }
    }
  ],
  async healthCheck(pluginCtx) {
    const row = pluginCtx.pluginDb.prepare('SELECT COUNT(*) AS cnt FROM demo_items').get();
    return { status: 'healthy', detail: 'items=' + row.cnt };
  },
  nav: {
    zone: 'panel-group',
    group: { id: 'tools', title: '效率工具', tone: 'teal', order: 40 },
    items: [
      {
        viewId: 'demo-zero-core',
        name: '零侵入插件',
        shortName: '零侵入',
        order: 5,
        icon: { type: 'emoji', value: '🧩', tone: 'teal' },
        render: {
          mode: 'native-esm',
          entry: '/plugin-assets/demo-zero-core/view.js',
          styles: ['/plugin-assets/demo-zero-core/style.css'],
        },
      },
    ],
  },
  homeWidgets: [
    {
      id: 'demo-kpi',
      title: '零侵入指标',
      defaultEnabled: true,
      slot: 'hero-kpi',
      order: 99,
      size: 'sm',
      renderMode: 'template-card',
      template: 'stat-kpi',
    },
  ],
  mcp: {
    enabledByDefault: true,
    mode: 'in-process',
    namespace: 'demo_zero_core',
    systemHint: '测试零侵入插件 MCP 能力',
    policy: { scopeKey: 'plugin:demo-zero-core', defaultRoles: ['chief'] },
    tools: [
      {
        name: 'echo_note',
        title: '写入并统计隔离库记录',
        description: 'Write a record to isolated plugin DB and return count',
        riskLevel: 'read',
        approvalMode: 'auto',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        async execute(args, pluginCtx) {
          pluginCtx.pluginDb.prepare('INSERT INTO demo_items (title) VALUES (?)').run(String(args?.text || 'mcp'));
          const row = pluginCtx.pluginDb.prepare('SELECT COUNT(*) AS cnt FROM demo_items').get();
          return { ok: true, echoed: String(args?.text || 'mcp'), totalRows: Number(row.cnt) };
        }
      }
    ]
  },
  agent: {
    proactiveSource: {
      enabled: true,
      sourceId: 'demo_zero_core_hook',
      label: '零侵入告警源',
      triggerMode: 'webhook',
      defaultAutonomy: 'propose',
    }
  }
};
`,
    'utf8'
  );

  const token = 'phase2-admin-token';
  const app = createApp({
    DATA_DIR: tmpDataDir,
    EXTENSIONS_DIR: tmpExtRoot,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'true',
    ADMIN_TOKEN: token,
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
  });
  await app.pluginHostReady;
  const baseUrl = await startServer(app.server);

  try {
    // 1. All 15 built-in plugins + 1 drop-in extension loaded
    const listRes = await reqJson(baseUrl, '/api/plugins', { token });
    assert.equal(listRes.status, 200);
    const plugins = listRes.json.plugins || [];
    assert.ok(plugins.length >= 16, `expected >=16 plugins, got ${plugins.length}`);
    for (const builtinId of ['vault', 'model-gateway', 'agent-chat', 'portal', 'iconhub', 'personal-notes', 'pve', 'logs', 'backup']) {
      assert.ok(plugins.some((p) => p.id === builtinId), `missing built-in plugin ${builtinId}`);
    }
    const demoMeta = plugins.find((p) => p.id === 'demo-zero-core');
    assert.ok(demoMeta, 'drop-in extension plugin must be auto-discovered');
    assert.equal(demoMeta.storage?.storageMode, 'plugin-dir');

    // 2. README API returns plugin's own README.md
    const readmeRes = await reqJson(baseUrl, '/api/plugins/demo-zero-core/readme', { token });
    assert.equal(readmeRes.status, 200);
    assert.ok(String(readmeRes.json.content || '').includes('零主框架改动证明插件'));
    const vaultReadme = await reqJson(baseUrl, '/api/plugins/vault/readme', { token });
    assert.equal(vaultReadme.status, 200);
    assert.ok(String(vaultReadme.json.content || '').length > 100);

    // 3. Custom backend route works & writes ONLY to plugin's own isolated SQLite file in pluginDir/data/
    const pingRes = await reqJson(baseUrl, '/api/demo-zero-core/ping', { token });
    assert.equal(pingRes.status, 200);
    assert.equal(pingRes.json.ok, true);
    assert.ok(pingRes.json.count >= 1);
    const expectedDbPath = path.join(pluginDir, 'data', 'demo-zero-core.sqlite');
    assert.equal(path.resolve(pingRes.json.dbPath), path.resolve(expectedDbPath));
    assert.ok(fs.existsSync(expectedDbPath), 'isolated plugin sqlite file must exist in plugin deploy dir');

    // Verify Core DB does NOT contain demo_items table (100% physically isolated!)
    const coreTable = app.db.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'demo_items'")
      .get();
    assert.equal(coreTable, undefined, 'plugin table must NEVER pollute Core SQLite');

    // 4. Plugin-hosted static assets served cleanly; dotfiles blocked
    const assetJs = await fetch(`${baseUrl}/plugin-assets/demo-zero-core/view.js`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(assetJs.status, 200);
    assert.ok((await assetJs.text()).includes('Zero-Core View'));

    const dotRes = await fetch(`${baseUrl}/plugin-assets/demo-zero-core/.secret`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.ok([400, 403, 404].includes(dotRes.status), `dotfile must be blocked, got ${dotRes.status}`);

    // 5. Bootstrap delivers dynamic view, styles & home widget
    const bootRes = await reqJson(baseUrl, '/api/plugins/bootstrap', { token });
    assert.equal(bootRes.status, 200);
    assert.ok(bootRes.json.views.some((v) => v.viewId === 'demo-zero-core' && v.render.entry === '/plugin-assets/demo-zero-core/view.js'));
    assert.ok(bootRes.json.homeWidgets.some((w) => w.pluginId === 'demo-zero-core' && w.slot === 'hero-kpi'));

    // 6. Health check dynamically collects plugin health
    const healthRes = await reqJson(baseUrl, '/api/plugins/health', { token });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.json.byId?.['demo-zero-core']?.status, 'healthy');

    // 7. MCP Server automatically inherits plugin tool & executes it!
    const createTok = await reqJson(baseUrl, '/api/mcp-admin/tokens', {
      method: 'POST',
      token,
      body: { name: 'phase2-mcp-test', scopes: ['read', 'write', 'plugin:demo-zero-core'] },
    });
    assert.ok([200, 201].includes(createTok.status), `token create failed: ${createTok.text}`);
    const mcpBearer = createTok.json.rawToken || createTok.json.plainToken || createTok.json.token;

    const mcpList = await reqJson(baseUrl, '/api/mcp', {
      method: 'POST',
      token: mcpBearer,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    assert.equal(mcpList.status, 200);
    const tools = mcpList.json?.result?.tools || [];
    assert.ok(tools.some((t) => t.name === 'demo_zero_core__echo_note'), 'MCP must inherit plugin tool');

    const mcpCall = await reqJson(baseUrl, '/api/mcp', {
      method: 'POST',
      token: mcpBearer,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'demo_zero_core__echo_note', arguments: { text: 'hello-from-mcp' } },
      },
    });
    assert.equal(mcpCall.status, 200);
    const mcpText = mcpCall.json?.result?.content?.[0]?.text || '';
    assert.ok(mcpText.includes('hello-from-mcp'), `expected echoed text, got ${mcpText}`);

    // 8. Proactive webhook requires auth/secret (401 without) and ingests into assistant_events with secret
    const whUnauth = await reqJson(baseUrl, '/api/plugins/demo-zero-core/webhook', {
      method: 'POST',
      body: { id: 'evt-000', title: 'unauth' },
    });
    assert.equal(whUnauth.status, 401);

    const whRes = await reqJson(baseUrl, '/api/plugins/demo-zero-core/webhook', {
      method: 'POST',
      token,
      body: { id: 'evt-001', title: '测试自定义主动告警', summary: '来自零侵入插件的实时事件', severity: 'warn' },
    });
    assert.equal(whRes.status, 200);
    const evRow = app.db.db
      .prepare("SELECT * FROM assistant_events WHERE source = 'demo_zero_core_hook' LIMIT 1")
      .get();
    assert.ok(evRow, 'proactive webhook must ingest into assistant_events');

    // 9. Disable plugin -> MCP tool revoked, route disabled, storage purge guarded while enabled & works after disable
    const purgeBlocked = await reqJson(baseUrl, '/api/plugins/demo-zero-core/storage', {
      method: 'DELETE',
      token,
    });
    assert.equal(purgeBlocked.status, 409);

    const disableRes = await reqJson(baseUrl, '/api/plugins/demo-zero-core/toggle', {
      method: 'POST',
      token,
      body: { enabled: false },
    });
    assert.equal(disableRes.status, 200);

    const mcpListAfter = await reqJson(baseUrl, '/api/mcp', {
      method: 'POST',
      token: mcpBearer,
      body: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
    });
    assert.ok(
      !(mcpListAfter.json?.result?.tools || []).some((t) => t.name === 'demo_zero_core__echo_note'),
      'disabling plugin must instantaneously revoke its MCP tool'
    );

    const purgeOk = await reqJson(baseUrl, '/api/plugins/demo-zero-core/storage', {
      method: 'DELETE',
      token,
    });
    assert.equal(purgeOk.status, 200);
    assert.equal(fs.existsSync(expectedDbPath), false, 'purged plugin isolated DB should be removed');
  } finally {
    await app.stop();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpExtRoot, { recursive: true, force: true });
  }
});

test('Phase 2 E2E: Custom Agent-Interactive Plugin (http-action-bridge -> MCP + Vault), Tab UI Override & Home Bento Resize/Drag Layout', async () => {
  const mockApi = http.createServer((req, res) => {
    if (req.url === '/messages/unread') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          unreadCount: 3,
          authHeaderSeen: req.headers.authorization || '',
          items: [{ id: 'm1', subject: 'Invoice #2026' }],
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const mockUrl = await startServer(mockApi);
  const tmpDataDir = makeTmpDir('kuro-p2-custom-');
  const token = 'phase2-custom-token';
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

  try {
    // 1. Create a customizable Agent-Interactive Mail plugin via Web API (http-action-bridge)
    const createCustom = await reqJson(baseUrl, '/api/plugins/custom', {
      method: 'POST',
      token,
      body: {
        secretValue: 'mail-bridge-secret-8888',
        manifest: {
          id: 'custom-mail-agent',
          protocol: 'http-service',
          name: '自定制邮箱管家',
          description: '通过 HTTP Bridge 将自定义邮件接口自动转为 MCP 工具与首页卡片',
          category: 'extension',
          defaultEnabled: true,
          nav: {
            zone: 'panel-group',
            group: { id: 'tools', title: '效率工具', tone: 'indigo', order: 50 },
            items: [
              {
                viewId: 'custom-mail-agent',
                name: '邮箱管家',
                shortName: '邮箱',
                order: 1,
                icon: { type: 'emoji', value: '📬', tone: 'indigo' },
                render: { mode: 'declarative-page' },
              },
            ],
          },
          homeWidgets: [
            {
              id: 'mail-unread-kpi',
              title: '未读邮件',
              defaultEnabled: true,
              slot: 'hero-kpi',
              order: 15,
              size: 'sm',
              renderMode: 'template-card',
              template: 'stat-kpi',
              dataEndpoint: `${mockUrl}/messages/unread`,
              dataMapping: { valuePath: '$.unreadCount', label: '封未读' },
            },
          ],
          mcp: {
            enabledByDefault: true,
            mode: 'http-action-bridge',
            namespace: 'custom_mail',
            baseUrl: mockUrl,
            policy: { scopeKey: 'plugin:custom-mail-agent', defaultRoles: ['chief', 'office'] },
            actions: [
              {
                name: 'list_unread',
                title: '查看未读邮件',
                description: 'Fetch unread mail count',
                method: 'GET',
                path: '/messages/unread',
                riskLevel: 'read',
                approvalMode: 'auto',
                inputSchema: { type: 'object', properties: {} },
              },
            ],
          },
          agent: {
            proactiveSource: {
              enabled: true,
              sourceId: 'custom_mail_agent',
              label: '自定义邮箱',
              triggerMode: 'poll',
              intervalSec: 300,
              triagePromptHint: '重点关注账单与验证码邮件',
              defaultAutonomy: 'propose',
              redlines: ['delete_permanent'],
            },
            inboxActions: [
              { id: 'check', label: '拉取未读', mcpTool: 'custom_mail__list_unread', riskLevel: 'read' },
            ],
          },
        },
      },
    });
    assert.ok([200, 201].includes(createCustom.status), `custom plugin create failed: ${createCustom.text}`);

    // Verify secret stored in Vault, NOT plaintext in custom_plugins
    const row = app.db.db.prepare('SELECT manifest_json, secret_ref FROM custom_plugins WHERE id = ?').get('custom-mail-agent');
    assert.ok(row.secret_ref.startsWith('vault://'));
    assert.ok(!row.manifest_json.includes('mail-bridge-secret-8888'));

    // Execute auto-bridged MCP tool via /api/plugins/:id/mcp/test & verify secret redaction
    const mcpTest = await reqJson(baseUrl, '/api/plugins/custom-mail-agent/mcp/test', {
      method: 'POST',
      token,
      body: { toolName: 'custom_mail__list_unread', args: {} },
    });
    assert.equal(mcpTest.status, 200, `mcp test failed: ${mcpTest.text}`);
    const outStr = JSON.stringify(mcpTest.json);
    assert.ok(outStr.includes('Invoice #2026'));
    assert.ok(!outStr.includes('mail-bridge-secret-8888'), 'Vault secret must be redacted from tool output');

    // 2. Tab UI Override persistence + reset
    const ovPut = await reqJson(baseUrl, '/api/plugins/portal/ui-override', {
      method: 'PUT',
      token,
      body: {
        customName: '我的导航首页',
        customShortName: '导航',
        customOrder: 1,
        customIcon: { type: 'emoji', value: '🧭', tone: 'blue' },
      },
    });
    assert.equal(ovPut.status, 200);
    const boot1 = await reqJson(baseUrl, '/api/plugins/bootstrap', { token });
    const portalView = boot1.json.views.find((v) => v.viewId === 'homepage');
    assert.equal(portalView?.name, '我的导航首页');

    const ovDel = await reqJson(baseUrl, '/api/plugins/portal/ui-override', { method: 'DELETE', token });
    assert.equal(ovDel.status, 200);

    // 3. Home Bento Resize & Drag Layout + Card Visibility Selection persistence
    const layoutPut = await reqJson(baseUrl, '/api/home-layout', {
      method: 'PUT',
      token,
      body: {
        layout: {
          version: 2,
          cards: {
            'portal:portal-quick-links': { slot: 'main-left', order: 1, size: 'lg', colSpan: 8, rowSpan: 2, hidden: false },
            'personal-notes:quick-notes': { slot: 'main-right', order: 1, size: 'md', colSpan: 4, rowSpan: 1, hidden: true },
          },
        },
      },
    });
    assert.equal(layoutPut.status, 200);
    const layoutGet = await reqJson(baseUrl, '/api/home-layout', { token });
    assert.equal(layoutGet.status, 200);
    assert.equal(layoutGet.json.layout.cards['portal:portal-quick-links'].colSpan, 8);
    assert.equal(layoutGet.json.layout.cards['personal-notes:quick-notes'].hidden, true);
  } finally {
    await app.stop();
    await closeServer(mockApi);
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('Phase 2: One-click installer scripts & README homepage index exist', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const installSh = fs.readFileSync(path.join(root, 'scripts', 'install.sh'), 'utf8');
  const installPs1 = fs.readFileSync(path.join(root, 'scripts', 'install.ps1'), 'utf8');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');

  assert.match(installSh, /\/livez/);
  assert.match(installPs1, /\/livez/);
  assert.match(readme, /scripts\/install\.sh/);
  assert.match(readme, /scripts\/install\.ps1/);
  assert.match(readme, /plugins\/vault\/README\.md/);
  assert.match(readme, /plugins\/model-gateway\/README\.md/);
});

test('All original built-in plugins are enabled by default in bootstrap and preserve per-item nav zones', async () => {
  const tmpDataDir = makeTmpDir('kuro-p2-defaults-');
  const token = 'phase2-defaults-token';
  const app = createApp({
    skipDotEnv: true,
    DATA_DIR: tmpDataDir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: token,
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
  });
  await app.pluginHostReady;
  const baseUrl = await startServer(app.server);

  try {
    const bootRes = await reqJson(baseUrl, '/api/plugins/bootstrap', { token });
    assert.equal(bootRes.status, 200);
    const enabled = new Set(bootRes.json.enabledPluginIds || []);
    for (const id of [
      'portal',
      'iconhub',
      'personal-notes',
      'personal-ledger',
      'pve',
      'vps-sub',
      'mesh',
      'openlucky',
      'gateway',
      'waf',
      'logs',
      'backup',
      'vault',
      'model-gateway',
      'agent-chat',
    ]) {
      assert.ok(enabled.has(id), `expected built-in plugin "${id}" to be enabled by default`);
    }

    const viewsById = new Map((bootRes.json.views || []).map((v) => [v.viewId, v]));
    for (const viewId of ['homepage', 'iconhub', 'notes', 'ledger', 'pve', 'vps-sub', 'mesh', 'openlucky']) {
      const v = viewsById.get(viewId);
      assert.ok(v, `expected built-in work view "${viewId}" in bootstrap`);
      assert.equal(v.hiddenInNav, false, `expected "${viewId}" to be visible in nav`);
    }

    assert.equal(viewsById.get('settings-model-gateway')?.zone, 'settings-tab');
    assert.equal(viewsById.get('agent-usage')?.zone, 'chat-sidebar');

    // Disabling a default-enabled built-in plugin still persists and removes it from bootstrap
    const offRes = await reqJson(baseUrl, '/api/plugins/pve/toggle', {
      method: 'POST',
      token,
      body: { enabled: false },
    });
    assert.equal(offRes.status, 200);
    const bootAfter = await reqJson(baseUrl, '/api/plugins/bootstrap', { token });
    assert.equal((bootAfter.json.enabledPluginIds || []).includes('pve'), false);
    assert.equal((bootAfter.json.views || []).some((v) => v.viewId === 'pve'), false);
  } finally {
    await app.stop();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('Panel Layout SSOT (GET/PUT/DELETE /api/panel-layout), 2-tier uiCategory, manifest settingsUI & live POST /api/plugins/rescan', async () => {
  const tmpDataDir = makeTmpDir('kuro-p2-panel-layout-');
  const tmpExtRoot = makeTmpDir('kuro-p2-panel-ext-');
  const token = 'phase2-panel-layout-token';
  const app = createApp({
    skipDotEnv: true,
    DATA_DIR: tmpDataDir,
    EXTENSIONS_DIR: tmpExtRoot,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: token,
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
  });
  await app.pluginHostReady;
  const baseUrl = await startServer(app.server);

  try {
    // 1. Verify two-tier uiCategory & settingsUI auto-inference across built-in plugins
    const listRes = await reqJson(baseUrl, '/api/plugins', { token });
    assert.equal(listRes.status, 200);
    const byId = new Map((listRes.json.plugins || []).map((p) => [p.id, p]));

    for (const panelId of ['pve', 'portal', 'iconhub', 'openlucky', 'mesh', 'vps-sub', 'personal-notes', 'personal-ledger', 'logs']) {
      const p = byId.get(panelId);
      assert.ok(p, `expected panel plugin ${panelId}`);
      assert.equal(p.uiCategory, 'panel', `${panelId} must be classified as panel`);
      assert.equal(p.uiCategoryLabel, '可见面板插件');
      assert.ok(Array.isArray(p.settingsUI?.tabs), `${panelId} must expose settingsUI.tabs`);
      assert.ok(p.settingsUI.tabs.includes('appearance'), `${panelId} panel plugin must include appearance tab`);
      assert.equal(p.settingsUI.sections?.hasAppearance, true);
    }

    for (const bgId of ['model-gateway', 'vault', 'waf', 'gateway', 'backup', 'agent-chat']) {
      const p = byId.get(bgId);
      assert.ok(p, `expected background plugin ${bgId}`);
      assert.equal(p.uiCategory, 'background', `${bgId} must be classified as background`);
      assert.equal(p.uiCategoryLabel, '后台能力插件');
      assert.ok(Array.isArray(p.settingsUI?.tabs), `${bgId} must expose settingsUI.tabs`);
      assert.equal(p.settingsUI.tabs.includes('appearance'), false, `${bgId} background plugin must NOT include appearance tab`);
      assert.equal(p.settingsUI.sections?.hasAppearance, false);
      assert.ok(p.settingsUI.tabs.includes('overview'), `${bgId} must include overview tab`);
    }

    // Verify detail endpoint also exposes uiCategory & settingsUI
    const pveDetail = await reqJson(baseUrl, '/api/plugins/pve', { token });
    assert.equal(pveDetail.status, 200);
    assert.equal(pveDetail.json.plugin?.uiCategory, 'panel');
    assert.equal(pveDetail.json.plugin?.uiCategoryLabel, '可见面板插件');
    assert.ok(pveDetail.json.plugin?.settingsUI?.tabs?.includes('appearance'));

    // 2. Default GET /api/panel-layout matches exact left sidebar groups & placements
    const getInit = await reqJson(baseUrl, '/api/panel-layout', { token });
    assert.equal(getInit.status, 200);
    assert.equal(getInit.json.ok, true);
    assert.deepEqual(
      getInit.json.layout.groups.map((g) => g.id),
      ['portal-assets', 'personal', 'net-compute', 'gateway-sec']
    );
    assert.equal(getInit.json.layout.placements.homepage.groupId, 'portal-assets');
    assert.equal(getInit.json.layout.placements.pve.groupId, 'net-compute');
    assert.equal(getInit.json.layout.placements.logs.groupId, '__standalone__');
    assert.equal(getInit.json.layout.placements.logs.standalone, true);

    // 3. Create custom group, rename group, reorder groups, move plugin across groups & to standalone
    const put1 = await reqJson(baseUrl, '/api/panel-layout', {
      method: 'PUT',
      token,
      body: {
        groups: [
          { id: 'Custom Lab!', label: '实验室分组', tone: 'blue', order: 5 },
          { id: 'portal-assets', label: '门户与素材（改名）', tone: 'teal', order: 20 },
          { id: 'personal', label: '个人空间', tone: 'indigo', order: 30 },
          { id: 'net-compute', label: '网络与计算', tone: 'purple', order: 40 },
          { id: 'gateway-sec', label: '网关与安全', tone: 'green', order: 50 },
        ],
        placements: {
          ...getInit.json.layout.placements,
          pve: { groupId: 'custom-lab', order: 10, hidden: false, standalone: false },
          openlucky: { groupId: '__standalone__', order: 5, hidden: false, standalone: true },
        },
      },
    });
    assert.equal(put1.status, 200, `PUT /api/panel-layout failed: ${put1.text}`);
    assert.deepEqual(
      put1.json.layout.groups.map((g) => ({ id: g.id, order: g.order })),
      [
        { id: 'custom-lab', order: 10 },
        { id: 'portal-assets', order: 20 },
        { id: 'personal', order: 30 },
        { id: 'net-compute', order: 40 },
        { id: 'gateway-sec', order: 50 },
      ]
    );
    assert.equal(put1.json.layout.groups[1].label, '门户与素材（改名）');
    assert.equal(put1.json.layout.placements.pve.groupId, 'custom-lab');
    assert.equal(put1.json.layout.placements.pve.standalone, false);
    assert.equal(put1.json.layout.placements.openlucky.groupId, '__standalone__');
    assert.equal(put1.json.layout.placements.openlucky.standalone, true);
    assert.equal(put1.json.bootstrap?.panelLayout?.placements?.pve?.groupId, 'custom-lab');

    // Verify GET /api/plugins/bootstrap also reflects panelLayout
    const boot1 = await reqJson(baseUrl, '/api/plugins/bootstrap', { token });
    assert.equal(boot1.status, 200);
    assert.equal(boot1.json.panelLayout.groups[0].id, 'custom-lab');
    assert.equal(boot1.json.panelLayout.placements.pve.groupId, 'custom-lab');
    assert.equal(boot1.json.panelLayout.placements.openlucky.standalone, true);

    // 4. Delete group 'custom-lab' -> pve safely migrated to __standalone__ without data loss
    const remainingGroups = put1.json.layout.groups.filter((g) => g.id !== 'custom-lab');
    const putDelGroup = await reqJson(baseUrl, '/api/panel-layout', {
      method: 'PUT',
      token,
      body: {
        groups: remainingGroups,
        placements: put1.json.layout.placements,
      },
    });
    assert.equal(putDelGroup.status, 200);
    assert.equal(putDelGroup.json.layout.groups.some((g) => g.id === 'custom-lab'), false);
    assert.equal(putDelGroup.json.layout.placements.pve.groupId, '__standalone__');
    assert.equal(putDelGroup.json.layout.placements.pve.standalone, true);
    assert.equal(putDelGroup.json.layout.placements.pve.order, 10);

    // Deleting ALL groups -> groups: [] allowed, all plugins migrate to standalone
    const putEmptyGroups = await reqJson(baseUrl, '/api/panel-layout', {
      method: 'PUT',
      token,
      body: {
        groups: [],
        placements: putDelGroup.json.layout.placements,
      },
    });
    assert.equal(putEmptyGroups.status, 200);
    assert.deepEqual(putEmptyGroups.json.layout.groups, []);
    assert.equal(putEmptyGroups.json.layout.placements.homepage.groupId, '__standalone__');
    assert.equal(putEmptyGroups.json.layout.placements.homepage.standalone, true);

    // 5. DELETE /api/panel-layout resets back to defaults
    const delReset = await reqJson(baseUrl, '/api/panel-layout', { method: 'DELETE', token });
    assert.equal(delReset.status, 200);
    assert.deepEqual(
      delReset.json.layout.groups.map((g) => g.id),
      ['portal-assets', 'personal', 'net-compute', 'gateway-sec']
    );
    assert.equal(delReset.json.layout.placements.pve.groupId, 'net-compute');
    assert.equal(delReset.json.layout.placements.pve.standalone, false);
    assert.equal(delReset.json.bootstrap?.panelLayout?.placements?.pve?.groupId, 'net-compute');

    // 6. Live drop-in plugin in extensions/ with custom settingsUI & hot-discovery via POST /api/plugins/rescan
    const dropDir = path.join(tmpExtRoot, 'hot-drop-settings');
    fs.mkdirSync(path.join(dropDir, 'public'), { recursive: true });
    fs.writeFileSync(
      path.join(dropDir, 'public', 'custom-settings.js'),
      'export function renderCustomPanel(el) { el.textContent = "Custom Settings OK"; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(dropDir, 'manifest.mjs'),
      `
export default {
  id: 'hot-drop-settings',
  version: '1.0.0',
  protocol: 'native-fullstack',
  name: '热加载专属配置插件',
  description: '验证 POST /api/plugins/rescan 与 manifest.settingsUI 声明',
  category: 'extension',
  defaultEnabled: true,
  storage: { mode: 'plugin-dir' },
  configSchema: [{ key: 'apiHost', label: 'API 地址', type: 'string', default: 'http://127.0.0.1:9000' }],
  nav: {
    zone: 'panel-group',
    group: { id: 'portal-assets', title: '导航与图标', tone: 'teal', order: 10 },
    items: [
      {
        viewId: 'hot-drop-settings',
        name: '热加载插件',
        shortName: '热加载',
        order: 90,
        icon: { type: 'emoji', value: '⚡', tone: 'amber' },
      },
    ],
  },
  settingsUI: {
    tabs: ['config', 'overview'],
    customPanels: [
      {
        id: 'custom-tab',
        label: '专属配置',
        icon: 'sliders',
        order: 15,
        entry: '/plugin-assets/hot-drop-settings/custom-settings.js',
        description: '插件自带的自定义设置面板',
      },
    ],
  },
};
`,
      'utf8'
    );

    const rescanRes = await reqJson(baseUrl, '/api/plugins/rescan', { method: 'POST', token });
    assert.equal(rescanRes.status, 200, `POST /api/plugins/rescan failed: ${rescanRes.text}`);
    assert.deepEqual(rescanRes.json.added, ['hot-drop-settings']);
    assert.ok(rescanRes.json.total >= 16);

    const hotMeta = (rescanRes.json.plugins || []).find((p) => p.id === 'hot-drop-settings');
    assert.ok(hotMeta, 'hot-dropped plugin must appear in rescan plugins list');
    assert.equal(hotMeta.uiCategory, 'panel');
    assert.deepEqual(hotMeta.settingsUI.tabs, ['config', 'overview']);
    assert.equal(hotMeta.settingsUI.customPanels.length, 1);
    assert.equal(hotMeta.settingsUI.customPanels[0].id, 'custom-tab');
    assert.equal(hotMeta.settingsUI.customPanels[0].label, '专属配置');
    assert.equal(hotMeta.settingsUI.customPanels[0].entry, '/plugin-assets/hot-drop-settings/custom-settings.js');
    assert.ok((rescanRes.json.bootstrap?.enabledPluginIds || []).includes('hot-drop-settings'));
    assert.equal(rescanRes.json.bootstrap?.panelLayout?.placements?.['hot-drop-settings']?.groupId, 'portal-assets');

    // Second rescan should be idempotent (added: [])
    const rescan2 = await reqJson(baseUrl, '/api/plugins/rescan', { method: 'POST', token });
    assert.equal(rescan2.status, 200);
    assert.deepEqual(rescan2.json.added, []);
  } finally {
    await app.stop();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpExtRoot, { recursive: true, force: true });
  }
});

test('Phase 3 Inter-Plugin Communication: self-contained capabilities, lifecycle-bound events & cross-process event bridge', async () => {
  const tmpDataDir = makeTmpDir('kuro-p3-comm-data-');
  const tmpExtRoot = makeTmpDir('kuro-p3-comm-ext-');
  const subscriberDir = path.join(tmpExtRoot, 'comm-subscriber');
  fs.mkdirSync(subscriberDir, { recursive: true });

  fs.writeFileSync(
    path.join(subscriberDir, 'manifest.mjs'),
    `
export default {
  id: 'comm-subscriber',
  version: '1.0.0',
  protocol: 'native-fullstack',
  name: '通信订阅验证插件',
  description: '验证生命周期绑定事件总线自动退订与跨进程事件投递',
  category: 'extension',
  defaultEnabled: true,
  storage: { mode: 'plugin-dir' },
  routePrefixes: ['/api/comm-subscriber'],
  onEnable(ctx) {
    globalThis.__kuroCommTestReceived = globalThis.__kuroCommTestReceived || [];
    ctx.events.on('ext:comm-subscriber:ping', (payload) => {
      globalThis.__kuroCommTestReceived.push({ type: 'ext-ping', payload });
    });
    ctx.events.on('icon:updated', (payload) => {
      globalThis.__kuroCommTestReceived.push({ type: 'icon-updated', payload });
    });
  },
  async handleRoute(ctx) {
    if (ctx.pathname === '/api/comm-subscriber/received' && ctx.req.method === 'GET') {
      ctx.res.writeHead(200, { 'Content-Type': 'application/json' });
      ctx.res.end(JSON.stringify({ ok: true, items: globalThis.__kuroCommTestReceived || [] }));
      return true;
    }
    return false;
  },
};
`,
    'utf8'
  );

  globalThis.__kuroCommTestReceived = [];
  const token = 'test-admin-token-p3-comm';
  const app = createApp({
    skipDotEnv: true,
    DATA_DIR: tmpDataDir,
    EXTENSIONS_DIR: tmpExtRoot,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: token,
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
    PLUGIN_DB_STORAGE_MODE: 'data-root',
  });
  await app.pluginHostReady;
  const baseUrl = await startServer(app.server);

  try {
    // 1. Built-in manifests self-register capabilities via registerCapabilities()
    const capRes = await reqJson(baseUrl, '/api/plugins/capabilities', { token });
    assert.equal(capRes.status, 200, `GET /api/plugins/capabilities failed: ${capRes.text}`);
    assert.equal(capRes.json.ok, true);
    const capMap = new Map((capRes.json.capabilities || []).map((c) => [c.capability, c]));
    assert.equal(capMap.get('secret-store')?.providerPluginId, 'vault');
    assert.equal(capMap.get('secret-broker')?.providerPluginId, 'vault');
    assert.equal(capMap.get('llm-gateway')?.providerPluginId, 'model-gateway');
    assert.equal(capMap.get('quota-hub')?.providerPluginId, 'model-gateway');
    assert.equal(capMap.get('portal-icon-refs')?.providerPluginId, 'portal');
    assert.equal(capMap.get('reverse-proxy')?.providerPluginId, 'openlucky');
    assert.ok(capRes.json.standardEvents.includes('plugin:enabled'));
    assert.ok(capRes.json.standardEvents.includes('icon:updated'));
    assert.ok(capRes.json.externalEmittableEvents.includes('icon:updated'));
    assert.equal(capRes.json.externalEmittableEvents.includes('plugin:config:updated'), false);

    // Toggling portal off unregisters portal-icon-refs; toggling back on re-registers via manifest.registerCapabilities
    const disablePortal = await reqJson(baseUrl, '/api/plugins/portal/toggle', {
      method: 'POST',
      token,
      body: { enabled: false },
    });
    assert.equal(disablePortal.status, 200);
    assert.equal(app.pluginHost.capabilityBus.has('portal-icon-refs'), false);

    const enablePortal = await reqJson(baseUrl, '/api/plugins/portal/toggle', {
      method: 'POST',
      token,
      body: { enabled: true },
    });
    assert.equal(enablePortal.status, 200);
    assert.equal(app.pluginHost.capabilityBus.getEntry('portal-icon-refs')?.pluginId, 'portal');

    // 2. Cross-process event bridge auth & anti-spoofing guard
    const unauthEvt = await reqJson(baseUrl, '/api/plugins/comm-subscriber/events', {
      method: 'POST',
      body: { event: 'ext:comm-subscriber:ping', payload: { seq: 1 } },
    });
    assert.equal(unauthEvt.status, 401);

    // Reject internal lifecycle/config event spoofing
    const spoofEvt = await reqJson(baseUrl, '/api/plugins/comm-subscriber/events', {
      method: 'POST',
      token,
      body: { event: 'plugin:config:updated', payload: { hacked: true } },
    });
    assert.equal(spoofEvt.status, 400);
    assert.equal(spoofEvt.json.code, 'EVENT_NAMESPACE_DENIED');

    // Reject another plugin's ext namespace
    const wrongNsEvt = await reqJson(baseUrl, '/api/plugins/comm-subscriber/events', {
      method: 'POST',
      token,
      body: { event: 'ext:other-plugin:ping', payload: {} },
    });
    assert.equal(wrongNsEvt.status, 400);
    assert.equal(wrongNsEvt.json.code, 'EVENT_NAMESPACE_DENIED');

    // Valid custom ext:<pluginId>:* event delivers to in-process listener
    const okExtEvt = await reqJson(baseUrl, '/api/plugins/comm-subscriber/events', {
      method: 'POST',
      token,
      body: { event: 'ext:comm-subscriber:ping', payload: { msg: 'hello-bus' } },
    });
    assert.equal(okExtEvt.status, 200);
    assert.equal(okExtEvt.json.delivered, 1);
    assert.equal(globalThis.__kuroCommTestReceived.length, 1);
    assert.equal(globalThis.__kuroCommTestReceived[0].type, 'ext-ping');
    assert.equal(globalThis.__kuroCommTestReceived[0].payload.msg, 'hello-bus');
    assert.equal(globalThis.__kuroCommTestReceived[0].payload.source, 'external');

    // Valid domain standard event (icon:updated) delivers using plugin secret header without admin token
    const setSecret = await reqJson(baseUrl, '/api/plugins/comm-subscriber/config', {
      method: 'PUT',
      token,
      body: { secretValue: 'ext-event-secret-42' },
    });
    assert.equal(setSecret.status, 200);

    const secretEvt = await reqJson(baseUrl, '/api/plugins/comm-subscriber/events', {
      method: 'POST',
      headers: { 'X-Plugin-Event-Secret': 'ext-event-secret-42' },
      body: { event: 'icon:updated', payload: { slug: 'demo-icon' } },
    });
    assert.equal(secretEvt.status, 200, `secret event failed: ${secretEvt.text}`);
    assert.equal(secretEvt.json.delivered, 1);
    assert.equal(globalThis.__kuroCommTestReceived.length, 2);
    assert.equal(globalThis.__kuroCommTestReceived[1].payload.slug, 'demo-icon');

    // 3. Disabling subscriber plugin AUTOMATICALLY removes all its event listeners (zero memory leak!)
    const disableSub = await reqJson(baseUrl, '/api/plugins/comm-subscriber/toggle', {
      method: 'POST',
      token,
      body: { enabled: false },
    });
    assert.equal(disableSub.status, 200);

    const deliveredAfterDisable = app.pluginHost.capabilityBus.emit('icon:updated', { slug: 'after-disable' });
    assert.equal(deliveredAfterDisable, 0);
    assert.equal(globalThis.__kuroCommTestReceived.length, 2);

    // Disabled plugin cannot emit external events either (403)
    const disabledPost = await reqJson(baseUrl, '/api/plugins/comm-subscriber/events', {
      method: 'POST',
      token,
      body: { event: 'ext:comm-subscriber:ping', payload: {} },
    });
    assert.equal(disabledPost.status, 403);
  } finally {
    delete globalThis.__kuroCommTestReceived;
    await app.stop();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpExtRoot, { recursive: true, force: true });
  }
});

test('Plugin Configuration Center UI uses Full-Width Card Wall + Right Slide-Out Config Drawer portal below README modal', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const jsSrc = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'plugin-manager.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(root, 'public', 'styles', 'plugin-manager.css'), 'utf8');

  // Old split-view workbench removed; full-width card wall & sticky filter bar present
  assert.equal(jsSrc.includes('pm-workbench'), false, 'old split-view pm-workbench must be removed');
  assert.match(jsSrc, /pm-card-filter-bar/);
  assert.match(jsSrc, /pm-card-grid/);
  assert.match(jsSrc, /pm-plugin-card/);
  assert.match(jsSrc, /data-pm-source=/);
  assert.match(jsSrc, /data-pm-card-config=/);
  assert.match(jsSrc, /data-pm-card-readme=/);

  // Right slide-out config drawer portal with Escape guard & cleanup
  assert.match(jsSrc, /pmConfigDrawerBackdrop/);
  assert.match(jsSrc, /pm-config-drawer/);
  assert.match(jsSrc, /document\.getElementById\('pmReadmeFloatBackdrop'\)/);
  assert.match(jsSrc, /destroyConfigDrawerImmediate\(\)/);

  // Panel Layout Organizer & Floating README Modal preserved
  assert.match(jsSrc, /data-pm-subtab="panel-layout"/);
  assert.match(jsSrc, /pmReadmeFloatBackdrop/);

  // CSS layout & z-index layering (Config Drawer 11000 < Floating README 12000)
  assert.match(cssSrc, /\.pm-card-filter-bar\s*\{[\s\S]*?position:\s*sticky/);
  assert.match(cssSrc, /\.pm-card-grid\s*\{[\s\S]*?repeat\(auto-fill,\s*minmax\(292px,\s*1fr\)\)/);
  assert.match(cssSrc, /\.pm-config-drawer-backdrop\s*\{[\s\S]*?z-index:\s*11000/);
  assert.match(cssSrc, /\.pm-readme-float-backdrop\s*\{[\s\S]*?z-index:\s*12000/);

  // Balanced CSS braces
  const openBraces = (cssSrc.match(/\{/g) || []).length;
  const closeBraces = (cssSrc.match(/\}/g) || []).length;
  assert.equal(openBraces, closeBraces, 'plugin-manager.css braces must be balanced');
});
