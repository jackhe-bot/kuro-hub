/**
 * Media Hub (影音中枢) — Orthogonal In-Process MCP Tools & Shared Orchestration Helpers.
 *
 * Security & Architecture Invariants:
 *   1. ZERO plaintext secrets (Vault keys, API tokens, passwords) or PT Passkeys ever leave the server.
 *   2. `mp_torrents_search` caches `rawItems` in `short_ttl_cache` (15 min) and returns ONLY
 *      opaque `cacheSessionId` + `resultRef` (`mp_res_1`...) with sanitized metadata.
 *   3. `inventory_check` executes all configured endpoints concurrently via `Promise.allSettled`,
 *      enforces per-endpoint timeout (default 3.5s) and SQLite circuit breaker (`isCircuitOpen`),
 *      so a single offline/slow endpoint never blocks or degrades the remaining sources.
 *   4. Write operations (`mp_subscribe_manage` add/delete, `download_dispatch`, `qb_queue_control`
 *      pause/resume/delete) strictly enforce `assertWriteRole(callCtx)` to block read-only roles
 *      such as `researcher`.
 *   5. All JSON Schemas are strictly valid (NO empty string `""` in any `enum` array) and all
 *      tool responses stay compact (< 2.5 KB) to conserve agent context tokens.
 */

import crypto from 'node:crypto';
import {
  ensureMediaHubSchema,
  getEndpointHealth,
  getShortCache,
  isCircuitOpen,
  listEndpointHealth,
  recordEndpointFailure,
  recordEndpointSuccess,
  setShortCache,
  upsertWatchTask,
} from './store.mjs';
import { signPosterUrl, signWebImageUrl } from './poster-proxy.mjs';
import { normalizeBaseUrl, redactSecretText } from './adapters/http-client.mjs';
import { discoverMedia, getTmdbMediaDetail, probeTmdb } from './adapters/tmdb-douban.mjs';
import { probeWebSearch, searchMediaWeb } from './adapters/web-search.mjs';
import {
  addMpSubscription,
  deleteMpSubscription,
  detectMpEndpoint,
  dispatchMpDownload,
  listMpSubscriptions,
  listMpTransferHistory,
  searchMpMediaHistory,
  searchMpTorrents,
} from './adapters/moviepilot.mjs';
import { createQbClient } from './adapters/qbittorrent.mjs';
import {
  getEmbyItemDetail,
  listEmbyLibraryItems,
  listEmbyRecent,
  listEmbyVirtualFolders,
  probeEmby,
  searchEmbyItems,
} from './adapters/emby.mjs';
import { probeOpenList, searchOpenList } from './adapters/openlist.mjs';

export const MEDIA_HUB_DEFAULT_CONFIG = Object.freeze({
  mpUrl: '',
  qbUrl: '',
  qbUsername: 'admin',
  embyUrl: '',
  embyPublicUrl: '',
  fnosMediaUrl: '',
  openlistUrl: '',
  openlistPublicUrl: '',
  webSearchProvider: 'auto',
  searxngUrl: '',
  webSearchCustomUrl: '',
});

export const WEB_SEARCH_PROVIDERS = Object.freeze([
  'auto',
  'l0_only',
  'searxng',
  'tavily',
  'brave',
  'custom',
]);

export const VAULT_SECRET_SPECS = Object.freeze([
  {
    key: 'tmdb_api',
    label: 'TMDB API Key / Read Token',
    category: 'api_key',
    endpoint: 'tmdb',
    description: '用于 TMDB 影视检索与元数据补全（支持 v3 API Key 或 v4 Bearer Token）。',
  },
  {
    key: 'media_mp_token',
    label: 'MoviePilot API Token',
    category: 'token',
    endpoint: 'mp',
    description: 'MoviePilot V1/V2 认证令牌（API Token / Bearer Token 或 username:password）。',
  },
  {
    key: 'media_qb_password',
    label: 'qBittorrent 密码（局域网免密可选）',
    category: 'password',
    endpoint: 'qb',
    description: 'qBittorrent WebUI 登录密码（配合 qbUsername 使用；若 qB 已开启局域网子网免密白名单则可留空）。',
  },
  {
    key: 'media_emby_api_key',
    label: 'Emby API Key',
    category: 'api_key',
    endpoint: 'emby',
    description: 'Emby Server 后台生成的 API Key，用于媒体库查重与近期入库查询。',
  },
  {
    key: 'media_openlist_token',
    label: 'OpenList / AList Token',
    category: 'token',
    endpoint: 'openlist',
    description: 'OpenList / AList 网盘挂载服务访问令牌。',
  },
  {
    key: 'media_websearch_api_key',
    label: 'Web Search API Key',
    category: 'api_key',
    endpoint: 'websearch',
    description: 'L1 网页搜索扩展（Tavily / Brave / Custom）API Key；L0 默认免密开箱即用。',
  },
]);

export const VAULT_SECRET_KEY_SET = new Set(VAULT_SECRET_SPECS.map((s) => s.key));
export const VAULT_SECRET_META = Object.fromEntries(VAULT_SECRET_SPECS.map((s) => [s.key, s]));

const ENDPOINT_ENUM = ['tmdb', 'websearch', 'moviepilot', 'qbittorrent', 'emby', 'openlist'];
const ENDPOINT_SHORT_ID = Object.freeze({
  moviepilot: 'mp',
  mp: 'mp',
  qbittorrent: 'qb',
  qb: 'qb',
  emby: 'emby',
  openlist: 'openlist',
  tmdb: 'tmdb',
  websearch: 'websearch',
});
const ENDPOINT_CANONICAL_ID = Object.freeze({
  mp: 'moviepilot',
  moviepilot: 'moviepilot',
  qb: 'qbittorrent',
  qbittorrent: 'qbittorrent',
  emby: 'emby',
  openlist: 'openlist',
  tmdb: 'tmdb',
  websearch: 'websearch',
});

const MEDIA_TYPE_ENUM = ['all', 'movie', 'tv'];
const STRICT_MEDIA_TYPE_ENUM = ['movie', 'tv'];
const WEB_CATEGORY_ENUM = ['general', 'news', 'reviews', 'subtitles', 'release'];
const MP_SUB_ACTION_ENUM = ['list', 'add', 'delete'];
const DISPATCH_MODE_ENUM = ['mp_result', 'raw_magnet_to_qb'];
const QB_ACTION_ENUM = ['list', 'pause', 'resume', 'delete'];
const QB_FILTER_ENUM = ['all', 'downloading', 'seeding', 'stalled', 'paused', 'error'];

const ALLOWED_WRITE_ROLES = new Set(['chief', 'operator', 'guardian', 'admin']);
const INVENTORY_CACHE_TTL_MS = 90_000;
const DISCOVER_CACHE_TTL_MS = 90_000;
const MP_SEARCH_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_SOURCE_TIMEOUT_MS = 3500;
const MAX_TOOL_RESULT_BYTES = 2450;

// Process-local fallback cache ONLY when pluginDb is absent (e.g. minimal mock tests)
const memorySearchCache = new Map();

export function normalizeEndpointId(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return ENDPOINT_CANONICAL_ID[s] || '';
}

export function toShortEndpointId(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return ENDPOINT_SHORT_ID[s] || s;
}

export function makeHttpError(statusCode, message, code = '', extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  if (extra && typeof extra === 'object') err.extra = extra;
  return err;
}

export function resolveRoleId(callCtx = {}) {
  return String(callCtx?.roleId || callCtx?.actorRole || 'chief').trim().toLowerCase() || 'chief';
}

export function assertWriteRole(callCtx = {}, actionLabel = '执行写操作') {
  const role = resolveRoleId(callCtx);
  if (!ALLOWED_WRITE_ROLES.has(role)) {
    throw makeHttpError(
      403,
      `权限拒绝：当前角色「${role}」无权${actionLabel}（仅 chief / operator / guardian 允许写操作）。`,
      'MEDIA_WRITE_FORBIDDEN',
      { roleId: role }
    );
  }
  return role;
}

export function getPluginDbSafe(pluginCtx) {
  if (!pluginCtx) return null;
  try {
    if (pluginCtx.pluginDb) {
      ensureMediaHubSchema(pluginCtx.pluginDb);
      return pluginCtx.pluginDb;
    }
    if (typeof pluginCtx.getPluginDb === 'function') {
      const db = pluginCtx.getPluginDb();
      if (db) {
        ensureMediaHubSchema(db);
        return db;
      }
    }
  } catch {
    // plugin DB may be absent in lightweight tests
  }
  return null;
}

export function readMediaHubConfig(pluginCtx = {}) {
  let raw = {};
  if (typeof pluginCtx?.getConfig === 'function') {
    try {
      const fromFn = pluginCtx.getConfig();
      if (fromFn && typeof fromFn === 'object') raw = { ...raw, ...fromFn };
    } catch {
      // ignore
    }
  }
  if (pluginCtx?.config && typeof pluginCtx.config === 'object') {
    raw = { ...pluginCtx.config, ...raw };
  }
  if (typeof pluginCtx?.storage?.getKv === 'function') {
    try {
      const kv = pluginCtx.storage.getKv('plugin_config', null);
      if (kv && typeof kv === 'object') {
        raw = { ...kv, ...raw };
      }
    } catch {
      // ignore
    }
  }

  const merged = { ...MEDIA_HUB_DEFAULT_CONFIG };
  for (const key of Object.keys(MEDIA_HUB_DEFAULT_CONFIG)) {
    if (raw[key] !== undefined && raw[key] !== null) {
      merged[key] = String(raw[key]).trim();
    }
  }
  if (!merged.qbUsername) merged.qbUsername = 'admin';
  if (!WEB_SEARCH_PROVIDERS.includes(merged.webSearchProvider)) {
    merged.webSearchProvider = 'auto';
  }
  return merged;
}

export function resolveMediaSecret(pluginCtx = {}, keyName = '') {
  const cleanKey = String(keyName || '').trim();
  if (!cleanKey) return '';
  const ref = cleanKey.startsWith('vault://') ? cleanKey : `vault://${cleanKey}`;
  const candidates = [
    () => (typeof pluginCtx?.resolveSecret === 'function' ? pluginCtx.resolveSecret(ref) : ''),
    () => (typeof pluginCtx?.vault?.resolveSecretRef === 'function' ? pluginCtx.vault.resolveSecretRef(ref) : ''),
    () =>
      typeof pluginCtx?.hostServices?.vault?.resolveSecretRef === 'function'
        ? pluginCtx.hostServices.vault.resolveSecretRef(ref)
        : '',
  ];
  for (const fn of candidates) {
    try {
      const val = String(fn() ?? '').trim();
      if (val && !val.startsWith('vault://')) {
        return val;
      }
    } catch {
      // try next resolver
    }
  }
  return '';
}

export function resolveAllMediaSecrets(pluginCtx = {}) {
  const out = {};
  for (const spec of VAULT_SECRET_SPECS) {
    out[spec.key] = resolveMediaSecret(pluginCtx, spec.key);
  }
  return out;
}

export function getVaultBindingStatus(pluginCtx = {}) {
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const bindings = {};
  const list = VAULT_SECRET_SPECS.map((spec) => {
    const bound = Boolean(secrets[spec.key]);
    bindings[spec.key] = bound;
    return {
      key: spec.key,
      vaultRef: `vault://${spec.key}`,
      label: spec.label,
      category: spec.category,
      endpoint: spec.endpoint,
      description: spec.description,
      bound,
    };
  });
  return { bindings, list };
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec) {
  const n = Number(bytesPerSec);
  if (!Number.isFinite(n) || n <= 0) return '0 B/s';
  return `${formatBytes(n)}/s`;
}

export function bytesPerSecToMbps(bytesPerSec) {
  const n = Number(bytesPerSec);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Number((n / (1024 * 1024)).toFixed(2));
}

export function sanitizeMediaPath(rawPath = '') {
  let s = String(rawPath || '').trim();
  if (!s) return '';
  s = redactSecretText(s);
  s = s.replace(/\?[^#\s]*$/g, '');
  s = s.replace(/([?&](?:sign|token|passkey|authkey|apikey|api_key|secret|key)=)[^&#\s"'<>]+/gi, '');
  s = s.replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@');
  return s.trim();
}

export function classifyStorageMedium({
  path = '',
  mediaSourcePath = '',
  destStorage = '',
  savePath = '',
} = {}) {
  const cleanPath = String(path || '');
  const combined = [cleanPath, mediaSourcePath, destStorage, savePath]
    .filter(Boolean)
    .join(' ');
  const destNorm = String(destStorage || '').trim().toLowerCase();

  if (
    /\/115\b|115影视|115网盘/i.test(combined) ||
    (/\.strm$/i.test(cleanPath) && /115/i.test(combined))
  ) {
    return { medium: '115 网盘', mediumKey: '115' };
  }
  if (/\/media\/媒体库|\/vol\d+|\/fnos/i.test(combined) || destNorm === 'local') {
    return { medium: '飞牛 NAS 本地', mediumKey: 'fnos_local' };
  }
  if (/:5244\/d\//i.test(combined) || destNorm === 'openlist' || destNorm === 'alist') {
    return { medium: 'OpenList 挂载', mediumKey: 'openlist' };
  }
  return { medium: 'NAS 本地盘', mediumKey: 'fnos_local' };
}

function encodeOpenListPathSegments(rawPath = '') {
  const clean = sanitizeMediaPath(rawPath).replace(/\\/g, '/');
  if (!clean) return '';
  const parts = clean
    .split('/')
    .filter((seg) => seg !== '' && seg !== '.' && seg !== '..')
    .map((seg) => {
      let decoded = seg;
      try {
        decoded = decodeURIComponent(seg);
      } catch {
        decoded = seg;
      }
      return encodeURIComponent(decoded);
    });
  return parts.length > 0 ? `/${parts.join('/')}` : '';
}

/**
 * Build a clean OpenList Web UI watch/browse URL for 115 Cloud / OpenList items.
 * NEVER includes `?sign=` or token query parameters.
 */
export function buildOpenListWatchUrl({
  openlistBaseUrl = '',
  path = '',
  mediaSourcePath = '',
  openlistPath = '',
} = {}) {
  const base = normalizeBaseUrl(openlistBaseUrl);
  if (!base) return '';

  // 1. Direct OpenList `/d/...` URL in Emby MediaSources[].Path (exact real file on OpenList)
  const rawMs = String(mediaSourcePath || '').trim();
  if (/^https?:\/\//i.test(rawMs)) {
    try {
      const parsed = new URL(rawMs);
      const p = parsed.pathname || '';
      const dIdx = p.indexOf('/d/');
      if (dIdx >= 0) {
        const afterD = p.slice(dIdx + 2); // keeps leading '/'
        const encoded = encodeOpenListPathSegments(afterD);
        if (encoded) return `${base}${encoded}`;
      }
    } catch {
      // fall through
    }
  }

  // 2. Explicit OpenList search hit path
  const rawOl = sanitizeMediaPath(openlistPath);
  if (rawOl) {
    const encoded = encodeOpenListPathSegments(rawOl);
    if (encoded) return `${base}${encoded}`;
  }

  // 3. Emby `/media/115/...` mount path -> `/115影视/...`
  const cleanPath = sanitizeMediaPath(path).replace(/\\/g, '/');
  if (!cleanPath) return '';

  const media115Match = cleanPath.match(/^\/media\/115(\/.*)$/i);
  if (media115Match && media115Match[1]) {
    let rel = media115Match[1];
    // `.strm` files live in Emby's STRM tree, not on 115 itself -> link to containing folder on OpenList
    if (/\.strm$/i.test(rel)) {
      const lastSlash = rel.lastIndexOf('/');
      rel = lastSlash > 0 ? rel.slice(0, lastSlash) : '';
    }
    const encoded = encodeOpenListPathSegments(`/115影视${rel}`);
    if (encoded) return `${base}${encoded}`;
  }

  if (/^\/115(?:影视|网盘)(?:\/|$)/i.test(cleanPath)) {
    let rel = cleanPath;
    if (/\.strm$/i.test(rel)) {
      const lastSlash = rel.lastIndexOf('/');
      rel = lastSlash > 0 ? rel.slice(0, lastSlash) : rel;
    }
    const encoded = encodeOpenListPathSegments(rel);
    if (encoded) return `${base}${encoded}`;
  }

  return '';
}

export function extractQualitySpecsFromText(text = '', existingSpecs = []) {
  const out = [];
  const pushUnique = (val) => {
    const clean = String(val || '').trim();
    if (clean && !out.includes(clean)) out.push(clean);
  };
  for (const sp of Array.isArray(existingSpecs) ? existingSpecs : []) {
    pushUnique(sp);
  }
  const s = String(text || '');
  if (!s) return out;

  const hasRes = out.some((x) => /^(?:4K|2160p|1080p|720p)$/i.test(x));
  if (!hasRes) {
    if (/(?:\b|[_.\-\s[])(?:2160p|4k|uhd)(?:\b|[_.\-\s\]])/i.test(s)) pushUnique('4K');
    else if (/(?:\b|[_.\-\s[])1080[pi](?:\b|[_.\-\s\]])/i.test(s)) pushUnique('1080p');
    else if (/(?:\b|[_.\-\s[])720p(?:\b|[_.\-\s\]])/i.test(s)) pushUnique('720p');
  }
  if (/\bremux\b/i.test(s)) pushUnique('REMUX');
  if (/\b(?:dovi|dolby[\s.-]*vision|dv)\b|杜比视界/i.test(s)) pushUnique('DoVi');
  if (/\bhdr10\+/i.test(s)) pushUnique('HDR10+');
  else if (/\bhdr10\b/i.test(s)) pushUnique('HDR10');
  else if (/\bhdr\b/i.test(s) && !out.some((x) => /hdr/i.test(x))) pushUnique('HDR');

  if (/\batmos\b|全景声/i.test(s)) {
    if (!out.some((x) => /atmos/i.test(x))) {
      pushUnique(/\btruehd\b/i.test(s) ? 'TrueHD Atmos' : 'Atmos');
    }
  } else if (/\btruehd\b/i.test(s) && !out.some((x) => /truehd/i.test(x))) {
    pushUnique('TrueHD');
  } else if (/\bdts-?hd[\s.-]*ma\b/i.test(s)) {
    pushUnique('DTS-HD MA');
  }

  if (/中字|简繁|简体|繁体|中英|双语|\bchs\b|\bcht\b/i.test(s)) pushUnique('中字');
  return out.slice(0, 6);
}

export function signImagePosterUrl(rawImage = '', baseDir = '', size = 'w500') {
  const raw = String(rawImage || '').trim();
  if (!raw) return '';
  if (raw.startsWith('/api/media-hub/poster?')) return raw;

  try {
    // Full TMDB URL: https://image.tmdb.org/t/p/original/abc.jpg or .../w500/abc.jpg
    const tmdbUrlMatch = raw.match(/image\.tmdb\.org\/t\/p\/(?:w\d+|original)\/([A-Za-z0-9._-]+)/i);
    if (tmdbUrlMatch && tmdbUrlMatch[1]) {
      return signPosterUrl({
        baseDir,
        sourceKind: 'tmdb',
        target: `${size}/${tmdbUrlMatch[1]}`,
      });
    }

    // Relative TMDB poster_path: /abc123.jpg
    const tmdbRelMatch = raw.match(/^\/?([A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp))$/i);
    if (tmdbRelMatch && tmdbRelMatch[1]) {
      return signPosterUrl({
        baseDir,
        sourceKind: 'tmdb',
        target: `${size}/${tmdbRelMatch[1]}`,
      });
    }

    // Douban image URL
    if (/^https?:\/\/img[1-9]\.doubanio\.com\//i.test(raw)) {
      const parsed = new URL(raw);
      const target = `${parsed.hostname}${parsed.pathname}`;
      if (/^img([1-9])\.doubanio\.com\/[A-Za-z0-9/_.-]+$/.test(target)) {
        return signPosterUrl({
          baseDir,
          sourceKind: 'douban',
          target,
        });
      }
    }
  } catch {
    return '';
  }
  return '';
}

export function createDefaultMediaDeps(overrides = {}) {
  return {
    discoverMedia,
    getTmdbMediaDetail,
    probeTmdb,
    searchMediaWeb,
    probeWebSearch,
    detectMpEndpoint,
    searchMpTorrents,
    listMpSubscriptions,
    addMpSubscription,
    deleteMpSubscription,
    dispatchMpDownload,
    listMpTransferHistory,
    searchMpMediaHistory,
    createQbClient,
    probeEmby,
    searchEmbyItems,
    listEmbyRecent,
    listEmbyVirtualFolders,
    listEmbyLibraryItems,
    getEmbyItemDetail,
    probeOpenList,
    searchOpenList,
    signPosterUrl,
    signWebImageUrl,
    normalizeBaseUrl,
    redactSecretText,
    sourceTimeoutMs: DEFAULT_SOURCE_TIMEOUT_MS,
    ...overrides,
  };
}

function scrubText(text, secrets = [], deps = {}) {
  const raw = String(text ?? '');
  if (!raw) return '';
  const nonEmpty = Array.isArray(secrets) ? secrets.filter((s) => typeof s === 'string' && s.length >= 4) : [];
  let cleaned = raw;
  try {
    if (typeof deps.redactSecretText === 'function') {
      cleaned = deps.redactSecretText(cleaned);
    }
  } catch {
    // fallback scrub below
  }
  for (const s of nonEmpty) {
    if (cleaned.includes(s)) {
      cleaned = cleaned.replaceAll(s, '[REDACTED]');
    }
  }
  cleaned = cleaned
    .replace(/([?&](?:passkey|authkey|torrent_pass|apikey|api_key|token|sign|secret|key)=)[^&#\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@');
  return cleaned;
}

function readCacheUnwrapped(db, key) {
  if (!db) {
    const entry = memorySearchCache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      memorySearchCache.delete(key);
      return null;
    }
    return entry.value;
  }
  try {
    return getShortCache(db, key);
  } catch {
    return null;
  }
}

function writeCacheWrapped(db, key, category, value, ttlMs) {
  const safeTtlMs = Math.max(1000, Number(ttlMs) || 60_000);
  if (!db) {
    memorySearchCache.set(key, {
      value,
      expiresAt: Date.now() + safeTtlMs,
    });
    return;
  }
  try {
    setShortCache(db, key, category, value, safeTtlMs);
  } catch {
    memorySearchCache.set(key, {
      value,
      expiresAt: Date.now() + safeTtlMs,
    });
  }
}

function withTimeout(promiseFactory, timeoutMs, label = 'endpoint') {
  const safeMs = Math.max(50, Math.min(30_000, Number(timeoutMs) || DEFAULT_SOURCE_TIMEOUT_MS));
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} 请求超时 (${safeMs}ms)`);
      err.code = 'ENDPOINT_TIMEOUT';
      err.statusCode = 504;
      reject(err);
    }, safeMs);
    timer.unref?.();
  });

  return Promise.race([
    Promise.resolve().then(() => promiseFactory()),
    timeoutPromise,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function safeRecordSuccess(db, endpointId, { latencyMs = 0, protocolVersion = '' } = {}) {
  if (!db) return;
  try {
    recordEndpointSuccess(db, endpointId, { latencyMs, protocolVersion });
  } catch {
    // ignore health ledger write error
  }
}

function safeRecordFailure(db, endpointId, err, latencyMs = 0, secrets = [], deps = {}) {
  if (!db) return;
  try {
    const safeMsg = scrubText(err?.message || String(err || 'unknown error'), secrets, deps).slice(0, 240);
    recordEndpointFailure(db, endpointId, { error: safeMsg, latencyMs });
  } catch {
    // ignore health ledger write error
  }
}

function safeIsCircuitOpen(db, endpointId) {
  if (!db) return false;
  try {
    const res = isCircuitOpen(db, endpointId);
    if (typeof res === 'boolean') return res;
    return Boolean(res?.open);
  } catch {
    return false;
  }
}

function mapWebSearchProvider(provider) {
  const p = String(provider || 'auto').trim().toLowerCase();
  if (p === 'l0_only') return 'l0';
  return p || 'auto';
}

function mapWebCategoryToIntent(category) {
  const c = String(category || 'general').trim().toLowerCase();
  if (c === 'reviews') return 'review';
  if (c === 'subtitles') return 'subtitle';
  if (c === 'release') return 'release';
  if (c === 'news') return 'news';
  return 'general';
}

function normalizeTorrentSpecs(raw = {}) {
  if (Array.isArray(raw.specs) && raw.specs.length > 0) {
    return raw.specs.map((s) => String(s || '').trim()).filter(Boolean).join(' · ').slice(0, 96);
  }
  const t = raw.torrent_info || raw;
  const m = raw.meta_info || {};
  const parts = [];
  for (const item of [
    raw.specs,
    t.resolution || m.resource_pix,
    t.video_encode || m.video_encode || t.codec,
    t.audio_encode || m.audio_encode,
    t.hdr || m.effect,
    t.resource_type || m.resource_type,
    t.resource_team || m.resource_team,
  ]) {
    if (!item) continue;
    const str = Array.isArray(item) ? item.filter(Boolean).join(' ') : String(item).trim();
    if (str && !parts.includes(str)) parts.push(str);
  }
  return parts.join(' · ').slice(0, 96);
}

function normalizeFreeTag(raw = {}) {
  if (typeof raw.freeTag === 'string' && raw.freeTag.trim()) return raw.freeTag.trim().slice(0, 24);
  const t = raw.torrent_info || raw;
  if (typeof t.volume_factor === 'string' && t.volume_factor.trim()) return t.volume_factor.trim().slice(0, 24);
  const dl = Number(t.downloadvolumefactor);
  const ul = Number(t.uploadvolumefactor);
  if (Number.isFinite(dl) && dl === 0 && Number.isFinite(ul) && ul >= 2) return '2XFREE';
  if (Number.isFinite(dl) && dl === 0) return 'FREE';
  if (Number.isFinite(dl) && dl > 0 && dl <= 0.5) return `${Math.round(dl * 100)}%`;
  return '';
}

function computeSizeGb(raw = {}) {
  if (Number.isFinite(Number(raw.sizeGb))) {
    return Number(Number(raw.sizeGb).toFixed(2));
  }
  const t = raw.torrent_info || raw;
  const bytes = Number(t.size ?? t.sizeBytes ?? 0);
  if (Number.isFinite(bytes) && bytes > 0) {
    return Number((bytes / (1024 ** 3)).toFixed(2));
  }
  return 0;
}

function sanitizeMpTorrentForLlm(cleanOrRaw, idx, secrets, deps) {
  const t = cleanOrRaw?.torrent_info || cleanOrRaw || {};
  const titleRaw = cleanOrRaw?.title || t?.title || t?.name || `候选资源 #${idx + 1}`;
  const siteRaw = cleanOrRaw?.siteName || t?.site_name || t?.site || 'PT';
  return {
    resultRef: `mp_res_${idx + 1}`,
    siteName: scrubText(siteRaw, secrets, deps).slice(0, 32),
    title: scrubText(titleRaw, secrets, deps).slice(0, 140),
    sizeGb: computeSizeGb(cleanOrRaw),
    seeders: Math.max(0, Math.floor(Number(cleanOrRaw?.seeders ?? t?.seeders ?? 0) || 0)),
    leechers: Math.max(0, Math.floor(Number(cleanOrRaw?.leechers ?? t?.peers ?? t?.leechers ?? 0) || 0)),
    freeTag: normalizeFreeTag(cleanOrRaw),
    specs: scrubText(normalizeTorrentSpecs(cleanOrRaw), secrets, deps),
  };
}

function enforceCompactPayload(payload, maxBytes = MAX_TOOL_RESULT_BYTES) {
  let serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) {
    return payload;
  }
  const copy = { ...payload };
  const arrayKeys = ['items', 'results', 'subscriptions', 'torrents', 'endpoints', 'images', 'videos'];
  for (const key of arrayKeys) {
    if (Array.isArray(copy[key]) && copy[key].length > 1) {
      while (copy[key].length > 1 && Buffer.byteLength(JSON.stringify(copy), 'utf8') > maxBytes) {
        copy[key] = copy[key].slice(0, copy[key].length - 1);
        copy.truncated = true;
      }
    }
  }
  serialized = JSON.stringify(copy);
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes && copy.matches && typeof copy.matches === 'object') {
    const trimmedMatches = {};
    for (const [k, v] of Object.entries(copy.matches)) {
      trimmedMatches[k] = Array.isArray(v) ? v.slice(0, 2) : v;
    }
    copy.matches = trimmedMatches;
    copy.truncated = true;
  }
  return copy;
}

function extractList(res, fallbackKeys = ['items', 'results', 'data', 'list', 'torrents', 'subscriptions']) {
  if (Array.isArray(res)) return res;
  if (!res || typeof res !== 'object') return [];
  for (const k of fallbackKeys) {
    if (Array.isArray(res[k])) return res[k];
  }
  return [];
}

function matchKeyword(text, needle) {
  const n = String(needle || '').trim().toLowerCase();
  if (!n) return true;
  return String(text || '').toLowerCase().includes(n);
}

/**
 * Shared full-house inventory check (used by MCP `media__inventory_check` & REST `GET /api/media-hub/inventory`).
 */
export async function runInventoryCheck(pluginCtx, params = {}, rawDeps = {}) {
  const deps = createDefaultMediaDeps(rawDeps);
  const db = getPluginDbSafe(pluginCtx);
  const cfg = readMediaHubConfig(pluginCtx);
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const secretList = Object.values(secrets).filter(Boolean);
  const baseDir = String(pluginCtx?.storage?.baseDir || '').trim();

  const query = String(params.query || params.q || '').trim();
  const tmdbId =
    params.tmdbId !== undefined && params.tmdbId !== null && String(params.tmdbId).trim() !== ''
      ? String(params.tmdbId).trim()
      : '';
  const includeOpenList = params.includeOpenList !== false;
  const bypassCache = Boolean(params.bypassCache);
  const timeoutMs = Number(deps.sourceTimeoutMs) || DEFAULT_SOURCE_TIMEOUT_MS;

  if (!query && !tmdbId) {
    throw makeHttpError(400, '请至少提供 query（片名关键词）或 tmdbId', 'MISSING_INVENTORY_QUERY');
  }

  const cacheKey = `inventory:${query.toLowerCase()}:${tmdbId}:${includeOpenList ? '1' : '0'}`;
  if (!bypassCache) {
    const cached = readCacheUnwrapped(db, cacheKey);
    if (cached && typeof cached === 'object') {
      return { ...cached, cached: true };
    }
  }

  const sourcesStatus = {};
  const matches = {
    emby: [],
    mpSubscriptions: [],
    mpHistory: [],
    qbQueue: [],
    openlist: [],
  };

  const tasks = [];

  // 1. Emby
  if (!cfg.embyUrl || !secrets.media_emby_api_key) {
    sourcesStatus.emby = {
      status: 'unconfigured',
      missingVaultKeys: !secrets.media_emby_api_key ? ['vault://media_emby_api_key'] : [],
    };
  } else if (safeIsCircuitOpen(db, 'emby')) {
    sourcesStatus.emby = { status: 'circuit_open', skipped: true };
  } else {
    tasks.push({
      key: 'emby',
      run: async () => {
        const started = Date.now();
        const res = await withTimeout(
          () =>
            deps.searchEmbyItems({
              baseUrl: cfg.embyUrl,
              apiKey: secrets.media_emby_api_key,
              query,
              tmdbId,
              limit: 6,
              baseDir,
              fetchImpl: deps.fetchImpl,
            }),
          timeoutMs,
          'Emby'
        );
        if (res && res.ok === false) {
          throw new Error(res.error || 'Emby 检索失败');
        }
        const items = extractList(res).slice(0, 5).map((it) => {
          const cleanPath = sanitizeMediaPath(it.path || '');
          const cleanMediaPath = sanitizeMediaPath(it.mediaSourcePath || '');
          const cls = cleanPath || cleanMediaPath
            ? classifyStorageMedium({ path: cleanPath, mediaSourcePath: cleanMediaPath })
            : null;
          return {
            id: String(it.id || it.Id || ''),
            title: scrubText(it.title || it.name || it.Name || '', secretList, deps).slice(0, 80),
            mediaType: String(it.mediaType || it.type || it.Type || ''),
            year: it.year || it.ProductionYear || '',
            tmdbId: String(it.tmdbId || it.ProviderIds?.Tmdb || ''),
            specs: Array.isArray(it.specs) ? it.specs : [],
            sizeGb: Number(it.sizeGb || 0),
            posterUrl: String(it.posterUrl || ''),
            ...(cls ? { storageMedium: cls.medium, mediumKey: cls.mediumKey } : {}),
            ...(cleanPath ? { path: cleanPath.slice(0, 120) } : {}),
          };
        });
        matches.emby = items;
        const latencyMs = Date.now() - started;
        safeRecordSuccess(db, 'emby', { latencyMs });
        sourcesStatus.emby = { status: 'ok', count: items.length, latencyMs };
      },
    });
  }

  // 2. MoviePilot (subscriptions + transfer history)
  if (!cfg.mpUrl || !secrets.media_mp_token) {
    sourcesStatus.moviepilot = {
      status: 'unconfigured',
      missingVaultKeys: !secrets.media_mp_token ? ['vault://media_mp_token'] : [],
    };
  } else if (safeIsCircuitOpen(db, 'moviepilot')) {
    sourcesStatus.moviepilot = { status: 'circuit_open', skipped: true };
  } else {
    tasks.push({
      key: 'moviepilot',
      run: async () => {
        const started = Date.now();
        const mpResult = await withTimeout(async () => {
          const [subsRes, histRes] = await Promise.allSettled([
            deps.listMpSubscriptions({
              baseUrl: cfg.mpUrl,
              tokenOrCreds: secrets.media_mp_token,
              fetchImpl: deps.fetchImpl,
            }),
            deps.searchMpMediaHistory({
              baseUrl: cfg.mpUrl,
              tokenOrCreds: secrets.media_mp_token,
              title: query,
              count: 10,
              fetchImpl: deps.fetchImpl,
            }),
          ]);
          const subsOk = subsRes.status === 'fulfilled' && subsRes.value?.ok !== false;
          const histOk = histRes.status === 'fulfilled' && histRes.value?.ok !== false;
          if (!subsOk && !histOk) {
            const firstErr =
              (subsRes.status === 'rejected' ? subsRes.reason?.message : subsRes.value?.error) ||
              (histRes.status === 'rejected' ? histRes.reason?.message : histRes.value?.error) ||
              'MoviePilot 查询失败';
            throw new Error(firstErr);
          }

          const rawSubs = subsOk ? extractList(subsRes.value) : [];
          const filteredSubs = rawSubs
            .filter((s) => {
              if (tmdbId && String(s.tmdbId ?? s.tmdbid ?? '') === tmdbId) return true;
              if (!query) return true;
              return matchKeyword(`${s.name || ''} ${s.title || ''}`, query);
            })
            .slice(0, 5)
            .map((s) => ({
              id: String(s.id ?? ''),
              name: scrubText(s.name || s.title || '', secretList, deps).slice(0, 80),
              year: String(s.year || ''),
              season: s.season ?? null,
              state: String(s.state || 'active'),
              tmdbId: String(s.tmdbId ?? s.tmdbid ?? ''),
            }));

          const rawHist = histOk ? extractList(histRes.value) : [];
          const filteredHist = rawHist
            .filter((h) => {
              if (tmdbId && String(h.tmdbId ?? h.tmdbid ?? '') === tmdbId) return true;
              if (!query) return true;
              return matchKeyword(`${h.title || ''} ${h.dest || ''}`, query);
            })
            .slice(0, 5)
            .map((h) => {
              const cleanDest = sanitizeMediaPath(h.dest || '');
              const cls = cleanDest || h.destStorage
                ? classifyStorageMedium({ path: cleanDest, destStorage: h.destStorage })
                : null;
              return {
                title: scrubText(h.title || '', secretList, deps).slice(0, 80),
                year: String(h.year || ''),
                status: h.status === false ? 'failed' : 'recorded',
                date: String(h.date || '').slice(0, 20),
                ...(cls ? { storageMedium: cls.medium, mediumKey: cls.mediumKey } : {}),
                ...(cleanDest ? { dest: cleanDest.slice(0, 120) } : {}),
              };
            });

          return {
            subs: filteredSubs,
            hist: filteredHist,
            apiVersion: (subsOk && subsRes.value?.apiVersion) || (histOk && histRes.value?.apiVersion) || '',
          };
        }, timeoutMs, 'MoviePilot');

        matches.mpSubscriptions = mpResult.subs;
        matches.mpHistory = mpResult.hist;
        const latencyMs = Date.now() - started;
        safeRecordSuccess(db, 'moviepilot', { latencyMs, protocolVersion: mpResult.apiVersion });
        sourcesStatus.moviepilot = {
          status: 'ok',
          subscriptionsCount: mpResult.subs.length,
          historyCount: mpResult.hist.length,
          latencyMs,
        };
      },
    });
  }

  // 3. qBittorrent (in-flight queue; supports LAN passwordless whitelist when password is empty)
  if (!cfg.qbUrl) {
    sourcesStatus.qbittorrent = {
      status: 'unconfigured',
      missingVaultKeys: [],
    };
  } else if (safeIsCircuitOpen(db, 'qbittorrent')) {
    sourcesStatus.qbittorrent = { status: 'circuit_open', skipped: true };
  } else {
    tasks.push({
      key: 'qbittorrent',
      run: async () => {
        const started = Date.now();
        const torrents = await withTimeout(async () => {
          const client = deps.createQbClient({
            baseUrl: cfg.qbUrl,
            username: cfg.qbUsername || 'admin',
            password: secrets.media_qb_password || '',
            fetchImpl: deps.fetchImpl,
          });
          const res = await client.listTorrents({ filter: 'all', limit: 100 });
          if (res && res.ok === false) {
            throw new Error(res.error || 'qBittorrent 列表查询失败');
          }
          return extractList(res);
        }, timeoutMs, 'qBittorrent');

        const filtered = torrents
          .filter((t) => (!query ? true : matchKeyword(`${t.name || ''} ${t.category || ''} ${t.tags || ''}`, query)))
          .slice(0, 5)
          .map((t) => ({
            hash: String(t.hash || '').slice(0, 16),
            name: scrubText(t.name || '', secretList, deps).slice(0, 80),
            state: String(t.state || ''),
            progressPct: Math.round((Number(t.progress) || 0) * 100),
            dlspeed: formatSpeed(t.dlspeed || 0),
          }));

        matches.qbQueue = filtered;
        const latencyMs = Date.now() - started;
        safeRecordSuccess(db, 'qbittorrent', { latencyMs });
        sourcesStatus.qbittorrent = { status: 'ok', count: filtered.length, latencyMs };
      },
    });
  }

  // 4. OpenList (optional cloud/mounted files)
  if (!includeOpenList) {
    sourcesStatus.openlist = { status: 'skipped' };
  } else if (!cfg.openlistUrl) {
    sourcesStatus.openlist = { status: 'unconfigured' };
  } else if (safeIsCircuitOpen(db, 'openlist')) {
    sourcesStatus.openlist = { status: 'circuit_open', skipped: true };
  } else {
    tasks.push({
      key: 'openlist',
      run: async () => {
        const started = Date.now();
        const res = await withTimeout(
          () =>
            deps.searchOpenList({
              baseUrl: cfg.openlistUrl,
              token: secrets.media_openlist_token,
              query: query || tmdbId,
              limit: 5,
              fetchImpl: deps.fetchImpl,
            }),
          timeoutMs,
          'OpenList'
        );
        if (res && res.ok === false) {
          throw new Error(res.error || 'OpenList 搜索失败');
        }
        const items = extractList(res).slice(0, 5).map((f) => ({
          name: scrubText(f.name || '', secretList, deps).slice(0, 80),
          path: scrubText(f.path || f.parent || '', secretList, deps).slice(0, 80),
          sizeGb: Number(f.sizeGb || 0),
          size: formatBytes(f.sizeBytes || f.size || 0),
          specs: Array.isArray(f.specs) ? f.specs : [],
          isDir: Boolean(f.isDir || f.is_dir),
        }));
        matches.openlist = items;
        const latencyMs = Date.now() - started;
        safeRecordSuccess(db, 'openlist', { latencyMs });
        sourcesStatus.openlist = { status: 'ok', count: items.length, latencyMs };
      },
    });
  }

  const settled = await Promise.allSettled(tasks.map((t) => t.run()));
  for (let i = 0; i < tasks.length; i += 1) {
    const outcome = settled[i];
    const key = tasks[i].key;
    if (outcome.status === 'rejected') {
      const err = outcome.reason;
      safeRecordFailure(db, key, err, timeoutMs, secretList, deps);
      sourcesStatus[key] = {
        status: err?.code === 'ENDPOINT_TIMEOUT' || err?.code === 'ETIMEDOUT' ? 'timeout' : 'error',
        error: scrubText(err?.message || String(err || '探测失败'), secretList, deps).slice(0, 140),
      };
    }
  }

  const inEmby = matches.emby.length > 0;
  const inMpSub = matches.mpSubscriptions.length > 0;
  const inMpHistory = matches.mpHistory.length > 0;
  const inQbQueue = matches.qbQueue.length > 0;
  const inOpenList = matches.openlist.length > 0;

  const summaryParts = [];
  if (inEmby) summaryParts.push(`Emby 已入库(${matches.emby.length})`);
  if (inQbQueue) summaryParts.push(`qB 下载中(${matches.qbQueue.length})`);
  if (inMpSub) summaryParts.push(`MP 已订阅(${matches.mpSubscriptions.length})`);
  if (inMpHistory) summaryParts.push(`MP 历史命中(${matches.mpHistory.length})`);
  if (inOpenList) summaryParts.push(`OpenList 命中(${matches.openlist.length})`);

  const result = {
    ok: true,
    query,
    tmdbId,
    cached: false,
    inEmby,
    inMpSub,
    inMpHistory,
    inQbQueue,
    inOpenList,
    summary: summaryParts.length > 0 ? summaryParts.join(' · ') : '全屋已接入端均未发现重复库存，可安全寻源或订阅。',
    matches,
    sourcesStatus,
  };

  const anySuccess = Object.values(sourcesStatus).some((s) => s.status === 'ok');
  if (anySuccess) {
    writeCacheWrapped(db, cacheKey, 'inventory', result, INVENTORY_CACHE_TTL_MS);
  }

  return result;
}

/**
 * Shared 6-endpoint health check (used by MCP `media__endpoints_health` & REST `POST /api/media-hub/config/test`).
 */
export async function runEndpointsHealth(pluginCtx, options = {}, rawDeps = {}) {
  const deps = createDefaultMediaDeps(rawDeps);
  const db = getPluginDbSafe(pluginCtx);
  const cfg = readMediaHubConfig(pluginCtx);
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const secretList = Object.values(secrets).filter(Boolean);
  const probeLive = options.probeLive !== false;
  const timeoutMs = Number(options.timeoutMs || deps.sourceTimeoutMs) || DEFAULT_SOURCE_TIMEOUT_MS;

  let requested = ENDPOINT_ENUM;
  if (Array.isArray(options.endpoints) && options.endpoints.length > 0) {
    const mapped = options.endpoints.map(normalizeEndpointId).filter(Boolean);
    if (mapped.length > 0) requested = [...new Set(mapped)];
  }

  const storedMap = new Map();
  if (db) {
    try {
      const rows = listEndpointHealth(db) || [];
      for (const r of rows) {
        const id = normalizeEndpointId(r.endpointId || r.endpoint_id);
        if (id) storedMap.set(id, r);
      }
    } catch {
      // ignore
    }
  }

  const probeOne = async (ep) => {
    const stored = storedMap.get(ep) || (db ? getEndpointHealth(db, ep) : null) || null;
    const circuitOpen = safeIsCircuitOpen(db, ep);
    const shortId = toShortEndpointId(ep);

    const buildBase = (configured, missingVaultKeys = [], baseUrl = '') => ({
      id: shortId,
      endpoint: ep,
      configured,
      baseUrl: baseUrl ? scrubText(baseUrl, secretList, deps) : '',
      status: configured ? (stored?.status || 'unknown') : 'unconfigured',
      protocolVersion: stored?.protocolVersion || '',
      latencyMs: stored?.lastLatencyMs ?? null,
      circuitOpen,
      consecutiveFailures: Number(stored?.consecutiveFailures ?? 0),
      lastError: stored?.lastError || '',
      missingVaultKeys,
    });

    if (ep === 'tmdb') {
      const configured = Boolean(secrets.tmdb_api);
      const missing = configured ? [] : ['vault://tmdb_api'];
      const base = buildBase(configured, missing, 'https://api.themoviedb.org/3');
      if (!probeLive || !configured) return base;
      const started = Date.now();
      try {
        const res = await withTimeout(
          () => deps.probeTmdb({ tmdbApiKey: secrets.tmdb_api, fetchImpl: deps.fetchImpl }),
          timeoutMs,
          'TMDB'
        );
        const latencyMs = res?.latencyMs || Date.now() - started;
        if (!res?.ok) throw new Error(res?.error || 'TMDB 探测失败');
        const proto = res.authMode || 'v3';
        safeRecordSuccess(db, ep, { latencyMs, protocolVersion: proto });
        return { ...base, status: 'healthy', protocolVersion: proto, latencyMs, circuitOpen: false, lastError: '' };
      } catch (err) {
        const latencyMs = Date.now() - started;
        safeRecordFailure(db, ep, err, latencyMs, secretList, deps);
        return {
          ...base,
          status: 'error',
          latencyMs,
          lastError: scrubText(err?.message || 'TMDB 探测失败', secretList, deps).slice(0, 140),
        };
      }
    }

    if (ep === 'websearch') {
      const provider = cfg.webSearchProvider || 'auto';
      const needsKey = ['tavily', 'brave', 'custom'].includes(provider);
      const missing = needsKey && !secrets.media_websearch_api_key ? ['vault://media_websearch_api_key'] : [];
      const configured =
        provider === 'auto' ||
        provider === 'l0_only' ||
        (provider === 'searxng' && Boolean(cfg.searxngUrl)) ||
        (needsKey && Boolean(secrets.media_websearch_api_key));
      const base = buildBase(configured, missing, cfg.searxngUrl || cfg.webSearchCustomUrl || `provider:${provider}`);
      base.protocolVersion = provider;
      if (!probeLive) return base;
      const started = Date.now();
      try {
        const res = await withTimeout(
          () =>
            deps.probeWebSearch({
              provider: mapWebSearchProvider(provider),
              searxngUrl: cfg.searxngUrl,
              customUrl: cfg.webSearchCustomUrl,
              apiKey: secrets.media_websearch_api_key,
              fetchImpl: deps.fetchImpl,
            }),
          timeoutMs,
          'WebSearch'
        );
        const latencyMs = res?.latencyMs ?? Date.now() - started;
        const activeLayer = `${res?.tierAvailable || 'L0'}:${res?.provider || provider}`;
        if (res?.ok === false) {
          safeRecordFailure(db, ep, new Error(res?.error || 'WebSearch 降级'), latencyMs, secretList, deps);
          return {
            ...base,
            status: 'degraded',
            protocolVersion: activeLayer,
            latencyMs,
            lastError: scrubText(res?.error || '', secretList, deps).slice(0, 140),
          };
        }
        safeRecordSuccess(db, ep, { latencyMs, protocolVersion: activeLayer });
        return { ...base, status: 'healthy', protocolVersion: activeLayer, latencyMs, circuitOpen: false, lastError: '' };
      } catch (err) {
        const latencyMs = Date.now() - started;
        safeRecordFailure(db, ep, err, latencyMs, secretList, deps);
        return {
          ...base,
          status: 'error',
          latencyMs,
          lastError: scrubText(err?.message || 'WebSearch 探测失败', secretList, deps).slice(0, 140),
        };
      }
    }

    if (ep === 'moviepilot') {
      const configured = Boolean(cfg.mpUrl && secrets.media_mp_token);
      const missing = !secrets.media_mp_token ? ['vault://media_mp_token'] : [];
      const base = buildBase(configured, missing, cfg.mpUrl);
      if (!probeLive || !configured) return base;
      const started = Date.now();
      try {
        const res = await withTimeout(
          () =>
            deps.detectMpEndpoint({
              baseUrl: cfg.mpUrl,
              tokenOrCreds: secrets.media_mp_token,
              fetchImpl: deps.fetchImpl,
            }),
          timeoutMs,
          'MoviePilot'
        );
        const latencyMs = res?.latencyMs ?? Date.now() - started;
        if (!res?.ok) throw new Error(res?.error || 'MoviePilot 探测失败');
        const ver = String(res.version || res.apiVersion || 'v2');
        safeRecordSuccess(db, ep, { latencyMs, protocolVersion: ver });
        return { ...base, status: 'healthy', protocolVersion: ver, latencyMs, circuitOpen: false, lastError: '' };
      } catch (err) {
        const latencyMs = Date.now() - started;
        safeRecordFailure(db, ep, err, latencyMs, secretList, deps);
        return {
          ...base,
          status: 'error',
          latencyMs,
          lastError: scrubText(err?.message || 'MoviePilot 探测失败', secretList, deps).slice(0, 140),
        };
      }
    }

    if (ep === 'qbittorrent') {
      const configured = Boolean(cfg.qbUrl);
      const missing = [];
      const base = buildBase(configured, missing, cfg.qbUrl);
      if (!probeLive || !configured) return base;
      const started = Date.now();
      try {
        const client = deps.createQbClient({
          baseUrl: cfg.qbUrl,
          username: cfg.qbUsername || 'admin',
          password: secrets.media_qb_password || '',
          fetchImpl: deps.fetchImpl,
        });
        const info = await withTimeout(() => client.probe(), timeoutMs, 'qBittorrent');
        const latencyMs = info?.latencyMs ?? Date.now() - started;
        if (!info?.ok) throw new Error(info?.error || 'qBittorrent 探测失败');
        const ver = String(info.version || 'webui-v2');
        safeRecordSuccess(db, ep, { latencyMs, protocolVersion: ver });
        return { ...base, status: 'healthy', protocolVersion: ver, latencyMs, circuitOpen: false, lastError: '' };
      } catch (err) {
        const latencyMs = Date.now() - started;
        safeRecordFailure(db, ep, err, latencyMs, secretList, deps);
        return {
          ...base,
          status: 'error',
          latencyMs,
          lastError: scrubText(err?.message || 'qBittorrent 探测失败', secretList, deps).slice(0, 140),
        };
      }
    }

    if (ep === 'emby') {
      const configured = Boolean(cfg.embyUrl && secrets.media_emby_api_key);
      const missing = !secrets.media_emby_api_key ? ['vault://media_emby_api_key'] : [];
      const base = buildBase(configured, missing, cfg.embyUrl);
      if (!probeLive || !configured) return base;
      const started = Date.now();
      try {
        const res = await withTimeout(
          () =>
            deps.probeEmby({
              baseUrl: cfg.embyUrl,
              apiKey: secrets.media_emby_api_key,
              fetchImpl: deps.fetchImpl,
            }),
          timeoutMs,
          'Emby'
        );
        const latencyMs = res?.latencyMs ?? Date.now() - started;
        if (!res?.ok) throw new Error(res?.error || 'Emby 探测失败');
        const ver = String(res.version || 'emby');
        safeRecordSuccess(db, ep, { latencyMs, protocolVersion: ver });
        return { ...base, status: 'healthy', protocolVersion: ver, latencyMs, circuitOpen: false, lastError: '' };
      } catch (err) {
        const latencyMs = Date.now() - started;
        safeRecordFailure(db, ep, err, latencyMs, secretList, deps);
        return {
          ...base,
          status: 'error',
          latencyMs,
          lastError: scrubText(err?.message || 'Emby 探测失败', secretList, deps).slice(0, 140),
        };
      }
    }

    // openlist
    const configured = Boolean(cfg.openlistUrl);
    const missing = !secrets.media_openlist_token ? ['vault://media_openlist_token'] : [];
    const base = buildBase(configured, missing, cfg.openlistUrl);
    if (!probeLive || !configured) return base;
    const started = Date.now();
    try {
      const res = await withTimeout(
        () =>
          deps.probeOpenList({
            baseUrl: cfg.openlistUrl,
            token: secrets.media_openlist_token,
            fetchImpl: deps.fetchImpl,
          }),
        timeoutMs,
        'OpenList'
      );
      const latencyMs = res?.latencyMs ?? Date.now() - started;
      if (!res?.ok) throw new Error(res?.error || 'OpenList 探测失败');
      const ver = String(res.version || 'openlist');
      safeRecordSuccess(db, ep, { latencyMs, protocolVersion: ver });
      return { ...base, status: 'healthy', protocolVersion: ver, latencyMs, circuitOpen: false, lastError: '' };
    } catch (err) {
      const latencyMs = Date.now() - started;
      safeRecordFailure(db, ep, err, latencyMs, secretList, deps);
      return {
        ...base,
        status: 'error',
        latencyMs,
        lastError: scrubText(err?.message || 'OpenList 探测失败', secretList, deps).slice(0, 140),
      };
    }
  };

  const results = await Promise.all(requested.map((ep) => probeOne(ep)));
  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    endpoints: results,
  };
}

/**
 * Build the 8 orthogonal in-process MCP tools for `plugins/media-hub`.
 *
 * Compatible with BOTH:
 * - Kuro Hub PluginHost / McpHub (`createMediaHubMcpTools()`, runtime `pluginCtx` merged into `callCtx`)
 * - Unit tests (`createMediaHubMcpTools(mockPluginCtx, mockDeps)`)
 */
export function createMediaHubMcpTools(defaultPluginCtx = null, rawDeps = {}) {
  const deps = createDefaultMediaDeps(rawDeps);

  function mergeCtx(callCtx = {}) {
    if (!defaultPluginCtx) return callCtx || {};
    return {
      ...defaultPluginCtx,
      ...(callCtx || {}),
      config: {
        ...(defaultPluginCtx?.config || {}),
        ...(callCtx?.config || {}),
      },
    };
  }

  return [
    // -------------------------------------------------------------------------
    // 1. media__discover_search (Read-Only, auto / low)
    // -------------------------------------------------------------------------
    {
      name: 'discover_search',
      title: '影视发现与元数据检索（TMDB / 豆瓣）',
      description:
        '按片名或年份检索影视条目（TMDB ID、中英文名、年份、评分、简介与签名海报代理地址），用于确认片名与 TMDB ID。',
      riskLevel: 'low',
      approvalMode: 'auto',
      inputSchema: {
        type: 'object',
        required: ['query'],
        properties: {
          query: {
            type: 'string',
            description: '电影或剧集名称（支持中英文）',
          },
          mediaType: {
            type: 'string',
            enum: MEDIA_TYPE_ENUM,
            description: '媒体类型筛选：all / movie / tv',
          },
          year: {
            type: 'integer',
            minimum: 1900,
            maximum: 2100,
            description: '可选发行年份',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 10,
            description: '最多返回条数，默认 6',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const pluginCtx = mergeCtx(callCtx);
        const db = getPluginDbSafe(pluginCtx);
        const secrets = resolveAllMediaSecrets(pluginCtx);
        const secretList = Object.values(secrets).filter(Boolean);
        const baseDir = String(pluginCtx?.storage?.baseDir || '').trim();
        const query = String(args.query || '').trim();
        if (!query) {
          throw makeHttpError(400, 'query 参数不能为空', 'MISSING_QUERY');
        }
        const mediaType = MEDIA_TYPE_ENUM.includes(String(args.mediaType || 'all').toLowerCase())
          ? String(args.mediaType || 'all').toLowerCase()
          : 'all';
        const year = Number.isInteger(Number(args.year)) ? Number(args.year) : undefined;
        const limit = Math.min(10, Math.max(1, Number(args.limit) || 6));

        const cacheKey = `discover:${query.toLowerCase()}:${mediaType}:${year || ''}:${limit}`;
        const cached = readCacheUnwrapped(db, cacheKey);
        if (cached) return enforceCompactPayload({ ...cached, cached: true });

        const raw = await deps.discoverMedia({
          query,
          mediaType,
          year,
          limit,
          tmdbApiKey: secrets.tmdb_api,
          baseDir,
          fetchImpl: deps.fetchImpl,
        });

        if (raw && raw.ok === false && Array.isArray(raw.missingSecrets) && raw.missingSecrets.length > 0) {
          return {
            ok: false,
            query,
            missingVaultKeys: raw.missingSecrets.map((k) => (k.startsWith('vault://') ? k : `vault://${k}`)),
            error: raw.error || '请先在密钥库绑定 vault://tmdb_api',
            items: [],
          };
        }

        const items = extractList(raw).slice(0, limit).map((it) => ({
          tmdbId: String(it.tmdbId ?? it.id ?? ''),
          doubanId: String(it.doubanId ?? ''),
          title: scrubText(it.title || it.name || '', secretList, deps).slice(0, 80),
          originalTitle: scrubText(it.originalTitle || it.original_title || '', secretList, deps).slice(0, 80),
          mediaType: it.mediaType || it.media_type || mediaType,
          year: String(it.year || ''),
          rating: it.rating ?? null,
          overview: scrubText(it.overview || '', secretList, deps).slice(0, 110),
          posterUrl: String(it.posterUrl || ''),
        }));

        const payload = enforceCompactPayload({
          ok: raw?.ok !== false,
          query,
          source: raw?.source || 'tmdb',
          doubanEnriched: Boolean(raw?.doubanEnriched),
          cached: false,
          count: items.length,
          items,
          ...(raw?.error ? { error: scrubText(raw.error, secretList, deps).slice(0, 140) } : {}),
        });
        if (payload.ok) {
          writeCacheWrapped(db, cacheKey, 'discover', payload, DISCOVER_CACHE_TTL_MS);
        }
        return payload;
      },
    },

    // -------------------------------------------------------------------------
    // 2. media__web_search (Read-Only, auto / low)
    // -------------------------------------------------------------------------
    {
      name: 'web_search',
      title: '影视全网公开检索（L0 开箱 + L1 扩展）',
      description:
        '检索影视上映档期、豆瓣口碑、字幕发布或版本信息。默认启用 L0 零配置公开检索，配置 SearXNG/Tavily/Brave/Custom 后自动升级 L1；如需深度网页核验可转 DSH 浏览器。',
      riskLevel: 'low',
      approvalMode: 'auto',
      inputSchema: {
        type: 'object',
        required: ['query'],
        properties: {
          query: {
            type: 'string',
            description: '搜索关键词',
          },
          category: {
            type: 'string',
            enum: WEB_CATEGORY_ENUM,
            description: '检索侧重：general / news / reviews / subtitles / release',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 8,
            description: '最多返回条数，默认 5',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const pluginCtx = mergeCtx(callCtx);
        const cfg = readMediaHubConfig(pluginCtx);
        const secrets = resolveAllMediaSecrets(pluginCtx);
        const secretList = Object.values(secrets).filter(Boolean);
        const query = String(args.query || '').trim();
        if (!query) {
          throw makeHttpError(400, 'query 参数不能为空', 'MISSING_QUERY');
        }
        const category = WEB_CATEGORY_ENUM.includes(String(args.category || 'general').toLowerCase())
          ? String(args.category || 'general').toLowerCase()
          : 'general';
        const limit = Math.min(8, Math.max(1, Number(args.limit) || 5));

        const res = await deps.searchMediaWeb({
          query,
          intent: mapWebCategoryToIntent(category),
          limit,
          provider: mapWebSearchProvider(cfg.webSearchProvider),
          searxngUrl: cfg.searxngUrl,
          customUrl: cfg.webSearchCustomUrl,
          apiKey: secrets.media_websearch_api_key,
          tmdbApiKey: secrets.tmdb_api,
          fetchImpl: deps.fetchImpl,
        });

        const baseDir = String(pluginCtx?.storage?.baseDir || pluginCtx?.dataDir || '').trim();
        const signWeb = typeof deps.signWebImageUrl === 'function' ? deps.signWebImageUrl : signWebImageUrl;

        const results = extractList(res).slice(0, limit).map((r) => ({
          title: scrubText(r.title || '', secretList, deps).slice(0, 90),
          url: scrubText(r.url || '', secretList, deps).slice(0, 160),
          snippet: scrubText(r.snippet || r.content || '', secretList, deps).slice(0, 140),
          engine: String(r.engine || r.source || res?.provider || 'web'),
        }));

        const images = (Array.isArray(res?.images) ? res.images : [])
          .slice(0, 8)
          .map((img) => {
            const rawUrl = scrubText(img?.url || '', secretList, deps).slice(0, 512);
            const proxyUrl = rawUrl ? signWeb({ baseDir, imageUrl: rawUrl }) : '';
            return {
              url: rawUrl,
              ...(proxyUrl ? { proxyUrl } : {}),
              title: scrubText(img?.title || '', secretList, deps).slice(0, 90),
              source: scrubText(img?.source || res?.provider || 'web', secretList, deps).slice(0, 40),
              sourceUrl: scrubText(img?.sourceUrl || '', secretList, deps).slice(0, 240),
              ...(img?.aspectRatio ? { aspectRatio: String(img.aspectRatio).slice(0, 16) } : {}),
            };
          })
          .filter((img) => img.url || img.proxyUrl);

        const videos = (Array.isArray(res?.videos) ? res.videos : [])
          .slice(0, 4)
          .map((v) => {
            const rawThumb = scrubText(v?.thumbnail || '', secretList, deps).slice(0, 512);
            const proxyThumb = rawThumb ? signWeb({ baseDir, imageUrl: rawThumb }) : '';
            return {
              url: scrubText(v?.url || '', secretList, deps).slice(0, 240),
              ...(v?.embedUrl ? { embedUrl: scrubText(v.embedUrl, secretList, deps).slice(0, 240) } : {}),
              platform: String(v?.platform || 'web'),
              ...(v?.videoId ? { videoId: String(v.videoId).slice(0, 64) } : {}),
              title: scrubText(v?.title || '', secretList, deps).slice(0, 100),
              thumbnail: proxyThumb || rawThumb,
              ...(proxyThumb ? { proxyUrl: proxyThumb } : {}),
              ...(v?.duration ? { duration: String(v.duration).slice(0, 24) } : {}),
              ...(v?.author ? { author: scrubText(v.author, secretList, deps).slice(0, 48) } : {}),
              source: scrubText(v?.source || v?.platform || 'web', secretList, deps).slice(0, 40),
              sourceUrl: scrubText(v?.sourceUrl || v?.url || '', secretList, deps).slice(0, 240),
            };
          })
          .filter((v) => v.url || v.embedUrl);

        return enforceCompactPayload(
          {
            ok: res?.ok !== false,
            query,
            provider: res?.provider || cfg.webSearchProvider || 'auto',
            tierUsed: res?.tierUsed || 'L0',
            count: results.length,
            results,
            images,
            videos,
            ...(Array.isArray(res?.tips) && res.tips.length > 0 ? { tips: res.tips.slice(0, 2) } : {}),
            l2DshHint:
              res?.l2DshHint ||
              '如需深度查证网页正文或压制组排雷帖，可交由 DSH 执行 L2 深度网页检索。',
          },
          6144
        );
      },
    },

    // -------------------------------------------------------------------------
    // 3. media__inventory_check (Read-Only, auto / low)
    // -------------------------------------------------------------------------
    {
      name: 'inventory_check',
      title: '全屋影音库存并发查重',
      description:
        '并发检查 Emby 媒体库、MoviePilot 订阅与历史、qBittorrent 在途队列及 OpenList 挂载网盘；内置 90s 短缓存与单端超时熔断，任何单端离线不影响其余端返回。',
      riskLevel: 'low',
      approvalMode: 'auto',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '片名关键词（与 tmdbId 至少填一项）',
          },
          tmdbId: {
            type: 'string',
            description: 'TMDB ID（可选，精确查重更准）',
          },
          includeOpenList: {
            type: 'boolean',
            description: '是否同时检索 OpenList 网盘挂载，默认 true',
          },
          bypassCache: {
            type: 'boolean',
            description: '是否跳过 90s 短缓存强制实时查询，默认 false',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const pluginCtx = mergeCtx(callCtx);
        const res = await runInventoryCheck(pluginCtx, args, deps);
        return enforceCompactPayload(res);
      },
    },

    // -------------------------------------------------------------------------
    // 4. media__mp_torrents_search (Read-Only, auto / low, ZERO Passkey Leak)
    // -------------------------------------------------------------------------
    {
      name: 'mp_torrents_search',
      title: 'MoviePilot PT 站点寻源（零 Passkey 脱敏）',
      description:
        '通过 MoviePilot 搜索已配置 PT 站点的种子资源。原始下载链接与 Passkey 仅保存在服务端 15 分钟短缓存中，仅返回 cacheSessionId 与 resultRef（mp_res_1..）及清晰度/体积/做种数/免费标签。',
      riskLevel: 'low',
      approvalMode: 'auto',
      inputSchema: {
        type: 'object',
        required: ['query'],
        properties: {
          query: {
            type: 'string',
            description: '影视名称或搜索关键字',
          },
          tmdbId: {
            type: 'string',
            description: '可选 TMDB ID，提升 MoviePilot 匹配准确度',
          },
          mediaType: {
            type: 'string',
            enum: STRICT_MEDIA_TYPE_ENUM,
            description: '可选媒体类型：movie / tv',
          },
          season: {
            type: 'integer',
            minimum: 0,
            maximum: 99,
            description: '可选剧集季数',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: '返回候选条数上限，默认 8',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const pluginCtx = mergeCtx(callCtx);
        const db = getPluginDbSafe(pluginCtx);
        const cfg = readMediaHubConfig(pluginCtx);
        const secrets = resolveAllMediaSecrets(pluginCtx);
        const secretList = Object.values(secrets).filter(Boolean);

        if (!cfg.mpUrl || !secrets.media_mp_token) {
          throw makeHttpError(
            400,
            'MoviePilot 尚未完整配置：请先在影音中枢配置 mpUrl 并绑定 vault://media_mp_token',
            'MP_UNCONFIGURED'
          );
        }

        const query = String(args.query || '').trim();
        if (!query) {
          throw makeHttpError(400, 'query 参数不能为空', 'MISSING_QUERY');
        }
        const limit = Math.min(20, Math.max(1, Number(args.limit) || 8));

        const started = Date.now();
        let searchRes;
        try {
          searchRes = await deps.searchMpTorrents({
            baseUrl: cfg.mpUrl,
            tokenOrCreds: secrets.media_mp_token,
            keyword: query,
            tmdbId: args.tmdbId ? String(args.tmdbId).trim() : '',
            mediaType: args.mediaType || 'movie',
            season: Number.isInteger(Number(args.season)) ? Number(args.season) : undefined,
            limit,
            fetchImpl: deps.fetchImpl,
          });
          if (searchRes && searchRes.ok === false) {
            throw new Error(searchRes.error || 'MoviePilot 寻源失败');
          }
          safeRecordSuccess(db, 'moviepilot', {
            latencyMs: Date.now() - started,
            protocolVersion: searchRes?.apiVersion || '',
          });
        } catch (err) {
          safeRecordFailure(db, 'moviepilot', err, Date.now() - started, secretList, deps);
          throw makeHttpError(
            err?.statusCode || 502,
            `MoviePilot 寻源失败：${scrubText(err?.message || String(err), secretList, deps)}`,
            'MP_SEARCH_FAILED'
          );
        }

        const rawItems = Array.isArray(searchRes?.rawItems) ? searchRes.rawItems : extractList(searchRes);
        const cleanItems = Array.isArray(searchRes?.cleanItems) ? searchRes.cleanItems : [];
        const cacheSessionId = `mps_${crypto.randomBytes(6).toString('hex')}`;
        const cachedEntries = rawItems.slice(0, 30).map((raw, idx) => ({
          resultRef: `mp_res_${idx + 1}`,
          sanitized: sanitizeMpTorrentForLlm(cleanItems[idx] || raw, idx, secretList, deps),
          raw,
        }));

        writeCacheWrapped(
          db,
          `mp_search:${cacheSessionId}`,
          'mp_search',
          {
            query,
            tmdbId: args.tmdbId ? String(args.tmdbId).trim() : '',
            mediaType: args.mediaType || 'movie',
            createdAt: new Date().toISOString(),
            entries: cachedEntries,
          },
          MP_SEARCH_CACHE_TTL_MS
        );

        const safeItems = cachedEntries.slice(0, limit).map((e) => e.sanitized);
        return enforceCompactPayload({
          ok: true,
          cacheSessionId,
          query,
          apiVersion: searchRes?.apiVersion || '',
          totalFound: Number(searchRes?.totalCount ?? rawItems.length),
          returnedCount: safeItems.length,
          expiresInSec: Math.floor(MP_SEARCH_CACHE_TTL_MS / 1000),
          items: safeItems,
          nextStepHint:
            '如需下载，请使用 media__download_dispatch(mode="mp_result", cacheSessionId, resultRef) 下单，无需也禁止传递原始链接。',
        });
      },
    },

    // -------------------------------------------------------------------------
    // 5. media__mp_subscribe_manage (list=read, add/delete=write guarded, confirm/medium)
    // -------------------------------------------------------------------------
    {
      name: 'mp_subscribe_manage',
      title: 'MoviePilot 追剧订阅管理',
      description:
        '查看当前 MoviePilot 追剧订阅列表，或新增/取消订阅。list 为只读查询；add / delete 仅允许授权写角色并经人工确认后执行。',
      riskLevel: 'medium',
      approvalMode: 'confirm',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: MP_SUB_ACTION_ENUM,
            description: '操作类型：list / add / delete',
          },
          title: {
            type: 'string',
            description: '新增订阅时的影视名称（action=add 必填）',
          },
          tmdbId: {
            type: 'string',
            description: 'TMDB ID（action=add 推荐提供）',
          },
          mediaType: {
            type: 'string',
            enum: STRICT_MEDIA_TYPE_ENUM,
            description: '媒体类型：movie / tv',
          },
          year: {
            type: 'integer',
            minimum: 1900,
            maximum: 2100,
            description: '发行年份',
          },
          season: {
            type: 'integer',
            minimum: 0,
            maximum: 99,
            description: '剧集季数（可选）',
          },
          subscriptionId: {
            type: 'string',
            description: '要取消的订阅 ID（action=delete 必填）',
          },
          keyword: {
            type: 'string',
            description: 'action=list 时的可选关键词筛选',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const pluginCtx = mergeCtx(callCtx);
        const db = getPluginDbSafe(pluginCtx);
        const cfg = readMediaHubConfig(pluginCtx);
        const secrets = resolveAllMediaSecrets(pluginCtx);
        const secretList = Object.values(secrets).filter(Boolean);
        const action = String(args.action || '').trim().toLowerCase();

        if (!MP_SUB_ACTION_ENUM.includes(action)) {
          throw makeHttpError(400, `无效的 action: ${action}`, 'INVALID_ACTION');
        }

        if (action !== 'list') {
          assertWriteRole(callCtx, `管理 MoviePilot 订阅 (${action})`);
        }

        if (!cfg.mpUrl || !secrets.media_mp_token) {
          throw makeHttpError(
            400,
            'MoviePilot 尚未完整配置：请先配置 mpUrl 并绑定 vault://media_mp_token',
            'MP_UNCONFIGURED'
          );
        }

        if (action === 'list') {
          const started = Date.now();
          const res = await deps.listMpSubscriptions({
            baseUrl: cfg.mpUrl,
            tokenOrCreds: secrets.media_mp_token,
            fetchImpl: deps.fetchImpl,
          });
          if (res && res.ok === false) {
            throw makeHttpError(res.status || 502, scrubText(res.error || '读取订阅失败', secretList, deps));
          }
          const kw = String(args.keyword || '').trim();
          const subs = extractList(res)
            .filter((s) => (!kw ? true : matchKeyword(`${s.name || ''} ${s.title || ''}`, kw)))
            .slice(0, 15)
            .map((s) => ({
              id: String(s.id ?? ''),
              name: scrubText(s.name || s.title || '', secretList, deps).slice(0, 80),
              year: String(s.year || ''),
              type: String(s.type || ''),
              season: s.season ?? null,
              state: String(s.state || 'active'),
              tmdbId: String(s.tmdbId ?? s.tmdbid ?? ''),
            }));
          safeRecordSuccess(db, 'moviepilot', { latencyMs: Date.now() - started });
          return enforceCompactPayload({
            ok: true,
            action: 'list',
            count: subs.length,
            subscriptions: subs,
          });
        }

        if (action === 'add') {
          const title = String(args.title || '').trim();
          if (!title) {
            throw makeHttpError(400, '新增订阅必须提供 title', 'MISSING_TITLE');
          }
          const started = Date.now();
          const mpType = args.mediaType === 'movie' ? '电影' : '电视剧';
          const payload = {
            name: title,
            type: mpType,
            ...(args.tmdbId ? { tmdbid: Number(args.tmdbId) || String(args.tmdbId).trim() } : {}),
            ...(args.year ? { year: String(args.year) } : {}),
            ...(Number.isInteger(Number(args.season)) ? { season: Number(args.season) } : {}),
          };
          const created = await deps.addMpSubscription({
            baseUrl: cfg.mpUrl,
            tokenOrCreds: secrets.media_mp_token,
            payload,
            fetchImpl: deps.fetchImpl,
          });
          if (created && created.ok === false) {
            throw makeHttpError(created.status || 502, scrubText(created.error || '新增订阅失败', secretList, deps));
          }
          safeRecordSuccess(db, 'moviepilot', { latencyMs: Date.now() - started });
          return enforceCompactPayload({
            ok: true,
            action: 'add',
            subscriptionId: String(created?.id ?? created?.data?.id ?? ''),
            title: scrubText(title, secretList, deps).slice(0, 80),
            message: '已成功添加 MoviePilot 订阅',
          });
        }

        // delete
        const subscriptionId = String(args.subscriptionId || '').trim();
        if (!subscriptionId) {
          throw makeHttpError(400, '取消订阅必须提供 subscriptionId', 'MISSING_SUBSCRIPTION_ID');
        }
        const started = Date.now();
        const delRes = await deps.deleteMpSubscription({
          baseUrl: cfg.mpUrl,
          tokenOrCreds: secrets.media_mp_token,
          subscribeId: subscriptionId,
          fetchImpl: deps.fetchImpl,
        });
        if (delRes && delRes.ok === false) {
          throw makeHttpError(delRes.status || 502, scrubText(delRes.error || '取消订阅失败', secretList, deps));
        }
        safeRecordSuccess(db, 'moviepilot', { latencyMs: Date.now() - started });
        return {
          ok: true,
          action: 'delete',
          subscriptionId,
          deleted: true,
        };
      },
    },

    // -------------------------------------------------------------------------
    // 6. media__download_dispatch (Write guarded, confirm / high)
    // -------------------------------------------------------------------------
    {
      name: 'download_dispatch',
      title: '下发影视下载任务（MP 闭环 / qB 高危直推）',
      description:
        '通过 MoviePilot 搜索会话引用（mode=mp_result，零 Passkey 泄露）下发下载，或将原始磁力链直推 qBittorrent（mode=raw_magnet_to_qb，高危），并自动登记到 45s 异步进度追踪表。',
      riskLevel: 'high',
      approvalMode: 'confirm',
      inputSchema: {
        type: 'object',
        required: ['mode'],
        properties: {
          mode: {
            type: 'string',
            enum: DISPATCH_MODE_ENUM,
            description: '下发方式：mp_result（推荐，凭 cacheSessionId + resultRef）或 raw_magnet_to_qb（高危直推）',
          },
          cacheSessionId: {
            type: 'string',
            description: 'mode=mp_result 必填：由 media__mp_torrents_search 返回的会话 ID',
          },
          resultRef: {
            type: 'string',
            description: 'mode=mp_result 必填：例如 mp_res_1',
          },
          magnet: {
            type: 'string',
            description: 'mode=raw_magnet_to_qb 必填：磁力链接（magnet:?xt=...）',
          },
          title: {
            type: 'string',
            description: '可选任务显示名称（用于进度跟踪与入库播报）',
          },
          tmdbId: {
            type: 'string',
            description: '可选 TMDB ID（用于完成后核验 Emby 入库）',
          },
          savePath: {
            type: 'string',
            description: '可选保存路径',
          },
          category: {
            type: 'string',
            description: '可选 qBittorrent 分类标签',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        assertWriteRole(callCtx, '下发影视下载任务');

        const pluginCtx = mergeCtx(callCtx);
        const db = getPluginDbSafe(pluginCtx);
        const cfg = readMediaHubConfig(pluginCtx);
        const secrets = resolveAllMediaSecrets(pluginCtx);
        const secretList = Object.values(secrets).filter(Boolean);
        const mode = String(args.mode || '').trim().toLowerCase();

        if (!DISPATCH_MODE_ENUM.includes(mode)) {
          throw makeHttpError(400, `不支持的下载模式: ${mode}`, 'INVALID_DISPATCH_MODE');
        }

        if (mode === 'mp_result') {
          if (!cfg.mpUrl || !secrets.media_mp_token) {
            throw makeHttpError(400, 'MoviePilot 尚未完整配置，无法执行 mp_result 下单', 'MP_UNCONFIGURED');
          }
          const cacheSessionId = String(args.cacheSessionId || '').trim();
          const resultRef = String(args.resultRef || '').trim();
          if (!cacheSessionId || !resultRef) {
            throw makeHttpError(400, 'mp_result 模式必须提供 cacheSessionId 与 resultRef', 'MISSING_RESULT_REF');
          }

          const cachedBatch = readCacheUnwrapped(db, `mp_search:${cacheSessionId}`);
          if (!cachedBatch || !Array.isArray(cachedBatch.entries)) {
            throw makeHttpError(
              410,
              `搜索会话 ${cacheSessionId} 已过期或不存在，请先重新调用 media__mp_torrents_search。`,
              'SEARCH_SESSION_EXPIRED'
            );
          }

          const matched = cachedBatch.entries.find((e) => e.resultRef === resultRef);
          if (!matched) {
            throw makeHttpError(
              404,
              `在会话 ${cacheSessionId} 中未找到条目引用 ${resultRef}`,
              'RESULT_REF_NOT_FOUND'
            );
          }

          const started = Date.now();
          const dispatchRes = await deps.dispatchMpDownload({
            baseUrl: cfg.mpUrl,
            tokenOrCreds: secrets.media_mp_token,
            torrentInfo: matched.raw,
            mediaInfo: matched.raw?.media_info || {
              title: args.title || cachedBatch.query,
              tmdb_id: args.tmdbId || cachedBatch.tmdbId || undefined,
              type: cachedBatch.mediaType === 'tv' ? '电视剧' : '电影',
            },
            savePath: args.savePath || '',
            fetchImpl: deps.fetchImpl,
          });
          if (dispatchRes && dispatchRes.ok === false) {
            throw makeHttpError(
              dispatchRes.status || 502,
              scrubText(dispatchRes.error || 'MoviePilot 下载推送失败', secretList, deps)
            );
          }

          const taskTitle = scrubText(
            args.title || matched.sanitized?.title || cachedBatch.query || resultRef,
            secretList,
            deps
          ).slice(0, 120);
          const torrentHash = String(
            dispatchRes?.downloadId || dispatchRes?.data?.download_id || dispatchRes?.hash || ''
          ).trim();
          const taskKey = torrentHash || `mp_${cacheSessionId}_${resultRef}`;

          if (db) {
            try {
              upsertWatchTask(db, {
                taskKey,
                tmdbId: String(args.tmdbId || cachedBatch.tmdbId || ''),
                title: taskTitle,
                mediaType: String(cachedBatch.mediaType || ''),
                channel: 'moviepilot',
                currentState: 'downloading',
                meta: {
                  torrentHash,
                  progress: 0,
                  resultRef,
                },
              });
            } catch {
              // ignore watch registration errors
            }
          }

          safeRecordSuccess(db, 'moviepilot', { latencyMs: Date.now() - started });
          return enforceCompactPayload({
            ok: true,
            mode: 'mp_result',
            dispatched: true,
            taskKey,
            resultRef,
            title: taskTitle,
            watching: Boolean(db),
            message: '已通过 MoviePilot 安全下发下载并加入 45s 异步进度追踪，完成后将主动通知您。',
          });
        }

        // mode === 'raw_magnet_to_qb'
        if (!cfg.qbUrl) {
          throw makeHttpError(400, 'qBittorrent 地址尚未配置，无法直推磁力链接', 'QB_UNCONFIGURED');
        }
        const magnet = String(args.magnet || '').trim();
        if (!magnet || !/^magnet:\?xt=/i.test(magnet)) {
          throw makeHttpError(400, 'raw_magnet_to_qb 模式仅接受有效的 magnet:?xt= 磁力链接', 'INVALID_MAGNET');
        }

        const started = Date.now();
        const client = deps.createQbClient({
          baseUrl: cfg.qbUrl,
          username: cfg.qbUsername || 'admin',
          password: secrets.media_qb_password || '',
          fetchImpl: deps.fetchImpl,
        });

        const addRes = await client.addMagnetOrUrl(magnet, args.category || 'media-hub');
        if (addRes && addRes.ok === false) {
          throw makeHttpError(
            addRes.status || 502,
            scrubText(addRes.error || 'qBittorrent 添加磁力失败', secretList, deps)
          );
        }

        const btihMatch = magnet.match(/xt=urn:btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
        const extractedHash = btihMatch ? btihMatch[1].toLowerCase() : '';
        const dnMatch = magnet.match(/[?&]dn=([^&]+)/i);
        let decodedDn = '';
        if (dnMatch) {
          try {
            decodedDn = decodeURIComponent(dnMatch[1].replace(/\+/g, ' '));
          } catch {
            decodedDn = dnMatch[1];
          }
        }
        const taskTitle = scrubText(args.title || decodedDn || extractedHash || 'Magnet Task', secretList, deps).slice(0, 120);
        const taskKey = extractedHash || `qb_${crypto.randomBytes(6).toString('hex')}`;

        if (db) {
          try {
            upsertWatchTask(db, {
              taskKey,
              tmdbId: String(args.tmdbId || ''),
              title: taskTitle,
              channel: 'qbittorrent',
              currentState: 'downloading',
              meta: {
                torrentHash: extractedHash,
                progress: 0,
              },
            });
          } catch {
            // ignore watch registration errors
          }
        }

        safeRecordSuccess(db, 'qbittorrent', { latencyMs: Date.now() - started });
        return enforceCompactPayload({
          ok: true,
          mode: 'raw_magnet_to_qb',
          dispatched: true,
          taskKey,
          torrentHash: extractedHash,
          title: taskTitle,
          watching: Boolean(db),
          highRiskNotice:
            '⚠️ 高危直推提示：本次通过 raw_magnet_to_qb 绕过 MoviePilot 规则直接推送至 qBittorrent，请留意磁盘余量、站点合规性与下载完成后的手动刮削整理。',
        });
      },
    },

    // -------------------------------------------------------------------------
    // 7. media__qb_queue_control (list=read, pause/resume/delete=write guarded, confirm/medium)
    // -------------------------------------------------------------------------
    {
      name: 'qb_queue_control',
      title: 'qBittorrent 下载队列查看与控制',
      description:
        '查看当前 qBittorrent 队列速率与进度，或对指定种子执行暂停、恢复、删除。list 为只读；pause/resume/delete 仅允许写角色并需确认；delete 为高危操作。',
      riskLevel: 'medium',
      approvalMode: 'confirm',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: QB_ACTION_ENUM,
            description: '动作：list / pause / resume / delete',
          },
          hashes: {
            type: 'array',
            items: { type: 'string' },
            description: '目标种子 hash 列表（pause / resume / delete 必填）',
          },
          deleteFiles: {
            type: 'boolean',
            description: '仅在 action=delete 时生效：是否连同磁盘文件一并删除（极高危，默认 false）',
          },
          filter: {
            type: 'string',
            enum: QB_FILTER_ENUM,
            description: 'action=list 时的状态过滤：all / downloading / seeding / stalled / paused / error',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 25,
            description: 'action=list 最多返回条数，默认 10',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const pluginCtx = mergeCtx(callCtx);
        const db = getPluginDbSafe(pluginCtx);
        const cfg = readMediaHubConfig(pluginCtx);
        const secrets = resolveAllMediaSecrets(pluginCtx);
        const secretList = Object.values(secrets).filter(Boolean);
        const action = String(args.action || '').trim().toLowerCase();

        if (!QB_ACTION_ENUM.includes(action)) {
          throw makeHttpError(400, `无效的 qB 动作: ${action}`, 'INVALID_ACTION');
        }
        if (action !== 'list') {
          assertWriteRole(callCtx, `控制 qBittorrent 队列 (${action})`);
        }
        if (!cfg.qbUrl) {
          throw makeHttpError(400, 'qBittorrent 地址尚未配置：请先配置 qbUrl', 'QB_UNCONFIGURED');
        }

        const client = deps.createQbClient({
          baseUrl: cfg.qbUrl,
          username: cfg.qbUsername || 'admin',
          password: secrets.media_qb_password || '',
          fetchImpl: deps.fetchImpl,
        });

        if (action === 'list') {
          const started = Date.now();
          const filter = QB_FILTER_ENUM.includes(String(args.filter || 'all').toLowerCase())
            ? String(args.filter || 'all').toLowerCase()
            : 'all';
          const limit = Math.min(25, Math.max(1, Number(args.limit) || 10));
          const raw = await client.listTorrents({ filter: 'all', limit: 100 });
          if (raw && raw.ok === false) {
            throw makeHttpError(raw.status || 502, scrubText(raw.error || '读取 qB 队列失败', secretList, deps));
          }
          const list = extractList(raw);
          const filtered = list.filter((t) => {
            const st = String(t.state || '').toLowerCase();
            if (filter === 'all') return true;
            if (filter === 'downloading') return st.includes('dl') && !st.includes('paused') && !st.includes('stopped');
            if (filter === 'seeding') return st.includes('up');
            if (filter === 'stalled') return st === 'stalleddl';
            if (filter === 'paused') return st.includes('paused') || st.includes('stopped');
            if (filter === 'error') return st === 'error' || st === 'missingfiles';
            return true;
          });
          const torrents = filtered.slice(0, limit).map((t) => ({
            hash: String(t.hash || ''),
            name: scrubText(t.name || '', secretList, deps).slice(0, 72),
            state: String(t.state || ''),
            progressPct: Math.round((Number(t.progress) || 0) * 100),
            size: formatBytes(t.size || 0),
            dlspeed: formatSpeed(t.dlspeed || 0),
            upspeed: formatSpeed(t.upspeed || 0),
          }));
          safeRecordSuccess(db, 'qbittorrent', { latencyMs: Date.now() - started });
          return enforceCompactPayload({
            ok: true,
            action: 'list',
            filter,
            totalCount: list.length,
            matchedCount: filtered.length,
            torrents,
          });
        }

        const hashes = Array.isArray(args.hashes)
          ? [...new Set(args.hashes.map((h) => String(h || '').trim()).filter(Boolean))]
          : [];
        if (hashes.length === 0) {
          throw makeHttpError(400, `${action} 操作必须提供非空的 hashes 数组`, 'MISSING_HASHES');
        }

        if (action === 'pause') {
          const r = await client.pauseTorrents(hashes);
          if (r && r.ok === false) throw makeHttpError(r.status || 502, scrubText(r.error || '暂停失败', secretList, deps));
          return { ok: true, action: 'pause', count: hashes.length, hashes };
        }
        if (action === 'resume') {
          const r = await client.resumeTorrents(hashes);
          if (r && r.ok === false) throw makeHttpError(r.status || 502, scrubText(r.error || '恢复失败', secretList, deps));
          return { ok: true, action: 'resume', count: hashes.length, hashes };
        }

        // delete
        const deleteFiles = Boolean(args.deleteFiles);
        const r = await client.deleteTorrents(hashes, deleteFiles);
        if (r && r.ok === false) throw makeHttpError(r.status || 502, scrubText(r.error || '删除失败', secretList, deps));
        return {
          ok: true,
          action: 'delete',
          count: hashes.length,
          hashes,
          deleteFiles,
          highRiskWarning: deleteFiles
            ? '⚠️ 高危删除已执行：已同时删除种子记录及对应磁盘媒体文件，操作不可恢复。'
            : '⚠️ 高危删除已执行：已从 qBittorrent 移除种子任务（已保留本地磁盘文件）。',
        };
      },
    },

    // -------------------------------------------------------------------------
    // 8. media__endpoints_health (Read-Only, auto / low)
    // -------------------------------------------------------------------------
    {
      name: 'endpoints_health',
      title: '影音 6 端健康度与凭据配置体检',
      description:
        '检查 TMDB、WebSearch、MoviePilot、qBittorrent、Emby、OpenList 六端连接状态、协议版本、延迟、熔断状态与缺失的 vault:// 键名提示（绝不输出任何密钥明文）。',
      riskLevel: 'low',
      approvalMode: 'auto',
      inputSchema: {
        type: 'object',
        properties: {
          probeLive: {
            type: 'boolean',
            description: '是否执行实时在线探测，默认 true；设为 false 时仅读取缓存健康状态',
          },
          endpoints: {
            type: 'array',
            items: {
              type: 'string',
              enum: ENDPOINT_ENUM,
            },
            description: '可选限定要检查的端点列表，默认检查全部 6 端',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const pluginCtx = mergeCtx(callCtx);
        const res = await runEndpointsHealth(
          pluginCtx,
          {
            probeLive: args.probeLive !== false,
            endpoints: Array.isArray(args.endpoints) ? args.endpoints : undefined,
          },
          deps
        );
        return enforceCompactPayload(res);
      },
    },
  ];
}
