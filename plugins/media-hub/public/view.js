/**
 * Kuro Hub Plugin — Media Hub (影音中枢)
 * 4-Tab Apple Liquid Glass Cinema Workspace
 *
 * Tabs (Zero Jump-Out Segmented Pill Bar):
 *   1. AI 搜片 (`chat`, default):
 *      - Desktop (>=1080px) 2-column split: Auto-AI Media Chatroom + Live Context Inspector Side Panel
 *      - Side Panel switches seamlessly between Live Active Tasks (`进行中`) and clicked poster detail (`影片详情`)
 *      - Narrow (<1080px): Chatroom + modal fallback for poster details
 *      - Enter strictly sends messages (data-no-feishu-md + spellcheck="false" prevents Feishu MD hijack)
 *   2. 资源海报墙 (`library`):
 *      - Full 2:3 cinema poster wall with search, media type, storage medium (115 / NAS / Both), category strip, sort
 *      - Click poster -> rich 影片详情 Modal; one-click Emby / 飞牛影视 jump links
 *   3. 进行中 (`active`):
 *      - Full-page live qBittorrent downloads + MoviePilot subscriptions + Watch queue (auto-polls every 12s)
 *   4. 已完成 (`completed`):
 *      - Full-page qBittorrent completed/seeding + MoviePilot transfer/organize history
 *   + Right-side `服务接入` Drawer (Service URLs incl. Emby public & FNOS Media + Zero-Plaintext Vault)
 *
 * Strict CSP Compliance: zero inline event handlers, capture-phase image fallback,
 * strict esc()/safeUrl(), zero backdrop-filter, full lifecycle teardown.
 */

import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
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
import {
  renderGenUiBlocksHtml,
  bindGenUiInteractions,
  hasInteractiveGenUiBlocks,
} from '/js/gen-ui.js';

const API_BASE = '/api/media-hub';
const ACTIVE_POLL_MS = 12_000;
const OVERVIEW_POLL_MS = 45_000;
const DESKTOP_SPLIT_MIN_WIDTH = 1080;
const MODEL_PICKER_STORAGE_KEY = 'mh_selected_model';

const TABS = [
  { id: 'chat', label: 'AI 搜片' },
  { id: 'library', label: '资源海报墙' },
  { id: 'active', label: '进行中' },
  { id: 'completed', label: '已完成' },
];

const STARTER_CHIPS = [
  {
    title: '相似高分科幻片',
    prompt: '帮我找几部类似《星际穿越》的高分科幻片，看看家里哪里有',
    tag: '发现 + 查重',
  },
  {
    title: '全屋片源盘点',
    prompt: '查一下《沙丘 2》家里各个地方都有什么版本',
    tag: '全端库存',
  },
  {
    title: '下载与追剧进度',
    prompt: '看看现在的 qB 下载队列和 MP 追剧订阅',
    tag: '实时状态',
  },
  {
    title: '近期 4K 蓝光精选',
    prompt: '最近口碑最好的 4K 蓝光电影有哪些？帮我排下雷',
    tag: '口碑排雷',
  },
];

const ENDPOINT_DEFAULTS = [
  { id: 'mp', name: 'MoviePilot', iconSlug: 'moviepilot', defaultProto: 'MoviePilot API' },
  { id: 'qb', name: 'qBittorrent', iconSlug: 'qbittorrent', defaultProto: 'WebUI API v2' },
  { id: 'emby', name: 'Emby', iconSlug: 'emby', defaultProto: 'Emby REST' },
  { id: 'openlist', name: 'OpenList', iconSlug: 'openlist', defaultProto: 'OpenList / AList' },
  { id: 'tmdb', name: 'TMDB', iconSlug: '', defaultProto: 'TMDB v3' },
  { id: 'websearch', name: '站外 WebSearch', iconSlug: '', defaultProto: 'L0–L2 分级检索' },
];

const ENDPOINT_ID_ALIAS = {
  moviepilot: 'mp',
  mp: 'mp',
  qbittorrent: 'qb',
  qb: 'qb',
  emby: 'emby',
  openlist: 'openlist',
  tmdb: 'tmdb',
  websearch: 'websearch',
};

const VAULT_KEY_DEFS = [
  { key: 'tmdb_api', label: 'TMDB API 密钥', hint: '片单海报、年份与元数据消歧（支持 API Key 或 Read Access Token）' },
  { key: 'media_mp_token', label: 'MoviePilot Token', hint: '自动化追剧、订阅管理与 PT 资源寻源令牌' },
  { key: 'media_qb_password', label: 'qBittorrent 密码', hint: '与 qB 用户名配对，用于实时传输速率与队列控制（局域网免密白名单时可留空）' },
  { key: 'media_emby_api_key', label: 'Emby API Key', hint: '全屋 Emby 媒体库查重与入库盘点' },
  { key: 'media_openlist_token', label: 'OpenList 令牌', hint: '云盘 / 挂载目录片源盘点与路径核验' },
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
  embyPublicUrl: '',
  fnosMediaUrl: '',
  openlistUrl: '',
  openlistPublicUrl: '',
  webSearchProvider: 'auto',
  searxngUrl: '',
  webSearchCustomUrl: '',
};

/* ============================================================================
 * Monochrome 1.9px Linear SVG Icons
 * ============================================================================ */
function svgFilm(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2.5"/><path d="M7 4v16"/><path d="M17 4v16"/><path d="M2 8.5h5"/><path d="M2 15.5h5"/><path d="M17 8.5h5"/><path d="M17 15.5h5"/></svg>`;
}

function svgSparkles(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/></svg>`;
}

function svgGrid(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`;
}

function svgActivity(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>`;
}

function svgCheckCircle(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="9 12 11.2 14.2 15.5 9.8"/></svg>`;
}

function svgSearch(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7.5"/><line x1="20.5" y1="20.5" x2="16.5" y2="16.5"/></svg>`;
}

function svgPlus(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
}

function svgChevronDown(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
}

function svgArrowLeft(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>`;
}

function svgArrowRight(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>`;
}

function svgSend(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>`;
}

function svgStop(size = 12) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`;
}

function svgCheck(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
}

function svgX(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
}

function svgShieldAlert(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
}

function svgHistory(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/><polyline points="12 7 12 12 15 14"/></svg>`;
}

function svgTrash(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
}

function svgCopy(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
}

function svgRefresh(size = 14, spinning = false) {
  return `<svg class="${spinning ? 'mh-spin' : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`;
}

function svgPause(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
}

function svgPlay(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
}

function svgGauge(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 14l4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>`;
}

function svgExternal(size = 12) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
}

function svgKey(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M10.85 12.15L19 4"/><path d="M18 5l2 2"/><path d="M15 8l2 2"/></svg>`;
}

function svgServer(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><line x1="7" y1="7" x2="7.01" y2="7"/><line x1="7" y1="17" x2="7.01" y2="17"/></svg>`;
}

function svgGlobe(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg>`;
}

function svgArrowDown(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>`;
}

function svgBell(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`;
}

function svgHardDrive(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" y1="16" x2="6.01" y2="16"/><line x1="10" y1="16" x2="10.01" y2="16"/></svg>`;
}

function svgStar(size = 11) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5l2.9 6.1 6.7.9-4.9 4.7 1.2 6.6L12 17.6 6.1 20.8l1.2-6.6-4.9-4.7 6.7-.9L12 2.5z"/></svg>`;
}

function svgWand(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4V2"/><path d="M15 16v-2"/><path d="M8 9h2"/><path d="M20 9h2"/><path d="M17.8 11.8L19 13"/><path d="M15 9h.01"/><path d="M17.8 6.2L19 5"/><path d="M3 21l9-9"/><path d="M12.2 6.2L11 5"/></svg>`;
}

function tabIconHtml(id) {
  if (id === 'chat') return svgSparkles(13);
  if (id === 'library') return svgGrid(13);
  if (id === 'active') return svgActivity(13);
  if (id === 'completed') return svgCheckCircle(13);
  return svgFilm(13);
}

/* ============================================================================
 * Pure Formatters & Domain Normalizers
 * ============================================================================ */
function isAbortError(err) {
  return Boolean(err && (err.isAbort || err.name === 'AbortError'));
}

function isDesktopSplit() {
  return typeof window !== 'undefined' && window.innerWidth >= DESKTOP_SPLIT_MIN_WIDTH;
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

function fmtSpeedFromBytesOrMbps(item, field = 'dl') {
  const labelKey = field === 'dl' ? 'dlspeedLabel' : 'upspeedLabel';
  if (item?.[labelKey]) return String(item[labelKey]);
  const mbpsKey = field === 'dl' ? 'dlSpeedMbps' : 'upSpeedMbps';
  if (item?.[mbpsKey] !== undefined && item?.[mbpsKey] !== null) {
    return fmtSpeed(item[mbpsKey]);
  }
  const bytesKey = field === 'dl' ? 'dlspeed' : 'upspeed';
  const bps = Number(item?.[bytesKey] || 0);
  if (Number.isFinite(bps) && bps > 0) {
    return fmtSpeed(bps / (1024 * 1024));
  }
  return '0.0 MB/s';
}

function fmtGb(gb) {
  const n = Number(gb);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n === 0) return '0 GB';
  if (n >= 1024) return `${(n / 1024).toFixed(2)} TB`;
  if (n >= 100) return `${n.toFixed(0)} GB`;
  return `${n.toFixed(1)} GB`;
}

function fmtSizeAny(item) {
  if (item?.sizeLabel) return String(item.sizeLabel);
  const gb = Number(item?.sizeGb);
  if (Number.isFinite(gb) && gb > 0) return fmtGb(gb);
  const bytes = Number(item?.sizeBytes ?? item?.size ?? 0);
  if (Number.isFinite(bytes) && bytes > 0) {
    const g = bytes / (1024 ** 3);
    if (g < 1) return `${(bytes / (1024 ** 2)).toFixed(0)} MB`;
    return fmtGb(g);
  }
  return '';
}

function fmtEta(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0 || n >= 8_640_000) return '∞';
  if (n < 60) return `${Math.round(n)}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m ${Math.round(n % 60)}s`;
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  return `${h}h ${m}m`;
}

function fmtTimestampRelative(val) {
  if (!val) return '';
  if (typeof val === 'number') {
    const ms = val > 1e12 ? val : val * 1000;
    return fmtRelative(new Date(ms).toISOString());
  }
  return fmtRelative(String(val));
}

function shortModelName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const parts = s.split('/');
  const tail = parts[parts.length - 1] || s;
  return tail.length > 26 ? `${tail.slice(0, 24)}…` : tail;
}

function safePosterSrc(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const s = rawUrl.trim();
  if (s.startsWith('/api/media-hub/poster')) {
    return safeUrl(s, { allowRelative: true });
  }
  return safeUrl(s, { allowRelative: false });
}

function safeMdMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const s = rawUrl.trim();
  if (s.startsWith('/api/')) {
    return safeUrl(s, { allowRelative: true });
  }
  return safeUrl(s, { allowRelative: false });
}

function readStoredModelSelection() {
  try {
    const raw = sessionStorage.getItem(MODEL_PICKER_STORAGE_KEY);
    if (!raw || raw === 'auto') return null;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw);
      const providerId = String(parsed?.providerId || '').trim();
      const modelId = String(parsed?.modelId || '').trim();
      if (providerId && modelId) return { providerId, modelId };
      return null;
    }
    const sepIdx = raw.indexOf('::');
    if (sepIdx > 0) {
      const providerId = raw.slice(0, sepIdx).trim();
      const modelId = raw.slice(sepIdx + 2).trim();
      if (providerId && modelId) return { providerId, modelId };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeStoredModelSelection(sel) {
  try {
    if (!sel || !sel.providerId || !sel.modelId) {
      sessionStorage.removeItem(MODEL_PICKER_STORAGE_KEY);
    } else {
      sessionStorage.setItem(
        MODEL_PICKER_STORAGE_KEY,
        JSON.stringify({ providerId: sel.providerId, modelId: sel.modelId })
      );
    }
  } catch {
    // ignore storage errors
  }
}

function isToolCapableProvider(provider) {
  if (!provider || typeof provider !== 'object') return false;
  if (provider.enabled === false) return false;
  const presetId = String(provider.presetId || provider.preset_id || '').trim().toLowerCase();
  const protocol = String(provider.protocol || '').trim().toLowerCase();
  const providerId = String(provider.id || '').trim();
  const providerName = String(provider.name || '').trim();
  if (presetId.includes('acp') || presetId.includes('cli-acp')) return false;
  if (protocol.includes('acp')) return false;
  if (/acp[-_\s]?bridge|cli[-_\s]?acp/i.test(`${providerId} ${providerName}`)) return false;
  return true;
}

function isToolCapableModel(model) {
  if (!model || typeof model !== 'object') return false;
  if (model.enabled === false) return false;
  if (model.supportsTools === false || model.supports_tools === false) return false;
  const modelId = String(model.modelId || model.id || '').trim();
  const upstreamModelId = String(model.upstreamModelId || '').trim();
  if (!modelId) return false;
  if (/^(?:antigravity|agy-acp)\//i.test(modelId) || /^(?:antigravity|agy-acp)\//i.test(upstreamModelId)) {
    return false;
  }
  return true;
}

function normalizeEndpointStatus(ep) {
  const raw = String(ep?.status || '').trim().toLowerCase();
  if (raw === 'healthy' || raw === 'online' || raw === 'ok' || raw === 'connected') {
    return { key: 'online', label: '在线', dotCls: 'is-online', badgeCls: 'badge-ok' };
  }
  if (raw === 'degraded' || raw === 'warn' || raw === 'partial') {
    return { key: 'degraded', label: '降级', dotCls: 'is-degraded', badgeCls: 'badge-warn' };
  }
  if (raw === 'circuit_open') {
    return { key: 'error', label: '已熔断', dotCls: 'is-offline', badgeCls: 'badge-danger' };
  }
  if (raw === 'timeout') {
    return { key: 'error', label: '超时', dotCls: 'is-offline', badgeCls: 'badge-danger' };
  }
  if (raw === 'offline' || raw === 'error' || raw === 'failed' || raw === 'unreachable' || raw === 'unhealthy') {
    return { key: 'offline', label: '异常', dotCls: 'is-offline', badgeCls: 'badge-danger' };
  }
  if (raw === 'unconfigured' || raw === 'idle' || (!ep?.configured && !raw)) {
    return { key: 'unconfigured', label: '未配置', dotCls: '', badgeCls: 'badge-neutral' };
  }
  return ep?.configured
    ? { key: 'unknown', label: '待检测', dotCls: '', badgeCls: 'badge-neutral' }
    : { key: 'unconfigured', label: '未配置', dotCls: '', badgeCls: 'badge-neutral' };
}

function normalizeEndpointShortId(rawId) {
  const k = String(rawId || '').trim().toLowerCase();
  return ENDPOINT_ID_ALIAS[k] || k;
}

function mergeEndpoints(rawList) {
  const byId = new Map();
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (item && (item.id || item.endpointId || item.endpoint)) {
        const sid = normalizeEndpointShortId(item.id || item.endpointId || item.endpoint);
        byId.set(sid, { ...item, id: sid });
      }
    }
  }
  return ENDPOINT_DEFAULTS.map((def) => {
    const hit = byId.get(def.id) || {};
    const status = hit.status || (hit.configured ? 'unknown' : 'unconfigured');
    return {
      id: def.id,
      name: hit.name || def.name,
      iconSlug: def.iconSlug,
      configured: Boolean(hit.configured ?? (status !== 'unconfigured')),
      status,
      protocolVersion: hit.protocolVersion || def.defaultProto,
      latencyMs: hit.latencyMs ?? null,
      lastError: hit.lastError || hit.error || '',
      missingVaultKey: hit.missingVaultKey || '',
    };
  });
}

function classifyTorrentState(rawState) {
  const s = String(rawState || '').trim().toLowerCase();
  if (s.includes('error') || s.includes('missing') || s.includes('fail')) {
    return { kind: 'error', label: '异常', badgeCls: 'badge-danger', isPaused: false };
  }
  if (s.includes('paused') || s.includes('stopped')) {
    return { kind: 'paused', label: '已暂停', badgeCls: 'badge-neutral', isPaused: true };
  }
  if (s.includes('stalleddl') || s.includes('stalled') || s === 'queueddl') {
    return { kind: 'stalled', label: '停滞/排队', badgeCls: 'badge-warn', isPaused: false };
  }
  if (s.includes('upload') || s.includes('seeding') || s.includes('complete')) {
    return { kind: 'seeding', label: '做种中', badgeCls: 'badge-ok', isPaused: false };
  }
  if (s.includes('download') || s.includes('metadl') || s.includes('forceddl') || s.includes('allocating')) {
    return { kind: 'downloading', label: '下载中', badgeCls: 'badge-accent', isPaused: false };
  }
  if (s.includes('check')) {
    return { kind: 'checking', label: '校验中', badgeCls: 'badge-indigo', isPaused: false };
  }
  return { kind: 'other', label: rawState ? String(rawState) : '队列中', badgeCls: 'badge-neutral', isPaused: false };
}

function classifyStorageMedium(raw) {
  const s = String(raw || '').trim();
  const low = s.toLowerCase();
  if (!s) return null;
  if (low.includes('115') || low.includes('cloud115') || low.includes('cloud_115') || low.includes('网盘')) {
    return { key: '115', label: s.includes('115') ? s : '115 网盘', cls: 'is-115' };
  }
  if (low.includes('fnos') || low.includes('nas') || low.includes('飞牛') || low.includes('local') || low.includes('本地')) {
    return { key: 'nas', label: s.includes('飞牛') || s.includes('NAS') ? s : '飞牛 NAS 本地', cls: 'is-nas' };
  }
  if (low.includes('openlist') || low.includes('alist') || low.includes('云挂载')) {
    return { key: 'openlist', label: s.includes('OpenList') ? s : 'OpenList', cls: 'is-openlist' };
  }
  if (low.includes('qb') || low.includes('做种') || low.includes('seed')) {
    return { key: 'qb', label: s.includes('qB') ? s : 'qB 做种盘', cls: 'is-qb' };
  }
  return { key: 'other', label: s, cls: 'is-other' };
}

function extractItemMediums(item) {
  const rawList = [];
  if (Array.isArray(item?.storageMedia)) {
    for (const m of item.storageMedia) {
      rawList.push(typeof m === 'object' ? m.label || m.name || m.medium || m.id : m);
    }
  } else if (Array.isArray(item?.mediums)) {
    for (const m of item.mediums) {
      rawList.push(typeof m === 'object' ? m.label || m.name || m.medium || m.id : m);
    }
  } else if (Array.isArray(item?.storageMediums)) {
    for (const m of item.storageMediums) {
      rawList.push(typeof m === 'object' ? m.label || m.name || m.medium || m.id : m);
    }
  } else if (item?.medium || item?.storageMedium || item?.mediumLabel) {
    rawList.push(item.mediumLabel || item.storageMedium || item.medium);
  } else if (Array.isArray(item?.mediumKeys)) {
    for (const k of item.mediumKeys) rawList.push(k);
  }
  if (item?.has115 && !rawList.some((x) => String(x).includes('115'))) rawList.push('115 网盘');
  if ((item?.hasLocal || item?.hasNas) && !rawList.some((x) => /nas|飞牛|本地|local|fnos/i.test(String(x)))) {
    rawList.push('飞牛 NAS 本地');
  }
  const seen = new Set();
  const out = [];
  for (const r of rawList) {
    const info = classifyStorageMedium(r);
    if (!info) continue;
    const dedup = `${info.key}:${info.label}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    out.push(info);
  }
  return out;
}

function renderMediumBadgesHtml(mediums) {
  if (!Array.isArray(mediums) || !mediums.length) return '';
  return mediums
    .map((m) => {
      const info = typeof m === 'string' ? classifyStorageMedium(m) : m;
      if (!info) return '';
      return `<span class="mh-med-badge ${esc(info.cls)}">${esc(info.label)}</span>`;
    })
    .filter(Boolean)
    .join('');
}

function pickHighSpecBadge(item) {
  const tokens = [];
  if (item?.resolution) tokens.push(String(item.resolution));
  if (item?.bestSpec) tokens.push(String(item.bestSpec));
  if (Array.isArray(item?.specs)) {
    for (const sp of item.specs) {
      if (sp) tokens.push(String(sp));
    }
  }
  const joined = tokens.join(' ').toUpperCase();
  if (!joined) return '';
  const has4k = /\b(4K|2160P|UHD)\b/.test(joined);
  const has8k = /\b(8K|4320P)\b/.test(joined);
  const hasDovi = /\b(DOVI|DV|DOLBY\s*VISION)\b/.test(joined);
  const hasHdr10Plus = /HDR10\+/.test(joined);
  const hasHdr = /\bHDR10?\b/.test(joined);
  const hasImax = /\bIMAX\b/.test(joined);
  if (has8k) return '8K';
  if (has4k && hasDovi) return '4K DoVi';
  if (has4k) return '4K';
  if (hasDovi) return 'DoVi';
  if (hasHdr10Plus) return 'HDR10+';
  if (hasHdr) return 'HDR';
  if (hasImax) return 'IMAX';
  return '';
}

function renderPosterStoragePillHtml(item) {
  const keys = Array.isArray(item?.mediumKeys) ? item.mediumKeys.map((k) => String(k).toLowerCase()) : [];
  const mediums = extractItemMediums(item);
  const has115 = keys.some((k) => k.includes('115')) || mediums.some((m) => m.key === '115');
  const hasNas = keys.some((k) => k.includes('fnos') || k.includes('nas') || k.includes('local')) || mediums.some((m) => m.key === 'nas');
  const hasOl = keys.some((k) => k.includes('openlist')) || mediums.some((m) => m.key === 'openlist');

  if (has115 && hasNas) {
    return `<span class="mh-poster-storage is-both"><span class="mh-storage-dot" aria-hidden="true"></span><span>115 · NAS</span></span>`;
  }
  if (has115) {
    return `<span class="mh-poster-storage is-115"><span class="mh-storage-dot" aria-hidden="true"></span><span>115</span></span>`;
  }
  if (hasNas) {
    return `<span class="mh-poster-storage is-nas"><span class="mh-storage-dot" aria-hidden="true"></span><span>飞牛 NAS</span></span>`;
  }
  if (hasOl) {
    return `<span class="mh-poster-storage is-openlist"><span class="mh-storage-dot" aria-hidden="true"></span><span>OpenList</span></span>`;
  }
  if (mediums.length) {
    const first = mediums[0];
    return `<span class="mh-poster-storage ${esc(first.cls)}"><span class="mh-storage-dot" aria-hidden="true"></span><span>${esc(first.label)}</span></span>`;
  }
  return '';
}

function normalizeTransferMode(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'link' || s === 'hardlink' || s.includes('硬链')) return '硬链';
  if (s === 'softlink' || s === 'symlink' || s.includes('软链')) return '软链';
  if (s === 'copy' || s.includes('复制')) return '复制';
  if (s === 'move' || s.includes('移动')) return '移动';
  return String(raw);
}

function buildPosterFallbackHtml(title, compact = false) {
  return `
    <div class="mh-poster-fallback${compact ? ' is-compact' : ''}" aria-hidden="true">
      <div class="mh-poster-fallback-icon">${svgFilm(compact ? 16 : 22)}</div>
      <div class="mh-poster-fallback-title">${esc(title || '暂无封面')}</div>
    </div>
  `;
}

function attachImageErrorFallback(rootEl) {
  if (!rootEl) return () => {};
  const onCaptureError = (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (!rootEl.contains(img)) return;

    if (img.classList.contains('gui-media-poster-img')) {
      img.hidden = true;
      img.style.display = 'none';
      const fallback = img.closest('.gui-media-poster')?.querySelector('.gui-media-poster-fallback');
      if (fallback) {
        fallback.hidden = false;
        fallback.removeAttribute('hidden');
      }
      return;
    }

    if (img.classList.contains('mh-md-img') || img.getAttribute('data-mh-img') === 'md-inline') {
      const fig = img.closest('.mh-md-img-card');
      if (fig) {
        fig.hidden = true;
      } else {
        img.hidden = true;
      }
      return;
    }

    const kind = img.getAttribute('data-mh-img');
    if (!kind) return;
    if (kind === 'poster' || kind === 'poster-sm') {
      const parent = img.parentElement;
      if (!parent || parent.querySelector('.mh-poster-fallback')) {
        img.remove();
        return;
      }
      const title = img.getAttribute('data-mh-title') || img.alt || '';
      img.remove();
      parent.insertAdjacentHTML('afterbegin', buildPosterFallbackHtml(title, kind === 'poster-sm'));
    } else if (kind === 'backdrop') {
      img.remove();
    } else if (kind === 'icon') {
      const parent = img.parentElement;
      if (!parent) return;
      img.remove();
      parent.innerHTML = svgServer(15);
    }
  };
  rootEl.addEventListener('error', onCaptureError, true);
  return () => rootEl.removeEventListener('error', onCaptureError, true);
}

/* ============================================================================
 * CSP-Safe Markdown Renderer (Headings, Lists, Bold, Inline Code, Tables, Code)
 * ============================================================================ */
function stripTrailingIncompleteUiFence(raw) {
  const s = String(raw || '');
  let out = s.replace(/```(?:json:)?(?:genui|ui[_-]?block|media[_-]?cards|web[_-]?media)\b[\s\S]*?(?:```|$)/gi, '');
  out = out.replace(/<ui[_-]?block\b[^>]*>[\s\S]*?(?:<\/ui[_-]?block>|$)/gi, '');
  return out;
}

function formatInlineEmphasis(escaped) {
  let out = escaped;
  out = out.replace(/\*\*((?:(?!\*\*|\n).)+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^\w])__([^_\n]+?)__(?=[^\w]|$)/g, '$1<strong>$2</strong>');
  out = out.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  out = out.replace(/(^|[\s(（【「>])\*([^*\n]+?)\*(?=$|[\s.,!?;:，。！？；：)）】」<])/g, '$1<em>$2</em>');
  return out;
}

function renderInlineMd(rawText, { allowLinks = true } = {}) {
  const text = String(rawText ?? '');
  if (!text) return '';

  const codeTokens = [];
  let work = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code class="mh-inline-code">${esc(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  const imgTokens = [];
  if (allowLinks) {
    work = work.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => {
      const cleanUrl = safeMdMediaUrl(src);
      const cleanAlt = String(alt || '').trim();
      const idx = imgTokens.length;
      if (cleanUrl) {
        imgTokens.push(
          `<figure class="mh-md-img-card"><img class="mh-md-img" src="${esc(cleanUrl)}" alt="${esc(cleanAlt)}" loading="lazy" referrerpolicy="no-referrer" data-mh-img="md-inline" data-mh-lightbox-src="${esc(cleanUrl)}" data-mh-lightbox-alt="${esc(cleanAlt)}" />${cleanAlt ? `<figcaption>${esc(cleanAlt)}</figcaption>` : ''}</figure>`
        );
      } else {
        imgTokens.push(cleanAlt ? esc(cleanAlt) : '');
      }
      return `\u0000IMG${idx}\u0000`;
    });
  }

  const linkTokens = [];
  if (allowLinks) {
    work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
      const cleanHref = safeUrl(href);
      const formattedLabel = formatInlineEmphasis(esc(label));
      const idx = linkTokens.length;
      if (cleanHref) {
        linkTokens.push(
          `<a class="mh-md-link" href="${esc(cleanHref)}" target="_blank" rel="noopener noreferrer">${formattedLabel}</a>`
        );
      } else {
        linkTokens.push(formattedLabel);
      }
      return `\u0000LINK${idx}\u0000`;
    });
  }

  work = formatInlineEmphasis(esc(work));

  if (linkTokens.length) {
    work = work.replace(/\u0000LINK(\d+)\u0000/g, (_, idx) => linkTokens[Number(idx)] || '');
  }
  if (imgTokens.length) {
    work = work.replace(/\u0000IMG(\d+)\u0000/g, (_, idx) => imgTokens[Number(idx)] || '');
  }
  if (codeTokens.length) {
    work = work.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');
  }

  return work;
}

function parseTableCells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isTableSeparatorLine(line) {
  const s = line.trim();
  if (!s.includes('-')) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(s);
}

function renderMarkdownSafe(rawContent, { streaming = false } = {}) {
  const cleaned = streaming ? stripTrailingIncompleteUiFence(rawContent) : String(rawContent ?? '');
  const text = cleaned.replace(/\r\n?/g, '\n').trim();
  if (!text) return '';

  const codeBlocks = [];
  const placeholderText = text.replace(/```([a-zA-Z0-9_:-]*)\n([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    const cleanLang = String(lang || '').trim();
    const trimmedCode = String(code || '').replace(/\n$/, '');
    codeBlocks.push(`
      <div class="mh-code-block">
        <div class="mh-code-head">
          <span class="mh-code-lang">${esc(cleanLang || 'text')}</span>
          <button type="button" class="mh-code-copy" data-mh-copy-code="${idx}" title="复制代码">
            ${svgCopy(12)}<span>复制</span>
          </button>
        </div>
        <pre class="mh-code-pre"><code>${esc(trimmedCode)}</code></pre>
      </div>
    `);
    return `\n\u0000FENCE${idx}\u0000\n`;
  });

  const lines = placeholderText.split('\n');
  const htmlParts = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = trimmed.match(/^\u0000FENCE(\d+)\u0000$/);
    if (fenceMatch) {
      htmlParts.push(codeBlocks[Number(fenceMatch[1])] || '');
      i += 1;
      continue;
    }

    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      htmlParts.push('<hr class="mh-md-hr" />');
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const rawLevel = headingMatch[1].length;
      const tagLevel = Math.min(6, rawLevel + 2);
      const clsLevel = Math.min(4, rawLevel);
      htmlParts.push(`<h${tagLevel} class="mh-md-h mh-md-h${clsLevel}">${renderInlineMd(headingMatch[2])}</h${tagLevel}>`);
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      htmlParts.push(`<blockquote class="mh-md-quote">${qLines.map((l) => renderInlineMd(l)).join('<br />')}</blockquote>`);
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = parseTableCells(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !/^\u0000FENCE/.test(lines[i].trim())) {
        bodyRows.push(parseTableCells(lines[i]));
        i += 1;
      }
      const thead = headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join('');
      const tbody = bodyRows
        .map(
          (row) =>
            `<tr>${headers
              .map((_, colIdx) => `<td>${renderInlineMd(row[colIdx] ?? '')}</td>`)
              .join('')}</tr>`
        )
        .join('');
      htmlParts.push(`
        <div class="mh-md-table-wrap">
          <table class="mh-md-table">
            <thead><tr>${thead}</tr></thead>
            <tbody>${tbody}</tbody>
          </table>
        </div>
      `);
      continue;
    }

    if (/^[-*+•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length) {
        const curRaw = lines[i];
        const curTrim = curRaw.trim();
        if (!/^[-*+•]\s+/.test(curTrim) || /^[ \t]+/.test(curRaw)) break;
        const itemParts = [renderInlineMd(curTrim.replace(/^[-*+•]\s+/, ''))];
        let pendingSub = [];
        const flushSub = () => {
          if (pendingSub.length) {
            itemParts.push(`<ul class="mh-md-sublist">${pendingSub.join('')}</ul>`);
            pendingSub = [];
          }
        };
        i += 1;
        while (i < lines.length) {
          const nextRaw = lines[i];
          const nextTrim = nextRaw.trim();
          if (!nextTrim) {
            const peekRaw = i + 1 < lines.length ? lines[i + 1] : '';
            const peekTrim = peekRaw.trim();
            if (/^[-*+•]\s+/.test(peekTrim) && !/^[ \t]+/.test(peekRaw)) {
              i += 1;
              break;
            }
            if (/^[ \t]+[-*+•]\s+/.test(peekRaw)) {
              i += 1;
              continue;
            }
            break;
          }
          const subMatch = nextRaw.match(/^[ \t]+[-*+•]\s+(.*)$/);
          if (subMatch) {
            pendingSub.push(`<li>${renderInlineMd(subMatch[1])}</li>`);
            i += 1;
            continue;
          }
          if (/^[ \t]+/.test(nextRaw) && !/^\u0000FENCE\d+\u0000$/.test(nextTrim)) {
            flushSub();
            itemParts.push(`<div class="mh-md-li-cont">${renderInlineMd(nextTrim)}</div>`);
            i += 1;
            continue;
          }
          break;
        }
        flushSub();
        items.push(`<li>${itemParts.join('')}</li>`);
      }
      htmlParts.push(`<ul class="mh-md-list">${items.join('')}</ul>`);
      continue;
    }

    const firstOrdMatch = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
    if (firstOrdMatch) {
      const startNum = Number(firstOrdMatch[1]) || 1;
      const items = [];
      while (i < lines.length) {
        const curRaw = lines[i];
        const curTrim = curRaw.trim();
        const ordMatch = curTrim.match(/^(\d+)[.)]\s+(.*)$/);
        if (!ordMatch) break;

        const itemParts = [renderInlineMd(ordMatch[2])];
        let pendingSub = [];
        const flushSub = () => {
          if (pendingSub.length) {
            itemParts.push(`<ul class="mh-md-sublist">${pendingSub.join('')}</ul>`);
            pendingSub = [];
          }
        };
        i += 1;

        while (i < lines.length) {
          const nextRaw = lines[i];
          const nextTrim = nextRaw.trim();

          if (!nextTrim) {
            const peekRaw = i + 1 < lines.length ? lines[i + 1] : '';
            const peekTrim = peekRaw.trim();
            if (/^\d+[.)]\s+/.test(peekTrim) && !/^[ \t]+/.test(peekRaw)) {
              // Skip single blank line between consecutive numbered items
              i += 1;
              break;
            }
            if (/^[ \t]+[-*+•]\s+/.test(peekRaw)) {
              i += 1;
              continue;
            }
            break;
          }

          const subBulletMatch = nextRaw.match(/^[ \t]+[-*+•]\s+(.*)$/);
          if (subBulletMatch) {
            pendingSub.push(`<li>${renderInlineMd(subBulletMatch[1])}</li>`);
            i += 1;
            continue;
          }

          if (/^[ \t]+/.test(nextRaw) && !/^\u0000FENCE\d+\u0000$/.test(nextTrim)) {
            flushSub();
            itemParts.push(`<div class="mh-md-li-cont">${renderInlineMd(nextTrim)}</div>`);
            i += 1;
            continue;
          }

          break;
        }

        flushSub();
        items.push(`<li>${itemParts.join('')}</li>`);
      }
      htmlParts.push(`<ol class="mh-md-list is-ordered" start="${startNum}">${items.join('')}</ol>`);
      continue;
    }

    if (/^!\[([^\]]*)\]\(([^)\s]+)\)$/.test(trimmed)) {
      htmlParts.push(renderInlineMd(trimmed));
      i += 1;
      continue;
    }

    const pLines = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        /^\u0000FENCE\d+\u0000$/.test(next) ||
        /^#{1,6}\s+/.test(next) ||
        /^>\s?/.test(next) ||
        /^[-*+•]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next) ||
        /^(?:---+|\*\*\*+|___+)$/.test(next) ||
        /^!\[([^\]]*)\]\(([^)\s]+)\)$/.test(next) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(next);
      i += 1;
    }
    htmlParts.push(`<p class="mh-md-p">${pLines.map((l) => renderInlineMd(l)).join('<br />')}</p>`);
  }

  return htmlParts.join('');
}

function hasDecisionStyleBlocks(blocks) {
  const list = Array.isArray(blocks) ? blocks : [];
  return list.some((b) => {
    const t = String(b?.type || b?.kind || '').trim().toLowerCase();
    return [
      'choices',
      'choice',
      'poll',
      'questions',
      'decision',
      'checklist',
      'multi_select',
      'upgrade_review',
      'comparison',
      'compare',
      'options',
    ].includes(t);
  });
}

function formatConfirmArgsEntries(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  const entries = [];
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null || v === '') continue;
    if (/pass|token|secret|key|cookie|auth/i.test(k)) continue;
    let displayVal = '';
    if (Array.isArray(v)) {
      displayVal = v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
    } else if (typeof v === 'boolean') {
      displayVal = v ? '是' : '否';
    } else if (typeof v === 'object') {
      displayVal = JSON.stringify(v);
    } else {
      displayVal = String(v);
    }
    if (displayVal.length > 96) displayVal = `${displayVal.slice(0, 94)}…`;
    entries.push({ key: k, value: displayVal });
    if (entries.length >= 6) break;
  }
  return entries;
}

/* ============================================================================
 * Module-Level Active Cleanup Tracker (supports renderView + mount/unmount)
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

  let destroyed = Boolean(ctx?.signal?.aborted || ctx?.isStale?.());
  const isStale = () => destroyed || Boolean(ctx?.signal?.aborted) || Boolean(ctx?.isStale?.());

  let cleanupRef = null;
  const onCtxAbort = () => {
    destroyed = true;
    if (typeof cleanupRef === 'function') {
      cleanupRef();
    }
  };
  if (ctx?.signal && typeof ctx.signal.addEventListener === 'function') {
    if (ctx.signal.aborted) {
      destroyed = true;
    } else {
      ctx.signal.addEventListener('abort', onCtxAbort, { once: true });
    }
  }

  if (isStale() || !container) {
    return () => {
      destroyed = true;
    };
  }

  // Top-level active tab: 'chat' | 'library' | 'active' | 'completed'
  let activeTab = 'chat';
  const initialParamTab = String(ctx?.params?.tab || '').trim().toLowerCase();
  if (['chat', 'library', 'active', 'completed'].includes(initialParamTab)) {
    activeTab = initialParamTab;
  }

  // ---- Chat State ----
  let sessions = [];
  let loadingSessions = true;
  let activeSessionId = null;
  let activeSessionMeta = null;
  let messages = [];
  let loadingMessages = false;
  let sessionPopoverOpen = false;
  let streaming = false;
  let streamAbort = null;
  let liveTurn = null;
  let liveRafId = null;
  let expandedTraceMsgIds = new Set();
  let actedMsgIds = new Set();
  let confirmStateByMsgId = new Map();
  let userNearBottom = true;

  // ---- Tab 1 Desktop Right Inspector State ----
  let sidePanelMode = 'active'; // 'active' | 'detail'
  let sideDetailState = null; // { key, loading, error, data, fallback }
  let sideDetailAbort = null;

  // ---- Modal Detail State ----
  let modalDetailAbort = null;
  let modalDetailUnbind = null;

  // ---- Library Poster Wall State ----
  let libraryLoaded = false;
  let libraryLoading = false;
  let libraryScraping = false;
  let libraryMissingPosters = 0;
  let libraryError = '';
  let libraryItems = [];
  let libraryTotal = 0;
  let libraryCategories = [];
  let libraryMediumCounts = { all: 0, '115': 0, nas: 0, both: 0 };
  let libraryMediumParamMap = { '115': '115', nas: 'fnos_local', both: 'both' };
  let libraryFilters = {
    q: '',
    type: 'all', // 'all' | 'movie' | 'tv'
    medium: 'all', // 'all' | '115' | 'nas' | 'both'
    category: 'all',
    sort: 'latest', // 'latest' | 'rating' | 'title'
  };
  let librarySearchTimer = null;
  let libraryAbort = null;

  // ---- Tasks (Active + Completed) State ----
  let tasksLoaded = false;
  let tasksLoading = false;
  let tasksError = '';
  let activeTorrents = [];
  let activeSubscriptions = [];
  let watchTasks = [];
  let completedTorrents = [];
  let completedHistory = [];
  let activeTorrentFilter = 'all'; // 'all' | 'downloading' | 'paused' | 'error'
  let completedSubFilter = 'all'; // 'all' | 'qb' | 'mp'
  let completedQuery = '';
  let busyHashes = new Set();
  let busySubIds = new Set();
  let togglingAltSpeed = false;
  let tasksAbort = null;
  let tasksPollTimer = null;

  // ---- Overview & Service Config Drawer State ----
  let overviewLoaded = false;
  let configuredAny = true;
  let configData = { ...DEFAULT_CONFIG };
  let formDraft = { ...DEFAULT_CONFIG };
  let vaultBindings = {};
  let endpoints = mergeEndpoints([]);
  let qbSummary = {
    configured: false,
    online: false,
    dlSpeedMbps: 0,
    upSpeedMbps: 0,
    activeCount: 0,
    stalledCount: 0,
    errorCount: 0,
    freeDiskGb: 0,
    altSpeedEnabled: false,
  };

  let activeDrawerKind = null;
  let activeDrawerBodyEl = null;
  let drawerFallbackUnbind = null;
  let savingConfig = false;
  let testingEndpoints = new Set();

  // ---- Model Picker State ----
  let modelGroups = [];
  let modelsLoaded = false;
  let selectedModel = readStoredModelSelection();
  let modelsAbort = null;

  // Timers & AbortControllers
  let overviewAbort = null;
  let sessionsAbort = null;
  let messagesAbort = null;
  let overviewPollTimer = null;

  function abortSafe(ctrl) {
    if (!ctrl) return;
    try {
      ctrl.abort();
    } catch {
      // ignore
    }
  }

  /* ==========================================================================
   * Mount Persistent 4-Tab Workspace Skeleton
   * ========================================================================== */
  if (isStale()) {
    return () => {
      destroyed = true;
    };
  }
  container.innerHTML = `
    <div class="mh-workspace" id="mhWorkspace">
      <header class="mh-topbar" id="mhTopbar"></header>

      <div class="mh-tab-stage" id="mhTabStage">
        <!-- TAB 1: AI 搜片 (2-column split on desktop >= 1080px) -->
        <section class="mh-pane mh-pane-chat" id="mhPaneChat" data-pane="chat">
          <div class="mh-chat-main">
            <main class="mh-stream-viewport" id="mhStreamViewport" aria-live="polite">
              <div class="mh-stream-inner" id="mhStreamInner"></div>
              <button type="button" class="mh-scroll-bottom-btn" id="mhScrollBottomBtn" hidden aria-label="回到底部">
                ${svgArrowDown(14)}
                <span>最新消息</span>
              </button>
            </main>
            <footer class="mh-composer-wrap" id="mhComposerWrap">
              <div class="mh-composer-inner">
                <div class="mh-composer-box" id="mhComposerBox">
                  <textarea
                    id="mhComposerInput"
                    class="mh-composer-input"
                    rows="1"
                    data-no-feishu-md
                    spellcheck="false"
                    placeholder="输入想看的片名、风格，或查家里哪里有片源…"
                    aria-label="发送给影音中枢 AI"
                  ></textarea>
                  <div class="mh-composer-actions">
                    <button type="button" class="mh-send-btn" id="mhSendBtn" aria-label="发送消息" title="发送 (Enter)">
                      ${svgSend(15)}
                    </button>
                  </div>
                </div>
                <div class="mh-composer-foot">
                  <span>Enter 发送 · Shift+Enter 换行</span>
                  <span>Auto 自动模型调度 · 点击海报可在右侧查看详情</span>
                </div>
              </div>
            </footer>
          </div>
          <aside class="mh-chat-side" id="mhChatSide" aria-label="实时任务与影片详情侧栏"></aside>
        </section>

        <!-- TAB 2: 资源海报墙 -->
        <section class="mh-pane mh-pane-scroll" id="mhPaneLibrary" data-pane="library" hidden></section>

        <!-- TAB 3: 进行中 -->
        <section class="mh-pane mh-pane-scroll" id="mhPaneActive" data-pane="active" hidden></section>

        <!-- TAB 4: 已完成 -->
        <section class="mh-pane mh-pane-scroll" id="mhPaneCompleted" data-pane="completed" hidden></section>
      </div>
    </div>
  `;

  const shellEl = container.querySelector('#mhWorkspace');
  const topbarEl = container.querySelector('#mhTopbar');
  const paneChatEl = container.querySelector('#mhPaneChat');
  const paneLibraryEl = container.querySelector('#mhPaneLibrary');
  const paneActiveEl = container.querySelector('#mhPaneActive');
  const paneCompletedEl = container.querySelector('#mhPaneCompleted');
  const viewportEl = container.querySelector('#mhStreamViewport');
  const streamEl = container.querySelector('#mhStreamInner');
  const scrollBottomBtn = container.querySelector('#mhScrollBottomBtn');
  const composerInput = container.querySelector('#mhComposerInput');
  const sendBtn = container.querySelector('#mhSendBtn');
  const chatSideEl = container.querySelector('#mhChatSide');

  const unbindHostImageErrors = attachImageErrorFallback(container);

  /* ==========================================================================
   * Scroll, Composer & Tab Switching Helpers
   * ========================================================================== */
  function isViewportNearBottom() {
    if (!viewportEl) return true;
    const gap = viewportEl.scrollHeight - viewportEl.scrollTop - viewportEl.clientHeight;
    return gap <= 96;
  }

  function scrollToBottom(smooth = false) {
    if (isStale() || !viewportEl) return;
    viewportEl.scrollTo({
      top: viewportEl.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    userNearBottom = true;
    if (scrollBottomBtn) scrollBottomBtn.hidden = true;
  }

  function resizeComposer() {
    if (isStale() || !composerInput) return;
    composerInput.style.height = 'auto';
    const nextH = Math.min(168, Math.max(40, composerInput.scrollHeight));
    composerInput.style.height = `${nextH}px`;
  }

  function syncComposerControls() {
    if (isStale() || !sendBtn || !composerInput) return;
    if (streaming) {
      sendBtn.classList.add('is-stop');
      sendBtn.disabled = false;
      sendBtn.setAttribute('aria-label', '停止生成');
      sendBtn.setAttribute('title', '停止生成');
      sendBtn.innerHTML = `${svgStop(11)}<span class="mh-stop-lbl">停止</span>`;
    } else {
      const hasText = Boolean(composerInput.value.trim());
      sendBtn.classList.remove('is-stop');
      sendBtn.disabled = !hasText;
      sendBtn.setAttribute('aria-label', '发送消息');
      sendBtn.setAttribute('title', '发送 (Enter)');
      sendBtn.innerHTML = svgSend(15);
    }
  }

  function fillComposer(text) {
    if (!composerInput) return;
    composerInput.value = String(text || '');
    resizeComposer();
    syncComposerControls();
    composerInput.focus();
    const len = composerInput.value.length;
    try {
      composerInput.setSelectionRange(len, len);
    } catch {
      // ignore
    }
  }

  function handleOpenFnosHint(title) {
    const clean = String(title || '').trim();
    if (clean) {
      copyText(clean, `已复制片名《${clean}》，可在飞牛影视中直接粘贴搜索`);
    }
  }

  function syncTabPanes() {
    if (isStale()) return;
    if (paneChatEl) paneChatEl.hidden = activeTab !== 'chat';
    if (paneLibraryEl) paneLibraryEl.hidden = activeTab !== 'library';
    if (paneActiveEl) paneActiveEl.hidden = activeTab !== 'active';
    if (paneCompletedEl) paneCompletedEl.hidden = activeTab !== 'completed';
  }

  function stopTasksPolling() {
    if (tasksPollTimer) {
      clearInterval(tasksPollTimer);
      tasksPollTimer = null;
    }
  }

  function syncTasksPolling() {
    const needsPoll = activeTab === 'active' || (activeTab === 'chat' && isDesktopSplit());
    if (!needsPoll) {
      stopTasksPolling();
      return;
    }
    if (tasksPollTimer) return;
    tasksPollTimer = setInterval(() => {
      if (destroyed || document.hidden) return;
      if (document.querySelector('#modalHost .modal-backdrop:not(.closing)')) return;
      if (activeTab === 'active' || (activeTab === 'chat' && isDesktopSplit() && sidePanelMode === 'active')) {
        loadTasks({ silent: true });
      }
    }, ACTIVE_POLL_MS);
  }

  function switchTab(nextTab, { forceReload = false } = {}) {
    const valid = ['chat', 'library', 'active', 'completed'].includes(nextTab) ? nextTab : 'chat';
    if (sessionPopoverOpen) sessionPopoverOpen = false;
    activeTab = valid;
    syncTabPanes();
    renderTopbar();
    syncTasksPolling();

    if (valid === 'library') {
      if (!libraryLoaded || forceReload) {
        renderLibraryPane();
        loadLibrary({ refresh: forceReload });
      } else {
        renderLibraryPane();
      }
    } else if (valid === 'active') {
      renderActivePane();
      if (!tasksLoaded || forceReload) {
        loadTasks({ silent: false });
      } else {
        loadTasks({ silent: true });
      }
    } else if (valid === 'completed') {
      renderCompletedPane();
      if (!tasksLoaded || forceReload) {
        loadTasks({ silent: false });
      } else {
        loadTasks({ silent: true });
      }
    } else if (valid === 'chat') {
      renderChatSidePanel();
      if (isDesktopSplit() && !tasksLoaded) {
        loadTasks({ silent: true });
      }
    }
  }

  /* ==========================================================================
   * Topbar Renderer (Apple Segmented Pill Bar + Context Actions)
   * ========================================================================== */
  function getActiveModelHint() {
    if (activeSessionMeta?.lastModel) return activeSessionMeta.lastModel;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role === 'assistant' && (m.modelUsed || m.model)) {
        return m.modelUsed || m.model;
      }
    }
    return '';
  }

  function getServiceHealthCounts() {
    const total = endpoints.length || ENDPOINT_DEFAULTS.length;
    let online = 0;
    let configured = 0;
    let hasIssue = false;
    for (const ep of endpoints) {
      const st = normalizeEndpointStatus(ep);
      if (ep.configured) configured += 1;
      if (st.key === 'online') online += 1;
      if (st.key === 'offline' || st.key === 'error' || st.key === 'degraded') hasIssue = true;
    }
    return { online, configured, total, hasIssue };
  }

  function buildModelPickerHtml(modelRaw, modelShort) {
    const selectedVal =
      selectedModel?.providerId && selectedModel?.modelId
        ? `${selectedModel.providerId}::${selectedModel.modelId}`
        : 'auto';

    let hasSelectedInList = selectedVal === 'auto';
    const groupsHtml = modelGroups
      .map((grp) => {
        const optsHtml = grp.models
          .map((m) => {
            const val = `${grp.providerId}::${m.modelId}`;
            const isSel = val === selectedVal;
            if (isSel) hasSelectedInList = true;
            const label = m.displayName && m.displayName !== m.modelId
              ? `${m.displayName} (${shortModelName(m.modelId)})`
              : m.modelId;
            return `<option value="${esc(val)}"${isSel ? ' selected' : ''}>${esc(label)}</option>`;
          })
          .join('');
        return optsHtml ? `<optgroup label="${esc(grp.providerName)}">${optsHtml}</optgroup>` : '';
      })
      .join('');

    const fallbackSelectedOpt =
      !hasSelectedInList && selectedModel?.providerId && selectedModel?.modelId
        ? `<option value="${esc(selectedVal)}" selected>${esc(shortModelName(selectedModel.modelId))}</option>`
        : '';

    const autoLabel =
      !selectedModel && modelShort
        ? `Auto (智能优选) · ${modelShort}`
        : 'Auto (智能优选工具模型)';

    const pickerTitle = selectedModel
      ? `已手动指定模型：${selectedModel.modelId}（Provider: ${selectedModel.providerId}）`
      : modelRaw
        ? `自动模型调度（Auto），当前使用：${modelRaw}`
        : 'Auto (智能优选工具模型)';

    return `
      <label class="mh-model-picker${selectedModel ? ' is-manual' : ''}" title="${esc(pickerTitle)}">
        <span class="mh-auto-dot" aria-hidden="true"></span>
        <select id="mhModelSelect" class="mh-model-select" aria-label="选择对话模型">
          <option value="auto"${selectedVal === 'auto' ? ' selected' : ''}>${esc(autoLabel)}</option>
          ${fallbackSelectedOpt}
          ${groupsHtml}
        </select>
      </label>
    `;
  }

  function openInlineImageLightbox(rawSrc, rawAlt = '') {
    if (isStale()) return;
    const cleanUrl = safeMdMediaUrl(rawSrc);
    if (!cleanUrl) return;
    const cleanAlt = String(rawAlt || '').trim() || '图片预览';
    openModal({
      title: cleanAlt,
      width: 820,
      contentHtml: `
        <div class="mh-lightbox-wrap">
          <div class="mh-lightbox-stage">
            <img class="mh-lightbox-img" src="${esc(cleanUrl)}" alt="${esc(cleanAlt)}" referrerpolicy="no-referrer" />
          </div>
          <div class="mh-lightbox-bar">
            <span class="mh-lightbox-caption">${esc(cleanAlt)}</span>
            <div class="mh-lightbox-actions">
              <a class="btn btn-tonal btn-sm" href="${esc(cleanUrl)}" target="_blank" rel="noopener noreferrer">新标签打开</a>
              <button type="button" class="btn btn-primary btn-sm" id="mhLightboxCloseBtn">关闭</button>
            </div>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#mhLightboxCloseBtn')?.addEventListener('click', () => close());
      },
    });
  }

  async function loadAvailableModels() {
    if (isStale()) return;
    abortSafe(modelsAbort);
    modelsAbort = new AbortController();

    try {
      const data = await apiGet('/api/model-gateway/providers?includeDisabled=0&includeModels=1', {
        signal: modelsAbort.signal,
      });
      if (isStale()) return;
      const providers = Array.isArray(data?.providers) ? data.providers : [];
      const nextGroups = [];
      const validKeys = new Set();

      for (const p of providers) {
        if (!isToolCapableProvider(p)) continue;
        const pid = String(p.id || '').trim();
        if (!pid) continue;
        const rawModels = Array.isArray(p.models) ? p.models : [];
        const usable = [];
        for (const m of rawModels) {
          if (!isToolCapableModel(m)) continue;
          const mid = String(m.modelId || m.id || '').trim();
          const key = `${pid}::${mid}`;
          if (validKeys.has(key)) continue;
          validKeys.add(key);
          usable.push({
            modelId: mid,
            displayName: String(m.displayName || m.name || '').trim(),
          });
        }
        if (usable.length > 0) {
          nextGroups.push({
            providerId: pid,
            providerName: String(p.name || pid).trim(),
            models: usable,
          });
        }
      }

      modelGroups = nextGroups;
      modelsLoaded = true;

      if (selectedModel?.providerId && selectedModel?.modelId) {
        const curKey = `${selectedModel.providerId}::${selectedModel.modelId}`;
        if (validKeys.size > 0 && !validKeys.has(curKey)) {
          selectedModel = null;
          writeStoredModelSelection(null);
        }
      }

      renderTopbar();
    } catch (err) {
      if (isAbortError(err) || isStale()) return;
      modelsLoaded = true;
    }
  }

  function renderTopbar() {
    if (isStale() || !topbarEl) return;

    const modelRaw = getActiveModelHint();
    const modelShort = shortModelName(modelRaw);
    const activeTitle = activeSessionMeta?.title || (messages.length ? '当前影音对话' : '新会话');

    const { online, total, hasIssue } = getServiceHealthCounts();
    const serviceDotCls =
      online > 0 ? (hasIssue ? 'is-warn' : 'is-online') : hasIssue ? 'is-danger' : '';

    const activeDl = tasksLoaded ? activeTorrents.length : (Number(qbSummary.activeCount) || activeTorrents.length);
    const issueDl = (Number(qbSummary.errorCount) || 0) + (Number(qbSummary.stalledCount) || 0);
    const completedTotal = completedTorrents.length + completedHistory.length;

    const tabsHtml = TABS.map((t) => {
      const isActive = activeTab === t.id;
      let countBadge = '';
      if (t.id === 'library' && libraryTotal > 0) {
        countBadge = `<span class="mh-seg-badge">${libraryTotal}</span>`;
      } else if (t.id === 'active' && (activeDl > 0 || issueDl > 0)) {
        countBadge = `<span class="mh-seg-badge${issueDl > 0 ? ' is-warn' : ' is-accent'}">${activeDl || issueDl}</span>`;
      } else if (t.id === 'completed' && completedTotal > 0) {
        countBadge = `<span class="mh-seg-badge">${completedTotal}</span>`;
      }
      return `
        <button
          type="button"
          class="mh-seg-tab${isActive ? ' is-active' : ''}"
          role="tab"
          aria-selected="${isActive ? 'true' : 'false'}"
          data-mh-action="switch-tab"
          data-tab="${t.id}"
        >
          ${tabIconHtml(t.id)}
          <span>${esc(t.label)}</span>
          ${countBadge}
        </button>
      `;
    }).join('');

    const sessionListHtml = sessions.length
      ? sessions
          .map((s) => {
            const isCur = String(s.id) === String(activeSessionId);
            const countTxt = Number(s.messageCount) > 0 ? `${s.messageCount} 条` : '空会话';
            return `
              <div class="mh-session-item${isCur ? ' is-active' : ''}">
                <button type="button" class="mh-session-pick" data-mh-action="pick-session" data-session-id="${esc(s.id)}">
                  <span class="mh-session-pick-title">${esc(s.title || '未命名影音对话')}</span>
                  <span class="mh-session-pick-meta">${esc(countTxt)} · ${esc(fmtRelative(s.updatedAt || s.createdAt))}</span>
                </button>
                <button type="button" class="mh-session-del" data-mh-action="delete-session" data-session-id="${esc(s.id)}" title="删除会话" aria-label="删除会话">
                  ${svgTrash(12)}
                </button>
              </div>
            `;
          })
          .join('')
      : `<div class="mh-session-empty">${loadingSessions ? '正在读取历史会话…' : '暂无历史影音会话'}</div>`;

    const chatControlsHtml =
      activeTab === 'chat'
        ? `
          <div class="mh-session-wrap">
            <button
              type="button"
              class="mh-top-pill mh-session-trigger${sessionPopoverOpen ? ' is-open' : ''}"
              data-mh-action="toggle-sessions"
              aria-expanded="${sessionPopoverOpen ? 'true' : 'false'}"
              title="切换历史影音会话"
            >
              ${svgHistory(13)}
              <span class="mh-session-trigger-label">${esc(activeTitle)}</span>
              ${svgChevronDown(12)}
            </button>
            <div class="mh-session-popover${sessionPopoverOpen ? ' is-open' : ''}" role="menu">
              <div class="mh-session-pop-head">
                <span>影音会话（${sessions.length}）</span>
                <button type="button" class="mh-link-btn" data-mh-action="new-session">${svgPlus(12)}<span>新建</span></button>
              </div>
              <div class="mh-session-pop-list">${sessionListHtml}</div>
            </div>
          </div>

          <button type="button" class="mh-top-pill mh-new-chat-btn" data-mh-action="new-session" title="开启新的影音对话">
            ${svgPlus(13)}
            <span>新会话</span>
          </button>
        `
        : '';

    topbarEl.innerHTML = `
      <div class="mh-topbar-left">
        <div class="mh-brand-icon">${svgFilm(17)}</div>
        <h1 class="mh-brand-title">影音中枢</h1>
        ${buildModelPickerHtml(modelRaw, modelShort)}
      </div>

      <nav class="mh-tab-bar" role="tablist" aria-label="影音中枢导航">
        ${tabsHtml}
      </nav>

      <div class="mh-topbar-right">
        ${chatControlsHtml}
        <button type="button" class="mh-top-pill${activeDrawerKind === 'config' ? ' is-active' : ''}" data-mh-action="open-config-drawer" title="配置 MoviePilot / qBittorrent / Emby / 飞牛影视 / OpenList 与 Vault 密钥">
          <span class="mh-status-dot ${serviceDotCls}" aria-hidden="true"></span>
          <span>服务接入</span>
          <span class="mh-pill-badge">${online}/${total}</span>
        </button>
      </div>
    `;
  }

  /* ==========================================================================
   * Shared Rich 「影片详情」 Renderer (Used in BOTH Modal & Desktop Side Panel)
   * ========================================================================== */
  function normalizeDetailPayload(raw, fallback = {}) {
    const src = raw?.detail || raw?.item || raw || {};
    const title = String(src.title || src.name || fallback.title || '未知影片').trim();
    const originalTitle = String(src.originalTitle || src.original_title || fallback.originalTitle || '').trim();
    const year = String(src.year || fallback.year || '').trim();
    const mediaType = String(src.mediaType || src.media_type || src.type || fallback.mediaType || '').toLowerCase();
    const runtimeMin = Number(src.runtimeMin ?? src.runtimeMinutes ?? src.runtime ?? 0);
    const rating = Number(src.rating ?? src.tmdbRating ?? src.voteAverage ?? fallback.rating ?? 0);
    const doubanRating = Number(src.doubanRating ?? 0);
    const genres = (Array.isArray(src.genres) ? src.genres : Array.isArray(fallback.genres) ? fallback.genres : [])
      .map((g) => (typeof g === 'object' ? g.name || g.label : String(g || '')))
      .filter(Boolean);
    const directors = Array.isArray(src.directors)
      ? src.directors
      : src.director
        ? [src.director]
        : [];
    const cast = (Array.isArray(src.cast) ? src.cast : Array.isArray(src.actors) ? src.actors : [])
      .map((c) => (typeof c === 'object' ? c.name || c.title : String(c || '')))
      .filter(Boolean)
      .slice(0, 8);
    const overview = String(src.overview || src.summary || src.plot || fallback.overview || '').trim();
    const posterUrl = safePosterSrc(src.posterUrl || src.poster || fallback.posterUrl || '');
    const backdropUrl = safePosterSrc(src.backdropUrl || src.backdrop || '');

    // Storage copies / locations
    const rawCopies =
      (Array.isArray(src.copies) && src.copies) ||
      (Array.isArray(src.locations) && src.locations) ||
      (Array.isArray(src.files) && src.files) ||
      (Array.isArray(src.storageLocations) && src.storageLocations) ||
      (Array.isArray(src.mediaSources) && src.mediaSources) ||
      [];

    const copies = rawCopies.map((c) => {
      const medInfo = classifyStorageMedium(
        c.mediumLabel || c.storageMedium || c.medium || c.source || '飞牛 NAS 本地'
      );
      const specs = Array.isArray(c.specs)
        ? c.specs.filter(Boolean)
        : [c.resolution, c.hdr, c.audio, c.videoCodec].filter(Boolean);
      return {
        medium: medInfo,
        specs,
        size: fmtSizeAny(c),
        path: String(c.path || c.filePath || c.savePath || c.containerPath || '').trim(),
        label: String(c.label || c.name || '').trim(),
        openlistWatchUrl: safeUrl(c.openlistWatchUrl || c.watchUrl || c.externalUrl || '', { allowRelative: false }),
      };
    });

    // In-flight / subscription status
    const inFlightRaw =
      (Array.isArray(src.inFlight) && src.inFlight) ||
      (Array.isArray(src.activeDownloads) && src.activeDownloads) ||
      (Array.isArray(src.qbMatches) && src.qbMatches) ||
      [];
    const subsRaw =
      (Array.isArray(src.subscriptions) && src.subscriptions) ||
      (Array.isArray(src.mpSubscriptions) && src.mpSubscriptions) ||
      (src.mpSubscription && typeof src.mpSubscription === 'object' ? [src.mpSubscription] : []);

    const embyWatchUrl = safeUrl(src.embyWatchUrl || fallback.embyWatchUrl || '', { allowRelative: false });
    const fnosWatchUrl = safeUrl(src.fnosWatchUrl || fallback.fnosWatchUrl || '', { allowRelative: false });
    const openlistWatchUrl = safeUrl(src.openlistWatchUrl || fallback.openlistWatchUrl || '', { allowRelative: false });
    const tmdbId = String(src.tmdbId || src.tmdb_id || fallback.tmdbId || '').trim();
    const embyId = String(src.embyId || src.id || fallback.embyId || '').trim();
    const fallbackMediums = extractItemMediums(src).length ? extractItemMediums(src) : extractItemMediums(fallback);
    const fallbackSpecs = Array.isArray(src.specs) && src.specs.length
      ? src.specs
      : Array.isArray(fallback.specs)
        ? fallback.specs
        : [];

    return {
      title,
      originalTitle,
      year,
      mediaType,
      runtimeMin: Number.isFinite(runtimeMin) && runtimeMin > 0 ? Math.round(runtimeMin) : 0,
      rating: Number.isFinite(rating) && rating > 0 ? rating : 0,
      doubanRating: Number.isFinite(doubanRating) && doubanRating > 0 ? doubanRating : 0,
      genres,
      directors: directors.map((d) => (typeof d === 'object' ? d.name : String(d || ''))).filter(Boolean),
      cast,
      overview,
      posterUrl,
      backdropUrl,
      copies,
      inFlight: inFlightRaw,
      subscriptions: subsRaw,
      embyWatchUrl,
      fnosWatchUrl,
      openlistWatchUrl,
      tmdbId,
      embyId,
      fallbackMediums,
      fallbackSpecs,
    };
  }

  function renderMediaDetailHtml(detailState, { inPanel = false } = {}) {
    if (!detailState) {
      return `<div class="mh-empty-state"><div class="mh-empty-title">点击对话中的海报卡片查看影片详情</div></div>`;
    }
    const { loading, error, data, fallback } = detailState;
    const d = normalizeDetailPayload(data, fallback || {});
    const typeLabel = d.mediaType === 'tv' || d.mediaType === 'series' ? '剧集' : d.mediaType === 'movie' ? '电影' : '';

    const metaParts = [];
    if (d.year) metaParts.push(d.year);
    if (typeLabel) metaParts.push(typeLabel);
    if (d.runtimeMin > 0) metaParts.push(`${d.runtimeMin} 分钟`);

    const ratingsHtml = [];
    if (d.rating > 0) {
      ratingsHtml.push(`<span class="mh-detail-rating is-tmdb">${svgStar(11)}<span>TMDB ${d.rating.toFixed(1)}</span></span>`);
    }
    if (d.doubanRating > 0) {
      ratingsHtml.push(`<span class="mh-detail-rating is-douban">${svgStar(11)}<span>豆瓣 ${d.doubanRating.toFixed(1)}</span></span>`);
    }

    const posterHtml = d.posterUrl
      ? `<img src="${esc(d.posterUrl)}" alt="${esc(d.title)}" data-mh-img="poster" data-mh-title="${esc(d.title)}" loading="lazy" decoding="async" />`
      : buildPosterFallbackHtml(d.title, inPanel);

    const copiesHtml = d.copies.length
      ? d.copies
          .map(
            (cp, idx) => `
              <div class="mh-copy-row">
                <div class="mh-copy-top">
                  <div class="mh-copy-badges">
                    ${cp.medium ? `<span class="mh-med-badge ${esc(cp.medium.cls)}">${esc(cp.medium.label)}</span>` : ''}
                    ${cp.specs.map((sp) => `<span class="mh-spec-tag">${esc(sp)}</span>`).join('')}
                    ${cp.size ? `<span class="mh-copy-size mono">${esc(cp.size)}</span>` : ''}
                  </div>
                  <div class="mh-copy-ops">
                    ${
                      cp.openlistWatchUrl
                        ? `<a class="mh-mini-btn is-openlist" href="${esc(cp.openlistWatchUrl)}" target="_blank" rel="noopener noreferrer" title="打开 OpenList 115 外链">
                            ${svgExternal(11)}<span>打开外链</span>
                          </a>`
                        : ''
                    }
                    ${
                      cp.path
                        ? `<button type="button" class="mh-mini-btn" data-detail-action="copy-path" data-path="${esc(cp.path)}" title="复制路径">
                            ${svgCopy(11)}<span>复制</span>
                          </button>`
                        : ''
                    }
                  </div>
                </div>
                ${cp.path ? `<div class="mh-copy-path mono" title="${esc(cp.path)}">${esc(cp.path)}</div>` : cp.label ? `<div class="mh-copy-path">${esc(cp.label)}</div>` : ''}
              </div>
            `
          )
          .join('')
      : d.fallbackMediums.length
        ? `
          <div class="mh-copy-row">
            <div class="mh-copy-top">
              <div class="mh-copy-badges">
                ${renderMediumBadgesHtml(d.fallbackMediums)}
                ${d.fallbackSpecs.map((sp) => `<span class="mh-spec-tag">${esc(sp)}</span>`).join('')}
              </div>
            </div>
            <div class="mh-copy-empty-hint">${loading ? '正在查询详细路径…' : '暂无更细粒度的文件路径信息'}</div>
          </div>
        `
        : `<div class="mh-detail-muted">${loading ? '正在检索全屋 115 / NAS / qB 片源路径…' : '本地与网盘暂未匹配到入库副本'}</div>`;

    const statusCards = [];
    for (const dl of d.inFlight) {
      const pct = Math.min(100, Math.max(0, Number(dl.progressPct ?? Math.round((Number(dl.progress) || 0) * 100))));
      statusCards.push(`
        <div class="mh-inflight-row">
          <span class="badge badge-accent">下载中 ${pct}%</span>
          <span class="mh-inflight-title" title="${esc(dl.name || dl.title || '')}">${esc(dl.name || dl.title || '进行中任务')}</span>
          ${dl.dlspeedLabel || dl.dlSpeedMbps ? `<span class="mh-inflight-meta mono">↓ ${esc(fmtSpeedFromBytesOrMbps(dl, 'dl'))}</span>` : ''}
        </div>
      `);
    }
    for (const sub of d.subscriptions) {
      statusCards.push(`
        <div class="mh-inflight-row">
          <span class="badge badge-indigo">追剧订阅</span>
          <span class="mh-inflight-title">${esc(sub.name || sub.title || d.title)}</span>
          ${sub.state || sub.progressText ? `<span class="mh-inflight-meta">${esc(sub.progressText || sub.state)}</span>` : ''}
        </div>
      `);
    }

    const askPrompt = `帮我查一下《${d.title}》有没有更高画质的 4K/DoVi 资源`;

    return `
      <div class="mh-detail-root${inPanel ? ' is-panel' : ' is-modal'}">
        <div class="mh-detail-hero">
          ${
            d.backdropUrl
              ? `<img class="mh-detail-backdrop" src="${esc(d.backdropUrl)}" alt="" data-mh-img="backdrop" loading="lazy" decoding="async" />`
              : ''
          }
          <div class="mh-detail-hero-scrim" aria-hidden="true"></div>
          <div class="mh-detail-hero-inner">
            <div class="mh-detail-poster">${posterHtml}</div>
            <div class="mh-detail-head">
              <h3 class="mh-detail-title">${esc(d.title)}</h3>
              ${d.originalTitle && d.originalTitle !== d.title ? `<div class="mh-detail-orig">${esc(d.originalTitle)}</div>` : ''}
              ${metaParts.length ? `<div class="mh-detail-meta">${esc(metaParts.join(' · '))}</div>` : ''}
              ${ratingsHtml.length ? `<div class="mh-detail-ratings">${ratingsHtml.join('')}</div>` : ''}
              ${
                d.genres.length
                  ? `<div class="mh-detail-genres">${d.genres
                      .slice(0, 5)
                      .map((g) => `<span class="mh-genre-pill">${esc(g)}</span>`)
                      .join('')}</div>`
                  : ''
              }
            </div>
          </div>
        </div>

        ${loading ? `<div class="mh-detail-loading-bar">${svgRefresh(12, true)}<span>正在同步 TMDB 元数据与全屋路径…</span></div>` : ''}
        ${
          error && !loading
            ? `<div class="mh-detail-warn">${esc(error)}</div>`
            : ''
        }

        <div class="mh-detail-body">
          ${
            d.directors.length || d.cast.length
              ? `
                <div class="mh-detail-credits">
                  ${
                    d.directors.length
                      ? `<div class="mh-credit-row"><span class="mh-credit-lbl">导演</span><span class="mh-credit-val">${esc(d.directors.join(' / '))}</span></div>`
                      : ''
                  }
                  ${
                    d.cast.length
                      ? `<div class="mh-credit-row"><span class="mh-credit-lbl">主演</span><span class="mh-credit-val">${esc(d.cast.join(' · '))}</span></div>`
                      : ''
                  }
                </div>
              `
              : ''
          }

          <div class="mh-detail-section">
            <div class="mh-detail-sec-title">剧情简介</div>
            <p class="mh-detail-overview">${esc(d.overview || (loading ? '正在加载剧情简介…' : '暂无中文剧情简介'))}</p>
          </div>

          <div class="mh-detail-section">
            <div class="mh-detail-sec-title">存储介质与文件路径</div>
            <div class="mh-copy-list">${copiesHtml}</div>
          </div>

          ${
            statusCards.length
              ? `
                <div class="mh-detail-section">
                  <div class="mh-detail-sec-title">在途 / 订阅状态</div>
                  <div class="mh-inflight-list">${statusCards.join('')}</div>
                </div>
              `
              : ''
          }
        </div>

        <div class="mh-detail-foot">
          ${
            d.embyWatchUrl
              ? `<a class="btn btn-primary btn-sm mh-detail-btn" href="${esc(d.embyWatchUrl)}" target="_blank" rel="noopener noreferrer">
                  ${svgPlay(12)}<span>在 Emby 播放</span>
                </a>`
              : ''
          }
          ${
            d.fnosWatchUrl
              ? `<a class="btn btn-tonal btn-sm mh-detail-btn" href="${esc(d.fnosWatchUrl)}" target="_blank" rel="noopener noreferrer" data-detail-action="fnos-open" data-title="${esc(d.title)}">
                  ${svgExternal(12)}<span>打开飞牛影视</span>
                </a>`
              : ''
          }
          ${
            d.openlistWatchUrl
              ? `<a class="btn btn-tonal btn-sm mh-detail-btn is-openlist" href="${esc(d.openlistWatchUrl)}" target="_blank" rel="noopener noreferrer" title="通过 OpenList 打开 115 网盘外链">
                  ${svgExternal(12)}<span>OpenList 115 外链</span>
                </a>`
              : ''
          }
          <button type="button" class="btn ${d.embyWatchUrl ? 'btn-tonal' : 'btn-primary'} btn-sm mh-detail-btn" data-detail-action="ask-ai" data-prompt="${esc(askPrompt)}">
            ${svgSparkles(12)}<span>问 AI 搜片 / 洗版</span>
          </button>
        </div>
      </div>
    `;
  }

  function buildMediaDetailQuery({ embyId = '', tmdbId = '', title = '', mediaType = '' } = {}) {
    const qs = new URLSearchParams();
    if (embyId) qs.set('embyId', String(embyId));
    if (tmdbId) qs.set('tmdbId', String(tmdbId));
    if (title) qs.set('title', String(title));
    if (mediaType && mediaType !== 'other' && mediaType !== 'unknown') qs.set('mediaType', String(mediaType));
    return qs.toString();
  }

  function handleDetailInteraction(e, { closeIfModal = null } = {}) {
    const actEl = e.target?.closest?.('[data-detail-action]');
    if (!actEl) return false;
    const act = actEl.getAttribute('data-detail-action');
    if (act === 'copy-path') {
      const p = actEl.getAttribute('data-path') || '';
      if (p) copyText(p, '文件路径已复制');
      return true;
    }
    if (act === 'fnos-open') {
      handleOpenFnosHint(actEl.getAttribute('data-title') || '');
      return false; // allow default anchor navigation
    }
    if (act === 'ask-ai') {
      const prompt = actEl.getAttribute('data-prompt') || '';
      if (typeof closeIfModal === 'function') closeIfModal();
      if (activeTab !== 'chat') switchTab('chat');
      if (prompt) {
        if (streaming) {
          fillComposer(prompt);
          toast('当前正在生成回复，已帮你填入输入框', 'info');
        } else {
          sendChatMessage(prompt);
        }
      }
      return true;
    }
    return false;
  }

  async function openMediaDetailModal({ embyId = '', tmdbId = '', title = '', mediaType = '', fallbackItem = null } = {}) {
    abortSafe(modalDetailAbort);
    modalDetailAbort = new AbortController();
    const signal = modalDetailAbort.signal;

    const state = {
      loading: true,
      error: '',
      data: null,
      fallback: fallbackItem || { embyId, tmdbId, title, mediaType },
    };

    const modalTitle = String(title || fallbackItem?.title || '影片详情').trim();
    let mountedBody = null;

    openModal({
      title: modalTitle,
      subtitle: '全屋片源详情 · 存储路径与一键观看调度',
      width: 680,
      contentHtml: renderMediaDetailHtml(state, { inPanel: false }),
      onMount(bodyEl, { close }) {
        mountedBody = bodyEl;
        if (typeof modalDetailUnbind === 'function') modalDetailUnbind();
        modalDetailUnbind = attachImageErrorFallback(bodyEl);
        bodyEl.addEventListener('click', (ev) => {
          handleDetailInteraction(ev, { closeIfModal: close });
        });
      },
    });

    const queryStr = buildMediaDetailQuery({ embyId, tmdbId, title, mediaType });
    if (!queryStr) {
      state.loading = false;
      if (mountedBody && document.body.contains(mountedBody)) {
        mountedBody.innerHTML = renderMediaDetailHtml(state, { inPanel: false });
      }
      return;
    }

    try {
      const res = await apiGet(`${API_BASE}/media-detail?${queryStr}`, { signal });
      if (destroyed || signal.aborted) return;
      state.data = res;
      state.loading = false;
      if (mountedBody && document.body.contains(mountedBody)) {
        mountedBody.innerHTML = renderMediaDetailHtml(state, { inPanel: false });
      }
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      state.loading = false;
      state.error = err?.message || '未能拉取更多详情，已展示本地摘要';
      if (mountedBody && document.body.contains(mountedBody)) {
        mountedBody.innerHTML = renderMediaDetailHtml(state, { inPanel: false });
      }
    }
  }

  async function inspectMediaInChatSidePanel({ embyId = '', tmdbId = '', title = '', mediaType = '', fallbackItem = null } = {}) {
    if (!isDesktopSplit()) {
      openMediaDetailModal({ embyId, tmdbId, title, mediaType, fallbackItem });
      return;
    }

    abortSafe(sideDetailAbort);
    sideDetailAbort = new AbortController();
    const signal = sideDetailAbort.signal;

    sidePanelMode = 'detail';
    sideDetailState = {
      key: `${tmdbId || embyId || title}`,
      loading: true,
      error: '',
      data: null,
      fallback: fallbackItem || { embyId, tmdbId, title, mediaType },
    };
    renderChatSidePanel();

    const queryStr = buildMediaDetailQuery({ embyId, tmdbId, title, mediaType });
    if (!queryStr) {
      sideDetailState.loading = false;
      renderChatSidePanel();
      return;
    }

    try {
      const res = await apiGet(`${API_BASE}/media-detail?${queryStr}`, { signal });
      if (destroyed || signal.aborted) return;
      if (sideDetailState) {
        sideDetailState.data = res;
        sideDetailState.loading = false;
        renderChatSidePanel();
      }
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      if (sideDetailState) {
        sideDetailState.loading = false;
        sideDetailState.error = err?.message || '未能拉取更多详情，已展示卡片摘要';
        renderChatSidePanel();
      }
    }
  }

  function extractCardFallbackInfo(cardEl) {
    if (!cardEl) return null;
    const title = cardEl.querySelector('.gui-media-title')?.textContent?.trim() || '';
    const origText = cardEl.querySelector('.gui-media-orig')?.textContent?.trim() || '';
    const yearMatch = origText.match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? yearMatch[0] : '';
    const tmdbId = cardEl.getAttribute('data-tmdb-id') || '';
    const rawMediaId = cardEl.getAttribute('data-media-id') || '';
    const embyId = rawMediaId && !rawMediaId.startsWith('tmdb-') && !rawMediaId.startsWith('media-') ? rawMediaId : '';
    const typeChip = cardEl.querySelector('.gui-media-type-chip')?.textContent?.trim() || '';
    const mediaType = typeChip.includes('剧') || typeChip.includes('番') ? 'tv' : typeChip.includes('影') ? 'movie' : '';
    const posterUrl = cardEl.querySelector('.gui-media-poster-img')?.getAttribute('src') || '';
    const specs = Array.from(cardEl.querySelectorAll('.gui-media-spec-pill'))
      .map((el) => el.textContent?.trim())
      .filter(Boolean);
    const overview = cardEl.querySelector('.gui-media-verdict')?.textContent?.trim() || '';
    let rating = 0;
    const ratingScoreEl = cardEl.querySelector('.gui-media-rating-score');
    if (ratingScoreEl) {
      const parsed = parseFloat(ratingScoreEl.textContent || '');
      if (Number.isFinite(parsed) && parsed > 0) rating = parsed;
    }
    const invBadges = Array.from(cardEl.querySelectorAll('.gui-media-inv-badge'))
      .map((el) => el.textContent?.trim())
      .filter(Boolean);

    return {
      embyId,
      tmdbId,
      title,
      mediaType,
      fallbackItem: {
        embyId,
        tmdbId,
        title,
        year,
        mediaType,
        posterUrl,
        specs,
        overview,
        rating,
        mediums: invBadges,
      },
    };
  }

  /* ==========================================================================
   * Tab 1 Right Inspector Side Panel (Active Tasks <-> Selected Poster Detail)
   * ========================================================================== */
  function renderChatSidePanel() {
    if (isStale() || !chatSideEl) return;

    const dlCount = activeTorrents.length;
    const subCount = activeSubscriptions.length;
    const totalActive = dlCount + subCount;

    const headerHtml = `
      <div class="mh-side-head">
        ${
          sidePanelMode === 'detail'
            ? `
              <button type="button" class="mh-side-back-btn" data-mh-action="side-mode" data-mode="active">
                ${svgArrowLeft(13)}
                <span>返回进行中</span>
              </button>
              <span class="mh-side-head-tag">影片详情</span>
            `
            : `
              <div class="mh-side-seg">
                <button type="button" class="mh-side-seg-btn is-active" data-mh-action="side-mode" data-mode="active">
                  <span>进行中</span>
                  ${totalActive > 0 ? `<span class="mh-side-count">${totalActive}</span>` : ''}
                </button>
                <button type="button" class="mh-side-seg-btn" data-mh-action="side-mode" data-mode="detail" ${sideDetailState ? '' : 'disabled title="点击左侧海报卡片后可在此查看详情"'}>
                  <span>影片详情</span>
                </button>
              </div>
              <div class="mh-side-head-ops">
                <button type="button" class="mh-icon-btn-sm" data-mh-action="refresh-tasks" title="刷新实时任务">
                  ${svgRefresh(12, tasksLoading)}
                </button>
                <button type="button" class="mh-link-btn" data-mh-action="switch-tab" data-tab="active" title="打开完整进行中页面">
                  <span>全部</span>${svgArrowRight(11)}
                </button>
              </div>
            `
        }
      </div>
    `;

    if (sidePanelMode === 'detail') {
      chatSideEl.innerHTML = `
        ${headerHtml}
        <div class="mh-side-body">
          ${renderMediaDetailHtml(sideDetailState, { inPanel: true })}
        </div>
      `;
      return;
    }

    // State A: Active Tasks Live Sidebar
    const dlHtml = activeTorrents.length
      ? activeTorrents
          .slice(0, 6)
          .map((t) => {
            const st = classifyTorrentState(t.state);
            const pct = Math.min(100, Math.max(0, Number(t.progressPct ?? Math.round((Number(t.progress) || 0) * 100))));
            const hash = String(t.fullHash || t.hash || t.hash8 || '');
            const isBusy = busyHashes.has(hash);
            const displayTitle = String(t.cleanTitle || t.title || t.name || hash).trim();
            const poster = safePosterSrc(t.posterUrl || t.poster || '');
            return `
              <div class="mh-side-task-card">
                <div
                  class="mh-side-task-poster"
                  data-mh-action="inspect-active-torrent"
                  data-hash="${esc(hash)}"
                  role="button"
                  tabindex="0"
                  title="查看《${esc(displayTitle)}》详情"
                >
                  ${
                    poster
                      ? `<img src="${esc(poster)}" alt="${esc(displayTitle)}" data-mh-img="poster-sm" data-mh-title="${esc(displayTitle)}" loading="lazy" decoding="async" />`
                      : buildPosterFallbackHtml(displayTitle, true)
                  }
                </div>
                <div class="mh-side-task-main">
                  <div class="mh-side-task-top">
                    <div
                      class="mh-side-task-title"
                      data-mh-action="inspect-active-torrent"
                      data-hash="${esc(hash)}"
                      title="${esc(t.name || displayTitle)}"
                    >${esc(displayTitle)}</div>
                    <button
                      type="button"
                      class="mh-icon-btn-sm"
                      data-mh-action="toggle-active-torrent"
                      data-hash="${esc(hash)}"
                      title="${st.isPaused ? '恢复下载' : '暂停下载'}"
                      ${isBusy ? 'disabled' : ''}
                    >
                      ${isBusy ? svgRefresh(11, true) : st.isPaused ? svgPlay(11) : svgPause(11)}
                    </button>
                  </div>
                  <div class="mh-torrent-bar-wrap">
                    <div class="mh-torrent-bar">
                      <div class="mh-torrent-bar-fill is-${st.kind}" style="width:${pct}%"></div>
                    </div>
                    <span class="mh-torrent-pct mono">${pct}%</span>
                  </div>
                  <div class="mh-side-task-meta mono">
                    <span>↓ ${esc(fmtSpeedFromBytesOrMbps(t, 'dl'))}</span>
                    ${t.eta >= 0 && pct < 100 ? `<span>ETA ${esc(fmtEta(t.eta))}</span>` : `<span>${esc(st.label)}</span>`}
                    <span>${esc(fmtSizeAny(t))}</span>
                  </div>
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="mh-side-empty">${tasksLoading ? '正在同步 qB 队列…' : configData.qbUrl ? '当前没有正在下载的任务' : '尚未接入 qBittorrent'}</div>`;

    const subsHtml = activeSubscriptions.length
      ? activeSubscriptions
          .slice(0, 6)
          .map((sub, idx) => {
            const poster = safePosterSrc(sub.posterUrl || sub.poster || '');
            const subTitle = sub.name || sub.title || `订阅 #${sub.id}`;
            const epText = formatSubEpisodeBadge(sub);
            return `
              <button
                type="button"
                class="mh-side-sub-item"
                data-mh-action="inspect-sub"
                data-idx="${idx}"
                title="点击查看《${esc(subTitle)}》详情"
              >
                <div class="mh-side-sub-poster">
                  ${
                    poster
                      ? `<img src="${esc(poster)}" alt="${esc(subTitle)}" data-mh-img="poster-sm" data-mh-title="${esc(subTitle)}" loading="lazy" decoding="async" />`
                      : buildPosterFallbackHtml(subTitle, true)
                  }
                </div>
                <div class="mh-side-sub-info">
                  <div class="mh-side-sub-title">${esc(subTitle)}</div>
                  <div class="mh-side-sub-meta">
                    ${sub.year ? `<span>${esc(sub.year)}</span>` : ''}
                    ${epText ? `<span class="mh-side-sub-badge">${esc(epText)}</span>` : ''}
                  </div>
                </div>
              </button>
            `;
          })
          .join('')
      : `<div class="mh-side-empty">${tasksLoading ? '正在同步 MP 订阅…' : '暂无进行中的追剧订阅'}</div>`;

    chatSideEl.innerHTML = `
      ${headerHtml}
      <div class="mh-side-body">
        <div class="mh-side-telemetry">
          <div class="mh-side-tel-cell">
            <span class="mh-side-tel-lbl">下载</span>
            <strong class="mh-side-tel-val mono">↓ ${esc(fmtSpeed(qbSummary.dlSpeedMbps))}</strong>
          </div>
          <div class="mh-side-tel-cell">
            <span class="mh-side-tel-lbl">上传</span>
            <strong class="mh-side-tel-val mono">↑ ${esc(fmtSpeed(qbSummary.upSpeedMbps))}</strong>
          </div>
          <div class="mh-side-tel-cell">
            <span class="mh-side-tel-lbl">剩余盘</span>
            <strong class="mh-side-tel-val mono">${esc(fmtGb(qbSummary.freeDiskGb))}</strong>
          </div>
        </div>

        <div class="mh-side-section">
          <div class="mh-side-sec-head">
            <span>下载任务（${dlCount}）</span>
            ${dlCount > 6 ? `<button type="button" class="mh-link-btn" data-mh-action="switch-tab" data-tab="active">+${dlCount - 6} 更多</button>` : ''}
          </div>
          <div class="mh-side-task-list">${dlHtml}</div>
        </div>

        <div class="mh-side-section">
          <div class="mh-side-sec-head">
            <span>追剧 / 洗版订阅（${subCount}）</span>
            ${subCount > 6 ? `<button type="button" class="mh-link-btn" data-mh-action="switch-tab" data-tab="active">+${subCount - 6} 更多</button>` : ''}
          </div>
          <div class="mh-side-sub-list">${subsHtml}</div>
        </div>

        ${
          watchTasks.length
            ? `
              <div class="mh-side-watch-pill">
                ${svgBell(12)}
                <span>${watchTasks.length} 个任务已开启完成提醒（通知管家收件箱）</span>
              </div>
            `
            : ''
        }

        <div class="mh-side-tip">
          ${svgSparkles(12)}
          <span>点击左侧对话中的任意海报，即可在此处展开影片简介、存储路径与一键播放</span>
        </div>
      </div>
    `;
  }

  /* ==========================================================================
   * Tab 1: Tool Trace, Confirmation Card & Message Stream Renderers
   * ========================================================================== */
  function renderToolTraceHtml(toolTrace, { msgId = '', isLive = false, statusText = '' } = {}) {
    const list = Array.isArray(toolTrace) ? toolTrace : [];
    if (!isLive && !list.length) return '';

    if (isLive) {
      const activeTool = [...list].reverse().find((t) => t.running);
      const label = statusText || (activeTool ? `正在${activeTool.label || activeTool.tool}…` : '正在分析请求并检索片源…');
      const doneChips = list
        .filter((t) => !t.running)
        .map((t) => {
          const ok = t.ok !== false;
          return `<span class="mh-trace-chip ${ok ? 'is-ok' : 'is-err'}">${ok ? svgCheck(11) : svgX(11)}<span>${esc(t.label || t.tool)}</span></span>`;
        })
        .join('');
      return `
        <div class="mh-trace is-live">
          <div class="mh-trace-live-row">
            <span class="mh-live-dot" aria-hidden="true"></span>
            <span class="mh-trace-live-text">${esc(label)}</span>
          </div>
          ${doneChips ? `<div class="mh-trace-done-chips">${doneChips}</div>` : ''}
        </div>
      `;
    }

    const isExpanded = expandedTraceMsgIds.has(String(msgId));
    const summaryParts = list.slice(0, 4).map((t) => {
      const ok = t.ok !== false;
      return `<span class="mh-trace-sum-item ${ok ? 'is-ok' : 'is-err'}">${ok ? '✓' : '×'} ${esc(t.label || t.tool)}</span>`;
    });
    if (list.length > 4) {
      summaryParts.push(`<span class="mh-trace-sum-more">+${list.length - 4}</span>`);
    }

    const detailRows = list
      .map((t) => {
        const ok = t.ok !== false;
        return `
          <div class="mh-trace-detail-row">
            <span class="mh-trace-detail-icon ${ok ? 'is-ok' : 'is-err'}">${ok ? svgCheck(11) : svgX(11)}</span>
            <span class="mh-trace-detail-label">${esc(t.label || t.tool)}</span>
            ${t.summary ? `<span class="mh-trace-detail-sum">${esc(t.summary)}</span>` : ''}
          </div>
        `;
      })
      .join('');

    return `
      <div class="mh-trace${isExpanded ? ' is-open' : ''}">
        <button
          type="button"
          class="mh-trace-toggle"
          data-mh-action="toggle-trace"
          data-msg-id="${esc(msgId)}"
          aria-expanded="${isExpanded ? 'true' : 'false'}"
        >
          <span class="mh-trace-sum-list">${summaryParts.join('<span class="mh-trace-sep">·</span>')}</span>
          <span class="mh-trace-chev">${svgChevronDown(12)}</span>
        </button>
        ${isExpanded ? `<div class="mh-trace-details">${detailRows}</div>` : ''}
      </div>
    `;
  }

  function renderPendingConfirmHtml(msg) {
    const pc = msg?.pendingConfirm;
    if (!pc || typeof pc !== 'object') return '';

    const msgId = String(msg.id || '');
    const localState = confirmStateByMsgId.get(msgId);
    const serverDecision = String(pc.decision || pc.status || '').trim().toLowerCase();
    const resolvedStatus =
      localState?.status ||
      (serverDecision === 'approved' || serverDecision === 'approve'
        ? 'approved'
        : serverDecision === 'rejected' || serverDecision === 'reject' || serverDecision === 'cancelled'
          ? 'rejected'
          : '');

    const risk = String(pc.riskLevel || 'medium').trim().toLowerCase();
    const isHigh = risk === 'high';
    const riskBadgeCls = isHigh ? 'is-high' : risk === 'low' ? 'is-low' : 'is-medium';
    const riskLabel = isHigh ? '高危写操作' : risk === 'low' ? '执行确认' : '需确认操作';
    const argEntries = formatConfirmArgsEntries(pc.args);

    let footerHtml = '';
    if (resolvedStatus === 'approved') {
      footerHtml = `<div class="mh-confirm-resolved is-approved">${svgCheck(13)}<span>已确认执行</span></div>`;
    } else if (resolvedStatus === 'rejected') {
      footerHtml = `<div class="mh-confirm-resolved is-rejected">${svgX(13)}<span>已取消本次操作</span></div>`;
    } else {
      const isBusy = resolvedStatus === 'submitting';
      footerHtml = `
        <div class="mh-confirm-actions">
          <button
            type="button"
            class="mh-confirm-btn ${isHigh ? 'is-danger' : 'is-primary'}"
            data-mh-action="confirm-decision"
            data-decision="approve"
            data-msg-id="${esc(msgId)}"
            ${isBusy ? 'disabled' : ''}
          >
            ${isBusy ? svgRefresh(13, true) : svgCheck(13)}
            <span>${isBusy ? '执行中…' : '确认执行'}</span>
          </button>
          <button
            type="button"
            class="mh-confirm-btn is-cancel"
            data-mh-action="confirm-decision"
            data-decision="reject"
            data-msg-id="${esc(msgId)}"
            ${isBusy ? 'disabled' : ''}
          >
            <span>取消</span>
          </button>
        </div>
      `;
    }

    return `
      <section class="mh-confirm-card ${isHigh ? 'is-high-risk' : ''}" data-confirm-msg-id="${esc(msgId)}">
        <div class="mh-confirm-head">
          <div class="mh-confirm-title-row">
            <span class="mh-confirm-ico">${svgShieldAlert(15)}</span>
            <strong class="mh-confirm-title">${esc(pc.title || '请确认即将执行的操作')}</strong>
          </div>
          <div class="mh-confirm-badges">
            <span class="mh-risk-pill ${riskBadgeCls}">${esc(riskLabel)}</span>
            ${pc.toolName ? `<span class="mh-tool-code">${esc(pc.toolName)}</span>` : ''}
          </div>
        </div>
        ${pc.summary ? `<p class="mh-confirm-summary">${esc(pc.summary)}</p>` : ''}
        ${
          argEntries.length
            ? `
              <div class="mh-confirm-args">
                ${argEntries
                  .map(
                    (it) => `
                      <div class="mh-confirm-arg-item">
                        <span class="mh-confirm-arg-k">${esc(it.key)}</span>
                        <span class="mh-confirm-arg-v">${esc(it.value)}</span>
                      </div>
                    `
                  )
                  .join('')}
              </div>
            `
            : ''
        }
        ${footerHtml}
      </section>
    `;
  }

  function renderWelcomeHtml() {
    const unconfiguredBanner =
      overviewLoaded && !configuredAny
        ? `
          <div class="mh-setup-hint-bar">
            <span class="mh-setup-hint-dot" aria-hidden="true"></span>
            <span class="mh-setup-hint-text">可点右上角「服务接入」绑定 MP/Emby/qB/飞牛影视，当前已支持 TMDB 搜片</span>
            <button type="button" class="mh-setup-hint-btn" data-mh-action="open-config-drawer">去接入</button>
          </div>
        `
        : '';

    const chipsHtml = STARTER_CHIPS.map(
      (chip, idx) => `
        <button type="button" class="mh-starter-chip" data-mh-action="starter-chip" data-chip-idx="${idx}">
          <div class="mh-starter-chip-head">
            <span class="mh-starter-chip-title">${esc(chip.title)}</span>
            <span class="mh-starter-chip-tag">${esc(chip.tag)}</span>
          </div>
          <div class="mh-starter-chip-prompt">${esc(chip.prompt)}</div>
        </button>
      `
    ).join('');

    return `
      <div class="mh-welcome">
        <div class="mh-welcome-emblem">${svgFilm(26)}</div>
        <h2 class="mh-welcome-title">想看什么电影，或者查家里哪有片源？</h2>
        <p class="mh-welcome-sub">直接对话即可联动 TMDB、豆瓣与全屋 Emby / OpenList / qBittorrent / MoviePilot，支持海报点选详情与安全下单。</p>
        ${unconfiguredBanner}
        <div class="mh-starter-grid">${chipsHtml}</div>
      </div>
    `;
  }

  function renderSingleMessageHtml(msg, idx) {
    const isUser = msg.role === 'user';
    const msgId = String(msg.id || `msg-${idx}`);

    if (isUser) {
      return `
        <article class="mh-msg is-user" data-msg-id="${esc(msgId)}">
          <div class="mh-user-bubble">${esc(msg.content || '')}</div>
          ${msg.createdAt ? `<div class="mh-msg-meta is-right">${esc(fmtRelative(msg.createdAt))}</div>` : ''}
        </article>
      `;
    }

    const blocks = Array.isArray(msg.blocks)
      ? msg.blocks
      : Array.isArray(msg.uiBlocks)
        ? msg.uiBlocks
        : [];
    const hasFollowingUser = messages.slice(idx + 1).some((m) => m.role === 'user');
    const isDecision = hasDecisionStyleBlocks(blocks);
    let blocksHtml = '';
    if (blocks.length) {
      try {
        blocksHtml = renderGenUiBlocksHtml(blocks, {
          compact: false,
          acted: isDecision && actedMsgIds.has(msgId),
          stale: isDecision && hasFollowingUser,
          msgId,
        });
      } catch {
        blocksHtml = '';
      }
    }

    let mdHtml = '';
    try {
      mdHtml = renderMarkdownSafe(msg.content || '', { streaming: false });
    } catch {
      mdHtml = msg.content ? `<p class="mh-md-p">${esc(msg.content)}</p>` : '';
    }
    const traceHtml = renderToolTraceHtml(Array.isArray(msg.toolTrace) ? msg.toolTrace : [], { msgId, isLive: false });
    const confirmHtml = renderPendingConfirmHtml(msg);
    const modelShort = shortModelName(msg.modelUsed || msg.model || '');

    const retryHtml =
      msg.isError && msg.retryPrompt
        ? `<div class="mh-err-actions"><button type="button" class="btn btn-tonal btn-sm mh-retry-btn" data-mh-action="retry-msg" data-msg-id="${esc(msgId)}">${svgRefresh(12)}<span>重试</span></button></div>`
        : '';

    return `
      <article class="mh-msg is-assistant${msg.isError ? ' is-error' : ''}" data-msg-id="${esc(msgId)}">
        ${traceHtml}
        ${mdHtml ? `<div class="mh-md">${mdHtml}</div>` : ''}
        ${blocksHtml ? `<div class="mh-genui-host">${blocksHtml}</div>` : ''}
        ${confirmHtml}
        ${retryHtml}
        <div class="mh-msg-meta">
          ${modelShort ? `<span class="mh-msg-model">${esc(modelShort)}</span>` : ''}
          ${msg.createdAt ? `<span>${esc(fmtRelative(msg.createdAt))}</span>` : ''}
          ${
            msg.content
              ? `<button type="button" class="mh-msg-copy-btn" data-mh-action="copy-msg" data-msg-id="${esc(msgId)}" title="复制回复文本">${svgCopy(12)}</button>`
              : ''
          }
        </div>
      </article>
    `;
  }

  function renderLiveTurnInnerHtml() {
    if (!liveTurn) return '';
    const traceHtml = renderToolTraceHtml(liveTurn.toolTrace, {
      isLive: true,
      statusText: liveTurn.statusText,
    });
    const mdHtml = renderMarkdownSafe(liveTurn.content || '', { streaming: true });
    return `
      ${traceHtml}
      ${
        mdHtml
          ? `<div class="mh-md is-streaming">${mdHtml}<span class="mh-caret" aria-hidden="true"></span></div>`
          : `<div class="mh-streaming-placeholder" aria-hidden="true"><span></span><span></span><span></span></div>`
      }
    `;
  }

  function renderStream({ autoScroll = false } = {}) {
    if (isStale() || !streamEl) return;
    const wasNearBottom = userNearBottom || isViewportNearBottom();

    if (loadingMessages) {
      streamEl.innerHTML = `
        <div class="mh-stream-loading">
          <div class="mh-skel-line" style="width:38%;height:14px;"></div>
          <div class="mh-skel-line" style="width:82%;height:16px;"></div>
          <div class="mh-skel-line" style="width:66%;height:16px;"></div>
        </div>
      `;
      return;
    }

    if (!messages.length && !liveTurn) {
      streamEl.innerHTML = renderWelcomeHtml();
      return;
    }

    const parts = messages.map((m, idx) => renderSingleMessageHtml(m, idx));
    if (liveTurn) {
      parts.push(`
        <article class="mh-msg is-assistant is-live-turn" id="mhLiveTurn" data-msg-id="${esc(liveTurn.tempId)}">
          ${renderLiveTurnInnerHtml()}
        </article>
      `);
    }

    streamEl.innerHTML = parts.join('');

    if (autoScroll || wasNearBottom) {
      requestAnimationFrame(() => scrollToBottom(false));
    }
  }

  function scheduleLiveTurnUpdate() {
    if (liveRafId !== null || isStale()) return;
    liveRafId = requestAnimationFrame(() => {
      liveRafId = null;
      if (isStale() || !liveTurn) return;
      const liveEl = streamEl?.querySelector('#mhLiveTurn');
      if (!liveEl) {
        renderStream({ autoScroll: false });
        return;
      }
      const keepBottom = userNearBottom || isViewportNearBottom();
      liveEl.innerHTML = renderLiveTurnInnerHtml();
      if (keepBottom) scrollToBottom(false);
    });
  }

  /* ==========================================================================
   * Tab 2: 资源海报墙 (Library Poster Wall)
   * ========================================================================== */
  function parseMediumCountsFromResponse(rawCounts, items = []) {
    const c = rawCounts && typeof rawCounts === 'object' ? rawCounts : {};
    // Remember exact key conventions returned by backend if any
    if ('cloud115' in c) libraryMediumParamMap['115'] = 'cloud115';
    else if ('cloud_115' in c) libraryMediumParamMap['115'] = 'cloud_115';
    else libraryMediumParamMap['115'] = '115';

    if ('fnos_local' in c) libraryMediumParamMap.nas = 'fnos_local';
    else if ('local' in c) libraryMediumParamMap.nas = 'local';
    else if ('fnos' in c) libraryMediumParamMap.nas = 'fnos';
    else if ('nas' in c) libraryMediumParamMap.nas = 'nas';

    const count115 = Number(c['115'] ?? c.cloud115 ?? c.cloud_115 ?? c.cloud ?? 0) || 0;
    const countNas = Number(c.fnos_local ?? c.local ?? c.nas ?? c.fnos ?? 0) || 0;
    const countBoth = Number(c.both ?? 0) || 0;
    const countAll = Number(c.all ?? c.total ?? items.length) || items.length;
    return { all: countAll, '115': count115, nas: countNas, both: countBoth };
  }

  async function loadLibrary({ refresh = false } = {}) {
    if (destroyed) return;
    abortSafe(libraryAbort);
    libraryAbort = new AbortController();

    libraryLoading = true;
    libraryError = '';
    if (activeTab === 'library') renderLibraryPane();

    try {
      const qs = new URLSearchParams();
      if (libraryFilters.category && libraryFilters.category !== 'all') {
        qs.set('category', libraryFilters.category);
      }
      if (libraryFilters.type && libraryFilters.type !== 'all') {
        qs.set('type', libraryFilters.type);
      }
      if (libraryFilters.medium && libraryFilters.medium !== 'all') {
        const mapped = libraryMediumParamMap[libraryFilters.medium] || libraryFilters.medium;
        qs.set('medium', mapped);
      }
      if (libraryFilters.q.trim()) {
        qs.set('q', libraryFilters.q.trim());
      }
      if (libraryFilters.sort) {
        qs.set('sort', libraryFilters.sort);
      }
      if (refresh) {
        qs.set('refresh', '1');
      }

      const data = await apiGet(`${API_BASE}/library?${qs.toString()}`, { signal: libraryAbort.signal });
      if (destroyed) return;

      libraryLoaded = true;
      libraryItems = Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.library)
          ? data.library
          : [];
      libraryTotal = Number(data?.total ?? data?.totalCount ?? libraryItems.length) || libraryItems.length;

      const missingFromServer = Number(
        data?.missingPosters ?? data?.missingPosterCount ?? data?.stats?.missingPosters ?? NaN
      );
      if (Number.isFinite(missingFromServer) && missingFromServer >= 0) {
        libraryMissingPosters = missingFromServer;
      } else if (
        libraryFilters.medium === 'all' &&
        !libraryFilters.q.trim() &&
        libraryFilters.category === 'all' &&
        libraryFilters.type === 'all'
      ) {
        libraryMissingPosters = libraryItems.filter((it) => !safePosterSrc(it.posterUrl || it.poster || '')).length;
      }

      if (Array.isArray(data?.categories)) {
        libraryCategories = data.categories
          .map((cat) =>
            typeof cat === 'string'
              ? { id: cat, label: cat, count: null }
              : {
                  id: String(cat.id ?? cat.name ?? cat.value ?? ''),
                  label: String(cat.label ?? cat.name ?? cat.id ?? ''),
                  count: cat.count ?? null,
                }
          )
          .filter((cat) => cat.id && cat.label && cat.id !== 'all' && cat.label !== '全部');
      }
      if (data?.mediumCounts) {
        libraryMediumCounts = parseMediumCountsFromResponse(data.mediumCounts, libraryItems);
      } else if (libraryFilters.medium === 'all' && !libraryFilters.q && libraryFilters.category === 'all' && libraryFilters.type === 'all') {
        libraryMediumCounts = parseMediumCountsFromResponse({}, libraryItems);
      }
      libraryError = '';
      renderTopbar();
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      libraryError = err?.message || '读取资源海报墙失败';
    } finally {
      if (!destroyed) {
        libraryLoading = false;
        if (activeTab === 'library') renderLibraryPane();
      }
    }
  }

  async function handleScrapeLibraryPosters() {
    if (destroyed || libraryScraping) return;
    libraryScraping = true;
    if (activeTab === 'library') renderLibraryPane();
    if (activeTab === 'completed') renderCompletedPane();

    try {
      const res = await apiPost(`${API_BASE}/library/scrape`, {
        limit: 60,
        includeTasks: true,
      });
      if (destroyed) return;

      const scrapedCount =
        Number(
          res?.scrapedCount ??
            res?.scraped ??
            res?.updatedCount ??
            res?.updated ??
            res?.enrichedCount ??
            res?.enriched ??
            0
        ) || 0;
      const remainingMissing = Number(res?.remainingMissing ?? res?.missingPosters ?? NaN);
      if (Number.isFinite(remainingMissing) && remainingMissing >= 0) {
        libraryMissingPosters = remainingMissing;
      }

      if (scrapedCount > 0) {
        toast(`已补刮 ${scrapedCount} 部海报与元数据`, 'ok');
      } else if (res?.message) {
        toast(String(res.message), 'info');
      } else {
        toast('已完成补刮扫描，当前海报元数据均已最新', 'info');
      }

      await Promise.allSettled([
        loadLibrary({ refresh: true }),
        loadTasks({ silent: true }),
      ]);
    } catch (err) {
      if (!destroyed) {
        toast(err?.message || '补刮海报失败，请检查 TMDB 密钥与网络', 'danger');
      }
    } finally {
      if (!destroyed) {
        libraryScraping = false;
        if (activeTab === 'library') renderLibraryPane();
        if (activeTab === 'completed') renderCompletedPane();
      }
    }
  }

  function renderLibraryPane() {
    if (isStale() || !paneLibraryEl) return;

    // Preserve search input focus & cursor if user is typing
    const activeEl = document.activeElement;
    const keepSearchFocus = activeEl && activeEl.id === 'mhLibSearchInput';
    const selStart = keepSearchFocus ? activeEl.selectionStart : null;
    const selEnd = keepSearchFocus ? activeEl.selectionEnd : null;

    const categoryTabsHtml = [
      `<button type="button" class="mh-cat-tab${libraryFilters.category === 'all' ? ' is-active' : ''}" data-mh-action="lib-category" data-val="all"><span>全部</span>${libraryTotal > 0 ? `<sup class="mh-cat-sup mono">${libraryTotal}</sup>` : ''}</button>`,
      ...libraryCategories.map(
        (c) => `
          <button type="button" class="mh-cat-tab${libraryFilters.category === c.id ? ' is-active' : ''}" data-mh-action="lib-category" data-val="${esc(c.id)}">
            <span>${esc(c.label)}</span>
            ${c.count !== null && c.count !== undefined ? `<sup class="mh-cat-sup mono">${c.count}</sup>` : ''}
          </button>
        `
      ),
    ].join('');

    const typePills = [
      { id: 'all', label: '全部' },
      { id: 'movie', label: '电影' },
      { id: 'tv', label: '剧集' },
    ]
      .map(
        (p) => `
          <button type="button" class="mh-lib-type-opt${libraryFilters.type === p.id ? ' is-active' : ''}" data-mh-action="lib-type" data-val="${p.id}">
            ${esc(p.label)}
          </button>
        `
      )
      .join('');

    const mediumPills = [
      { id: 'all', label: '全部介质', count: libraryMediumCounts.all, tone: '' },
      { id: '115', label: '115 网盘', count: libraryMediumCounts['115'], tone: 'is-115' },
      { id: 'nas', label: '飞牛 NAS', count: libraryMediumCounts.nas, tone: 'is-nas' },
      { id: 'both', label: '双端都有', count: libraryMediumCounts.both, tone: 'is-both' },
    ]
      .map(
        (m) => `
          <button type="button" class="mh-med-filter-pill ${m.tone}${libraryFilters.medium === m.id ? ' is-active' : ''}" data-mh-action="lib-medium" data-val="${m.id}">
            <span>${esc(m.label)}</span>
            ${m.count > 0 || m.id === 'all' ? `<span class="mh-med-filter-cnt mono">${m.count}</span>` : ''}
          </button>
        `
      )
      .join('');

    let gridContentHtml = '';
    if (libraryLoading && !libraryItems.length) {
      const skels = Array.from({ length: 14 }, () => `
        <div class="mh-poster-card is-skel">
          <div class="mh-poster-frame mh-skel-shimmer"></div>
          <div class="mh-poster-caption">
            <div class="mh-skel-line" style="width:76%;height:13px;"></div>
            <div class="mh-skel-line" style="width:48%;height:11px;margin-top:5px;"></div>
          </div>
        </div>
      `).join('');
      gridContentHtml = `<div class="mh-poster-grid">${skels}</div>`;
    } else if (libraryError) {
      gridContentHtml = `
        <div class="mh-empty-panel is-err">
          <div class="mh-empty-title">${esc(libraryError)}</div>
          <div class="mh-empty-actions">
            <button type="button" class="btn btn-tonal btn-sm" data-mh-action="lib-refresh">重试</button>
            <button type="button" class="btn btn-primary btn-sm" data-mh-action="open-config-drawer">检查服务接入</button>
          </div>
        </div>
      `;
    } else if (!libraryItems.length) {
      const hasFilters =
        libraryFilters.q.trim() ||
        libraryFilters.type !== 'all' ||
        libraryFilters.medium !== 'all' ||
        libraryFilters.category !== 'all';
      gridContentHtml = `
        <div class="mh-empty-panel">
          <div class="mh-empty-icon">${svgFilm(24)}</div>
          <div class="mh-empty-title">${hasFilters ? '当前筛选条件下暂无匹配影片' : '海报墙暂无已入库影片'}</div>
          <div class="mh-empty-sub">${
            hasFilters
              ? '可以放宽介质、分类或搜索关键词再试一次。'
              : '请确认已在右上角「服务接入」中配置 Emby 或 OpenList 媒体库，并点击刷新同步。'
          }</div>
          <div class="mh-empty-actions">
            ${
              hasFilters
                ? `<button type="button" class="btn btn-tonal btn-sm" data-mh-action="lib-reset-filters">重置全部筛选</button>`
                : `<button type="button" class="btn btn-primary btn-sm" data-mh-action="open-config-drawer">前往服务接入</button>`
            }
          </div>
        </div>
      `;
    } else {
      const cardsHtml = libraryItems
        .map((item, idx) => {
          const title = String(item.title || item.name || '未命名影片').trim();
          const poster = safePosterSrc(item.posterUrl || item.poster || '');
          const rating = Number(item.rating ?? item.tmdbRating ?? 0);
          const highSpec = pickHighSpecBadge(item);
          const storagePillHtml = renderPosterStoragePillHtml(item);
          const subParts = [item.year, item.category].filter(Boolean);
          const embyWatch = safeUrl(item.embyWatchUrl || '', { allowRelative: false });
          const fnosWatch = safeUrl(item.fnosWatchUrl || '', { allowRelative: false });
          const openlistWatch = safeUrl(item.openlistWatchUrl || '', { allowRelative: false });
          const hasHoverLinks = Boolean(embyWatch || fnosWatch || openlistWatch);

          return `
            <article class="mh-poster-card${hasHoverLinks ? ' has-hover-bar' : ''}" data-mh-action="lib-open-detail" data-idx="${idx}" tabindex="0" role="button" aria-label="查看《${esc(title)}》详情">
              <div class="mh-poster-frame">
                ${
                  poster
                    ? `<img class="mh-poster-img" src="${esc(poster)}" alt="${esc(title)}" data-mh-img="poster" data-mh-title="${esc(title)}" loading="lazy" decoding="async" />`
                    : buildPosterFallbackHtml(title)
                }
                ${rating > 0 ? `<span class="mh-poster-rating mono">★ ${rating.toFixed(1)}</span>` : ''}
                ${highSpec ? `<span class="mh-poster-spec">${esc(highSpec)}</span>` : ''}
                <div class="mh-poster-scrim" aria-hidden="true"></div>
                ${storagePillHtml}
                ${
                  hasHoverLinks
                    ? `
                      <div class="mh-poster-hover-bar">
                        ${
                          embyWatch
                            ? `<a class="mh-poster-pill is-emby" href="${esc(embyWatch)}" target="_blank" rel="noopener noreferrer" data-stop-card="1" title="在 Emby 中直接播放">
                                ${svgPlay(9)}<span>Emby</span>
                              </a>`
                            : ''
                        }
                        ${
                          fnosWatch
                            ? `<a class="mh-poster-pill is-fnos" href="${esc(fnosWatch)}" target="_blank" rel="noopener noreferrer" data-stop-card="1" data-mh-action="fnos-jump" data-title="${esc(title)}" title="打开飞牛影视并复制片名">
                                <span>飞牛</span>
                              </a>`
                            : ''
                        }
                        ${
                          openlistWatch
                            ? `<a class="mh-poster-pill is-openlist" href="${esc(openlistWatch)}" target="_blank" rel="noopener noreferrer" data-stop-card="1" title="打开 OpenList 115 外链">
                                <span>115 外链</span>
                              </a>`
                            : ''
                        }
                      </div>
                    `
                    : ''
                }
              </div>
              <div class="mh-poster-caption">
                <h4 class="mh-poster-title" title="${esc(title)}">${esc(title)}</h4>
                <div class="mh-poster-sub">${esc(subParts.join(' · ') || (item.mediaType === 'tv' ? '剧集' : '电影'))}</div>
              </div>
            </article>
          `;
        })
        .join('');
      gridContentHtml = `<div class="mh-poster-grid">${cardsHtml}</div>`;
    }

    const totalCountLabel =
      libraryTotal > libraryItems.length
        ? `显示 <strong class="mono">${libraryItems.length}</strong> / 共 <strong class="mono">${libraryTotal}</strong> 部`
        : `共 <strong class="mono">${libraryItems.length}</strong> 部`;

    paneLibraryEl.innerHTML = `
      <div class="mh-page-inner is-cinema-wall">
        <header class="mh-lib-header">
          <div class="mh-lib-head-row">
            <div class="mh-cat-tabs" role="group" aria-label="影片分类筛选">
              ${categoryTabsHtml}
            </div>

            <div class="mh-lib-head-controls">
              <div class="mh-search-wrap is-wall">
                <span class="mh-search-ico">${svgSearch(13)}</span>
                <input
                  type="search"
                  id="mhLibSearchInput"
                  class="mh-search-input is-wall"
                  value="${esc(libraryFilters.q)}"
                  placeholder="搜索片名、原名、标签…"
                  aria-label="搜索海报墙"
                />
              </div>

              <select class="mh-select is-wall" id="mhLibSortSelect" aria-label="排序方式">
                <option value="latest"${libraryFilters.sort === 'latest' || libraryFilters.sort === 'recent' ? ' selected' : ''}>最新入库</option>
                <option value="rating"${libraryFilters.sort === 'rating' ? ' selected' : ''}>评分最高</option>
                <option value="title"${libraryFilters.sort === 'title' ? ' selected' : ''}>片名 A-Z</option>
              </select>

              <button
                type="button"
                class="mh-scrape-btn${libraryMissingPosters > 0 ? ' has-missing' : ''}"
                data-mh-action="lib-scrape"
                ${libraryScraping ? 'disabled' : ''}
                title="自动从 TMDB 补刮缺失的海报、评分与剧情元数据"
              >
                ${libraryScraping ? svgRefresh(13, true) : svgWand(13)}
                <span>${libraryScraping ? '补刮中…' : '补刮海报'}</span>
                ${!libraryScraping && libraryMissingPosters > 0 ? `<span class="mh-scrape-badge mono">${libraryMissingPosters}</span>` : ''}
              </button>

              <button
                type="button"
                class="mh-icon-tool-btn"
                data-mh-action="lib-refresh"
                ${libraryLoading ? 'disabled' : ''}
                title="刷新资源海报墙"
                aria-label="刷新资源海报墙"
              >
                ${svgRefresh(14, libraryLoading)}
              </button>
            </div>
          </div>

          <div class="mh-lib-sub-row">
            <div class="mh-lib-sub-left">
              <div class="mh-lib-type-seg" role="group" aria-label="媒体类型筛选">${typePills}</div>
              <span class="mh-lib-sub-div" aria-hidden="true"></span>
              <div class="mh-med-filter-group" role="group" aria-label="存储介质筛选">${mediumPills}</div>
            </div>
            <span class="mh-lib-count-note">${totalCountLabel}</span>
          </div>
        </header>

        ${gridContentHtml}
      </div>
    `;

    if (keepSearchFocus) {
      const nextInput = paneLibraryEl.querySelector('#mhLibSearchInput');
      if (nextInput) {
        nextInput.focus();
        try {
          if (selStart !== null && selEnd !== null) nextInput.setSelectionRange(selStart, selEnd);
        } catch {
          // ignore
        }
      }
    }
  }

  /* ==========================================================================
   * Tab 3 & Tab 4 Shared Loader: GET /api/media-hub/tasks
   * ========================================================================== */
  function formatSubEpisodeBadge(sub) {
    if (sub?.progressText) return String(sub.progressText);
    const total = Number(sub?.totalEpisode ?? sub?.total_episode ?? 0);
    const lack = Number(sub?.lackEpisode ?? sub?.lack_episode ?? -1);
    if (total > 0 && lack >= 0) {
      return `共 ${total} 集 · 缺 ${lack} 集`;
    }
    if (total > 0) return `共 ${total} 集`;
    if (sub?.state) return String(sub.state);
    return '监控中';
  }

  async function loadTasks({ silent = false } = {}) {
    if (destroyed) return;
    abortSafe(tasksAbort);
    tasksAbort = new AbortController();

    if (!silent) {
      tasksLoading = true;
      tasksError = '';
      if (activeTab === 'active') renderActivePane();
      if (activeTab === 'completed') renderCompletedPane();
      if (activeTab === 'chat') renderChatSidePanel();
    }

    try {
      const data = await apiGet(`${API_BASE}/tasks`, { signal: tasksAbort.signal });
      if (destroyed) return;

      tasksLoaded = true;
      const summary = data?.summary || data?.qbSummary || data?.active?.summary || null;
      if (summary && typeof summary === 'object') {
        qbSummary = {
          ...qbSummary,
          configured: Boolean(summary.configured ?? data?.configured ?? qbSummary.configured),
          online: Boolean(summary.online ?? qbSummary.online),
          dlSpeedMbps: Number(summary.dlSpeedMbps ?? qbSummary.dlSpeedMbps) || 0,
          upSpeedMbps: Number(summary.upSpeedMbps ?? qbSummary.upSpeedMbps) || 0,
          activeCount: Number(summary.activeCount ?? summary.downloadingCount ?? qbSummary.activeCount) || 0,
          stalledCount: Number(summary.stalledCount ?? qbSummary.stalledCount) || 0,
          errorCount: Number(summary.errorCount ?? qbSummary.errorCount) || 0,
          freeDiskGb: Number(summary.freeDiskGb ?? qbSummary.freeDiskGb) || 0,
          altSpeedEnabled: Boolean(summary.altSpeedEnabled ?? qbSummary.altSpeedEnabled),
        };
      }

      const activeBlock = data?.active && typeof data.active === 'object' ? data.active : {};
      activeTorrents =
        (Array.isArray(activeBlock.qbActive) && activeBlock.qbActive) ||
        (Array.isArray(activeBlock.torrents) && activeBlock.torrents) ||
        (Array.isArray(activeBlock.qbTorrents) && activeBlock.qbTorrents) ||
        (Array.isArray(activeBlock.qb) && activeBlock.qb) ||
        (Array.isArray(activeBlock.downloads) && activeBlock.downloads) ||
        [];
      activeSubscriptions =
        (Array.isArray(activeBlock.mpSubscriptions) && activeBlock.mpSubscriptions) ||
        (Array.isArray(activeBlock.subscriptions) && activeBlock.subscriptions) ||
        (Array.isArray(data?.subscriptions) && data.subscriptions) ||
        [];
      watchTasks =
        (Array.isArray(activeBlock.watchTasks) && activeBlock.watchTasks) ||
        (Array.isArray(data?.watchTasks) && data.watchTasks) ||
        [];

      const completedBlock = data?.completed && typeof data.completed === 'object' ? data.completed : {};
      completedTorrents =
        (Array.isArray(completedBlock.qbCompleted) && completedBlock.qbCompleted) ||
        (Array.isArray(completedBlock.torrents) && completedBlock.torrents) ||
        (Array.isArray(completedBlock.qbTorrents) && completedBlock.qbTorrents) ||
        (Array.isArray(completedBlock.qb) && completedBlock.qb) ||
        (Array.isArray(completedBlock.seeding) && completedBlock.seeding) ||
        [];
      completedHistory =
        (Array.isArray(completedBlock.mpHistory) && completedBlock.mpHistory) ||
        (Array.isArray(completedBlock.history) && completedBlock.history) ||
        (Array.isArray(completedBlock.transfers) && completedBlock.transfers) ||
        [];

      tasksError = '';
      renderTopbar();
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      tasksError = err?.message || '读取任务队列失败';
    } finally {
      if (!destroyed) {
        tasksLoading = false;
        if (activeTab === 'active') renderActivePane();
        if (activeTab === 'completed') renderCompletedPane();
        if (activeTab === 'chat') renderChatSidePanel();
      }
    }
  }

  /* ==========================================================================
   * Tab 3: 进行中 (Active Downloads + Subscriptions + Watch Queue)
   * ========================================================================== */
  function filterActiveTorrentsList(list) {
    if (activeTorrentFilter === 'all') return list;
    return list.filter((t) => {
      const st = classifyTorrentState(t.state);
      if (activeTorrentFilter === 'downloading') return st.kind === 'downloading' || st.kind === 'checking' || st.kind === 'stalled';
      if (activeTorrentFilter === 'paused') return st.isPaused;
      if (activeTorrentFilter === 'error') return st.kind === 'error' || st.kind === 'stalled';
      return true;
    });
  }

  function renderActivePane() {
    if (isStale() || !paneActiveEl) return;

    const filteredTorrents = filterActiveTorrentsList(activeTorrents);
    const safeQb = safeUrl(configData.qbUrl);
    const safeMp = safeUrl(configData.mpUrl);

    const filterBtnsHtml = [
      { id: 'all', label: `全部进行中 (${activeTorrents.length})` },
      { id: 'downloading', label: '下载中' },
      { id: 'paused', label: '暂停' },
      { id: 'error', label: '异常' },
    ]
      .map(
        (f) => `
          <button type="button" class="mh-chip${activeTorrentFilter === f.id ? ' is-active' : ''}" data-mh-action="active-filter" data-val="${f.id}">
            ${esc(f.label)}
          </button>
        `
      )
      .join('');

    let torrentsHtml = '';
    if (tasksLoading && !tasksLoaded) {
      torrentsHtml = `<div class="mh-empty-panel"><div class="mh-empty-sub">正在读取 qBittorrent 实时任务…</div></div>`;
    } else if (tasksError && !activeTorrents.length) {
      torrentsHtml = `
        <div class="mh-empty-panel is-err">
          <div class="mh-empty-title">${esc(tasksError)}</div>
          <button type="button" class="btn btn-tonal btn-sm" data-mh-action="refresh-tasks">重试</button>
        </div>
      `;
    } else if (!filteredTorrents.length) {
      torrentsHtml = `<div class="mh-empty-inline">${configData.qbUrl ? '当前筛选条件下暂无进行中的 qB 任务' : '尚未在「服务接入」中配置 qBittorrent'}</div>`;
    } else {
      torrentsHtml = filteredTorrents
        .map((t) => {
          const st = classifyTorrentState(t.state);
          const pct = Math.min(100, Math.max(0, Number(t.progressPct ?? Math.round((Number(t.progress) || 0) * 100))));
          const hash = String(t.fullHash || t.hash || t.hash8 || '');
          const isBusy = busyHashes.has(hash);
          const displayTitle = String(t.cleanTitle || t.title || t.name || hash).trim();
          const rawName = String(t.name || '').trim();
          const showRawSub = Boolean(rawName && rawName !== displayTitle);
          const poster = safePosterSrc(t.posterUrl || t.poster || '');
          const specs = Array.isArray(t.specs) ? t.specs.filter(Boolean).slice(0, 4) : [];
          const mediums = extractItemMediums(t);
          const seeds = t.numSeeds ?? t.seeds ?? t.num_seeds;

          return `
            <article class="mh-task-card">
              <div
                class="mh-task-poster"
                data-mh-action="inspect-active-torrent"
                data-hash="${esc(hash)}"
                role="button"
                tabindex="0"
                title="查看《${esc(displayTitle)}》详情"
              >
                ${
                  poster
                    ? `<img src="${esc(poster)}" alt="${esc(displayTitle)}" data-mh-img="poster-sm" data-mh-title="${esc(displayTitle)}" loading="lazy" decoding="async" />`
                    : buildPosterFallbackHtml(displayTitle, true)
                }
              </div>

              <div class="mh-task-body">
                <div class="mh-task-head">
                  <div class="mh-task-title-wrap">
                    <div
                      class="mh-task-title is-clickable"
                      data-mh-action="inspect-active-torrent"
                      data-hash="${esc(hash)}"
                      title="${esc(rawName || displayTitle)}"
                    >${esc(displayTitle)}</div>
                    ${showRawSub ? `<div class="mh-task-raw-name mono" title="${esc(rawName)}">${esc(rawName)}</div>` : ''}
                  </div>
                  <span class="badge ${st.badgeCls}">${esc(st.label)}</span>
                </div>

                <div class="mh-task-tags">
                  ${renderMediumBadgesHtml(mediums)}
                  ${specs.map((sp) => `<span class="mh-spec-tag">${esc(sp)}</span>`).join('')}
                </div>

                <div class="mh-torrent-bar-wrap">
                  <div class="mh-torrent-bar">
                    <div class="mh-torrent-bar-fill is-${st.kind}" style="width:${pct}%"></div>
                  </div>
                  <span class="mh-torrent-pct mono">${pct}%</span>
                </div>

                <div class="mh-task-metrics mono">
                  <span>↓ ${esc(fmtSpeedFromBytesOrMbps(t, 'dl'))}</span>
                  ${t.eta >= 0 && pct < 100 ? `<span>ETA ${esc(fmtEta(t.eta))}</span>` : ''}
                  ${seeds !== undefined && seeds !== null ? `<span>${esc(seeds)} 做种</span>` : ''}
                  ${fmtSizeAny(t) ? `<span>${esc(fmtSizeAny(t))}</span>` : ''}
                </div>

                <div class="mh-task-foot">
                  <button
                    type="button"
                    class="mh-mini-btn"
                    data-mh-action="toggle-active-torrent"
                    data-hash="${esc(hash)}"
                    ${isBusy ? 'disabled' : ''}
                  >
                    ${isBusy ? svgRefresh(11, true) : st.isPaused ? svgPlay(11) : svgPause(11)}
                    <span>${st.isPaused ? '恢复' : '暂停'}</span>
                  </button>
                  <button
                    type="button"
                    class="mh-mini-btn"
                    data-mh-action="remove-torrent"
                    data-hash="${esc(hash)}"
                    data-name="${esc(displayTitle)}"
                    data-delete-files="0"
                    ${isBusy ? 'disabled' : ''}
                  >
                    <span>移除</span>
                  </button>
                  <button
                    type="button"
                    class="mh-mini-btn is-danger"
                    data-mh-action="remove-torrent"
                    data-hash="${esc(hash)}"
                    data-name="${esc(displayTitle)}"
                    data-delete-files="1"
                    ${isBusy ? 'disabled' : ''}
                  >
                    ${svgTrash(11)}
                    <span>删文件</span>
                  </button>
                </div>
              </div>
            </article>
          `;
        })
        .join('');
    }

    const subsHtml = activeSubscriptions.length
      ? activeSubscriptions
          .map((sub, idx) => {
            const subId = String(sub.id ?? '');
            const isBusy = busySubIds.has(subId);
            const title = sub.name || sub.title || `订阅 #${subId}`;
            const poster = safePosterSrc(sub.posterUrl || sub.poster || '');
            const typeLabel =
              String(sub.type || sub.mediaType || '').toLowerCase().includes('tv') || String(sub.type || '').includes('剧')
                ? '剧集'
                : '电影';
            const epText = formatSubEpisodeBadge(sub);
            const filterTag = sub.quality || sub.resolution || sub.filter || sub.bestVersion ? (sub.quality || sub.resolution || sub.filter || '洗版') : '';

            return `
              <article class="mh-sub-card">
                <div class="mh-sub-poster" data-mh-action="inspect-sub" data-idx="${idx}" role="button" tabindex="0">
                  ${
                    poster
                      ? `<img src="${esc(poster)}" alt="${esc(title)}" data-mh-img="poster-sm" data-mh-title="${esc(title)}" loading="lazy" decoding="async" />`
                      : buildPosterFallbackHtml(title, true)
                  }
                </div>
                <div class="mh-sub-body">
                  <div class="mh-sub-card-head">
                    <h4 class="mh-sub-card-title" title="${esc(title)}">${esc(title)}</h4>
                    <span class="badge badge-neutral">${esc(typeLabel)}</span>
                  </div>
                  <div class="mh-sub-card-tags">
                    ${sub.year ? `<span class="mh-meta-chip">${esc(sub.year)}</span>` : ''}
                    ${sub.season !== undefined && sub.season !== null && sub.season !== '' ? `<span class="mh-meta-chip">S${esc(sub.season)}</span>` : ''}
                    <span class="badge badge-indigo">${esc(epText)}</span>
                    ${filterTag ? `<span class="mh-spec-tag">${esc(filterTag)}</span>` : ''}
                  </div>
                  <div class="mh-sub-card-foot">
                    <button type="button" class="mh-mini-btn" data-mh-action="inspect-sub" data-idx="${idx}">
                      <span>详情</span>
                    </button>
                    <button type="button" class="mh-mini-btn is-danger" data-mh-action="cancel-sub" data-idx="${idx}" ${isBusy ? 'disabled' : ''}>
                      ${isBusy ? svgRefresh(11, true) : svgX(11)}
                      <span>取消订阅</span>
                    </button>
                  </div>
                </div>
              </article>
            `;
          })
          .join('')
      : `<div class="mh-empty-inline">${configData.mpUrl ? '暂无进行中的 MoviePilot 追剧或洗版订阅' : '尚未在「服务接入」中配置 MoviePilot'}</div>`;

    const watchHtml = watchTasks.length
      ? `
        <div class="mh-watch-grid">
          ${watchTasks
            .map(
              (w) => `
                <div class="mh-watch-badge-card">
                  <span class="mh-watch-ico">${svgBell(13)}</span>
                  <div class="mh-watch-info">
                    <div class="mh-watch-title">${esc(w.title || w.name || w.torrentHash || '监控任务')}</div>
                    <div class="mh-watch-sub">${esc(w.currentState || w.status || '监控中')} · 下载完成后将自动通知管家收件箱</div>
                  </div>
                </div>
              `
            )
            .join('')}
        </div>
      `
      : `<div class="mh-empty-inline">暂无正在等待完成提醒的任务（通过 AI 下单的任务会自动加入提醒队列，下载完成后自动通知管家收件箱）</div>`;

    paneActiveEl.innerHTML = `
      <div class="mh-page-inner">
        <div class="mh-telemetry-strip">
          <div class="mh-tel-kpis">
            <div class="mh-tel-kpi">
              <span class="mh-tel-lbl">下载速度</span>
              <strong class="mh-tel-val is-accent mono">↓ ${esc(fmtSpeed(qbSummary.dlSpeedMbps))}</strong>
            </div>
            <div class="mh-tel-kpi">
              <span class="mh-tel-lbl">上传速度</span>
              <strong class="mh-tel-val mono">↑ ${esc(fmtSpeed(qbSummary.upSpeedMbps))}</strong>
            </div>
            <div class="mh-tel-kpi">
              <span class="mh-tel-lbl">活跃下载</span>
              <strong class="mh-tel-val mono">${activeTorrents.length}</strong>
            </div>
            <div class="mh-tel-kpi">
              <span class="mh-tel-lbl">追剧订阅</span>
              <strong class="mh-tel-val mono">${activeSubscriptions.length}</strong>
            </div>
            <div class="mh-tel-kpi">
              <span class="mh-tel-lbl">剩余磁盘</span>
              <strong class="mh-tel-val mono">${esc(fmtGb(qbSummary.freeDiskGb))}</strong>
            </div>
          </div>

          <div class="mh-tel-ops">
            <button type="button" class="mh-tool-btn${qbSummary.altSpeedEnabled ? ' is-warn' : ''}" data-mh-action="toggle-alt-speed" ${togglingAltSpeed ? 'disabled' : ''}>
              ${svgGauge(13)}
              <span>${qbSummary.altSpeedEnabled ? '限速中' : '限速模式'}</span>
            </button>
            <button type="button" class="mh-tool-btn" data-mh-action="refresh-tasks" ${tasksLoading ? 'disabled' : ''}>
              ${svgRefresh(13, tasksLoading)}
              <span>刷新</span>
            </button>
          </div>
        </div>

        <section class="mh-section-block">
          <div class="mh-section-head">
            <div class="mh-section-title-group">
              <h3 class="mh-section-title">qBittorrent 正在下载 / 排队 / 暂停 / 异常任务</h3>
              <div class="mh-chips">${filterBtnsHtml}</div>
            </div>
            <div class="mh-ext-links">
              ${safeQb ? `<a class="mh-ext-link" href="${esc(safeQb)}" target="_blank" rel="noopener noreferrer">qB 后台 ${svgExternal(11)}</a>` : ''}
              ${safeMp ? `<a class="mh-ext-link" href="${esc(safeMp)}" target="_blank" rel="noopener noreferrer">MP 后台 ${svgExternal(11)}</a>` : ''}
            </div>
          </div>
          <div class="${filteredTorrents.length ? 'mh-task-grid' : 'mh-task-list'}">${torrentsHtml}</div>
        </section>

        <section class="mh-section-block">
          <div class="mh-section-head">
            <h3 class="mh-section-title">MoviePilot 进行中追剧 / 洗版订阅（${activeSubscriptions.length}）</h3>
          </div>
          <div class="${activeSubscriptions.length ? 'mh-sub-grid' : 'mh-task-list'}">${subsHtml}</div>
        </section>

        ${
          watchTasks.length
            ? `
              <section class="mh-section-block">
                <div class="mh-section-head">
                  <h3 class="mh-section-title">收件箱盯梢监控队列（${watchTasks.length}）</h3>
                  <span class="mh-sec-sub">下载完成后将自动通知管家收件箱</span>
                </div>
                ${watchHtml}
              </section>
            `
            : ''
        }
      </div>
    `;
  }

  /* ==========================================================================
   * Tab 4: 已完成 (qB Completed/Seeding + MP Transfer/Organize History)
   * ========================================================================== */
  function renderCompletedPane() {
    if (isStale() || !paneCompletedEl) return;

    const activeEl = document.activeElement;
    const keepFocus = activeEl && activeEl.id === 'mhCompSearchInput';
    const selStart = keepFocus ? activeEl.selectionStart : null;
    const selEnd = keepFocus ? activeEl.selectionEnd : null;

    const qLow = completedQuery.trim().toLowerCase();
    const matchQ = (str) => !qLow || String(str || '').toLowerCase().includes(qLow);

    const filteredQb = completedTorrents.filter(
      (t) =>
        matchQ(t.cleanTitle) ||
        matchQ(t.title) ||
        matchQ(t.name) ||
        matchQ(t.savePath) ||
        matchQ(t.category) ||
        matchQ(t.tags)
    );
    const filteredMp = completedHistory.filter(
      (h) => matchQ(h.title || h.name) || matchQ(h.dest || h.destPath || h.targetPath) || matchQ(h.category)
    );

    const subFilterHtml = [
      { id: 'all', label: `全部完成 (${filteredQb.length + filteredMp.length})` },
      { id: 'qb', label: `qB 已完成做种 (${filteredQb.length})` },
      { id: 'mp', label: `MP 整理入库记录 (${filteredMp.length})` },
    ]
      .map(
        (f) => `
          <button type="button" class="mh-pill-opt${completedSubFilter === f.id ? ' is-active' : ''}" data-mh-action="comp-filter" data-val="${f.id}">
            ${esc(f.label)}
          </button>
        `
      )
      .join('');

    const showQb = completedSubFilter === 'all' || completedSubFilter === 'qb';
    const showMp = completedSubFilter === 'all' || completedSubFilter === 'mp';

    const qbSectionHtml = showQb
      ? `
        <section class="mh-section-block">
          <div class="mh-section-head">
            <h3 class="mh-section-title">qBittorrent 已完成 / 做种中（${filteredQb.length}）</h3>
          </div>
          ${
            filteredQb.length
              ? `
                <div class="mh-comp-qb-grid">
                  ${filteredQb
                    .map((t) => {
                      const hash = String(t.fullHash || t.hash || t.hash8 || '');
                      const isBusy = busyHashes.has(hash);
                      const displayTitle = String(t.cleanTitle || t.title || t.name || hash).trim();
                      const rawName = String(t.name || '').trim();
                      const showRawSub = Boolean(rawName && rawName !== displayTitle);
                      const poster = safePosterSrc(t.posterUrl || t.poster || '');
                      const rating = Number(t.rating ?? t.tmdbRating ?? 0);
                      const specs = Array.isArray(t.specs) ? t.specs.filter(Boolean).slice(0, 4) : [];
                      const mediums = extractItemMediums(t);
                      const ratio = Number(t.ratio ?? 0);
                      const doneTime = fmtTimestampRelative(t.completionOn ?? t.completion_on ?? t.completedAt ?? t.addedOn);
                      const st = classifyTorrentState(t.state);
                      const statusPill = st.kind === 'seeding' ? '做种中' : '已完成';
                      const embyWatch = safeUrl(t.embyWatchUrl || '', { allowRelative: false });
                      return `
                        <article class="mh-comp-card">
                          <div
                            class="mh-comp-poster"
                            data-mh-action="inspect-completed-torrent"
                            data-hash="${esc(hash)}"
                            role="button"
                            tabindex="0"
                            title="查看《${esc(displayTitle)}》详情"
                          >
                            ${
                              poster
                                ? `<img src="${esc(poster)}" alt="${esc(displayTitle)}" data-mh-img="poster-sm" data-mh-title="${esc(displayTitle)}" loading="lazy" decoding="async" />`
                                : buildPosterFallbackHtml(displayTitle, true)
                            }
                          </div>

                          <div class="mh-comp-body">
                            <div class="mh-comp-head">
                              <div class="mh-task-title-wrap">
                                <div
                                  class="mh-comp-title"
                                  data-mh-action="inspect-completed-torrent"
                                  data-hash="${esc(hash)}"
                                  title="${esc(rawName || displayTitle)}"
                                >${esc(displayTitle)}</div>
                                ${showRawSub ? `<div class="mh-task-raw-name mono" title="${esc(rawName)}">${esc(rawName)}</div>` : ''}
                              </div>
                              <div class="mh-comp-head-badges">
                                ${rating > 0 ? `<span class="mh-inline-rating mono">★ ${rating.toFixed(1)}</span>` : ''}
                                <span class="badge badge-ok">${esc(statusPill)}</span>
                              </div>
                            </div>

                            <div class="mh-task-tags">
                              ${renderMediumBadgesHtml(mediums)}
                              ${specs.map((sp) => `<span class="mh-spec-tag">${esc(sp)}</span>`).join('')}
                            </div>

                            <div class="mh-task-metrics mono">
                              ${fmtSizeAny(t) ? `<span>${esc(fmtSizeAny(t))}</span>` : ''}
                              <span>分享率 ${Number.isFinite(ratio) ? ratio.toFixed(2) : '0.00'}</span>
                              <span>↑ ${esc(fmtSpeedFromBytesOrMbps(t, 'up'))}</span>
                              ${doneTime ? `<span>${esc(doneTime)}</span>` : ''}
                            </div>

                            <div class="mh-task-foot">
                              <button type="button" class="mh-mini-btn" data-mh-action="inspect-completed-torrent" data-hash="${esc(hash)}">
                                <span>详情</span>
                              </button>
                              ${
                                embyWatch
                                  ? `<a class="mh-mini-btn is-emby" href="${esc(embyWatch)}" target="_blank" rel="noopener noreferrer">
                                      ${svgPlay(10)}<span>Emby</span>
                                    </a>`
                                  : ''
                              }
                              <button
                                type="button"
                                class="mh-mini-btn"
                                data-mh-action="remove-torrent"
                                data-hash="${esc(hash)}"
                                data-name="${esc(displayTitle)}"
                                data-delete-files="0"
                                ${isBusy ? 'disabled' : ''}
                              >
                                <span>移除种子</span>
                              </button>
                              <button
                                type="button"
                                class="mh-mini-btn is-danger"
                                data-mh-action="remove-torrent"
                                data-hash="${esc(hash)}"
                                data-name="${esc(displayTitle)}"
                                data-delete-files="1"
                                ${isBusy ? 'disabled' : ''}
                              >
                                ${svgTrash(11)}
                                <span>删文件</span>
                              </button>
                            </div>
                          </div>
                        </article>
                      `;
                    })
                    .join('')}
                </div>
              `
              : `<div class="mh-empty-inline">${tasksLoading ? '正在读取 qB 已完成记录…' : '暂无匹配的 qB 已完成做种任务'}</div>`
          }
        </section>
      `
      : '';

    const mpSectionHtml = showMp
      ? `
        <section class="mh-section-block">
          <div class="mh-section-head">
            <h3 class="mh-section-title">MoviePilot 整理入库记录（${filteredMp.length}）</h3>
          </div>
          ${
            filteredMp.length
              ? `
                <div class="mh-history-grid">
                  ${filteredMp
                    .map((h, idx) => {
                      const title = String(h.title || h.name || '未知影片').trim();
                      const poster = safePosterSrc(h.posterUrl || h.poster || '');
                      const specs = Array.isArray(h.specs) ? h.specs.filter(Boolean).slice(0, 4) : [];
                      const modeLabel = normalizeTransferMode(h.mode || h.transferMode);
                      const mediums = extractItemMediums(h);
                      const ok = h.status !== false && String(h.status || '').toLowerCase() !== 'failed' && String(h.status || '').toLowerCase() !== 'error';
                      const dateText = h.date ? String(h.date) : fmtTimestampRelative(h.createdAt || h.updatedAt);
                      const destPath = String(h.dest || h.destPath || h.targetPath || '').trim();
                      const embyWatch = safeUrl(h.embyWatchUrl || '', { allowRelative: false });
                      const fnosWatch = safeUrl(h.fnosWatchUrl || '', { allowRelative: false });
                      const openlistWatch = safeUrl(h.openlistWatchUrl || '', { allowRelative: false });

                      return `
                        <article class="mh-history-card">
                          <div
                            class="mh-history-poster"
                            data-mh-action="inspect-history"
                            data-idx="${idx}"
                            role="button"
                            tabindex="0"
                            title="查看《${esc(title)}》详情"
                          >
                            ${
                              poster
                                ? `<img src="${esc(poster)}" alt="${esc(title)}" data-mh-img="poster-sm" data-mh-title="${esc(title)}" loading="lazy" decoding="async" />`
                                : buildPosterFallbackHtml(title, true)
                            }
                          </div>

                          <div class="mh-history-body">
                            <div class="mh-history-top">
                              <div class="mh-history-title-group">
                                <h4 class="mh-history-title" data-mh-action="inspect-history" data-idx="${idx}" title="${esc(title)}">${esc(title)}</h4>
                                ${h.year ? `<span class="mh-meta-chip">${esc(h.year)}</span>` : ''}
                                ${h.seasons || h.episodes ? `<span class="mh-meta-chip">${esc([h.seasons, h.episodes].filter(Boolean).join(' '))}</span>` : ''}
                              </div>
                              <div class="mh-history-badges">
                                <span class="badge ${ok ? 'badge-ok' : 'badge-danger'}">${ok ? '入库成功' : '失败'}</span>
                                ${modeLabel ? `<span class="mh-meta-chip">${esc(modeLabel)}</span>` : ''}
                              </div>
                            </div>

                            <div class="mh-task-tags">
                              ${renderMediumBadgesHtml(mediums)}
                              ${specs.map((sp) => `<span class="mh-spec-tag">${esc(sp)}</span>`).join('')}
                              ${dateText ? `<span class="mh-history-date mono">${esc(dateText)}</span>` : ''}
                            </div>

                            ${destPath ? `<div class="mh-history-path mono" title="${esc(destPath)}">${esc(destPath)}</div>` : ''}

                            <div class="mh-task-foot">
                              ${
                                embyWatch
                                  ? `<a class="mh-mini-btn is-emby" href="${esc(embyWatch)}" target="_blank" rel="noopener noreferrer">
                                      ${svgPlay(10)}<span>Emby</span>
                                    </a>`
                                  : ''
                              }
                              ${
                                fnosWatch
                                  ? `<a class="mh-mini-btn" href="${esc(fnosWatch)}" target="_blank" rel="noopener noreferrer" data-mh-action="fnos-jump" data-title="${esc(title)}">
                                      ${svgExternal(10)}<span>飞牛</span>
                                    </a>`
                                  : ''
                              }
                              ${
                                openlistWatch
                                  ? `<a class="mh-mini-btn is-openlist" href="${esc(openlistWatch)}" target="_blank" rel="noopener noreferrer" title="打开 OpenList 115 外链">
                                      ${svgExternal(10)}<span>115 外链</span>
                                    </a>`
                                  : ''
                              }
                              <button type="button" class="mh-mini-btn" data-mh-action="inspect-history" data-idx="${idx}">
                                <span>详情</span>
                              </button>
                            </div>
                          </div>
                        </article>
                      `;
                    })
                    .join('')}
                </div>
              `
              : `<div class="mh-empty-inline">${tasksLoading ? '正在读取 MP 入库记录…' : '暂无匹配的 MoviePilot 整理入库历史'}</div>`
          }
        </section>
      `
      : '';

    paneCompletedEl.innerHTML = `
      <div class="mh-page-inner">
        <div class="mh-comp-toolbar">
          <div class="mh-pill-group" role="group" aria-label="已完成类型筛选">${subFilterHtml}</div>
          <div class="mh-comp-toolbar-right">
            <div class="mh-search-wrap is-compact">
              <span class="mh-search-ico">${svgSearch(14)}</span>
              <input
                type="search"
                id="mhCompSearchInput"
                class="mh-search-input"
                value="${esc(completedQuery)}"
                placeholder="筛选已完成片名或路径…"
                aria-label="筛选已完成记录"
              />
            </div>
            <button
              type="button"
              class="mh-scrape-btn${libraryMissingPosters > 0 ? ' has-missing' : ''}"
              data-mh-action="lib-scrape"
              ${libraryScraping ? 'disabled' : ''}
              title="补刮缺失的电影与剧集海报"
            >
              ${libraryScraping ? svgRefresh(13, true) : svgWand(13)}
              <span>${libraryScraping ? '补刮中…' : '补刮海报'}</span>
            </button>
            <button type="button" class="mh-tool-btn" data-mh-action="refresh-tasks" ${tasksLoading ? 'disabled' : ''}>
              ${svgRefresh(13, tasksLoading)}
              <span>刷新</span>
            </button>
          </div>
        </div>
        ${qbSectionHtml}
        ${mpSectionHtml}
      </div>
    `;

    if (keepFocus) {
      const nextInput = paneCompletedEl.querySelector('#mhCompSearchInput');
      if (nextInput) {
        nextInput.focus();
        try {
          if (selStart !== null && selEnd !== null) nextInput.setSelectionRange(selStart, selEnd);
        } catch {
          // ignore
        }
      }
    }
  }

  /* ==========================================================================
   * Task Action Handlers (qB Control & MP Subscription Cancel)
   * ========================================================================== */
  async function handleTorrentToggleByHash(hash) {
    const cleanHash = String(hash || '').trim();
    if (!cleanHash || busyHashes.has(cleanHash)) return;
    const item = activeTorrents.find((t) => String(t.fullHash || t.hash || t.hash8) === cleanHash);
    const st = classifyTorrentState(item?.state);
    const action = st.isPaused ? 'resume' : 'pause';

    busyHashes.add(cleanHash);
    if (activeTab === 'active') renderActivePane();
    if (activeTab === 'chat') renderChatSidePanel();

    try {
      await apiPost(`${API_BASE}/qb/control`, { action, hashes: [cleanHash] });
      if (destroyed) return;
      toast(action === 'pause' ? '已暂停任务' : '已恢复任务', 'ok');
      await loadTasks({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '队列操作失败', 'danger');
    } finally {
      busyHashes.delete(cleanHash);
      if (!destroyed) {
        if (activeTab === 'active') renderActivePane();
        if (activeTab === 'chat') renderChatSidePanel();
      }
    }
  }

  async function handleRemoveTorrent(hash, name, deleteFiles = false) {
    const cleanHash = String(hash || '').trim();
    if (!cleanHash || busyHashes.has(cleanHash)) return;

    const ok = await confirmAction({
      title: deleteFiles ? '删除任务并清理本地文件' : '移除 qBittorrent 种子任务',
      message: deleteFiles
        ? `高危操作：确认永久删除《${name || cleanHash}》的任务记录以及磁盘上的全部本地文件吗？删除后不可恢复！`
        : `确认从 qBittorrent 移除《${name || cleanHash}》的种子任务吗？（保留磁盘本地文件）`,
      confirmLabel: deleteFiles ? '永久删除任务与文件' : '确认移除',
      danger: Boolean(deleteFiles),
    });
    if (!ok || destroyed) return;

    busyHashes.add(cleanHash);
    if (activeTab === 'active') renderActivePane();
    if (activeTab === 'completed') renderCompletedPane();

    try {
      await apiPost(`${API_BASE}/qb/control`, {
        action: 'delete',
        hashes: [cleanHash],
        deleteFiles: Boolean(deleteFiles),
      });
      if (destroyed) return;
      toast(deleteFiles ? '已删除任务及本地文件' : '已移除种子任务', 'ok');
      await loadTasks({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除任务失败', 'danger');
    } finally {
      busyHashes.delete(cleanHash);
      if (!destroyed) {
        if (activeTab === 'active') renderActivePane();
        if (activeTab === 'completed') renderCompletedPane();
      }
    }
  }

  async function handleToggleAltSpeed() {
    if (togglingAltSpeed) return;
    togglingAltSpeed = true;
    if (activeTab === 'active') renderActivePane();
    try {
      const res = await apiPost(`${API_BASE}/qb/control`, { action: 'toggle_alt_speed' });
      if (destroyed) return;
      qbSummary.altSpeedEnabled =
        res?.altSpeedEnabled !== undefined ? Boolean(res.altSpeedEnabled) : !qbSummary.altSpeedEnabled;
      toast(qbSummary.altSpeedEnabled ? '已开启 qB 备用限速' : '已关闭 qB 备用限速', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '切换限速模式失败', 'danger');
    } finally {
      togglingAltSpeed = false;
      if (!destroyed && activeTab === 'active') renderActivePane();
    }
  }

  async function handleCancelSubscription(sub) {
    if (!sub?.id) return;
    const subId = String(sub.id);
    if (busySubIds.has(subId)) return;

    const title = sub.name || sub.title || subId;
    const ok = await confirmAction({
      title: '取消 MoviePilot 追剧订阅',
      message: `确认取消《${title}》的追剧订阅吗？已入库的本地媒体文件不受影响。`,
      confirmLabel: '确认取消订阅',
      danger: true,
    });
    if (!ok || destroyed) return;

    busySubIds.add(subId);
    if (activeTab === 'active') renderActivePane();

    try {
      try {
        await apiDelete(`${API_BASE}/mp/subscriptions/${encodeURIComponent(subId)}`);
      } catch (err) {
        if (err?.status === 404 || err?.status === 405) {
          await apiPost(`${API_BASE}/mp/subscribe/delete`, { subscribeId: sub.id });
        } else {
          throw err;
        }
      }
      if (destroyed) return;
      activeSubscriptions = activeSubscriptions.filter((it) => String(it.id) !== subId);
      toast(`已取消《${title}》订阅`, 'ok');
      renderTopbar();
      if (activeTab === 'active') renderActivePane();
      if (activeTab === 'chat') renderChatSidePanel();
    } catch (err) {
      if (!destroyed) toast(err?.message || '取消订阅失败', 'danger');
    } finally {
      busySubIds.delete(subId);
      if (!destroyed && activeTab === 'active') renderActivePane();
    }
  }

  /* ==========================================================================
   * Gen-UI Interactions Binding (100% In-Page Conversational Loop)
   * ========================================================================== */
  function handleInPageNavOrDrawer(targetView, params = {}) {
    const raw = String(targetView || '').trim().toLowerCase();
    const tab = String(params?.tab || '').trim().toLowerCase();
    if (
      raw === 'media-hub:queue' ||
      raw === 'media-hub?tab=queue' ||
      raw === 'queue' ||
      (raw === 'media-hub' && (tab === 'queue' || tab === 'downloads' || tab === 'qb' || tab === 'active'))
    ) {
      switchTab('active');
      return true;
    }
    if (raw === 'media-hub?tab=library' || (raw === 'media-hub' && tab === 'library')) {
      switchTab('library');
      return true;
    }
    if (raw === 'media-hub?tab=completed' || (raw === 'media-hub' && tab === 'completed')) {
      switchTab('completed');
      return true;
    }
    if (
      raw === 'media-hub:config' ||
      raw === 'media-hub?tab=config' ||
      raw === 'media-hub?tab=health' ||
      raw === 'config' ||
      (raw === 'media-hub' && (tab === 'config' || tab === 'settings' || tab === 'health'))
    ) {
      openConfigDrawer();
      return true;
    }
    if (raw === 'media-hub') {
      return true;
    }
    if (raw && typeof ctx?.navigate === 'function') {
      ctx.navigate(raw, params);
      return true;
    }
    return false;
  }

  const unbindGenUi = bindGenUiInteractions(streamEl, {
    onSendPrompt(promptText) {
      const text = String(promptText || '').trim();
      if (!text) return;
      if (streaming) {
        toast('当前正在生成回复，请稍候或先点击停止', 'info');
        return;
      }
      sendChatMessage(text);
    },
    onFillComposer(text) {
      fillComposer(text);
    },
    onNavigate(view, meta) {
      const handled = handleInPageNavOrDrawer(view, meta?.params || {});
      if (!handled && view) {
        toast(`目标视图：${view}`, 'info');
      }
    },
    async onClientAction(payload) {
      if (!payload || typeof payload !== 'object') return;
      const actionId = String(payload.actionId || '').toLowerCase();
      const params = payload.params && typeof payload.params === 'object' ? payload.params : {};

      if (actionId === 'media.detail' || actionId === 'media.inspect') {
        inspectMediaInChatSidePanel({
          embyId: params.embyId || '',
          tmdbId: params.tmdbId || '',
          title: params.title || payload.label || '',
          mediaType: params.mediaType || '',
        });
        return;
      }
      if (params.view === 'media-hub' || actionId.startsWith('media.')) {
        if (handleInPageNavOrDrawer(params.view || 'media-hub', params)) return;
      }
      if (params.tab === 'queue' || params.tab === 'downloads' || params.tab === 'active') {
        switchTab('active');
        return;
      }
      if (params.tab === 'library') {
        switchTab('library');
        return;
      }
      if (params.tab === 'completed') {
        switchTab('completed');
        return;
      }
      if (params.tab === 'config' || params.tab === 'settings' || params.tab === 'health') {
        openConfigDrawer();
        return;
      }
      if (params.prompt) {
        if (!streaming) sendChatMessage(String(params.prompt));
        return;
      }
      if (actionId === 'view.navigate_target' && params.view) {
        handleInPageNavOrDrawer(params.view, params);
        return;
      }
      toast(`已接收操作：${payload.label || actionId}`, 'info');
    },
    onCopy(_val, { ok }) {
      if (ok) toast('已复制到剪贴板', 'ok');
    },
    onInteractiveActed(msgId) {
      if (msgId) actedMsgIds.add(String(msgId));
    },
  });

  /* ==========================================================================
   * Chat API Calls (Sessions, Messages, SSE Send, Inline Confirm)
   * ========================================================================== */
  async function loadSessions({ selectFirstIfNone = true } = {}) {
    if (destroyed) return;
    abortSafe(sessionsAbort);
    sessionsAbort = new AbortController();
    loadingSessions = true;
    renderTopbar();

    try {
      const data = await apiGet(`${API_BASE}/chat/sessions`, { signal: sessionsAbort.signal });
      if (destroyed) return;
      sessions = Array.isArray(data?.sessions) ? data.sessions : [];

      if (activeSessionId) {
        activeSessionMeta = sessions.find((s) => String(s.id) === String(activeSessionId)) || activeSessionMeta;
      } else if (selectFirstIfNone && sessions.length > 0) {
        activeSessionId = sessions[0].id;
        activeSessionMeta = sessions[0];
        await loadMessages(activeSessionId);
      }
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      sessions = sessions || [];
    } finally {
      if (!destroyed) {
        loadingSessions = false;
        renderTopbar();
      }
    }
  }

  async function loadMessages(sessionId) {
    if (destroyed || !sessionId) return;
    abortSafe(messagesAbort);
    messagesAbort = new AbortController();
    loadingMessages = true;
    messages = [];
    liveTurn = null;
    expandedTraceMsgIds.clear();
    actedMsgIds.clear();
    confirmStateByMsgId.clear();
    renderStream();

    try {
      const data = await apiGet(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}/messages`, {
        signal: messagesAbort.signal,
      });
      if (destroyed) return;
      if (data?.session) {
        activeSessionMeta = data.session;
        upsertSessionInList(data.session);
      }
      messages = Array.isArray(data?.messages) ? data.messages : [];
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      toast(err?.message || '读取会话记录失败', 'danger');
    } finally {
      if (!destroyed) {
        loadingMessages = false;
        renderTopbar();
        renderStream({ autoScroll: true });
      }
    }
  }

  function upsertSessionInList(sessionObj) {
    if (!sessionObj?.id) return;
    const sid = String(sessionObj.id);
    const idx = sessions.findIndex((s) => String(s.id) === sid);
    if (idx >= 0) {
      sessions[idx] = { ...sessions[idx], ...sessionObj };
      const [item] = sessions.splice(idx, 1);
      sessions.unshift(item);
    } else {
      sessions.unshift(sessionObj);
    }
  }

  async function createNewSession({ silent = false } = {}) {
    if (destroyed) return null;
    if (streaming) stopStreaming();
    sessionPopoverOpen = false;
    try {
      const data = await apiPost(`${API_BASE}/chat/sessions`, {});
      if (destroyed) return null;
      const created = data?.session || null;
      if (created?.id) {
        activeSessionId = created.id;
        activeSessionMeta = created;
        upsertSessionInList(created);
        messages = [];
        liveTurn = null;
        expandedTraceMsgIds.clear();
        actedMsgIds.clear();
        confirmStateByMsgId.clear();
        renderTopbar();
        renderStream();
        composerInput?.focus();
        if (!silent) toast('已开启新会话', 'ok', 1800);
        return created;
      }
      return null;
    } catch (err) {
      if (!destroyed) toast(err?.message || '创建会话失败', 'danger');
      return null;
    }
  }

  async function switchSession(sessionId) {
    if (!sessionId || String(sessionId) === String(activeSessionId)) {
      sessionPopoverOpen = false;
      renderTopbar();
      return;
    }
    if (streaming) stopStreaming();
    sessionPopoverOpen = false;
    activeSessionId = sessionId;
    activeSessionMeta = sessions.find((s) => String(s.id) === String(sessionId)) || null;
    renderTopbar();
    await loadMessages(sessionId);
  }

  async function deleteSessionById(sessionId) {
    if (!sessionId) return;
    const target = sessions.find((s) => String(s.id) === String(sessionId));
    const ok = await confirmAction({
      title: '删除影音会话',
      message: `确认删除会话「${target?.title || '未命名影音对话'}」吗？删除后聊天记录不可恢复。`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok || destroyed) return;

    try {
      await apiDelete(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}`);
      if (destroyed) return;
      sessions = sessions.filter((s) => String(s.id) !== String(sessionId));
      if (String(activeSessionId) === String(sessionId)) {
        if (streaming) stopStreaming();
        if (sessions.length > 0) {
          activeSessionId = sessions[0].id;
          activeSessionMeta = sessions[0];
          await loadMessages(activeSessionId);
        } else {
          activeSessionId = null;
          activeSessionMeta = null;
          messages = [];
          liveTurn = null;
          renderStream();
        }
      }
      sessionPopoverOpen = false;
      renderTopbar();
      toast('会话已删除', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除会话失败', 'danger');
    }
  }

  function stopStreaming() {
    if (!streaming) return;
    abortSafe(streamAbort);
    streamAbort = null;
  }

  function applyToolStart(payload) {
    if (!liveTurn) return;
    const tool = String(payload?.tool || 'tool');
    const label = String(payload?.label || tool);
    liveTurn.toolTrace.push({ tool, label, ok: true, summary: '', running: true });
    liveTurn.statusText = `正在${label}…`;
    scheduleLiveTurnUpdate();
  }

  function applyToolEnd(payload) {
    if (!liveTurn) return;
    const tool = String(payload?.tool || 'tool');
    const label = String(payload?.label || tool);
    const ok = payload?.ok !== false;
    const summary = String(payload?.summary || '');
    let matched = null;
    for (let i = liveTurn.toolTrace.length - 1; i >= 0; i--) {
      if (liveTurn.toolTrace[i].running && liveTurn.toolTrace[i].tool === tool) {
        matched = liveTurn.toolTrace[i];
        break;
      }
    }
    if (matched) {
      matched.running = false;
      matched.ok = ok;
      matched.label = label || matched.label;
      matched.summary = summary;
    } else {
      liveTurn.toolTrace.push({ tool, label, ok, summary, running: false });
    }
    const stillRunning = [...liveTurn.toolTrace].reverse().find((t) => t.running);
    liveTurn.statusText = stillRunning ? `正在${stillRunning.label}…` : '正在整理回复与海报卡片…';
    scheduleLiveTurnUpdate();
  }

  async function sendChatMessage(rawText) {
    if (destroyed || streaming) return;
    const text = String(rawText ?? '').trim();
    if (!text) return;

    let sid = activeSessionId;
    if (!sid) {
      const created = await createNewSession({ silent: true });
      if (destroyed) return;
      sid = created?.id || null;
    }

    if (composerInput && composerInput.value.trim() === text) {
      composerInput.value = '';
      resizeComposer();
    }

    const tempUserId = `tmp-u-${Date.now()}`;
    messages.push({
      id: tempUserId,
      sessionId: sid,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    });

    streaming = true;
    liveTurn = {
      tempId: `tmp-a-${Date.now()}`,
      statusText: '正在思考并调度影音工具…',
      content: '',
      toolTrace: [],
    };
    streamAbort = new AbortController();

    syncComposerControls();
    renderStream({ autoScroll: true });

    let receivedFinal = false;

    const commitFinalPayload = (payload) => {
      if (isStale()) return;
      receivedFinal = true;
      const safePayload = payload && typeof payload === 'object' ? payload : {};
      if (safePayload.session && typeof safePayload.session === 'object') {
        activeSessionId = safePayload.session.id || activeSessionId;
        activeSessionMeta = safePayload.session;
        upsertSessionInList(safePayload.session);
      }
      const uIdx = messages.findIndex((m) => m.id === tempUserId);
      if (safePayload.userMessage && typeof safePayload.userMessage === 'object') {
        if (uIdx >= 0) messages[uIdx] = safePayload.userMessage;
        else messages.push(safePayload.userMessage);
      }
      const rawFinalMsg =
        safePayload.assistantMessage ||
        safePayload.message ||
        (typeof safePayload.content === 'string' || Array.isArray(safePayload.blocks) || Array.isArray(safePayload.uiBlocks)
          ? {
              id: safePayload.id || liveTurn?.tempId || `msg-${Date.now()}`,
              sessionId: activeSessionId,
              role: 'assistant',
              content: String(safePayload.content || liveTurn?.content || ''),
              blocks: Array.isArray(safePayload.blocks)
                ? safePayload.blocks
                : Array.isArray(safePayload.uiBlocks)
                  ? safePayload.uiBlocks
                  : [],
              toolTrace: Array.isArray(safePayload.toolTrace)
                ? safePayload.toolTrace
                : (liveTurn?.toolTrace || []).map((t) => ({ ...t, running: false })),
              createdAt: safePayload.createdAt || new Date().toISOString(),
            }
          : null);
      if (rawFinalMsg && typeof rawFinalMsg === 'object') {
        const finalMsg = { ...rawFinalMsg };
        const resolvedModel =
          safePayload.modelUsed || safePayload.model || finalMsg.modelUsed || finalMsg.model || '';
        if (resolvedModel && !finalMsg.modelUsed) {
          finalMsg.modelUsed = resolvedModel;
        }
        if (resolvedModel) {
          activeSessionMeta = {
            ...(activeSessionMeta || { id: activeSessionId }),
            lastModel: resolvedModel,
          };
          if (activeSessionMeta.id) {
            upsertSessionInList(activeSessionMeta);
          }
        }
        const existingIdx = finalMsg.id
          ? messages.findIndex((m) => String(m.id) === String(finalMsg.id))
          : -1;
        if (existingIdx >= 0) {
          messages[existingIdx] = finalMsg;
        } else {
          messages.push(finalMsg);
        }
      }
      liveTurn = null;
      try {
        renderTopbar();
      } catch {
        // non-fatal UI refresh guard
      }
      try {
        renderStream({ autoScroll: true });
      } catch {
        // non-fatal UI refresh guard
      }

      const trace = rawFinalMsg?.toolTrace;
      if (Array.isArray(trace) && trace.length > 0) {
        loadOverview({ silent: true });
        loadTasks({ silent: true });
      }
    };

    try {
      const requestBody = {
        ...(sid ? { sessionId: sid } : {}),
        message: text,
        stream: true,
        ...(selectedModel?.providerId && selectedModel?.modelId
          ? { providerId: selectedModel.providerId, modelId: selectedModel.modelId }
          : {}),
      };
      const res = await fetch(`${API_BASE}/chat/send`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(requestBody),
        signal: streamAbort.signal,
      });

      if (res.status === 401) {
        window.dispatchEvent(new CustomEvent('homenet:unauthorized', { detail: { path: `${API_BASE}/chat/send` } }));
        throw new Error('会话已失效，请重新登录');
      }

      const ct = (res.headers.get('content-type') || '').toLowerCase();

      if (!res.ok) {
        let errMsg = `请求失败 (${res.status})`;
        try {
          if (ct.includes('application/json')) {
            const errJson = await res.json();
            errMsg = errJson?.error || errJson?.message || errMsg;
          } else {
            const errTxt = await res.text();
            if (errTxt && !/^\s*</.test(errTxt)) errMsg = errTxt.slice(0, 220);
          }
        } catch {
          // ignore
        }
        throw new Error(errMsg);
      }

      if (ct.includes('application/json')) {
        const json = await res.json();
        if (isStale()) return;
        if (json?.ok === false) {
          throw new Error(json?.error || '对话请求失败');
        }
        commitFinalPayload(json);
        return;
      }

      if (!res.body || typeof res.body.getReader !== 'function') {
        throw new Error('浏览器不支持流式响应读取');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let streamError = null;

      const processFrame = (rawFrame) => {
        const frame = rawFrame.replace(/\r\n/g, '\n').trim();
        if (!frame) return;
        let eventName = 'message';
        const dataLines = [];
        for (const line of frame.split('\n')) {
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (!dataLines.length) return;
        const rawData = dataLines.join('\n');
        if (rawData === '[DONE]') return;

        let payload = null;
        try {
          payload = JSON.parse(rawData);
        } catch {
          payload = { text: rawData };
        }

        if (eventName === 'status') {
          if (liveTurn && payload && typeof payload === 'object' && payload.text) {
            liveTurn.statusText = String(payload.text);
            scheduleLiveTurnUpdate();
          }
        } else if (eventName === 'tool_start') {
          if (payload && typeof payload === 'object') applyToolStart(payload);
        } else if (eventName === 'tool_end') {
          if (payload && typeof payload === 'object') applyToolEnd(payload);
        } else if (eventName === 'delta') {
          if (liveTurn && typeof payload?.text === 'string') {
            liveTurn.content += payload.text;
            scheduleLiveTurnUpdate();
          }
        } else if (eventName === 'final' || eventName === 'done') {
          commitFinalPayload(payload);
        } else if (eventName === 'message') {
          if (payload && typeof payload === 'object' && (payload.assistantMessage || payload.message || Array.isArray(payload.blocks))) {
            commitFinalPayload(payload);
          } else if (liveTurn && typeof payload?.text === 'string' && !receivedFinal) {
            liveTurn.content += payload.text;
            scheduleLiveTurnUpdate();
          }
        } else if (eventName === 'error') {
          if (!receivedFinal) {
            streamError = new Error(String(payload?.error || payload?.message || '生成回复时发生错误'));
            throw streamError;
          }
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (isStale()) {
            try {
              reader.cancel();
            } catch {
              // ignore
            }
            return;
          }
          if (value) {
            buffer += decoder.decode(value, { stream: !done });
            const parts = buffer.split(/\r?\n\r?\n/);
            buffer = parts.pop() || '';
            for (const part of parts) {
              processFrame(part);
            }
          }
          if (done) {
            if (buffer.trim()) processFrame(buffer);
            break;
          }
        }
      } catch (readErr) {
        try {
          reader.cancel();
        } catch {
          // ignore
        }
        if (receivedFinal) {
          // Server already delivered the final payload cleanly; ignore trailing stream close errors.
          return;
        }
        throw readErr;
      }

      if (!receivedFinal && !streamError && liveTurn) {
        const fallbackContent = liveTurn.content.trim();
        const fallbackTrace = liveTurn.toolTrace.map((t) => ({ ...t, running: false }));
        if (fallbackContent || fallbackTrace.length) {
          messages.push({
            id: liveTurn.tempId,
            sessionId: activeSessionId,
            role: 'assistant',
            content: fallbackContent || '已完成处理。',
            blocks: [],
            toolTrace: fallbackTrace,
            createdAt: new Date().toISOString(),
          });
        }
        liveTurn = null;
        renderStream({ autoScroll: true });
      }
    } catch (err) {
      if (isStale()) return;
      if (isAbortError(err)) {
        if (liveTurn) {
          const partial = liveTurn.content.trim();
          if (partial) {
            messages.push({
              id: liveTurn.tempId,
              sessionId: activeSessionId,
              role: 'assistant',
              content: `${partial}\n\n*(已手动停止生成)*`,
              blocks: [],
              toolTrace: liveTurn.toolTrace.map((t) => ({ ...t, running: false })),
              createdAt: new Date().toISOString(),
            });
          }
          liveTurn = null;
        }
        toast('已停止本次生成', 'info', 1800);
        renderStream({ autoScroll: true });
      } else {
        const errMsg = err?.message || '请求影音 AI 失败';
        const partialTrace = liveTurn ? liveTurn.toolTrace.map((t) => ({ ...t, running: false })) : [];
        const partialText = liveTurn?.content?.trim() || '';
        liveTurn = null;
        messages.push({
          id: `err-${Date.now()}`,
          sessionId: activeSessionId,
          role: 'assistant',
          isError: true,
          retryPrompt: text,
          content: partialText ? `${partialText}\n\n> ⚠️ ${errMsg}` : `⚠️ ${errMsg}`,
          blocks: [],
          toolTrace: partialTrace,
          createdAt: new Date().toISOString(),
        });
        toast(errMsg, 'danger');
        renderStream({ autoScroll: true });
      }
    } finally {
      if (!isStale()) {
        streaming = false;
        streamAbort = null;
        if (liveRafId !== null) {
          cancelAnimationFrame(liveRafId);
          liveRafId = null;
        }
        syncComposerControls();
        renderTopbar();
      }
    }
  }

  async function handleConfirmDecision(msgId, decision) {
    if (destroyed || !msgId || !['approve', 'reject'].includes(decision)) return;
    const prev = confirmStateByMsgId.get(msgId);
    if (prev && (prev.status === 'submitting' || prev.status === 'approved' || prev.status === 'rejected')) {
      return;
    }

    const msgObj = messages.find((m) => String(m.id) === String(msgId));
    const sid = msgObj?.sessionId || activeSessionId;
    if (!sid) {
      toast('缺少当前会话标识，无法提交确认', 'warn');
      return;
    }

    confirmStateByMsgId.set(msgId, { status: 'submitting' });
    renderStream();

    try {
      const data = await apiPost(`${API_BASE}/chat/confirm`, {
        sessionId: sid,
        messageId: msgId,
        decision,
      });
      if (destroyed) return;

      confirmStateByMsgId.set(msgId, {
        status: decision === 'approve' ? 'approved' : 'rejected',
      });
      if (msgObj?.pendingConfirm) {
        msgObj.pendingConfirm.decision = decision === 'approve' ? 'approved' : 'rejected';
      }

      if (data?.receiptMessage) {
        messages.push(data.receiptMessage);
      } else if (decision === 'approve') {
        messages.push({
          id: `receipt-${Date.now()}`,
          sessionId: sid,
          role: 'assistant',
          content: data?.result?.summary || '操作已确认并执行完成。',
          blocks: Array.isArray(data?.result?.blocks) ? data.result.blocks : [],
          toolTrace: [],
          createdAt: new Date().toISOString(),
        });
      }

      toast(decision === 'approve' ? '已确认执行' : '已取消该操作', decision === 'approve' ? 'ok' : 'info');
      renderStream({ autoScroll: true });
      if (decision === 'approve') {
        loadOverview({ silent: true });
        loadTasks({ silent: true });
      }
    } catch (err) {
      if (destroyed) return;
      confirmStateByMsgId.delete(msgId);
      toast(err?.message || '提交确认结果失败', 'danger');
      renderStream();
    }
  }

  /* ==========================================================================
   * Overview & Right-Side `服务接入` Drawer (Config & Zero-Plaintext Vault)
   * ========================================================================== */
  async function loadOverview({ silent = false } = {}) {
    if (destroyed) return;
    abortSafe(overviewAbort);
    overviewAbort = new AbortController();

    try {
      const data = await apiGet(`${API_BASE}/overview`, { signal: overviewAbort.signal });
      if (destroyed) return;

      overviewLoaded = true;
      configuredAny = Boolean(data?.configuredAny);
      configData = {
        ...DEFAULT_CONFIG,
        ...(data?.config && typeof data.config === 'object' ? data.config : {}),
      };
      if (activeDrawerKind !== 'config') {
        formDraft = { ...configData };
      }
      vaultBindings = data?.vaultBindings && typeof data.vaultBindings === 'object' ? data.vaultBindings : {};
      endpoints = mergeEndpoints(data?.endpoints || data?.health);
      if (data?.qbSummary && typeof data.qbSummary === 'object') {
        qbSummary = {
          ...qbSummary,
          configured: Boolean(data.qbSummary.configured),
          online: Boolean(data.qbSummary.online),
          dlSpeedMbps: Number(data.qbSummary.dlSpeedMbps) || 0,
          upSpeedMbps: Number(data.qbSummary.upSpeedMbps) || 0,
          activeCount: Number(data.qbSummary.activeCount) || 0,
          stalledCount: Number(data.qbSummary.stalledCount) || 0,
          errorCount: Number(data.qbSummary.errorCount) || 0,
          freeDiskGb: Number(data.qbSummary.freeDiskGb) || 0,
          altSpeedEnabled: Boolean(data.qbSummary.altSpeedEnabled),
        };
      }
      if (!tasksLoaded && Array.isArray(data?.subscriptions)) {
        activeSubscriptions = data.subscriptions;
      }
      if (!tasksLoaded && Array.isArray(data?.watchTasks)) {
        watchTasks = data.watchTasks;
      }

      renderTopbar();
      if (!messages.length && !liveTurn && !loadingMessages) {
        renderStream();
      }
      if (activeTab === 'chat' && sidePanelMode === 'active') renderChatSidePanel();
      if (activeDrawerKind === 'config') renderConfigDrawerBody();
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      if (!silent) {
        toast(err?.message || '获取影音服务状态失败', 'warn');
      }
    }
  }

  function cleanupActiveDrawer() {
    if (typeof drawerFallbackUnbind === 'function') {
      drawerFallbackUnbind();
      drawerFallbackUnbind = null;
    }
    activeDrawerKind = null;
    activeDrawerBodyEl = null;
    renderTopbar();
  }

  function bindDrawerCloseWatcher(bodyEl) {
    const onClosed = () => {
      if (destroyed) return;
      if (activeDrawerBodyEl === bodyEl) {
        cleanupActiveDrawer();
      }
    };
    const closeBtn = document.getElementById('activeDrawerClose');
    const backdrop = document.getElementById('activeDrawerBackdrop');
    closeBtn?.addEventListener('click', onClosed, { once: true });
    backdrop?.addEventListener('click', (ev) => {
      if (ev.target === backdrop) onClosed();
    });
  }

  function renderConfigDrawerBody() {
    if (isStale() || activeDrawerKind !== 'config' || !activeDrawerBodyEl) return;
    if (!document.body.contains(activeDrawerBodyEl)) {
      cleanupActiveDrawer();
      return;
    }

    const endpointCardsHtml = endpoints
      .map((ep) => {
        const st = normalizeEndpointStatus(ep);
        const testing = testingEndpoints.has(ep.id) || testingEndpoints.has('all');
        const iconHtml = ep.iconSlug
          ? `<img src="/i/${esc(ep.iconSlug)}" alt="${esc(ep.name)}" width="16" height="16" data-mh-img="icon" />`
          : ep.id === 'tmdb'
            ? svgFilm(15)
            : svgGlobe(15);
        return `
          <div class="mh-ep-card">
            <div class="mh-ep-top">
              <div class="mh-ep-brand">
                <span class="mh-ep-icon">${iconHtml}</span>
                <div>
                  <div class="mh-ep-name">${esc(ep.name)}</div>
                  <div class="mh-ep-proto">${esc(ep.protocolVersion)}</div>
                </div>
              </div>
              <span class="badge ${st.badgeCls}">${esc(st.label)}</span>
            </div>
            <div class="mh-ep-foot">
              <span class="mh-ep-lat mono" title="${esc(ep.lastError || '')}">${
                ep.latencyMs !== null && ep.latencyMs !== undefined
                  ? esc(fmtLatency(ep.latencyMs))
                  : ep.lastError
                    ? esc(ep.lastError.slice(0, 42))
                    : '未探测'
              }</span>
              <button type="button" class="mh-mini-btn" data-cd-action="test-ep" data-endpoint-id="${esc(ep.id)}" ${testing ? 'disabled' : ''}>
                ${svgRefresh(11, testing)}<span>${testing ? '探测中' : '测试'}</span>
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    const providerOptsHtml = WEBSEARCH_PROVIDERS.map(
      (p) => `<option value="${esc(p.value)}"${formDraft.webSearchProvider === p.value ? ' selected' : ''}>${esc(p.label)}</option>`
    ).join('');

    const showSearx = formDraft.webSearchProvider === 'searxng' || formDraft.webSearchProvider === 'auto';
    const showCustomWs = formDraft.webSearchProvider === 'custom';

    const vaultRowsHtml = VAULT_KEY_DEFS.map((v) => {
      const bound = isVaultBound(vaultBindings[v.key]);
      return `
        <div class="mh-vault-row">
          <div class="mh-vault-info">
            <div class="mh-vault-title-row">
              <span class="mh-vault-label">${esc(v.label)}</span>
              <span class="badge ${bound ? 'badge-ok' : 'badge-neutral'}">${bound ? '已绑定' : '未设置'}</span>
            </div>
            <div class="mh-vault-hint">${esc(v.hint)}</div>
          </div>
          <button type="button" class="btn btn-tonal btn-sm" data-cd-action="open-vault" data-secret-key="${esc(v.key)}">
            ${svgKey(12)}<span>${bound ? '更新' : '绑定'}</span>
          </button>
        </div>
      `;
    }).join('');

    activeDrawerBodyEl.innerHTML = `
      <div class="mh-drawer-stack">
        <div class="mh-drawer-section">
          <div class="mh-drawer-sec-head">
            <span>端到端健康与连通性</span>
            <button type="button" class="mh-mini-btn" data-cd-action="test-ep" data-endpoint-id="all" ${testingEndpoints.has('all') ? 'disabled' : ''}>
              ${svgRefresh(12, testingEndpoints.has('all'))}<span>全部探测</span>
            </button>
          </div>
          <div class="mh-ep-grid">${endpointCardsHtml}</div>
        </div>

        <form class="mh-drawer-section mh-cfg-form" id="mhConfigForm">
          <div class="mh-drawer-sec-head">
            <span>服务地址与播放跳转配置</span>
          </div>

          <div class="mh-field-grid">
            <label class="mh-field">
              <span class="mh-field-lbl">MoviePilot 地址</span>
              <input class="mh-input" type="url" name="mpUrl" value="${esc(formDraft.mpUrl)}" placeholder="http://192.168.1.10:3000" />
            </label>
            <label class="mh-field">
              <span class="mh-field-lbl">Emby 内网地址</span>
              <input class="mh-input" type="url" name="embyUrl" value="${esc(formDraft.embyUrl)}" placeholder="http://192.168.1.10:8096" />
            </label>
            <label class="mh-field is-full">
              <span class="mh-field-lbl">Emby 外网/跳转播放地址（可选，留空用 Emby 内网地址）</span>
              <input class="mh-input" type="url" name="embyPublicUrl" value="${esc(formDraft.embyPublicUrl)}" placeholder="https://emby.example.com" />
            </label>
            <label class="mh-field is-full">
              <span class="mh-field-lbl">飞牛影视地址（用于一键跳转观看）</span>
              <input class="mh-input" type="url" name="fnosMediaUrl" value="${esc(formDraft.fnosMediaUrl)}" placeholder="http://192.168.1.10:5666/v/" />
            </label>
            <label class="mh-field">
              <span class="mh-field-lbl">qBittorrent WebUI 地址</span>
              <input class="mh-input" type="url" name="qbUrl" value="${esc(formDraft.qbUrl)}" placeholder="http://192.168.1.10:8080" />
            </label>
            <label class="mh-field">
              <span class="mh-field-lbl">qBittorrent 用户名</span>
              <input class="mh-input" type="text" name="qbUsername" value="${esc(formDraft.qbUsername)}" placeholder="admin" />
            </label>
            <label class="mh-field is-full">
              <span class="mh-field-lbl">OpenList / AList 内网地址（可选）</span>
              <input class="mh-input" type="url" name="openlistUrl" value="${esc(formDraft.openlistUrl)}" placeholder="http://192.168.1.10:5244" />
            </label>
            <label class="mh-field is-full">
              <span class="mh-field-lbl">OpenList 外网/跳转地址（115 外链，留空用内网地址）</span>
              <input class="mh-input" type="url" name="openlistPublicUrl" value="${esc(formDraft.openlistPublicUrl)}" placeholder="https://alist.example.com" />
            </label>
            <label class="mh-field is-full">
              <span class="mh-field-lbl">站外 WebSearch 检索策略（L0 / L1）</span>
              <select class="mh-input" name="webSearchProvider" id="mhCfgWsProvider">${providerOptsHtml}</select>
            </label>
            ${
              showSearx
                ? `
                  <label class="mh-field is-full">
                    <span class="mh-field-lbl">自建 SearXNG 地址（可选）</span>
                    <input class="mh-input" type="url" name="searxngUrl" value="${esc(formDraft.searxngUrl)}" placeholder="http://192.168.1.10:8888" />
                  </label>
                `
                : ''
            }
            ${
              showCustomWs
                ? `
                  <label class="mh-field is-full">
                    <span class="mh-field-lbl">自定义 WebSearch 接口 URL</span>
                    <input class="mh-input" type="url" name="webSearchCustomUrl" value="${esc(formDraft.webSearchCustomUrl)}" placeholder="https://search.example.com/query" />
                  </label>
                `
                : ''
            }
          </div>

          <div class="mh-form-actions">
            <button type="button" class="btn btn-tonal btn-sm" data-cd-action="reset-config" ${savingConfig ? 'disabled' : ''}>还原</button>
            <button type="submit" class="btn btn-primary btn-sm" ${savingConfig ? 'disabled' : ''}>${savingConfig ? '保存中…' : '保存地址配置'}</button>
          </div>
        </form>

        <div class="mh-drawer-section">
          <div class="mh-drawer-sec-head">
            <span>零明文 Vault 密钥托管</span>
            <span class="mh-sec-sub">仅写不回显</span>
          </div>
          <div class="mh-vault-list">${vaultRowsHtml}</div>
        </div>
      </div>
    `;
  }

  async function handleSaveConfig(formEl) {
    if (savingConfig || !formEl) return;
    const fd = new FormData(formEl);
    const payload = {
      mpUrl: String(fd.get('mpUrl') ?? formDraft.mpUrl ?? '').trim(),
      qbUrl: String(fd.get('qbUrl') ?? formDraft.qbUrl ?? '').trim(),
      qbUsername: String(fd.get('qbUsername') ?? formDraft.qbUsername ?? '').trim(),
      embyUrl: String(fd.get('embyUrl') ?? formDraft.embyUrl ?? '').trim(),
      embyPublicUrl: String(fd.get('embyPublicUrl') ?? formDraft.embyPublicUrl ?? '').trim(),
      fnosMediaUrl: String(fd.get('fnosMediaUrl') ?? formDraft.fnosMediaUrl ?? '').trim(),
      openlistUrl: String(fd.get('openlistUrl') ?? formDraft.openlistUrl ?? '').trim(),
      openlistPublicUrl: String(fd.get('openlistPublicUrl') ?? formDraft.openlistPublicUrl ?? '').trim(),
      webSearchProvider: String(fd.get('webSearchProvider') ?? formDraft.webSearchProvider ?? 'auto').trim(),
      searxngUrl: String(fd.get('searxngUrl') ?? formDraft.searxngUrl ?? '').trim(),
      webSearchCustomUrl: String(fd.get('webSearchCustomUrl') ?? formDraft.webSearchCustomUrl ?? '').trim(),
    };
    formDraft = { ...payload };
    savingConfig = true;
    renderConfigDrawerBody();

    try {
      const res = await apiPut(`${API_BASE}/config`, payload);
      if (destroyed) return;
      configData = { ...DEFAULT_CONFIG, ...(res?.config || payload) };
      formDraft = { ...configData };
      toast('服务地址配置已保存', 'ok');
      await loadOverview({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存配置失败', 'danger');
    } finally {
      savingConfig = false;
      if (!destroyed) renderConfigDrawerBody();
    }
  }

  async function handleTestEndpoint(endpointId = 'all') {
    const id = normalizeEndpointShortId(endpointId || 'all') || 'all';
    if (testingEndpoints.has(id)) return;
    testingEndpoints.add(id);
    renderConfigDrawerBody();

    try {
      const res = await apiPost(`${API_BASE}/config/test`, { endpointId: id });
      if (destroyed) return;
      const incoming =
        (Array.isArray(res?.endpoints) && res.endpoints) ||
        (Array.isArray(res?.results) && res.results) ||
        (res?.endpoint ? [res.endpoint] : null);

      if (incoming) {
        if (id === 'all') {
          endpoints = mergeEndpoints(incoming);
        } else {
          const map = new Map(endpoints.map((e) => [normalizeEndpointShortId(e.id), e]));
          for (const ep of incoming) {
            const sid = normalizeEndpointShortId(ep?.id || ep?.endpointId || ep?.endpoint);
            if (sid) {
              map.set(sid, { ...(map.get(sid) || {}), ...ep, id: sid });
            }
          }
          endpoints = mergeEndpoints([...map.values()]);
        }
      }
      renderTopbar();
      toast(id === 'all' ? '全部服务连通性探测完成' : '端点连通性探测完成', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '连通性测试失败', 'danger');
    } finally {
      testingEndpoints.delete(id);
      if (!destroyed) renderConfigDrawerBody();
    }
  }

  function openVaultSecretModal(secretKey) {
    const def = VAULT_KEY_DEFS.find((v) => v.key === secretKey);
    if (!def) return;
    const isBound = isVaultBound(vaultBindings[def.key]);

    openModal({
      title: `绑定 ${def.label}`,
      subtitle: `Vault 键名：vault://${def.key}（加密托管，永不回显明文）`,
      width: 450,
      contentHtml: `
        <p class="mh-modal-desc">${esc(def.hint)}</p>
        <form id="mhVaultForm" class="mh-vault-form">
          <label class="mh-field">
            <span class="mh-field-lbl">${isBound ? '输入新密钥（覆盖原值）' : '输入密钥明文'}</span>
            <input
              type="password"
              id="mhVaultSecretInput"
              class="mh-input mono"
              autocomplete="new-password"
              placeholder="粘贴 API Key / Token / 密码…"
            />
          </label>
          <div class="mh-modal-foot is-split">
            ${
              isBound
                ? `<button type="button" class="btn btn-ghost btn-sm text-danger" id="mhVaultClearBtn">清除绑定</button>`
                : '<span></span>'
            }
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-tonal" id="mhVaultCancelBtn">取消</button>
              <button type="submit" class="btn btn-primary" id="mhVaultSaveBtn">加密保存</button>
            </div>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        const form = bodyEl.querySelector('#mhVaultForm');
        const input = bodyEl.querySelector('#mhVaultSecretInput');
        const saveBtn = bodyEl.querySelector('#mhVaultSaveBtn');
        const clearBtn = bodyEl.querySelector('#mhVaultClearBtn');
        bodyEl.querySelector('#mhVaultCancelBtn')?.addEventListener('click', () => close());
        input?.focus();

        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const val = String(input?.value || '').trim();
          if (!val) {
            toast('请输入密钥内容', 'warn');
            return;
          }
          saveBtn.disabled = true;
          saveBtn.textContent = '保存中…';
          try {
            await apiPost(`${API_BASE}/vault-secret`, { secretKey: def.key, value: val });
            if (input) input.value = '';
            close();
            if (!destroyed) {
              vaultBindings[def.key] = { bound: true };
              toast(`${def.label} 已加密写入 Vault`, 'ok');
              await loadOverview({ silent: true });
            }
          } catch (err) {
            saveBtn.disabled = false;
            saveBtn.textContent = '加密保存';
            if (!destroyed) toast(err?.message || '写入 Vault 失败', 'danger');
          }
        });

        clearBtn?.addEventListener('click', async () => {
          clearBtn.disabled = true;
          try {
            await apiPost(`${API_BASE}/vault-secret`, { secretKey: def.key, clear: true });
            close();
            if (!destroyed) {
              vaultBindings[def.key] = { bound: false };
              toast(`已清除 ${def.label} 绑定`, 'ok');
              await loadOverview({ silent: true });
            }
          } catch (err) {
            clearBtn.disabled = false;
            if (!destroyed) toast(err?.message || '清除密钥失败', 'danger');
          }
        });
      },
    });
  }

  function openConfigDrawer() {
    sessionPopoverOpen = false;
    formDraft = { ...configData };
    activeDrawerKind = 'config';
    renderTopbar();

    openDrawer({
      title: '服务接入与密钥托管',
      subtitle: '配置 MoviePilot / qBittorrent / Emby / 飞牛影视 / OpenList 与零明文 Vault 凭据',
      width: 580,
      contentHtml: '',
      onMount(bodyEl) {
        activeDrawerBodyEl = bodyEl;
        bindDrawerCloseWatcher(bodyEl);
        if (typeof drawerFallbackUnbind === 'function') drawerFallbackUnbind();
        drawerFallbackUnbind = attachImageErrorFallback(bodyEl);

        bodyEl.addEventListener('click', (e) => {
          const btn = e.target?.closest?.('[data-cd-action]');
          if (!btn || !bodyEl.contains(btn)) return;
          const act = btn.getAttribute('data-cd-action');
          if (act === 'test-ep') {
            handleTestEndpoint(btn.getAttribute('data-endpoint-id') || 'all');
          } else if (act === 'reset-config') {
            formDraft = { ...configData };
            toast('已还原为上次保存的地址', 'info');
            renderConfigDrawerBody();
          } else if (act === 'open-vault') {
            openVaultSecretModal(btn.getAttribute('data-secret-key') || '');
          }
        });

        bodyEl.addEventListener('input', (e) => {
          const t = e.target;
          if (t?.form?.id === 'mhConfigForm' && t.name && t.name in formDraft) {
            formDraft[t.name] = t.value;
          }
        });

        bodyEl.addEventListener('change', (e) => {
          const t = e.target;
          if (t?.id === 'mhCfgWsProvider') {
            formDraft.webSearchProvider = t.value;
            renderConfigDrawerBody();
          }
        });

        bodyEl.addEventListener('submit', (e) => {
          if (e.target?.id === 'mhConfigForm') {
            e.preventDefault();
            handleSaveConfig(e.target);
          }
        });

        renderConfigDrawerBody();
      },
    });
  }

  /* ==========================================================================
   * Delegated Event Listeners (Strict CSP: Zero Inline Handlers)
   * ========================================================================== */
  const onShellClick = (e) => {
    if (destroyed) return;

    if (sessionPopoverOpen && !e.target?.closest?.('.mh-session-wrap')) {
      sessionPopoverOpen = false;
      renderTopbar();
    }

    // Detail action inside Tab 1 right side panel
    if (chatSideEl && chatSideEl.contains(e.target)) {
      if (handleDetailInteraction(e)) return;
    }

    // Inline Markdown image click -> Lightbox preview (zero inline handlers)
    const lightboxHit = e.target?.closest?.('[data-mh-lightbox-src]');
    if (lightboxHit && shellEl.contains(lightboxHit)) {
      e.preventDefault();
      e.stopPropagation();
      const src = lightboxHit.getAttribute('data-mh-lightbox-src') || '';
      const alt = lightboxHit.getAttribute('data-mh-lightbox-alt') || lightboxHit.getAttribute('alt') || '';
      if (src) openInlineImageLightbox(src, alt);
      return;
    }

    // Copy fenced code block button
    const copyCodeBtn = e.target?.closest?.('[data-mh-copy-code]');
    if (copyCodeBtn && shellEl.contains(copyCodeBtn)) {
      const codeEl = copyCodeBtn.closest('.mh-code-block')?.querySelector('pre code');
      if (codeEl) copyText(codeEl.textContent || '', '代码已复制');
      return;
    }

    // Click ANY .gui-media-card (poster, title, or card body — excluding inner action buttons/links)
    // -> inspect immediately in desktop right panel (or detail modal on narrow screens)
    const mediaCardHit = e.target?.closest?.('.gui-media-card');
    if (
      mediaCardHit &&
      streamEl.contains(mediaCardHit) &&
      !e.target?.closest?.('button, a, input, select, textarea, [data-genui-action]')
    ) {
      const info = extractCardFallbackInfo(mediaCardHit);
      if (info && (info.tmdbId || info.embyId || info.title)) {
        inspectMediaInChatSidePanel(info);
        return;
      }
    }

    // Prevent poster card body click when clicking external quick watch links inside card
    const stopCardEl = e.target?.closest?.('[data-stop-card="1"]');
    if (stopCardEl && shellEl.contains(stopCardEl)) {
      if (stopCardEl.getAttribute('data-mh-action') === 'fnos-jump') {
        handleOpenFnosHint(stopCardEl.getAttribute('data-title') || '');
      }
      return;
    }

    const actionEl = e.target?.closest?.('[data-mh-action]');
    if (!actionEl || !shellEl.contains(actionEl)) return;

    const act = actionEl.getAttribute('data-mh-action');
    switch (act) {
      case 'switch-tab':
        switchTab(actionEl.getAttribute('data-tab') || 'chat');
        break;
      case 'side-mode': {
        const mode = actionEl.getAttribute('data-mode') || 'active';
        if (mode === 'detail' && !sideDetailState) break;
        sidePanelMode = mode;
        renderChatSidePanel();
        break;
      }
      case 'toggle-sessions':
        sessionPopoverOpen = !sessionPopoverOpen;
        renderTopbar();
        break;
      case 'new-session':
        createNewSession();
        break;
      case 'pick-session':
        switchSession(actionEl.getAttribute('data-session-id'));
        break;
      case 'delete-session':
        e.stopPropagation();
        deleteSessionById(actionEl.getAttribute('data-session-id'));
        break;
      case 'open-config-drawer':
        openConfigDrawer();
        break;
      case 'starter-chip': {
        const idx = Number(actionEl.getAttribute('data-chip-idx'));
        const chip = STARTER_CHIPS[idx];
        if (chip && !streaming) sendChatMessage(chip.prompt);
        break;
      }
      case 'toggle-trace': {
        const mid = String(actionEl.getAttribute('data-msg-id') || '');
        if (mid) {
          if (expandedTraceMsgIds.has(mid)) expandedTraceMsgIds.delete(mid);
          else expandedTraceMsgIds.add(mid);
          renderStream();
        }
        break;
      }
      case 'confirm-decision': {
        const mid = String(actionEl.getAttribute('data-msg-id') || '');
        const dec = String(actionEl.getAttribute('data-decision') || '');
        handleConfirmDecision(mid, dec);
        break;
      }
      case 'copy-msg': {
        const mid = String(actionEl.getAttribute('data-msg-id') || '');
        const found = messages.find((m) => String(m.id) === mid);
        if (found?.content) copyText(found.content, '已复制回复文本');
        break;
      }
      case 'retry-msg': {
        if (streaming) break;
        const mid = String(actionEl.getAttribute('data-msg-id') || '');
        const idx = messages.findIndex((m) => String(m.id) === mid);
        const found = idx >= 0 ? messages[idx] : null;
        const retryText = String(found?.retryPrompt || '').trim();
        if (retryText) {
          if (idx >= 0) messages.splice(idx, 1);
          sendChatMessage(retryText);
        }
        break;
      }
      case 'copy-text': {
        const txt = actionEl.getAttribute('data-text') || '';
        if (txt) copyText(txt, '已复制到剪贴板');
        break;
      }
      case 'fnos-jump':
        handleOpenFnosHint(actionEl.getAttribute('data-title') || '');
        break;

      // ---- Library Actions ----
      case 'lib-type': {
        const val = actionEl.getAttribute('data-val') || 'all';
        if (libraryFilters.type !== val) {
          libraryFilters.type = val;
          loadLibrary();
        }
        break;
      }
      case 'lib-medium': {
        const val = actionEl.getAttribute('data-val') || 'all';
        if (libraryFilters.medium !== val) {
          libraryFilters.medium = val;
          loadLibrary();
        }
        break;
      }
      case 'lib-category': {
        const val = actionEl.getAttribute('data-val') || 'all';
        if (libraryFilters.category !== val) {
          libraryFilters.category = val;
          loadLibrary();
        }
        break;
      }
      case 'lib-refresh':
        loadLibrary({ refresh: true });
        break;
      case 'lib-scrape':
        handleScrapeLibraryPosters();
        break;
      case 'lib-reset-filters':
        libraryFilters = { q: '', type: 'all', medium: 'all', category: 'all', sort: 'latest' };
        loadLibrary();
        break;
      case 'lib-open-detail': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const item = libraryItems[idx];
        if (item) {
          openMediaDetailModal({
            embyId: item.embyId || item.id || '',
            tmdbId: item.tmdbId || item.tmdb_id || '',
            title: item.title || item.name || '',
            mediaType: item.mediaType || item.type || '',
            fallbackItem: item,
          });
        }
        break;
      }

      // ---- Active & Completed Tasks Actions ----
      case 'refresh-tasks':
        loadTasks({ silent: false });
        break;
      case 'active-filter': {
        const val = actionEl.getAttribute('data-val') || 'all';
        if (activeTorrentFilter !== val) {
          activeTorrentFilter = val;
          renderActivePane();
        }
        break;
      }
      case 'comp-filter': {
        const val = actionEl.getAttribute('data-val') || 'all';
        if (completedSubFilter !== val) {
          completedSubFilter = val;
          renderCompletedPane();
        }
        break;
      }
      case 'toggle-alt-speed':
        handleToggleAltSpeed();
        break;
      case 'toggle-active-torrent':
        handleTorrentToggleByHash(actionEl.getAttribute('data-hash') || '');
        break;
      case 'remove-torrent':
        handleRemoveTorrent(
          actionEl.getAttribute('data-hash') || '',
          actionEl.getAttribute('data-name') || '',
          actionEl.getAttribute('data-delete-files') === '1'
        );
        break;
      case 'cancel-sub': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        handleCancelSubscription(activeSubscriptions[idx]);
        break;
      }
      case 'inspect-active-torrent': {
        const hash = String(actionEl.getAttribute('data-hash') || '').trim();
        const t = activeTorrents.find((it) => String(it.fullHash || it.hash || it.hash8 || '') === hash);
        if (!t) break;
        const cleanName = String(t.cleanTitle || t.title || t.name || '').trim();
        const payload = {
          embyId: t.embyId || '',
          tmdbId: t.tmdbId || t.tmdbid || t.tmdb_id || '',
          title: cleanName,
          mediaType: t.mediaType || t.type || '',
          fallbackItem: {
            ...t,
            title: cleanName,
            posterUrl: t.posterUrl || t.poster || '',
          },
        };
        if (activeTab === 'chat' && isDesktopSplit()) {
          inspectMediaInChatSidePanel(payload);
        } else {
          openMediaDetailModal(payload);
        }
        break;
      }
      case 'inspect-completed-torrent': {
        const hash = String(actionEl.getAttribute('data-hash') || '').trim();
        const t = completedTorrents.find((it) => String(it.fullHash || it.hash || it.hash8 || '') === hash);
        if (!t) break;
        const cleanName = String(t.cleanTitle || t.title || t.name || '').trim();
        openMediaDetailModal({
          embyId: t.embyId || '',
          tmdbId: t.tmdbId || t.tmdbid || t.tmdb_id || '',
          title: cleanName,
          mediaType: t.mediaType || t.type || '',
          fallbackItem: {
            ...t,
            title: cleanName,
            posterUrl: t.posterUrl || t.poster || '',
          },
        });
        break;
      }
      case 'inspect-sub': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const sub = activeSubscriptions[idx];
        if (!sub) break;
        const payload = {
          tmdbId: sub.tmdbId || sub.tmdbid || sub.tmdb_id || '',
          title: sub.name || sub.title || '',
          mediaType: String(sub.type || sub.mediaType || '').toLowerCase().includes('tv') || String(sub.type || '').includes('剧') ? 'tv' : 'movie',
          fallbackItem: {
            title: sub.name || sub.title || '',
            year: sub.year || '',
            posterUrl: sub.posterUrl || sub.poster || '',
            tmdbId: sub.tmdbId || sub.tmdbid || '',
          },
        };
        if (activeTab === 'chat' && isDesktopSplit()) {
          inspectMediaInChatSidePanel(payload);
        } else {
          openMediaDetailModal(payload);
        }
        break;
      }
      case 'inspect-history': {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const qLow = completedQuery.trim().toLowerCase();
        const filteredMp = completedHistory.filter(
          (h) =>
            !qLow ||
            String(h.title || h.name || '').toLowerCase().includes(qLow) ||
            String(h.dest || h.destPath || h.targetPath || '').toLowerCase().includes(qLow) ||
            String(h.category || '').toLowerCase().includes(qLow)
        );
        const h = filteredMp[idx];
        if (h) {
          openMediaDetailModal({
            embyId: h.embyId || '',
            tmdbId: h.tmdbId || h.tmdbid || h.tmdb_id || '',
            title: h.title || h.name || '',
            mediaType: h.mediaType || h.type || '',
            fallbackItem: h,
          });
        }
        break;
      }
      default:
        break;
    }
  };

  const onShellKeydown = (e) => {
    if (destroyed) return;
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target?.closest?.(
        '.mh-poster-card[data-mh-action="lib-open-detail"], .mh-task-poster[role="button"], .mh-comp-poster[role="button"], .mh-sub-poster[role="button"], .mh-history-poster[role="button"], .mh-side-task-poster[role="button"]'
      );
      if (card && shellEl.contains(card) && e.target === card) {
        e.preventDefault();
        card.click();
      }
    }
  };

  const onShellInput = (e) => {
    if (destroyed) return;
    const t = e.target;
    if (t?.id === 'mhLibSearchInput') {
      libraryFilters.q = t.value;
      if (librarySearchTimer) clearTimeout(librarySearchTimer);
      librarySearchTimer = setTimeout(() => {
        librarySearchTimer = null;
        if (!destroyed) loadLibrary();
      }, 280);
    } else if (t?.id === 'mhCompSearchInput') {
      completedQuery = t.value;
      renderCompletedPane();
    }
  };

  const onShellChange = (e) => {
    if (isStale()) return;
    const t = e.target;
    if (t?.id === 'mhLibSortSelect') {
      libraryFilters.sort = t.value || 'recent';
      loadLibrary();
    } else if (t?.id === 'mhModelSelect') {
      const val = String(t.value || 'auto').trim();
      if (!val || val === 'auto') {
        selectedModel = null;
        writeStoredModelSelection(null);
      } else {
        const sepIdx = val.indexOf('::');
        if (sepIdx > 0) {
          selectedModel = {
            providerId: val.slice(0, sepIdx).trim(),
            modelId: val.slice(sepIdx + 2).trim(),
          };
          writeStoredModelSelection(selectedModel);
        }
      }
      renderTopbar();
    }
  };

  const onDocumentClick = (e) => {
    if (destroyed || !sessionPopoverOpen) return;
    if (!e.target?.closest?.('.mh-session-wrap')) {
      sessionPopoverOpen = false;
      renderTopbar();
    }
  };

  const onDocumentKeydown = (e) => {
    if (destroyed) return;
    if (e.key === 'Escape') {
      if (sessionPopoverOpen) {
        sessionPopoverOpen = false;
        renderTopbar();
      }
      if (activeDrawerKind && !document.querySelector('#modalHost .modal-backdrop:not(.closing)')) {
        cleanupActiveDrawer();
      }
    }
  };

  const onWindowResize = () => {
    if (destroyed) return;
    syncTasksPolling();
  };

  const onViewportScroll = () => {
    if (destroyed || !viewportEl) return;
    userNearBottom = isViewportNearBottom();
    if (scrollBottomBtn) {
      scrollBottomBtn.hidden = userNearBottom || (!messages.length && !liveTurn);
    }
  };

  const onScrollBottomClick = () => {
    scrollToBottom(true);
  };

  const onComposerInput = () => {
    resizeComposer();
    syncComposerControls();
  };

  // MANDATORY ENTER-TO-SEND FIX (guards IME composition + modifier keys)
  const onComposerKeydown = (e) => {
    if (
      e.key === 'Enter' &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.isComposing &&
      e.keyCode !== 229
    ) {
      e.preventDefault();
      if (!streaming && composerInput?.value.trim()) {
        sendChatMessage(composerInput.value);
      }
    }
  };

  const onSendBtnClick = () => {
    if (streaming) {
      stopStreaming();
      return;
    }
    if (composerInput?.value.trim()) {
      sendChatMessage(composerInput.value);
    }
  };

  shellEl.addEventListener('click', onShellClick);
  shellEl.addEventListener('keydown', onShellKeydown);
  shellEl.addEventListener('input', onShellInput);
  shellEl.addEventListener('change', onShellChange);
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('keydown', onDocumentKeydown);
  window.addEventListener('resize', onWindowResize);
  viewportEl.addEventListener('scroll', onViewportScroll, { passive: true });
  scrollBottomBtn.addEventListener('click', onScrollBottomClick);
  composerInput.addEventListener('input', onComposerInput);
  composerInput.addEventListener('keydown', onComposerKeydown);
  sendBtn.addEventListener('click', onSendBtnClick);

  let cleanedUp = false;
  const cleanup = () => {
    destroyed = true;
    if (cleanedUp) return;
    cleanedUp = true;

    if (ctx?.signal && typeof ctx.signal.removeEventListener === 'function') {
      ctx.signal.removeEventListener('abort', onCtxAbort);
    }

    stopTasksPolling();
    if (overviewPollTimer) {
      clearInterval(overviewPollTimer);
      overviewPollTimer = null;
    }
    if (librarySearchTimer) {
      clearTimeout(librarySearchTimer);
      librarySearchTimer = null;
    }
    if (liveRafId !== null) {
      cancelAnimationFrame(liveRafId);
      liveRafId = null;
    }

    abortSafe(streamAbort);
    abortSafe(overviewAbort);
    abortSafe(sessionsAbort);
    abortSafe(messagesAbort);
    abortSafe(libraryAbort);
    abortSafe(tasksAbort);
    abortSafe(modelsAbort);
    abortSafe(sideDetailAbort);
    abortSafe(modalDetailAbort);

    shellEl.removeEventListener('click', onShellClick);
    shellEl.removeEventListener('keydown', onShellKeydown);
    shellEl.removeEventListener('input', onShellInput);
    shellEl.removeEventListener('change', onShellChange);
    document.removeEventListener('click', onDocumentClick);
    window.removeEventListener('keydown', onDocumentKeydown);
    window.removeEventListener('resize', onWindowResize);
    viewportEl.removeEventListener('scroll', onViewportScroll);
    scrollBottomBtn.removeEventListener('click', onScrollBottomClick);
    composerInput.removeEventListener('input', onComposerInput);
    composerInput.removeEventListener('keydown', onComposerKeydown);
    sendBtn.removeEventListener('click', onSendBtnClick);

    unbindGenUi();
    unbindHostImageErrors();
    if (typeof drawerFallbackUnbind === 'function') {
      drawerFallbackUnbind();
      drawerFallbackUnbind = null;
    }
    if (typeof modalDetailUnbind === 'function') {
      modalDetailUnbind();
      modalDetailUnbind = null;
    }
    if (activeDrawerKind) {
      closeDrawer(true);
      activeDrawerKind = null;
      activeDrawerBodyEl = null;
    }
    closeModal(true);

    if (activeCleanupFn === cleanup) {
      activeCleanupFn = null;
    }
  };

  cleanupRef = cleanup;
  activeCleanupFn = cleanup;

  // Initial synchronous shell render
  syncTabPanes();
  renderTopbar();
  renderStream();
  renderChatSidePanel();
  syncComposerControls();
  syncTasksPolling();

  const initialDraft = String(ctx?.params?.draftText || ctx?.draftText || '').trim();
  if (initialDraft) {
    fillComposer(initialDraft);
  }

  overviewPollTimer = setInterval(() => {
    if (isStale() || document.hidden) return;
    loadOverview({ silent: true });
  }, OVERVIEW_POLL_MS);

  // Kick off async hydration without blocking cleanup return (route-switch race safety)
  if (!isStale()) {
    const initialHydrate = [
      loadSessions({ selectFirstIfNone: true }),
      loadOverview({ silent: true }),
      loadTasks({ silent: true }),
      loadAvailableModels(),
    ];
    if (activeTab === 'library') {
      initialHydrate.push(loadLibrary());
    }
    Promise.allSettled(initialHydrate).catch(() => {});
  }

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

export { hasInteractiveGenUiBlocks };
