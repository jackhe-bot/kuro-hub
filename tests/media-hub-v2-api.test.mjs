import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

import { VALID_ICON_TYPES } from '../core/server/plugin-host.mjs';
import manifest from '../plugins/media-hub/manifest.mjs';
import {
  ensureMediaHubSchema,
  getMediaMetadataCache,
  getMediaMetadataCacheMap,
  upsertMediaMetadataCache,
} from '../plugins/media-hub/server/store.mjs';
import {
  isToolCapableCandidate,
  resolveAutoModelTarget,
  synthesizeFallbackMediaCards,
} from '../plugins/media-hub/server/chat-engine.mjs';
import {
  listMpMediaServerLatest,
  scanMpLocalLibrary,
} from '../plugins/media-hub/server/adapters/moviepilot.mjs';
import {
  parseTorrentMediaQuery,
  scrapeTmdbMetadata,
} from '../plugins/media-hub/server/adapters/tmdb-douban.mjs';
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
    baseUrl: 'https://api.deepseek.com/v1',
    hasApiKey: true,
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

  // If ONLY ACP bridge exists (no tool-capable provider), refuses instead of silently returning broken ACP bridge
  const acpOnlyGw = {
    resolveTarget: () => ({
      slot: 'balanced',
      candidates: [{ provider: acpProvider, modelId: 'agy-acp/default' }],
    }),
    listProviders: () => [acpProvider],
  };
  const fallback = resolveAutoModelTarget(acpOnlyGw);
  assert.equal(fallback.ok, false);
  assert.match(fallback.error, /工具调用|模型网关/);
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
    scanMpLocalLibrary: async () => ({ ok: true, items: [], scannedRoots: ['/media/媒体库/'] }),
    listMpMediaServerLatest: async () => ({
      ok: true,
      serverName: '飞牛',
      fnosItemLinks: new Map(),
      fnosLibraryLinks: new Map(),
    }),
    scrapeTmdbMetadata: async ({ tmdbId, title }) => ({
      ok: true,
      tmdbId: tmdbId || '95396',
      mediaType: tmdbId === '872585' ? 'movie' : 'tv',
      title: title || '人生切割术',
      originalTitle: title === 'Severance' ? 'Severance' : 'Oppenheimer',
      year: tmdbId === '872585' ? '2023' : '2022',
      rating: 8.4,
      genres: ['剧情'],
      overview: '测试刮削简介',
      posterPath: '/mockPoster123.jpg',
      backdropPath: '/mockBackdrop123.jpg',
    }),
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

test('parseTorrentMediaQuery cleanly extracts title, year, and mediaType across PT & NAS names', () => {
  assert.deepEqual(
    parseTorrentMediaQuery('The.Lord.of.the.Rings.2001.2160p.BluRay.DoVi.x265-WiKi'),
    { title: 'The Lord of the Rings', year: '2001', mediaType: 'movie' }
  );
  assert.deepEqual(
    parseTorrentMediaQuery('[指环王1：护戒使者].2001.EE.1080p'),
    { title: '指环王1：护戒使者', year: '2001', mediaType: 'movie' }
  );
  assert.deepEqual(
    parseTorrentMediaQuery('Dune.Part.Two.2024.2160p'),
    { title: 'Dune Part Two', year: '2024', mediaType: 'movie' }
  );
  assert.deepEqual(
    parseTorrentMediaQuery('Severance.S02E01.2160p'),
    { title: 'Severance', year: '', mediaType: 'tv' }
  );
  assert.deepEqual(
    parseTorrentMediaQuery('[ANi] 葬送的芙莉莲 / Sousou no Frieren - 28 [1080P][Baha]'),
    { title: '葬送的芙莉莲', year: '', mediaType: 'tv' }
  );
  assert.deepEqual(
    parseTorrentMediaQuery('三傻大闹宝莱坞 (2009) {tmdbid=20453}'),
    { title: '三傻大闹宝莱坞', year: '2009', mediaType: 'movie' }
  );
  assert.deepEqual(
    parseTorrentMediaQuery('【高清剧集网】人生切割术.Severance.S02.2025.2160p.WEB-DL'),
    { title: '人生切割术', year: '2025', mediaType: 'tv' }
  );
});

test('scanMpLocalLibrary + listMpMediaServerLatest merge with Emby 115 and rebase 飞牛影视 deep links', async () => {
  const mockMpFetch = async (url, init = {}) => {
    const u = String(url);
    const makeRes = (body, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(body),
      json: async () => body,
    });

    if (u.includes('/api/v1/system/setting/Directories')) {
      return makeRes({
        success: true,
        data: {
          value: [
            {
              name: '本地媒体库',
              storage: 'local',
              download_path: '/downloads',
              library_storage: 'local',
              library_path: '/media/媒体库/',
            },
            {
              name: '115网盘',
              storage: 'u115',
              library_storage: 'u115',
              library_path: '/115影视/',
            },
          ],
        },
      });
    }

    if (u.includes('/api/v1/storage/list')) {
      const reqBody = JSON.parse(String(init.body || '{}'));
      const p = reqBody.path;
      if (p === '/media/媒体库/') {
        return makeRes([
          { name: '电影', type: 'dir', path: '/media/媒体库/电影/' },
          { name: '电视剧', type: 'dir', path: '/media/媒体库/电视剧/' },
        ]);
      }
      if (p === '/media/媒体库/电影/') {
        return makeRes([
          { name: '外语电影', type: 'dir', path: '/media/媒体库/电影/外语电影/' },
        ]);
      }
      if (p === '/media/媒体库/电视剧/') {
        return makeRes([
          { name: '欧美剧', type: 'dir', path: '/media/媒体库/电视剧/欧美剧/' },
        ]);
      }
      if (p === '/media/媒体库/电影/外语电影/') {
        return makeRes([
          { name: '三傻大闹宝莱坞 (2009) {tmdbid=20453}', type: 'dir', path: '/media/媒体库/电影/外语电影/三傻大闹宝莱坞 (2009) {tmdbid=20453}', modify_time: 1766000000 },
          { name: '小人物 (2021) {tmdbid=615457}', type: 'dir', path: '/media/媒体库/电影/外语电影/小人物 (2021) {tmdbid=615457}', modify_time: 1766100000 },
        ]);
      }
      if (p === '/media/媒体库/电视剧/欧美剧/') {
        return makeRes([
          { name: '人生切割术 (2022) {tmdbid=95396}', type: 'dir', path: '/media/媒体库/电视剧/欧美剧/人生切割术 (2022) {tmdbid=95396}', modify_time: 1766200000 },
        ]);
      }
      return makeRes([]);
    }

    if (u.includes('/api/v1/system/setting/MediaServers')) {
      return makeRes({
        success: true,
        data: {
          value: [
            { name: '飞牛', type: 'trimemedia', enabled: true, config: { host: 'http://192.168.1.10:5666' } },
          ],
        },
      });
    }
    if (u.includes('/api/v1/mediaserver/latest')) {
      return makeRes({
        success: true,
        data: [
          { id: 'fn-1', title: '三傻大闹宝莱坞', type: '电影', link: 'http://192.168.1.10:5666/v/movie/abc-20453' },
        ],
      });
    }
    if (u.includes('/api/v1/mediaserver/library')) {
      return makeRes({
        success: true,
        data: [
          { id: 'lib-1', name: '外语电影', link: 'http://192.168.1.10:5666/v/library/foreign-movies' },
          { id: 'lib-2', name: '电视剧', link: 'http://192.168.1.10:5666/v/library/tv-all' },
        ],
      });
    }

    return makeRes({ error: 'unexpected' }, 404);
  };

  // Direct adapter verification
  const scanned = await scanMpLocalLibrary({
    baseUrl: 'http://192.168.1.10:3000',
    tokenOrCreds: 'mp-api-token',
    fetchImpl: mockMpFetch,
  });
  assert.equal(scanned.ok, true);
  assert.deepEqual(scanned.scannedRoots, ['/media/媒体库/']);
  assert.equal(scanned.items.length, 3);
  const idiots = scanned.items.find((i) => i.tmdbId === '20453');
  assert.equal(idiots.title, '三傻大闹宝莱坞');
  assert.equal(idiots.year, '2009');
  assert.equal(idiots.mediaType, 'movie');
  assert.equal(idiots.category, '外语电影');
  assert.equal(idiots.mediumKey, 'fnos_local');

  const fnosLinks = await listMpMediaServerLatest({
    baseUrl: 'http://192.168.1.10:3000',
    tokenOrCreds: 'mp-api-token',
    fetchImpl: mockMpFetch,
  });
  assert.equal(fnosLinks.ok, true);
  assert.equal(fnosLinks.serverName, '飞牛');
  assert.equal(fnosLinks.fnosItemLinks.get('三傻大闹宝莱坞'), '/v/movie/abc-20453');
  assert.equal(fnosLinks.fnosLibraryLinks.get('外语电影'), '/v/library/foreign-movies');

  // Full /library route merge: Emby 115 has 小人物 (615457) + Local NAS has 三傻 (20453), 小人物 (615457), 人生切割术 (95396)
  const { pluginCtx } = createPluginCtx({
    config: { fnosMediaUrl: 'https://fnos.home.test/v/' },
    secrets: {
      tmdb_api: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
      media_mp_token: 'mp-api-token',
      media_emby_api_key: 'emby-key',
    },
  });

  const scrapedIds = [];
  const deps = {
    fetchImpl: mockMpFetch,
    probeEmby: async () => ({ ok: true, id: 'srv-emby-1' }),
    listEmbyVirtualFolders: async () => ({
      ok: true,
      folders: [{ name: '115 电影', collectionType: 'movies', locations: ['/media/115/电影'] }],
    }),
    listEmbyLibraryItems: async () => ({
      ok: true,
      items: [
        {
          id: 'em-615457',
          title: '小人物',
          originalTitle: 'Nobody',
          mediaType: 'movie',
          year: '2021',
          rating: 7.4,
          genres: ['动作'],
          path: '/media/115/电影/小人物 (2021)/Nobody.strm',
          specs: ['4K'],
          tmdbId: '615457',
          posterUrl: '/api/media-hub/poster?src=emby615&exp=9999999999&sig=abc',
        },
      ],
    }),
    listMpTransferHistory: async () => ({ ok: true, items: [] }),
    scrapeTmdbMetadata: async ({ tmdbId, title, mediaType }) => {
      scrapedIds.push(tmdbId || title);
      return {
        ok: true,
        tmdbId: tmdbId || '999',
        mediaType: mediaType === 'tv' ? 'tv' : 'movie',
        title,
        originalTitle: tmdbId === '20453' ? '3 Idiots' : 'Severance',
        year: tmdbId === '20453' ? '2009' : '2022',
        rating: tmdbId === '20453' ? 8.4 : 8.6,
        genres: tmdbId === '20453' ? ['喜剧', '剧情'] : ['科幻', '悬疑'],
        overview: '已自动刮削简介',
        posterPath: `/poster_${tmdbId}.jpg`,
        backdropPath: `/back_${tmdbId}.jpg`,
      };
    },
  };

  const libRes = await invokeMediaRoute({ urlPath: '/api/media-hub/library?refresh=1', pluginCtx, deps });
  assert.equal(libRes.statusCode, 200);
  assert.equal(libRes.json.total, 3);
  assert.equal(libRes.json.mediumCounts['115'], 1);
  assert.equal(libRes.json.mediumCounts.fnos_local, 3);
  assert.equal(libRes.json.mediumCounts.both, 1);
  assert.equal(libRes.json.missingPosterCount, 0);
  assert.equal(libRes.json.scrapedNowCount, 2);
  assert.deepEqual(scrapedIds.sort(), ['20453', '95396']);

  const itemIdiots = libRes.json.items.find((i) => i.tmdbId === '20453');
  assert.ok(itemIdiots);
  assert.equal(itemIdiots.fnosWatchUrl, 'https://fnos.home.test/v/movie/abc-20453', 'Rebases 飞牛影视 exact deep link onto custom public host');
  assert.ok(itemIdiots.posterUrl.startsWith('/api/media-hub/poster?'));
  assert.equal(itemIdiots.rating, 8.4);

  const itemNobody = libRes.json.items.find((i) => i.tmdbId === '615457');
  assert.ok(itemNobody.mediumKeys.includes('115'));
  assert.ok(itemNobody.mediumKeys.includes('fnos_local'));

  const itemSeverance = libRes.json.items.find((i) => i.tmdbId === '95396');
  assert.equal(itemSeverance.fnosWatchUrl, 'https://fnos.home.test/v/library/tv-all', 'Falls back to 飞牛影视 library link');
  assert.ok(itemSeverance.posterUrl.startsWith('/api/media-hub/poster?'));
});

test('media_metadata_cache persists across calls, POST /library/scrape scrapes remaining items, and GET /tasks enriches posters', async () => {
  const { db, pluginCtx } = createPluginCtx({
    config: { fnosMediaUrl: 'https://fnos.home.test/v/' },
    secrets: {
      tmdb_api: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
      media_mp_token: 'mp-token',
      media_emby_api_key: 'emby-key',
    },
  });

  // 1. Direct SQLite cache helpers check
  upsertMediaMetadataCache(db, {
    cacheKey: 'tmdb:20453',
    tmdbId: '20453',
    mediaType: 'movie',
    title: '三傻大闹宝莱坞',
    originalTitle: '3 Idiots',
    year: '2009',
    rating: 8.4,
    genres: ['喜剧', '剧情'],
    overview: '印度经典喜剧',
    posterPath: '/idiots20453.jpg',
    backdropPath: '/idiots_bg.jpg',
  });
  const single = getMediaMetadataCache(db, 'tmdb:20453');
  assert.equal(single.title, '三傻大闹宝莱坞');
  assert.equal(single.posterPath, '/idiots20453.jpg');
  const mapHit = getMediaMetadataCacheMap(db, ['tmdb:20453', 'tmdb:missing']);
  assert.equal(mapHit.size, 1);

  // 2. POST /api/media-hub/library/scrape scrapes uncached local NAS item + active qB torrent
  let scrapeCalls = 0;
  const deps = {
    probeEmby: async () => ({ ok: true, id: 'srv-1' }),
    listEmbyVirtualFolders: async () => ({ ok: true, folders: [] }),
    listEmbyLibraryItems: async () => ({ ok: true, items: [] }),
    listMpTransferHistory: async () => ({
      ok: true,
      items: [
        {
          id: 99,
          title: '三傻大闹宝莱坞',
          year: '2009',
          mediaType: 'movie',
          tmdbId: '20453',
          dest: '/media/媒体库/电影/外语电影/三傻大闹宝莱坞 (2009) {tmdbid=20453}',
          destStorage: 'local',
          image: '',
        },
      ],
    }),
    scanMpLocalLibrary: async () => ({
      ok: true,
      scannedRoots: ['/media/媒体库/'],
      items: [
        {
          title: '三傻大闹宝莱坞',
          year: '2009',
          tmdbId: '20453',
          mediaType: 'movie',
          category: '外语电影',
          path: '/media/媒体库/电影/外语电影/三傻大闹宝莱坞 (2009) {tmdbid=20453}',
          storageMedium: '飞牛 NAS 本地',
          mediumKey: 'fnos_local',
        },
        {
          title: '星际穿越',
          year: '2014',
          tmdbId: '157336',
          mediaType: 'movie',
          category: '外语电影',
          path: '/media/媒体库/电影/外语电影/星际穿越 (2014) {tmdbid=157336}',
          storageMedium: '飞牛 NAS 本地',
          mediumKey: 'fnos_local',
        },
      ],
    }),
    listMpMediaServerLatest: async () => ({
      ok: true,
      serverName: '飞牛',
      fnosItemLinks: new Map([['星际穿越', '/v/movie/interstellar-157336']]),
      fnosLibraryLinks: new Map(),
    }),
    listMpSubscriptions: async () => ({
      ok: true,
      items: [
        {
          id: 7,
          name: '怪奇物语',
          year: '2016',
          type: '电视剧',
          mediaType: 'tv',
          tmdbId: '66732',
          season: 5,
          state: 'R',
          poster: '',
        },
      ],
    }),
    createQbClient: () => ({
      listTorrents: async () => ({
        ok: true,
        items: [
          {
            hash: 'lotr_active_001',
            name: 'The.Lord.of.the.Rings.2001.2160p.BluRay.DoVi.x265-WiKi',
            state: 'downloading',
            progress: 0.35,
            size: 48 * 1024 ** 3,
            dlspeed: 20 * 1024 * 1024,
            upspeed: 0,
            savePath: '/media/媒体库/电影',
            addedOn: 1766200000,
          },
          {
            hash: 'inter_done_002',
            name: 'Interstellar.2014.2160p.UHD.REMUX',
            state: 'uploading',
            progress: 1,
            size: 62 * 1024 ** 3,
            dlspeed: 0,
            upspeed: 1 * 1024 * 1024,
            savePath: '/media/媒体库/电影',
            addedOn: 1766100000,
          },
        ],
      }),
      getTransferInfo: async () => ({ ok: true, dlSpeed: 20 * 1024 * 1024, upSpeed: 1 * 1024 * 1024 }),
    }),
    scrapeTmdbMetadata: async ({ tmdbId, title, mediaType }) => {
      scrapeCalls += 1;
      if (tmdbId === '157336' || /interstellar|星际穿越/i.test(title)) {
        return {
          ok: true,
          tmdbId: '157336',
          mediaType: 'movie',
          title: '星际穿越',
          originalTitle: 'Interstellar',
          year: '2014',
          rating: 8.7,
          genres: ['科幻', '冒险'],
          overview: '穿越虫洞拯救人类',
          posterPath: '/interstellar157336.jpg',
          backdropPath: '/interstellar_bg.jpg',
        };
      }
      if (/lord of the rings/i.test(title)) {
        return {
          ok: true,
          tmdbId: '120',
          mediaType: 'movie',
          title: '指环王：护戒使者',
          originalTitle: 'The Lord of the Rings: The Fellowship of the Ring',
          year: '2001',
          rating: 8.4,
          genres: ['奇幻', '冒险'],
          overview: '中土奇幻史诗',
          posterPath: '/lotr120.jpg',
          backdropPath: '/lotr_bg.jpg',
        };
      }
      return {
        ok: true,
        tmdbId: tmdbId || '66732',
        mediaType: mediaType === 'tv' ? 'tv' : 'movie',
        title: title || '怪奇物语',
        originalTitle: 'Stranger Things',
        year: '2016',
        rating: 8.6,
        genres: ['悬疑', '科幻'],
        overview: '霍金斯小镇奇案',
        posterPath: '/st66732.jpg',
        backdropPath: '/st_bg.jpg',
      };
    },
  };

  const scrapeRes = await invokeMediaRoute({
    method: 'POST',
    urlPath: '/api/media-hub/library/scrape',
    body: { force: false, limit: 20, includeTasks: true },
    pluginCtx,
    deps,
  });
  assert.equal(scrapeRes.statusCode, 200);
  assert.equal(scrapeRes.json.ok, true);
  assert.equal(scrapeRes.json.totalLibrary, 2);
  assert.equal(scrapeRes.json.remainingMissingCount, 0);
  assert.ok(scrapeRes.json.scrapedCount >= 3);

  // Verify SQLite cache now holds all scraped entries & subsequent GET /tasks hits cache with 0 extra TMDB calls!
  assert.ok(getMediaMetadataCache(db, 'tmdb:157336'));
  assert.ok(getMediaMetadataCache(db, 'tmdb:120'));
  assert.ok(getMediaMetadataCache(db, 'tmdb:66732'));

  const callsBeforeTasks = scrapeCalls;
  const tasksRes = await invokeMediaRoute({ urlPath: '/api/media-hub/tasks', pluginCtx, deps });
  assert.equal(tasksRes.statusCode, 200);
  assert.equal(scrapeCalls, callsBeforeTasks, 'GET /tasks should hit persistent SQLite cache without redundant TMDB scrape');

  const activeLotr = tasksRes.json.active.qbActive[0];
  assert.equal(activeLotr.cleanTitle, '指环王：护戒使者');
  assert.equal(activeLotr.tmdbId, '120');
  assert.equal(activeLotr.year, '2001');
  assert.equal(activeLotr.rating, 8.4);
  assert.ok(activeLotr.posterUrl.startsWith('/api/media-hub/poster?'));

  const completedInter = tasksRes.json.completed.qbCompleted[0];
  assert.equal(completedInter.cleanTitle, '星际穿越');
  assert.equal(completedInter.tmdbId, '157336');
  assert.ok(completedInter.posterUrl.startsWith('/api/media-hub/poster?'));
  assert.equal(completedInter.fnosWatchUrl, 'https://fnos.home.test/v/movie/interstellar-157336');

  const subSt = tasksRes.json.active.mpSubscriptions[0];
  assert.ok(subSt.posterUrl.startsWith('/api/media-hub/poster?'));
  assert.equal(subSt.rating, 8.6);

  const histIdiots = tasksRes.json.completed.mpHistory[0];
  assert.ok(histIdiots.posterUrl.startsWith('/api/media-hub/poster?'));
  assert.equal(histIdiots.rating, 8.4);

  // 3. GET /api/media-hub/overview counts.activeTasksCount reflects ONLY qbActiveCount (not + subsCount!)
  const ovRes = await invokeMediaRoute({
    urlPath: '/api/media-hub/overview',
    pluginCtx,
    deps: {
      ...deps,
      listEmbyRecent: async () => ({ ok: true, items: [] }),
    },
  });
  assert.equal(ovRes.statusCode, 200);
  assert.equal(ovRes.json.counts.qbActiveCount, 1);
  assert.equal(ovRes.json.counts.subsCount, 1);
  assert.equal(ovRes.json.counts.activeTasksCount, 1, 'activeTasksCount must equal qbActiveCount, separate from long-term subsCount');
});

test('scrapeTmdbMetadata falls back from /movie/:id 404 to /tv/:id and searches by title+year', async () => {
  const seenUrls = [];
  const mockTmdbFetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes('/movie/95396')) {
      return {
        ok: false,
        status: 404,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({ status_message: 'Not found' }),
        json: async () => ({ status_message: 'Not found' }),
      };
    }
    if (u.includes('/tv/95396')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            id: 95396,
            name: '人生切割术',
            original_name: 'Severance',
            first_air_date: '2022-02-17',
            vote_average: 8.42,
            genres: [{ id: 18, name: '剧情' }],
            overview: '记忆切割手术',
            poster_path: '/sev95396.jpg',
            backdrop_path: '/sev_bg.jpg',
          }),
        json: async () => ({
          id: 95396,
          name: '人生切割术',
          original_name: 'Severance',
          first_air_date: '2022-02-17',
          vote_average: 8.42,
          genres: [{ id: 18, name: '剧情' }],
          overview: '记忆切割手术',
          poster_path: '/sev95396.jpg',
          backdrop_path: '/sev_bg.jpg',
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () =>
        JSON.stringify({
          results: [
            {
              id: 120,
              title: '指环王：护戒使者',
              original_title: 'The Lord of the Rings: The Fellowship of the Ring',
              release_date: '2001-12-18',
              vote_average: 8.4,
              vote_count: 25000,
              genre_ids: [12, 14],
              overview: '中土传奇开篇',
              poster_path: '/lotr1.jpg',
              backdrop_path: '/lotr1_bg.jpg',
            },
          ],
        }),
      json: async () => ({ results: [] }),
    };
  };

  const tvFallback = await scrapeTmdbMetadata({
    tmdbId: '95396',
    mediaType: 'movie',
    tmdbApiKey: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
    fetchImpl: mockTmdbFetch,
  });
  assert.equal(tvFallback.ok, true);
  assert.equal(tvFallback.mediaType, 'tv');
  assert.equal(tvFallback.title, '人生切割术');
  assert.equal(tvFallback.posterPath, '/sev95396.jpg');
  assert.ok(seenUrls.some((u) => u.includes('/movie/95396')));
  assert.ok(seenUrls.some((u) => u.includes('/tv/95396')));

  const byTitle = await scrapeTmdbMetadata({
    title: 'The Lord of the Rings',
    year: '2001',
    mediaType: 'movie',
    tmdbApiKey: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
    fetchImpl: mockTmdbFetch,
  });
  assert.equal(byTitle.ok, true);
  assert.equal(byTitle.tmdbId, '120');
  assert.equal(byTitle.posterPath, '/lotr1.jpg');
});

test('synthesizeFallbackMediaCards ranks inventory & high-rated classics ahead of unreleased future titles', () => {
  const block = synthesizeFallbackMediaCards({
    discoverResults: [
      {
        ok: true,
        items: [
          {
            tmdbId: '999999',
            mediaType: 'movie',
            title: '指环王：咕噜狩猎',
            year: '2027',
            rating: 0,
            voteCount: 0,
            posterUrl: '/api/media-hub/poster?src=future&exp=9999999999&sig=1',
          },
          {
            tmdbId: '120',
            mediaType: 'movie',
            title: '指环王：护戒使者',
            year: '2001',
            rating: 8.4,
            voteCount: 25000,
            posterUrl: '/api/media-hub/poster?src=lotr1&exp=9999999999&sig=2',
          },
          {
            tmdbId: '122',
            mediaType: 'movie',
            title: '指环王：王者无敌',
            year: '2003',
            rating: 8.5,
            voteCount: 24000,
            posterUrl: '/api/media-hub/poster?src=lotr3&exp=9999999999&sig=3',
          },
        ],
      },
    ],
    inventoryResults: [
      {
        ok: true,
        query: '指环王',
        matches: {
          emby: [
            {
              id: 'em-120',
              title: '指环王：护戒使者',
              tmdbId: '120',
              specs: ['4K', 'DoVi'],
              path: '/media/115/电影/指环王1.strm',
            },
          ],
        },
      },
    ],
  });

  assert.ok(block);
  assert.equal(block.type, 'media_cards');
  assert.equal(block.items[0].tmdbId, 120, 'Owned inventory movie must appear FIRST');
  assert.equal(block.items[1].tmdbId, 122, 'High-rated released classic must appear SECOND');
  assert.equal(block.items[2].tmdbId, 999999, 'Unreleased 2027 title must rank LAST');
  const actionLabels = block.items[1].actions.map((a) => a.label);
  assert.ok(actionLabels.includes('搜 MP 4K 种子'));
  assert.ok(actionLabels.includes('查全屋库存'));
  assert.ok(actionLabels.includes('添加到 MP 订阅'));
});
