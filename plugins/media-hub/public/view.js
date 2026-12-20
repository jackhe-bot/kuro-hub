/**
 * Kuro Hub Plugin — Media Hub (影音中枢)
 * Lightweight Sidebar Frontend View · Apple Liquid Glass Minimalist Aesthetic
 * Strict CSP Compliance: zero inline event handlers, capture-phase image error fallback,
 * strict esc()/safeUrl(), write-only Vault secrets, clean lifecycle teardown.
 */

import { apiGet, apiPost, apiPut } from '/js/api.js';
import {
  esc,
  safeUrl,
  fmtRelative,
  fmtLatency,
  toast,
  openDrawer,
  closeDrawer,
  openModal,
  closeModal,
  confirmAction,
  copyText,
} from '/js/components.js';

const API_BASE = '/api/media-hub';
const QUEUE_POLL_MS = 15_000;
const SEARCH_DEBOUNCE_MS = 340;

const ENDPOINT_DEFAULTS = [
  { id: 'mp', name: 'MoviePilot', iconSlug: 'moviepilot', defaultProto: 'MoviePilot API' },
  { id: 'qb', name: 'qBittorrent', iconSlug: 'qbittorrent', defaultProto: 'WebUI API v2' },
  { id: 'emby', name: 'Emby', iconSlug: 'emby', defaultProto: 'Emby REST' },
  { id: 'openlist', name: 'OpenList', iconSlug: 'openlist', defaultProto: 'OpenList / AList' },
  { id: 'tmdb', name: 'TMDB', iconSlug: '', defaultProto: 'TMDB v3' },
  { id: 'websearch', name: '站外 WebSearch', iconSlug: '', defaultProto: 'L0–L2 分级检索' },
];

const VAULT_KEY_DEFS = [
  { key: 'tmdb_api', label: 'TMDB API 密钥', hint: '用于片单海报、年份与元数据消歧（支持 API Key 或 Read Access Token）' },
  { key: 'media_mp_token', label: 'MoviePilot Token', hint: 'MoviePilot 自动化追剧、订阅管理与资源洗版令牌' },
  { key: 'media_qb_password', label: 'qBittorrent 密码', hint: '与左侧 qB 用户名配对，用于实时传输速率读取与队列控制' },
  { key: 'media_emby_api_key', label: 'Emby API Key', hint: '用于全屋 Emby 媒体库盘点与最近入库展示' },
  { key: 'media_openlist_token', label: 'OpenList 令牌', hint: '用于云盘/挂载目录片源盘点与路径核验' },
  { key: 'media_websearch_api_key', label: '站外 WebSearch Key', hint: '选用 Tavily / Brave / 自定义搜索引擎时填写' },
];

const WEBSEARCH_PROVIDERS = [
  { value: 'auto', label: '自动分级（auto · 推荐）' },
  { value: 'l0_only', label: '仅内置免费源（l0_only）' },
  { value: 'searxng', label: '自建 SearXNG（searxng）' },
  { value: 'tavily', label: 'Tavily API（tavily）' },
  { value: 'brave', label: 'Brave Search API（brave）' },
  { value: 'custom', label: '自定义检索接口（custom）' },
];

const DEFAULT_CONFIG = {
  mpUrl: '',
  qbUrl: '',
  qbUsername: '',
  embyUrl: '',
  openlistUrl: '',
  webSearchProvider: 'auto',
  searxngUrl: '',
  webSearchCustomUrl: '',
};

/* ============================================================================
 * Explicit-Sized Inline SVG Icons
 * ============================================================================ */
function svgFilm(size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2.5"/><path d="M7 4v16"/><path d="M17 4v16"/><path d="M2 8.5h5"/><path d="M2 15.5h5"/><path d="M17 8.5h5"/><path d="M17 15.5h5"/></svg>`;
}

function svgSparkles(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 3v3"/><path d="M20.5 4.5h-3"/><path d="M5 17v3"/><path d="M6.5 18.5h-3"/></svg>`;
}

function svgRefresh(size = 15, spinning = false) {
  return `<svg class="${spinning ? 'mh-spin' : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`;
}

function svgSearch(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7.5"/><line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/></svg>`;
}

function svgClose(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
}

function svgDownload(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
}

function svgActivity(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>`;
}

function svgBookmark(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`;
}

function svgServer(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><line x1="7" y1="7" x2="7.01" y2="7"/><line x1="7" y1="17" x2="7.01" y2="17"/></svg>`;
}

function svgGlobe(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg>`;
}

function svgKey(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M10.85 12.15L19 4"/><path d="M18 5l2 2"/><path d="M15 8l2 2"/></svg>`;
}

function svgPause(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
}

function svgPlay(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
}

function svgTrash(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
}

function svgGauge(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 14l4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>`;
}

function svgExternal(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
}

function svgCheck(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
}

function svgCopy(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
}

/* ============================================================================
 * Pure Formatting & Normalization Helpers
 * ============================================================================ */
function isAbortError(err) {
  return Boolean(err && (err.isAbort || err.name === 'AbortError'));
}

function isVaultBound(bindingVal) {
  if (!bindingVal) return false;
  if (typeof bindingVal === 'boolean') return bindingVal;
  if (typeof bindingVal === 'object') {
    return Boolean(bindingVal.bound ?? bindingVal.exists ?? bindingVal.configured ?? bindingVal.ok);
  }
  return Boolean(bindingVal);
}

function fmtSpeed(mbps) {
  const n = Number(mbps);
  if (!Number.isFinite(n) || n <= 0) return '0.0 MB/s';
  if (n < 0.1) return `${(n * 1024).toFixed(0)} KB/s`;
  if (n >= 100) return `${n.toFixed(0)} MB/s`;
  return `${n.toFixed(1)} MB/s`;
}

function fmtGb(gb) {
  const n = Number(gb);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n >= 1024) return `${(n / 1024).toFixed(2)} TB`;
  if (n >= 100) return `${n.toFixed(0)} GB`;
  return `${n.toFixed(1)} GB`;
}

function fmtMediaType(mt) {
  const low = String(mt || '').trim().toLowerCase();
  if (low === 'movie' || low === 'film' || low === '电影') return '电影';
  if (low === 'tv' || low === 'series' || low === 'show' || low === '剧集' || low === '电视剧') return '剧集';
  if (low === 'anime' || low === '动漫') return '动漫';
  return mt ? String(mt) : '';
}

function normalizeSourceKind(source) {
  const s = String(source || '').trim().toLowerCase();
  if (s.includes('emby')) return { cls: 'src-emby', label: 'Emby' };
  if (s.includes('openlist') || s.includes('alist')) return { cls: 'src-openlist', label: 'OpenList' };
  if (s.includes('qb') || s.includes('torrent')) return { cls: 'src-qb', label: 'qB' };
  if (s.includes('mp') || s.includes('moviepilot')) return { cls: 'src-mp', label: 'MP' };
  return { cls: 'src-other', label: source ? String(source) : '本地' };
}

function normalizeEndpointStatus(ep) {
  const raw = String(ep?.status || '').trim().toLowerCase();
  if (!ep?.configured && (raw === '' || raw === 'unconfigured' || raw === 'idle')) {
    return { key: 'unconfigured', label: '未配置', dotCls: '', badgeCls: 'badge-neutral' };
  }
  if (raw === 'online' || raw === 'ok' || raw === 'healthy' || raw === 'connected') {
    return { key: 'online', label: '在线', dotCls: 'is-online', badgeCls: 'badge-ok' };
  }
  if (raw === 'degraded' || raw === 'warn' || raw === 'partial') {
    return { key: 'degraded', label: '降级', dotCls: 'is-degraded', badgeCls: 'badge-warn' };
  }
  if (raw === 'offline' || raw === 'error' || raw === 'failed' || raw === 'unreachable') {
    return { key: 'offline', label: '异常', dotCls: 'is-offline', badgeCls: 'badge-danger' };
  }
  return ep?.configured
    ? { key: 'unknown', label: '待检测', dotCls: '', badgeCls: 'badge-neutral' }
    : { key: 'unconfigured', label: '未配置', dotCls: '', badgeCls: 'badge-neutral' };
}

function classifyTorrentState(rawState) {
  const s = String(rawState || '').trim().toLowerCase();
  if (s.includes('error') || s.includes('missing') || s.includes('fail')) {
    return { kind: 'error', label: '异常', badgeCls: 'badge-danger', isPaused: false, isActive: false };
  }
  if (s.includes('paused') || s.includes('stopped')) {
    return { kind: 'paused', label: '已暂停', badgeCls: 'badge-neutral', isPaused: true, isActive: false };
  }
  if (s.includes('stalleddl') || s.includes('stalled') || s === 'queueddl') {
    return { kind: 'stalled', label: '停滞', badgeCls: 'badge-warn', isPaused: false, isActive: false };
  }
  if (s.includes('upload') || s.includes('seeding') || s.includes('complete')) {
    return { kind: 'seeding', label: '做种中', badgeCls: 'badge-ok', isPaused: false, isActive: false };
  }
  if (s.includes('download') || s.includes('metadl') || s.includes('forceddl') || s.includes('allocating')) {
    return { kind: 'downloading', label: '下载中', badgeCls: 'badge-accent', isPaused: false, isActive: true };
  }
  if (s.includes('check')) {
    return { kind: 'checking', label: '校验中', badgeCls: 'badge-indigo', isPaused: false, isActive: true };
  }
  return { kind: 'other', label: rawState ? String(rawState) : '队列中', badgeCls: 'badge-neutral', isPaused: false, isActive: false };
}

function buildPosterFallbackHtml(title) {
  return `
    <div class="mh-poster-fallback" aria-hidden="true">
      <div class="mh-poster-fallback-icon">${svgFilm(22)}</div>
      <div class="mh-poster-fallback-title">${esc(title || '暂无封面')}</div>
    </div>
  `;
}

function renderPosterMediaHtml({ posterUrl, title, bestQuality = '', mediaType = '' }) {
  const safePoster = safeUrl(String(posterUrl || ''), { allowRelative: true });
  const typeLabel = fmtMediaType(mediaType);
  return `
    <div class="mh-poster-media">
      ${
        safePoster
          ? `<img class="mh-poster-img" src="${esc(safePoster)}" alt="${esc(title || '海报')}" loading="lazy" data-mh-img="poster" data-mh-title="${esc(title || '')}" />`
          : buildPosterFallbackHtml(title)
      }
      <div class="mh-poster-top-badges">
        ${bestQuality ? `<span class="mh-quality-pill">${esc(bestQuality)}</span>` : '<span></span>'}
        ${typeLabel ? `<span class="mh-type-pill">${esc(typeLabel)}</span>` : ''}
      </div>
    </div>
  `;
}

function attachImageErrorFallback(rootEl) {
  if (!rootEl) return () => {};
  const onCaptureError = (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const kind = img.getAttribute('data-mh-img');
    if (!kind) return;

    if (kind === 'poster') {
      const parent = img.parentElement;
      if (!parent || parent.querySelector('.mh-poster-fallback')) {
        img.remove();
        return;
      }
      const title = img.getAttribute('data-mh-title') || img.alt || '';
      img.remove();
      parent.insertAdjacentHTML('afterbegin', buildPosterFallbackHtml(title));
    } else if (kind === 'icon') {
      const parent = img.parentElement;
      if (!parent) return;
      img.remove();
      parent.innerHTML = svgServer(17);
    }
  };
  rootEl.addEventListener('error', onCaptureError, true);
  return () => rootEl.removeEventListener('error', onCaptureError, true);
}

/* ============================================================================
 * Module-level Active Cleanup Tracker (supports mount/unmount AND renderView)
 * ============================================================================ */
let activeCleanupFn = null;

export async function renderView(container, ctx = {}) {
  if (typeof activeCleanupFn === 'function') {
    try {
      activeCleanupFn();
    } catch {
      // ignore previous teardown error
    }
    activeCleanupFn = null;
  }

  let destroyed = false;
  let activeTab = 'inventory'; // 'inventory' | 'queue' | 'health'

  // Overview state
  let loadingOverview = true;
  let refreshingOverview = false;
  let overviewError = '';
  let configuredAny = true;
  let configData = { ...DEFAULT_CONFIG };
  let formDraft = { ...DEFAULT_CONFIG };
  let vaultBindings = {};
  let endpoints = [];
  let qbSummary = {
    dlSpeedMbps: 0,
    upSpeedMbps: 0,
    activeCount: 0,
    stalledCount: 0,
    errorCount: 0,
    freeDiskGb: 0,
    altSpeedEnabled: false,
  };
  let subscriptions = [];
  let recentLibrary = [];

  // Tab 1: Inventory search state
  let searchQuery = '';
  let includeOpenList = true;
  let idleFilter = 'all'; // 'all' | 'recent' | 'subscriptions'
  let inventoryLoading = false;
  let inventoryError = '';
  let inventoryResult = null;
  let searchDebounceTimer = null;

  // Tab 2: Queue state
  let queueFilter = 'all'; // 'all' | 'downloading' | 'stalled' | 'error'
  let queueLoading = false;
  let queueError = '';
  let queueItems = [];
  let queueMpUrl = '';
  let queueQbUrl = '';
  let queuePollTimer = null;
  let busyHashes = new Set();
  let togglingAltSpeed = false;

  // Tab 3: Settings & health test state
  let savingConfig = false;
  let testingEndpoints = new Set();

  // AbortControllers for clean cancellation
  let overviewAbort = null;
  let inventoryAbort = null;
  let queueAbort = null;
  let drawerFallbackUnbind = null;

  const unbindHostImageErrors = attachImageErrorFallback(container);

  function abortControllerSafe(ctrl) {
    if (ctrl) {
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
    }
  }

  function jumpToAiChat(promptText) {
    const draftText = String(promptText || '').trim();
    if (typeof ctx?.navigate === 'function') {
      ctx.navigate('agent-chat', {
        ...(draftText ? { draftText } : {}),
        focusComposer: true,
      });
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.hash = '#/agent-chat';
    }
  }

  function mergeEndpoints(rawList) {
    const byId = new Map();
    if (Array.isArray(rawList)) {
      for (const item of rawList) {
        if (item && item.id) {
          byId.set(String(item.id).toLowerCase(), item);
        }
      }
    }
    return ENDPOINT_DEFAULTS.map((def) => {
      const hit = byId.get(def.id) || {};
      return {
        id: def.id,
        name: hit.name || def.name,
        iconSlug: def.iconSlug,
        configured: Boolean(hit.configured),
        status: hit.status || (hit.configured ? 'unknown' : 'unconfigured'),
        protocolVersion: hit.protocolVersion || def.defaultProto,
        latencyMs: hit.latencyMs ?? null,
        lastError: hit.lastError || '',
        missingVaultKey: hit.missingVaultKey || '',
      };
    });
  }

  /* ==========================================================================
   * Data Loaders
   * ========================================================================== */
  async function loadOverview({ silent = false } = {}) {
    if (destroyed) return;
    abortControllerSafe(overviewAbort);
    overviewAbort = new AbortController();

    if (!silent && !endpoints.length) {
      loadingOverview = true;
    } else {
      refreshingOverview = true;
    }
    overviewError = '';
    render();

    try {
      const data = await apiGet(`${API_BASE}/overview`, { signal: overviewAbort.signal });
      if (destroyed) return;

      configuredAny = Boolean(data?.configuredAny);
      configData = {
        ...DEFAULT_CONFIG,
        ...(data?.config && typeof data.config === 'object' ? data.config : {}),
      };
      formDraft = { ...configData };
      vaultBindings = data?.vaultBindings && typeof data.vaultBindings === 'object' ? data.vaultBindings : {};
      endpoints = mergeEndpoints(data?.endpoints);
      if (data?.qbSummary && typeof data.qbSummary === 'object') {
        qbSummary = {
          dlSpeedMbps: Number(data.qbSummary.dlSpeedMbps) || 0,
          upSpeedMbps: Number(data.qbSummary.upSpeedMbps) || 0,
          activeCount: Number(data.qbSummary.activeCount) || 0,
          stalledCount: Number(data.qbSummary.stalledCount) || 0,
          errorCount: Number(data.qbSummary.errorCount) || 0,
          freeDiskGb: Number(data.qbSummary.freeDiskGb) || 0,
          altSpeedEnabled: Boolean(data.qbSummary.altSpeedEnabled),
        };
      }
      subscriptions = Array.isArray(data?.subscriptions) ? data.subscriptions : [];
      recentLibrary = Array.isArray(data?.recentLibrary) ? data.recentLibrary : [];
      queueMpUrl = queueMpUrl || configData.mpUrl || '';
      queueQbUrl = queueQbUrl || configData.qbUrl || '';
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      overviewError = err?.message || '加载影音中枢总览失败';
      endpoints = endpoints.length ? endpoints : mergeEndpoints([]);
    } finally {
      if (!destroyed) {
        loadingOverview = false;
        refreshingOverview = false;
        render();
      }
    }
  }

  async function runInventorySearch(keyword = searchQuery) {
    if (destroyed) return;
    const q = String(keyword || '').trim();
    abortControllerSafe(inventoryAbort);

    if (!q) {
      inventoryLoading = false;
      inventoryError = '';
      inventoryResult = null;
      render();
      return;
    }

    inventoryAbort = new AbortController();
    inventoryLoading = true;
    inventoryError = '';
    render();

    try {
      const qs = new URLSearchParams();
      qs.set('q', q);
      qs.set('includeOpenList', includeOpenList ? '1' : '0');
      const data = await apiGet(`${API_BASE}/inventory?${qs.toString()}`, {
        signal: inventoryAbort.signal,
      });
      if (destroyed) return;
      inventoryResult = {
        query: q,
        cached: Boolean(data?.cached),
        sourcesStatus: data?.sourcesStatus && typeof data.sourcesStatus === 'object' ? data.sourcesStatus : {},
        items: Array.isArray(data?.items) ? data.items : [],
      };
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      inventoryError = err?.message || '全屋库存盘点失败';
      inventoryResult = null;
    } finally {
      if (!destroyed) {
        inventoryLoading = false;
        render();
      }
    }
  }

  async function loadQueue({ silent = false } = {}) {
    if (destroyed) return;
    abortControllerSafe(queueAbort);
    queueAbort = new AbortController();

    if (!silent) {
      queueLoading = true;
      queueError = '';
      render();
    }

    try {
      const qs = new URLSearchParams();
      qs.set('filter', queueFilter);
      const data = await apiGet(`${API_BASE}/qb/queue?${qs.toString()}`, {
        signal: queueAbort.signal,
      });
      if (destroyed) return;

      if (data?.summary && typeof data.summary === 'object') {
        qbSummary = {
          ...qbSummary,
          dlSpeedMbps: Number(data.summary.dlSpeedMbps ?? qbSummary.dlSpeedMbps) || 0,
          upSpeedMbps: Number(data.summary.upSpeedMbps ?? qbSummary.upSpeedMbps) || 0,
          activeCount: Number(data.summary.activeCount ?? qbSummary.activeCount) || 0,
          stalledCount: Number(data.summary.stalledCount ?? qbSummary.stalledCount) || 0,
          errorCount: Number(data.summary.errorCount ?? qbSummary.errorCount) || 0,
          freeDiskGb: Number(data.summary.freeDiskGb ?? qbSummary.freeDiskGb) || 0,
          altSpeedEnabled: Boolean(data.summary.altSpeedEnabled ?? qbSummary.altSpeedEnabled),
        };
      }
      queueItems = Array.isArray(data?.items) ? data.items : [];
      queueMpUrl = String(data?.mpUrl || configData.mpUrl || '');
      queueQbUrl = String(data?.qbUrl || configData.qbUrl || '');
      queueError = '';
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      queueError = err?.message || '读取 qBittorrent 传输队列失败';
    } finally {
      if (!destroyed) {
        queueLoading = false;
        render();
      }
    }
  }

  function stopQueuePolling() {
    if (queuePollTimer) {
      clearInterval(queuePollTimer);
      queuePollTimer = null;
    }
  }

  function startQueuePolling() {
    stopQueuePolling();
    queuePollTimer = setInterval(() => {
      if (destroyed || activeTab !== 'queue') {
        stopQueuePolling();
        return;
      }
      if (document.hidden) return;
      if (document.querySelector('#modalHost .modal-backdrop:not(.closing)')) return;
      loadQueue({ silent: true });
    }, QUEUE_POLL_MS);
  }

  function switchTab(nextTab) {
    if (!['inventory', 'queue', 'health'].includes(nextTab) || nextTab === activeTab) return;
    activeTab = nextTab;
    if (activeTab === 'queue') {
      loadQueue({ silent: false });
      startQueuePolling();
    } else {
      stopQueuePolling();
      abortControllerSafe(queueAbort);
    }
    render();
  }

  /* ==========================================================================
   * Interactive Actions (Drawer, Modals, Controls, Vault, Tests)
   * ========================================================================== */
  function openMediaDetailDrawer(item) {
    if (!item) return;
    const title = item.title || '未命名影片';
    const yearTxt = item.year ? String(item.year) : '';
    const origTxt = item.originalTitle && item.originalTitle !== title ? item.originalTitle : '';
    const locations = Array.isArray(item.locations) ? item.locations : [];
    const mediaTypeLabel = fmtMediaType(item.mediaType);

    const locHtml = locations.length
      ? locations
          .map((loc, idx) => {
            const src = normalizeSourceKind(loc?.source);
            const pathHint = String(loc?.pathHint || '').trim();
            return `
              <div class="mh-loc-detail-card">
                <div class="mh-loc-detail-head">
                  <span class="mh-loc-badge ${src.cls}">${esc(src.label)}</span>
                  <span class="badge badge-neutral">${esc(loc?.statusLabel || '已收录')}</span>
                </div>
                ${loc?.specs ? `<div class="mh-loc-specs">${esc(loc.specs)}</div>` : ''}
                ${
                  pathHint
                    ? `
                      <div class="mh-loc-path-row">
                        <span class="mh-loc-path">${esc(pathHint)}</span>
                        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-drawer-copy-path="${idx}" title="复制路径" aria-label="复制路径">
                          ${svgCopy(13)}
                        </button>
                      </div>
                    `
                    : ''
                }
              </div>
            `;
          })
          .join('')
      : `<div class="mh-loc-detail-card"><div class="muted" style="font-size:12.5px;">暂无详细物理路径信息</div></div>`;

    const safePoster = safeUrl(String(item.posterUrl || ''), { allowRelative: true });
    const upgradePrompt = `帮我为《${title}》${yearTxt ? `(${yearTxt})` : ''}寻找 4K 洗版片源（优先中字/高码率/杜比视界或 Remux），并结合现有全屋库存对比是否值得替换。`;

    if (typeof drawerFallbackUnbind === 'function') {
      drawerFallbackUnbind();
      drawerFallbackUnbind = null;
    }

    openDrawer({
      title,
      subtitle: [yearTxt, mediaTypeLabel, item.tmdbId ? `TMDB #${item.tmdbId}` : ''].filter(Boolean).join(' · '),
      width: 520,
      contentHtml: `
        <div class="mh-drawer-hero">
          <div class="mh-drawer-poster">
            ${
              safePoster
                ? `<img class="mh-poster-img" src="${esc(safePoster)}" alt="${esc(title)}" data-mh-img="poster" data-mh-title="${esc(title)}" />`
                : buildPosterFallbackHtml(title)
            }
          </div>
          <div class="mh-drawer-info">
            <div class="mh-drawer-title">${esc(title)}</div>
            ${origTxt ? `<div class="mh-drawer-orig">${esc(origTxt)}</div>` : ''}
            <div class="mh-drawer-tags">
              ${item.bestQuality ? `<span class="badge badge-accent">${esc(item.bestQuality)}</span>` : ''}
              ${mediaTypeLabel ? `<span class="badge badge-neutral">${esc(mediaTypeLabel)}</span>` : ''}
              ${yearTxt ? `<span class="badge badge-neutral mono">${esc(yearTxt)}</span>` : ''}
              ${item.addedAt ? `<span class="badge badge-ok">入库 ${esc(fmtRelative(item.addedAt))}</span>` : ''}
            </div>
          </div>
        </div>

        <div class="mh-drawer-section">
          <div class="mh-drawer-section-title">全屋多端库存与规格（${locations.length}）</div>
          <div class="mh-loc-detail-list">${locHtml}</div>
        </div>

        <div class="mh-drawer-cta">
          <button type="button" class="btn btn-primary" id="mhDrawerUpgradeBtn">
            ${svgSparkles(15)}
            <span>唤起 AI 找 4K 洗版源</span>
          </button>
          <button type="button" class="btn btn-tonal" id="mhDrawerAskBtn">
            <span>在聊天室继续追问</span>
          </button>
        </div>
      `,
      onMount(bodyEl, { close }) {
        drawerFallbackUnbind = attachImageErrorFallback(bodyEl);
        bodyEl.querySelector('#mhDrawerUpgradeBtn')?.addEventListener('click', () => {
          close();
          jumpToAiChat(upgradePrompt);
        });
        bodyEl.querySelector('#mhDrawerAskBtn')?.addEventListener('click', () => {
          close();
          jumpToAiChat(`关于《${title}》${yearTxt ? `(${yearTxt})` : ''}，帮我查看目前的片源质量、字幕匹配和观看建议。`);
        });
        bodyEl.addEventListener('click', (ev) => {
          const btn = ev.target.closest('[data-drawer-copy-path]');
          if (!btn) return;
          const idx = Number(btn.getAttribute('data-drawer-copy-path'));
          const p = locations[idx]?.pathHint;
          if (p) copyText(p, '物理路径已复制');
        });
      },
    });
  }

  async function handleCancelSubscription(sub) {
    if (!sub?.id) return;
    const confirmed = await confirmAction({
      title: '取消 MoviePilot 追剧订阅',
      message: `确认取消《${sub.title || sub.id}》${sub.season ? `（${sub.season}）` : ''}的自动追剧订阅吗？已下载到本地的媒体文件不会被删除。`,
      confirmLabel: '确认取消订阅',
      danger: true,
    });
    if (!confirmed || destroyed) return;

    try {
      await apiPost(`${API_BASE}/mp/subscribe/delete`, { subscribeId: sub.id });
      if (destroyed) return;
      subscriptions = subscriptions.filter((it) => String(it.id) !== String(sub.id));
      toast(`已取消《${sub.title || '订阅'}》追剧订阅`, 'ok');
      render();
    } catch (err) {
      if (!destroyed) toast(err?.message || '取消订阅失败', 'danger');
    }
  }

  async function handleTorrentToggle(item) {
    const hash = String(item?.fullHash || item?.hash8 || '').trim();
    if (!hash || busyHashes.has(hash)) return;
    const st = classifyTorrentState(item?.state);
    const action = st.isPaused ? 'resume' : 'pause';

    busyHashes.add(hash);
    render();
    try {
      await apiPost(`${API_BASE}/qb/control`, { action, hashes: [hash] });
      if (destroyed) return;
      toast(action === 'pause' ? '已暂停下载任务' : '已恢复下载任务', 'ok');
      await loadQueue({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '队列操作失败', 'danger');
    } finally {
      busyHashes.delete(hash);
      if (!destroyed) render();
    }
  }

  function openDeleteTorrentModal(item) {
    const hash = String(item?.fullHash || item?.hash8 || '').trim();
    if (!hash) return;
    const name = item?.name || hash;

    openModal({
      title: '删除传输任务',
      subtitle: '请核对是否保留已下载的本地磁盘文件',
      width: 450,
      contentHtml: `
        <div style="font-size:13px;color:var(--text-secondary);line-height:1.6;word-break:break-word;">
          即将从 qBittorrent 队列移除任务：<strong style="color:var(--text-primary);">${esc(name)}</strong>
        </div>
        <label class="mh-danger-check-box" for="mhDeleteFilesChk">
          <input type="checkbox" id="mhDeleteFilesChk" />
          <div>
            <div class="mh-danger-check-title">同时删除本地文件（高危 · 不可恢复）</div>
            <div class="mh-danger-check-sub">勾选后将永久清理磁盘上的种子数据文件；若仅想移除任务记录请保持未勾选。</div>
          </div>
        </label>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:20px;">
          <button type="button" class="btn btn-tonal" id="mhDelCancelBtn">取消</button>
          <button type="button" class="btn btn-danger" id="mhDelConfirmBtn">确认删除</button>
        </div>
      `,
      onMount(bodyEl, { close }) {
        const cancelBtn = bodyEl.querySelector('#mhDelCancelBtn');
        const confirmBtn = bodyEl.querySelector('#mhDelConfirmBtn');
        const chk = bodyEl.querySelector('#mhDeleteFilesChk');

        cancelBtn?.addEventListener('click', () => close());
        confirmBtn?.addEventListener('click', async () => {
          const deleteFiles = Boolean(chk?.checked);
          confirmBtn.disabled = true;
          confirmBtn.textContent = '删除中…';
          try {
            await apiPost(`${API_BASE}/qb/control`, {
              action: 'delete',
              hashes: [hash],
              deleteFiles,
            });
            close();
            if (!destroyed) {
              toast(deleteFiles ? '已删除任务并清理本地文件' : '已从传输队列移除任务', 'ok');
              await loadQueue({ silent: true });
            }
          } catch (err) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = '确认删除';
            if (!destroyed) toast(err?.message || '删除任务失败', 'danger');
          }
        });
      },
    });
  }

  async function handleToggleAltSpeed() {
    if (togglingAltSpeed) return;
    togglingAltSpeed = true;
    render();
    try {
      await apiPost(`${API_BASE}/qb/control`, { action: 'toggle_alt_speed' });
      if (destroyed) return;
      qbSummary.altSpeedEnabled = !qbSummary.altSpeedEnabled;
      toast(qbSummary.altSpeedEnabled ? '已开启 qBittorrent 全局限速' : '已关闭全局限速，恢复全速传输', 'ok');
      await loadQueue({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '切换限速模式失败', 'danger');
    } finally {
      togglingAltSpeed = false;
      if (!destroyed) render();
    }
  }

  async function handleTestEndpoint(endpointId) {
    const id = String(endpointId || 'all');
    if (testingEndpoints.has(id)) return;
    testingEndpoints.add(id);
    render();
    try {
      const res = await apiPost(`${API_BASE}/config/test`, { endpointId: id });
      if (destroyed) return;
      if (Array.isArray(res?.endpoints)) {
        endpoints = mergeEndpoints(res.endpoints);
      } else if (res?.endpoint && res.endpoint.id) {
        const nextMap = new Map(endpoints.map((ep) => [ep.id, ep]));
        const cur = nextMap.get(res.endpoint.id) || {};
        nextMap.set(res.endpoint.id, { ...cur, ...res.endpoint });
        endpoints = mergeEndpoints(Array.from(nextMap.values()));
      } else {
        await loadOverview({ silent: true });
      }
      const label = id === 'all' ? '全部 6 端' : endpoints.find((e) => e.id === id)?.name || id;
      toast(`${label}连通性检测已完成`, 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '连通性测试失败', 'danger');
    } finally {
      testingEndpoints.delete(id);
      if (!destroyed) render();
    }
  }

  async function handleSaveConfig(formEl) {
    if (savingConfig) return;
    const payload = {
      mpUrl: String(formEl.querySelector('#mhCfgMpUrl')?.value ?? formDraft.mpUrl ?? '').trim(),
      qbUrl: String(formEl.querySelector('#mhCfgQbUrl')?.value ?? formDraft.qbUrl ?? '').trim(),
      qbUsername: String(formEl.querySelector('#mhCfgQbUser')?.value ?? formDraft.qbUsername ?? '').trim(),
      embyUrl: String(formEl.querySelector('#mhCfgEmbyUrl')?.value ?? formDraft.embyUrl ?? '').trim(),
      openlistUrl: String(formEl.querySelector('#mhCfgOpenlistUrl')?.value ?? formDraft.openlistUrl ?? '').trim(),
      webSearchProvider: String(
        formEl.querySelector('#mhCfgWsProvider')?.value ?? formDraft.webSearchProvider ?? 'auto'
      ).trim(),
      searxngUrl: String(formEl.querySelector('#mhCfgSearxngUrl')?.value ?? formDraft.searxngUrl ?? '').trim(),
      webSearchCustomUrl: String(
        formEl.querySelector('#mhCfgWsCustomUrl')?.value ?? formDraft.webSearchCustomUrl ?? ''
      ).trim(),
    };
    formDraft = { ...payload };

    savingConfig = true;
    render();
    try {
      await apiPut(`${API_BASE}/config`, payload);
      if (destroyed) return;
      configData = { ...payload };
      toast('服务接入配置已保存', 'ok');
      await loadOverview({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存配置失败', 'danger');
    } finally {
      savingConfig = false;
      if (!destroyed) render();
    }
  }

  function openVaultSecretModal(secretKey) {
    const def = VAULT_KEY_DEFS.find((d) => d.key === secretKey) || {
      key: secretKey,
      label: secretKey,
      hint: '密钥将加密写入 Kuro Vault，界面永不回显明文。',
    };
    const alreadyBound = isVaultBound(vaultBindings[def.key]);

    openModal({
      title: alreadyBound ? `轮换密钥 · ${def.label}` : `录入密钥 · ${def.label}`,
      subtitle: `Vault 键名：vault://${def.key}`,
      width: 460,
      contentHtml: `
        <form id="mhVaultSecretForm" autocomplete="off" style="display:flex;flex-direction:column;gap:14px;">
          <div style="font-size:12.5px;color:var(--text-secondary);line-height:1.55;">
            ${esc(def.hint)}
          </div>
          ${
            alreadyBound
              ? `<div class="mh-endpoint-warn">当前已绑定 <code class="mono">vault://${esc(def.key)} · ••••••••</code>。为保障安全不展示旧明文，提交新值后将直接覆盖轮换。</div>`
              : ''
          }
          <div class="mh-field">
            <label for="mhVaultValueInput">密钥 / Token 明文（仅写入，不回显）</label>
            <input
              type="password"
              id="mhVaultValueInput"
              class="mh-input mono"
              placeholder="粘贴或输入新的密钥值…"
              autocomplete="new-password"
              spellcheck="false"
              required
            />
          </div>
          <div class="mh-field">
            <label for="mhVaultLabelInput">备注标签（可选）</label>
            <input
              type="text"
              id="mhVaultLabelInput"
              class="mh-input"
              value="${esc(def.label)}"
              maxlength="64"
            />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:4px;">
            <button type="button" class="btn btn-tonal" id="mhVaultCancelBtn">取消</button>
            <button type="submit" class="btn btn-primary" id="mhVaultSubmitBtn">加密写入 Vault</button>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        const form = bodyEl.querySelector('#mhVaultSecretForm');
        const valInput = bodyEl.querySelector('#mhVaultValueInput');
        const labelInput = bodyEl.querySelector('#mhVaultLabelInput');
        const submitBtn = bodyEl.querySelector('#mhVaultSubmitBtn');
        const cancelBtn = bodyEl.querySelector('#mhVaultCancelBtn');

        valInput?.focus();
        cancelBtn?.addEventListener('click', () => {
          if (valInput) valInput.value = '';
          close();
        });

        form?.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const value = String(valInput?.value || '').trim();
          const label = String(labelInput?.value || def.label).trim();
          if (!value) {
            toast('请输入有效的密钥值', 'warn');
            return;
          }
          // Immediately wipe plaintext from DOM input before network roundtrip completes
          if (valInput) valInput.value = '';
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = '写入中…';
          }
          try {
            await apiPost(`${API_BASE}/vault-secret`, {
              secretKey: def.key,
              value,
              label,
            });
            vaultBindings = { ...vaultBindings, [def.key]: true };
            close();
            if (!destroyed) {
              toast(`已绑定 vault://${def.key}`, 'ok');
              render();
              loadOverview({ silent: true });
            }
          } catch (err) {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = '加密写入 Vault';
            }
            if (!destroyed) toast(err?.message || '写入 Vault 凭据失败', 'danger');
          }
        });
      },
    });
  }

  /* ==========================================================================
   * Render Templates
   * ========================================================================== */
  function renderKpiStripHtml() {
    const onlineCount = endpoints.filter((ep) => normalizeEndpointStatus(ep).key === 'online').length;
    const totalCount = endpoints.length || 6;
    const issueCount = (Number(qbSummary.stalledCount) || 0) + (Number(qbSummary.errorCount) || 0);
    const taskTone = qbSummary.errorCount > 0 ? 'tone-danger' : qbSummary.stalledCount > 0 ? 'tone-warn' : 'tone-ok';
    const healthTone = onlineCount === totalCount ? 'tone-ok' : onlineCount > 0 ? 'tone-accent' : 'tone-warn';

    return `
      <section class="mh-kpi-strip" aria-label="影音中枢实时状态">
        <div class="mh-kpi-pill is-clickable" data-action="switch-tab" data-tab="queue">
          <div class="mh-kpi-meta">
            <div class="mh-kpi-label">当前下载速率</div>
            <div class="mh-kpi-value">${esc(fmtSpeed(qbSummary.dlSpeedMbps))}</div>
            <div class="mh-kpi-sub">上行 ${esc(fmtSpeed(qbSummary.upSpeedMbps))}${qbSummary.altSpeedEnabled ? ' · 限速中' : ''}</div>
          </div>
          <div class="mh-kpi-icon tone-accent">${svgDownload(17)}</div>
        </div>

        <div class="mh-kpi-pill is-clickable" data-action="switch-tab" data-tab="queue">
          <div class="mh-kpi-meta">
            <div class="mh-kpi-label">活跃与异常任务</div>
            <div class="mh-kpi-value">${esc(String(qbSummary.activeCount || 0))} <span class="muted" style="font-size:13px;font-weight:600;">/ ${esc(String(issueCount))} 异常</span></div>
            <div class="mh-kpi-sub">停滞 ${esc(String(qbSummary.stalledCount || 0))} · 报错 ${esc(String(qbSummary.errorCount || 0))}</div>
          </div>
          <div class="mh-kpi-icon ${taskTone}">${svgActivity(17)}</div>
        </div>

        <div class="mh-kpi-pill is-clickable" data-action="focus-subscriptions">
          <div class="mh-kpi-meta">
            <div class="mh-kpi-label">MP 追剧订阅</div>
            <div class="mh-kpi-value">${esc(String(subscriptions.length))}</div>
            <div class="mh-kpi-sub">MoviePilot 自动追更与洗版</div>
          </div>
          <div class="mh-kpi-icon tone-indigo">${svgBookmark(17)}</div>
        </div>

        <div class="mh-kpi-pill is-clickable" data-action="switch-tab" data-tab="health">
          <div class="mh-kpi-meta">
            <div class="mh-kpi-label">6 端在线汇总</div>
            <div class="mh-kpi-value">${esc(String(onlineCount))} / ${esc(String(totalCount))}</div>
            <div class="mh-kpi-sub">点击检查各端连通与延迟</div>
          </div>
          <div class="mh-kpi-icon ${healthTone}">${svgServer(17)}</div>
        </div>
      </section>
    `;
  }

  function renderOnboardingHtml() {
    const tmdbBound = isVaultBound(vaultBindings.tmdb_api);
    return `
      <section class="mh-onboarding" aria-label="首次接入向导">
        <div class="mh-onboarding-head">
          <div>
            <div class="mh-onboarding-title">
              ${svgSparkles(16)}
              <span>3 步完成全屋影音中枢接入</span>
            </div>
            <div class="mh-onboarding-desc">
              当前尚未配置内网影音服务地址。按顺序完成以下轻量配置，即可一键盘点 Emby、OpenList、MoviePilot 与 qBittorrent。
            </div>
          </div>
          <span class="badge badge-accent">Zero-Config 向导</span>
        </div>

        <div class="mh-onboarding-grid">
          <div class="mh-step-card ${tmdbBound ? 'is-done' : ''}">
            <div>
              <div class="mh-step-top">
                <span class="mh-step-num">${tmdbBound ? svgCheck(13) : '1'}</span>
                <span class="badge ${tmdbBound ? 'badge-ok' : 'badge-warn'}">${tmdbBound ? '已就绪' : '待绑定'}</span>
              </div>
              <div class="mh-step-title">核验 TMDB 元数据凭据</div>
              <div class="mh-step-desc">
                ${
                  tmdbBound
                    ? '已自动检测到 <code class="mono">vault://tmdb_api</code> 绑定就绪，海报与影片信息可直接解析。'
                    : '绑定 <code class="mono">vault://tmdb_api</code> 后，AI 与搜索卡片即可展示高清海报与年份元数据。'
                }
              </div>
            </div>
            <div class="mh-step-actions">
              ${
                tmdbBound
                  ? `<span class="badge badge-ok mono">vault://tmdb_api · ••••••••</span>`
                  : `<button type="button" class="btn btn-primary btn-sm" data-action="open-vault" data-secret-key="tmdb_api">${svgKey(13)}<span>一键录入 TMDB Key</span></button>`
              }
            </div>
          </div>

          <div class="mh-step-card">
            <div>
              <div class="mh-step-top">
                <span class="mh-step-num">2</span>
                <span class="badge badge-neutral">内网接入</span>
              </div>
              <div class="mh-step-title">填写 MP / Emby / qB 地址并测通</div>
              <div class="mh-step-desc">
                前往「服务健康与接入」填入内网服务 URL 与对应 Vault 令牌，点击单端测试验证延迟与协议版本。
              </div>
            </div>
            <div class="mh-step-actions">
              <button type="button" class="btn btn-accent-outline btn-sm" data-action="switch-tab" data-tab="health">
                前往配置与测通 →
              </button>
            </div>
          </div>

          <div class="mh-step-card">
            <div>
              <div class="mh-step-top">
                <span class="mh-step-num">3</span>
                <span class="badge badge-indigo">AI 找片体验</span>
              </div>
              <div class="mh-step-title">让 AI 推荐并核验今晚片单</div>
              <div class="mh-step-desc">
                无需复杂检索语法，直接唤起聊天室让 AI 查全屋库存、找 4K 洗版源或推荐一部今晚看的科幻片。
              </div>
            </div>
            <div class="mh-step-actions">
              <button type="button" class="btn btn-primary btn-sm" data-action="ai-scifi">
                ${svgSparkles(13)}<span>找一部今晚看的科幻片</span>
              </button>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  function renderInventorySearchResultsHtml() {
    if (inventoryLoading) {
      return `
        <div class="mh-skeleton-grid" aria-busy="true">
          ${Array.from({ length: 6 }, () => `
            <div class="mh-skeleton-poster">
              <div class="mh-skeleton-media"></div>
              <div class="mh-skeleton-line" style="width:74%;"></div>
              <div class="mh-skeleton-line" style="width:48%;"></div>
            </div>
          `).join('')}
        </div>
      `;
    }

    if (inventoryError) {
      return `
        <div class="mh-empty-card">
          <div class="mh-empty-title">盘点请求失败</div>
          <div class="mh-empty-desc">${esc(inventoryError)}</div>
          <div class="mh-empty-actions">
            <button type="button" class="btn btn-tonal btn-sm" data-action="retry-search">重试盘点</button>
          </div>
        </div>
      `;
    }

    const items = inventoryResult?.items || [];
    const sourcesStatus = inventoryResult?.sourcesStatus || {};
    const sourceChips = Object.entries(sourcesStatus)
      .map(([srcKey, stVal]) => {
        const src = normalizeSourceKind(srcKey);
        const stStr = typeof stVal === 'string' ? stVal : stVal?.status || (stVal?.ok ? 'ok' : 'error');
        const ok = ['ok', 'online', 'hit', 'success'].includes(String(stStr).toLowerCase());
        return `<span class="mh-source-pill"><span class="mh-status-dot ${ok ? 'is-online' : 'is-offline'}"></span>${esc(src.label)}</span>`;
      })
      .join('');

    if (!items.length) {
      return `
        <div class="mh-empty-card">
          <div class="mh-empty-title">全屋暂未找到「${esc(searchQuery)}」</div>
          <div class="mh-empty-desc">已并发检索 Emby、qBittorrent、MoviePilot${includeOpenList ? ' 及 OpenList 网盘' : ''}。可以直接让 AI 去站外找高码率资源并一键下发订阅。</div>
          <div class="mh-empty-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="ai-search-current">
              ${svgSparkles(14)}<span>让 AI 找《${esc(searchQuery)}》片源</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" data-action="clear-search">清空搜索</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="mh-section">
        <div class="mh-section-head">
          <div class="mh-section-title">
            <span>全屋并发盘点结果</span>
            <span class="badge badge-accent mono">${esc(String(items.length))}</span>
            ${inventoryResult?.cached ? '<span class="badge badge-neutral">缓存命中</span>' : '<span class="badge badge-ok">实时盘点</span>'}
          </div>
          <div class="mh-source-status-bar">${sourceChips}</div>
        </div>

        <div class="mh-poster-grid">
          ${items
            .map((item, idx) => {
              const locs = Array.isArray(item.locations) ? item.locations : [];
              const locBadges = locs
                .map((loc) => {
                  const src = normalizeSourceKind(loc?.source);
                  return `<span class="mh-loc-badge ${src.cls}" title="${esc(loc?.statusLabel || src.label)}">${esc(src.label)}</span>`;
                })
                .join('');
              return `
                <article class="mh-poster-card is-clickable" data-action="open-inventory-item" data-idx="${idx}" tabindex="0" role="button" aria-label="查看 ${esc(item.title || '影片')} 库存详情">
                  ${renderPosterMediaHtml({
                    posterUrl: item.posterUrl,
                    title: item.title,
                    bestQuality: item.bestQuality,
                    mediaType: item.mediaType,
                  })}
                  <div class="mh-poster-body">
                    <div class="mh-poster-title" title="${esc(item.title || '')}">${esc(item.title || '未命名影片')}</div>
                    <div class="mh-poster-meta">
                      <span class="truncate">${esc(item.originalTitle && item.originalTitle !== item.title ? item.originalTitle : fmtMediaType(item.mediaType) || '影片')}</span>
                      <span class="mono">${esc(item.year || '—')}</span>
                    </div>
                    <div class="mh-loc-badges">${locBadges || '<span class="mh-loc-badge src-other">已命中</span>'}</div>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  function renderIdleCatalogHtml() {
    const showSubs = idleFilter === 'all' || idleFilter === 'subscriptions';
    const showRecent = idleFilter === 'all' || idleFilter === 'recent';

    if (!subscriptions.length && !recentLibrary.length) {
      if (!configuredAny) return '';
      return `
        <div class="mh-empty-card">
          <div class="mh-empty-title">片库与订阅列表当前为空</div>
          <div class="mh-empty-desc">可在上方搜索框直接输入片名做全屋盘点，或前往聊天室让 AI 帮你推荐并自动添加追剧订阅。</div>
          <div class="mh-empty-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="ai-find-movie">
              ${svgSparkles(14)}<span>去聊天室让 AI 找片</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" data-action="switch-tab" data-tab="health">
              检查服务连通状态
            </button>
          </div>
        </div>
      `;
    }

    const subsHtml = showSubs
      ? `
        <section class="mh-section" id="mhSubscriptionsSection">
          <div class="mh-section-head">
            <div class="mh-section-title">
              <span>MP 追剧订阅</span>
              <span class="badge badge-indigo mono">${esc(String(subscriptions.length))}</span>
            </div>
            <span class="mh-section-sub">MoviePilot 正在自动追踪更新与洗版</span>
          </div>
          ${
            subscriptions.length
              ? `
                <div class="mh-poster-grid">
                  ${subscriptions
                    .map((sub, idx) => `
                      <article class="mh-poster-card is-clickable" data-action="open-sub-item" data-idx="${idx}">
                        ${renderPosterMediaHtml({
                          posterUrl: sub.posterUrl,
                          title: sub.title,
                          bestQuality: sub.season || '',
                          mediaType: sub.mediaType || 'tv',
                        })}
                        <div class="mh-poster-body">
                          <div class="mh-poster-title" title="${esc(sub.title || '')}">${esc(sub.title || '未命名订阅')}</div>
                          <div class="mh-poster-meta">
                            <span class="mh-loc-badge src-mp">${esc(sub.state || '追剧中')}</span>
                            <span class="mono">${esc(sub.year || '—')}</span>
                          </div>
                          <div class="mh-sub-footer">
                            <span class="mh-sub-progress">${esc(sub.progress || '监控中')}</span>
                            <button type="button" class="btn btn-ghost btn-sm" style="height:24px;padding:0 7px;font-size:11px;color:var(--danger-text);" data-action="cancel-sub" data-idx="${idx}">
                              取消订阅
                            </button>
                          </div>
                        </div>
                      </article>
                    `)
                    .join('')}
                </div>
              `
              : `<div class="mh-empty-card" style="padding:22px;"><div class="mh-empty-desc">暂无 MoviePilot 追剧订阅</div></div>`
          }
        </section>
      `
      : '';

    const recentHtml = showRecent
      ? `
        <section class="mh-section">
          <div class="mh-section-head">
            <div class="mh-section-title">
              <span>Emby 最近入库</span>
              <span class="badge badge-ok mono">${esc(String(recentLibrary.length))}</span>
            </div>
            <span class="mh-section-sub">点击海报查看规格详情或唤起 AI 洗版</span>
          </div>
          ${
            recentLibrary.length
              ? `
                <div class="mh-poster-grid">
                  ${recentLibrary
                    .map((lib, idx) => `
                      <article class="mh-poster-card is-clickable" data-action="open-recent-item" data-idx="${idx}" tabindex="0" role="button">
                        ${renderPosterMediaHtml({
                          posterUrl: lib.posterUrl,
                          title: lib.title,
                          bestQuality: lib.specs || '',
                          mediaType: lib.mediaType,
                        })}
                        <div class="mh-poster-body">
                          <div class="mh-poster-title" title="${esc(lib.title || '')}">${esc(lib.title || '未命名影片')}</div>
                          <div class="mh-poster-meta">
                            <span>${esc(lib.addedAt ? fmtRelative(lib.addedAt) : '已入库')}</span>
                            <span class="mono">${esc(lib.year || '—')}</span>
                          </div>
                          <div class="mh-loc-badges">
                            <span class="mh-loc-badge src-emby">Emby</span>
                          </div>
                        </div>
                      </article>
                    `)
                    .join('')}
                </div>
              `
              : `<div class="mh-empty-card" style="padding:22px;"><div class="mh-empty-desc">暂无 Emby 最近入库记录</div></div>`
          }
        </section>
      `
      : '';

    return `${subsHtml}${recentHtml}`;
  }

  function renderInventoryTabHtml() {
    const hasQuery = Boolean(String(searchQuery || '').trim());
    return `
      ${!configuredAny && !loadingOverview ? renderOnboardingHtml() : ''}

      <div class="mh-search-bar-card">
        <div class="mh-search-input-wrap">
          <span class="mh-search-ico">${svgSearch(16)}</span>
          <input
            type="search"
            id="mhInventorySearch"
            class="mh-search-input"
            placeholder="输入片名、剧名或英文原名，全屋并发盘点（回车立即查）…"
            value="${esc(searchQuery)}"
            autocomplete="off"
          />
          ${
            hasQuery
              ? `<button type="button" class="mh-search-clear" data-action="clear-search" aria-label="清空搜索">${svgClose(13)}</button>`
              : ''
          }
        </div>
        <div class="mh-search-tools">
          <label class="mh-toggle" for="mhIncludeOpenListToggle">
            <input type="checkbox" id="mhIncludeOpenListToggle" ${includeOpenList ? 'checked' : ''} />
            <span class="mh-toggle-track" aria-hidden="true"></span>
            <span>包含 OpenList 网盘</span>
          </label>
          <button type="button" class="btn btn-tonal btn-sm" data-action="trigger-search">立即盘点</button>
        </div>
      </div>

      ${
        !hasQuery
          ? `
            <div class="mh-chip-row">
              <div class="mh-chips" role="tablist" aria-label="快捷筛选">
                <button type="button" class="mh-chip ${idleFilter === 'all' ? 'is-active' : ''}" data-action="idle-filter" data-filter="all">全部概览</button>
                <button type="button" class="mh-chip ${idleFilter === 'recent' ? 'is-active' : ''}" data-action="idle-filter" data-filter="recent">最近入库 (${esc(String(recentLibrary.length))})</button>
                <button type="button" class="mh-chip ${idleFilter === 'subscriptions' ? 'is-active' : ''}" data-action="idle-filter" data-filter="subscriptions">MP 追剧订阅 (${esc(String(subscriptions.length))})</button>
              </div>
              <span class="muted" style="font-size:11.5px;">点击任意海报卡片查看路径规格或找 4K 洗版源</span>
            </div>
          `
          : ''
      }

      ${hasQuery ? renderInventorySearchResultsHtml() : renderIdleCatalogHtml()}
    `;
  }

  function renderQueueTabHtml() {
    const safeMp = safeUrl(queueMpUrl || configData.mpUrl);
    const safeQb = safeUrl(queueQbUrl || configData.qbUrl);
    const filters = [
      { id: 'all', label: '全部' },
      { id: 'downloading', label: '下载中' },
      { id: 'stalled', label: '停滞' },
      { id: 'error', label: '异常' },
    ];

    return `
      <div class="mh-queue-toolbar">
        <div class="mh-speed-capsules">
          <span class="mh-metric-capsule is-dl">下行 <strong>${esc(fmtSpeed(qbSummary.dlSpeedMbps))}</strong></span>
          <span class="mh-metric-capsule is-up">上行 <strong>${esc(fmtSpeed(qbSummary.upSpeedMbps))}</strong></span>
          <span class="mh-metric-capsule">磁盘余量 <strong>${esc(fmtGb(qbSummary.freeDiskGb))}</strong></span>
          <button
            type="button"
            class="btn btn-sm mh-alt-speed-btn ${qbSummary.altSpeedEnabled ? 'is-active' : 'btn-tonal'}"
            data-action="toggle-alt-speed"
            ${togglingAltSpeed ? 'disabled' : ''}
          >
            ${svgGauge(14)}
            <span>${qbSummary.altSpeedEnabled ? '全局限速：已开启' : '全局限速：关闭'}</span>
          </button>
        </div>

        <div class="mh-queue-links">
          ${
            safeMp
              ? `<a class="btn btn-ghost btn-sm" href="${esc(safeMp)}" target="_blank" rel="noopener noreferrer"><span>在新标签页打开 MoviePilot</span>${svgExternal(12)}</a>`
              : ''
          }
          ${
            safeQb
              ? `<a class="btn btn-ghost btn-sm" href="${esc(safeQb)}" target="_blank" rel="noopener noreferrer"><span>打开 qBittorrent</span>${svgExternal(12)}</a>`
              : ''
          }
        </div>
      </div>

      <div class="mh-chip-row">
        <div class="mh-chips" role="tablist" aria-label="队列筛选">
          ${filters
            .map(
              (f) => `<button type="button" class="mh-chip ${queueFilter === f.id ? 'is-active' : ''}" data-action="queue-filter" data-filter="${f.id}">${esc(f.label)}</button>`
            )
            .join('')}
        </div>
        <span class="muted" style="font-size:11.5px;">每 15 秒轻量自动同步 · 共 ${esc(String(queueItems.length))} 项</span>
      </div>

      ${
        queueLoading && !queueItems.length
          ? `<div class="mh-empty-card"><div class="mh-empty-desc">正在读取 qBittorrent 传输队列…</div></div>`
          : queueError
            ? `
              <div class="mh-empty-card">
                <div class="mh-empty-title">无法获取传输队列</div>
                <div class="mh-empty-desc">${esc(queueError)}</div>
                <div class="mh-empty-actions">
                  <button type="button" class="btn btn-tonal btn-sm" data-action="retry-queue">重试读取</button>
                  <button type="button" class="btn btn-accent-outline btn-sm" data-action="switch-tab" data-tab="health">检查 qBittorrent 配置</button>
                </div>
              </div>
            `
            : !queueItems.length
              ? `
                <div class="mh-empty-card">
                  <div class="mh-empty-title">当前筛选下没有传输任务</div>
                  <div class="mh-empty-desc">队列清爽空闲。如需下载新片或洗版，可随时前往聊天室让 AI 检索磁力/PT 资源并自动推送至下载器。</div>
                  <div class="mh-empty-actions">
                    <button type="button" class="btn btn-primary btn-sm" data-action="ai-find-movie">${svgSparkles(14)}<span>去聊天室让 AI 找片</span></button>
                  </div>
                </div>
              `
              : `
                <div class="mh-queue-list">
                  ${queueItems
                    .map((item, idx) => {
                      const st = classifyTorrentState(item.state);
                      const pct = Math.max(0, Math.min(100, Number(item.progressPct) || 0));
                      const fillCls =
                        st.kind === 'error'
                          ? 'is-error'
                          : st.kind === 'stalled'
                            ? 'is-stalled'
                            : pct >= 100
                              ? 'is-done'
                              : st.isActive
                                ? 'is-active'
                                : '';
                      const hashKey = String(item.fullHash || item.hash8 || '');
                      const busy = busyHashes.has(hashKey);
                      return `
                        <div class="mh-torrent-row">
                          <div class="mh-torrent-top">
                            <div class="mh-torrent-title-wrap">
                              <div class="mh-torrent-name" title="${esc(item.name || '')}">${esc(item.name || hashKey)}</div>
                              <div class="mh-torrent-tags">
                                <span class="badge ${st.badgeCls}">${esc(st.label)}</span>
                                ${item.category ? `<span class="badge badge-indigo">${esc(item.category)}</span>` : ''}
                                ${item.hash8 ? `<span class="badge badge-neutral mono">${esc(item.hash8)}</span>` : ''}
                              </div>
                            </div>
                            <div class="mh-torrent-actions">
                              <button
                                type="button"
                                class="btn btn-tonal btn-sm"
                                data-action="torrent-toggle"
                                data-idx="${idx}"
                                ${busy ? 'disabled' : ''}
                                title="${st.isPaused ? '恢复下载' : '暂停下载'}"
                              >
                                ${st.isPaused ? svgPlay(13) : svgPause(13)}
                                <span>${st.isPaused ? '恢复' : '暂停'}</span>
                              </button>
                              <button
                                type="button"
                                class="btn btn-danger btn-icon btn-sm"
                                data-action="torrent-delete"
                                data-idx="${idx}"
                                ${busy ? 'disabled' : ''}
                                title="删除任务"
                                aria-label="删除任务"
                              >
                                ${svgTrash(13)}
                              </button>
                            </div>
                          </div>

                          <div class="mh-progress-wrap">
                            <div class="mh-progress-track">
                              <div class="mh-progress-fill ${fillCls}" style="width:${pct.toFixed(1)}%;"></div>
                            </div>
                            <span class="mh-progress-pct">${pct.toFixed(1)}%</span>
                          </div>

                          <div class="mh-torrent-metrics">
                            <span>体积 <strong class="mono">${esc(fmtGb(item.sizeGb))}</strong></span>
                            <span>下行 <strong class="mono">${esc(fmtSpeed(item.dlSpeedMbps))}</strong></span>
                            <span>上行 <strong class="mono">${esc(fmtSpeed(item.upSpeedMbps))}</strong></span>
                            <span>预计剩余 <strong class="mono">${esc(item.etaText || '—')}</strong></span>
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              `
      }
    `;
  }

  function renderServiceIconHtml(ep) {
    if (ep.iconSlug) {
      return `<img src="${esc(`/i/${ep.iconSlug}`)}" alt="${esc(ep.name)}" loading="lazy" data-mh-img="icon" />`;
    }
    if (ep.id === 'tmdb') return svgFilm(18);
    if (ep.id === 'websearch') return svgGlobe(18);
    return svgServer(17);
  }

  function renderHealthTabHtml() {
    const provider = String(formDraft.webSearchProvider || 'auto');
    const showSearxng = provider === 'searxng' || provider === 'auto';
    const showCustomWs = provider === 'custom';
    const testingAll = testingEndpoints.has('all');

    return `
      <section class="mh-section">
        <div class="mh-section-head">
          <div class="mh-section-title">
            <span>6 端服务健康度</span>
          </div>
          <button type="button" class="btn btn-tonal btn-sm" data-action="test-endpoint" data-endpoint-id="all" ${testingAll ? 'disabled' : ''}>
            ${svgRefresh(13, testingAll)}
            <span>${testingAll ? '全端检测中…' : '全端连通测试'}</span>
          </button>
        </div>

        <div class="mh-endpoints-grid">
          ${endpoints
            .map((ep) => {
              const st = normalizeEndpointStatus(ep);
              const testing = testingEndpoints.has(ep.id) || testingAll;
              return `
                <article class="mh-endpoint-card">
                  <div class="mh-endpoint-head">
                    <div class="mh-endpoint-id">
                      <div class="mh-service-icon">${renderServiceIconHtml(ep)}</div>
                      <div style="min-width:0;">
                        <div class="mh-endpoint-name truncate">${esc(ep.name)}</div>
                        <div class="mh-endpoint-proto truncate">${esc(ep.protocolVersion || '—')}</div>
                      </div>
                    </div>
                    <span class="badge ${st.badgeCls}">
                      <span class="mh-status-dot ${st.dotCls}" style="width:6px;height:6px;box-shadow:none;"></span>
                      ${esc(st.label)}
                    </span>
                  </div>

                  <div class="mh-endpoint-meta">
                    <span>延迟 <strong class="mono">${esc(fmtLatency(ep.latencyMs))}</strong></span>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      data-action="test-endpoint"
                      data-endpoint-id="${esc(ep.id)}"
                      ${testing ? 'disabled' : ''}
                    >
                      ${testing ? '测试中…' : '单端测试'}
                    </button>
                  </div>

                  ${
                    ep.missingVaultKey
                      ? `<div class="mh-endpoint-warn">缺少凭据：<code class="mono">vault://${esc(ep.missingVaultKey)}</code></div>`
                      : ''
                  }
                  ${
                    ep.lastError
                      ? `<div class="mh-endpoint-err">${esc(ep.lastError)}</div>`
                      : ''
                  }
                </article>
              `;
            })
            .join('')}
        </div>
      </section>

      <div class="mh-settings-split">
        <form class="mh-panel-card" id="mhConfigForm" autocomplete="off">
          <div class="mh-panel-head">
            <div>
              <div class="mh-panel-title">内网服务接入配置</div>
              <div class="mh-panel-desc">仅保存服务端点地址与检索策略，敏感密钥一律交由右侧 Vault 加密托管。</div>
            </div>
          </div>

          <div class="mh-form-grid">
            <div class="mh-field">
              <label for="mhCfgMpUrl">MoviePilot 地址</label>
              <input id="mhCfgMpUrl" name="mpUrl" type="url" class="mh-input mono" placeholder="http://192.168.1.10:3000" value="${esc(formDraft.mpUrl)}" />
            </div>

            <div class="mh-field">
              <label for="mhCfgEmbyUrl">Emby 地址</label>
              <input id="mhCfgEmbyUrl" name="embyUrl" type="url" class="mh-input mono" placeholder="http://192.168.1.10:8096" value="${esc(formDraft.embyUrl)}" />
            </div>

            <div class="mh-field">
              <label for="mhCfgQbUrl">qBittorrent 地址</label>
              <input id="mhCfgQbUrl" name="qbUrl" type="url" class="mh-input mono" placeholder="http://192.168.1.10:8080" value="${esc(formDraft.qbUrl)}" />
            </div>

            <div class="mh-field">
              <label for="mhCfgQbUser">qBittorrent 用户名</label>
              <input id="mhCfgQbUser" name="qbUsername" type="text" class="mh-input mono" placeholder="admin" value="${esc(formDraft.qbUsername)}" />
            </div>

            <div class="mh-field">
              <label for="mhCfgOpenlistUrl">OpenList 地址</label>
              <input id="mhCfgOpenlistUrl" name="openlistUrl" type="url" class="mh-input mono" placeholder="http://192.168.1.10:5244" value="${esc(formDraft.openlistUrl)}" />
            </div>

            <div class="mh-field">
              <label for="mhCfgWsProvider">站外 WebSearch 层级</label>
              <select id="mhCfgWsProvider" name="webSearchProvider" class="mh-select">
                ${WEBSEARCH_PROVIDERS.map(
                  (opt) => `<option value="${esc(opt.value)}" ${provider === opt.value ? 'selected' : ''}>${esc(opt.label)}</option>`
                ).join('')}
              </select>
            </div>

            ${
              showSearxng
                ? `
                  <div class="mh-field is-full">
                    <label for="mhCfgSearxngUrl">SearXNG 实例地址（可选）</label>
                    <input id="mhCfgSearxngUrl" name="searxngUrl" type="url" class="mh-input mono" placeholder="http://192.168.1.10:8888" value="${esc(formDraft.searxngUrl)}" />
                  </div>
                `
                : ''
            }

            ${
              showCustomWs
                ? `
                  <div class="mh-field is-full">
                    <label for="mhCfgWsCustomUrl">自定义 WebSearch 接口 URL</label>
                    <input id="mhCfgWsCustomUrl" name="webSearchCustomUrl" type="url" class="mh-input mono" placeholder="https://search.example.com/api/query" value="${esc(formDraft.webSearchCustomUrl)}" />
                  </div>
                `
                : ''
            }
          </div>

          <div class="mh-form-actions">
            <button type="button" class="btn btn-tonal btn-sm" data-action="reset-config" ${savingConfig ? 'disabled' : ''}>重置</button>
            <button type="submit" class="btn btn-primary btn-sm" ${savingConfig ? 'disabled' : ''}>${savingConfig ? '保存中…' : '保存接入配置'}</button>
          </div>
        </form>

        <section class="mh-panel-card" aria-label="Vault 凭据绑定">
          <div class="mh-panel-head">
            <div>
              <div class="mh-panel-title">Vault 凭据绑定（零明文）</div>
              <div class="mh-panel-desc">支持仅写入录入与密钥轮换，前端与列表绝不回显明文。</div>
            </div>
          </div>

          <div class="mh-vault-list">
            ${VAULT_KEY_DEFS.map((def) => {
              const bound = isVaultBound(vaultBindings[def.key]);
              return `
                <div class="mh-vault-row">
                  <div class="mh-vault-info">
                    <div class="mh-vault-label">${esc(def.label)}</div>
                    <div class="mh-vault-mask ${bound ? 'is-bound' : ''}">
                      ${bound ? `已绑定 vault://${esc(def.key)} · ••••••••` : `未绑定 · vault://${esc(def.key)}`}
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn ${bound ? 'btn-tonal' : 'btn-accent-outline'} btn-sm"
                    data-action="open-vault"
                    data-secret-key="${esc(def.key)}"
                  >
                    ${svgKey(13)}
                    <span>${bound ? '轮换密钥' : '录入密钥'}</span>
                  </button>
                </div>
              `;
            }).join('')}
          </div>
        </section>
      </div>
    `;
  }

  function render() {
    if (destroyed) return;

    // Preserve active search input focus & caret across rerenders
    const activeEl = document.activeElement;
    const preserveSearchFocus = activeEl && activeEl.id === 'mhInventorySearch';
    const selStart = preserveSearchFocus ? activeEl.selectionStart : null;
    const selEnd = preserveSearchFocus ? activeEl.selectionEnd : null;

    const issueCount = (Number(qbSummary.stalledCount) || 0) + (Number(qbSummary.errorCount) || 0);
    const queueBadgeCls = qbSummary.errorCount > 0 ? 'is-danger' : qbSummary.stalledCount > 0 ? 'is-warn' : '';
    const queueBadgeNum = issueCount > 0 ? issueCount : qbSummary.activeCount > 0 ? qbSummary.activeCount : 0;

    let tabBodyHtml = '';
    if (loadingOverview && !endpoints.length) {
      tabBodyHtml = `
        <div class="mh-skeleton-grid" aria-busy="true">
          ${Array.from({ length: 6 }, () => `
            <div class="mh-skeleton-poster">
              <div class="mh-skeleton-media"></div>
              <div class="mh-skeleton-line" style="width:72%;"></div>
              <div class="mh-skeleton-line" style="width:46%;"></div>
            </div>
          `).join('')}
        </div>
      `;
    } else if (overviewError && !endpoints.length) {
      tabBodyHtml = `
        <div class="mh-empty-card">
          <div class="mh-empty-title">加载影音中枢失败</div>
          <div class="mh-empty-desc">${esc(overviewError)}</div>
          <div class="mh-empty-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="refresh-all">重新加载</button>
          </div>
        </div>
      `;
    } else if (activeTab === 'inventory') {
      tabBodyHtml = renderInventoryTabHtml();
    } else if (activeTab === 'queue') {
      tabBodyHtml = renderQueueTabHtml();
    } else {
      tabBodyHtml = renderHealthTabHtml();
    }

    container.innerHTML = `
      <div class="mh-shell">
        <header class="mh-header">
          <div class="mh-title-group">
            <div class="mh-brand-mark">${svgFilm(20)}</div>
            <div class="mh-title-text">
              <h1 class="mh-title">影音中枢</h1>
              <div class="mh-subtitle">全屋库存速查 · 轻量传输控制 · 6 端健康与 Vault 接入</div>
            </div>
          </div>

          <div class="mh-header-controls">
            <div class="mh-segmented" role="tablist" aria-label="影音中枢功能切换">
              <button type="button" class="mh-seg-btn ${activeTab === 'inventory' ? 'is-active' : ''}" role="tab" aria-selected="${activeTab === 'inventory'}" data-action="switch-tab" data-tab="inventory">
                全屋库存速查
              </button>
              <button type="button" class="mh-seg-btn ${activeTab === 'queue' ? 'is-active' : ''}" role="tab" aria-selected="${activeTab === 'queue'}" data-action="switch-tab" data-tab="queue">
                <span>传输队列控制</span>
                ${queueBadgeNum > 0 ? `<span class="mh-seg-count ${queueBadgeCls}">${esc(String(queueBadgeNum))}</span>` : ''}
              </button>
              <button type="button" class="mh-seg-btn ${activeTab === 'health' ? 'is-active' : ''}" role="tab" aria-selected="${activeTab === 'health'}" data-action="switch-tab" data-tab="health">
                服务健康与接入
              </button>
            </div>

            <button type="button" class="btn btn-primary btn-sm" data-action="ai-find-movie">
              ${svgSparkles(14)}
              <span>去聊天室让 AI 找片</span>
            </button>

            <button
              type="button"
              class="btn btn-tonal btn-icon btn-sm"
              data-action="refresh-all"
              title="刷新数据"
              aria-label="刷新数据"
              ${refreshingOverview ? 'disabled' : ''}
            >
              ${svgRefresh(15, refreshingOverview)}
            </button>
          </div>
        </header>

        ${renderKpiStripHtml()}

        <main class="mh-section" aria-live="polite">
          ${tabBodyHtml}
        </main>
      </div>
    `;

    if (preserveSearchFocus) {
      const nextInput = container.querySelector('#mhInventorySearch');
      if (nextInput) {
        nextInput.focus();
        if (typeof selStart === 'number' && typeof selEnd === 'number') {
          try {
            nextInput.setSelectionRange(selStart, selEnd);
          } catch {
            // ignore selection errors
          }
        }
      }
    }
  }

  /* ==========================================================================
   * Delegated Event Handlers (Zero Inline Attributes)
   * ========================================================================== */
  const onContainerClick = (e) => {
    if (destroyed) return;
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl || !container.contains(actionEl)) return;

    const action = actionEl.getAttribute('data-action');
    if (action === 'cancel-sub') {
      e.stopPropagation();
      const idx = Number(actionEl.getAttribute('data-idx'));
      handleCancelSubscription(subscriptions[idx]);
      return;
    }

    switch (action) {
      case 'switch-tab':
        switchTab(actionEl.getAttribute('data-tab'));
        break;
      case 'focus-subscriptions':
        if (activeTab !== 'inventory') {
          activeTab = 'inventory';
          stopQueuePolling();
        }
        searchQuery = '';
        idleFilter = 'subscriptions';
        render();
        break;
      case 'ai-find-movie':
        jumpToAiChat('帮我找一部近期口碑不错的高分电影，先核对一下家里 Emby 和 OpenList 有没有现成库存。');
        break;
      case 'ai-scifi':
        jumpToAiChat('帮我找一部今晚看的高分科幻片，先查一下家里 Emby 和网盘有没有库存，如果没有请推荐可下载的 4K 片源。');
        break;
      case 'ai-search-current':
        jumpToAiChat(`全屋库里暂未搜到《${searchQuery}》，请帮我查一下 TMDB 信息并检索高质量中字 / 4K 片源或创建 MoviePilot 订阅。`);
        break;
      case 'refresh-all':
        loadOverview({ silent: true });
        if (activeTab === 'queue') {
          loadQueue({ silent: false });
        } else if (activeTab === 'inventory' && searchQuery.trim()) {
          runInventorySearch(searchQuery);
        }
        break;
      case 'clear-search':
        clearTimeout(searchDebounceTimer);
        searchQuery = '';
        inventoryResult = null;
        inventoryError = '';
        inventoryLoading = false;
        abortControllerSafe(inventoryAbort);
        render();
        container.querySelector('#mhInventorySearch')?.focus();
        break;
      case 'trigger-search':
        clearTimeout(searchDebounceTimer);
        if (searchQuery.trim()) {
          runInventorySearch(searchQuery);
        } else {
          toast('请先输入要盘点的影片关键词', 'info');
          container.querySelector('#mhInventorySearch')?.focus();
        }
        break;
      case 'retry-search':
        runInventorySearch(searchQuery);
        break;
      case 'idle-filter': {
        const nextF = actionEl.getAttribute('data-filter') || 'all';
        if (idleFilter !== nextF) {
          idleFilter = nextF;
          render();
        }
        break;
      }
      case 'open-inventory-item': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const item = inventoryResult?.items?.[idx];
        if (item) openMediaDetailDrawer(item);
        break;
      }
      case 'open-recent-item': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const lib = recentLibrary[idx];
        if (lib) {
          openMediaDetailDrawer({
            title: lib.title,
            year: lib.year,
            mediaType: lib.mediaType,
            posterUrl: lib.posterUrl,
            bestQuality: lib.specs || '',
            addedAt: lib.addedAt,
            locations: [
              {
                source: 'emby',
                statusLabel: 'Emby 已入库',
                specs: lib.specs || '',
                pathHint: '',
              },
            ],
          });
        }
        break;
      }
      case 'open-sub-item': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const sub = subscriptions[idx];
        if (sub) {
          openMediaDetailDrawer({
            title: sub.title,
            year: sub.year,
            mediaType: sub.mediaType || 'tv',
            posterUrl: sub.posterUrl,
            bestQuality: sub.season || '',
            locations: [
              {
                source: 'mp',
                statusLabel: sub.state || 'MoviePilot 订阅中',
                specs: [sub.season, sub.progress].filter(Boolean).join(' · '),
                pathHint: '',
              },
            ],
          });
        }
        break;
      }
      case 'queue-filter': {
        const f = actionEl.getAttribute('data-filter') || 'all';
        if (queueFilter !== f) {
          queueFilter = f;
          loadQueue({ silent: false });
        }
        break;
      }
      case 'retry-queue':
        loadQueue({ silent: false });
        break;
      case 'toggle-alt-speed':
        handleToggleAltSpeed();
        break;
      case 'torrent-toggle': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        handleTorrentToggle(queueItems[idx]);
        break;
      }
      case 'torrent-delete': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        openDeleteTorrentModal(queueItems[idx]);
        break;
      }
      case 'test-endpoint':
        handleTestEndpoint(actionEl.getAttribute('data-endpoint-id') || 'all');
        break;
      case 'reset-config':
        formDraft = { ...configData };
        toast('已还原为上次保存的配置', 'info');
        render();
        break;
      case 'open-vault':
        openVaultSecretModal(actionEl.getAttribute('data-secret-key') || '');
        break;
      default:
        break;
    }
  };

  const onContainerInput = (e) => {
    if (destroyed) return;
    const target = e.target;
    if (target?.id === 'mhInventorySearch') {
      searchQuery = target.value;
      clearTimeout(searchDebounceTimer);
      if (!searchQuery.trim()) {
        inventoryResult = null;
        inventoryError = '';
        inventoryLoading = false;
        abortControllerSafe(inventoryAbort);
        render();
        return;
      }
      searchDebounceTimer = setTimeout(() => {
        runInventorySearch(searchQuery);
      }, SEARCH_DEBOUNCE_MS);
      return;
    }

    // Keep config formDraft synced so partial edits survive rerenders
    if (target?.form?.id === 'mhConfigForm' && target.name && target.name in formDraft) {
      formDraft[target.name] = target.value;
    }
  };

  const onContainerChange = (e) => {
    if (destroyed) return;
    const target = e.target;
    if (target?.id === 'mhIncludeOpenListToggle') {
      includeOpenList = Boolean(target.checked);
      if (searchQuery.trim()) {
        runInventorySearch(searchQuery);
      }
      return;
    }
    if (target?.id === 'mhCfgWsProvider') {
      formDraft.webSearchProvider = target.value;
      render();
    }
  };

  const onContainerKeydown = (e) => {
    if (destroyed) return;
    const target = e.target;
    if (target?.id === 'mhInventorySearch' && e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchDebounceTimer);
      if (searchQuery.trim()) {
        runInventorySearch(searchQuery);
      }
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && target?.matches?.('[data-action][role="button"]')) {
      e.preventDefault();
      target.click();
    }
  };

  const onContainerSubmit = (e) => {
    if (destroyed) return;
    if (e.target?.id === 'mhConfigForm') {
      e.preventDefault();
      handleSaveConfig(e.target);
    }
  };

  container.addEventListener('click', onContainerClick);
  container.addEventListener('input', onContainerInput);
  container.addEventListener('change', onContainerChange);
  container.addEventListener('keydown', onContainerKeydown);
  container.addEventListener('submit', onContainerSubmit);

  render();
  await loadOverview({ silent: false });

  const cleanup = () => {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(searchDebounceTimer);
    stopQueuePolling();
    abortControllerSafe(overviewAbort);
    abortControllerSafe(inventoryAbort);
    abortControllerSafe(queueAbort);
    container.removeEventListener('click', onContainerClick);
    container.removeEventListener('input', onContainerInput);
    container.removeEventListener('change', onContainerChange);
    container.removeEventListener('keydown', onContainerKeydown);
    container.removeEventListener('submit', onContainerSubmit);
    unbindHostImageErrors();
    if (typeof drawerFallbackUnbind === 'function') {
      drawerFallbackUnbind();
      drawerFallbackUnbind = null;
    }
    closeDrawer(true);
    closeModal(true);
    if (activeCleanupFn === cleanup) {
      activeCleanupFn = null;
    }
  };

  activeCleanupFn = cleanup;
  return cleanup;
}

export async function mount(container, ctx = {}) {
  return renderView(container, ctx);
}

export function unmount() {
  if (typeof activeCleanupFn === 'function') {
    const fn = activeCleanupFn;
    activeCleanupFn = null;
    fn();
  }
}
