import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import manifest from '../plugins/media-hub/manifest.mjs';
import {
  ensureMediaHubSchema,
  listActiveWatchTasks,
  recordEndpointFailure,
} from '../plugins/media-hub/server/store.mjs';
import { detectMpEndpoint } from '../plugins/media-hub/server/adapters/moviepilot.mjs';
import { clearQbSessionCache, createQbClient } from '../plugins/media-hub/server/adapters/qbittorrent.mjs';
import { createMediaHubMcpTools } from '../plugins/media-hub/server/mcp-tools.mjs';
import { handleMediaHubRoutes } from '../plugins/media-hub/server/routes.mjs';

function makeMockResponse({ status = 200, body = '', headers = {} } = {}) {
  const hdrs = new Headers(headers);
  const textBody = typeof body === 'string' ? body : JSON.stringify(body);
  if (typeof body !== 'string' && !hdrs.has('content-type')) {
    hdrs.set('content-type', 'application/json');
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: hdrs,
    async text() {
      return textBody;
    },
    async json() {
      return JSON.parse(textBody);
    },
    async arrayBuffer() {
      return Buffer.from(textBody, 'utf8');
    },
  };
}

function createTestPluginCtx({ config = {}, secrets = {} } = {}) {
  const db = new DatabaseSync(':memory:');
  ensureMediaHubSchema(db);
  const secretStore = new Map(Object.entries(secrets));
  const vault = {
    resolveSecretRef(ref) {
      const k = String(ref || '').replace(/^vault:\/\//i, '');
      return secretStore.get(k) || '';
    },
    storeSystemSecret(key, val) {
      secretStore.set(key, String(val));
      return `vault://${key}`;
    },
    deleteSystemSecret(key) {
      return secretStore.delete(key);
    },
  };

  let curConfig = {
    mpUrl: 'http://192.168.1.50:3000',
    qbUrl: 'http://192.168.1.50:8080',
    qbUsername: 'admin',
    embyUrl: 'http://192.168.1.50:8096',
    openlistUrl: 'http://192.168.1.50:5244',
    webSearchProvider: 'auto',
    searxngUrl: '',
    webSearchCustomUrl: '',
    ...config,
  };

  return {
    pluginId: 'media-hub',
    pluginDb: db,
    config: curConfig,
    getConfig: () => curConfig,
    setConfig: (next) => {
      curConfig = { ...curConfig, ...next };
    },
    storage: { baseDir: '' },
    vault,
    resolveSecret: (ref) => vault.resolveSecretRef(ref),
  };
}

function findTool(tools, name) {
  const t = tools.find((item) => item.name === name);
  assert.ok(t, `Expected MCP tool "${name}" to exist`);
  return t;
}

test('MoviePilot V1/V2 adaptive protocol detection via mock fetchImpl', async () => {
  // Case 1: V2 JSON envelope with VERSION
  const v2Res = await detectMpEndpoint({
    baseUrl: 'http://192.168.1.50:3000/',
    tokenOrCreds: 'mp-api-token-test',
    fetchImpl: async (url, init) => {
      assert.equal(init.headers['X-API-KEY'], 'mp-api-token-test');
      if (url.endsWith('/api/v1/system/env')) {
        return makeMockResponse({
          status: 200,
          body: { success: true, data: { VERSION: 'v2.4.1' } },
        });
      }
      return makeMockResponse({ status: 404, body: 'not found' });
    },
  });
  assert.equal(v2Res.ok, true);
  assert.equal(v2Res.apiVersion, 'v2');
  assert.equal(v2Res.version, 'v2.4.1');

  // Case 2: V1 fallback when /system/env returns 404 and /system/version returns v1.9.8
  const v1Res = await detectMpEndpoint({
    baseUrl: 'http://192.168.1.51:3000',
    tokenOrCreds: 'mp-v1-token',
    fetchImpl: async (url) => {
      if (url.endsWith('/api/v1/system/env')) {
        return makeMockResponse({ status: 404, body: { detail: 'Not Found' } });
      }
      if (url.endsWith('/api/v1/system/version')) {
        return makeMockResponse({ status: 200, body: { version: 'v1.9.8' } });
      }
      return makeMockResponse({ status: 404 });
    },
  });
  assert.equal(v1Res.ok, true);
  assert.equal(v1Res.apiVersion, 'v1');
  assert.equal(v1Res.version, 'v1.9.8');
});

test('qBittorrent 403 single-flight relogin & Fails. immediate lockout anti-ban', async () => {
  clearQbSessionCache();

  // Part A: concurrent requests hitting 403 expired SID only re-login ONCE
  let loginCalls = 0;
  let infoCalls = 0;
  const mockFetchRelogin = async (url, init) => {
    if (url.endsWith('/api/v2/auth/login')) {
      loginCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      const sid = loginCalls === 1 ? 'SID_EXPIRED_1' : 'SID_FRESH_2';
      return makeMockResponse({
        status: 200,
        body: 'Ok.',
        headers: { 'set-cookie': `SID=${sid}; Path=/; HttpOnly` },
      });
    }
    if (url.includes('/api/v2/torrents/info')) {
      infoCalls += 1;
      const cookie = String(init.headers?.Cookie || '');
      if (cookie.includes('SID_EXPIRED_1')) {
        return makeMockResponse({ status: 403, body: 'Forbidden' });
      }
      return makeMockResponse({
        status: 200,
        body: [{ hash: 'aaa111', name: 'Dune.Part.Two.4K', state: 'downloading', progress: 0.42, size: 1024 ** 3, dlspeed: 5_000_000 }],
      });
    }
    return makeMockResponse({ status: 404 });
  };

  const qb = createQbClient({
    baseUrl: 'http://192.168.1.60:8080',
    username: 'admin',
    password: 'good-password',
    fetchImpl: mockFetchRelogin,
  });

  // Prime with initial login (returns SID_EXPIRED_1) then immediately test concurrent 403 recovery
  const [r1, r2] = await Promise.all([qb.listTorrents(), qb.listTorrents()]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r1.items.length, 1);
  // First login got SID_EXPIRED_1, then both got 403 and shared ONE single-flight relogin -> total 2 logins max
  assert.equal(loginCalls, 2);
  assert.ok(infoCalls >= 3);

  // Part B: Fails. triggers immediate QB_AUTH_FAILED lockout without retrying network
  clearQbSessionCache();
  let badLoginCalls = 0;
  const qbBad = createQbClient({
    baseUrl: 'http://192.168.1.61:8080',
    username: 'admin',
    password: 'wrong-password',
    fetchImpl: async (url) => {
      if (url.endsWith('/api/v2/auth/login')) {
        badLoginCalls += 1;
        return makeMockResponse({ status: 200, body: 'Fails.' });
      }
      return makeMockResponse({ status: 403, body: 'Forbidden' });
    },
  });

  await assert.rejects(() => qbBad.listTorrents(), (err) => err?.code === 'QB_AUTH_FAILED');
  assert.equal(badLoginCalls, 1);
  // Second attempt with identical bad credentials MUST fail fast from memory without hitting qB again
  await assert.rejects(() => qbBad.listTorrents(), (err) => err?.code === 'QB_AUTH_FAILED');
  assert.equal(badLoginCalls, 1);
});

test('media__inventory_check handles concurrent timeout & circuit breaker gracefully with partial results', async () => {
  const pluginCtx = createTestPluginCtx({
    secrets: {
      media_emby_api_key: 'emby-secret-1234',
      media_mp_token: 'mp-secret-1234',
      media_qb_password: 'qb-secret-1234',
      media_openlist_token: 'ol-secret-1234',
    },
  });

  // Trip circuit breaker for MoviePilot (3 consecutive failures)
  recordEndpointFailure(pluginCtx.pluginDb, 'moviepilot', { error: 'ECONNREFUSED', circuitMs: 60_000 });
  recordEndpointFailure(pluginCtx.pluginDb, 'moviepilot', { error: 'ECONNREFUSED', circuitMs: 60_000 });
  recordEndpointFailure(pluginCtx.pluginDb, 'moviepilot', { error: 'ECONNREFUSED', circuitMs: 60_000 });

  let mpCalled = 0;
  const tools = createMediaHubMcpTools(pluginCtx, {
    sourceTimeoutMs: 120,
    searchEmbyItems: async () => ({
      ok: true,
      items: [{ id: 'emby_99', title: '沙丘2', mediaType: 'movie', year: '2024', tmdbId: '693134', specs: ['4K', 'DoVi'], sizeGb: 32.5 }],
    }),
    listMpSubscriptions: async () => {
      mpCalled += 1;
      return { ok: true, items: [] };
    },
    searchMpMediaHistory: async () => {
      mpCalled += 1;
      return { ok: true, items: [] };
    },
    createQbClient: () => ({
      listTorrents: async () => ({ ok: true, items: [] }),
    }),
    searchOpenList: async () =>
      new Promise((resolve) => {
        const t = setTimeout(() => resolve({ ok: true, items: [] }), 2000);
        t.unref?.();
      }),
  });

  const invTool = findTool(tools, 'inventory_check');
  const res = await invTool.execute({ query: '沙丘', tmdbId: '693134', bypassCache: true }, { roleId: 'researcher' });

  assert.equal(res.ok, true);
  assert.equal(res.inEmby, true);
  assert.equal(res.sourcesStatus.emby.status, 'ok');
  assert.equal(res.sourcesStatus.qbittorrent.status, 'ok');
  assert.equal(res.sourcesStatus.moviepilot.status, 'circuit_open');
  assert.equal(res.sourcesStatus.openlist.status, 'timeout');
  assert.equal(mpCalled, 0, 'Circuit-open MoviePilot endpoint must not be called');
});

test('media__mp_torrents_search leaks ZERO PT Passkey and closes dispatch loop via resultRef', async () => {
  const secretPasskey = 'PASSKEY_ULTRA_SECRET_99887766';
  const pluginCtx = createTestPluginCtx({
    secrets: {
      media_mp_token: 'mp-token-xyz-12345',
    },
  });

  let dispatchedRaw = null;
  const tools = createMediaHubMcpTools(pluginCtx, {
    searchMpTorrents: async () => ({
      ok: true,
      apiVersion: 'v2',
      totalCount: 1,
      rawItems: [
        {
          torrent_info: {
            site_name: 'M-Team',
            title: 'Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DoVi.Atmos-CHD',
            enclosure: `https://kp.m-team.cc/download.php?id=55555&passkey=${secretPasskey}`,
            page_url: `https://kp.m-team.cc/details.php?id=55555&passkey=${secretPasskey}`,
            size: 68 * 1024 ** 3,
            seeders: 188,
            peers: 14,
            downloadvolumefactor: 0,
            uploadvolumefactor: 2,
          },
          media_info: { title: '沙丘2', tmdb_id: 693134, type: '电影' },
        },
      ],
      cleanItems: [
        {
          index: 0,
          siteName: 'M-Team',
          title: 'Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DoVi.Atmos-CHD',
          sizeGb: 68,
          seeders: 188,
          leechers: 14,
          freeTag: '2XFree',
          specs: ['4K', 'REMUX', 'DoVi', 'Atmos'],
        },
      ],
    }),
    dispatchMpDownload: async ({ torrentInfo }) => {
      dispatchedRaw = torrentInfo;
      return { ok: true, downloadId: 'hash_dune_remux_001' };
    },
  });

  const searchTool = findTool(tools, 'mp_torrents_search');
  const searchRes = await searchTool.execute({ query: '沙丘2', tmdbId: '693134', mediaType: 'movie' }, { roleId: 'chief' });

  const serialized = JSON.stringify(searchRes);
  assert.equal(searchRes.ok, true);
  assert.ok(searchRes.cacheSessionId.startsWith('mps_'));
  assert.equal(searchRes.items.length, 1);
  assert.equal(searchRes.items[0].resultRef, 'mp_res_1');
  assert.equal(searchRes.items[0].siteName, 'M-Team');
  assert.equal(searchRes.items[0].seeders, 188);
  assert.equal(searchRes.items[0].freeTag, '2XFree');
  assert.equal(serialized.includes(secretPasskey), false, 'PT passkey MUST NOT appear in LLM output');
  assert.equal(serialized.includes('download.php'), false, 'Raw PT download URL MUST NOT appear in LLM output');
  assert.equal(serialized.includes('enclosure'), false, 'enclosure field MUST NOT appear in LLM output');
  assert.ok(Buffer.byteLength(serialized, 'utf8') < 2500, 'Tool output must stay < 2.5KB');

  // Close the loop via download_dispatch(mode='mp_result')
  const dispatchTool = findTool(tools, 'download_dispatch');
  const dispatchRes = await dispatchTool.execute(
    {
      mode: 'mp_result',
      cacheSessionId: searchRes.cacheSessionId,
      resultRef: 'mp_res_1',
    },
    { roleId: 'operator' }
  );
  assert.equal(dispatchRes.ok, true);
  assert.equal(dispatchRes.dispatched, true);
  assert.ok(dispatchedRaw?.torrent_info?.enclosure?.includes(secretPasskey), 'Server-side dispatch must use cached raw entry');

  const activeWatch = listActiveWatchTasks(pluginCtx.pluginDb);
  assert.equal(activeWatch.length, 1);
  assert.equal(activeWatch[0].taskKey, 'hash_dune_remux_001');
});

test('researcher role is strictly blocked on all write MCP tools while read-only actions succeed', async () => {
  const pluginCtx = createTestPluginCtx({
    secrets: {
      media_mp_token: 'mp-token-abc',
      media_qb_password: 'qb-password-abc',
    },
  });

  const tools = createMediaHubMcpTools(pluginCtx, {
    listMpSubscriptions: async () => ({ ok: true, items: [{ id: '1', name: '三体', year: '2024' }] }),
    createQbClient: () => ({
      listTorrents: async () => ({ ok: true, items: [] }),
      pauseTorrents: async () => ({ ok: true }),
      deleteTorrents: async () => ({ ok: true }),
      addMagnetOrUrl: async () => ({ ok: true }),
    }),
  });

  const subTool = findTool(tools, 'mp_subscribe_manage');
  const dispatchTool = findTool(tools, 'download_dispatch');
  const qbTool = findTool(tools, 'qb_queue_control');

  // Read-only actions allowed for researcher
  const listSubs = await subTool.execute({ action: 'list' }, { roleId: 'researcher' });
  assert.equal(listSubs.ok, true);
  assert.equal(listSubs.count, 1);

  const listQb = await qbTool.execute({ action: 'list' }, { roleId: 'researcher' });
  assert.equal(listQb.ok, true);

  // All mutating actions MUST be rejected with 403 MEDIA_WRITE_FORBIDDEN
  await assert.rejects(
    () => subTool.execute({ action: 'add', title: '三体' }, { roleId: 'researcher' }),
    (err) => err?.statusCode === 403 && err?.code === 'MEDIA_WRITE_FORBIDDEN'
  );
  await assert.rejects(
    () => subTool.execute({ action: 'delete', subscriptionId: '1' }, { roleId: 'researcher' }),
    (err) => err?.statusCode === 403 && err?.code === 'MEDIA_WRITE_FORBIDDEN'
  );
  await assert.rejects(
    () =>
      dispatchTool.execute(
        { mode: 'raw_magnet_to_qb', magnet: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567' },
        { roleId: 'researcher' }
      ),
    (err) => err?.statusCode === 403 && err?.code === 'MEDIA_WRITE_FORBIDDEN'
  );
  await assert.rejects(
    () => qbTool.execute({ action: 'delete', hashes: ['abc123'] }, { roleId: 'researcher' }),
    (err) => err?.statusCode === 403 && err?.code === 'MEDIA_WRITE_FORBIDDEN'
  );
});

test('manifest V2 schemas have zero empty enums, zero plaintext secret fields, and vault-secret route enforces whitelist', async () => {
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.id, 'media-hub');
  assert.equal(manifest.mcp.namespace, 'media');
  assert.equal(Array.isArray(manifest.mcp.tools), true);
  assert.equal(manifest.mcp.tools.length, 8);

  // Verify no password/token fields in configSchema
  for (const field of manifest.configSchema) {
    assert.equal(Boolean(field.secret), false, `configSchema field "${field.key}" must not store secrets`);
    assert.doesNotMatch(field.key, /password|token|apikey|secret/i);
  }

  // Recursively verify NO empty string in any MCP tool JSON Schema enum
  function assertNoEmptyEnum(node, pathLabel) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.enum)) {
      for (const val of node.enum) {
        assert.notEqual(val, '', `Empty string found in enum at ${pathLabel}`);
      }
    }
    for (const [k, v] of Object.entries(node)) {
      assertNoEmptyEnum(v, `${pathLabel}.${k}`);
    }
  }
  for (const tool of manifest.mcp.tools) {
    assertNoEmptyEnum(tool.inputSchema, tool.name);
  }

  // Test POST /api/media-hub/vault-secret whitelist & zero plaintext echo
  const pluginCtx = createTestPluginCtx();
  async function invokeRoute(method, pathname, bodyObj) {
    const bodyBuf = bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const req = {
      method,
      headers: bodyBuf ? { 'content-type': 'application/json', 'content-length': String(bodyBuf.length) } : {},
      async *[Symbol.asyncIterator]() {
        if (bodyBuf) yield bodyBuf;
      },
    };
    let statusCode = 0;
    let rawBody = '';
    const res = {
      writeHead(sc) {
        statusCode = sc;
      },
      end(chunk) {
        rawBody = String(chunk || '');
      },
    };
    const url = new URL(`http://127.0.0.1${pathname}`);
    await handleMediaHubRoutes({ req, res, pathname, url, user: { id: 'admin' }, pluginCtx });
    return { statusCode, json: JSON.parse(rawBody || '{}'), rawBody };
  }

  const rejected = await invokeRoute('POST', '/api/media-hub/vault-secret', {
    secretKey: 'system_master_key',
    value: 'hack',
  });
  assert.equal(rejected.statusCode, 400);

  const saved = await invokeRoute('POST', '/api/media-hub/vault-secret', {
    secretKey: 'media_mp_token',
    value: 'TOP_SECRET_MP_VALUE_999',
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json.bound, true);
  assert.equal(saved.rawBody.includes('TOP_SECRET_MP_VALUE_999'), false, 'vault-secret response must never echo plaintext');
});
