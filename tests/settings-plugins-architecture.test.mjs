import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import { HubScheduler } from '../server/scheduler.mjs';
import modelGatewayManifest from '../plugins/model-gateway/manifest.mjs';
import backupManifest from '../plugins/backup/manifest.mjs';
import agentChatManifest from '../plugins/agent-chat/manifest.mjs';
import gatewayManifest from '../plugins/gateway/manifest.mjs';
import portalManifest from '../plugins/portal/manifest.mjs';
import vaultManifest from '../plugins/vault/manifest.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

async function startTempApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-settings-plugins-'));
  const token = 'settings-plugins-test-token';
  const app = createApp({
    DATA_DIR: tmpDir,
    DEMO_MODE: 'true',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: token,
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
  });
  await app.pluginHostReady;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const api = async (method, urlPath, body = undefined) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: baseUrl,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };

  const close = async () => {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return { app, api, close };
}

test('Built-in manifests declare real customPanels SSOT and remove unwired fake configSchema forms', () => {
  for (const m of [modelGatewayManifest, backupManifest, agentChatManifest]) {
    assert.ok(Array.isArray(m.settingsUI?.customPanels) && m.settingsUI.customPanels.length >= 1, `${m.id} missing customPanels`);
    assert.deepEqual(m.configSchema, [], `${m.id} should not keep unwired fake configSchema`);
    for (const cp of m.settingsUI.customPanels) {
      assert.ok(cp.entry.startsWith('/js/'), `${m.id} customPanel entry must start with /js/`);
      const diskPath = path.join(REPO_ROOT, 'public', cp.entry.replace(/^\/+/, ''));
      assert.ok(fs.existsSync(diskPath), `customPanel entry missing on disk: ${diskPath}`);
    }
  }
  for (const m of [gatewayManifest, portalManifest, vaultManifest]) {
    assert.deepEqual(m.configSchema, [], `${m.id} should not keep startup-env-only fake configSchema`);
  }
});

test('Settings tabs mount dynamically from bootstrap and disabling backup plugin unmounts tab & blocks /api/backup/*', async () => {
  const { api, close } = await startTempApp();
  try {
    const boot1 = await api('GET', '/api/plugins/bootstrap');
    assert.equal(boot1.status, 200);
    const tabs1 = boot1.json.settingsTabs || [];
    const backupTab = tabs1.find((t) => t.pluginId === 'backup');
    const gwTab = tabs1.find((t) => t.pluginId === 'model-gateway');
    assert.ok(backupTab, 'backup settingsTab should be present when enabled');
    assert.ok(gwTab, 'model-gateway settingsTab should be present when enabled');
    assert.equal(backupTab.entry, '/js/components/plugin-panels/backup-settings-panel.js');
    assert.equal(gwTab.entry, '/js/components/plugin-panels/model-gateway-settings-panel.js');

    // Enabled backup route returns 200
    const statusOk = await api('GET', '/api/backup/status');
    assert.equal(statusOk.status, 200);

    // Disable backup plugin -> returns updated bootstrap WITHOUT backup settingsTab
    const toggleOff = await api('POST', '/api/plugins/backup/toggle', { enabled: false });
    assert.equal(toggleOff.status, 200);
    assert.ok(toggleOff.json.bootstrap, 'toggle response must include fresh bootstrap');
    assert.equal(
      (toggleOff.json.bootstrap.settingsTabs || []).some((t) => t.pluginId === 'backup'),
      false,
      'backup settingsTab must be unmounted when plugin is disabled'
    );

    // Disabled backup API route returns 503 PLUGIN_DISABLED
    const statusBlocked = await api('GET', '/api/backup/status');
    assert.equal(statusBlocked.status, 503);
    assert.equal(statusBlocked.json.code, 'PLUGIN_DISABLED');
    assert.equal(statusBlocked.json.pluginId, 'backup');

    // Re-enable backup plugin -> tab & API route restored immediately
    const toggleOn = await api('POST', '/api/plugins/backup/toggle', { enabled: true });
    assert.equal(toggleOn.status, 200);
    assert.equal(
      (toggleOn.json.bootstrap.settingsTabs || []).some((t) => t.pluginId === 'backup'),
      true,
      'backup settingsTab must remount immediately upon re-enable'
    );
    const statusRestored = await api('GET', '/api/backup/status');
    assert.equal(statusRestored.status, 200);
  } finally {
    await close();
  }
});

test('HubScheduler skips background jobs when their owning plugin is disabled', async () => {
  const disabledSet = new Set(['agent-chat', 'openlucky', 'model-gateway', 'logs']);
  const fakePluginHost = {
    isPluginEnabled: (id) => !disabledSet.has(id),
  };
  let olCalled = false;
  let mgCalled = false;
  const fakeDb = {
    getSettings: () => ({ certAutoRenewEnabled: true }),
    pruneExpiredSessions: () => {},
    pruneExpiredLogs: () => {},
    listSubscriptions: () => [],
    listNodesWithSecrets: () => [],
    listNodes: () => [],
  };
  const sched = new HubScheduler({ enableScheduler: false }, fakeDb, {
    pluginHost: fakePluginHost,
    openlucky: { runAutoRenewCheck: async () => { olCalled = true; return { renewed: [], failed: [] }; } },
    modelGateway: { listProviders: () => { mgCalled = true; return []; }, syncProviderModels: async () => {} },
  });

  const agentRes = await sched.runAgentSchedulesTick();
  assert.equal(agentRes.skipped, true);

  const certRes = await sched.runCertAutoRenewTick();
  assert.equal(certRes, null);
  assert.equal(olCalled, false);

  const syncRes = await sched.runModelCatalogSyncTick();
  assert.equal(syncRes.skipped, true);
  assert.equal(mgCalled, false);

  const ingestRes = await sched.ingestExternalAnomalies({ force: true });
  assert.equal(ingestRes.skipped, true);
});
