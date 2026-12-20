/**
 * Media Hub (影音中枢) — HTTP REST API Route Handler (`/api/media-hub/*`).
 *
 * Security Invariants:
 *   - All routes require an authenticated Kuro Hub session (`ctx.user || ctx.auth`).
 *   - `GET /api/media-hub/overview` and `POST /api/media-hub/vault-secret` NEVER return plaintext secrets.
 *   - `PUT /api/media-hub/config` strictly whitelists non-sensitive fields and validates URLs via `normalizeBaseUrl`.
 *   - `POST /api/media-hub/vault-secret` strictly whitelists only the 6 Media Hub Vault keys.
 */

import { readJsonBody, safeDecodeURIComponent, sendError, sendJson } from '../../../server/http-utils.mjs';
import {
  createChatSession,
  deleteChatSession,
  ensureMediaHubSchema,
  getChatSession,
  getMediaMetadataCacheMap,
  getShortCache,
  listActiveWatchTasks,
  listChatMessages,
  listChatSessions,
  recordEndpointFailure,
  recordEndpointSuccess,
  setShortCache,
  updateChatSession,
  upsertMediaMetadataCache,
} from './store.mjs';
import {
  listMpMediaServerLatest,
  scanMpLocalLibrary,
} from './adapters/moviepilot.mjs';
import {
  parseTorrentMediaQuery,
  scrapeTmdbMetadata,
} from './adapters/tmdb-douban.mjs';
import {
  executeConfirmedMediaAction,
  runMediaChatTurn,
} from './chat-engine.mjs';
import { handlePosterProxyRequest } from './poster-proxy.mjs';
import {
  buildOpenListWatchUrl,
  bytesPerSecToMbps,
  classifyStorageMedium,
  createDefaultMediaDeps,
  extractQualitySpecsFromText,
  formatBytes,
  formatSpeed,
  getPluginDbSafe,
  getVaultBindingStatus,
  makeHttpError,
  MEDIA_HUB_DEFAULT_CONFIG,
  normalizeEndpointId,
  readMediaHubConfig,
  resolveAllMediaSecrets,
  resolveMediaSecret,
  runEndpointsHealth,
  runInventoryCheck,
  sanitizeMediaPath,
  signImagePosterUrl,
  VAULT_SECRET_KEY_SET,
  VAULT_SECRET_META,
  WEB_SEARCH_PROVIDERS,
} from './mcp-tools.mjs';

const ROUTE_PREFIX = '/api/media-hub';
const ALLOWED_URL_CONFIG_KEYS = new Set([
  'mpUrl',
  'qbUrl',
  'embyUrl',
  'embyPublicUrl',
  'fnosMediaUrl',
  'openlistUrl',
  'openlistPublicUrl',
  'searxngUrl',
  'webSearchCustomUrl',
]);
const ALLOWED_CONFIG_KEYS = new Set(Object.keys(MEDIA_HUB_DEFAULT_CONFIG));
const ALLOWED_QB_CONTROL_ACTIONS = new Set(['pause', 'resume', 'delete', 'toggle_alt_speed']);
const OVERVIEW_SOURCE_TIMEOUT_MS = 3500;
const LIBRARY_CACHE_TTL_MS = 45_000;
const COMPLETED_QB_STATES = new Set([
  'uploading',
  'stalledup',
  'pausedup',
  'stoppedup',
  'queuedup',
  'forcedup',
  'checkingup',
]);
const QB_STATE_LABELS = Object.freeze({
  downloading: '下载中',
  forceddl: '强制下载',
  stalleddl: '等待做种',
  metadl: '解析元数据',
  allocating: '分配空间',
  checkingdl: '校验中',
  queueddl: '排队中',
  pauseddl: '已暂停',
  stoppeddl: '已停止',
  uploading: '做种中',
  forcedup: '强制做种',
  stalledup: '做种等待',
  queuedup: '做种排队',
  checkingup: '校验中',
  pausedup: '已完成',
  stoppedup: '已完成',
  checkingresumedata: '恢复校验',
  moving: '移动文件',
  error: '下载异常',
  missingfiles: '文件缺失',
});
const libraryWallMemCache = new Map();

function extractList(res, keys = ['items', 'results', 'data', 'list', 'torrents', 'subscriptions']) {
  if (Array.isArray(res)) return res;
  if (!res || typeof res !== 'object') return [];
  for (const k of keys) {
    if (Array.isArray(res[k])) return res[k];
  }
  return [];
}

function scrubError(err, secrets, deps) {
  let msg = String(err?.message || err || '请求失败');
  try {
    if (typeof deps.redactSecretText === 'function') {
      msg = deps.redactSecretText(msg);
    }
  } catch {
    // fallback scrub below
  }
  for (const s of secrets) {
    if (s && s.length >= 4 && msg.includes(s)) {
      msg = msg.replaceAll(s, '[REDACTED]');
    }
  }
  return msg.slice(0, 260);
}

function withQuickTimeout(fn, timeoutMs = OVERVIEW_SOURCE_TIMEOUT_MS) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`请求超时 (${timeoutMs}ms)`);
      err.code = 'ENDPOINT_TIMEOUT';
      reject(err);
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([
    Promise.resolve().then(() => fn()),
    timeoutPromise,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function resolveVaultStore(ctx, pluginCtx) {
  return pluginCtx?.vault || ctx?.vault || pluginCtx?.hostServices?.vault || null;
}

async function persistMediaHubConfig(ctx, pluginCtx, nextConfig) {
  if (ctx?.pluginHost && typeof ctx.pluginHost.updatePluginConfig === 'function') {
    await ctx.pluginHost.updatePluginConfig('media-hub', { config: nextConfig });
    return;
  }
  if (typeof pluginCtx?.setConfig === 'function') {
    await pluginCtx.setConfig(nextConfig);
    return;
  }
  if (typeof pluginCtx?.storage?.setKv === 'function') {
    pluginCtx.storage.setKv('plugin_config', nextConfig);
    return;
  }
  if (pluginCtx && typeof pluginCtx === 'object') {
    pluginCtx.config = { ...(pluginCtx.config || {}), ...nextConfig };
  }
}

function summarizeQbTorrents(torrents = [], transferInfo = null) {
  let downloadingCount = 0;
  let seedingCount = 0;
  let stalledCount = 0;
  let pausedCount = 0;
  let errorCount = 0;
  let totalDlSpeed = 0;
  let totalUpSpeed = 0;

  for (const t of torrents) {
    const st = String(t?.state || '').toLowerCase();
    const dl = Number(t?.dlspeed || 0);
    const up = Number(t?.upspeed || 0);
    if (Number.isFinite(dl) && dl > 0) totalDlSpeed += dl;
    if (Number.isFinite(up) && up > 0) totalUpSpeed += up;

    if (st === 'error' || st === 'missingfiles') {
      errorCount += 1;
    } else if (st === 'stalleddl') {
      stalledCount += 1;
      downloadingCount += 1;
    } else if (st.includes('paused') || st.includes('stopped')) {
      pausedCount += 1;
    } else if (st.includes('dl') || st === 'metadl' || st === 'allocating' || st === 'checkingdl') {
      downloadingCount += 1;
    } else if (st.includes('up')) {
      seedingCount += 1;
    }
  }

  const dlSpeed = Number(transferInfo?.dlSpeed ?? transferInfo?.dl_info_speed ?? totalDlSpeed) || 0;
  const upSpeed = Number(transferInfo?.upSpeed ?? transferInfo?.up_info_speed ?? totalUpSpeed) || 0;
  const altSpeedEnabled = Boolean(
    transferInfo?.altSpeedEnabled ??
      transferInfo?.raw?.use_alt_speed_limits ??
      (Number(transferInfo?.dlLimit) > 0 && Number(transferInfo?.dlLimit) < 10_000_000)
  );
  const freeDiskBytes = Number(transferInfo?.raw?.free_space_on_disk ?? 0);
  const freeDiskGb = freeDiskBytes > 0 ? Number((freeDiskBytes / (1024 ** 3)).toFixed(1)) : 0;

  return {
    totalCount: torrents.length,
    activeCount: downloadingCount,
    downloadingCount,
    seedingCount,
    stalledCount,
    pausedCount,
    errorCount,
    dlSpeed,
    upSpeed,
    dlSpeedMbps: bytesPerSecToMbps(dlSpeed),
    upSpeedMbps: bytesPerSecToMbps(upSpeed),
    dlSpeedLabel: formatSpeed(dlSpeed),
    upSpeedLabel: formatSpeed(upSpeed),
    freeDiskGb,
    altSpeedEnabled,
  };
}

function flattenInventoryItems(result) {
  const items = [];
  const matches = result?.matches || {};
  for (const it of matches.emby || []) {
    items.push({
      id: it.id,
      title: it.title || it.name,
      mediaType: it.mediaType || '',
      year: it.year || '',
      tmdbId: it.tmdbId || '',
      source: 'emby',
      bestQuality: Array.isArray(it.specs) && it.specs[0] ? it.specs[0] : '',
      specs: it.specs || [],
      sizeGb: it.sizeGb || 0,
      posterUrl: it.posterUrl || '',
    });
  }
  for (const s of matches.mpSubscriptions || []) {
    items.push({
      id: `mp_sub_${s.id}`,
      title: s.name,
      year: s.year || '',
      tmdbId: s.tmdbId || '',
      source: 'mp',
      statusLabel: `已订阅 (${s.state || 'active'})`,
      specs: s.season !== null && s.season !== undefined ? [`S${s.season}`] : [],
    });
  }
  for (const t of matches.qbQueue || []) {
    items.push({
      id: `qb_${t.hash}`,
      title: t.name,
      source: 'qb',
      statusLabel: `${t.state || 'downloading'} · ${t.progressPct}%`,
      specs: [t.dlspeed],
    });
  }
  for (const f of matches.openlist || []) {
    items.push({
      id: `ol_${f.path || f.name}`,
      title: f.name,
      path: f.path || '',
      source: 'openlist',
      sizeGb: f.sizeGb || 0,
      specs: f.specs || [],
    });
  }
  return items;
}

function normalizeTitleKey(raw = '') {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s·\-_:：,.，。!！?？()（）【】[\]《》'"/\\]+/g, '')
    .trim();
}

function isQbTorrentCompleted(t = {}) {
  const progress = Number(t?.progress);
  if (Number.isFinite(progress) && progress >= 0.9999) return true;
  const st = String(t?.state || '').trim().toLowerCase();
  return COMPLETED_QB_STATES.has(st);
}

function getQbStateLabel(state = '') {
  const st = String(state || '').trim().toLowerCase();
  return QB_STATE_LABELS[st] || state || '未知状态';
}

function buildEmbyWatchUrl(embyWatchBase, embyId, serverId = '') {
  const base = String(embyWatchBase || '').trim().replace(/\/+$/, '');
  const id = String(embyId || '').trim();
  if (!base || !id) return '';
  const srv = String(serverId || '').trim();
  return `${base}/web/index.html#!/item?id=${encodeURIComponent(id)}${srv ? `&serverId=${encodeURIComponent(srv)}` : ''}`;
}

function matchVirtualFolderCategory(itemPath, folders = [], mediaType = 'movie') {
  const normPath = String(itemPath || '').replace(/\\/g, '/').toLowerCase();
  let bestName = '';
  let bestLen = -1;
  if (normPath && Array.isArray(folders)) {
    for (const vf of folders) {
      const locs = Array.isArray(vf?.locations) ? vf.locations : [];
      for (const loc of locs) {
        const normLoc = String(loc || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        if (!normLoc) continue;
        if ((normPath === normLoc || normPath.startsWith(`${normLoc}/`)) && normLoc.length > bestLen) {
          bestLen = normLoc.length;
          bestName = String(vf?.name || '').trim();
        }
      }
    }
  }
  if (bestName) return bestName;
  return mediaType === 'tv' ? '剧集' : '电影';
}

function readLibraryCache(db, key) {
  const mem = libraryWallMemCache.get(key);
  if (mem && mem.expiresAt > Date.now()) {
    return mem.value;
  }
  if (db) {
    try {
      const cached = getShortCache(db, key);
      if (cached && typeof cached === 'object') {
        libraryWallMemCache.set(key, { value: cached, expiresAt: Date.now() + 15_000 });
        return cached;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function writeLibraryCache(db, key, value) {
  libraryWallMemCache.set(key, { value, expiresAt: Date.now() + LIBRARY_CACHE_TTL_MS });
  if (db) {
    try {
      setShortCache(db, key, 'library_wall', value, LIBRARY_CACHE_TTL_MS);
    } catch {
      // ignore
    }
  }
}

function invalidateLibraryCache(db) {
  libraryWallMemCache.clear();
  if (db) {
    try {
      db.prepare("DELETE FROM short_ttl_cache WHERE category = 'library_wall'").run();
    } catch {
      // ignore
    }
  }
}

async function runWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, list.length));
  const out = new Array(list.length);
  let cursor = 0;

  async function runOne() {
    while (cursor < list.length) {
      const idx = cursor;
      cursor += 1;
      try {
        out[idx] = await worker(list[idx], idx);
      } catch {
        out[idx] = null;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runOne()));
  return out;
}

function rebaseFnosWatchUrl(fnosMediaUrl = '', rawLink = '') {
  const fallback = String(fnosMediaUrl || '').trim();
  const cleanLink = sanitizeMediaPath(rawLink || '');
  if (!cleanLink) return fallback;

  let relPath = '';
  if (cleanLink.startsWith('/')) {
    relPath = cleanLink;
  } else {
    try {
      const parsed = new URL(cleanLink);
      relPath = `${parsed.pathname || ''}${parsed.hash || ''}`.trim();
    } catch {
      return fallback;
    }
  }
  if (!relPath || !relPath.startsWith('/')) return fallback;

  if (!fallback) {
    return /^https?:\/\//i.test(cleanLink) ? cleanLink : '';
  }

  try {
    const base = new URL(fallback);
    const basePathTrimmed = String(base.pathname || '').replace(/\/+$/, '');
    if (basePathTrimmed && basePathTrimmed !== '/v' && basePathTrimmed.endsWith('/v') && relPath.startsWith('/v/')) {
      const prefix = basePathTrimmed.slice(0, -2);
      return `${base.origin}${prefix}${relPath}`;
    }
    if (relPath.startsWith('/v/') || !basePathTrimmed || basePathTrimmed === '/v') {
      return `${base.origin}${relPath}`;
    }
    return `${base.origin}${basePathTrimmed}${relPath}`;
  } catch {
    return fallback;
  }
}

function resolveFnosWatchUrl({
  fnosMediaUrl = '',
  fnosItemLinks = null,
  fnosLibraryLinks = null,
  title = '',
  originalTitle = '',
  category = '',
  mediaType = 'movie',
} = {}) {
  const getMapVal = (source, key) => {
    if (!source || !key) return '';
    if (source instanceof Map) return source.get(key) || '';
    if (typeof source === 'object') return source[key] || '';
    return '';
  };

  const titleKey = normalizeTitleKey(title);
  const origKey = normalizeTitleKey(originalTitle);
  const itemLink = getMapVal(fnosItemLinks, titleKey) || getMapVal(fnosItemLinks, origKey);
  if (itemLink) {
    return rebaseFnosWatchUrl(fnosMediaUrl, itemLink);
  }

  const catRaw = String(category || '').trim();
  const catNorm = normalizeTitleKey(catRaw);
  const typeFallback = mediaType === 'tv' ? '电视剧' : '电影';
  const libLink =
    getMapVal(fnosLibraryLinks, catRaw) ||
    getMapVal(fnosLibraryLinks, catNorm) ||
    getMapVal(fnosLibraryLinks, typeFallback) ||
    getMapVal(fnosLibraryLinks, normalizeTitleKey(typeFallback));
  if (libLink) {
    return rebaseFnosWatchUrl(fnosMediaUrl, libLink);
  }

  return String(fnosMediaUrl || '').trim();
}

function signMetadataPosterPath(posterPath = '', baseDir = '', deps = null, size = 'w500') {
  const clean = String(posterPath || '').trim().replace(/^\/+/, '');
  if (!clean) return '';
  if (/^[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp)$/i.test(clean) && typeof deps?.signPosterUrl === 'function') {
    try {
      return deps.signPosterUrl({
        baseDir,
        sourceKind: 'tmdb',
        target: `${size}/${clean}`,
      });
    } catch {
      // fall through
    }
  }
  return signImagePosterUrl(posterPath, baseDir, size);
}

function buildMetadataQueryKey(title = '', year = '') {
  const norm = normalizeTitleKey(title);
  if (!norm) return '';
  const y = /^\d{4}$/.test(String(year || '').trim()) ? String(year).trim() : '';
  return `q:${norm}:${y}`;
}

function getMetadataLookupKeys({ tmdbId = '', title = '', originalTitle = '', year = '' } = {}) {
  const keys = [];
  const cleanId = String(tmdbId || '').trim();
  if (cleanId && /^\d+$/.test(cleanId)) {
    keys.push(`tmdb:${cleanId}`);
  }
  const y = /^\d{4}$/.test(String(year || '').trim()) ? String(year).trim() : '';
  const normTitle = normalizeTitleKey(title);
  if (normTitle) {
    if (y) keys.push(`q:${normTitle}:${y}`);
    keys.push(`q:${normTitle}:`);
  }
  const normOrig = normalizeTitleKey(originalTitle);
  if (normOrig && normOrig !== normTitle) {
    if (y) keys.push(`q:${normOrig}:${y}`);
    keys.push(`q:${normOrig}:`);
  }
  return keys;
}

function findMetadataInMap(metaMap, spec) {
  if (!metaMap || metaMap.size === 0) return null;
  for (const k of getMetadataLookupKeys(spec)) {
    const hit = metaMap.get(k);
    if (hit) return hit;
  }
  return null;
}

function saveScrapedMetadataToCache(db, scraped, { queryKey = '', altQueryKey = '' } = {}) {
  if (!db || !scraped || !scraped.ok) return;
  const payload = {
    tmdbId: scraped.tmdbId || '',
    mediaType: scraped.mediaType === 'tv' ? 'tv' : 'movie',
    title: scraped.title || '',
    originalTitle: scraped.originalTitle || '',
    year: scraped.year || '',
    rating: Number(scraped.rating || 0),
    genres: Array.isArray(scraped.genres) ? scraped.genres : [],
    overview: scraped.overview || '',
    posterPath: scraped.posterPath || '',
    backdropPath: scraped.backdropPath || '',
  };
  const keysToSave = new Set();
  if (scraped.tmdbId && /^\d+$/.test(String(scraped.tmdbId))) {
    keysToSave.add(`tmdb:${scraped.tmdbId}`);
  }
  if (queryKey) keysToSave.add(queryKey);
  if (altQueryKey) keysToSave.add(altQueryKey);
  const scrapedTitleKey = buildMetadataQueryKey(scraped.title, scraped.year);
  if (scrapedTitleKey) keysToSave.add(scrapedTitleKey);

  for (const ck of keysToSave) {
    try {
      upsertMediaMetadataCache(db, { cacheKey: ck, ...payload });
    } catch {
      // ignore SQLite write issue
    }
  }
}

function hydrateLibraryItemFromMeta(item, meta, { baseDir = '', deps = null } = {}) {
  if (!item || !meta) return;
  if (!item.posterUrl && meta.posterPath) {
    item.posterUrl = signMetadataPosterPath(meta.posterPath, baseDir, deps, 'w500');
  }
  if ((!item.rating || Number(item.rating) <= 0) && Number(meta.rating) > 0) {
    item.rating = Number(meta.rating);
  }
  if ((!Array.isArray(item.genres) || item.genres.length === 0) && Array.isArray(meta.genres) && meta.genres.length > 0) {
    item.genres = [...meta.genres];
  }
  if (!item.year && meta.year) {
    item.year = String(meta.year);
  }
  if (!item.overview && meta.overview) {
    item.overview = String(meta.overview).slice(0, 200);
  }
  if (!item.originalTitle && meta.originalTitle) {
    item.originalTitle = String(meta.originalTitle);
  }
  if (!item.tmdbId && meta.tmdbId) {
    item.tmdbId = String(meta.tmdbId);
  }
}

async function loadLibraryWallSnapshot({
  cfg,
  secrets,
  db,
  baseDir,
  deps,
  bypassCache = false,
  skipInlineScrape = false,
  skipCacheHydrate = false,
}) {
  const embyWatchBase = deps.normalizeBaseUrl(cfg.embyPublicUrl || cfg.embyUrl || '');
  const fnosMediaUrl = cfg.fnosMediaUrl || '';
  const openlistWatchBase = deps.normalizeBaseUrl(cfg.openlistPublicUrl || cfg.openlistUrl || '');

  const cacheKey = `library_wall_v3:${cfg.embyUrl}|${embyWatchBase}|${cfg.mpUrl}|${openlistWatchBase}|${fnosMediaUrl}`;
  if (!bypassCache && !skipInlineScrape && !skipCacheHydrate) {
    const cached = readLibraryCache(db, cacheKey);
    if (cached) return { ...cached, scrapedNowCount: 0 };
  }

  const hasEmby = Boolean(cfg.embyUrl && secrets.media_emby_api_key);
  const hasMp = Boolean(cfg.mpUrl && secrets.media_mp_token);
  const hasTmdb = Boolean(secrets.tmdb_api);
  const scanLocalFn = deps.scanMpLocalLibrary || scanMpLocalLibrary;
  const fnosLatestFn = deps.listMpMediaServerLatest || listMpMediaServerLatest;
  const scrapeFn = deps.scrapeTmdbMetadata || scrapeTmdbMetadata;

  const [probeRes, foldersRes, embyItemsRes, mpLocalRes, mpHistoryRes, fnosLatestRes] = await Promise.allSettled([
    hasEmby
      ? withQuickTimeout(
          () =>
            deps.probeEmby({
              baseUrl: cfg.embyUrl,
              apiKey: secrets.media_emby_api_key,
              fetchImpl: deps.fetchImpl,
            }),
          5000
        )
      : Promise.resolve(null),
    hasEmby
      ? withQuickTimeout(
          () =>
            deps.listEmbyVirtualFolders({
              baseUrl: cfg.embyUrl,
              apiKey: secrets.media_emby_api_key,
              fetchImpl: deps.fetchImpl,
            }),
          5000
        )
      : Promise.resolve(null),
    hasEmby
      ? withQuickTimeout(
          () =>
            deps.listEmbyLibraryItems({
              baseUrl: cfg.embyUrl,
              apiKey: secrets.media_emby_api_key,
              limit: 300,
              baseDir,
              fetchImpl: deps.fetchImpl,
            }),
          8000
        )
      : Promise.resolve(null),
    hasMp
      ? withQuickTimeout(
          () =>
            scanLocalFn({
              baseUrl: cfg.mpUrl,
              tokenOrCreds: secrets.media_mp_token,
              fetchImpl: deps.fetchImpl,
            }),
          8500
        )
      : Promise.resolve(null),
    hasMp
      ? withQuickTimeout(
          () =>
            deps.listMpTransferHistory({
              baseUrl: cfg.mpUrl,
              tokenOrCreds: secrets.media_mp_token,
              page: 1,
              count: 120,
              fetchImpl: deps.fetchImpl,
            }),
          6000
        )
      : Promise.resolve(null),
    hasMp
      ? withQuickTimeout(
          () =>
            fnosLatestFn({
              baseUrl: cfg.mpUrl,
              tokenOrCreds: secrets.media_mp_token,
              fetchImpl: deps.fetchImpl,
            }),
          3800
        )
      : Promise.resolve(null),
  ]);

  const embyServerId =
    probeRes.status === 'fulfilled' && probeRes.value?.ok ? String(probeRes.value.id || '') : '';
  const folders =
    foldersRes.status === 'fulfilled' && foldersRes.value?.ok && Array.isArray(foldersRes.value.folders)
      ? foldersRes.value.folders
      : [];
  const embyItems =
    embyItemsRes.status === 'fulfilled' && embyItemsRes.value?.ok && Array.isArray(embyItemsRes.value.items)
      ? embyItemsRes.value.items
      : [];
  const mpLocalItems =
    mpLocalRes.status === 'fulfilled' && mpLocalRes.value?.ok && Array.isArray(mpLocalRes.value.items)
      ? mpLocalRes.value.items
      : [];
  const mpHistory =
    mpHistoryRes.status === 'fulfilled' && mpHistoryRes.value?.ok && Array.isArray(mpHistoryRes.value.items)
      ? mpHistoryRes.value.items
      : [];

  const fnosLatestVal = fnosLatestRes.status === 'fulfilled' ? fnosLatestRes.value : null;
  const fnosItemLinksObj =
    fnosLatestVal?.fnosItemLinks instanceof Map
      ? Object.fromEntries(fnosLatestVal.fnosItemLinks.entries())
      : fnosLatestVal?.fnosItemLinks && typeof fnosLatestVal.fnosItemLinks === 'object'
        ? fnosLatestVal.fnosItemLinks
        : {};
  const fnosLibraryLinksObj =
    fnosLatestVal?.fnosLibraryLinks instanceof Map
      ? Object.fromEntries(fnosLatestVal.fnosLibraryLinks.entries())
      : fnosLatestVal?.fnosLibraryLinks && typeof fnosLatestVal.fnosLibraryLinks === 'object'
        ? fnosLatestVal.fnosLibraryLinks
        : {};

  const mergedItems = [];
  const byTmdb = new Map();
  const byTitle = new Map();

  const registerItem = (entry) => {
    mergedItems.push(entry);
    if (entry.tmdbId) {
      const k = `${entry.mediaType || 'any'}:${entry.tmdbId}`;
      if (!byTmdb.has(k)) byTmdb.set(k, entry);
      if (!byTmdb.has(entry.tmdbId)) byTmdb.set(entry.tmdbId, entry);
    }
    const nk = normalizeTitleKey(entry.title);
    if (nk && !byTitle.has(nk)) byTitle.set(nk, entry);
    const onk = normalizeTitleKey(entry.originalTitle);
    if (onk && !byTitle.has(onk)) byTitle.set(onk, entry);
  };

  // 1. Seed with Emby library items (115 网盘 / Emby)
  for (const em of embyItems) {
    const cleanPath = sanitizeMediaPath(em.path || '');
    const cleanMsPath = sanitizeMediaPath(em.mediaSourcePath || '');
    const cls = classifyStorageMedium({ path: cleanPath, mediaSourcePath: cleanMsPath });
    const category = matchVirtualFolderCategory(cleanPath, folders, em.mediaType);
    const specs = extractQualitySpecsFromText(`${cleanPath} ${cleanMsPath}`, em.specs || []);
    const openlistWatchUrl =
      cls.mediumKey === '115' || cls.mediumKey === 'openlist'
        ? buildOpenListWatchUrl({
            openlistBaseUrl: openlistWatchBase,
            path: cleanPath,
            mediaSourcePath: cleanMsPath,
          })
        : '';
    const embyWatchUrl = buildEmbyWatchUrl(embyWatchBase, em.id, embyServerId);

    const loc = {
      source: 'emby',
      medium: cls.medium,
      mediumKey: cls.mediumKey,
      path: cleanPath || cleanMsPath,
      sizeGb: Number(em.sizeGb || 0),
      specs,
      ...(openlistWatchUrl ? { openlistWatchUrl } : {}),
    };

    const existing =
      (em.tmdbId && (byTmdb.get(`${em.mediaType}:${em.tmdbId}`) || byTmdb.get(em.tmdbId))) ||
      byTitle.get(normalizeTitleKey(em.title));

    if (existing) {
      if (!existing.mediumKeys.includes(cls.mediumKey)) {
        existing.mediumKeys.push(cls.mediumKey);
      }
      if (!existing.storageMedia.includes(cls.medium)) {
        existing.storageMedia.push(cls.medium);
      }
      for (const sp of specs) {
        if (!existing.specs.includes(sp)) existing.specs.push(sp);
      }
      if (
        loc.path &&
        !existing.locations.some((l) => l.mediumKey === loc.mediumKey && l.path === loc.path)
      ) {
        existing.locations.push(loc);
      }
      if (!existing.openlistWatchUrl && openlistWatchUrl) {
        existing.openlistWatchUrl = openlistWatchUrl;
      }
      continue;
    }

    registerItem({
      id: em.id ? `emby-${em.id}` : `media-${mergedItems.length + 1}`,
      embyId: em.id || '',
      tmdbId: em.tmdbId || '',
      imdbId: em.imdbId || '',
      title: em.title || '',
      originalTitle: em.originalTitle || '',
      mediaType: em.mediaType === 'tv' ? 'tv' : 'movie',
      year: em.year || '',
      rating: Number(em.rating || 0),
      genres: Array.isArray(em.genres) ? em.genres : [],
      overview: String(em.overview || '').slice(0, 200),
      runtimeMinutes: Number(em.runtimeMinutes || 0),
      category,
      posterUrl: em.posterUrl || '',
      specs,
      resolution: em.resolution || specs.find((s) => /^(?:4K|1080p|720p)$/i.test(s)) || '',
      sizeGb: Number(em.sizeGb || 0),
      storageMedia: [cls.medium],
      mediumKeys: [cls.mediumKey],
      locations: [loc],
      dateCreated: em.dateCreated || '',
      embyWatchUrl,
      fnosWatchUrl: fnosMediaUrl,
      openlistWatchUrl,
    });
  }

  // 2. Merge MoviePilot Local NAS Media Library (`/media/媒体库/...`)
  for (const locItem of mpLocalItems) {
    const title = String(locItem?.title || '').trim();
    if (!title) continue;
    const cleanPath = sanitizeMediaPath(locItem.path || '');
    const specs = extractQualitySpecsFromText(cleanPath);
    const medium = locItem.storageMedium || '飞牛 NAS 本地';
    const mediumKey = locItem.mediumKey || 'fnos_local';
    const mediaType = locItem.mediaType === 'tv' ? 'tv' : 'movie';
    const category = String(locItem.category || (mediaType === 'tv' ? '电视剧' : '电影')).trim();

    const loc = {
      source: 'mp_local',
      medium,
      mediumKey,
      path: cleanPath,
      specs,
    };

    const existing =
      (locItem.tmdbId && (byTmdb.get(`${mediaType}:${locItem.tmdbId}`) || byTmdb.get(locItem.tmdbId))) ||
      byTitle.get(normalizeTitleKey(title));

    if (existing) {
      if (!existing.mediumKeys.includes(mediumKey)) {
        existing.mediumKeys.push(mediumKey);
      }
      if (!existing.storageMedia.includes(medium)) {
        existing.storageMedia.push(medium);
      }
      for (const sp of specs) {
        if (!existing.specs.includes(sp)) existing.specs.push(sp);
      }
      if (
        cleanPath &&
        !existing.locations.some((l) => l.mediumKey === loc.mediumKey && l.path === cleanPath)
      ) {
        existing.locations.push(loc);
      }
      if (!existing.tmdbId && locItem.tmdbId) existing.tmdbId = String(locItem.tmdbId);
      if (!existing.year && locItem.year) existing.year = String(locItem.year);
      if (!existing.dateCreated && locItem.dateCreated) existing.dateCreated = String(locItem.dateCreated);
      continue;
    }

    registerItem({
      id: locItem.tmdbId ? `local-tmdb-${locItem.tmdbId}` : `local-${mergedItems.length + 1}`,
      embyId: '',
      tmdbId: String(locItem.tmdbId || ''),
      imdbId: '',
      title,
      originalTitle: '',
      mediaType,
      year: String(locItem.year || ''),
      rating: 0,
      genres: [],
      overview: '',
      runtimeMinutes: 0,
      category,
      posterUrl: '',
      specs,
      resolution: specs.find((s) => /^(?:4K|1080p|720p)$/i.test(s)) || '',
      sizeGb: 0,
      storageMedia: [medium],
      mediumKeys: [mediumKey],
      locations: [loc],
      dateCreated: String(locItem.dateCreated || ''),
      embyWatchUrl: '',
      fnosWatchUrl: fnosMediaUrl,
      openlistWatchUrl: '',
    });
  }

  // 3. Merge MoviePilot Transfer History items
  for (const h of mpHistory) {
    if (h.status === false) continue;
    const title = String(h.title || '').trim();
    if (!title) continue;
    const cleanDest = sanitizeMediaPath(h.dest || '');
    const cls = classifyStorageMedium({ path: cleanDest, destStorage: h.destStorage });
    const specs = extractQualitySpecsFromText(`${cleanDest} ${h.src || ''}`);
    const openlistWatchUrl =
      cls.mediumKey === '115' || cls.mediumKey === 'openlist'
        ? buildOpenListWatchUrl({ openlistBaseUrl: openlistWatchBase, path: cleanDest })
        : '';
    const loc = {
      source: 'moviepilot',
      medium: cls.medium,
      mediumKey: cls.mediumKey,
      path: cleanDest,
      mode: h.mode || '',
      date: h.date || '',
      specs,
      ...(openlistWatchUrl ? { openlistWatchUrl } : {}),
    };

    const existing =
      (h.tmdbId && (byTmdb.get(`${h.mediaType}:${h.tmdbId}`) || byTmdb.get(h.tmdbId))) ||
      byTitle.get(normalizeTitleKey(title));

    if (existing) {
      if (!existing.mediumKeys.includes(cls.mediumKey)) {
        existing.mediumKeys.push(cls.mediumKey);
      }
      if (!existing.storageMedia.includes(cls.medium)) {
        existing.storageMedia.push(cls.medium);
      }
      for (const sp of specs) {
        if (!existing.specs.includes(sp)) existing.specs.push(sp);
      }
      if (
        cleanDest &&
        !existing.locations.some((l) => l.mediumKey === loc.mediumKey && l.path === cleanDest)
      ) {
        existing.locations.push(loc);
      }
      if (!existing.posterUrl && h.image) {
        existing.posterUrl = signImagePosterUrl(h.image, baseDir);
      }
      if (!existing.openlistWatchUrl && openlistWatchUrl) {
        existing.openlistWatchUrl = openlistWatchUrl;
      }
      if (!existing.dateCreated && h.date) {
        existing.dateCreated = h.date;
      }
      continue;
    }

    const posterUrl = signImagePosterUrl(h.image, baseDir);
    const category = h.mediaType === 'tv' ? '剧集' : '电影';
    registerItem({
      id: h.tmdbId ? `mp-tmdb-${h.tmdbId}` : `mp-${h.id || mergedItems.length + 1}`,
      embyId: '',
      tmdbId: h.tmdbId || '',
      imdbId: '',
      title,
      originalTitle: '',
      mediaType: h.mediaType === 'tv' ? 'tv' : 'movie',
      year: h.year || '',
      rating: 0,
      genres: [],
      overview: '',
      runtimeMinutes: 0,
      category,
      posterUrl,
      specs,
      resolution: specs.find((s) => /^(?:4K|1080p|720p)$/i.test(s)) || '',
      sizeGb: 0,
      storageMedia: [cls.medium],
      mediumKeys: [cls.mediumKey],
      locations: [loc],
      dateCreated: h.date || '',
      embyWatchUrl: '',
      fnosWatchUrl: fnosMediaUrl,
      openlistWatchUrl,
    });
  }

  // 4. Attach exact 飞牛影视 (trimemedia) deep links to every item
  for (const item of mergedItems) {
    item.fnosWatchUrl = resolveFnosWatchUrl({
      fnosMediaUrl,
      fnosItemLinks: fnosItemLinksObj,
      fnosLibraryLinks: fnosLibraryLinksObj,
      title: item.title,
      originalTitle: item.originalTitle,
      category: item.category,
      mediaType: item.mediaType,
    });
  }

  // 5. Auto-hydrate from persistent `media_metadata_cache`
  if (db && !skipCacheHydrate && mergedItems.length > 0) {
    try {
      const lookupKeys = [];
      for (const item of mergedItems) {
        lookupKeys.push(...getMetadataLookupKeys(item));
      }
      const metaMap = getMediaMetadataCacheMap(db, lookupKeys);
      for (const item of mergedItems) {
        const hit = findMetadataInMap(metaMap, item);
        if (hit) {
          hydrateLibraryItemFromMeta(item, hit, { baseDir, deps });
        }
      }
    } catch {
      // ignore cache read error
    }
  }

  // 6. Inline auto-scrape up to 24 unscraped items missing posterUrl or rating
  let scrapedNowCount = 0;
  if (hasTmdb && !skipInlineScrape && mergedItems.length > 0) {
    const needScrape = mergedItems
      .filter((it) => !it.posterUrl || !it.rating || Number(it.rating) <= 0)
      .sort((a, b) => Number(Boolean(a.posterUrl)) - Number(Boolean(b.posterUrl)))
      .slice(0, 24);

    if (needScrape.length > 0) {
      await runWithConcurrency(needScrape, 5, async (item) => {
        const res = await withQuickTimeout(
          () =>
            scrapeFn({
              tmdbId: item.tmdbId || '',
              title: item.title || '',
              year: item.year || '',
              mediaType: item.mediaType || 'all',
              tmdbApiKey: secrets.tmdb_api,
              fetchImpl: deps.fetchImpl,
            }),
          4500
        );
        if (res && res.ok) {
          scrapedNowCount += 1;
          hydrateLibraryItemFromMeta(item, res, { baseDir, deps });
          saveScrapedMetadataToCache(db, res, {
            queryKey: buildMetadataQueryKey(item.title, item.year),
            altQueryKey: buildMetadataQueryKey(item.title, ''),
          });
        }
      });
    }
  }

  const missingPosterCount = mergedItems.filter((it) => !it.posterUrl).length;

  // 7. Aggregate categories & medium counts
  const catMap = new Map();
  for (const vf of folders) {
    if (vf?.name) {
      catMap.set(vf.name, { name: vf.name, count: 0, collectionType: vf.collectionType || '' });
    }
  }
  const mediumCounts = { all: mergedItems.length, '115': 0, fnos_local: 0, both: 0, openlist: 0 };

  for (const item of mergedItems) {
    const cName = item.category || (item.mediaType === 'tv' ? '剧集' : '电影');
    if (!catMap.has(cName)) {
      catMap.set(cName, { name: cName, count: 0, collectionType: item.mediaType === 'tv' ? 'tvshows' : 'movies' });
    }
    catMap.get(cName).count += 1;

    const has115 = item.mediumKeys.includes('115');
    const hasLocal = item.mediumKeys.includes('fnos_local');
    const hasOl = item.mediumKeys.includes('openlist');
    if (has115) mediumCounts['115'] += 1;
    if (hasLocal) mediumCounts.fnos_local += 1;
    if (has115 && hasLocal) mediumCounts.both += 1;
    if (hasOl) mediumCounts.openlist += 1;
  }

  const categories = [...catMap.values()].filter((c) => c.count > 0);
  const snapshot = {
    embyServerId,
    embyWatchBase,
    fnosMediaUrl,
    openlistWatchBase,
    fnosItemLinks: fnosItemLinksObj,
    fnosLibraryLinks: fnosLibraryLinksObj,
    categories,
    mediumCounts,
    missingPosterCount,
    scrapedNowCount,
    items: mergedItems,
  };

  if (!skipInlineScrape && !skipCacheHydrate && (mergedItems.length > 0 || (!hasEmby && !hasMp))) {
    writeLibraryCache(db, cacheKey, snapshot);
  }

  return snapshot;
}

export async function handleMediaHubRoutes(ctx, explicitPluginCtx = null, rawDeps = {}) {
  const { req, res, pathname, url } = ctx || {};
  const pluginCtx = explicitPluginCtx || ctx?.pluginCtx || {};
  if (!pathname || (pathname !== ROUTE_PREFIX && !pathname.startsWith(`${ROUTE_PREFIX}/`))) {
    return false;
  }

  if (!ctx?.user && !ctx?.auth) {
    sendError(res, 401, 'Authentication required');
    return true;
  }

  const deps = createDefaultMediaDeps(rawDeps);
  const db = getPluginDbSafe(pluginCtx);
  if (db) {
    try {
      ensureMediaHubSchema(db);
    } catch {
      // handled per-route if needed
    }
  }

  const method = String(req?.method || 'GET').toUpperCase();
  const subPath = pathname.slice(ROUTE_PREFIX.length) || '/';
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const secretList = Object.values(secrets).filter(Boolean);
  const baseDir = String(pluginCtx?.storage?.baseDir || '').trim();

  try {
    // -------------------------------------------------------------------------
    // 1. GET /api/media-hub/poster — Signed local-cached poster image proxy
    // -------------------------------------------------------------------------
    if (subPath === '/poster') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      const handler = deps.handlePosterProxyRequest || handlePosterProxyRequest;
      await handler({
        req,
        res,
        url,
        pluginCtx,
        config: {
          ...cfg,
          moviepilotUrl: cfg.mpUrl,
          embyApiKey: secrets.media_emby_api_key,
          moviepilotApiKey: secrets.media_mp_token,
        },
        resolveSecret: (ref) => resolveMediaSecret(pluginCtx, ref),
        fetchImpl: deps.fetchImpl,
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 2. GET /api/media-hub/badge — Active downloads + error/stalled count
    // -------------------------------------------------------------------------
    if (subPath === '/badge') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      let activeDownloads = 0;
      let stalledCount = 0;
      let errorCount = 0;

      if (db) {
        try {
          const tasks = listActiveWatchTasks(db) || [];
          for (const t of tasks) {
            const st = String(t?.currentState || '').toLowerCase();
            if (st === 'error') errorCount += 1;
            else if (st === 'stalled') stalledCount += 1;
            else if (st === 'downloading' || st === 'queued') activeDownloads += 1;
          }
        } catch {
          // ignore
        }
      }

      const cfg = readMediaHubConfig(pluginCtx);
      if (cfg.qbUrl) {
        try {
          const qb = deps.createQbClient({
            baseUrl: cfg.qbUrl,
            username: cfg.qbUsername || 'admin',
            password: secrets.media_qb_password || '',
            fetchImpl: deps.fetchImpl,
          });
          const raw = await withQuickTimeout(() => qb.listTorrents({ filter: 'all', limit: 100 }), 2000);
          if (raw?.ok !== false) {
            const stats = summarizeQbTorrents(extractList(raw));
            activeDownloads = Math.max(activeDownloads, stats.downloadingCount);
            stalledCount = Math.max(stalledCount, stats.stalledCount);
            errorCount = Math.max(errorCount, stats.errorCount);
          }
        } catch {
          // fallback cleanly to DB watch task counts
        }
      }

      const issueCount = stalledCount + errorCount;
      const count = activeDownloads + issueCount;
      sendJson(res, 200, {
        ok: true,
        count,
        activeDownloads,
        stalledCount,
        errorCount,
        issueCount,
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 3. GET /api/media-hub/overview — Config/Vault status, health, qB/MP/Emby snapshot
    // -------------------------------------------------------------------------
    if (subPath === '/overview') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const sp = url?.searchParams || new URLSearchParams();
      const probeLive = sp.get('probe') === '1' || sp.get('probe') === 'true';
      const cfg = readMediaHubConfig(pluginCtx);
      const { bindings: vaultBindings, list: vaultBindingList } = getVaultBindingStatus(pluginCtx);
      const configuredAny = Boolean(
        cfg.mpUrl || cfg.qbUrl || cfg.embyUrl || cfg.openlistUrl || vaultBindings.tmdb_api
      );

      const [healthRes, qbRes, mpSubsRes, embyRes, embyProbeRes] = await Promise.allSettled([
        runEndpointsHealth(pluginCtx, { probeLive }, deps),
        cfg.qbUrl
          ? withQuickTimeout(async () => {
              const qb = deps.createQbClient({
                baseUrl: cfg.qbUrl,
                username: cfg.qbUsername || 'admin',
                password: secrets.media_qb_password || '',
                fetchImpl: deps.fetchImpl,
              });
              const [torrentsRaw, transferRaw] = await Promise.allSettled([
                qb.listTorrents({ filter: 'all', limit: 200 }),
                qb.getTransferInfo(),
              ]);
              const torrents =
                torrentsRaw.status === 'fulfilled' && torrentsRaw.value?.ok !== false
                  ? extractList(torrentsRaw.value)
                  : [];
              const transferInfo =
                transferRaw.status === 'fulfilled' && transferRaw.value?.ok !== false
                  ? transferRaw.value
                  : null;
              return { torrents, transferInfo };
            })
          : Promise.resolve(null),
        cfg.mpUrl && secrets.media_mp_token
          ? withQuickTimeout(() =>
              deps.listMpSubscriptions({
                baseUrl: cfg.mpUrl,
                tokenOrCreds: secrets.media_mp_token,
                fetchImpl: deps.fetchImpl,
              })
            )
          : Promise.resolve(null),
        cfg.embyUrl && secrets.media_emby_api_key
          ? withQuickTimeout(() =>
              deps.listEmbyRecent({
                baseUrl: cfg.embyUrl,
                apiKey: secrets.media_emby_api_key,
                limit: 12,
                baseDir,
                fetchImpl: deps.fetchImpl,
              })
            )
          : Promise.resolve(null),
        cfg.embyUrl && secrets.media_emby_api_key
          ? withQuickTimeout(() =>
              deps.probeEmby({
                baseUrl: cfg.embyUrl,
                apiKey: secrets.media_emby_api_key,
                fetchImpl: deps.fetchImpl,
              })
            )
          : Promise.resolve(null),
      ]);

      const endpoints = healthRes.status === 'fulfilled' ? healthRes.value.endpoints : [];
      const embyServerId =
        embyProbeRes.status === 'fulfilled' && embyProbeRes.value?.ok
          ? String(embyProbeRes.value.id || '')
          : '';
      const embyWatchBase = deps.normalizeBaseUrl(cfg.embyPublicUrl || cfg.embyUrl || '');
      const openlistWatchBase = deps.normalizeBaseUrl(cfg.openlistPublicUrl || cfg.openlistUrl || '');

      let qbSummary = {
        configured: Boolean(cfg.qbUrl),
        online: false,
        ...summarizeQbTorrents([]),
      };
      let qbTorrentsList = [];
      if (qbRes.status === 'fulfilled' && qbRes.value) {
        qbTorrentsList = Array.isArray(qbRes.value.torrents) ? qbRes.value.torrents : [];
        qbSummary = {
          configured: true,
          online: true,
          ...summarizeQbTorrents(qbTorrentsList, qbRes.value.transferInfo),
        };
      } else if (qbRes.status === 'rejected') {
        qbSummary.error = scrubError(qbRes.reason, secretList, deps);
      }

      const subscriptions =
        mpSubsRes.status === 'fulfilled' && mpSubsRes.value && mpSubsRes.value.ok !== false
          ? extractList(mpSubsRes.value).slice(0, 40)
          : [];

      const recentLibrary =
        embyRes.status === 'fulfilled' && embyRes.value && embyRes.value.ok !== false
          ? extractList(embyRes.value).slice(0, 12)
          : [];

      const watchTasks = db ? listActiveWatchTasks(db) || [] : [];
      const qbActiveCount = qbTorrentsList.filter((t) => !isQbTorrentCompleted(t)).length;
      const qbCompletedCount = qbTorrentsList.filter((t) => isQbTorrentCompleted(t)).length;

      sendJson(res, 200, {
        ok: true,
        configuredAny,
        config: cfg,
        vaultBindings,
        vaultBindingList,
        endpoints,
        health: endpoints,
        embyServerId,
        embyWatchBase,
        fnosMediaUrl: cfg.fnosMediaUrl || '',
        openlistWatchBase,
        counts: {
          activeTasksCount: qbActiveCount,
          completedTasksCount: qbCompletedCount,
          subsCount: subscriptions.length,
          qbActiveCount,
          qbCompletedCount,
        },
        qbSummary,
        subscriptions,
        mpSubscriptions: subscriptions,
        recentLibrary,
        embyRecent: recentLibrary,
        watchTasks,
        fetchedAt: new Date().toISOString(),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 3b. GET /api/media-hub/library — Poster Wall (Emby + MoviePilot NAS + 115)
    // -------------------------------------------------------------------------
    if (subPath === '/library') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      const sp = url?.searchParams || new URLSearchParams();
      const bypassCache = sp.get('refresh') === '1' || sp.get('refresh') === 'true';
      const categoryFilter = String(sp.get('category') || '').trim();
      const typeFilter = String(sp.get('type') || 'all').trim().toLowerCase();
      const mediumFilter = String(sp.get('medium') || 'all').trim().toLowerCase();
      const qFilter = String(sp.get('q') || '').trim().toLowerCase();
      const sort = String(sp.get('sort') || 'latest').trim().toLowerCase();

      const snapshot = await loadLibraryWallSnapshot({
        cfg,
        secrets,
        db,
        baseDir,
        deps,
        bypassCache,
      });

      let filtered = [...snapshot.items];
      if (categoryFilter && categoryFilter !== 'all') {
        filtered = filtered.filter((it) => it.category === categoryFilter);
      }
      if (typeFilter === 'movie' || typeFilter === 'tv') {
        filtered = filtered.filter((it) => it.mediaType === typeFilter);
      }
      if (mediumFilter && mediumFilter !== 'all') {
        if (mediumFilter === 'both') {
          filtered = filtered.filter(
            (it) => it.mediumKeys.includes('115') && it.mediumKeys.includes('fnos_local')
          );
        } else {
          filtered = filtered.filter((it) => it.mediumKeys.includes(mediumFilter));
        }
      }
      if (qFilter) {
        filtered = filtered.filter((it) => {
          const hay = [
            it.title,
            it.originalTitle,
            it.category,
            it.tmdbId,
            ...(it.genres || []),
            ...(it.specs || []),
            ...(it.storageMedia || []),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(qFilter);
        });
      }

      if (sort === 'rating') {
        filtered.sort((a, b) => (Number(b.rating || 0) - Number(a.rating || 0)) || String(b.dateCreated || '').localeCompare(String(a.dateCreated || '')));
      } else if (sort === 'title') {
        filtered.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
      } else {
        filtered.sort((a, b) => String(b.dateCreated || '').localeCompare(String(a.dateCreated || '')));
      }

      sendJson(res, 200, {
        ok: true,
        total: snapshot.items.length,
        filteredTotal: filtered.length,
        embyServerId: snapshot.embyServerId,
        embyWatchBase: snapshot.embyWatchBase,
        fnosMediaUrl: snapshot.fnosMediaUrl,
        openlistWatchBase: snapshot.openlistWatchBase,
        categories: snapshot.categories,
        mediumCounts: snapshot.mediumCounts,
        missingPosterCount: Number(snapshot.missingPosterCount || 0),
        scrapedNowCount: Number(snapshot.scrapedNowCount || 0),
        items: filtered,
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 3b2. POST /api/media-hub/library/scrape — On-demand TMDB metadata & poster scrape
    // -------------------------------------------------------------------------
    if (subPath === '/library/scrape') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      if (!secrets.tmdb_api) {
        sendError(res, 400, '尚未配置 TMDB API 密钥（vault://tmdb_api）');
        return true;
      }
      let body = {};
      try {
        body = (await readJsonBody(req)) || {};
      } catch {
        body = {};
      }
      const force = Boolean(body?.force);
      const limit = Math.max(1, Math.min(200, Math.floor(Number(body?.limit) || 60)));
      const includeTasks = body?.includeTasks !== false;

      const cfg = readMediaHubConfig(pluginCtx);
      const scrapeFn = deps.scrapeTmdbMetadata || scrapeTmdbMetadata;

      const snapshot = await loadLibraryWallSnapshot({
        cfg,
        secrets,
        db,
        baseDir,
        deps,
        bypassCache: true,
        skipInlineScrape: true,
        skipCacheHydrate: force,
      });

      const targets = [];
      const seenTargetKeys = new Set();

      const addTarget = (spec) => {
        const cleanId = String(spec.tmdbId || '').trim();
        const cleanTitle = String(spec.title || '').trim();
        const cleanYear = String(spec.year || '').trim();
        if (!cleanId && !cleanTitle) return;
        const dedupeKey =
          cleanId && /^\d+$/.test(cleanId)
            ? `tmdb:${cleanId}`
            : buildMetadataQueryKey(cleanTitle, cleanYear) || buildMetadataQueryKey(cleanTitle, '');
        if (!dedupeKey || seenTargetKeys.has(dedupeKey)) return;
        seenTargetKeys.add(dedupeKey);
        targets.push({
          tmdbId: cleanId,
          title: cleanTitle,
          year: cleanYear,
          mediaType: spec.mediaType || 'all',
          queryKey: buildMetadataQueryKey(cleanTitle, cleanYear),
          altQueryKey: buildMetadataQueryKey(cleanTitle, ''),
          libraryItems: spec.libraryItems || [],
        });
      };

      // 1. Queue library items needing scrape (missing poster first, then missing rating; or all when force=true)
      const libCandidates = snapshot.items
        .filter((it) => force || !it.posterUrl || !it.rating || Number(it.rating) <= 0)
        .sort((a, b) => Number(Boolean(a.posterUrl)) - Number(Boolean(b.posterUrl)));

      for (const it of libCandidates) {
        addTarget({
          tmdbId: it.tmdbId,
          title: it.title,
          year: it.year,
          mediaType: it.mediaType,
          libraryItems: [it],
        });
      }

      // 2. Optionally include active/completed qB torrents & MP subscriptions without posters
      if (includeTasks) {
        const hasQb = Boolean(cfg.qbUrl);
        const hasMp = Boolean(cfg.mpUrl && secrets.media_mp_token);
        const [qbSettled, subsSettled] = await Promise.allSettled([
          hasQb
            ? withQuickTimeout(async () => {
                const qb = deps.createQbClient({
                  baseUrl: cfg.qbUrl,
                  username: cfg.qbUsername || 'admin',
                  password: secrets.media_qb_password || '',
                  fetchImpl: deps.fetchImpl,
                });
                return qb.listTorrents({ filter: 'all', limit: 200 });
              }, 4000)
            : Promise.resolve(null),
          hasMp
            ? withQuickTimeout(
                () =>
                  deps.listMpSubscriptions({
                    baseUrl: cfg.mpUrl,
                    tokenOrCreds: secrets.media_mp_token,
                    fetchImpl: deps.fetchImpl,
                  }),
                4000
              )
            : Promise.resolve(null),
        ]);

        const rawTorrents =
          qbSettled.status === 'fulfilled' && qbSettled.value?.ok !== false
            ? extractList(qbSettled.value)
            : [];
        const rawSubs =
          subsSettled.status === 'fulfilled' && subsSettled.value?.ok !== false
            ? extractList(subsSettled.value)
            : [];

        const taskCheckSpecs = [];
        // Active torrents first, then completed torrents
        const orderedTorrents = [
          ...rawTorrents.filter((t) => !isQbTorrentCompleted(t)),
          ...rawTorrents.filter((t) => isQbTorrentCompleted(t)),
        ];
        for (const t of orderedTorrents) {
          const parsed = parseTorrentMediaQuery(t?.name || '');
          if (parsed.title) {
            taskCheckSpecs.push({
              tmdbId: '',
              title: parsed.title,
              year: parsed.year,
              mediaType: parsed.mediaType,
            });
          }
        }
        for (const s of rawSubs) {
          if (!s?.poster && (s?.tmdbId || s?.name)) {
            taskCheckSpecs.push({
              tmdbId: s.tmdbId || '',
              title: s.name || '',
              year: s.year || '',
              mediaType: s.mediaType || 'tv',
            });
          }
        }

        let existingMetaMap = new Map();
        if (db && !force && taskCheckSpecs.length > 0) {
          const lookupKeys = [];
          for (const sp of taskCheckSpecs) {
            lookupKeys.push(...getMetadataLookupKeys(sp));
          }
          try {
            existingMetaMap = getMediaMetadataCacheMap(db, lookupKeys);
          } catch {
            existingMetaMap = new Map();
          }
        }

        for (const sp of taskCheckSpecs) {
          if (!force) {
            const cached = findMetadataInMap(existingMetaMap, sp);
            if (cached?.posterPath) continue;
          }
          addTarget(sp);
        }
      }

      const toRun = targets.slice(0, limit);
      let scrapedCount = 0;
      let failedCount = 0;

      await runWithConcurrency(toRun, 5, async (target) => {
        const res = await withQuickTimeout(
          () =>
            scrapeFn({
              tmdbId: target.tmdbId,
              title: target.title,
              year: target.year,
              mediaType: target.mediaType,
              tmdbApiKey: secrets.tmdb_api,
              fetchImpl: deps.fetchImpl,
            }),
          5000
        );
        if (res && res.ok) {
          scrapedCount += 1;
          saveScrapedMetadataToCache(db, res, {
            queryKey: target.queryKey,
            altQueryKey: target.altQueryKey,
          });
          for (const libItem of target.libraryItems || []) {
            hydrateLibraryItemFromMeta(libItem, res, { baseDir, deps });
          }
        } else {
          failedCount += 1;
        }
      });

      invalidateLibraryCache(db);
      const remainingMissingCount = snapshot.items.filter((it) => !it.posterUrl).length;

      sendJson(res, 200, {
        ok: true,
        scrapedCount,
        failedCount,
        remainingMissingCount,
        totalLibrary: snapshot.items.length,
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 3c. GET /api/media-hub/media-detail — Unified Movie/TV Detail Modal Data
    // -------------------------------------------------------------------------
    if (subPath === '/media-detail') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      const sp = url?.searchParams || new URLSearchParams();
      let embyId = String(sp.get('embyId') || '').trim();
      let tmdbId = String(sp.get('tmdbId') || '').trim();
      const queryTitle = String(sp.get('title') || '').trim();
      let mediaType = String(sp.get('mediaType') || '').trim().toLowerCase();

      if (!embyId && !tmdbId && !queryTitle) {
        sendError(res, 400, '请至少提供 embyId、tmdbId 或 title 参数');
        return true;
      }

      const embyWatchBase = deps.normalizeBaseUrl(cfg.embyPublicUrl || cfg.embyUrl || '');
      const fnosMediaUrl = cfg.fnosMediaUrl || '';
      const openlistWatchBase = deps.normalizeBaseUrl(cfg.openlistPublicUrl || cfg.openlistUrl || '');
      const hasEmby = Boolean(cfg.embyUrl && secrets.media_emby_api_key);
      const hasMp = Boolean(cfg.mpUrl && secrets.media_mp_token);
      const hasQb = Boolean(cfg.qbUrl);
      const hasTmdb = Boolean(secrets.tmdb_api);

      const [embyRes, embyProbeRes, tmdbInitialRes, mpHistRes, mpSubsRes, qbRes] = await Promise.allSettled([
        hasEmby
          ? embyId
            ? withQuickTimeout(
                () =>
                  deps.getEmbyItemDetail({
                    baseUrl: cfg.embyUrl,
                    apiKey: secrets.media_emby_api_key,
                    itemId: embyId,
                    baseDir,
                    fetchImpl: deps.fetchImpl,
                  }),
                5000
              )
            : withQuickTimeout(
                () =>
                  deps.searchEmbyItems({
                    baseUrl: cfg.embyUrl,
                    apiKey: secrets.media_emby_api_key,
                    query: queryTitle,
                    tmdbId,
                    limit: 3,
                    baseDir,
                    fetchImpl: deps.fetchImpl,
                  }),
                5000
              )
          : Promise.resolve(null),
        hasEmby
          ? withQuickTimeout(
              () =>
                deps.probeEmby({
                  baseUrl: cfg.embyUrl,
                  apiKey: secrets.media_emby_api_key,
                  fetchImpl: deps.fetchImpl,
                }),
              4000
            )
          : Promise.resolve(null),
        hasTmdb && tmdbId
          ? withQuickTimeout(
              () =>
                deps.getTmdbMediaDetail({
                  tmdbId,
                  mediaType: mediaType === 'tv' ? 'tv' : 'movie',
                  tmdbApiKey: secrets.tmdb_api,
                  baseDir,
                  fetchImpl: deps.fetchImpl,
                }),
              5000
            )
          : Promise.resolve(null),
        hasMp
          ? withQuickTimeout(
              () =>
                deps.listMpTransferHistory({
                  baseUrl: cfg.mpUrl,
                  tokenOrCreds: secrets.media_mp_token,
                  page: 1,
                  count: 100,
                  title: queryTitle || '',
                  fetchImpl: deps.fetchImpl,
                }),
              5000
            )
          : Promise.resolve(null),
        hasMp
          ? withQuickTimeout(
              () =>
                deps.listMpSubscriptions({
                  baseUrl: cfg.mpUrl,
                  tokenOrCreds: secrets.media_mp_token,
                  fetchImpl: deps.fetchImpl,
                }),
              5000
            )
          : Promise.resolve(null),
        hasQb
          ? withQuickTimeout(async () => {
              const qb = deps.createQbClient({
                baseUrl: cfg.qbUrl,
                username: cfg.qbUsername || 'admin',
                password: secrets.media_qb_password || '',
                fetchImpl: deps.fetchImpl,
              });
              return qb.listTorrents({ filter: 'all', limit: 200 });
            }, 4000)
          : Promise.resolve(null),
      ]);

      let embyItem = null;
      if (embyRes.status === 'fulfilled' && embyRes.value?.ok) {
        if (embyRes.value.item) {
          embyItem = embyRes.value.item;
        } else if (Array.isArray(embyRes.value.items) && embyRes.value.items[0]) {
          embyItem = embyRes.value.items[0];
          if (!embyId && embyItem.id) {
            embyId = embyItem.id;
          }
        }
      }

      const embyServerId =
        embyProbeRes.status === 'fulfilled' && embyProbeRes.value?.ok
          ? String(embyProbeRes.value.id || '')
          : '';

      if (!tmdbId && embyItem?.tmdbId) tmdbId = String(embyItem.tmdbId);
      if (!mediaType && embyItem?.mediaType) mediaType = embyItem.mediaType;

      let tmdbDetail =
        tmdbInitialRes.status === 'fulfilled' && tmdbInitialRes.value?.ok ? tmdbInitialRes.value : null;

      // Second-chance TMDB detail fetch if tmdbId was discovered from Emby or MP
      const allMpHist =
        mpHistRes.status === 'fulfilled' && mpHistRes.value?.ok && Array.isArray(mpHistRes.value.items)
          ? mpHistRes.value.items
          : [];
      const allMpSubs =
        mpSubsRes.status === 'fulfilled' && mpSubsRes.value?.ok && Array.isArray(mpSubsRes.value.items)
          ? mpSubsRes.value.items
          : [];

      const matchTitleNorm = normalizeTitleKey(embyItem?.title || queryTitle);
      const matchOrigNorm = normalizeTitleKey(embyItem?.originalTitle || '');
      const matchesMedia = (candTitle, candTmdb = '') => {
        if (tmdbId && candTmdb && String(candTmdb) === String(tmdbId)) return true;
        const cNorm = normalizeTitleKey(candTitle);
        if (!cNorm) return false;
        if (matchTitleNorm && (cNorm === matchTitleNorm || cNorm.includes(matchTitleNorm) || matchTitleNorm.includes(cNorm))) {
          return true;
        }
        if (matchOrigNorm && (cNorm === matchOrigNorm || cNorm.includes(matchOrigNorm) || matchOrigNorm.includes(cNorm))) {
          return true;
        }
        return false;
      };

      const matchedMpHist = allMpHist.filter((h) => matchesMedia(h.title, h.tmdbId));
      const mpSubscription = allMpSubs.find((s) => matchesMedia(s.name, s.tmdbId)) || null;

      if (!tmdbId && matchedMpHist[0]?.tmdbId) tmdbId = String(matchedMpHist[0].tmdbId);
      if (!tmdbId && mpSubscription?.tmdbId) tmdbId = String(mpSubscription.tmdbId);
      if (!mediaType && matchedMpHist[0]?.mediaType) mediaType = matchedMpHist[0].mediaType;
      if (!mediaType && mpSubscription?.mediaType) mediaType = mpSubscription.mediaType;
      if (mediaType !== 'tv' && mediaType !== 'movie') mediaType = 'movie';

      if (!tmdbDetail && hasTmdb && tmdbId) {
        try {
          const second = await withQuickTimeout(
            () =>
              deps.getTmdbMediaDetail({
                tmdbId,
                mediaType,
                tmdbApiKey: secrets.tmdb_api,
                baseDir,
                fetchImpl: deps.fetchImpl,
              }),
            5000
          );
          if (second?.ok) tmdbDetail = second;
        } catch {
          // ignore secondary TMDB timeout
        }
      }

      // Locations & storage media
      const locations = [];
      const storageMedia = [];
      const mediumKeys = [];
      const specs = [];
      let openlistWatchUrl = '';

      const addLocation = (loc) => {
        if (loc.medium && !storageMedia.includes(loc.medium)) storageMedia.push(loc.medium);
        if (loc.mediumKey && !mediumKeys.includes(loc.mediumKey)) mediumKeys.push(loc.mediumKey);
        for (const sp of loc.specs || []) {
          if (!specs.includes(sp)) specs.push(sp);
        }
        if (!openlistWatchUrl && loc.openlistWatchUrl) {
          openlistWatchUrl = loc.openlistWatchUrl;
        }
        if (!locations.some((x) => x.mediumKey === loc.mediumKey && x.path === loc.path && x.source === loc.source)) {
          locations.push(loc);
        }
      };

      if (embyItem) {
        const msList = Array.isArray(embyItem.mediaSources) && embyItem.mediaSources.length > 0
          ? embyItem.mediaSources
          : [{ path: embyItem.mediaSourcePath || embyItem.path || '', sizeGb: embyItem.sizeGb || 0, specs: embyItem.specs || [] }];

        for (const ms of msList) {
          const cleanItemPath = sanitizeMediaPath(embyItem.path || '');
          const cleanMsPath = sanitizeMediaPath(ms.path || '');
          const cls = classifyStorageMedium({ path: cleanItemPath, mediaSourcePath: cleanMsPath });
          const locSpecs = extractQualitySpecsFromText(`${cleanItemPath} ${cleanMsPath}`, ms.specs || embyItem.specs || []);
          const olUrl =
            cls.mediumKey === '115' || cls.mediumKey === 'openlist'
              ? buildOpenListWatchUrl({
                  openlistBaseUrl: openlistWatchBase,
                  path: cleanItemPath,
                  mediaSourcePath: cleanMsPath,
                })
              : '';
          addLocation({
            source: 'emby',
            medium: cls.medium,
            mediumKey: cls.mediumKey,
            path: cleanItemPath || cleanMsPath,
            sizeGb: Number(ms.sizeGb || embyItem.sizeGb || 0),
            specs: locSpecs,
            ...(olUrl ? { openlistWatchUrl: olUrl } : {}),
          });
        }
      }

      for (const h of matchedMpHist) {
        if (h.status === false) continue;
        const cleanDest = sanitizeMediaPath(h.dest || '');
        const cls = classifyStorageMedium({ path: cleanDest, destStorage: h.destStorage });
        const locSpecs = extractQualitySpecsFromText(`${cleanDest} ${h.src || ''}`);
        const olUrl =
          cls.mediumKey === '115' || cls.mediumKey === 'openlist'
            ? buildOpenListWatchUrl({ openlistBaseUrl: openlistWatchBase, path: cleanDest })
            : '';
        addLocation({
          source: 'moviepilot',
          medium: cls.medium,
          mediumKey: cls.mediumKey,
          path: cleanDest,
          mode: h.mode || '',
          date: h.date || '',
          specs: locSpecs,
          ...(olUrl ? { openlistWatchUrl: olUrl } : {}),
        });
      }

      // Optional OpenList search fallback when OpenList is configured and no watch URL yet
      const resolvedTitle =
        tmdbDetail?.title || embyItem?.title || matchedMpHist[0]?.title || mpSubscription?.name || queryTitle;
      if (!openlistWatchUrl && cfg.openlistUrl && openlistWatchBase && resolvedTitle) {
        try {
          const olRes = await withQuickTimeout(
            () =>
              deps.searchOpenList({
                baseUrl: cfg.openlistUrl,
                token: secrets.media_openlist_token || '',
                query: resolvedTitle,
                limit: 3,
                fetchImpl: deps.fetchImpl,
              }),
            2500
          );
          const olHits = olRes?.ok !== false ? extractList(olRes) : [];
          const hit = olHits.find((f) => matchesMedia(f.name || f.path || '')) || olHits[0];
          if (hit) {
            const cleanOlPath = sanitizeMediaPath(hit.path || hit.parent || '');
            const olUrl = buildOpenListWatchUrl({
              openlistBaseUrl: openlistWatchBase,
              openlistPath: cleanOlPath,
            });
            if (olUrl) {
              const cls = classifyStorageMedium({ path: cleanOlPath });
              addLocation({
                source: 'openlist',
                medium: cls.mediumKey === '115' ? '115 网盘' : 'OpenList 挂载',
                mediumKey: cls.mediumKey === '115' ? '115' : 'openlist',
                path: cleanOlPath,
                sizeGb: Number(hit.sizeGb || 0),
                specs: Array.isArray(hit.specs) ? hit.specs : [],
                openlistWatchUrl: olUrl,
              });
            }
          }
        } catch {
          // best-effort only
        }
      }

      // qBittorrent matching torrents
      const allQb =
        qbRes.status === 'fulfilled' && qbRes.value?.ok !== false ? extractList(qbRes.value) : [];
      const qbMatches = allQb
        .filter((t) => matchesMedia(t.name || ''))
        .slice(0, 8)
        .map((t) => {
          const cleanSave = sanitizeMediaPath(t.savePath || t.save_path || '');
          const cls = classifyStorageMedium({ savePath: cleanSave, path: cleanSave });
          const sizeBytes = Number(t.size || 0);
          return {
            hash: String(t.hash || ''),
            name: String(t.name || '').slice(0, 160),
            state: String(t.state || ''),
            stateLabel: getQbStateLabel(t.state),
            completed: isQbTorrentCompleted(t),
            progressPct: Math.round(Math.min(1, Math.max(0, Number(t.progress) || 0)) * 100),
            sizeGb: sizeBytes > 0 ? Number((sizeBytes / (1024 ** 3)).toFixed(2)) : 0,
            sizeLabel: formatBytes(sizeBytes),
            dlSpeedMbps: bytesPerSecToMbps(t.dlspeed || 0),
            dlspeedLabel: formatSpeed(t.dlspeed || 0),
            storageMedium: cls.medium,
            specs: extractQualitySpecsFromText(t.name || ''),
          };
        });

      const posterUrl =
        tmdbDetail?.posterUrl ||
        embyItem?.posterUrl ||
        signImagePosterUrl(matchedMpHist[0]?.image || mpSubscription?.poster || '', baseDir);
      const backdropUrl =
        tmdbDetail?.backdropUrl ||
        signImagePosterUrl(mpSubscription?.backdrop || '', baseDir, 'w780');

      const embyWatchUrl = buildEmbyWatchUrl(embyWatchBase, embyItem?.id || embyId, embyServerId);

      sendJson(res, 200, {
        ok: true,
        detail: {
          title: resolvedTitle,
          originalTitle: tmdbDetail?.originalTitle || embyItem?.originalTitle || '',
          mediaType,
          year: tmdbDetail?.year || embyItem?.year || matchedMpHist[0]?.year || mpSubscription?.year || '',
          tmdbId,
          embyId: embyItem?.id || embyId || '',
          imdbId: tmdbDetail?.imdbId || embyItem?.imdbId || '',
          rating: Number(tmdbDetail?.rating || embyItem?.rating || 0),
          runtimeMinutes: Number(tmdbDetail?.runtimeMinutes || embyItem?.runtimeMinutes || 0),
          releaseDate: tmdbDetail?.releaseDate || '',
          genres:
            tmdbDetail?.genres?.length > 0
              ? tmdbDetail.genres
              : embyItem?.genres || [],
          overview: tmdbDetail?.overview || embyItem?.overview || '',
          directors:
            tmdbDetail?.directors?.length > 0
              ? tmdbDetail.directors
              : embyItem?.directors || [],
          cast:
            tmdbDetail?.cast?.length > 0
              ? tmdbDetail.cast
              : embyItem?.cast || [],
          castDetails: tmdbDetail?.castDetails || [],
          numberOfSeasons: Number(tmdbDetail?.numberOfSeasons || embyItem?.childCount || 0),
          numberOfEpisodes: Number(tmdbDetail?.numberOfEpisodes || embyItem?.episodeCount || 0),
          posterUrl,
          backdropUrl,
          specs,
          storageMedia,
          mediumKeys,
          locations,
          qbMatches,
          mpSubscription,
          embyWatchUrl,
          fnosWatchUrl: fnosMediaUrl,
          openlistWatchUrl,
          mpUrl: cfg.mpUrl || '',
        },
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 3d. GET /api/media-hub/tasks — Active & Completed Tasks Hub
    // -------------------------------------------------------------------------
    if (subPath === '/tasks') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      const embyWatchBase = deps.normalizeBaseUrl(cfg.embyPublicUrl || cfg.embyUrl || '');
      const fnosMediaUrl = cfg.fnosMediaUrl || '';
      const openlistWatchBase = deps.normalizeBaseUrl(cfg.openlistPublicUrl || cfg.openlistUrl || '');
      const hasQb = Boolean(cfg.qbUrl);
      const hasMp = Boolean(cfg.mpUrl && secrets.media_mp_token);
      const hasEmby = Boolean(cfg.embyUrl && secrets.media_emby_api_key);
      const hasTmdb = Boolean(secrets.tmdb_api);
      const scrapeFn = deps.scrapeTmdbMetadata || scrapeTmdbMetadata;

      const [qbRes, mpSubsRes, mpHistRes, librarySnapRes] = await Promise.allSettled([
        hasQb
          ? withQuickTimeout(async () => {
              const qb = deps.createQbClient({
                baseUrl: cfg.qbUrl,
                username: cfg.qbUsername || 'admin',
                password: secrets.media_qb_password || '',
                fetchImpl: deps.fetchImpl,
              });
              const [torrentsRaw, transferRaw] = await Promise.allSettled([
                qb.listTorrents({ filter: 'all', limit: 200 }),
                qb.getTransferInfo(),
              ]);
              const torrents =
                torrentsRaw.status === 'fulfilled' && torrentsRaw.value?.ok !== false
                  ? extractList(torrentsRaw.value)
                  : [];
              const transferInfo =
                transferRaw.status === 'fulfilled' && transferRaw.value?.ok !== false
                  ? transferRaw.value
                  : null;
              return { torrents, transferInfo };
            }, 5000)
          : Promise.resolve(null),
        hasMp
          ? withQuickTimeout(
              () =>
                deps.listMpSubscriptions({
                  baseUrl: cfg.mpUrl,
                  tokenOrCreds: secrets.media_mp_token,
                  fetchImpl: deps.fetchImpl,
                }),
              5000
            )
          : Promise.resolve(null),
        hasMp
          ? withQuickTimeout(
              () =>
                deps.listMpTransferHistory({
                  baseUrl: cfg.mpUrl,
                  tokenOrCreds: secrets.media_mp_token,
                  page: 1,
                  count: 60,
                  fetchImpl: deps.fetchImpl,
                }),
              5000
            )
          : Promise.resolve(null),
        hasEmby || hasMp
          ? loadLibraryWallSnapshot({ cfg, secrets, db, baseDir, deps, bypassCache: false }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const librarySnap = librarySnapRes.status === 'fulfilled' ? librarySnapRes.value : null;
      const libraryItems = Array.isArray(librarySnap?.items) ? librarySnap.items : [];
      const fnosItemLinksObj = librarySnap?.fnosItemLinks || {};
      const fnosLibraryLinksObj = librarySnap?.fnosLibraryLinks || {};

      const libByTmdb = new Map();
      const libByTitle = new Map();
      for (const li of libraryItems) {
        if (li.tmdbId && !libByTmdb.has(li.tmdbId)) libByTmdb.set(li.tmdbId, li);
        const nk = normalizeTitleKey(li.title);
        if (nk && !libByTitle.has(nk)) libByTitle.set(nk, li);
        const onk = normalizeTitleKey(li.originalTitle);
        if (onk && !libByTitle.has(onk)) libByTitle.set(onk, li);
      }
      const findLibraryMatch = (title, tmdbId = '', altTitle = '') => {
        if (tmdbId && libByTmdb.has(String(tmdbId))) return libByTmdb.get(String(tmdbId));
        for (const rawInput of [altTitle, title]) {
          const nk = normalizeTitleKey(rawInput);
          if (!nk) continue;
          if (libByTitle.has(nk)) return libByTitle.get(nk);
          for (const li of libraryItems) {
            for (const rawCand of [li.title, li.originalTitle]) {
              const lk = normalizeTitleKey(rawCand);
              if (lk && lk.length >= 2 && (nk.includes(lk) || lk.includes(nk))) return li;
            }
          }
        }
        return null;
      };

      const rawTorrents = qbRes.status === 'fulfilled' && qbRes.value ? qbRes.value.torrents : [];
      const transferInfo = qbRes.status === 'fulfilled' && qbRes.value ? qbRes.value.transferInfo : null;
      const qbSummary = summarizeQbTorrents(rawTorrents, transferInfo);

      const qbActive = [];
      const qbCompleted = [];
      for (const t of rawTorrents) {
        const fullHash = String(t.hash || '');
        const rawName = String(t.name || '').slice(0, 160);
        const parsed = parseTorrentMediaQuery(rawName);
        const cleanSave = sanitizeMediaPath(t.savePath || t.save_path || '');
        const cls = classifyStorageMedium({ savePath: cleanSave, path: cleanSave });
        const specs = extractQualitySpecsFromText(rawName);
        const sizeBytes = Number(t.size || 0);
        const libHit = findLibraryMatch(rawName, '', parsed.title);
        const completedTs = Number(t.completionOn ?? t.completion_on ?? t.addedOn ?? t.added_on ?? 0);
        const completedAt = completedTs > 0 ? new Date(completedTs * 1000).toISOString() : '';
        const cleanTitle = libHit?.title || parsed.title || rawName;
        const year = libHit?.year || parsed.year || '';
        const mediaType = libHit?.mediaType || parsed.mediaType || 'movie';
        const fnosWatchUrl =
          libHit?.fnosWatchUrl ||
          resolveFnosWatchUrl({
            fnosMediaUrl,
            fnosItemLinks: fnosItemLinksObj,
            fnosLibraryLinks: fnosLibraryLinksObj,
            title: cleanTitle,
            originalTitle: libHit?.originalTitle || parsed.title,
            category: libHit?.category || '',
            mediaType,
          });
        const item = {
          hash: fullHash,
          hash8: fullHash.slice(0, 8),
          name: rawName,
          cleanTitle,
          mediaType,
          year,
          rating: Number(libHit?.rating || 0),
          state: String(t.state || ''),
          stateLabel: getQbStateLabel(t.state),
          progress: Math.min(1, Math.max(0, Number(t.progress) || 0)),
          progressPct: Math.round(Math.min(1, Math.max(0, Number(t.progress) || 0)) * 100),
          size: sizeBytes,
          sizeGb: sizeBytes > 0 ? Number((sizeBytes / (1024 ** 3)).toFixed(2)) : 0,
          sizeLabel: formatBytes(sizeBytes),
          dlspeed: Number(t.dlspeed || 0),
          dlSpeedMbps: bytesPerSecToMbps(t.dlspeed || 0),
          dlspeedLabel: formatSpeed(t.dlspeed || 0),
          upspeed: Number(t.upspeed || 0),
          upSpeedMbps: bytesPerSecToMbps(t.upspeed || 0),
          upspeedLabel: formatSpeed(t.upspeed || 0),
          eta: Number(t.eta ?? -1),
          ratio: Number(t.ratio || 0),
          category: String(t.category || ''),
          tags: String(t.tags || ''),
          stalled: Boolean(t.stalled),
          storageMedium: cls.medium,
          mediumKey: cls.mediumKey,
          specs,
          completedAt,
          addedOn: Number(t.addedOn ?? t.added_on ?? 0),
          embyId: libHit?.embyId || '',
          tmdbId: libHit?.tmdbId || '',
          posterUrl: libHit?.posterUrl || '',
          embyWatchUrl: libHit?.embyWatchUrl || '',
          fnosWatchUrl,
          openlistWatchUrl: libHit?.openlistWatchUrl || '',
          _parsedTitle: parsed.title,
          _parsedYear: parsed.year,
        };
        if (isQbTorrentCompleted(t)) {
          qbCompleted.push(item);
        } else {
          qbActive.push(item);
        }
      }

      const rawSubs =
        mpSubsRes.status === 'fulfilled' && mpSubsRes.value?.ok !== false
          ? extractList(mpSubsRes.value)
          : [];
      const mpSubscriptions = rawSubs.map((s) => {
        const libHit = findLibraryMatch(s.name || '', s.tmdbId || '');
        const cleanTitle = String(s.name || libHit?.title || '').trim();
        const year = String(s.year || libHit?.year || '').trim();
        const mediaType = s.mediaType || libHit?.mediaType || 'tv';
        const fnosWatchUrl =
          libHit?.fnosWatchUrl ||
          resolveFnosWatchUrl({
            fnosMediaUrl,
            fnosItemLinks: fnosItemLinksObj,
            fnosLibraryLinks: fnosLibraryLinksObj,
            title: cleanTitle,
            originalTitle: libHit?.originalTitle || '',
            category: libHit?.category || '',
            mediaType,
          });
        return {
          ...s,
          cleanTitle,
          year,
          rating: Number(libHit?.rating || 0),
          posterUrl: signImagePosterUrl(s.poster || '', baseDir) || libHit?.posterUrl || '',
          embyId: libHit?.embyId || '',
          tmdbId: String(s.tmdbId || libHit?.tmdbId || ''),
          embyWatchUrl: libHit?.embyWatchUrl || '',
          fnosWatchUrl,
          openlistWatchUrl: libHit?.openlistWatchUrl || '',
        };
      });

      const rawHist =
        mpHistRes.status === 'fulfilled' && mpHistRes.value?.ok !== false
          ? extractList(mpHistRes.value)
          : [];
      const mpHistory = rawHist.map((h) => {
        const cleanDest = sanitizeMediaPath(h.dest || '');
        const cls = classifyStorageMedium({ path: cleanDest, destStorage: h.destStorage });
        const specs = extractQualitySpecsFromText(`${cleanDest} ${h.src || ''}`);
        const libHit = findLibraryMatch(h.title || '', h.tmdbId || '');
        const cleanTitle = String(h.title || libHit?.title || '').trim();
        const year = String(h.year || libHit?.year || '').trim();
        const mediaType = h.mediaType || libHit?.mediaType || 'movie';
        const openlistWatchUrl =
          cls.mediumKey === '115' || cls.mediumKey === 'openlist'
            ? buildOpenListWatchUrl({ openlistBaseUrl: openlistWatchBase, path: cleanDest }) || libHit?.openlistWatchUrl || ''
            : libHit?.openlistWatchUrl || '';
        const fnosWatchUrl =
          libHit?.fnosWatchUrl ||
          resolveFnosWatchUrl({
            fnosMediaUrl,
            fnosItemLinks: fnosItemLinksObj,
            fnosLibraryLinks: fnosLibraryLinksObj,
            title: cleanTitle,
            originalTitle: libHit?.originalTitle || '',
            category: libHit?.category || '',
            mediaType,
          });
        return {
          ...h,
          cleanTitle,
          year,
          rating: Number(libHit?.rating || 0),
          dest: cleanDest,
          src: sanitizeMediaPath(h.src || ''),
          storageMedium: cls.medium,
          mediumKey: cls.mediumKey,
          specs,
          posterUrl: signImagePosterUrl(h.image || '', baseDir) || libHit?.posterUrl || '',
          embyId: libHit?.embyId || '',
          tmdbId: String(h.tmdbId || libHit?.tmdbId || ''),
          embyWatchUrl: libHit?.embyWatchUrl || '',
          fnosWatchUrl,
          openlistWatchUrl,
        };
      });

      const applyTaskMeta = (taskItem, meta) => {
        if (!taskItem || !meta) return;
        if (!taskItem.posterUrl && meta.posterPath) {
          taskItem.posterUrl = signMetadataPosterPath(meta.posterPath, baseDir, deps, 'w500');
        }
        if (!taskItem.tmdbId && meta.tmdbId) {
          taskItem.tmdbId = String(meta.tmdbId);
        }
        if (!taskItem.year && meta.year) {
          taskItem.year = String(meta.year);
        }
        if ((!taskItem.rating || Number(taskItem.rating) <= 0) && Number(meta.rating) > 0) {
          taskItem.rating = Number(meta.rating);
        }
        if (meta.title && (!taskItem.cleanTitle || taskItem.cleanTitle === taskItem.name || /^[A-Za-z0-9\s:.'-]+$/.test(taskItem.cleanTitle))) {
          taskItem.cleanTitle = String(meta.title);
        }
        // If newly resolved tmdbId matches Emby/Local library, hydrate watch URLs too
        if (taskItem.tmdbId && libByTmdb.has(taskItem.tmdbId)) {
          const hit = libByTmdb.get(taskItem.tmdbId);
          if (!taskItem.embyId && hit.embyId) taskItem.embyId = hit.embyId;
          if (!taskItem.embyWatchUrl && hit.embyWatchUrl) taskItem.embyWatchUrl = hit.embyWatchUrl;
          if (!taskItem.openlistWatchUrl && hit.openlistWatchUrl) taskItem.openlistWatchUrl = hit.openlistWatchUrl;
          if (hit.fnosWatchUrl && (!taskItem.fnosWatchUrl || taskItem.fnosWatchUrl === fnosMediaUrl)) {
            taskItem.fnosWatchUrl = hit.fnosWatchUrl;
          }
        }
        if (meta.title && (!taskItem.fnosWatchUrl || taskItem.fnosWatchUrl === fnosMediaUrl)) {
          taskItem.fnosWatchUrl = resolveFnosWatchUrl({
            fnosMediaUrl,
            fnosItemLinks: fnosItemLinksObj,
            fnosLibraryLinks: fnosLibraryLinksObj,
            title: meta.title,
            originalTitle: meta.originalTitle || '',
            mediaType: taskItem.mediaType || meta.mediaType || 'movie',
          });
        }
      };

      const allTaskItems = [...qbActive, ...mpSubscriptions, ...qbCompleted, ...mpHistory];

      // 3. Hydrate all task items from persistent `media_metadata_cache`
      if (db && allTaskItems.length > 0) {
        try {
          const lookupKeys = [];
          for (const it of allTaskItems) {
            lookupKeys.push(
              ...getMetadataLookupKeys({
                tmdbId: it.tmdbId,
                title: it._parsedTitle || it.cleanTitle || it.title || it.name,
                originalTitle: it.cleanTitle,
                year: it._parsedYear || it.year,
              })
            );
          }
          const metaMap = getMediaMetadataCacheMap(db, lookupKeys);
          for (const it of allTaskItems) {
            const hit = findMetadataInMap(metaMap, {
              tmdbId: it.tmdbId,
              title: it._parsedTitle || it.cleanTitle || it.title || it.name,
              originalTitle: it.cleanTitle,
              year: it._parsedYear || it.year,
            });
            if (hit) applyTaskMeta(it, hit);
          }
        } catch {
          // ignore cache read error
        }
      }

      // 4. Inline auto-scrape up to 16 uncached task items (ALL qbActive first, then mpSubscriptions, qbCompleted, mpHistory)
      if (hasTmdb) {
        const scrapeGroups = new Map();
        const orderedMissing = [
          ...qbActive,
          ...mpSubscriptions,
          ...qbCompleted,
          ...mpHistory,
        ].filter((it) => !it.posterUrl);

        for (const it of orderedMissing) {
          const queryTitle = String(it._parsedTitle || it.cleanTitle || it.title || it.name || '').trim();
          const queryYear = String(it._parsedYear || it.year || '').trim();
          const tmdbId = String(it.tmdbId || '').trim();
          if (!tmdbId && !queryTitle) continue;
          const groupKey =
            tmdbId && /^\d+$/.test(tmdbId)
              ? `tmdb:${tmdbId}`
              : buildMetadataQueryKey(queryTitle, queryYear) || buildMetadataQueryKey(queryTitle, '');
          if (!groupKey) continue;
          if (!scrapeGroups.has(groupKey)) {
            if (scrapeGroups.size >= 16) continue;
            scrapeGroups.set(groupKey, {
              tmdbId,
              title: queryTitle,
              year: queryYear,
              mediaType: it.mediaType || 'all',
              queryKey: buildMetadataQueryKey(queryTitle, queryYear),
              altQueryKey: buildMetadataQueryKey(queryTitle, ''),
              items: [],
            });
          }
          scrapeGroups.get(groupKey).items.push(it);
        }

        if (scrapeGroups.size > 0) {
          await runWithConcurrency([...scrapeGroups.values()], 5, async (group) => {
            const scraped = await withQuickTimeout(
              () =>
                scrapeFn({
                  tmdbId: group.tmdbId,
                  title: group.title,
                  year: group.year,
                  mediaType: group.mediaType,
                  tmdbApiKey: secrets.tmdb_api,
                  fetchImpl: deps.fetchImpl,
                }),
              4000
            );
            if (scraped && scraped.ok) {
              saveScrapedMetadataToCache(db, scraped, {
                queryKey: group.queryKey,
                altQueryKey: group.altQueryKey,
              });
              for (const taskItem of group.items) {
                applyTaskMeta(taskItem, scraped);
              }
            }
          });
        }
      }

      // Clean internal temp fields before sending JSON
      for (const it of qbActive) {
        delete it._parsedTitle;
        delete it._parsedYear;
      }
      for (const it of qbCompleted) {
        delete it._parsedTitle;
        delete it._parsedYear;
      }

      const watchTasks = db ? listActiveWatchTasks(db) || [] : [];

      sendJson(res, 200, {
        ok: true,
        embyWatchBase,
        fnosMediaUrl,
        openlistWatchBase,
        mpUrl: cfg.mpUrl || '',
        qbUrl: cfg.qbUrl || '',
        active: {
          summary: {
            qbActiveCount: qbActive.length,
            downloadingCount: qbSummary.downloadingCount,
            stalledCount: qbSummary.stalledCount,
            errorCount: qbSummary.errorCount,
            dlSpeedMbps: qbSummary.dlSpeedMbps,
            dlSpeedLabel: qbSummary.dlSpeedLabel,
            upSpeedMbps: qbSummary.upSpeedMbps,
            upSpeedLabel: qbSummary.upSpeedLabel,
            mpSubscriptionsCount: mpSubscriptions.length,
            watchTasksCount: watchTasks.length,
            altSpeedEnabled: qbSummary.altSpeedEnabled,
          },
          qbActive,
          mpSubscriptions,
          watchTasks,
        },
        completed: {
          summary: {
            qbCompletedCount: qbCompleted.length,
            seedingCount: qbSummary.seedingCount,
            mpHistoryCount: mpHistory.length,
            upSpeedMbps: qbSummary.upSpeedMbps,
            upSpeedLabel: qbSummary.upSpeedLabel,
          },
          qbCompleted,
          mpHistory,
        },
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 4. GET /api/media-hub/inventory — On-demand full-house inventory search
    // -------------------------------------------------------------------------
    if (subPath === '/inventory') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const sp = url?.searchParams || new URLSearchParams();
      const q = String(sp.get('q') || sp.get('query') || '').trim();
      const tmdbId = String(sp.get('tmdbId') || '').trim();
      const includeOpenList = sp.get('includeOpenList') !== '0' && sp.get('includeOpenList') !== 'false';
      const bypassCache = sp.get('bypassCache') === '1' || sp.get('bypassCache') === 'true';

      const result = await runInventoryCheck(
        pluginCtx,
        { query: q, tmdbId, includeOpenList, bypassCache },
        deps
      );
      sendJson(res, 200, {
        ...result,
        items: flattenInventoryItems(result),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 5. GET /api/media-hub/qb/queue — Live qBittorrent queue & transfer stats
    // -------------------------------------------------------------------------
    if (subPath === '/qb/queue') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      if (!cfg.qbUrl) {
        sendJson(res, 200, {
          ok: true,
          configured: false,
          summary: summarizeQbTorrents([]),
          items: [],
          torrents: [],
          mpUrl: cfg.mpUrl,
          qbUrl: cfg.qbUrl,
        });
        return true;
      }

      const sp = url?.searchParams || new URLSearchParams();
      const filter = String(sp.get('filter') || 'all').trim().toLowerCase();
      const limit = Math.min(200, Math.max(1, Number(sp.get('limit') || 60)));

      const qb = deps.createQbClient({
        baseUrl: cfg.qbUrl,
        username: cfg.qbUsername || 'admin',
        password: secrets.media_qb_password || '',
        fetchImpl: deps.fetchImpl,
      });

      const started = Date.now();
      try {
        const [torrentsRaw, transferRaw] = await Promise.allSettled([
          qb.listTorrents({ filter: 'all', limit: 200 }),
          qb.getTransferInfo(),
        ]);
        if (torrentsRaw.status === 'rejected') {
          throw torrentsRaw.reason;
        }
        if (torrentsRaw.value?.ok === false) {
          throw makeHttpError(torrentsRaw.value.status || 502, torrentsRaw.value.error || '读取 qB 队列失败');
        }

        const all = extractList(torrentsRaw.value);
        const transferInfo =
          transferRaw.status === 'fulfilled' && transferRaw.value?.ok !== false
            ? transferRaw.value
            : null;
        const summary = summarizeQbTorrents(all, transferInfo);

        const filtered = all.filter((t) => {
          const st = String(t?.state || '').toLowerCase();
          if (filter === 'all' || !filter) return true;
          if (filter === 'downloading' || filter === 'active') {
            return st.includes('dl') && !st.includes('paused') && !st.includes('stopped');
          }
          if (filter === 'seeding') return st.includes('up');
          if (filter === 'stalled') return st === 'stalleddl';
          if (filter === 'paused') return st.includes('paused') || st.includes('stopped');
          if (filter === 'error') return st === 'error' || st === 'missingfiles';
          return true;
        });

        const items = filtered.slice(0, limit).map((t) => {
          const fullHash = String(t.hash || '');
          const sizeBytes = Number(t.size || 0);
          return {
            hash: fullHash,
            fullHash,
            hash8: fullHash.slice(0, 8),
            name: String(t.name || '').slice(0, 160),
            state: String(t.state || ''),
            progress: Math.min(1, Math.max(0, Number(t.progress) || 0)),
            progressPct: Math.round(Math.min(1, Math.max(0, Number(t.progress) || 0)) * 100),
            size: sizeBytes,
            sizeGb: sizeBytes > 0 ? Number((sizeBytes / (1024 ** 3)).toFixed(2)) : 0,
            sizeLabel: formatBytes(sizeBytes),
            dlspeed: Number(t.dlspeed || 0),
            dlSpeedMbps: bytesPerSecToMbps(t.dlspeed || 0),
            dlspeedLabel: formatSpeed(t.dlspeed || 0),
            upspeed: Number(t.upspeed || 0),
            upSpeedMbps: bytesPerSecToMbps(t.upspeed || 0),
            upspeedLabel: formatSpeed(t.upspeed || 0),
            eta: Number(t.eta ?? -1),
            ratio: Number(t.ratio || 0),
            category: String(t.category || ''),
            tags: String(t.tags || ''),
            stalled: Boolean(t.stalled),
            addedOn: Number(t.addedOn ?? t.added_on ?? 0),
          };
        });

        if (db) {
          try {
            recordEndpointSuccess(db, 'qbittorrent', { latencyMs: Date.now() - started });
          } catch {
            // ignore
          }
        }

        sendJson(res, 200, {
          ok: true,
          configured: true,
          filter,
          summary,
          items,
          torrents: items,
          mpUrl: cfg.mpUrl,
          qbUrl: cfg.qbUrl,
        });
        return true;
      } catch (err) {
        if (db) {
          try {
            recordEndpointFailure(db, 'qbittorrent', {
              error: scrubError(err, secretList, deps),
              latencyMs: Date.now() - started,
            });
          } catch {
            // ignore
          }
        }
        throw makeHttpError(err?.statusCode || 502, `获取 qBittorrent 队列失败: ${scrubError(err, secretList, deps)}`);
      }
    }

    // -------------------------------------------------------------------------
    // 6. POST /api/media-hub/qb/control — pause / resume / delete / toggle_alt_speed
    // -------------------------------------------------------------------------
    if (subPath === '/qb/control') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').trim().toLowerCase();
      if (!ALLOWED_QB_CONTROL_ACTIONS.has(action)) {
        sendError(res, 400, `无效的 action: ${action}（允许：pause / resume / delete / toggle_alt_speed）`);
        return true;
      }

      const cfg = readMediaHubConfig(pluginCtx);
      if (!cfg.qbUrl) {
        sendError(res, 400, 'qBittorrent 地址尚未配置');
        return true;
      }

      const qb = deps.createQbClient({
        baseUrl: cfg.qbUrl,
        username: cfg.qbUsername || 'admin',
        password: secrets.media_qb_password || '',
        fetchImpl: deps.fetchImpl,
      });

      if (action === 'toggle_alt_speed') {
        const r = await qb.toggleAltSpeed();
        if (r && r.ok === false) {
          throw makeHttpError(r.status || 502, scrubError(r.error || '切换限速失败', secretList, deps));
        }
        sendJson(res, 200, { ok: true, action, altSpeedEnabled: r?.altSpeedEnabled });
        return true;
      }

      const rawHashes = Array.isArray(body.hashes)
        ? body.hashes
        : body.hash
          ? [body.hash]
          : [];
      const hashes = [...new Set(rawHashes.map((h) => String(h || '').trim()).filter(Boolean))];
      if (hashes.length === 0) {
        sendError(res, 400, `${action} 操作必须提供至少一个种子 hash`);
        return true;
      }

      let r;
      if (action === 'pause') {
        r = await qb.pauseTorrents(hashes);
      } else if (action === 'resume') {
        r = await qb.resumeTorrents(hashes);
      } else if (action === 'delete') {
        r = await qb.deleteTorrents(hashes, Boolean(body.deleteFiles));
      }
      if (r && r.ok === false) {
        throw makeHttpError(r.status || 502, scrubError(r.error || '队列控制失败', secretList, deps));
      }

      sendJson(res, 200, {
        ok: true,
        action,
        count: hashes.length,
        hashes,
        ...(action === 'delete' ? { deleteFiles: Boolean(body.deleteFiles) } : {}),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 7. POST /api/media-hub/mp/subscribe/delete — Cancel MP subscription
    // -------------------------------------------------------------------------
    if (subPath === '/mp/subscribe/delete') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const subscribeId = String(body.subscribeId ?? body.subscriptionId ?? body.id ?? '').trim();
      if (!subscribeId) {
        sendError(res, 400, '缺少 subscriptionId / id 参数');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      if (!cfg.mpUrl || !secrets.media_mp_token) {
        sendError(res, 400, 'MoviePilot 尚未配置完整');
        return true;
      }

      const delRes = await deps.deleteMpSubscription({
        baseUrl: cfg.mpUrl,
        tokenOrCreds: secrets.media_mp_token,
        subscribeId,
        fetchImpl: deps.fetchImpl,
      });
      if (delRes && delRes.ok === false) {
        throw makeHttpError(delRes.status || 502, scrubError(delRes.error || '取消订阅失败', secretList, deps));
      }

      sendJson(res, 200, { ok: true, deleted: true, subscriptionId: subscribeId });
      return true;
    }

    // -------------------------------------------------------------------------
    // 7b. DELETE /api/media-hub/mp/subscriptions/:id — Cancel MP subscription (REST)
    // -------------------------------------------------------------------------
    const mpSubDeleteMatch = subPath.match(/^\/mp\/subscriptions\/([^/]+)$/);
    if (mpSubDeleteMatch) {
      if (method !== 'DELETE') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const subscribeId = safeDecodeURIComponent(mpSubDeleteMatch[1]).trim();
      if (!subscribeId) {
        sendError(res, 400, '缺少 subscriptionId 参数');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      if (!cfg.mpUrl || !secrets.media_mp_token) {
        sendError(res, 400, 'MoviePilot 尚未配置完整');
        return true;
      }

      const delRes = await deps.deleteMpSubscription({
        baseUrl: cfg.mpUrl,
        tokenOrCreds: secrets.media_mp_token,
        subscribeId,
        fetchImpl: deps.fetchImpl,
      });
      if (delRes && delRes.ok === false) {
        throw makeHttpError(delRes.status || 502, scrubError(delRes.error || '取消订阅失败', secretList, deps));
      }

      sendJson(res, 200, { ok: true, deleted: true, subscriptionId: subscribeId });
      return true;
    }

    // -------------------------------------------------------------------------
    // 8. PUT /api/media-hub/config — Update non-sensitive plugin config
    // -------------------------------------------------------------------------
    if (subPath === '/config') {
      if (method !== 'PUT') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const current = readMediaHubConfig(pluginCtx);
      const nextConfig = { ...current };

      for (const [k, v] of Object.entries(body || {})) {
        if (!ALLOWED_CONFIG_KEYS.has(k)) continue;
        const valStr = String(v ?? '').trim();
        if (ALLOWED_URL_CONFIG_KEYS.has(k)) {
          if (!valStr) {
            nextConfig[k] = '';
          } else {
            const norm = deps.normalizeBaseUrl(valStr);
            if (!norm) {
              sendError(res, 400, `配置项 ${k} 的 URL 无效（必须为合法 http:// 或 https:// 地址）`);
              return true;
            }
            nextConfig[k] = norm;
          }
        } else if (k === 'webSearchProvider') {
          const prov = valStr.toLowerCase() || 'auto';
          if (!WEB_SEARCH_PROVIDERS.includes(prov)) {
            sendError(
              res,
              400,
              `无效的 webSearchProvider: ${prov}（允许：${WEB_SEARCH_PROVIDERS.join(', ')}）`
            );
            return true;
          }
          nextConfig.webSearchProvider = prov;
        } else if (k === 'qbUsername') {
          nextConfig.qbUsername = valStr || 'admin';
        }
      }

      await persistMediaHubConfig(ctx, pluginCtx, nextConfig);
      sendJson(res, 200, { ok: true, config: nextConfig });
      return true;
    }

    // -------------------------------------------------------------------------
    // 9. POST /api/media-hub/config/test — Live probe single or all 6 endpoints
    // -------------------------------------------------------------------------
    if (subPath === '/config/test') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const rawEp = String(body?.endpointId || body?.target || body?.endpoint || 'all').trim().toLowerCase();
      let endpoints;
      if (rawEp && rawEp !== 'all') {
        const canonical = normalizeEndpointId(rawEp);
        if (!canonical) {
          sendError(res, 400, `未知的端点标识: ${rawEp}`);
          return true;
        }
        endpoints = [canonical];
      }
      const result = await runEndpointsHealth(
        pluginCtx,
        { probeLive: true, endpoints },
        deps
      );
      const list = Array.isArray(result.endpoints) ? result.endpoints : [];
      sendJson(res, 200, {
        ...result,
        ok: true,
        endpoints: list,
        results: list,
        ...(endpoints && endpoints.length === 1 ? { endpoint: list[0] || null } : {}),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 10. POST /api/media-hub/vault-secret — Strictly whitelisted 6-key Vault write
    // -------------------------------------------------------------------------
    if (subPath === '/vault-secret') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const key = String(body?.secretKey || body?.key || '').trim().replace(/^vault:\/\//i, '');
      if (!VAULT_SECRET_KEY_SET.has(key)) {
        sendError(
          res,
          400,
          `不允许写入未在白名单内的 Vault 键名：${key || '(空)'}（仅允许：${[...VAULT_SECRET_KEY_SET].join(', ')}）`
        );
        return true;
      }

      const vaultStore = resolveVaultStore(ctx, pluginCtx);
      if (!vaultStore) {
        sendError(res, 503, '宿主密钥库（Vault）服务当前不可用');
        return true;
      }

      const meta = VAULT_SECRET_META[key];
      const clear = Boolean(body?.clear);
      const plaintext = typeof body?.value === 'string' ? body.value.trim() : '';

      if (clear) {
        if (typeof vaultStore.deleteSystemSecret === 'function') {
          vaultStore.deleteSystemSecret(key);
        } else if (typeof vaultStore.deleteSecret === 'function') {
          vaultStore.deleteSecret(key);
        } else {
          sendError(res, 501, '当前密钥库不支持删除密钥');
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          key,
          vaultRef: `vault://${key}`,
          bound: false,
          cleared: true,
        });
        return true;
      }

      if (!plaintext) {
        sendError(res, 400, '密钥值不能为空（若需清除请传入 clear: true）');
        return true;
      }

      if (typeof vaultStore.storeSystemSecret === 'function') {
        vaultStore.storeSystemSecret(key, plaintext, {
          label: body?.label || meta.label,
          category: meta.category,
          description: meta.description,
          source: 'plugin_media_hub',
        });
      } else if (typeof vaultStore.upsertSecret === 'function') {
        vaultStore.upsertSecret({
          keyName: key,
          value: plaintext,
          label: body?.label || meta.label,
          category: meta.category,
          description: meta.description,
          source: 'plugin_media_hub',
        });
      } else {
        sendError(res, 501, '当前密钥库不支持写入密钥');
        return true;
      }

      // NEVER echo plaintext back!
      sendJson(res, 200, {
        ok: true,
        key,
        vaultRef: `vault://${key}`,
        bound: true,
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 11. GET / POST /api/media-hub/chat/sessions — List / Create chat sessions
    // -------------------------------------------------------------------------
    if (subPath === '/chat/sessions') {
      if (!db) {
        sendError(res, 503, '影音中枢数据库当前不可用');
        return true;
      }
      if (method === 'GET') {
        let sessions = listChatSessions(db) || [];
        if (sessions.length === 0) {
          const created = createChatSession(db, { title: '默认影音会话' });
          sessions = created ? [created] : listChatSessions(db) || [];
        }
        sendJson(res, 200, { ok: true, sessions });
        return true;
      }
      if (method === 'POST') {
        let body = {};
        try {
          body = (await readJsonBody(req)) || {};
        } catch {
          body = {};
        }
        const title = String(body?.title || '').trim().slice(0, 80) || '新影音会话';
        const session = createChatSession(db, { title });
        sendJson(res, 201, { ok: true, session });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // 12. GET /api/media-hub/chat/sessions/:id/messages — Fetch session messages
    // -------------------------------------------------------------------------
    const sessionMessagesMatch = subPath.match(/^\/chat\/sessions\/([^/]+)\/messages$/);
    if (sessionMessagesMatch) {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      if (!db) {
        sendError(res, 503, '影音中枢数据库当前不可用');
        return true;
      }
      const sessionId = safeDecodeURIComponent(sessionMessagesMatch[1]).trim();
      const session = getChatSession(db, sessionId);
      if (!session) {
        sendError(res, 404, `会话不存在: ${sessionId}`);
        return true;
      }
      const rawMessages = listChatMessages(db, sessionId) || [];
      const messages = rawMessages.map((m) => {
        const blocks = Array.isArray(m?.blocks)
          ? m.blocks
          : Array.isArray(m?.uiBlocks)
            ? m.uiBlocks
            : [];
        return {
          ...m,
          blocks,
          uiBlocks: blocks,
          toolTrace: Array.isArray(m?.toolTrace) ? m.toolTrace : [],
          pendingConfirm: m?.pendingConfirm ?? null,
        };
      });
      sendJson(res, 200, { ok: true, session, messages });
      return true;
    }

    // -------------------------------------------------------------------------
    // 13. DELETE / PATCH /api/media-hub/chat/sessions/:id — Delete / Rename session
    // -------------------------------------------------------------------------
    const sessionItemMatch = subPath.match(/^\/chat\/sessions\/([^/]+)$/);
    if (sessionItemMatch) {
      if (!db) {
        sendError(res, 503, '影音中枢数据库当前不可用');
        return true;
      }
      const sessionId = safeDecodeURIComponent(sessionItemMatch[1]).trim();
      if (method === 'DELETE') {
        const existing = getChatSession(db, sessionId);
        if (!existing) {
          sendError(res, 404, `会话不存在: ${sessionId}`);
          return true;
        }
        const deleted = deleteChatSession(db, sessionId);
        sendJson(res, 200, { ok: true, deleted: Boolean(deleted), id: sessionId });
        return true;
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const title = String(body?.title || '').trim().slice(0, 80);
        if (!title) {
          sendError(res, 400, '会话标题不能为空');
          return true;
        }
        const updated = updateChatSession(db, sessionId, { title });
        if (!updated) {
          sendError(res, 404, `会话不存在: ${sessionId}`);
          return true;
        }
        sendJson(res, 200, { ok: true, session: updated });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // 14. POST /api/media-hub/chat/send — SSE / Sync dedicated media AI chat turn
    // -------------------------------------------------------------------------
    if (subPath === '/chat/send') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const message = String(body?.message || body?.content || '').trim();
      if (!message) {
        sendError(res, 400, '消息内容不能为空');
        return true;
      }
      const sessionId = String(body?.sessionId || '').trim();
      const providerId = String(body?.providerId || '').trim();
      const modelId = String(body?.modelId || body?.model || '').trim();
      const acceptHeader = String(req?.headers?.accept || '').toLowerCase();
      const wantsSse =
        body?.stream === false
          ? false
          : acceptHeader.includes('text/event-stream') || body?.stream !== false;

      if (!wantsSse) {
        const turnResult = await runMediaChatTurn({
          sessionId,
          message,
          providerId,
          modelId,
          pluginCtx,
          ctx,
          deps,
          stream: false,
        });
        sendJson(res, 200, {
          ok: true,
          session: turnResult.session,
          userMessage: turnResult.userMessage,
          assistantMessage: turnResult.assistantMessage,
          modelUsed: turnResult.modelUsed,
          model: turnResult.model,
        });
        return true;
      }

      // Standard SSE streaming response
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const writeSse = (eventName, payload) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
        } catch {
          // client disconnected
        }
      };

      const ac = new AbortController();
      const onClose = () => {
        if (res.writableEnded) return;
        try {
          ac.abort();
        } catch {
          // ignore
        }
      };
      res?.on?.('close', onClose);

      try {
        await runMediaChatTurn({
          sessionId,
          message,
          providerId,
          modelId,
          pluginCtx,
          ctx,
          deps,
          stream: true,
          signal: ac.signal,
          onEvent: (eventName, payload) => writeSse(eventName, payload),
        });
      } catch (err) {
        if (!ac.signal.aborted) {
          writeSse('error', {
            ok: false,
            error: scrubError(err, secretList, deps),
            ...(err?.code ? { code: err.code } : {}),
          });
        }
      } finally {
        res?.off?.('close', onClose);
        if (!res.writableEnded) {
          res.end();
        }
      }
      return true;
    }

    // -------------------------------------------------------------------------
    // 15. POST /api/media-hub/chat/confirm — Approve / Reject pending write action
    // -------------------------------------------------------------------------
    if (subPath === '/chat/confirm') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const sessionId = String(body?.sessionId || '').trim();
      const messageId = String(body?.messageId || '').trim();
      const decision = String(body?.decision || 'approve').trim().toLowerCase();

      const confirmRes = await executeConfirmedMediaAction({
        sessionId,
        messageId,
        decision,
        pluginCtx,
        deps,
      });

      sendJson(res, 200, {
        ok: confirmRes.ok !== false,
        decision: confirmRes.decision,
        ...(confirmRes.cancelled ? { cancelled: true } : {}),
        ...(confirmRes.error ? { error: confirmRes.error } : {}),
        result: confirmRes.result,
        receiptMessage: confirmRes.receiptMessage,
      });
      return true;
    }

    sendError(res, 404, `Media Hub endpoint not found: ${method} ${pathname}`);
    return true;
  } catch (err) {
    const status = Number(err?.statusCode) || 500;
    const message = scrubError(err, secretList, deps);
    sendJson(res, status, {
      ok: false,
      error: message,
      ...(err?.code ? { code: err.code } : {}),
    });
    return true;
  }
}
