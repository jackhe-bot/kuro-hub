import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

import { VALID_ICON_TYPES } from '../core/server/plugin-host.mjs';
import manifest from '../plugins/media-hub/manifest.mjs';
import { ensureMediaHubSchema } from '../plugins/media-hub/server/store.mjs';
import {
  isToolCapableCandidate,
  resolveAutoModelTarget,
} from '../plugins/media-hub/server/chat-engine.mjs';
import {
  buildOpenListWatchUrl,
  classifyStorageMedium,
  runEndpointsHealth,
  sanitizeMediaPath,
} from '../plugins/media-hub/server/mcp-tools.mjs';
import { handleMediaHubRoutes } from '../plugins/media-hub/server/routes.mjs';
import { runMediaDownloadWatcher } from '../plugins/media-hub/server/watcher-job.mjs';

function createPluginCtx({ config = {}, secrets = {} } = {}) {
  const db = new DatabaseSync(':memory:');
  ensureMediaHubSchema(db);
  const secretMap = new Map(Object.entries(secrets));
  let curConfig = {
    mpUrl: 'http://192.168.1.10:3000',
    qbUrl: 'http://192.168.1.10:8081',
    qbUsername: 'admin',
    embyUrl: 'http://192.168.1.10:8096',
    embyPublicUrl: 'https://emby.home.test',
    fnosMediaUrl: 'http://192.168.1.10:5666/v/',
    openlistUrl: 'http://192.168.1.10:5244',
    openlistPublicUrl: 'https://pan.home.test',
    webSearchProvider: 'auto',
    searxngUrl: '',
    webSearchCustomUrl: '',
    ...config,
  };
  const emitted = [];
  return {
    db,
    emitted,
    pluginCtx: {
      pluginId: 'media-hub',
      pluginDb: db,
      config: curConfig,
      getConfig: () => curConfig,
      setConfig: (next) => {
        curConfig = { ...curConfig, ...next };
      },
      storage: { baseDir: '' },
      resolveSecret: (ref) => secretMap.get(String(ref || '').replace(/^vault:\/\//i, '')) || '',
      async emitProactiveEvent(ev) {
        emitted.push(ev);
        return ev;
      },
    },
  };
}

async function invokeMediaRoute({ method = 'GET', urlPath, body = null, pluginCtx, deps = {} }) {
  const chunks = body !== null ? [Buffer.from(JSON.stringify(body), 'utf8')] : [];
  const req = Readable.from(chunks);
  req.method = method;
  req.url = urlPath;
  req.headers = { 'content-type': 'application/json' };

  let statusCode = 0;
  const outChunks = [];
  const res = {
    writeHead(sc) {
      statusCode = sc;
      return this;
    },
    setHeader() {},
    write(c) {
      outChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf8'));
      return true;
    },
    end(c) {
      if (c !== undefined) {
        outChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf8'));
      }
    },
  };
  const parsedUrl = new URL(`http://127.0.0.1${urlPath}`);
  await handleMediaHubRoutes(
    {
      req,
      res,
      pathname: parsedUrl.pathname,
      url: parsedUrl,
      user: { id: 'admin' },
      pluginCtx,
    },
    pluginCtx,
    deps
  );
  const raw = Buffer.concat(outChunks).toString('utf8');
  return { statusCode, raw, json: raw ? JSON.parse(raw) : {} };
}

test('plugin-host allows lucide icon type and media-hub manifest uses clapperboard + watch URL configs', () => {
  assert.ok(VALID_ICON_TYPES.includes('lucide'));
  const navIcon = manifest.nav.items[0].icon;
  assert.deepEqual(navIcon, { type: 'lucide', value: 'clapperboard', tone: 'indigo' });

  const schemaKeys = new Set(manifest.configSchema.map((f) => f.key));
  assert.ok(schemaKeys.has('embyPublicUrl'));
  assert.ok(schemaKeys.has('fnosMediaUrl'));
  assert.ok(schemaKeys.has('openlistPublicUrl'));
});

test('resolveAutoModelTarget skips CLI/ACP bridge and picks native tool-capable provider', () => {
  const acpProvider = {
    id: 'prov_agy_acp_bridge',
    name: 'Antigravity ACP Bridge (本机)',
    presetId: 'cli-acp-bridge',
    protocol: 'openai-chat',
    enabled: true,
    lastTestStatus: 'ok',
  };
  const deepseekProvider = {
    id: 'prov_deepseek_direct',
    name: 'DeepSeek Direct',
    presetId: 'deepseek',
    protocol: 'openai-chat',
    enabled: true,
    lastTestStatus: 'ok',
    models: [{ id: 'deepseek-flash', modelId: 'deepseek-flash', enabled: true }],
  };

  assert.equal(isToolCapableCandidate({ provider: acpProvider, modelId: 'antigravity/claude' }), false);
  assert.equal(isToolCapableCandidate({ provider: deepseekProvider, modelId: 'deepseek-flash' }), true);

  // Even if balanced/chat slots only return ACP bridge, auto resolver scans listProviders() and picks DeepSeek!
  const gw = {
    resolveTarget({ slot } = {}) {
      if (!slot || slot === 'chat' || slot === 'balanced' || slot === 'default') {
        return {
          slot: slot || 'balanced',
          candidates: [{ provider: acpProvider, modelId: 'antigravity/default' }],
        };
      }
      return { slot, candidates: [] };
    },
    listProviders() {
      return [acpProvider, deepseekProvider];
    },
  };

  const resolved = resolveAutoModelTarget(gw);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.providerId, 'prov_deepseek_direct');
  assert.equal(resolved.modelId, 'deepseek-flash');

  // If ONLY ACP bridge exists in the entire gateway, gracefully falls back to it instead of failing
  const acpOnlyGw = {
    resolveTarget: () => ({
      slot: 'balanced',
      candidates: [{ provider: acpProvider, modelId: 'agy-acp/default' }],
    }),
    listProviders: () => [acpProvider],
  };
  const fallback = resolveAutoModelTarget(acpOnlyGw);
  assert.equal(fallback.ok, true);
  assert.equal(fallback.providerId, 'prov_agy_acp_bridge');
});

test('qBittorrent LAN passwordless whitelist works across health test, config/test, and watcher auto-tracking', async () => {
  const { pluginCtx, emitted } = createPluginCtx({
    secrets: {
      // media_qb_password intentionally OMITTED!
      media_emby_api_key: 'emby-key-1',
    },
  });

  // 1. runEndpointsHealth & POST /api/media-hub/config/test accept empty qB password & return both endpoints and results
  const health = await runEndpointsHealth(
    pluginCtx,
    { probeLive: true, endpoints: ['qbittorrent'] },
    {
      createQbClient: ({ password }) => {
        assert.equal(password, '');
        return {
          probe: async () => ({ ok: true, version: 'v5.0.3', authMode: 'lan-whitelist', latencyMs: 12 }),
        };
      },
    }
  );
  assert.equal(health.endpoints[0].configured, true);
  assert.equal(health.endpoints[0].status, 'healthy');
  assert.deepEqual(health.endpoints[0].missingVaultKeys, []);

  const testRouteRes = await invokeMediaRoute({
    method: 'POST',
    urlPath: '/api/media-hub/config/test',
    body: { target: 'qb' },
    pluginCtx,
    deps: {
      createQbClient: () => ({
        probe: async () => ({ ok: true, version: 'v5.0.3', latencyMs: 9 }),
      }),
    },
  });
  assert.equal(testRouteRes.statusCode, 200);
  assert.equal(testRouteRes.json.ok, true);
  assert.equal(testRouteRes.json.endpoints.length, 1);
  assert.deepEqual(testRouteRes.json.results, testRouteRes.json.endpoints);

  // 2. Watcher auto-tracks active non-MP torrent, ignores historical completed torrent, and notifies on completion!
  let phase = 1;
  const watcherDeps = {
    createQbClient: ({ password }) => {
      assert.equal(password, '');
      return {
        listTorrents: async () => ({
          ok: true,
          items: [
            // Historical already-completed torrent -> must NOT spam inbox
            {
              hash: 'old_done_hash_111',
              name: 'Old.Movie.2020.1080p',
              state: 'pausedUP',
              progress: 1,
              size: 10 * 1024 ** 3,
              dlspeed: 0,
              savePath: '/media/媒体库/电影',
            },
            // Manual download started outside MP (no MP tags) -> auto-adopted on poll 1, completes on poll 2
            {
              hash: 'manual_dl_hash_222',
              name: 'Interstellar.2014.2160p.UHD.DoVi.REMUX',
              state: phase === 1 ? 'downloading' : 'uploading',
              progress: phase === 1 ? 0.45 : 1,
              size: 62 * 1024 ** 3,
              dlspeed: phase === 1 ? 15_000_000 : 0,
              savePath: '/media/媒体库/电影',
            },
          ],
        }),
      };
    },
    searchEmbyItems: async () => ({ ok: true, items: [] }),
  };

  const r1 = await runMediaDownloadWatcher(pluginCtx, watcherDeps);
  assert.equal(r1.ok, true);
  assert.equal(r1.skipped, false);
  assert.equal(r1.adoptedTorrents, 1);
  assert.equal(emitted.length, 0, 'Historical completed torrent must NOT emit notification');

  phase = 2;
  const r2 = await runMediaDownloadWatcher(pluginCtx, watcherDeps);
  assert.equal(r2.completedCount, 1);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].dedupeKey, 'media_hub:done:manual_dl_hash_222');
  assert.equal(emitted[0].actionView, 'media-hub');
  assert.match(emitted[0].summary, /4K/);
  assert.match(emitted[0].summary, /DoVi/);
  assert.match(emitted[0].summary, /飞牛 NAS 本地/);

  // Poll 3: zero duplicate notifications
  await runMediaDownloadWatcher(pluginCtx, watcherDeps);
  assert.equal(emitted.length, 1);
});

test('OpenList watch URL builder & path sanitizer never leak ?sign= query tokens', () => {
  const dirty = 'http://192.168.1.10:5244/d/115%E5%BD%B1%E8%A7%86/%E7%94%B5%E5%BD%B1/Dune.2024.mkv?sign=SECRET_TOKEN_123:0';
  assert.equal(sanitizeMediaPath(dirty).includes('SECRET_TOKEN_123'), false);
  assert.equal(sanitizeMediaPath(dirty).includes('?sign='), false);

  const olFromMs = buildOpenListWatchUrl({
    openlistBaseUrl: 'https://pan.home.test',
    mediaSourcePath: dirty,
  });
  assert.equal(olFromMs, 'https://pan.home.test/115%E5%BD%B1%E8%A7%86/%E7%94%B5%E5%BD%B1/Dune.2024.mkv');
  assert.equal(olFromMs.includes('sign='), false);

  const olFrom115Dir = buildOpenListWatchUrl({
    openlistBaseUrl: 'https://pan.home.test',
    path: '/media/115/电视剧/国产剧/棋魂 (2020) {tmdbid=112217}',
  });
  assert.ok(olFrom115Dir.startsWith('https://pan.home.test/115%E5%BD%B1%E8%A7%86/'));
  assert.equal(olFrom115Dir.includes('sign='), false);

  assert.equal(classifyStorageMedium({ path: '/media/115/电影/a.strm' }).mediumKey, '115');
  assert.equal(classifyStorageMedium({ path: '/media/媒体库/电影/a.mkv', destStorage: 'local' }).mediumKey, 'fnos_local');
});

test('GET /library, /media-detail, /tasks and DELETE /mp/subscriptions/:id work end-to-end with 115 + NAS merge', async () => {
  const { pluginCtx } = createPluginCtx({
    secrets: {
      tmdb_api: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
      media_mp_token: 'mp-secret',
      media_emby_api_key: 'emby-secret',
    },
  });

  let deletedSubId = '';
  const deps = {
    probeEmby: async () => ({ ok: true, id: 'srv-001', serverName: 'HomeEmby', version: '4.8' }),
    listEmbyVirtualFolders: async () => ({
      ok: true,
      folders: [
        { name: '115 电影', collectionType: 'movies', locations: ['/media/115/电影'], itemId: 'vf1' },
        { name: '115 剧集', collectionType: 'tvshows', locations: ['/media/115/电视剧'], itemId: 'vf2' },
      ],
    }),
    listEmbyLibraryItems: async () => ({
      ok: true,
      totalCount: 1,
      items: [
        {
          id: 'emby-101',
          title: '沙丘2',
          originalTitle: 'Dune: Part Two',
          mediaType: 'movie',
          year: '2024',
          rating: 8.4,
          genres: ['科幻', '冒险'],
          overview: '史诗科幻续作',
          runtimeMinutes: 166,
          path: '/media/115/电影/沙丘2 (2024)/沙丘2.strm',
          mediaSourcePath: 'http://192.168.1.10:5244/d/115%E5%BD%B1%E8%A7%86/%E7%94%B5%E5%BD%B1/Dune2.2160p.DoVi.mkv?sign=LEAK_ME_NOT',
          specs: ['4K', 'DoVi'],
          resolution: '4K',
          sizeGb: 42.5,
          tmdbId: '693134',
          imdbId: 'tt15239678',
          posterUrl: '/api/media-hub/poster?src=mock&exp=9999999999&sig=000',
          dateCreated: '2026-12-19T12:00:00Z',
        },
      ],
    }),
    getEmbyItemDetail: async () => ({
      ok: true,
      item: {
        id: 'emby-101',
        title: '沙丘2',
        originalTitle: 'Dune: Part Two',
        mediaType: 'movie',
        year: '2024',
        rating: 8.4,
        genres: ['科幻'],
        overview: '史诗科幻续作',
        runtimeMinutes: 166,
        path: '/media/115/电影/沙丘2 (2024)/沙丘2.strm',
        mediaSourcePath: 'http://192.168.1.10:5244/d/115%E5%BD%B1%E8%A7%86/%E7%94%B5%E5%BD%B1/Dune2.2160p.DoVi.mkv?sign=LEAK_ME_NOT',
        specs: ['4K', 'DoVi'],
        sizeGb: 42.5,
        tmdbId: '693134',
        posterUrl: '/api/media-hub/poster?src=mock&exp=9999999999&sig=000',
        mediaSources: [
          {
            path: 'http://192.168.1.10:5244/d/115%E5%BD%B1%E8%A7%86/%E7%94%B5%E5%BD%B1/Dune2.2160p.DoVi.mkv?sign=LEAK_ME_NOT',
            sizeGb: 42.5,
            specs: ['4K', 'DoVi'],
          },
        ],
      },
    }),
    getTmdbMediaDetail: async () => ({
      ok: true,
      tmdbId: '693134',
      mediaType: 'movie',
      title: '沙丘2',
      originalTitle: 'Dune: Part Two',
      year: '2024',
      releaseDate: '2024-02-27',
      rating: 8.3,
      runtimeMinutes: 166,
      genres: ['科幻', '冒险'],
      overview: '完整 TMDB 简介',
      directors: ['丹尼斯·维伦纽瓦'],
      cast: ['提莫西·查拉梅', '赞达亚'],
      castDetails: [{ name: '提莫西·查拉梅', character: 'Paul Atreides' }],
      posterUrl: '/api/media-hub/poster?src=tmdb_p&exp=9999999999&sig=111',
      backdropUrl: '/api/media-hub/poster?src=tmdb_b&exp=9999999999&sig=222',
      imdbId: 'tt15239678',
    }),
    listMpTransferHistory: async () => ({
      ok: true,
      total: 2,
      items: [
        // Matches Emby item by tmdbId -> merged into BOTH 115 + 飞牛 NAS 本地!
        {
          id: 1,
          title: '沙丘2',
          year: '2024',
          mediaType: 'movie',
          tmdbId: '693134',
          mode: 'link',
          status: true,
          src: '/downloads/Dune2.2160p.REMUX.mkv',
          dest: '/media/媒体库/电影/沙丘2 (2024)/Dune2.2160p.REMUX.mkv',
          destStorage: 'local',
          date: '2026-12-20 08:00:00',
          image: 'https://image.tmdb.org/t/p/original/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg',
        },
        // Local NAS ONLY item -> must ALSO appear on Poster Wall with signed TMDB poster!
        {
          id: 2,
          title: '奥本海默',
          year: '2023',
          mediaType: 'movie',
          tmdbId: '872585',
          mode: 'link',
          status: true,
          src: '/downloads/Oppenheimer.2023.2160p.mkv',
          dest: '/media/媒体库/电影/奥本海默 (2023)/Oppenheimer.2023.2160p.mkv',
          destStorage: 'local',
          date: '2026-12-18 10:00:00',
          image: 'https://image.tmdb.org/t/p/original/8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg',
        },
      ],
    }),
    listMpSubscriptions: async () => ({
      ok: true,
      items: [
        {
          id: 42,
          name: '人生切割术',
          year: '2025',
          type: '电视剧',
          mediaType: 'tv',
          tmdbId: '95396',
          season: 2,
          state: 'R',
          totalEpisode: 10,
          lackEpisode: 3,
          poster: 'https://image.tmdb.org/t/p/w500/pPHpeI2X1qEd1CS1SeyrdhZ4qnT.jpg',
        },
      ],
    }),
    deleteMpSubscription: async ({ subscribeId }) => {
      deletedSubId = String(subscribeId);
      return { ok: true };
    },
    createQbClient: () => ({
      listTorrents: async () => ({
        ok: true,
        items: [
          {
            hash: 'act111',
            name: 'Severance.S02E05.2160p.DoVi.WEB-DL',
            state: 'downloading',
            progress: 0.62,
            size: 5 * 1024 ** 3,
            dlspeed: 12 * 1024 * 1024,
            upspeed: 0,
            savePath: '/media/媒体库/剧集',
            addedOn: 1766200000,
          },
          {
            hash: 'done222',
            name: 'Dune.Part.Two.2024.2160p.REMUX',
            state: 'uploading',
            progress: 1,
            size: 64 * 1024 ** 3,
            dlspeed: 0,
            upspeed: 2 * 1024 * 1024,
            savePath: '/media/媒体库/电影',
            addedOn: 1766100000,
          },
        ],
      }),
      getTransferInfo: async () => ({ ok: true, dlSpeed: 12 * 1024 * 1024, upSpeed: 2 * 1024 * 1024 }),
    }),
  };

  // 1. GET /api/media-hub/library
  const libRes = await invokeMediaRoute({ urlPath: '/api/media-hub/library?refresh=1', pluginCtx, deps });
  assert.equal(libRes.statusCode, 200);
  assert.equal(libRes.json.ok, true);
  assert.equal(libRes.json.total, 2);
  assert.equal(libRes.json.embyServerId, 'srv-001');
  assert.equal(libRes.json.mediumCounts.both, 1);
  assert.equal(libRes.json.mediumCounts['115'], 1);
  assert.equal(libRes.json.mediumCounts.fnos_local, 2);
  assert.equal(libRes.raw.includes('LEAK_ME_NOT'), false, 'Library must NEVER leak ?sign= tokens');

  const dune = libRes.json.items.find((i) => i.tmdbId === '693134');
  assert.ok(dune);
  assert.equal(dune.category, '115 电影');
  assert.ok(dune.storageMedia.includes('115 网盘'));
  assert.ok(dune.storageMedia.includes('飞牛 NAS 本地'));
  assert.equal(dune.embyWatchUrl, 'https://emby.home.test/web/index.html#!/item?id=emby-101&serverId=srv-001');
  assert.equal(dune.fnosWatchUrl, 'http://192.168.1.10:5666/v/');
  assert.equal(dune.openlistWatchUrl, 'https://pan.home.test/115%E5%BD%B1%E8%A7%86/%E7%94%B5%E5%BD%B1/Dune2.2160p.DoVi.mkv');

  const opp = libRes.json.items.find((i) => i.tmdbId === '872585');
  assert.ok(opp, 'MP local-only NAS item must appear on poster wall');
  assert.ok(opp.posterUrl.startsWith('/api/media-hub/poster?'));

  // Filter ?medium=both returns only Dune 2
  const bothRes = await invokeMediaRoute({ urlPath: '/api/media-hub/library?medium=both', pluginCtx, deps });
  assert.equal(bothRes.json.filteredTotal, 1);
  assert.equal(bothRes.json.items[0].tmdbId, '693134');

  // 2. GET /api/media-hub/media-detail
  const detRes = await invokeMediaRoute({
    urlPath: '/api/media-hub/media-detail?embyId=emby-101&tmdbId=693134&mediaType=movie',
    pluginCtx,
    deps,
  });
  assert.equal(detRes.statusCode, 200);
  assert.equal(detRes.raw.includes('LEAK_ME_NOT'), false);
  const d = detRes.json.detail;
  assert.equal(d.title, '沙丘2');
  assert.deepEqual(d.directors, ['丹尼斯·维伦纽瓦']);
  assert.ok(d.cast.includes('提莫西·查拉梅'));
  assert.ok(d.backdropUrl.startsWith('/api/media-hub/poster?'));
  assert.equal(d.locations.length, 2);
  assert.equal(d.openlistWatchUrl, 'https://pan.home.test/115%E5%BD%B1%E8%A7%86/%E7%94%B5%E5%BD%B1/Dune2.2160p.DoVi.mkv');
  assert.equal(d.qbMatches.length, 1);

  // 3. GET /api/media-hub/tasks
  const tasksRes = await invokeMediaRoute({ urlPath: '/api/media-hub/tasks', pluginCtx, deps });
  assert.equal(tasksRes.statusCode, 200);
  assert.equal(tasksRes.json.active.qbActive.length, 1);
  assert.equal(tasksRes.json.active.qbActive[0].stateLabel, '下载中');
  assert.equal(tasksRes.json.active.mpSubscriptions.length, 1);
  assert.ok(tasksRes.json.active.mpSubscriptions[0].posterUrl.startsWith('/api/media-hub/poster?'));
  assert.equal(tasksRes.json.completed.qbCompleted.length, 1);
  assert.equal(tasksRes.json.completed.qbCompleted[0].embyWatchUrl, dune.embyWatchUrl);
  assert.equal(tasksRes.json.completed.mpHistory.length, 2);

  // 4. DELETE /api/media-hub/mp/subscriptions/42
  const delRes = await invokeMediaRoute({
    method: 'DELETE',
    urlPath: '/api/media-hub/mp/subscriptions/42',
    pluginCtx,
    deps,
  });
  assert.equal(delRes.statusCode, 200);
  assert.equal(delRes.json.deleted, true);
  assert.equal(deletedSubId, '42');
});
