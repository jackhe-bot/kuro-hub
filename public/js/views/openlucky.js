import { bindAnomalyPreviews } from '../anomaly-preview.js';
import {paginateElements,pageInfo,pagerHtml,bindPager} from '../pagination.js';
import { apiGet, apiPost, apiPatch, apiPut, apiDelete } from '../api.js';
import { store } from '../state.js';
import {
  esc,
  safeUrl,
  safeHttpsDomainUrl,
  fmtBytes,
  fmtDate,
  fmtRelative,
  toast,
  openDrawer,
  closeDrawer,
  openModal,
  closeModal,
  confirmAction,
  copyText,
  badgeHtml,
  emptyStateHtml,
  skeletonCardsHtml,
  renderViewLoadingStageHtml,
  ringGaugeSvg,
  bindSegmentedIndicators,
  bindPopoverMenus,
} from '../components.js';

const OL_SVG_SHIELD = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
const OL_SVG_KEY_SM = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>';
const OL_SVG_GLOBE_SM = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><line x1="2.5" y1="12" x2="21.5" y2="12"/><path d="M12 2.5a14.5 14.5 0 0 1 3.8 9.5 14.5 14.5 0 0 1-3.8 9.5 14.5 14.5 0 0 1-3.8-9.5 14.5 14.5 0 0 1 3.8-9.5z"/></svg>';
const OL_SVG_LOCK_SM = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const OL_SVG_KEY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>';
const OL_SVG_GLOBE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
const OL_SVG_LOCK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const OL_SVG_SAVE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>';
const OL_SVG_ALERT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
const OL_SVG_HOME = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>';
import { animateCountUps, staggerReveal } from '../effects.js';
import {
  OPENLUCKY_PREFILL_KEY,
  HOMEPAGE_FOCUS_KEY,
  normalizeDomainHost,
  sanitizeGatewayUpstream,
  findBestIconMatch,
  syncGatewayRouteFields,
  syncPortalIconForDomain,
  upsertPortalCardForDomain,
  removePortalCardsByDomain,
} from '../hub-linkage.js';

/* ============================================================================
 * Storage Keys & Constants
 * ============================================================================ */
const STORAGE_VIEW_KEY = 'homenet.openlucky.viewMode';
const STORAGE_GROUPBY_KEY = 'homenet.openlucky.groupBy';
const VALID_VIEW_MODES = ['sites', 'cards'];
const VALID_GROUP_BYS = ['flat', 'group', 'host'];

function loadPref(key, allowed, fallback) {
  try {
    const val = window.localStorage?.getItem(key);
    if (val && allowed.includes(val)) return val;
  } catch {}
  return fallback;
}

function savePref(key, val) {
  try {
    window.localStorage?.setItem(key, String(val));
  } catch {}
}

/* ============================================================================
 * Inline SVG Icons (Crisp 1.8px stroke, Apple HIG × Cloudflare feel)
 * ============================================================================ */
const ICONS = {
  search:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7.5"/><line x1="20" y1="20" x2="16.4" y2="16.4"/></svg>',
  plus:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  extLink:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M10 14L20 4"/><path d="M20 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4"/></svg>',
  more:
    '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>',
  refresh:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>',
  shield:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  lock:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  archive:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z"/><path d="M2 4h20v3H2z"/><line x1="10" y1="12" x2="14" y2="12"/></svg>',
  globe:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/></svg>',
  sparkles:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9L19 16z"/></svg>',
  media:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><polygon points="10 9.5 15.5 12 10 14.5 10 9.5" fill="currentColor" stroke="none"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4.6l2 2.4H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>',
  activity:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 12 7.5 12 10.5 5 14 19 17 12 21 12"/></svg>',
  cube:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><polyline points="12 12 20 7.5"/><polyline points="12 12 12 21"/><polyline points="12 12 4 7.5"/></svg>',
  link:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11.2 4.7"/><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 1 0 7.07 7.07l1.6-1.6"/></svg>',
  chevronDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
  server:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><circle cx="7.5" cy="7" r="0.9" fill="currentColor"/><circle cx="7.5" cy="17" r="0.9" fill="currentColor"/></svg>',
  grid:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="3" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8"/></svg>',
  list:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/></svg>',
  layers:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6.5" rx="2"/><rect x="3" y="13.5" width="18" height="6.5" rx="2"/></svg>',
  home:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/></svg>',
};

const AUTO_PALETTE = [
  { color: '#007AFF', bg: 'rgba(0, 122, 255, 0.13)', border: 'rgba(0, 122, 255, 0.28)' },
  { color: '#5856D6', bg: 'rgba(88, 86, 214, 0.13)', border: 'rgba(88, 86, 214, 0.28)' },
  { color: '#0EA5E9', bg: 'rgba(14, 165, 233, 0.13)', border: 'rgba(14, 165, 233, 0.28)' },
  { color: '#10B981', bg: 'rgba(16, 185, 129, 0.13)', border: 'rgba(16, 185, 129, 0.28)' },
  { color: '#F59E0B', bg: 'rgba(245, 158, 11, 0.14)', border: 'rgba(245, 158, 11, 0.30)' },
  { color: '#EC4899', bg: 'rgba(236, 72, 153, 0.13)', border: 'rgba(236, 72, 153, 0.28)' },
  { color: '#8B5CF6', bg: 'rgba(139, 92, 246, 0.13)', border: 'rgba(139, 92, 246, 0.28)' },
  { color: '#14B8A6', bg: 'rgba(20, 184, 166, 0.13)', border: 'rgba(20, 184, 166, 0.28)' },
];

/* ============================================================================
 * Domain, URL Hostname, Certificate, Security & Visual Semantics Helpers
 * ============================================================================ */
function hashString(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function getAutoStyle(seed) {
  const idx = hashString(seed) % AUTO_PALETTE.length;
  const p = AUTO_PALETTE[idx];
  const icons = [ICONS.globe, ICONS.cube, ICONS.activity, ICONS.folder, ICONS.sparkles, ICONS.shield];
  return {
    key: `auto-${idx}`,
    ...p,
    icon: icons[idx % icons.length],
  };
}

function certTone(daysLeft) {
  const d = Number(daysLeft);
  if (!Number.isFinite(d)) return 'neutral';
  if (d < 15) return 'danger';
  if (d <= 30) return 'warn';
  return 'ok';
}

function certPct(daysLeft) {
  const d = Number(daysLeft);
  if (!Number.isFinite(d)) return 0;
  return Math.max(0, Math.min(100, Math.round((d / 90) * 100)));
}

function renderRing(daysLeft, size = 52) {
  const d = Number(daysLeft);
  const pct = certPct(d);
  const tone = certTone(d);
  const label = Number.isFinite(d) ? `${d}` : '—';
  const sublabel = Number.isFinite(d) ? (size >= 64 ? '天剩余' : '天') : '';
  return ringGaugeSvg(pct, {
    size,
    stroke: size >= 64 ? 6 : 5,
    tone,
    label,
    sublabel,
  });
}

function matchesWildcard(domain, pattern) {
  const d = String(domain || '').trim().toLowerCase();
  const p = String(pattern || '').trim().toLowerCase();
  if (!d || !p) return false;
  if (d === p) return true;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1);
    const prefix = d.slice(0, -suffix.length);
    return d.endsWith(suffix) && prefix.length > 0 && !prefix.includes('.');
  }
  return false;
}

function findRecommendedCertId(domain, certs = []) {
  const d = String(domain || '').trim().toLowerCase();
  if (!d || !Array.isArray(certs)) return '';
  for (const c of certs) {
    const domains = Array.isArray(c.domains) ? c.domains : [];
    if (domains.some((p) => String(p).toLowerCase() === d)) return String(c.id);
  }
  for (const c of certs) {
    const domains = Array.isArray(c.domains) ? c.domains : [];
    if (domains.some((p) => matchesWildcard(d, p))) return String(c.id);
  }
  return '';
}

function normalizeListener(rule) {
  const raw = String(rule?.listener || rule?.listenerName || rule?.listenerId || '').toLowerCase();
  if (raw.includes('home') || raw === 'lan' || raw === 'internal') return 'home';
  return 'default';
}

function stripListenerSuffix(name) {
  return String(name || '')
    .replace(/\s*[\(\[（【]?\s*(external|ext|wan|public|default|lan|home|internal|公网|外网|内网)\s*[\)\]）】]?\s*$/i, '')
    .replace(/\s*[-–—·]\s*(external|wan|lan|home|公网|内网)\s*$/i, '')
    .trim();
}

const REDUNDANT_LISTENER_PREFIXES = new Set([
  'CN',
  'LAN',
  'HOME',
  'WAN',
  'EXT',
  'INT',
  'PUB',
  'DEF',
  'EXTERNAL',
  'INTERNAL',
  'PUBLIC',
  'DEFAULT',
  '公网',
  '外网',
  '内网',
]);

function stripRedundantDomainFromTitle(title, domain) {
  const cleanTitle = String(title || '').trim();
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!cleanTitle || !cleanDomain) return cleanTitle;
  if (cleanTitle.toLowerCase() === cleanDomain) return '';
  const escaped = cleanDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const trimmed = cleanTitle
    .replace(new RegExp(`[\\s\\(\\[（【-]*${escaped}[\\)\\]）】]*`, 'ig'), ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return trimmed || cleanTitle;
}

function parseDisplayName(rawName, fallbackDomain = '') {
  const stripped = stripListenerSuffix(rawName);
  let prefix = '';
  let title = stripped;
  if (stripped) {
    const bracketMatch = stripped.match(/^\[([A-Za-z0-9\u4e00-\u9fa5]{1,8})\]\s+(.+)$/);
    const slashMatch = !bracketMatch && stripped.match(/^([A-Za-z0-9\u4e00-\u9fa5]{2,8})\s*\/\s*(.+)$/);
    const sepMatch = !bracketMatch && !slashMatch && stripped.match(/^([A-Za-z]{2,8})\s+[|·-]\s+(.+)$/);
    const match = bracketMatch || slashMatch || sepMatch;
    if (match) {
      const candidatePrefix = match[1].trim();
      title = match[2].trim();
      if (!REDUNDANT_LISTENER_PREFIXES.has(candidatePrefix.toUpperCase())) {
        prefix = candidatePrefix;
      }
    }
    title = stripRedundantDomainFromTitle(title, fallbackDomain);
  }
  if (!title) {
    const host = String(fallbackDomain || '').split('.')[0];
    title = host ? host.charAt(0).toUpperCase() + host.slice(1) : '未命名服务';
  }
  return { prefix, title };
}

const SERVICE_GLYPHS = {
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.6-3 8.5-7 10-4-1.5-7-5.4-7-10V6l7-3z"/><path d="M9.5 12l1.8 1.8L15 10"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.5" cy="14.5" r="4"/><path d="M11.5 11.5L19 4"/><path d="M16 7l2.5 2.5"/><path d="M18 5l2 2"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/></svg>',
  code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="8 8 4 12 8 16"/><polyline points="16 8 20 12 16 16"/><line x1="14" y1="6" x2="10" y2="18"/></svg>',
  git: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 10.5c0 4-3 5.5-9.5 5.5"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="8 6 19 12 8 18 8 6" fill="currentColor" fill-opacity="0.18"/></svg>',
  drive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v6c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V6"/><path d="M4.5 12v6c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8v-6"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h9l4 4v12a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V5.5A1.5 1.5 0 0 1 6.5 4z"/><line x1="8.5" y1="11" x2="15.5" y2="11"/><line x1="8.5" y1="15" x2="13.5" y2="15"/></svg>',
  server: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4" width="17" height="6.5" rx="2"/><rect x="3.5" y="13.5" width="17" height="6.5" rx="2"/><circle cx="7.5" cy="7.25" r="0.9" fill="currentColor"/><circle cx="7.5" cy="16.75" r="0.9" fill="currentColor"/></svg>',
  spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3z"/></svg>',
};

function getServiceAvatarSpec(title, domain) {
  const hay = `${String(title || '')} ${String(domain || '')}`.toLowerCase();
  if (/adguard|dns|pihole|waf|guard/.test(hay)) {
    return { tone: 2, icon: SERVICE_GLYPHS.shield, label: '' };
  }
  if (/auth|sso|login|oauth|统一登录|authentik|oidc/.test(hay)) {
    return { tone: 1, icon: SERVICE_GLYPHS.key, label: '' };
  }
  if (/bitwarden|vault|pass|keepass|secret/.test(hay)) {
    return { tone: 0, icon: SERVICE_GLYPHS.lock, label: '' };
  }
  if (/gitlab|gitea|git\./.test(hay)) {
    return { tone: 3, icon: SERVICE_GLYPHS.git, label: '' };
  }
  if (/code-server|vscode|code\.|ide/.test(hay)) {
    return { tone: 1, icon: SERVICE_GLYPHS.code, label: '' };
  }
  if (/emby|jellyfin|plex|movie|video|media|music|navidrome|audiobook/.test(hay)) {
    return { tone: 6, icon: SERVICE_GLYPHS.play, label: '' };
  }
  if (/飞牛|fnos|fn\.|nas|alist|openlist|minio|cloud|drive|nextcloud|pan|storage|file|sync/.test(hay)) {
    return { tone: 5, icon: SERVICE_GLYPHS.drive, label: '' };
  }
  if (/blinko|memos|note|wiki|doc|book|blog|rss|read/.test(hay)) {
    return { tone: 4, icon: SERVICE_GLYPHS.note, label: '' };
  }
  if (/ai|gpt|chat|llm|claude|openwebui|dify|hermes/.test(hay)) {
    return { tone: 4, icon: SERVICE_GLYPHS.spark, label: '' };
  }
  if (/pve|proxmox|vps|dashboard|lucky|homenet|monitor|grafana|status|docker|portainer/.test(hay)) {
    return { tone: 7, icon: SERVICE_GLYPHS.server, label: '' };
  }

  let hash = 0;
  const seed = String(domain || title || 'app');
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const tone = hash % 8;
  const clean = String(title || '').replace(/^[^A-Za-z0-9\u4e00-\u9fa5]+/, '').trim();
  let label = 'SV';
  if (clean) {
    if (/^[\u4e00-\u9fa5]/.test(clean)) {
      label = clean.slice(0, 1);
    } else {
      const parts = clean.split(/[\s._-]+/).filter(Boolean);
      label = parts.length >= 2
        ? `${parts[0][0]}${parts[1][0]}`.toUpperCase()
        : clean.slice(0, 2).toUpperCase();
    }
  }
  return { tone, icon: '', label };
}

function renderFormattedDomainHtml(domain) {
  const d = String(domain || '').trim();
  if (!d) return '';
  const parts = d.split('.');
  if (parts.length >= 3) {
    const sub = parts.slice(0, parts.length - 2).join('.');
    const root = `.${parts.slice(-2).join('.')}`;
    return `<span class="ol-dom-sub">${esc(sub)}</span><span class="ol-dom-root">${esc(root)}</span>`;
  }
  return `<span class="ol-dom-sub">${esc(d)}</span>`;
}

const SUBDOMAIN_ICON_ALIASES = {
  auth: ['authentik'],
  bitwarden: ['vaultwarden', 'bitwarden'],
  code: ['vscode', 'code-server'],
  fn: ['fnos'],
  git: ['folder-gitea', 'gitea'],
  kuro: ['kuro-hub', 'homenet-hub'],
  homenet: ['kuro-hub', 'homenet-hub'],
  istore: ['istoreos'],
  lucky: ['lucky', 'openlucky'],
  monitor: ['vps-monitor'],
  pt: ['pt-accelerator', 'cloudflare'],
  qb: ['qbittorrent'],
  router: ['asus', 'asus-路由器'],
  adguard: ['adguardhome', 'adguard'],
};

const iconIndex = {
  byGatewayHost: new Map(),
  byHost: new Map(),
  bySlug: new Map(),
  byName: new Map(),
};

function updateIconIndex(portalRes, iconhubRes, gatewayRes = null) {
  iconIndex.byGatewayHost.clear();
  iconIndex.byHost.clear();
  iconIndex.bySlug.clear();
  iconIndex.byName.clear();

  // Tier 0: Gateway routes /api/gateway/routes explicit icon
  const gwRoutes = Array.isArray(gatewayRes?.routes) ? gatewayRes.routes : [];
  for (const rt of gwRoutes) {
    const host = normalizeDomainHost(rt?.domain);
    const iconUrl = safeUrl(rt?.icon, { allowRelative: true });
    if (host && iconUrl) {
      iconIndex.byGatewayHost.set(host, iconUrl);
    }
  }

  // Tier 1: Homepage /api/portal (authoritative domain -> icon mapping; prefer root-path service when host repeats)
  const services = Array.isArray(portalRes?.services) ? portalRes.services : [];
  const hostPriority = new Map();
  for (const svc of services) {
    const iconUrl = safeUrl(svc?.icon, { allowRelative: true });
    if (!iconUrl) continue;
    let host = '';
    let pathLen = 999;
    try {
      const u = new URL(svc.href);
      host = u.hostname.toLowerCase();
      pathLen = (u.pathname === '/' || !u.pathname) && !u.search && !u.hash ? 0 : u.pathname.length + 1;
    } catch {
      continue;
    }
    if (!host) continue;
    const prevPrio = hostPriority.has(host) ? hostPriority.get(host) : Infinity;
    if (pathLen < prevPrio) {
      hostPriority.set(host, pathLen);
      iconIndex.byHost.set(host, iconUrl);
    }
  }

  // Tier 2: IconHub /api/iconhub/icons (151+ real icons + built-in aliases)
  const icons = Array.isArray(iconhubRes?.icons) ? iconhubRes.icons : [];
  for (const ic of icons) {
    const iconUrl = safeUrl(ic?.url, { allowRelative: true });
    if (!iconUrl) continue;
    const slug = String(ic.slug || '').trim().toLowerCase();
    const name = String(ic.name || '').trim().toLowerCase();
    if (slug && !iconIndex.bySlug.has(slug)) iconIndex.bySlug.set(slug, iconUrl);
    if (name && !iconIndex.byName.has(name)) iconIndex.byName.set(name, iconUrl);
  }
}

function resolveServiceIconUrl(title, domain) {
  const host = String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0];

  // Tier 0: Explicit Gateway Route icon
  if (host && iconIndex.byGatewayHost.has(host)) {
    return iconIndex.byGatewayHost.get(host);
  }

  // Tier 1: Exact Homepage host match
  if (host && iconIndex.byHost.has(host)) {
    return iconIndex.byHost.get(host);
  }

  // Tier 2: IconHub slug / alias / name match
  const candidates = [];
  if (host) {
    const parts = host.split('.').filter(Boolean);
    const sub = parts[0] || '';
    if (sub) {
      candidates.push(sub);
      if (SUBDOMAIN_ICON_ALIASES[sub]) candidates.push(...SUBDOMAIN_ICON_ALIASES[sub]);
    }
    if (parts.length >= 3 && parts[1]) {
      candidates.push(parts[1]);
    }
  }
  const cleanTitle = String(title || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:cn|home|内网|外网)\s*[/\-·]\s*/i, '')
    .trim();
  if (cleanTitle) {
    candidates.push(cleanTitle);
    const firstWord = cleanTitle.split(/[\s/·-]+/)[0];
    if (firstWord) {
      candidates.push(firstWord);
      if (SUBDOMAIN_ICON_ALIASES[firstWord]) candidates.push(...SUBDOMAIN_ICON_ALIASES[firstWord]);
    }
  }

  for (const key of candidates) {
    if (!key) continue;
    if (iconIndex.bySlug.has(key)) return iconIndex.bySlug.get(key);
    if (iconIndex.byName.has(key)) return iconIndex.byName.get(key);
  }
  return '';
}

function renderServiceIdentityHtml({
  title,
  rawName = '',
  prefix = '',
  domain = '',
  dotTone = 'ok',
  dotAttr = 'data-row-dot',
  soloTagHtml = '',
  extTitle = '',
  showDomain = true,
  portalSvc = null,
  portalGroupName = '',
  allowIconPick = true,
  allowIconImg = allowIconPick,
}) {
  const av = getServiceAvatarSpec(title, domain);
  const iconUrl = allowIconImg ? resolveServiceIconUrl(title, domain) : '';
  const fallbackMarkup = av.icon
    ? `<span class="ol-svc-glyph">${av.icon}</span>`
    : `<span class="ol-svc-mono">${esc(av.label)}</span>`;
  const href = safeHttpsDomainUrl(domain);
  const copyVal = href || `https://${domain}`;
  const canPick = Boolean(allowIconPick && domain && !domain.includes('*'));
  const avatarInner = `
    <span class="ol-svc-avatar-clip" style="width:22px;height:22px;max-width:100%;max-height:100%;overflow:hidden;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;pointer-events:none;">
      ${
        iconUrl
          ? `<img class="ol-svc-img" src="${esc(iconUrl)}" alt="" loading="lazy" data-ol-avatar-img="1" style="width:100%;height:100%;max-width:22px;max-height:22px;object-fit:contain;" /><span class="ol-svc-fallback" hidden>${fallbackMarkup}</span>`
          : fallbackMarkup
      }
    </span>
    <span class="pulse-dot ${esc(dotTone)}" ${dotAttr}></span>
  `;
  const homeIconSvg =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5"/><path d="M5.5 9.5V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.5"/></svg>';
  const isPinnedHome = portalSvc ? portalSvc.pinned !== false : false;
  const portalBadgeHtml = portalSvc
    ? `<button type="button" class="ol-portal-badge${isPinnedHome ? ' is-pinned' : ''}" data-jump-homepage-svc="${esc(portalSvc.id)}" data-jump-homepage-domain="${esc(domain)}" title="${isPinnedHome ? '已在首页展示' : '已收录至 Homepage（未置顶首页）'} · 分组「${esc(portalGroupName || '默认分组')}」，点击跳转定位" aria-label="${isPinnedHome ? '已在首页展示' : '已收录至 Homepage'}">${homeIconSvg}</button>`
    : '';

  return `
    <div class="ol-cell-service">
      ${
        canPick
          ? `<button type="button" class="ol-svc-avatar ol-svc-avatar-btn ${iconUrl ? 'ol-svc-avatar-has-img ' : ''}ol-svc-tone-${av.tone}" data-pick-domain-icon="${esc(domain)}" title="点击更换 IconHub 图标" aria-label="更换 ${esc(title)} 图标">${avatarInner}</button>`
          : `<div class="ol-svc-avatar ${iconUrl ? 'ol-svc-avatar-has-img ' : ''}ol-svc-tone-${av.tone}" aria-hidden="true">${avatarInner}</div>`
      }
      <div class="ol-service-lines">
        <div class="ol-service-name-row">
          ${prefix ? `<span class="ol-prefix-tag">${esc(prefix)}</span>` : ''}
          <span class="ol-service-name truncate" title="${esc(rawName || title)}">${esc(title)}</span>
          ${portalBadgeHtml}
          ${soloTagHtml}
        </div>
        ${showDomain ? `        <div class="ol-domain-row">
          <button type="button" class="ol-domain-copy truncate" data-copy-url="${esc(copyVal)}"
            title="点击复制 https://${esc(domain)}">${renderFormattedDomainHtml(domain)}</button>
          ${
            href
              ? `<a class="ol-domain-ext" href="${esc(href)}" target="_blank" rel="noopener noreferrer"
                  title="${esc(extTitle || `在新标签页打开 https://${domain}`)}">${ICONS.extLink}</a>`
              : ''
          }
        </div>` : ''}
      </div>
    </div>
  `;
}

function cleanServiceTitle(pair) {
  const raw = pair?.defaultRule?.name || pair?.homeRule?.name || pair?.domain || '未命名服务';
  const cleaned = stripListenerSuffix(raw);
  if (cleaned) return cleaned;
  const host = String(pair?.domain || '').split('.')[0];
  return host ? host.charAt(0).toUpperCase() + host.slice(1) : '未命名服务';
}

function parseTargetUrl(target) {
  const raw = String(target || '').trim();
  if (!raw) return null;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    const u = new URL(withScheme);
    const hostname = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const hostDisplay = u.hostname.includes(':') && !u.hostname.startsWith('[') ? `[${u.hostname}]` : u.hostname;
    const hostPort = u.port ? `${hostDisplay}:${u.port}` : hostDisplay;
    const pathname = u.pathname && u.pathname !== '/' ? u.pathname : '';
    return {
      raw,
      isHttps: u.protocol.toLowerCase() === 'https:',
      hostname,
      port: u.port || '',
      hostPort,
      pathname,
      compact: `${hostPort}${pathname}`,
    };
  } catch {
    const noProto = raw.replace(/^https?:\/\//i, '');
    const hostPart = noProto.split(/[/:?#]/)[0].toLowerCase();
    return {
      raw,
      isHttps: /^https:\/\//i.test(raw),
      hostname: hostPart || '',
      port: '',
      hostPort: noProto,
      pathname: '',
      compact: noProto,
    };
  }
}

function normalizeTargetCompare(target) {
  return String(target || '').trim().toLowerCase().replace(/\/+$/, '');
}

function shortTarget(target) {
  const p = parseTargetUrl(target);
  return p ? p.compact : '—';
}

function extractTargetHost(target) {
  const p = parseTargetUrl(target);
  return p?.hostname || '__unassigned_host__';
}

function compareHostKeys(a, b) {
  if (a === b) return 0;
  if (a === '__unassigned_host__') return 1;
  if (b === '__unassigned_host__') return -1;
  const ipv4Re = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const ma = String(a).match(ipv4Re);
  const mb = String(b).match(ipv4Re);
  if (ma && mb) {
    for (let i = 1; i <= 4; i++) {
      const diff = Number(ma[i]) - Number(mb[i]);
      if (diff !== 0) return diff;
    }
    return 0;
  }
  if (ma && !mb) return -1;
  if (!ma && mb) return 1;
  return String(a).localeCompare(String(b));
}

function compareTargetUrls(a, b) {
  const pa = parseTargetUrl(a);
  const pb = parseTargetUrl(b);
  if (!pa && !pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  const hostCmp = compareHostKeys(pa.hostname, pb.hostname);
  if (hostCmp !== 0) return hostCmp;
  const portDiff = (Number(pa.port) || 0) - (Number(pb.port) || 0);
  if (portDiff !== 0) return portDiff;
  return pa.compact.localeCompare(pb.compact);
}

function shortCertLabel(certName) {
  const s = String(certName || '').trim();
  if (!s) return '';
  return s.replace(/\s*\(wildcard\)\s*/i, '').trim();
}

function getEffectiveUpstream(rule) {
  if (!rule) return '';
  if (rule.viaWaf && rule.wafRealUpstream) return String(rule.wafRealUpstream);
  return String(rule.target || '');
}

function formatWafModeMeta(waf) {
  const status = String(waf?.status || 'unconfigured').toLowerCase();
  const mode = String(waf?.mode || '').toLowerCase();
  const rawWafMode = String(waf?.wafMode || '').toLowerCase();

  const isErr = status === 'error';
  const isUnconfigured = status === 'unconfigured' || mode === 'unconfigured';
  const isDemo = !isErr && (mode === 'demo' || status === 'demo');

  let modeLabel = '运行中';
  let shortMode = 'Active';
  if (rawWafMode === 'blocking') {
    modeLabel = 'Blocking 拦截模式';
    shortMode = 'Blocking';
  } else if (rawWafMode === 'detection') {
    modeLabel = 'Detection 仅检测';
    shortMode = 'Detection';
  } else if (isDemo) {
    modeLabel = 'Demo 演示模式';
    shortMode = 'Demo';
  } else if (isUnconfigured) {
    modeLabel = '未配置 WAF';
    shortMode = '未配置';
  } else if (isErr) {
    modeLabel = 'WAF 连接异常';
    shortMode = '异常';
  }

  const tone = isErr
    ? 'danger'
    : isUnconfigured
      ? 'neutral'
      : isDemo
        ? 'warn'
        : rawWafMode === 'detection'
          ? 'info'
          : 'ok';

  const statusBadge = isErr
    ? '异常'
    : isUnconfigured
      ? '未配置'
      : isDemo
        ? `DEMO · ${shortMode}`
        : shortMode;

  return { modeLabel, shortMode, statusBadge, tone, isErr, isDemo, isUnconfigured };
}

function getRuleSecurity(rule) {
  if (!rule) return { sanitize: false, viaWaf: false, waf: false, sso: false, any: false };
  const opts = rule.options && typeof rule.options === 'object' ? rule.options : {};
  const sanitize = Boolean(rule.sanitizeLanAuthHeader);
  const viaWaf = Boolean(rule.viaWaf);
  const waf = viaWaf || Boolean(opts.waf || opts.waf_enabled || opts.coraza || rule.waf);
  const sso = Boolean(opts.sso || opts.sso_enabled || opts.forward_auth || opts.oidc || rule.sso);
  return { sanitize, viaWaf, waf, sso, any: sanitize || waf || sso };
}

function isPairProtected(pair) {
  return getRuleSecurity(pair?.defaultRule).any || getRuleSecurity(pair?.homeRule).any;
}

function getGroupStyle(groupName, fallbackSeed = '') {
  const s = String(groupName || '').toLowerCase();
  if (/(基础|网络|core|network|gateway|proxy|infra|dns|edge)/.test(s)) {
    return {
      key: 'core',
      color: '#06B6D4',
      bg: 'rgba(6, 182, 212, 0.14)',
      border: 'rgba(6, 182, 212, 0.30)',
      icon: ICONS.globe,
    };
  }
  if (/(ai|智能|llm|gpt|model|agent|bot|chat)/.test(s)) {
    return {
      key: 'ai',
      color: '#A855F7',
      bg: 'rgba(168, 85, 247, 0.14)',
      border: 'rgba(168, 85, 247, 0.30)',
      icon: ICONS.sparkles,
    };
  }
  if (/(媒体|影音|media|video|music|photo|jellyfin|emby|plex|tv|stream)/.test(s)) {
    return {
      key: 'media',
      color: '#F43F5E',
      bg: 'rgba(244, 63, 94, 0.14)',
      border: 'rgba(244, 63, 94, 0.30)',
      icon: ICONS.media,
    };
  }
  if (/(文件|网盘|存储|file|nas|drive|storage|vault|cloud|sync|disk)/.test(s)) {
    return {
      key: 'files',
      color: '#3B82F6',
      bg: 'rgba(59, 130, 246, 0.14)',
      border: 'rgba(59, 130, 246, 0.30)',
      icon: ICONS.folder,
    };
  }
  if (/(运维|监控|开发|ops|devops|monitor|metric|grafana|git|ci|panel|admin)/.test(s)) {
    return {
      key: 'ops',
      color: '#10B981',
      bg: 'rgba(16, 185, 129, 0.14)',
      border: 'rgba(16, 185, 129, 0.30)',
      icon: ICONS.activity,
    };
  }
  const isNeutralLabel = !s || s === 'default' || s === '默认分组' || s === '未分组';
  if (fallbackSeed) {
    return getAutoStyle(fallbackSeed);
  }
  if (!isNeutralLabel) {
    return getAutoStyle(groupName);
  }
  return {
    key: 'other',
    color: '#94A3B8',
    bg: 'rgba(148, 163, 184, 0.14)',
    border: 'rgba(148, 163, 184, 0.28)',
    icon: ICONS.cube,
  };
}

function formatBackupToast(actionMsg, backupFile) {
  return backupFile ? `${actionMsg}（快照：${backupFile}）` : actionMsg;
}

function formatBackupReason(reason) {
  const r = String(reason || '').toLowerCase();
  if (r === 'manual') return { label: '手动备份', tone: 'accent' };
  if (r.startsWith('create-web')) return { label: '新增路由前', tone: 'ok' };
  if (r.startsWith('update-web')) return { label: '更新路由前', tone: 'info' };
  if (r.startsWith('delete-web')) return { label: '删除路由前', tone: 'danger' };
  if (r.startsWith('renew-cert')) return { label: '证书续签前', tone: 'warn' };
  if (r.startsWith('update-cert')) return { label: '更新证书前', tone: 'accent' };
  return { label: reason || '写前自动备份', tone: 'neutral' };
}

function flashCopyFeedback(btnEl) {
  if (!btnEl) return;
  if (btnEl._copyResetTimer) clearTimeout(btnEl._copyResetTimer);
  if (!btnEl.dataset.origHtml) btnEl.dataset.origHtml = btnEl.innerHTML;
  btnEl.classList.add('text-ok');
  btnEl.innerHTML = ICONS.check;
  btnEl._copyResetTimer = setTimeout(() => {
    btnEl.classList.remove('text-ok');
    if (btnEl.dataset.origHtml) btnEl.innerHTML = btnEl.dataset.origHtml;
    btnEl._copyResetTimer = null;
  }, 1400);
}

function normalizeOptsForDiff(opts = {}) {
  return {
    http2: opts.http2 !== false,
    http3: Boolean(opts.http3),
    upstreamProtocol: String(opts.upstreamProtocol || opts.upstream_version || 'auto'),
    connectTimeoutSec: Number(opts.connectTimeoutSec ?? opts.connect_timeout ?? 15),
    responseTimeoutSec: Number(opts.responseTimeoutSec ?? opts.response_timeout ?? 60),
    waf: Boolean(opts.waf || opts.waf_enabled),
    sso: Boolean(opts.sso || opts.sso_enabled),
  };
}

function isRuleChanged(existing, next) {
  if (!existing) return true;
  if (String(existing.domain || '').toLowerCase() !== String(next.domain || '').toLowerCase()) return true;
  if (String(existing.name || '') !== String(next.name || '')) return true;
  if (String(existing.target || '') !== String(next.target || '')) return true;
  if (String(existing.groupId || '') !== String(next.groupId || '')) return true;
  if (String(existing.certificateId || '') !== String(next.certificateId || '')) return true;
  if (Boolean(existing.enabled) !== Boolean(next.enabled)) return true;
  if (Boolean(existing.httpsRedirect) !== Boolean(next.httpsRedirect)) return true;
  if (Boolean(existing.preserveHost) !== Boolean(next.preserveHost)) return true;
  if (Boolean(existing.sanitizeLanAuthHeader) !== Boolean(next.sanitizeLanAuthHeader)) return true;
  const a = normalizeOptsForDiff(existing.options || {});
  const b = normalizeOptsForDiff(next.options || {});
  return JSON.stringify(a) !== JSON.stringify(b);
}

/* ============================================================================
 * Main View Entry
 * ============================================================================ */
export async function renderView(containerEl, ctx = {}) {
  const pageMemory={};
  let destroyed = false;
  let searchDebounceTimer = null;
  let isComposing = false;
  let segCleanup = null;
  const togglingRuleIds = new Set();
  const togglingAccessDomains = new Set();
  let anomalyPreviewCleanup = null;
  const togglingWafRuleIds = new Set();
  const togglingCertIds = new Set();

  function isPluginEnabled(pluginId) {
    const enabledIds = ctx?.getPluginsBootstrap?.()?.enabledPluginIds;
    if (!Array.isArray(enabledIds)) return true;
    return enabledIds.includes(pluginId);
  }

  const state = {
    activeTab: ['rules', 'waf', 'certs', 'ddns'].includes(ctx?.tab) ? ctx.tab : 'rules',
    viewMode: loadPref(STORAGE_VIEW_KEY, VALID_VIEW_MODES, 'sites'),
    groupBy: loadPref(STORAGE_GROUPBY_KEY, VALID_GROUP_BYS, 'flat'),
    sortKey: 'domain', // domain | target | status | certDays
    sortDir: 'asc', // asc | desc
    data: null,
    search: '',
    groupFilter: 'all', // all | <groupId> | __ungrouped__
    scenarioFilter: 'all', // all | enabled | disabled | protected | single-side | split
    certFilter: '',
    highlightCertId: '',
    selectedRuleIds: new Set(),
    collapsedTables: new Set(), // 'default' | 'home'
    collapsedSections: new Set(), // `${scope}:${bucketKey}`
    batchBusy: false,
    batchProgress: '',
    renewingCertIds: new Set(),
    certPolicySaving: false,
    certChecking: false,
    lastAutoRenewResult: null,
    backingUp: false,
    loading: true,
    error: null,
    shellMounted: false,
    didInitialAnimate: false,
    gatewayByDomain: new Map(),
    gatewayMeta: {
      gatewayUpstreamUrl: '',
      cookieDomain: '',
      lanAutologinUrl: '',
      lanAutologinConfigured: false,
    },
    portalData: { revision: 0, groups: [], services: [] },
    portalByDomain: new Map(),
    portalGroupNameById: new Map(),
    iconhubIcons: [],
  };

  containerEl.innerHTML = renderViewLoadingStageHtml({
    title: '正在加载反代与站点',
    subtitle: '读取规则配置与证书状态…',
    layout: 'cards',
    tone: 'teal',
    compact: true,
  });

  /* --------------------------------------------------------------------------
   * Data Derivations
   * -------------------------------------------------------------------------- */
  function getSortedGroups() {
    const groups = Array.isArray(state.data?.groups) ? state.data.groups : [];
    return [...groups].sort((a, b) => (a.position || 0) - (b.position || 0));
  }

  function getGroupMap() {
    return new Map(getSortedGroups().map((g) => [String(g.id), g.name]));
  }

  function getCertMap() {
    const certs = Array.isArray(state.data?.certificates) ? state.data.certificates : [];
    return new Map(certs.map((c) => [String(c.id), c]));
  }

  function getWebRules() {
    return Array.isArray(state.data?.webRules) ? state.data.webRules : [];
  }

  function getWafData() {
    return state.data?.waf && typeof state.data.waf === 'object' ? state.data.waf : {};
  }

  function getCertPolicy() {
    const raw = state.data?.certPolicy && typeof state.data.certPolicy === 'object' ? state.data.certPolicy : {};
    const days = Number(raw.certRenewBeforeDays);
    return {
      certAutoRenewEnabled: raw.certAutoRenewEnabled !== false,
      certRenewBeforeDays: Number.isFinite(days) ? Math.min(60, Math.max(3, Math.round(days))) : 15,
    };
  }

  function resolveRuleGroup(rule, groupMap) {
    const rawGid = String(rule?.groupId || rule?.group_id || '');
    if (rawGid && groupMap.has(rawGid)) {
      return { id: rawGid, name: groupMap.get(rawGid), ungrouped: false };
    }
    return { id: '__ungrouped__', name: '未分组', ungrouped: true };
  }

  function computePairedDomains() {
    const rules = getWebRules();
    const certMap = getCertMap();
    const groupMap = getGroupMap();
    const map = new Map();

    for (const r of rules) {
      const domain = String(r.domain || r.host || r.name || 'unknown').trim().toLowerCase();
      if (!map.has(domain)) {
        const grp = resolveRuleGroup(r, groupMap);
        const cert = certMap.get(String(r.certificateId || r.certificate_id || ''));
        map.set(domain, {
          domain,
          groupId: grp.ungrouped ? '' : grp.id,
          groupName: grp.name,
          ungrouped: grp.ungrouped,
          defaultRule: null,
          homeRule: null,
          allEnabled: true,
          certificateId: r.certificateId || r.certificate_id || '',
          certName: cert?.name || '',
          certDaysLeft: cert?.daysLeft ?? null,
        });
      }
      const entry = map.get(domain);
      const lst = normalizeListener(r);
      if (lst === 'home') entry.homeRule = r;
      else entry.defaultRule = r;
      if (!r.enabled) entry.allEnabled = false;
      const cid = r.certificateId || r.certificate_id || '';
      if (!entry.certificateId && cid) {
        const cert = certMap.get(String(cid));
        entry.certificateId = cid;
        entry.certName = cert?.name || '';
        entry.certDaysLeft = cert?.daysLeft ?? null;
      }
      if (entry.ungrouped) {
        const grp = resolveRuleGroup(r, groupMap);
        if (!grp.ungrouped) {
          entry.groupId = grp.id;
          entry.groupName = grp.name;
          entry.ungrouped = false;
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => a.domain.localeCompare(b.domain));
  }

  function getPairMap(pairs) {
    return new Map(pairs.map((p) => [p.domain, p]));
  }

  function computeMetrics(pairs) {
    const d = state.data || {};
    const certs = Array.isArray(d.certificates) ? d.certificates : [];
    const backups = Array.isArray(d.backups) ? d.backups : [];
    const rules = getWebRules();
    const waf = getWafData();
    const wafRoutes = Array.isArray(waf.routes) ? waf.routes : [];

    let dualCount = 0;
    let lanOnlyCount = 0;
    let wanOnlyCount = 0;
    let splitPairsCount = 0;
    let disabledRulesCount = 0;
    let enabledRulesCount = 0;
    let protectedRulesCount = 0;
    let singleSideRulesCount = 0;
    let splitRulesCount = 0;

    let wanTotal = 0;
    let wanEnabled = 0;
    let lanTotal = 0;
    let lanEnabled = 0;
    let wanProtected = 0;
    let sanitizeCount = 0;
    let wafCount = 0;
    let wafWanCount = 0;
    let wafLanCount = 0;
    let ssoCount = 0;

    const pairMap = getPairMap(pairs);

    for (const p of pairs) {
      const hasDef = Boolean(p.defaultRule);
      const hasHome = Boolean(p.homeRule);
      if (hasDef && hasHome) {
        dualCount += 1;
        if (
          normalizeTargetCompare(getEffectiveUpstream(p.defaultRule)) !==
          normalizeTargetCompare(getEffectiveUpstream(p.homeRule))
        ) {
          splitPairsCount += 1;
        }
      } else if (hasHome) {
        lanOnlyCount += 1;
      } else if (hasDef) {
        wanOnlyCount += 1;
      }
    }

    for (const r of rules) {
      const lst = normalizeListener(r);
      const dom = String(r.domain || r.host || r.name || '').trim().toLowerCase();
      const pair = pairMap.get(dom);
      const isDual = Boolean(pair?.defaultRule && pair?.homeRule);
      const isSplit =
        isDual &&
        normalizeTargetCompare(getEffectiveUpstream(pair.defaultRule)) !==
          normalizeTargetCompare(getEffectiveUpstream(pair.homeRule));

      if (r.enabled) enabledRulesCount += 1;
      else disabledRulesCount += 1;

      if (!isDual) singleSideRulesCount += 1;
      if (isSplit) splitRulesCount += 1;

      const sec = getRuleSecurity(r);
      if (sec.any) protectedRulesCount += 1;
      if (sec.viaWaf) {
        wafCount += 1;
        if (lst === 'home') wafLanCount += 1;
        else wafWanCount += 1;
      }

      if (lst === 'home') {
        lanTotal += 1;
        if (r.enabled) lanEnabled += 1;
      } else {
        wanTotal += 1;
        if (r.enabled) wanEnabled += 1;
        if (sec.any) wanProtected += 1;
        if (sec.sanitize) sanitizeCount += 1;
        if (sec.sso) ssoCount += 1;
      }
    }

    const reportedWafCount = Number(waf.protectedCount);
    const wafProtectedCount =
      Number.isFinite(reportedWafCount) && reportedWafCount >= 0
        ? reportedWafCount
        : Math.max(wafRoutes.length, wafCount);

    const daysNums = certs.map((c) => Number(c.daysLeft)).filter((v) => Number.isFinite(v));
    const minDays = daysNums.length ? Math.min(...daysNums) : null;
    const expiringSoon = certs.filter((c) => Number.isFinite(Number(c.daysLeft)) && Number(c.daysLeft) <= 14).length;

    return {
      servicesTotal: pairs.length,
      rulesTotal: pairs.length,
      wanTotal,
      wanEnabled,
      lanTotal,
      lanEnabled,
      dualCount,
      lanOnlyCount,
      wanOnlyCount,
      splitPairsCount,
      enabledRulesCount: pairs.filter(p => p.defaultRule?.enabled || p.homeRule?.enabled).length,
      disabledRulesCount: pairs.filter(p => !p.defaultRule?.enabled && !p.homeRule?.enabled).length,
      protectedRulesCount: pairs.filter(isPairProtected).length,
      singleSideRulesCount: pairs.filter(p => !p.defaultRule || !p.homeRule).length,
      splitRulesCount: splitPairsCount,
      wanProtected,
      sanitizeCount,
      wafCount,
      wafWanCount,
      wafLanCount,
      wafProtectedCount,
      ssoCount,
      certsTotal: certs.length,
      minDays,
      expiringSoon,
      backupsCount: backups.length,
      latestBackup: backups[0] || null,
    };
  }

  function ruleMatchesFilters(rule, pairMap, groupMap, certMap) {
    const grp = resolveRuleGroup(rule, groupMap);
    if (state.groupFilter !== 'all') {
      if (state.groupFilter === '__ungrouped__' && !grp.ungrouped) return false;
      if (state.groupFilter !== '__ungrouped__' && grp.id !== String(state.groupFilter)) return false;
    }

    const cid = String(rule.certificateId || rule.certificate_id || '');
    if (state.certFilter && cid !== String(state.certFilter)) return false;

    const dom = String(rule.domain || rule.host || rule.name || '').trim().toLowerCase();
    const pair = pairMap.get(dom);
    const isDual = Boolean(pair?.defaultRule && pair?.homeRule);
    const isSplit =
      isDual &&
      normalizeTargetCompare(getEffectiveUpstream(pair.defaultRule)) !==
        normalizeTargetCompare(getEffectiveUpstream(pair.homeRule));
    const sec = getRuleSecurity(rule);

    if (state.scenarioFilter === 'enabled' && !rule.enabled) return false;
    if (state.scenarioFilter === 'disabled' && rule.enabled) return false;
    if (state.scenarioFilter === 'protected' && !sec.any) return false;
    if (state.scenarioFilter === 'single-side' && isDual) return false;
    if (state.scenarioFilter === 'split' && !isSplit) return false;

    const q = state.search.trim().toLowerCase();
    if (!q) return true;

    const cert = certMap.get(cid);
    const lst = normalizeListener(rule);
    const hay = [
      rule.name,
      dom,
      rule.target,
      rule.wafRealUpstream,
      grp.name,
      cert?.name,
      lst === 'home' ? 'home lan 内网' : 'default wan 公网',
      sec.waf ? 'waf 防护' : '',
      sec.sso ? 'sso' : '',
      sec.sanitize ? '防伪造鉴权 sanitize' : '',
      isSplit ? '分流 异于公网 split' : '',
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  }

  function filterRulesByListener(side) {
    const rules = getWebRules();
    const pairs = computePairedDomains();
    const pairMap = getPairMap(pairs);
    const groupMap = getGroupMap();
    const certMap = getCertMap();
    return rules.filter((r) => normalizeListener(r) === side && ruleMatchesFilters(r, pairMap, groupMap, certMap));
  }

  function filterPairs(pairs) {
    const q = state.search.trim().toLowerCase();
    const groupMap = getGroupMap();
    return pairs.filter((p) => {
      if (state.groupFilter !== 'all') {
        const isUngrouped = p.ungrouped || !p.groupId || !groupMap.has(String(p.groupId));
        if (state.groupFilter === '__ungrouped__' && !isUngrouped) return false;
        if (state.groupFilter !== '__ungrouped__' && String(p.groupId || '') !== String(state.groupFilter)) {
          return false;
        }
      }
      if (state.certFilter && String(p.certificateId || '') !== String(state.certFilter)) {
        return false;
      }

      const hasDef = Boolean(p.defaultRule);
      const hasHome = Boolean(p.homeRule);
      const anyEnabled = Boolean(p.defaultRule?.enabled || p.homeRule?.enabled);
      const anyDisabled = (p.defaultRule && !p.defaultRule.enabled) || (p.homeRule && !p.homeRule.enabled);
      const isDual = hasDef && hasHome;
      const isSplit =
        isDual &&
        normalizeTargetCompare(getEffectiveUpstream(p.defaultRule)) !==
          normalizeTargetCompare(getEffectiveUpstream(p.homeRule));

      const gw = state.gatewayByDomain.get(p.domain);
      const isGwProtected = Boolean(gw && gw.authMode === 'gateway' && gw.enabled);
      if (state.scenarioFilter === 'enabled' && !anyEnabled) return false;
      if (state.scenarioFilter === 'disabled' && !anyDisabled) return false;
      if (state.scenarioFilter === 'protected' && !isPairProtected(p) && !isGwProtected) return false;
      if (state.scenarioFilter === 'single-side' && isDual) return false;
      if (state.scenarioFilter === 'split' && !isSplit) return false;

      if (!q) return true;
      const defSec = getRuleSecurity(p.defaultRule);
      const homeSec = getRuleSecurity(p.homeRule);
      const hay = [
        cleanServiceTitle(p),
        p.domain,
        p.groupName,
        p.certName,
        p.defaultRule?.name,
        p.defaultRule?.target,
        p.defaultRule?.wafRealUpstream,
        p.homeRule?.name,
        p.homeRule?.target,
        p.homeRule?.wafRealUpstream,
        gw?.upstreamUrl,
        isGwProtected ? '面板登录代理 gateway 登录代理' : '',
        isPluginEnabled('portal') && state.portalByDomain.has(p.domain) ? '已上首页 homepage' : '',
        defSec.waf || homeSec.waf ? 'waf 防护' : '',
        defSec.sso || gw?.authMode === 'oidc' ? 'sso oidc' : '',
        defSec.sanitize ? '防伪造鉴权 sanitize' : '',
        isSplit ? '分流 split' : '',
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function sortRuleList(rules, certMap) {
    const dir = state.sortDir === 'desc' ? -1 : 1;
    return [...rules].sort((a, b) => {
      if (state.sortKey === 'target') {
        const cmp = compareTargetUrls(getEffectiveUpstream(a), getEffectiveUpstream(b));
        if (cmp !== 0) return cmp * dir;
      } else if (state.sortKey === 'status') {
        const sa = a.enabled ? 1 : 0;
        const sb = b.enabled ? 1 : 0;
        if (sa !== sb) return (sa - sb) * dir;
      } else if (state.sortKey === 'certDays') {
        const ca = certMap.get(String(a.certificateId || a.certificate_id || ''));
        const cb = certMap.get(String(b.certificateId || b.certificate_id || ''));
        const da = Number.isFinite(Number(ca?.daysLeft)) ? Number(ca.daysLeft) : null;
        const db = Number.isFinite(Number(cb?.daysLeft)) ? Number(cb.daysLeft) : null;
        if (da === null && db !== null) return 1;
        if (da !== null && db === null) return -1;
        if (da !== null && db !== null && da !== db) return (da - db) * dir;
      }
      return String(a.domain || '').localeCompare(String(b.domain || '')) * (state.sortKey === 'domain' ? dir : 1);
    });
  }

  function sortPairList(pairs) {
    const dir = state.sortDir === 'desc' ? -1 : 1;
    return [...pairs].sort((a, b) => {
      if (state.sortKey === 'target') {
        const cmp = compareTargetUrls(
          getEffectiveUpstream(a.defaultRule) || getEffectiveUpstream(a.homeRule),
          getEffectiveUpstream(b.defaultRule) || getEffectiveUpstream(b.homeRule)
        );
        if (cmp !== 0) return cmp * dir;
      } else if (state.sortKey === 'status') {
        const rank = (p) => {
          const present = [p.defaultRule, p.homeRule].filter(Boolean);
          const on = present.filter((r) => r.enabled).length;
          return on === 0 ? 0 : on < present.length ? 1 : 2;
        };
        const diff = rank(a) - rank(b);
        if (diff !== 0) return diff * dir;
      } else if (state.sortKey === 'certDays') {
        const da = Number.isFinite(Number(a.certDaysLeft)) ? Number(a.certDaysLeft) : null;
        const db = Number.isFinite(Number(b.certDaysLeft)) ? Number(b.certDaysLeft) : null;
        if (da === null && db !== null) return 1;
        if (da !== null && db === null) return -1;
        if (da !== null && db !== null && da !== db) return (da - db) * dir;
      }
      return String(a.domain || '').localeCompare(String(b.domain || '')) * (state.sortKey === 'domain' ? dir : 1);
    });
  }

  function bucketRules(rules, mode, certMap) {
    const sorted = sortRuleList(rules, certMap);
    const groupMap = getGroupMap();
    const sortedGroups = getSortedGroups();

    if (mode === 'group') {
      const buckets = new Map();
      for (const g of sortedGroups) {
        const st = getGroupStyle(g.name);
        buckets.set(String(g.id), {
          key: String(g.id),
          label: g.name,
          color: st.color,
          isHost: false,
          items: [],
        });
      }
      const ungroupedItems = [];
      for (const r of sorted) {
        const grp = resolveRuleGroup(r, groupMap);
        if (!grp.ungrouped && buckets.has(grp.id)) {
          buckets.get(grp.id).items.push(r);
        } else {
          ungroupedItems.push(r);
        }
      }
      const result = Array.from(buckets.values()).filter((b) => b.items.length > 0);
      if (ungroupedItems.length > 0) {
        result.push({
          key: '__ungrouped__',
          label: '未分组',
          color: '#94A3B8',
          isHost: false,
          items: ungroupedItems,
        });
      }
      return result;
    }

    if (mode === 'host') {
      const byHost = new Map();
      for (const r of sorted) {
        const host = extractTargetHost(getEffectiveUpstream(r));
        if (!byHost.has(host)) byHost.set(host, []);
        byHost.get(host).push(r);
      }
      return Array.from(byHost.entries())
        .sort(([ha], [hb]) => compareHostKeys(ha, hb))
        .map(([host, items]) => {
          const isUnassigned = host === '__unassigned_host__';
          const st = isUnassigned ? { color: '#94A3B8' } : getAutoStyle(host);
          return {
            key: host,
            label: isUnassigned ? '未指定服务主机' : host,
            color: st.color,
            isHost: !isUnassigned,
            items,
          };
        });
    }

    return [{ key: 'all', label: '', color: '', isHost: false, items: sorted }];
  }

  function bucketPairs(pairs, mode) {
    const sorted = sortPairList(pairs);
    const sortedGroups = getSortedGroups();
    const groupMap = getGroupMap();

    if (mode === 'group') {
      const buckets = new Map();
      for (const g of sortedGroups) {
        const st = getGroupStyle(g.name);
        buckets.set(String(g.id), {
          key: String(g.id),
          label: g.name,
          color: st.color,
          isHost: false,
          items: [],
        });
      }
      const ungroupedItems = [];
      for (const p of sorted) {
        const gid = String(p.groupId || '');
        if (gid && groupMap.has(gid) && buckets.has(gid)) {
          buckets.get(gid).items.push(p);
        } else {
          ungroupedItems.push(p);
        }
      }
      const result = Array.from(buckets.values()).filter((b) => b.items.length > 0);
      if (ungroupedItems.length > 0) {
        result.push({
          key: '__ungrouped__',
          label: '未分组',
          color: '#94A3B8',
          isHost: false,
          items: ungroupedItems,
        });
      }
      return result;
    }

    if (mode === 'host') {
      const byHost = new Map();
      for (const p of sorted) {
        const host = extractTargetHost(getEffectiveUpstream(p.defaultRule) || getEffectiveUpstream(p.homeRule));
        if (!byHost.has(host)) byHost.set(host, []);
        byHost.get(host).push(p);
      }
      return Array.from(byHost.entries())
        .sort(([ha], [hb]) => compareHostKeys(ha, hb))
        .map(([host, items]) => {
          const isUnassigned = host === '__unassigned_host__';
          const st = isUnassigned ? { color: '#94A3B8' } : getAutoStyle(host);
          return {
            key: host,
            label: isUnassigned ? '未指定服务主机' : host,
            color: st.color,
            isHost: !isUnassigned,
            items,
          };
        });
    }

    return [{ key: 'all', label: '', color: '', isHost: false, items: sorted }];
  }

  function countServicesByCert(pairs) {
    const counts = new Map();
    for (const p of pairs) {
      const cid = String(p.certificateId || '');
      if (!cid) continue;
      counts.set(cid, (counts.get(cid) || 0) + 1);
    }
    return counts;
  }

  function pruneSelectedIds() {
    const validIds = new Set(getWebRules().map((r) => String(r.id)));
    for (const id of [...state.selectedRuleIds]) {
      if (!validIds.has(id)) state.selectedRuleIds.delete(id);
    }
  }

  /* --------------------------------------------------------------------------
   * Data Fetching
   * -------------------------------------------------------------------------- */
  async function fetchOverview(silent = false) {
    if (!silent) {
      state.loading = true;
      state.error = null;
    }
    try {
      const portalEnabled = isPluginEnabled('portal');
      const iconhubEnabled = isPluginEnabled('iconhub');
      const gatewayEnabled = isPluginEnabled('gateway');
      const [overviewResult, portalResult, iconhubResult, gatewayResult] = await Promise.allSettled([
        apiGet('/api/openlucky/overview'),
        portalEnabled ? apiGet('/api/portal') : Promise.resolve(null),
        iconhubEnabled ? apiGet('/api/iconhub/icons') : Promise.resolve(null),
        gatewayEnabled ? apiGet('/api/gateway/routes') : Promise.resolve(null),
      ]);
      if (destroyed) return;
      if (overviewResult.status !== 'fulfilled') throw overviewResult.reason;
      const res = overviewResult.value;
      const portalVal = portalEnabled && portalResult.status === 'fulfilled' ? portalResult.value : null;
      const iconhubVal = iconhubEnabled && iconhubResult.status === 'fulfilled' ? iconhubResult.value : null;
      const gatewayVal = gatewayEnabled && gatewayResult.status === 'fulfilled' ? gatewayResult.value : null;

      state.gatewayByDomain = new Map();
      if (gatewayVal && typeof gatewayVal === 'object') {
        state.gatewayMeta = {
          gatewayUpstreamUrl: String(gatewayVal.gatewayUpstreamUrl || '').trim(),
          cookieDomain: String(gatewayVal.cookieDomain || '').trim(),
          lanAutologinUrl: String(gatewayVal.lanAutologinUrl || '').trim(),
          lanAutologinConfigured: Boolean(gatewayVal.lanAutologinConfigured),
        };
        for (const rt of Array.isArray(gatewayVal.routes) ? gatewayVal.routes : []) {
          const dom = normalizeDomainHost(rt?.domain);
          if (dom) state.gatewayByDomain.set(dom, rt);
        }
      }

      state.portalData = { revision: 0, groups: [], services: [] };
      state.portalByDomain = new Map();
      state.portalGroupNameById = new Map();
      if (portalVal && typeof portalVal === 'object') {
        const pGroups = Array.isArray(portalVal.groups) ? portalVal.groups : [];
        const pServices = Array.isArray(portalVal.services) ? portalVal.services : [];
        state.portalData = {
          revision: Number.isInteger(portalVal.revision) ? portalVal.revision : 0,
          groups: pGroups,
          services: pServices,
        };
        for (const g of pGroups) {
          state.portalGroupNameById.set(g.id, g.name);
        }
        const hostPriority = new Map();
        for (const svc of pServices) {
          let host = '';
          let pathLen = 999;
          try {
            const u = new URL(svc.href);
            host = u.hostname.toLowerCase();
            pathLen = (u.pathname === '/' || !u.pathname) && !u.search && !u.hash ? 0 : u.pathname.length + 1;
          } catch {
            continue;
          }
          if (!host) continue;
          const prev = hostPriority.has(host) ? hostPriority.get(host) : Infinity;
          if (pathLen < prev) {
            hostPriority.set(host, pathLen);
            state.portalByDomain.set(host, svc);
          }
        }
      }

      state.iconhubIcons = Array.isArray(iconhubVal?.icons) ? iconhubVal.icons : [];

      updateIconIndex(portalVal, iconhubVal, gatewayVal);
      state.data = res || {
        mode: 'demo',
        status: 'demo',
        publicUrl: '',
        groups: [],
        webRules: [],
        pairedDomains: [],
        certificates: [],
        ddns: [],
        backups: [],
        waf: null,
        certPolicy: { certAutoRenewEnabled: true, certRenewBeforeDays: 15 },
        summary: {},
      };
      state.loading = false;
      state.error = null;
      if (state.data?.status !== 'error') {
        const domainsTotal = Number(
          state.data?.summary?.domainsTotal ??
            (Array.isArray(state.data?.pairedDomains) ? state.data.pairedDomains.length : 0)
        );
        store.set({ openluckySummary: { domainsTotal } });
      }
      pruneSelectedIds();

      if (!state.shellMounted) {
        renderShell();
      } else {
        updateShellChrome();
        renderStage();
      }

      if (silent && typeof ctx?.refreshOverview === 'function') {
        ctx.refreshOverview().catch(() => {});
      }
    } catch (err) {
      if (destroyed) return;
      state.loading = false;
      state.error = err?.message || '获取 OpenLucky 数据失败';
      state.shellMounted = false;
      renderErrorState();
    }
  }

  function renderErrorState() {
    containerEl.innerHTML = `
      <section style="padding:24px;">
        <div class="bento-card" style="padding:24px;">
          ${emptyStateHtml({
            title: 'OpenLucky 数据加载失败',
            desc: state.error || '无法连接 OpenLucky 接口，请检查网络或凭据配置。',
            actionHtml: '<button type="button" class="btn btn-primary" id="btn-retry-ol">↻ 重试加载</button>',
          })}
        </div>
      </section>
    `;
    containerEl.querySelector('#btn-retry-ol')?.addEventListener('click', () => fetchOverview(false));
  }

  /* --------------------------------------------------------------------------
   * Shell Chrome Builders (Header, Compact 4 KPIs, Tabs, Unified Filter Bar)
   * -------------------------------------------------------------------------- */
  function buildHeaderHtml(m) {
    const d = state.data || {};
    const appState = store?.get ? store.get() : store;
    const publicUrl = '/native/openlucky/';

    const isErr = d.status === 'error';
    const isDemo = !isErr && (d.mode === 'demo' || d.status === 'demo');
    const dotTone = isErr ? 'danger' : isDemo ? 'warn' : 'ok';
    const modeLabel = isErr ? '连接异常' : isDemo ? 'DEMO' : 'LIVE';

    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;">
        <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <h1 style="font-size:21px;font-weight:700;letter-spacing:-0.025em;color:var(--text-primary);margin:0;">反代与证书</h1>
            <span class="badge badge-${dotTone}" style="display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-family:var(--font-mono);font-size:11px;font-weight:600;">
              <span class="pulse-dot ${dotTone} ping"></span>
              ${modeLabel}
            </span>
          </div>
          <div class="muted" style="font-size:12.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>
              公网 <strong class="mono" style="color:var(--ok-text);">${m.wanTotal}</strong> ·
              内网 <strong class="mono" style="color:var(--accent-text);">${m.lanTotal}</strong> ·
              共 <strong class="mono" style="color:var(--text-secondary);">${m.servicesTotal}</strong> 个站点
            </span>
            ${d.message ? `<span class="text-danger">· ${esc(d.message)}</span>` : ''}
          </div>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="btn-add-route">
            ${ICONS.plus}
            <span>新增路由</span>
          </button>
          <button type="button" class="btn btn-tonal" id="btn-header-snapshots">
            ${ICONS.archive}
            <span>快照 (${m.backupsCount})</span>
          </button>
          ${
            publicUrl
              ? `<a class="btn btn-ghost" href="${esc(publicUrl)}" target="_blank" rel="noopener noreferrer">
                  <span>OpenLucky 原生后台 ↗</span>
                </a>`
              : ''
          }
        </div>
      </div>
    `;
  }

  function buildKpiGridHtml(m) {
    const certT = certTone(m.minDays);
    const certTextCls = certT === 'danger' ? 'text-danger' : certT === 'warn' ? 'text-warn' : certT === 'ok' ? 'text-ok' : '';
    const wafMeta = formatWafModeMeta(getWafData());
    const isAllActive =
      state.activeTab === 'rules' &&
      state.groupFilter === 'all' &&
      state.scenarioFilter === 'all' &&
      !state.certFilter;

    return `
      <div class="bento-grid-4">
        <!-- KPI 1: 公/内网规则概览 -->
        <div class="bento-card bento-kpi ol-kpi-card interactive reveal-item ${isAllActive ? 'is-active' : ''}" role="button" tabindex="0" data-kpi-action="reset-all" title="点击查看全部反代规则">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span class="muted" style="font-size:12px;font-weight:500;">站点访问规则</span>
            <span class="badge badge-neutral mono">${m.servicesTotal} 域名</span>
          </div>
          <div style="display:flex;align-items:baseline;gap:6px;">
            <span class="mono" data-countup="${m.rulesTotal}" style="font-size:25px;font-weight:700;letter-spacing:-0.03em;line-height:1.1;">${m.rulesTotal}</span>
            <span class="muted" style="font-size:12px;">条规则</span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;margin-top:auto;font-size:11.5px;flex-wrap:wrap;">
            <span style="display:inline-flex;align-items:center;gap:4px;color:var(--ok-text);"><i style="width:6px;height:6px;border-radius:50%;background:var(--ok);display:inline-block;"></i>公网 <strong class="mono">${m.wanEnabled}/${m.wanTotal}</strong></span>
            <span style="display:inline-flex;align-items:center;gap:4px;color:var(--accent-text);"><i style="width:6px;height:6px;border-radius:50%;background:var(--accent);display:inline-block;"></i>内网 <strong class="mono">${m.lanEnabled}/${m.lanTotal}</strong></span>
          </div>
        </div>

        <!-- KPI 2: SSL 证书健康 -->
        <div class="bento-card bento-kpi ol-kpi-card interactive reveal-item ${state.activeTab === 'certs' ? 'is-active' : ''}" role="button" tabindex="0" data-kpi-action="goto-certs" title="点击进入 SSL 证书与自动续订">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;height:100%;">
            <div style="display:flex;flex-direction:column;justify-content:space-between;min-width:0;flex:1;height:100%;gap:4px;">
              <span class="muted" style="font-size:12px;font-weight:500;">SSL 证书健康</span>
              <div style="display:flex;align-items:baseline;gap:5px;">
                <span class="mono ${certTextCls}" style="font-size:24px;font-weight:700;letter-spacing:-0.03em;line-height:1.1;">
                  ${m.minDays !== null ? `${m.minDays}` : '—'}
                </span>
                <span class="muted" style="font-size:12px;">${m.minDays !== null ? '天最短剩余' : '无证书'}</span>
              </div>
              <div class="muted" style="font-size:11.5px;margin-top:auto;">
                共 <strong class="mono" style="color:var(--text-secondary);">${m.certsTotal}</strong> 张${m.expiringSoon > 0 ? ` · <span class="text-danger">${m.expiringSoon} 张即将到期</span>` : ' · 全部健康'}
              </div>
            </div>
            <div style="flex-shrink:0;display:flex;align-items:center;">
              ${renderRing(m.minDays, 48)}
            </div>
          </div>
        </div>

        <!-- KPI 3: 安全防护覆盖 (WAF 实连路由数 + 点击直达 WAF 防护 Tab) -->
        <div class="bento-card bento-kpi ol-kpi-card interactive reveal-item ${state.activeTab === 'waf' ? 'is-active' : ''}" role="button" tabindex="0" data-kpi-action="goto-waf" title="点击进入 WAF 防护面板查看受保护路由">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span class="muted" style="font-size:12px;font-weight:500;">安全防护覆盖</span>
            ${badgeHtml(wafMeta.statusBadge, wafMeta.tone)}
          </div>
          <div style="display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;">
            <span class="mono" data-countup="${m.wafProtectedCount}" style="font-size:25px;font-weight:700;letter-spacing:-0.03em;line-height:1.1;">${m.wafProtectedCount}</span>
            <span class="muted" style="font-size:12px;">条 WAF 防护 · ${esc(wafMeta.shortMode)}</span>
          </div>
          <div class="muted" style="font-size:11.5px;margin-top:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="display:inline-flex;align-items:center;gap:4px;">${OL_SVG_SHIELD}<span>公网 <strong class="mono" style="color:var(--ok-text);">${m.wafWanCount}</strong></span></span>
            <span>· 内网 <strong class="mono" style="color:var(--accent-text);">${m.wafLanCount}</strong></span>
            <span>· 防伪造鉴权 <strong class="mono" style="color:var(--text-secondary);">${m.sanitizeCount}</strong></span>
          </div>
        </div>

        <!-- KPI 4: 写前快照守护 -->
        <div class="bento-card bento-kpi ol-kpi-card interactive reveal-item ${state.activeTab === 'ddns' ? 'is-active' : ''}" role="button" tabindex="0" data-kpi-action="goto-ddns" title="点击查看 DDNS 与备份快照">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span class="muted" style="font-size:12px;font-weight:500;">写前快照守护</span>
            <button type="button" class="btn btn-tonal btn-sm" id="btn-kpi-backup" ${state.backingUp ? 'disabled' : ''} style="height:23px;padding:0 9px;font-size:11px;">
              ${state.backingUp ? '备份中…' : '立即备份'}
            </button>
          </div>
          <div style="font-size:19px;font-weight:700;letter-spacing:-0.02em;line-height:1.25;color:var(--text-primary);">
            ${m.latestBackup?.createdAt ? esc(fmtRelative(m.latestBackup.createdAt)) : '暂无快照'}
          </div>
          <div class="muted truncate" style="font-size:11.5px;margin-top:auto;" title="${esc(m.latestBackup?.filename || '')}">
            ${m.latestBackup ? `已留存 ${m.backupsCount} 份 · ${esc(fmtBytes(m.latestBackup.sizeBytes || 0))}` : '每次写操作前自动留存'}
          </div>
        </div>
      </div>
    `;
  }

  function buildTabsBarHtml(m) {
    const ddnsCount = Array.isArray(state.data?.ddns) ? state.data.ddns.length : 0;
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div class="seg-control" id="ol-main-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="${state.activeTab === 'rules'}" class="${state.activeTab === 'rules' ? 'active' : ''}" data-ol-tab="rules">
            反向代理服务 <span class="mono" id="ol-tab-cnt-rules" style="opacity:0.72;margin-left:3px;">${m.rulesTotal}</span>
          </button>
          <button type="button" role="tab" aria-selected="${state.activeTab === 'waf'}" class="${state.activeTab === 'waf' ? 'active' : ''}" data-ol-tab="waf">
            WAF 防护 <span class="mono" id="ol-tab-cnt-waf" style="opacity:0.72;margin-left:3px;">${m.wafProtectedCount}</span>
          </button>
          <button type="button" role="tab" aria-selected="${state.activeTab === 'certs'}" class="${state.activeTab === 'certs' ? 'active' : ''}" data-ol-tab="certs">
            SSL 证书与自动续订 <span class="mono" id="ol-tab-cnt-certs" style="opacity:0.72;margin-left:3px;">${m.certsTotal}</span>
          </button>
          <button type="button" role="tab" aria-selected="${state.activeTab === 'ddns'}" class="${state.activeTab === 'ddns' ? 'active' : ''}" data-ol-tab="ddns">
            DDNS 与备份快照 <span class="mono" id="ol-tab-cnt-ddns" style="opacity:0.72;margin-left:3px;">${ddnsCount} / ${m.backupsCount}</span>
          </button>
        </div>

        <button type="button" class="btn btn-ghost btn-sm" id="btn-refresh-ol" title="刷新 OpenLucky 实时数据">
          ${ICONS.refresh}
          <span>刷新</span>
        </button>
      </div>
    `;
  }

  function buildGroupChipsHtml() {
    const groups = getSortedGroups();
    const groupMap = getGroupMap();
    const rules = computePairedDomains().map(p => p.defaultRule || p.homeRule);
    const countByGroup = new Map();
    let ungroupedCount = 0;

    for (const r of rules) {
      const grp = resolveRuleGroup(r, groupMap);
      if (grp.ungrouped) ungroupedCount += 1;
      else countByGroup.set(grp.id, (countByGroup.get(grp.id) || 0) + 1);
    }

    const chips = [
      `<button type="button" class="chip ${state.groupFilter === 'all' ? 'active' : ''}" data-group-chip="all">
        <span style="width:7px;height:7px;border-radius:50%;background:var(--accent);display:inline-block;"></span>
        <span>全部</span>
        <span class="count mono">${rules.length}</span>
      </button>`,
      ...groups.map((g) => {
        const st = getGroupStyle(g.name);
        const cnt = countByGroup.get(String(g.id)) || 0;
        const active = String(state.groupFilter) === String(g.id);
        return `
          <button type="button" class="chip ${active ? 'active' : ''}" data-group-chip="${esc(g.id)}">
            <span style="width:7px;height:7px;border-radius:50%;background:${st.color};display:inline-block;"></span>
            <span>${esc(g.name)}</span>
            <span class="count mono">${cnt}</span>
          </button>
        `;
      }),
    ];

    if (ungroupedCount > 0) {
      chips.push(`
        <button type="button" class="chip ${state.groupFilter === '__ungrouped__' ? 'active' : ''}" data-group-chip="__ungrouped__">
          <span style="width:7px;height:7px;border-radius:50%;background:#94A3B8;display:inline-block;"></span>
          <span>未分组</span>
          <span class="count mono">${ungroupedCount}</span>
        </button>
      `);
    }

    return chips.join('');
  }

  function buildScenarioChipsHtml(m) {
    const items = [
      ['all', '全部', m.rulesTotal],
      ['enabled', '已启用', m.enabledRulesCount],
      ['disabled', '已停用', m.disabledRulesCount],
      ['protected', '经 WAF·SSO', m.protectedRulesCount],
      ['single-side', '仅单端', m.singleSideRulesCount],
      ['split', '内外分流', m.splitRulesCount],
    ];
    return items
      .map(
        ([key, label, cnt]) => `
        <button type="button" class="chip ${state.scenarioFilter === key ? 'active' : ''}" data-scenario-chip="${key}">
          <span>${label}</span>
          ${key !== 'all' ? `<span class="count mono">${cnt}</span>` : ''}
        </button>
      `
      )
      .join('');
  }

  function buildCertFilterChipHtml() {
    if (!state.certFilter) return '';
    const cert = getCertMap().get(String(state.certFilter));
    const label = shortCertLabel(cert?.name) || state.certFilter;
    return `
      <button type="button" class="chip active" id="btn-clear-cert-filter" style="border-color:var(--accent-border);background:var(--accent-dim);color:var(--accent);" title="点击清除证书反查筛选">
        <span style="display:inline-flex;align-items:center;gap:4px;">${OL_SVG_LOCK}<span>证书：${esc(label)}</span></span>
        <span style="margin-left:4px;font-weight:700;">×</span>
      </button>
    `;
  }

  function getCollapseAllState() {
    if (state.viewMode === 'cards') return { show: false, allCollapsed: false };
    const isGrouped = state.groupBy === 'group' || state.groupBy === 'host';
    if (state.viewMode === 'dual-tables') {
      if (!isGrouped) {
        const allCollapsed = state.collapsedTables.has('default') && state.collapsedTables.has('home');
        return { show: true, allCollapsed, label: allCollapsed ? '展开双表' : '折叠双表' };
      }
      const sectionKeys = collectCurrentSectionKeys();
      const allCollapsed =
        (state.collapsedTables.has('default') && state.collapsedTables.has('home')) ||
        (sectionKeys.length > 0 && sectionKeys.every((k) => state.collapsedSections.has(k)));
      return { show: true, allCollapsed, label: allCollapsed ? '全部展开' : '全部折叠' };
    }
    if (isGrouped) {
      const sectionKeys = collectCurrentSectionKeys();
      const allCollapsed = sectionKeys.length > 0 && sectionKeys.every((k) => state.collapsedSections.has(k));
      return { show: sectionKeys.length > 0, allCollapsed, label: allCollapsed ? '全部展开' : '全部折叠' };
    }
    return { show: false, allCollapsed: false };
  }

  function collectCurrentSectionKeys() {
    const certMap = getCertMap();
    const keys = [];
    if (state.groupBy !== 'group' && state.groupBy !== 'host') return keys;

    if (state.viewMode === 'sites') {
      for (const b of bucketRules(filterPairs(computePairedDomains()).map(p => p.defaultRule || p.homeRule), state.groupBy, certMap)) keys.push(`default:${state.groupBy}:${b.key}`);
      return keys;
    }
    if (state.viewMode === 'dual-tables' || state.viewMode === 'wan-only') {
      const wanRules = filterRulesByListener('default');
      for (const b of bucketRules(wanRules, state.groupBy, certMap)) {
        keys.push(`default:${state.groupBy}:${b.key}`);
      }
    }
    if (state.viewMode === 'dual-tables' || state.viewMode === 'lan-only') {
      const lanRules = filterRulesByListener('home');
      for (const b of bucketRules(lanRules, state.groupBy, certMap)) {
        keys.push(`home:${state.groupBy}:${b.key}`);
      }
    }
    if (state.viewMode === 'paired') {
      const filtered = filterPairs(computePairedDomains());
      for (const b of bucketPairs(filtered, state.groupBy)) {
        keys.push(`paired:${state.groupBy}:${b.key}`);
      }
    }
    return keys;
  }

  function buildCollapseBtnHtml() {
    const info = getCollapseAllState();
    if (!info.show) return '';
    return `
      <button type="button" class="btn btn-tonal btn-sm" id="btn-toggle-collapse-all" style="height:30px;padding:0 11px;font-size:12px;">
        <span>${info.label}</span>
      </button>
    `;
  }

  /* --------------------------------------------------------------------------
   * Mount Shell ONCE (Zero IME Disruption!)
   * -------------------------------------------------------------------------- */
  function renderShell() {
    const pairs = computePairedDomains();
    const m = computeMetrics(pairs);
    const showGroupBy = state.viewMode !== 'cards';

    containerEl.innerHTML = `
      <div class="ol-shell" style="display:flex;flex-direction:column;gap:14px;min-width:0;">
        <header id="ol-header-wrap">${buildHeaderHtml(m)}</header>

        <section id="ol-kpi-wrap">${buildKpiGridHtml(m)}</section>

        <section id="ol-tabs-wrap">${buildTabsBarHtml(m)}</section>

        <!-- Persistent Multi-Table Filter & View Control Bar (NEVER recreates #ol-search) -->
        <section id="ol-filter-bar" class="ol-filter-bar" style="display:${state.activeTab === 'rules' ? 'flex' : 'none'};">
          <!-- Row 1: Primary View Mode Switcher + Organization Mode + Collapse All -->
          <div class="ol-toolbar-row">
            <div class="seg-control ol-seg-compact" id="ol-view-mode-seg" aria-label="规则视图模式">
              <button type="button" class="${state.viewMode === 'sites' ? 'active' : ''}" data-ol-view="sites"><span>站点列表</span></button>
              <button type="button" class="${state.viewMode === 'cards' ? 'active' : ''}" data-ol-view="cards" style="display:inline-flex;align-items:center;gap:5px;">
                <span style="width:12px;height:12px;display:inline-flex;">${ICONS.grid}</span>
                <span>卡片</span>
              </button>
            </div>

            <div class="ol-toolbar-right" id="ol-org-controls" style="display:${showGroupBy ? 'flex' : 'none'};">
              <div class="seg-control ol-seg-compact" id="ol-group-by-seg" aria-label="表内组织维度">
                <button type="button" class="${state.groupBy === 'flat' ? 'active' : ''}" data-ol-groupby="flat">全部平铺</button>
                <button type="button" class="${state.groupBy === 'group' ? 'active' : ''}" data-ol-groupby="group">按服务分组</button>
                <button type="button" class="${state.groupBy === 'host' ? 'active' : ''}" data-ol-groupby="host">按服务主机 IP</button>
              </div>
              <div id="ol-collapse-btn-slot">${buildCollapseBtnHtml()}</div>
            </div>
          </div>

          <!-- Row 2: Group Chips -->
          <div class="chip-row" id="ol-group-chips" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            ${buildGroupChipsHtml()}
          </div>

          <!-- Row 3: Search Box (IME-safe) + Scenario Chips + Cert Cross-filter -->
          <div class="ol-toolbar-row">
            <div class="ol-toolbar-left">
              <div class="search-box" style="position:relative;width:290px;max-width:100%;">
                ${ICONS.search}
                <input id="ol-search" type="search" autocomplete="off" spellcheck="false"
                  placeholder="搜索规则名、域名、服务 IP 或分组…" value="${esc(state.search)}" />
              </div>

              <div class="chip-row" id="ol-scenario-chips" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                ${buildScenarioChipsHtml(m)}
              </div>

              <div id="ol-cert-chip-slot" style="display:inline-flex;align-items:center;">
                ${buildCertFilterChipHtml()}
              </div>
            </div>
          </div>
        </section>

        <!-- Dynamic Stage -->
        <main id="ol-stage"></main>

        <!-- Floating Batch Action Capsule Slot -->
        <div id="ol-batch-slot"></div>
      </div>
    `;

    state.shellMounted = true;
    bindShellEvents();
    renderStage();
    renderBatchBar();

    try {
      if (!state.didInitialAnimate) {
        animateCountUps(containerEl);
        staggerReveal(containerEl);
        state.didInitialAnimate = true;
      } else {
        containerEl.querySelectorAll('.reveal-item').forEach((el) => el.classList.add('revealed'));
      }
      if (typeof segCleanup === 'function') segCleanup();
      segCleanup = bindSegmentedIndicators(containerEl);
    } catch {}
  }

  function updateShellChrome() {
    if (!state.shellMounted) {
      renderShell();
      return;
    }
    const pairs = computePairedDomains();
    const m = computeMetrics(pairs);
    const ddnsCount = Array.isArray(state.data?.ddns) ? state.data.ddns.length : 0;

    const headerWrap = containerEl.querySelector('#ol-header-wrap');
    const kpiWrap = containerEl.querySelector('#ol-kpi-wrap');
    const filterBar = containerEl.querySelector('#ol-filter-bar');
    const groupChips = containerEl.querySelector('#ol-group-chips');
    const scenarioChips = containerEl.querySelector('#ol-scenario-chips');
    const certSlot = containerEl.querySelector('#ol-cert-chip-slot');
    const orgControls = containerEl.querySelector('#ol-org-controls');
    const collapseSlot = containerEl.querySelector('#ol-collapse-btn-slot');

    if (headerWrap) headerWrap.innerHTML = buildHeaderHtml(m);
    if (kpiWrap) {
      kpiWrap.innerHTML = buildKpiGridHtml(m);
      kpiWrap.querySelectorAll('.reveal-item').forEach((el) => el.classList.add('revealed'));
    }

    const cntRules = containerEl.querySelector('#ol-tab-cnt-rules');
    const cntWaf = containerEl.querySelector('#ol-tab-cnt-waf');
    const cntCerts = containerEl.querySelector('#ol-tab-cnt-certs');
    const cntDdns = containerEl.querySelector('#ol-tab-cnt-ddns');
    if (cntRules) cntRules.textContent = String(m.rulesTotal);
    if (cntWaf) cntWaf.textContent = String(m.wafProtectedCount);
    if (cntCerts) cntCerts.textContent = String(m.certsTotal);
    if (cntDdns) cntDdns.textContent = `${ddnsCount} / ${m.backupsCount}`;
    containerEl.querySelectorAll('#ol-main-tabs [data-ol-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-ol-tab') === state.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    if (filterBar) filterBar.style.display = state.activeTab === 'rules' ? 'flex' : 'none';
    if (orgControls) orgControls.style.display = state.viewMode !== 'cards' ? 'flex' : 'none';
    if (groupChips) groupChips.innerHTML = buildGroupChipsHtml();
    if (scenarioChips) scenarioChips.innerHTML = buildScenarioChipsHtml(m);
    if (certSlot) certSlot.innerHTML = buildCertFilterChipHtml();
    if (collapseSlot) collapseSlot.innerHTML = buildCollapseBtnHtml();

    containerEl.querySelectorAll('[data-ol-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-ol-view') === state.viewMode);
    });
    containerEl.querySelectorAll('[data-ol-groupby]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-ol-groupby') === state.groupBy);
    });

    try {
      if (typeof segCleanup === 'function') segCleanup();
      segCleanup = bindSegmentedIndicators(containerEl);
    } catch {}
  }

  function refreshCollapseAllButton() {
    const slot = containerEl.querySelector('#ol-collapse-btn-slot');
    if (slot) slot.innerHTML = buildCollapseBtnHtml();
  }

  function bindShellEvents() {
    const searchInput = containerEl.querySelector('#ol-search');
    const scheduleStageRefresh = () => {
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        if (destroyed) return;
        renderStage();
        refreshCollapseAllButton();
      }, 120);
    };

    searchInput?.addEventListener('compositionstart', () => {
      isComposing = true;
    });
    searchInput?.addEventListener('compositionend', (e) => {
      isComposing = false;
      state.search = e.target.value;
      scheduleStageRefresh();
    });
    searchInput?.addEventListener('input', (e) => {
      state.search = e.target.value;
      if (isComposing) return;
      scheduleStageRefresh();
    });

    containerEl.addEventListener('click', (e) => {
      const target = e.target;

      // Header actions
      if (target.closest('#btn-add-route')) {
        openRouteDrawer({ mode: 'create' });
        return;
      }
      if (target.closest('#btn-header-snapshots')) {
        switchTab('ddns');
        setTimeout(() => {
          containerEl.querySelector('#ol-snapshots-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 40);
        return;
      }
      if (target.closest('#btn-refresh-ol')) {
        fetchOverview(false);
        return;
      }

      if (target.closest('#btn-kpi-backup')) {
        e.stopPropagation();
        triggerManualBackup();
        return;
      }

      // KPI clickable cards
      const kpiCard = target.closest('[data-kpi-action]');
      if (kpiCard) {
        const action = kpiCard.getAttribute('data-kpi-action');
        if (action === 'reset-all') {
          state.activeTab = 'rules';
          state.groupFilter = 'all';
          state.scenarioFilter = 'all';
          state.certFilter = '';
          updateShellChrome();
          renderStage();
        } else if (action === 'goto-certs') {
          switchTab('certs');
        } else if (action === 'goto-waf') {
          switchTab('waf');
        } else if (action === 'filter-protected') {
          state.activeTab = 'rules';
          state.scenarioFilter = state.scenarioFilter === 'protected' ? 'all' : 'protected';
          updateShellChrome();
          renderStage();
        } else if (action === 'goto-ddns') {
          switchTab('ddns');
        }
        return;
      }

      // Main Tabs
      const tabBtn = target.closest('[data-ol-tab]');
      if (tabBtn) {
        switchTab(tabBtn.getAttribute('data-ol-tab') || 'rules');
        return;
      }

      // View mode toggle
      const viewBtn = target.closest('[data-ol-view]');
      if (viewBtn) {
        const nextMode = viewBtn.getAttribute('data-ol-view') || 'dual-tables';
        if (state.viewMode !== nextMode && VALID_VIEW_MODES.includes(nextMode)) {
          state.viewMode = nextMode;
          savePref(STORAGE_VIEW_KEY, nextMode);
          updateShellChrome();
          renderStage();
          renderBatchBar();
        }
        return;
      }

      // In-table organization toggle (flat / group / host)
      const groupByBtn = target.closest('[data-ol-groupby]');
      if (groupByBtn) {
        const nextGb = groupByBtn.getAttribute('data-ol-groupby') || 'flat';
        if (state.groupBy !== nextGb && VALID_GROUP_BYS.includes(nextGb)) {
          state.groupBy = nextGb;
          savePref(STORAGE_GROUPBY_KEY, nextGb);
          updateShellChrome();
          renderStage();
        }
        return;
      }

      // Collapse / Expand all
      if (target.closest('#btn-toggle-collapse-all')) {
        const info = getCollapseAllState();
        const isGrouped = state.groupBy === 'group' || state.groupBy === 'host';
        if (state.viewMode === 'dual-tables' && !isGrouped) {
          if (info.allCollapsed) {
            state.collapsedTables.delete('default');
            state.collapsedTables.delete('home');
          } else {
            state.collapsedTables.add('default');
            state.collapsedTables.add('home');
          }
        } else {
          const keys = collectCurrentSectionKeys();
          if (info.allCollapsed) {
            state.collapsedTables.delete('default');
            state.collapsedTables.delete('home');
            keys.forEach((k) => state.collapsedSections.delete(k));
          } else {
            keys.forEach((k) => state.collapsedSections.add(k));
          }
        }
        refreshCollapseAllButton();
        renderStage();
        return;
      }

      // Group Chips
      const groupChip = target.closest('[data-group-chip]');
      if (groupChip) {
        state.groupFilter = groupChip.getAttribute('data-group-chip') || 'all';
        updateShellChrome();
        renderStage();
        return;
      }

      // Scenario Chips
      const scenarioChip = target.closest('[data-scenario-chip]');
      if (scenarioChip) {
        state.scenarioFilter = scenarioChip.getAttribute('data-scenario-chip') || 'all';
        updateShellChrome();
        renderStage();
        return;
      }

      // Clear certificate cross-filter
      if (target.closest('#btn-clear-cert-filter')) {
        state.certFilter = '';
        updateShellChrome();
        renderStage();
        return;
      }

      // Batch bar actions
      if (target.closest('#btn-batch-enable')) {
        runBatchToggle(true);
        return;
      }
      if (target.closest('#btn-batch-disable')) {
        runBatchToggle(false);
        return;
      }
      if (target.closest('#btn-batch-clear')) {
        state.selectedRuleIds.clear();
        renderStage();
        renderBatchBar();
        return;
      }
    });

    containerEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const kpiCard = e.target.closest?.('[data-kpi-action]');
      if (kpiCard && e.target === kpiCard) {
        e.preventDefault();
        kpiCard.click();
      }
    });
  }

  function switchTab(tab) {
    state.activeTab = ['rules', 'waf', 'certs', 'ddns'].includes(tab) ? tab : 'rules';
    updateShellChrome();
    renderStage();
    renderBatchBar();
  }

  /* --------------------------------------------------------------------------
   * Shared Cell Renderers (Cert Pill, Target Link, Rule Popover, Pair Popover)
   * -------------------------------------------------------------------------- */
  function renderCertPillHtml(certId, certName, certDaysLeft) {
    if (!certId && !certName) {
      return `<span class="muted" style="font-size:11px;">未绑定</span>`;
    }
    const tone = certTone(certDaysLeft);
    const daysText =
      certDaysLeft !== null && certDaysLeft !== undefined ? `${certDaysLeft}天` : '有效';
    const shortName = shortCertLabel(certName) || '已绑证书';
    return `
      <button type="button" class="badge badge-${tone} ol-cert-pill" data-jump-cert="${esc(certId || '')}"
        title="点击跳转至 SSL 证书监控并高亮：${esc(certName || certId || '')}">
        <span class="truncate">${esc(daysText)} · ${esc(shortName)}</span>
      </button>
    `;
  }

  function renderCompactTargetBtn(target, extraCls = '') {
    const parsed = parseTargetUrl(target);
    if (!parsed) return `<span class="muted mono" style="font-size:11.5px;">—</span>`;
    return `
      <button type="button" class="ol-target-line ${extraCls}" data-copy-target="${esc(parsed.raw)}"
        title="点击复制服务地址：${esc(parsed.raw)}">
        ${parsed.isHttps ? `<span class="ol-https-lock" title="HTTPS 服务">${ICONS.lock}</span>` : ''}
        <span class="truncate">${esc(parsed.compact)}</span>
      </button>
    `;
  }

  function renderRuleTargetHtml(rule, extraCls = '') {
    if (!rule) return renderCompactTargetBtn('', extraCls);
    const domain = normalizeDomainHost(rule.domain || rule.host || '');
    const gw = domain ? state.gatewayByDomain.get(domain) : null;
    if (gw && gw.authMode === 'gateway' && gw.enabled && gw.upstreamUrl) {
      const parsed = parseTargetUrl(gw.upstreamUrl);
      if (parsed) {
        return `
          <button type="button" class="ol-target-line ${extraCls}" data-copy-target="${esc(parsed.raw)}"
            title="经面板登录代理转发至真实内网：${esc(parsed.raw)}（OpenLucky 上游：${esc(rule.target || '—')}）">
            ${parsed.isHttps ? `<span class="ol-https-lock" title="HTTPS 服务">${ICONS.lock}</span>` : ''}
            <span class="truncate">${esc(parsed.compact)}</span>
          </button>
        `;
      }
    }
    return renderCompactTargetBtn(getEffectiveUpstream(rule), extraCls);
  }

  function renderSanitizeBadgeHtml() {
    return `<span class="ol-micro-badge ol-sanitize-chip" style="display:inline-flex;align-items:center;height:22px;padding:0 6px;border-radius:6px;font-size:10.5px;font-weight:600;line-height:1;white-space:nowrap;flex-shrink:0;background:var(--ios-surface-low, var(--bg-tonal));color:var(--text-secondary);border:1px solid var(--ios-divider, var(--border-subtle));" title="清除公网请求携带的内网免登录凭据，防止伪装成内网访问">防伪</span>`;
  }

  function renderAuthProtectionBadgeHtml(rule, gwRoute) {
    const sec = getRuleSecurity(rule);
    if (gwRoute && gwRoute.authMode === 'gateway' && gwRoute.enabled) {
      const tip = `经 Kuro Hub 面板登录代理保护 · 真实内网：${gwRoute.upstreamUrl || '—'}${gwRoute.useLanAutologin ? ' · 已串接自动填密' : ''}`;
      return `<span class="ol-micro-badge ol-auth-chip is-gateway" style="display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 7.5px;border-radius:999px;font-size:11px;font-weight:600;line-height:1;white-space:nowrap;flex-shrink:0;background:var(--teal-dim, var(--accent-dim));color:var(--teal-text, var(--accent-text));border:1px solid color-mix(in srgb, var(--teal, var(--accent)) 28%, transparent);" title="${esc(tip)}">${OL_SVG_LOCK_SM}<span>登录代理</span></span>`;
    }
    if ((gwRoute && gwRoute.authMode === 'oidc') || sec.sso) {
      return `<span class="ol-micro-badge ol-auth-chip is-sso" style="display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 7.5px;border-radius:999px;font-size:11px;font-weight:600;line-height:1;white-space:nowrap;flex-shrink:0;background:var(--indigo-dim, var(--accent-dim));color:var(--indigo-text, var(--accent-text));border:1px solid var(--indigo-border, var(--accent-border));" title="应用原生 SSO / OIDC 身份认证">${OL_SVG_KEY_SM}<span>原生 SSO</span></span>`;
    }
    return `<span class="ol-micro-badge ol-auth-chip is-direct" style="display:inline-flex;align-items:center;gap:3.5px;height:22px;padding:0 7px;border-radius:999px;font-size:11px;font-weight:550;line-height:1;white-space:nowrap;flex-shrink:0;background:var(--ios-surface-low, var(--bg-tonal));color:var(--text-muted);border:1px solid var(--ios-divider, var(--border-subtle));" title="直通模式，不经过面板登录校验">${OL_SVG_GLOBE_SM}<span>直通</span></span>`;
  }

  function renderWafToggleBtnHtml(rule, { compact = false } = {}) {
    if (!rule?.id || normalizeListener(rule) === 'home') return '';
    const isOn = Boolean(rule.viaWaf);
    const busy = togglingWafRuleIds.has(String(rule.id));
    const title = isOn
      ? `WAF 防护已开启${rule.wafRealUpstream ? `（真实后端：${rule.wafRealUpstream}）` : ''}，点击一键切回直连（写前自动备份）`
      : 'WAF 未开启，点击一键零中断接入 WAF 防护（写前自动备份）';
    const pillStyle = isOn
      ? 'display:inline-flex;align-items:center;justify-content:center;gap:4.5px;width:auto;height:22px;padding:0 7.5px;border-radius:999px;font-size:11px;font-weight:650;line-height:1;white-space:nowrap;flex-shrink:0;background:var(--ok-dim);color:var(--ok-text);border:1px solid var(--ok-border);'
      : 'display:inline-flex;align-items:center;justify-content:center;gap:4.5px;width:auto;height:22px;padding:0 7.5px;border-radius:999px;font-size:11px;font-weight:600;line-height:1;white-space:nowrap;flex-shrink:0;background:var(--ios-surface-low, var(--bg-tonal));color:var(--text-muted);border:1px solid var(--ios-divider, var(--border-subtle));';
    const dotStyle = isOn
      ? 'width:6px;height:6px;border-radius:50%;background:var(--ok);flex-shrink:0;'
      : 'width:6px;height:6px;border-radius:50%;background:currentColor;opacity:0.45;flex-shrink:0;';
    return `
      <button type="button"
        class="ol-waf-pill ol-waf-chip ${isOn ? 'is-on' : 'is-off'} ${compact ? 'compact' : ''} ${busy ? 'is-busy' : ''}"
        style="${pillStyle}"
        data-toggle-waf-rule="${esc(rule.id)}"
        data-toggle-waf="${esc(rule.id)}"
        data-waf-next="${isOn ? '0' : '1'}"
        ${busy ? 'disabled' : ''}
        aria-label="${isOn ? 'WAF已开启，点击关闭' : 'WAF未开启，点击开启'}" aria-pressed="${isOn}" title="${esc(title)}">
        <span class="ol-waf-dot" style="${dotStyle}" aria-hidden="true"></span>
        <span>WAF</span>
      </button>
    `;
  }

  function renderSortButtonHtml(key, label) {
    const active = state.sortKey === key;
    const arrow = active ? (state.sortDir === 'asc' ? '↑' : '↓') : '⇅';
    return `
      <button type="button" class="ol-sort-btn ${active ? 'active' : ''}" data-ol-sort="${key}">
        <span>${label}</span>
        <span class="ol-sort-arrow">${arrow}</span>
      </button>
    `;
  }

  function renderRulePopoverHtml(rule, pair, side) {
    const isHome = side === 'home';
    const otherSide = isHome ? 'default' : 'home';
    const otherExists = isHome ? Boolean(pair?.defaultRule) : Boolean(pair?.homeRule);
    const domain = String(rule.domain || pair?.domain || '').toLowerCase();

    return `
      <div class="popover-wrap">
        <button type="button" class="btn btn-ghost btn-icon btn-sm popover-trigger" data-popover-trigger
          aria-haspopup="menu" aria-expanded="false" title="更多操作" style="width:27px;height:27px;padding:0;">
          ${ICONS.more}
        </button>
        <div class="popover-menu" data-popover-menu role="menu">
          <button type="button" class="popover-item" data-menu-action="copy-url" data-domain="${esc(domain)}">
            复制 HTTPS 访问地址
          </button>
          <button type="button" class="popover-item" data-menu-action="copy-target" data-target="${esc(getEffectiveUpstream(rule))}">
            ${rule.viaWaf && rule.wafRealUpstream ? '复制真实后端地址' : '复制服务地址'}
          </button>
          <div class="popover-sep"></div>
          ${
            !otherExists
              ? `<button type="button" class="popover-item" data-quick-complete-domain="${esc(domain)}" data-quick-complete-side="${otherSide}">
                  + 补建${isHome ? '公网 (default)' : '内网 (home)'}对端
                </button>`
              : `<button type="button" class="popover-item" data-config-domain="${esc(domain)}">
                  双端联动配置 (default + home)
                </button>`
          }
          <button type="button" class="popover-item" data-menu-action="clone-rule" data-rule-id="${esc(rule.id)}">
            克隆为新规则
          </button>
          <div class="popover-sep"></div>
          <button type="button" class="popover-item danger" data-menu-action="delete-rule" data-rule-id="${esc(rule.id)}">
            删除此${isHome ? '内网' : '公网'}规则
          </button>
        </div>
      </div>
    `;
  }

  function renderPairPopoverHtml(pair) {
    const hasDef = Boolean(pair.defaultRule);
    const hasHome = Boolean(pair.homeRule);
    const rulesCount = (hasDef ? 1 : 0) + (hasHome ? 1 : 0);
    const anyEnabled = Boolean(pair.defaultRule?.enabled || pair.homeRule?.enabled);
    const allEnabled = (!hasDef || pair.defaultRule.enabled) && (!hasHome || pair.homeRule.enabled);

    return `
      <div class="popover-wrap">
        <button type="button" class="btn btn-ghost btn-icon btn-sm popover-trigger" data-popover-trigger
          aria-haspopup="menu" aria-expanded="false" title="更多操作" style="width:27px;height:27px;padding:0;">
          ${ICONS.more}
        </button>
        <div class="popover-menu" data-popover-menu role="menu">
          <button type="button" class="popover-item" data-menu-action="copy-url" data-domain="${esc(pair.domain)}">
            复制完整 HTTPS 地址
          </button>
          ${
            !allEnabled
              ? `<button type="button" class="popover-item" data-menu-action="enable-all" data-domain="${esc(pair.domain)}">
                  一键启用全部入口
                </button>`
              : ''
          }
          ${
            anyEnabled
              ? `<button type="button" class="popover-item" data-menu-action="disable-all" data-domain="${esc(pair.domain)}">
                  一键停用全部入口
                </button>`
              : ''
          }
          <button type="button" class="popover-item" data-menu-action="clone" data-domain="${esc(pair.domain)}">
            克隆为新服务
          </button>
          <div class="popover-sep"></div>
          ${
            hasDef
              ? `<button type="button" class="popover-item danger" data-menu-action="delete-rule" data-rule-id="${esc(pair.defaultRule.id)}">
                  删除公网入口 (default)
                </button>`
              : ''
          }
          ${
            hasHome
              ? `<button type="button" class="popover-item danger" data-menu-action="delete-rule" data-rule-id="${esc(pair.homeRule.id)}">
                  删除内网入口 (home)
                </button>`
              : ''
          }
          ${
            rulesCount > 1
              ? `<button type="button" class="popover-item danger" data-menu-action="delete-service" data-domain="${esc(pair.domain)}">
                  删除整个服务 (${rulesCount} 条规则)
                </button>`
              : ''
          }
        </div>
      </div>
    `;
  }

  /* --------------------------------------------------------------------------
   * Multi-Table Renderer (Public default Table & LAN home Table)
   * -------------------------------------------------------------------------- */
  // Independent access controls share the original table icon style.
  function renderAccessPermissionsHtml(pair) {
    const indicator = (rule, label, icon, side) => {
      const enabled = Boolean(rule?.enabled);
      const busy = togglingAccessDomains.has(pair.domain);
      const description = `${label}${enabled ? '已允许，点击关闭' : '已关闭，点击开启'}`;
      return `<button type="button" data-toggle-access-domain="${esc(pair.domain)}" data-access-side="${side}" ${busy ? 'disabled' : ''} aria-busy="${busy}" aria-pressed="${enabled}" class="ol-waf-pill ol-access-indicator ${enabled ? 'is-on' : 'is-off'}" aria-label="${description}" title="${description}">${icon}</button>`;
    };
    return `<div class="ol-cell-access" aria-label="访问权限">${indicator(pair?.defaultRule, '公网访问', ICONS.globe, 'default')}${indicator(pair?.homeRule, '内网访问', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="3" width="8" height="6" rx="1.5"/><path d="M12 9v5M5 17v-3h14v3"/><rect x="2" y="17" width="6" height="4" rx="1"/><rect x="16" y="17" width="6" height="4" rx="1"/></svg>', 'home')}</div>`;
  }

  function renderSingleRuleRowHtml(rule, side, pairMap, groupMap, certMap) {
    const isHome = side === 'home';
    const domain = String(rule.domain || rule.host || '').trim().toLowerCase();
    const pair = pairMap.get(domain);
    const siteEnabled = state.viewMode === 'sites' ? Boolean(pair?.defaultRule?.enabled || pair?.homeRule?.enabled) : rule.enabled;
    const { prefix, title } = parseDisplayName(rule.name, domain);
    const grp = resolveRuleGroup(rule, groupMap);
    const gStyle = getGroupStyle(grp.ungrouped ? '' : grp.name);
    const cid = String(rule.certificateId || rule.certificate_id || '');
    const cert = certMap.get(cid);
    const sec = getRuleSecurity(rule);
    const gwRoute = state.gatewayByDomain.get(domain) || null;
    const portalSvc = isPluginEnabled('portal') ? state.portalByDomain.get(domain) || null : null;
    const portalGroupName = portalSvc ? state.portalGroupNameById.get(portalSvc.groupId) || '默认分组' : '';
    const iconhubEnabled = isPluginEnabled('iconhub');
    const selected = state.selectedRuleIds.has(String(rule.id));

    const hasSibling = isHome ? Boolean(pair?.defaultRule) : Boolean(pair?.homeRule);
    const diffFromWan =
      isHome &&
      pair?.defaultRule &&
      normalizeTargetCompare(getEffectiveUpstream(pair.defaultRule)) !==
        normalizeTargetCompare(getEffectiveUpstream(rule));

    const gridCls = isHome ? 'ol-rule-grid-lan' : 'ol-rule-grid-wan';

    return `
      <div class="ol-row ${gridCls} ${selected ? 'is-selected' : ''} ${siteEnabled ? '' : 'is-disabled'}"
        data-rule-row-id="${esc(rule.id)}" data-rule-side="${side}">
        <!-- Checkbox -->
        <label class="ol-chk-wrap" title="勾选以批量启停">
          <input type="checkbox" class="ol-chk" data-select-rule="${esc(rule.id)}" ${selected ? 'checked' : ''} />
        </label>

        <!-- Service Name & Domain -->
        ${renderServiceIdentityHtml({
          title,
          rawName: rule.name || title,
          prefix,
          domain,
          dotTone: siteEnabled ? 'ok' : 'muted',
          dotAttr: 'data-row-dot',
          showDomain: false,
          portalSvc,
          portalGroupName,
          allowIconPick: iconhubEnabled,
        })}
        <div class="ol-cell-domain ol-domain-row">
          <button type="button" class="ol-domain-copy truncate" data-copy-url="${esc(safeHttpsDomainUrl(domain)||domain)}" title="点击复制 ${esc(domain)}">${renderFormattedDomainHtml(domain)}</button>
          ${safeHttpsDomainUrl(domain)?`<a class="ol-domain-ext" href="${esc(safeHttpsDomainUrl(domain))}" target="_blank" rel="noopener noreferrer" title="打开 ${esc(domain)}">${ICONS.extLink}</a>`:''}
        </div>

        <!-- Upstream Target (WAF real upstream perspective) -->
        <div class="ol-cell-target">
          ${renderRuleTargetHtml(rule)}
          ${
            diffFromWan
              ? `<span class="ol-micro-badge warn" title="公网真实后端：${esc(getEffectiveUpstream(pair.defaultRule))} / 内网真实后端：${esc(getEffectiveUpstream(rule))}">⇄ 异于公网</span>`
              : ''
          }
        </div>

        <!-- Security & Auth Single-Line Capsule Row (Both Public & LAN tables) -->
        <div class="ol-cell-sec ol-sec-inline" style="display:inline-flex;align-items:center;flex-wrap:nowrap;white-space:nowrap;gap:5px;min-width:0;">
          ${renderWafToggleBtnHtml(rule)}
          ${renderAuthProtectionBadgeHtml(rule, gwRoute)}
          ${!isHome && sec.sanitize ? renderSanitizeBadgeHtml() : ''}
        </div>

        ${renderAccessPermissionsHtml(pair)}

        <!-- Service Group -->
        <div class="ol-cell-group" title="${esc(grp.name)}">
          <span style="width:7px;height:7px;border-radius:50%;background:${gStyle.color};flex-shrink:0;"></span>
          <span class="truncate">${esc(grp.name)}</span>
        </div>

        <!-- SSL Cert -->
        <div class="ol-cell-cert">
          ${renderCertPillHtml(cid, cert?.name || '', cert?.daysLeft ?? null)}
        </div>

        <div class="ol-col-center ol-cell-hits"><button type="button" class="btn btn-ghost btn-sm" data-anomaly-host="${esc(domain)}" title="近24小时该域名已采集的异常事件，包含所有入口"><span class="ol-hits-mobile-label">近24h 异常：</span>${Number(rule.anomalyHits24h||0)} 次 ↗</button></div>
        <!-- Toggle Switch -->
        <div class="ol-cell-switch">
          <label class="switch switch-sm" title="${siteEnabled ? '停用此站点的公网和内网入口' : '启用此站点的公网和内网入口'}">
            <input type="checkbox" ${state.viewMode === 'sites' ? `data-toggle-site-domain="${esc(domain)}" ${togglingAccessDomains.has(domain) ? 'disabled' : ''}` : `data-toggle-rule="${esc(rule.id)}"`} ${siteEnabled ? 'checked' : ''} />
            <span class="switch-thumb"></span>
          </label>
        </div>

        <!-- Actions -->
        <div class="ol-cell-actions">
          <button type="button" class="btn btn-tonal btn-sm ol-cfg-btn"
            data-edit-rule-domain="${esc(domain)}" data-edit-rule-side="${normalizeListener(rule)}">
            编辑
          </button>
          ${renderRulePopoverHtml(rule, pair, side)}
        </div>
      </div>
    `;
  }

  function renderListenerTableCardHtml(side, allSideRules, filteredSideRules, pairMap, groupMap, certMap, collapsible = true) {
    const isHome = side === 'home';
    const isCollapsed = collapsible && state.collapsedTables.has(side);
    const enabledCount = allSideRules.filter(r => state.viewMode === 'sites' ? Boolean(pairMap.get(r.domain)?.defaultRule?.enabled || pairMap.get(r.domain)?.homeRule?.enabled) : r.enabled).length;
    const isFiltered = filteredSideRules.length !== allSideRules.length;
    const gridCls = isHome ? 'ol-rule-grid-lan' : 'ol-rule-grid-wan';

    const visibleIds = filteredSideRules.map((r) => String(r.id));
    const selectedInTable = visibleIds.filter((id) => state.selectedRuleIds.has(id)).length;
    const allChecked = visibleIds.length > 0 && selectedInTable === visibleIds.length;
    const someChecked = selectedInTable > 0 && selectedInTable < visibleIds.length;

    const key='rules-'+side;
    const signature=JSON.stringify([filteredSideRules.map(r=>r.id),state.search,state.groupFilter,state.scenarioFilter,state.certFilter,state.groupBy,state.sortKey,state.sortDir]);
    const old=pageMemory[key]||{};
    const page=pageInfo(filteredSideRules.length,old.signature===signature?old.page:1,old.size);
    pageMemory[key]={...page,signature};
    filteredSideRules=bucketRules(filteredSideRules,state.groupBy,certMap).flatMap(b=>b.items).slice(page.offset,page.offset+page.size);
    const buckets = bucketRules(filteredSideRules, state.groupBy, certMap);
    const hasSubsections = state.groupBy === 'group' || state.groupBy === 'host';

    const colHeaderHtml = `
      <div class="ol-table-cols ${gridCls}">
        <label class="ol-chk-wrap" title="全选当前表格规则">
          <input type="checkbox" class="ol-chk" data-select-scope="table:${side}"
            ${allChecked ? 'checked' : ''} data-indeterminate="${someChecked ? '1' : '0'}" />
        </label>
        <div>服务名称</div><div>${renderSortButtonHtml('domain', '域名')}</div>
        <div>${renderSortButtonHtml('target', '服务地址')}</div>
        <div>安全与鉴权</div>
        <div>访问权限</div>
        <div>服务分组</div>
        <div>${renderSortButtonHtml('certDays', 'SSL 证书')}</div>
        <div title="按域名聚合，包含所有入口已采集事件">异常 · 24h</div>
        <div class="ol-col-center">${renderSortButtonHtml('status', '启停')}</div>
        <div class="ol-col-right">操作</div>
      </div>
    `;

    let bodyContentHtml = '';
    if (!filteredSideRules.length) {
      bodyContentHtml = `
        <div class="ol-table-empty">
          ${
            allSideRules.length === 0
              ? `尚未配置${isHome ? '内网 (home)' : '公网 (default)'}反代规则`
              : `当前筛选条件下无匹配的${isHome ? '内网' : '公网'}规则`
          }
        </div>
      `;
    } else if (!hasSubsections) {
      bodyContentHtml = buckets[0].items
        .map((r) => renderSingleRuleRowHtml(r, side, pairMap, groupMap, certMap))
        .join('');
    } else {
      bodyContentHtml = buckets
        .map((b) => {
          const secKey = `${side}:${state.groupBy}:${b.key}`;
          const secCollapsed = state.collapsedSections.has(secKey);
          const secIds = b.items.map((r) => String(r.id));
          const secSel = secIds.filter((id) => state.selectedRuleIds.has(id)).length;
          const secAll = secIds.length > 0 && secSel === secIds.length;
          const secSome = secSel > 0 && secSel < secIds.length;
          const secOn = b.items.filter(r => state.viewMode === 'sites' ? Boolean(pairMap.get(r.domain)?.defaultRule?.enabled || pairMap.get(r.domain)?.homeRule?.enabled) : r.enabled).length;

          return `
            <div class="ol-subsec ${secCollapsed ? 'is-collapsed' : ''}" data-subsec-key="${esc(secKey)}">
              <div class="ol-subsec-head" data-toggle-subsec="${esc(secKey)}" role="button" tabindex="0" aria-expanded="${!secCollapsed}">
                <div class="ol-subsec-left">
                  <label class="ol-chk-wrap" data-stop-toggle title="全选此分组规则">
                    <input type="checkbox" class="ol-chk" data-select-scope="subsec:${esc(secKey)}"
                      ${secAll ? 'checked' : ''} data-indeterminate="${secSome ? '1' : '0'}" />
                  </label>
                  <span class="ol-group-dot" style="background:${b.color};"></span>
                  ${
                    b.isHost
                      ? `<button type="button" class="ol-group-host-btn" data-stop-toggle data-copy-target="${esc(b.label)}" title="点击复制主机 IP：${esc(b.label)}">
                          <span style="width:13px;height:13px;display:inline-flex;opacity:0.75;">${ICONS.server}</span>
                          <span>${esc(b.label)}</span>
                        </button>`
                      : `<span class="ol-subsec-title truncate">${esc(b.label)}</span>`
                  }
                  <span class="ol-group-meta">${secOn}/${b.items.length} 条</span>
                </div>
                <span class="ol-chevron">${ICONS.chevronDown}</span>
              </div>
              <div class="ol-subsec-rows">
                ${b.items.map((r) => renderSingleRuleRowHtml(r, side, pairMap, groupMap, certMap)).join('')}
              </div>
            </div>
          `;
        })
        .join('');
    }

    return `
      <section class="ol-table-card ${isCollapsed ? 'is-collapsed' : ''}" data-table-side="${side}">
        <div class="ol-table-head ${isHome ? 'tone-lan' : 'tone-wan'}"
          ${collapsible ? `data-toggle-table="${side}" role="button" tabindex="0" aria-expanded="${!isCollapsed}"` : ''}>
          <div class="ol-table-head-left">
            <span class="ol-table-badge ${isHome ? 'lan' : 'wan'}">
              <span style="width:14px;height:14px;display:inline-flex;">${isHome ? ICONS.home : ICONS.globe}</span>
              <span>${state.viewMode === 'sites' ? '站点访问规则' : isHome ? '内网反代规则' : '公网反代规则'}</span>
              ${state.viewMode === 'sites' ? '' : `<span class="ol-table-listener-pill">${isHome ? 'home' : 'default'}</span>`}
            </span>
            <span class="ol-table-stats">
              ${
                isFiltered
                  ? `命中 <strong style="color:var(--accent-text);">${filteredSideRules.length}</strong> / 共 ${allSideRules.length} 条（启用 ${enabledCount}）`
                  : `启用 ${enabledCount} / ${allSideRules.length} 条`
              }
            </span>
          </div>

          <div class="ol-table-head-right" data-stop-toggle>
            <button type="button" class="btn btn-tonal btn-sm" data-add-side-rule="${side}" style="height:28px;padding:0 10px;font-size:12px;">
              ${ICONS.plus}
              <span>${state.viewMode === 'sites' ? '新增站点' : `新增${isHome ? '内网' : '公网'}规则`}</span>
            </button>
            ${collapsible ? `<button type="button" class="btn btn-ghost btn-icon btn-sm" data-toggle-table="${side}" title="${isCollapsed ? '展开表格' : '折叠表格'}" style="width:28px;height:28px;"><span class="ol-chevron">${ICONS.chevronDown}</span></button>` : ''}
          </div>
        </div>

        <div class="ol-table-body">
          ${filteredSideRules.length > 0 ? colHeaderHtml : ''}
          ${bodyContentHtml}
        </div>
        ${page.total > 0 ? `<div data-rules-pager="${side}">${pagerHtml(page,'反代规则分页 '+side)}</div>` : ''}
      </section>
    `;
  }

  /* --------------------------------------------------------------------------
   * Paired Comparison High-Density List Renderer (View Mode: paired)
   * -------------------------------------------------------------------------- */
  function renderPairedRowHtml(pair) {
    const def = pair.defaultRule;
    const home = pair.homeRule;
    const rulesPresent = [def, home].filter(Boolean);
    const ruleIds = rulesPresent.map((r) => String(r.id));
    const enabledCount = rulesPresent.filter((r) => r.enabled).length;
    const allOff = rulesPresent.length > 0 && enabledCount === 0;
    const partialOn = enabledCount > 0 && enabledCount < rulesPresent.length;
    const dotTone = allOff ? 'muted' : partialOn ? 'warn' : 'ok';

    const selected = ruleIds.length > 0 && ruleIds.every((id) => state.selectedRuleIds.has(id));
    const someSelected = !selected && ruleIds.some((id) => state.selectedRuleIds.has(id));

    const { prefix, title } = parseDisplayName(def?.name || home?.name || '', pair.domain);
    const defSec = getRuleSecurity(def);
    const gwRoute = state.gatewayByDomain.get(pair.domain) || null;
    const portalSvc = isPluginEnabled('portal') ? state.portalByDomain.get(pair.domain) || null : null;
    const portalGroupName = portalSvc ? state.portalGroupNameById.get(portalSvc.groupId) || '默认分组' : '';
    const iconhubEnabled = isPluginEnabled('iconhub');
    const isSameTarget =
      Boolean(def && home) &&
      normalizeTargetCompare(getEffectiveUpstream(def)) === normalizeTargetCompare(getEffectiveUpstream(home));
    const isSplitTarget = Boolean(def && home) && !isSameTarget;

    return `
      <div class="ol-row ol-paired-grid ${selected ? 'is-selected' : ''} ${allOff ? 'is-disabled' : ''}"
        data-service-domain="${esc(pair.domain)}">
        <label class="ol-chk-wrap" title="勾选此域名的全部规则">
          <input type="checkbox" class="ol-chk" data-select-pair="${esc(pair.domain)}"
            ${selected ? 'checked' : ''} data-indeterminate="${someSelected ? '1' : '0'}" />
        </label>

        <!-- Service & Domain -->
        ${renderServiceIdentityHtml({
          title,
          rawName: def?.name || home?.name || title,
          prefix,
          domain: pair.domain,
          dotTone,
          dotAttr: 'data-card-dot',
          portalSvc,
          portalGroupName,
          allowIconPick: iconhubEnabled,
          soloTagHtml:
            def && !home
              ? '<span class="ol-solo-tag wan">仅公网</span>'
              : !def && home
                ? '<span class="ol-solo-tag lan">仅内网</span>'
                : '',
          extTitle: `在新标签页访问 https://${pair.domain}`,
        })}

        <!-- Public Entry (default) -->
        <div class="ol-cell-entry" ${def ? `data-entry-rule-id="${esc(def.id)}"` : ''}>
          <span class="ol-entry-mobile-label wan">公网</span>
          ${
            def
              ? `<label class="switch switch-sm" title="${def.enabled ? '公网已启用，点击停用' : '公网已停用，点击启用'}">
                  <input type="checkbox" data-toggle-rule="${esc(def.id)}" ${def.enabled ? 'checked' : ''} />
                  <span class="switch-thumb"></span>
                </label>
                <div class="ol-entry-body ${def.enabled ? '' : 'is-off'}" data-entry-body>
                  ${renderRuleTargetHtml(def)}
                  <div class="ol-entry-meta-row ol-sec-inline" style="display:inline-flex;align-items:center;flex-wrap:nowrap;white-space:nowrap;gap:5px;">
                    ${renderWafToggleBtnHtml(def, { compact: true })}
                    ${renderAuthProtectionBadgeHtml(def, gwRoute)}
                    ${defSec.sanitize ? renderSanitizeBadgeHtml() : ''}
                  </div>
                </div>`
              : `<button type="button" class="ol-add-side-btn" data-quick-complete-domain="${esc(pair.domain)}" data-quick-complete-side="default">+ 补公网</button>`
          }
        </div>

        <!-- LAN Entry (home) with Smart Deduplication & Independent WAF Toggle -->
        <div class="ol-cell-entry" ${home ? `data-entry-rule-id="${esc(home.id)}"` : ''}>
          <span class="ol-entry-mobile-label lan">内网</span>
          ${
            home
              ? `<label class="switch switch-sm" title="${home.enabled ? '内网已启用，点击停用' : '内网已停用，点击启用'}">
                  <input type="checkbox" data-toggle-rule="${esc(home.id)}" ${home.enabled ? 'checked' : ''} />
                  <span class="switch-thumb"></span>
                </label>
                <div class="ol-entry-body ${home.enabled ? '' : 'is-off'}" data-entry-body>
                  ${
                    home.viaWaf
                      ? renderRuleTargetHtml(home)
                      : isSameTarget
                        ? `<button type="button" class="ol-same-pill" data-copy-target="${esc(getEffectiveUpstream(home))}" title="与公网真实后端一致：${esc(getEffectiveUpstream(home))}（点击复制）">
                            <span>${def?.viaWaf ? '直连 · 同真实后端' : '同公网目标'}</span>
                          </button>`
                        : isSplitTarget
                          ? `<button type="button" class="ol-split-target" data-copy-target="${esc(getEffectiveUpstream(home))}" title="内外分流 · 内网目标：${esc(getEffectiveUpstream(home))}（点击复制）">
                              <span>⇄</span>
                              <span class="truncate">${esc(shortTarget(getEffectiveUpstream(home)))}</span>
                            </button>`
                          : renderRuleTargetHtml(home)
                  }
                  <div class="ol-entry-meta-row">
                    ${home ? '<span class="muted" style="font-size:11px;">内网直连</span>' : ''}
                  </div>
                </div>`
              : `<button type="button" class="ol-add-side-btn" data-quick-complete-domain="${esc(pair.domain)}" data-quick-complete-side="home">+ 补内网</button>`
          }
        </div>

        ${renderAccessPermissionsHtml(pair)}

        <!-- Cert -->
        <div class="ol-cell-cert">
          ${renderCertPillHtml(pair.certificateId, pair.certName, pair.certDaysLeft)}
        </div>

        <!-- Actions -->
        <div class="ol-cell-actions">
          <button type="button" class="btn btn-tonal btn-sm ol-cfg-btn" data-config-domain="${esc(pair.domain)}">配置</button>
          ${renderPairPopoverHtml(pair)}
        </div>
      </div>
    `;
  }

  function renderPairedStageHtml(filteredPairs) {
    const buckets = bucketPairs(filteredPairs, state.groupBy);

    if (state.groupBy === 'flat') {
      const allRuleIds = filteredPairs.flatMap((p) => [p.defaultRule, p.homeRule].filter(Boolean).map((r) => String(r.id)));
      const selCount = allRuleIds.filter((id) => state.selectedRuleIds.has(id)).length;
      const allChecked = allRuleIds.length > 0 && selCount === allRuleIds.length;
      const someChecked = selCount > 0 && selCount < allRuleIds.length;

      return `
        <div class="ol-group-card">
          <div class="ol-table-cols ol-paired-grid">
            <label class="ol-chk-wrap" title="全选当前列表">
              <input type="checkbox" class="ol-chk" data-select-scope="paired:all"
                ${allChecked ? 'checked' : ''} data-indeterminate="${someChecked ? '1' : '0'}" />
            </label>
            <div>${renderSortButtonHtml('domain', '服务与域名')}</div>
            <div>公网 default</div>
            <div>内网 home</div>
            <div>访问权限</div>
            <div>${renderSortButtonHtml('certDays', 'SSL 证书')}</div>
            <div class="ol-col-right">${renderSortButtonHtml('status', '操作')}</div>
          </div>
          <div class="ol-group-body">
            ${buckets[0].items.map(renderPairedRowHtml).join('')}
          </div>
        </div>
      `;
    }

    const allRuleIds = filteredPairs.flatMap((p) => [p.defaultRule, p.homeRule].filter(Boolean).map((r) => String(r.id)));
    const selCount = allRuleIds.filter((id) => state.selectedRuleIds.has(id)).length;
    const allChecked = allRuleIds.length > 0 && selCount === allRuleIds.length;
    const someChecked = selCount > 0 && selCount < allRuleIds.length;

    return `
      <div>
        <div class="ol-col-guide ol-paired-grid">
          <label class="ol-chk-wrap" title="全选全部服务">
            <input type="checkbox" class="ol-chk" data-select-scope="paired:all"
              ${allChecked ? 'checked' : ''} data-indeterminate="${someChecked ? '1' : '0'}" />
          </label>
          <div>服务与域名</div>
          <div>公网 default</div>
          <div>内网 home</div>
          <div>访问权限</div>
          <div>SSL 证书</div>
          <div class="ol-col-right">操作</div>
        </div>
        <div class="ol-groups-stack">
          ${buckets
            .map((b) => {
              const secKey = `paired:${state.groupBy}:${b.key}`;
              const collapsed = state.collapsedSections.has(secKey);
              const ruleIds = b.items.flatMap((p) => [p.defaultRule, p.homeRule].filter(Boolean).map((r) => String(r.id)));
              const bSel = ruleIds.filter((id) => state.selectedRuleIds.has(id)).length;
              const bAll = ruleIds.length > 0 && bSel === ruleIds.length;
              const bSome = bSel > 0 && bSel < ruleIds.length;

              return `
                <section class="ol-group-card ${collapsed ? 'is-collapsed' : ''}" data-subsec-key="${esc(secKey)}">
                  <div class="ol-group-head" data-toggle-subsec="${esc(secKey)}" role="button" tabindex="0" aria-expanded="${!collapsed}">
                    <div class="ol-group-head-left">
                      <label class="ol-chk-wrap" data-stop-toggle title="全选此分组">
                        <input type="checkbox" class="ol-chk" data-select-scope="subsec:${esc(secKey)}"
                          ${bAll ? 'checked' : ''} data-indeterminate="${bSome ? '1' : '0'}" />
                      </label>
                      <span class="ol-group-dot" style="background:${b.color};"></span>
                      ${
                        b.isHost
                          ? `<button type="button" class="ol-group-host-btn" data-stop-toggle data-copy-target="${esc(b.label)}" title="点击复制主机 IP：${esc(b.label)}">
                              <span style="width:13px;height:13px;display:inline-flex;opacity:0.75;">${ICONS.server}</span>
                              <span>${esc(b.label)}</span>
                            </button>`
                          : `<span class="ol-group-title truncate">${esc(b.label)}</span>`
                      }
                      <span class="ol-group-meta">${b.items.length} 服务 / ${ruleIds.length} 规则</span>
                    </div>
                    <div class="ol-group-head-right">
                      <span class="ol-chevron">${ICONS.chevronDown}</span>
                    </div>
                  </div>
                  <div class="ol-group-body">
                    ${b.items.map(renderPairedRowHtml).join('')}
                  </div>
                </section>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  /* --------------------------------------------------------------------------
   * Bento Cards Renderer (View Mode: cards — refined pastel auto-colors & dedup)
   * -------------------------------------------------------------------------- */
  function renderRouteTrack(pair, side) {
    const rule = side === 'home' ? pair.homeRule : pair.defaultRule;
    const isHome = side === 'home';

    if (!rule) {
      return `
        <div class="route-track route-track-missing" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 11px;border-radius:12px;border:1px dashed var(--border-strong);background:transparent;">
          <span class="muted" style="font-size:11.5px;display:inline-flex;align-items:center;gap:6px;">
            <span style="width:6px;height:6px;border-radius:50%;background:var(--text-muted);opacity:0.45;"></span>
            ${isHome ? '内网入口未配置' : '公网入口未配置'}
          </span>
          <button type="button" class="btn btn-ghost btn-sm" style="height:24px;padding:0 8px;font-size:11.5px;color:var(--accent-text);"
            data-quick-complete-domain="${esc(pair.domain)}" data-quick-complete-side="${side}">
            + 补充${isHome ? '内网' : '公网'}
          </button>
        </div>
      `;
    }

    const sec = getRuleSecurity(rule);
    const gwRoute = state.gatewayByDomain.get(pair.domain) || null;
    const isSameTarget =
      isHome &&
      !rule.viaWaf &&
      pair.defaultRule &&
      pair.homeRule &&
      normalizeTargetCompare(getEffectiveUpstream(pair.defaultRule)) ===
        normalizeTargetCompare(getEffectiveUpstream(pair.homeRule));
    const isSplit =
      isHome &&
      pair.defaultRule &&
      pair.homeRule &&
      normalizeTargetCompare(getEffectiveUpstream(pair.defaultRule)) !==
        normalizeTargetCompare(getEffectiveUpstream(pair.homeRule));

    const tagBg = isHome ? 'var(--accent-dim)' : 'var(--ok-dim)';
    const tagColor = isHome ? 'var(--accent-text)' : 'var(--ok-text)';
    const tagBorder = isHome ? 'var(--accent-border)' : 'var(--ok-border)';

    return `
      <div class="route-track ${rule.enabled ? '' : 'is-off'}" data-track-rule-id="${esc(rule.id)}"
        style="display:flex;flex-direction:column;align-items:stretch;gap:6px;padding:8px 11px;border-radius:12px;border:1px solid var(--border-subtle);background:var(--bg-tonal);transition:opacity 160ms ease,border-color 160ms ease;${rule.enabled ? '' : 'opacity:0.56;'}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0;">
            <span style="display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:600;background:${tagBg};color:${tagColor};border:1px solid ${tagBorder};">
              ${isHome ? '内网 home' : '公网 default'}
            </span>
            ${renderWafToggleBtnHtml(rule, { compact: true })}
            ${!isHome ? renderAuthProtectionBadgeHtml(rule, gwRoute) : ''}
            ${!isHome && sec.sanitize ? renderSanitizeBadgeHtml() : ''}
            ${isSplit ? '<span class="ol-micro-badge warn">⇄ 异于公网</span>' : ''}
            ${isSameTarget ? `<span class="muted" style="font-size:11px;">${pair.defaultRule?.viaWaf ? '直连 · 同真实后端' : '同公网目标'}</span>` : ''}
          </div>
          <label class="switch switch-sm" title="${rule.enabled ? '已启用，点击停用' : '已停用，点击启用'}">
            <input type="checkbox" data-toggle-rule="${esc(rule.id)}" ${rule.enabled ? 'checked' : ''} />
            <span class="switch-thumb"></span>
          </label>
        </div>

        ${
          !isSameTarget
            ? `<div style="display:flex;align-items:center;min-width:0;">
                ${renderRuleTargetHtml(rule)}
              </div>`
            : ''
        }
      </div>
    `;
  }

  function renderServiceCardHtml(pair) {
    const iconhubEnabled = isPluginEnabled('iconhub');
    const portalEnabled = isPluginEnabled('portal');
    const { prefix, title } = parseDisplayName(pair.defaultRule?.name || pair.homeRule?.name || '', pair.domain);
    const gStyle = getGroupStyle(pair.ungrouped ? '' : pair.groupName, pair.domain || title);
    const cardIconUrl = iconhubEnabled ? resolveServiceIconUrl(title, pair.domain) : '';
    const portalSvc = portalEnabled ? state.portalByDomain.get(pair.domain) || null : null;
    const portalGroupName = portalSvc ? state.portalGroupNameById.get(portalSvc.groupId) || '默认分组' : '';
    const canPickIcon = Boolean(iconhubEnabled && pair.domain && !pair.domain.includes('*'));
    const rulesPresent = [pair.defaultRule, pair.homeRule].filter(Boolean);
    const enabledCount = rulesPresent.filter((r) => r.enabled).length;
    const allOff = rulesPresent.length > 0 && enabledCount === 0;
    const partialOn = enabledCount > 0 && enabledCount < rulesPresent.length;
    const dotTone = allOff ? 'muted' : partialOn ? 'warn' : 'ok';

    const avatarInner = `
      <span class="ol-svc-avatar-clip" style="width:28px;height:28px;max-width:100%;max-height:100%;overflow:hidden;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;pointer-events:none;">
        ${
          cardIconUrl
            ? `<img class="ol-svc-img" src="${esc(cardIconUrl)}" alt="" loading="lazy" data-ol-avatar-img="1" style="width:100%;height:100%;max-width:28px;max-height:28px;object-fit:contain;" /><span class="ol-svc-fallback" hidden><span style="width:18px;height:18px;display:inline-flex;">${gStyle.icon}</span></span>`
            : `<span style="width:18px;height:18px;display:inline-flex;">${gStyle.icon}</span>`
        }
      </span>
    `;

    return `
      <article class="bento-card reveal-item ${allOff ? 'is-disabled' : ''}" data-service-domain="${esc(pair.domain)}"
        style="display:flex;flex-direction:column;gap:11px;padding:15px;${allOff ? 'opacity:0.74;' : ''}">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
            ${
              canPickIcon
                ? `<button type="button" class="icon-tile ol-svc-avatar ol-svc-avatar-btn ${cardIconUrl ? 'ol-svc-avatar-has-img' : ''}" data-pick-domain-icon="${esc(pair.domain)}" title="点击更换 IconHub 图标" style="width:38px;height:38px;border-radius:11px;display:grid;place-items:center;flex-shrink:0;background:${gStyle.bg};color:${gStyle.color};border:1px solid ${gStyle.border};">${avatarInner}</button>`
                : `<div class="icon-tile ol-svc-avatar ${cardIconUrl ? 'ol-svc-avatar-has-img' : ''}" style="width:38px;height:38px;border-radius:11px;display:grid;place-items:center;flex-shrink:0;background:${gStyle.bg};color:${gStyle.color};border:1px solid ${gStyle.border};">${avatarInner}</div>`
            }
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;">
                <span class="pulse-dot ${dotTone}" data-card-dot></span>
                ${prefix ? `<span class="ol-prefix-tag">${esc(prefix)}</span>` : ''}
                <span class="truncate" style="font-size:14px;font-weight:650;color:var(--text-primary);" title="${esc(title)}">${esc(title)}</span>
                ${
                  portalSvc
                    ? `<button type="button" class="ol-portal-badge${portalSvc.pinned !== false ? ' is-pinned' : ''}" data-jump-homepage-svc="${esc(portalSvc.id)}" data-jump-homepage-domain="${esc(pair.domain)}" title="${portalSvc.pinned !== false ? '已在首页展示' : '已收录至 Homepage（未置顶首页）'} · 分组「${esc(portalGroupName)}」，点击跳转定位" aria-label="${portalSvc.pinned !== false ? '已在首页展示' : '已收录至 Homepage'}"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5"/><path d="M5.5 9.5V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.5"/></svg></button>`
                    : ''
                }
              </div>
              <button type="button" class="mono truncate" data-copy-url="https://${esc(pair.domain)}"
                title="点击复制 https://${esc(pair.domain)}"
                style="margin-top:2px;font-size:11.5px;color:var(--text-muted);max-width:100%;display:block;text-align:left;padding:0;">
                ${esc(pair.domain)}
              </button>
            </div>
          </div>

          <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
            <button type="button" class="btn btn-ghost btn-icon btn-sm" data-copy-btn data-copy-value="https://${esc(pair.domain)}"
              data-copy-label="已复制 https://${esc(pair.domain)}" title="复制 https://${esc(pair.domain)}"
              style="width:27px;height:27px;padding:0;">
              ${ICONS.copy}
            </button>
            ${
              safeHttpsDomainUrl(pair.domain)
                ? `<a class="btn btn-ghost btn-icon btn-sm" href="${esc(safeHttpsDomainUrl(pair.domain))}" target="_blank" rel="noopener noreferrer"
                    title="在新标签页访问 https://${esc(pair.domain)}" style="width:27px;height:27px;padding:0;">
                    ${ICONS.extLink}
                  </a>`
                : ''
            }
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:7px;flex:1;">
          ${renderRouteTrack(pair, 'default')}
          ${renderRouteTrack(pair, 'home')}
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:9px;border-top:1px solid var(--border);">
          <div style="min-width:0;overflow:hidden;">
            ${renderCertPillHtml(pair.certificateId, pair.certName, pair.certDaysLeft)}
          </div>
          <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
            <button type="button" class="btn btn-tonal btn-sm ol-cfg-btn" data-config-domain="${esc(pair.domain)}">
              配置路由
            </button>
            ${renderPairPopoverHtml(pair)}
          </div>
        </div>
      </article>
    `;
  }

  /* --------------------------------------------------------------------------
   * Main Rules Stage Dispatcher
   * -------------------------------------------------------------------------- */
  function renderRulesStageHtml() {
    const allRules = getWebRules();
    const allPairs = computePairedDomains();
    const pairMap = getPairMap(allPairs);
    const groupMap = getGroupMap();
    const certMap = getCertMap();
    const hasActiveFilter =
      Boolean(state.search.trim()) ||
      state.groupFilter !== 'all' ||
      state.scenarioFilter !== 'all' ||
      Boolean(state.certFilter);

    if (state.viewMode === 'sites') {
      const all = allPairs.map(p => p.defaultRule || p.homeRule);
      const filtered = filterPairs(allPairs).map(p => p.defaultRule || p.homeRule);
      return renderListenerTableCardHtml('default', all, filtered, pairMap, groupMap, certMap, false);
    }

    if (state.viewMode === 'dual-tables' || state.viewMode === 'wan-only' || state.viewMode === 'lan-only') {
      const allWan = allRules.filter((r) => normalizeListener(r) === 'default');
      const allLan = allRules.filter((r) => normalizeListener(r) === 'home');
      const filteredWan = allWan.filter((r) => ruleMatchesFilters(r, pairMap, groupMap, certMap));
      const filteredLan = allLan.filter((r) => ruleMatchesFilters(r, pairMap, groupMap, certMap));

      const totalVisible =
        state.viewMode === 'wan-only'
          ? filteredWan.length
          : state.viewMode === 'lan-only'
            ? filteredLan.length
            : filteredWan.length + filteredLan.length;

      if (totalVisible === 0 && hasActiveFilter) {
        return `
          <div class="bento-card" style="padding:28px;">
            ${emptyStateHtml({
              title: '没有匹配当前筛选条件的反代规则',
              desc: '可以尝试清除搜索关键词、切换分组或重置筛选条件。',
              actionHtml: '<button type="button" class="btn btn-tonal" id="btn-reset-filters">重置全部筛选</button>',
            })}
          </div>
        `;
      }

      const tables = [];
      if (state.viewMode === 'dual-tables' || state.viewMode === 'wan-only') {
        tables.push(
          renderListenerTableCardHtml(
            'default',
            allWan,
            filteredWan,
            pairMap,
            groupMap,
            certMap,
            state.viewMode === 'dual-tables'
          )
        );
      }
      if ((state.viewMode === 'dual-tables' && allLan.length > 0) || state.viewMode === 'lan-only') {
        tables.push(
          renderListenerTableCardHtml(
            'home',
            allLan,
            filteredLan,
            pairMap,
            groupMap,
            certMap,
            state.viewMode === 'dual-tables'
          )
        );
      }

      return `<div class="ol-tables-stack">${tables.join('')}</div>`;
    }

    const filteredPairs = filterPairs(allPairs);
    if (!filteredPairs.length) {
      return `
        <div class="bento-card" style="padding:28px;">
          ${emptyStateHtml({
            title: hasActiveFilter ? '没有匹配当前筛选条件的反代服务' : '尚未配置反向代理服务',
            desc: hasActiveFilter
              ? '可以尝试清除搜索关键词、切换分组或重置筛选条件。'
              : '点击「新增路由」一键同步创建公网 + 内网双端 HTTPS 反代并自动匹配泛域名证书。',
            actionHtml: hasActiveFilter
              ? '<button type="button" class="btn btn-tonal" id="btn-reset-filters">重置全部筛选</button>'
              : '<button type="button" class="btn btn-primary" id="btn-empty-add-route">+ 新增路由</button>',
          })}
        </div>
      `;
    }

    if (state.viewMode === 'paired') {
      return renderPairedStageHtml(filteredPairs);
    }

    return `
      <div class="bento-grid-3">
        ${filteredPairs.map(renderServiceCardHtml).join('')}
      </div>
    `;
  }

  /* --------------------------------------------------------------------------
   * Floating Batch Action Capsule
   * -------------------------------------------------------------------------- */
  function renderBatchBar() {
    const slot = containerEl.querySelector('#ol-batch-slot');
    const stageEl = containerEl.querySelector('#ol-stage');
    if (!slot) return;

    const show = state.activeTab === 'rules' && state.viewMode !== 'cards' && state.selectedRuleIds.size > 0;
    stageEl?.classList.toggle('ol-stage-has-batch', show);

    if (!show) {
      slot.innerHTML = '';
      return;
    }

    const rulesById = new Map(getWebRules().map((r) => [String(r.id), r]));
    let wanCnt = 0;
    let lanCnt = 0;
    for (const id of state.selectedRuleIds) {
      const r = rulesById.get(id);
      if (!r) continue;
      if (normalizeListener(r) === 'home') lanCnt += 1;
      else wanCnt += 1;
    }

    const subDetail =
      wanCnt > 0 && lanCnt > 0
        ? `<span class="muted mono" style="font-size:11px;font-weight:500;">(公网 ${wanCnt} · 内网 ${lanCnt})</span>`
        : '';

    slot.innerHTML = `
      <div class="ol-batch-bar" role="region" aria-label="批量操作栏">
        <div class="ol-batch-count">
          <span class="badge badge-accent mono">${state.selectedRuleIds.size}</span>
          <span>已选 ${state.selectedRuleIds.size} 条规则</span>
          ${subDetail}
        </div>
        <span class="ol-batch-sep"></span>
        <div class="ol-batch-actions">
          <button type="button" class="btn btn-primary btn-sm" id="btn-batch-enable" ${state.batchBusy ? 'disabled' : ''}>
            ${state.batchBusy && state.batchProgress.startsWith('启用') ? esc(state.batchProgress) : '批量启用'}
          </button>
          <button type="button" class="btn btn-tonal btn-sm" id="btn-batch-disable" ${state.batchBusy ? 'disabled' : ''}>
            ${state.batchBusy && state.batchProgress.startsWith('停用') ? esc(state.batchProgress) : '批量停用'}
          </button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-batch-clear" ${state.batchBusy ? 'disabled' : ''}>
            取消选择
          </button>
        </div>
      </div>
    `;
  }

  async function runBatchToggle(targetEnabled) {
    if (state.batchBusy || state.selectedRuleIds.size === 0) return;
    const rulesById = new Map(getWebRules().map((r) => [String(r.id), r]));
    const selectedRules = [...state.selectedRuleIds].map((id) => rulesById.get(id)).filter(Boolean);
    const toUpdate = selectedRules.filter((r) => Boolean(r.enabled) !== targetEnabled);

    if (!toUpdate.length) {
      toast(`所选 ${selectedRules.length} 条规则均已处于${targetEnabled ? '启用' : '停用'}状态`, 'info');
      return;
    }

    const verb = targetEnabled ? '启用' : '停用';
    state.batchBusy = true;
    state.batchProgress = `${verb}中 0/${toUpdate.length}`;
    renderBatchBar();

    let okCount = 0;
    let failCount = 0;
    let lastBackup = '';

    for (let i = 0; i < toUpdate.length; i++) {
      const r = toUpdate[i];
      state.batchProgress = `${verb}中 ${i + 1}/${toUpdate.length}`;
      renderBatchBar();
      try {
        const res = await apiPut(`/api/openlucky/web/${encodeURIComponent(r.id)}`, {
          ...r,
          enabled: targetEnabled,
        });
        if (res?.backupFile) lastBackup = res.backupFile;
        okCount += 1;
        state.selectedRuleIds.delete(String(r.id));
      } catch {
        failCount += 1;
      }
    }

    state.batchBusy = false;
    state.batchProgress = '';

    if (failCount === 0) {
      state.selectedRuleIds.clear();
      toast(formatBackupToast(`已批量${verb} ${okCount} 条规则`, lastBackup), 'ok');
    } else {
      toast(`批量${verb}完成：成功 ${okCount} 条，失败 ${failCount} 条`, 'warn');
    }

    if (!destroyed) {
      await fetchOverview(true);
      renderBatchBar();
    }
  }

  /* --------------------------------------------------------------------------
   * WAF Protection Stage (Engine Hero Card + Public/LAN Protected Route Lists)
   * -------------------------------------------------------------------------- */
  function renderWafStageHtml() {
    const waf = getWafData();
    const wafMeta = formatWafModeMeta(waf);
    const rules = getWebRules();
    const rawRoutes = Array.isArray(waf.routes) ? waf.routes : [];

    // Join WAF routes with OpenLucky rules by (listener, domain)
    const ruleLookup = new Map();
    for (const r of rules) {
      const key = `${normalizeListener(r)}:${String(r.domain || '').trim().toLowerCase()}`;
      ruleLookup.set(key, r);
    }

    const combinedMap = new Map();
    for (const rt of rawRoutes) {
      const listener = normalizeListener(rt);
      const domain = String(rt.domain || '').trim().toLowerCase();
      if (!domain) continue;
      const key = `${listener}:${domain}`;
      combinedMap.set(key, {
        listener,
        domain,
        realUpstream: rt.realUpstream || '',
        registeredInWaf: true,
        rule: ruleLookup.get(key) || null,
      });
    }
    for (const r of rules) {
      if (!r.viaWaf) continue;
      const listener = normalizeListener(r);
      const domain = String(r.domain || '').trim().toLowerCase();
      if (!domain) continue;
      const key = `${listener}:${domain}`;
      if (!combinedMap.has(key)) {
        combinedMap.set(key, {
          listener,
          domain,
          realUpstream: r.wafRealUpstream || r.target || '',
          registeredInWaf: Boolean(r.wafRegistered),
          rule: r,
        });
      }
    }

    const allEntries = Array.from(combinedMap.values()).sort((a, b) => a.domain.localeCompare(b.domain));
    const wanEntries = allEntries.filter((e) => e.listener === 'default');
    const lanEntries = allEntries.filter((e) => e.listener === 'home');
    const unprotectedCount = rules.filter((r) => !r.viaWaf).length;

    const reportedTotal = Number(waf.protectedCount);
    const totalProtected =
      Number.isFinite(reportedTotal) && reportedTotal >= 0 ? reportedTotal : allEntries.length;

    const renderWafListenerCard = (side, items) => {
      const isHome = side === 'home';
      const entryUpstream = isHome ? waf.homeUpstream || '' : waf.defaultUpstream || '';

      return `
        <section class="ol-table-card">
          <div class="ol-table-head ${isHome ? 'tone-lan' : 'tone-wan'}">
            <div class="ol-table-head-left">
              <span class="ol-table-badge ${isHome ? 'lan' : 'wan'}">
                <span style="width:14px;height:14px;display:inline-flex;">${isHome ? ICONS.home : ICONS.globe}</span>
                <span>${isHome ? '内网防护路由' : '公网防护路由'}</span>
                <span class="ol-table-listener-pill">${isHome ? 'home' : 'default'}</span>
              </span>
              <span class="ol-table-stats">
                受保护 <strong style="color:var(--text-primary);">${items.length}</strong> 条
                ${entryUpstream ? `· WAF 入口 <span class="mono">${esc(shortTarget(entryUpstream))}</span>` : ''}
              </span>
            </div>
            <div class="ol-table-head-right">
              <button type="button" class="btn btn-tonal btn-sm" data-waf-goto-rules="${side}" style="height:28px;padding:0 10px;font-size:12px;">
                <span>管理${isHome ? '内网' : '公网'}反代规则 →</span>
              </button>
            </div>
          </div>

          <div class="ol-table-body">
            ${
              items.length > 0
                ? `<div class="ol-table-cols ol-waf-route-grid">
                    <div>受保护域名 / 规则</div>
                    <div>真实后端目标</div>
                    <div>OpenLucky 联动状态</div>
                    <div class="ol-col-right">操作</div>
                  </div>
                  ${items
                    .map((item) => {
                      const r = item.rule;
                      const busy = r ? togglingWafRuleIds.has(String(r.id)) : false;
                      const { prefix, title } = r
                        ? parseDisplayName(r.name, item.domain)
                        : { prefix: '', title: item.domain };

                      let statusBadgeHtml = '';
                      if (r && r.viaWaf && r.enabled) {
                        statusBadgeHtml = badgeHtml('已启用 · 经 WAF 转发', 'ok');
                      } else if (r && r.viaWaf && !r.enabled) {
                        statusBadgeHtml = badgeHtml('规则已停用 · 指向 WAF', 'warn');
                      } else if (r && !r.viaWaf) {
                        statusBadgeHtml = badgeHtml('已登记 · 当前直连', 'neutral');
                      } else {
                        statusBadgeHtml = badgeHtml('仅 WAF 登记 · 未绑规则', 'neutral');
                      }

                      let actionBtnHtml = '';
                      if (r && r.viaWaf) {
                        actionBtnHtml = `
                          <button type="button" class="btn btn-tonal btn-sm"
                            data-toggle-waf-rule="${esc(r.id)}" data-waf-next="0"
                            ${busy ? 'disabled' : ''}
                            title="零中断切回直接连接服务（自动先改 OpenLucky 再移除 WAF 路由，写前自动备份）">
                            ${busy ? '切换中…' : '关闭 WAF（切回直连）'}
                          </button>
                        `;
                      } else if (r && !r.viaWaf) {
                        actionBtnHtml = `
                          <button type="button" class="btn btn-primary btn-sm"
                            data-toggle-waf-rule="${esc(r.id)}" data-waf-next="1"
                            ${busy ? 'disabled' : ''}
                            title="一键将此规则接入 WAF 防护">
                            ${busy ? '切换中…' : `${OL_SVG_SHIELD}<span>接入 WAF</span>`}
                          </button>
                        `;
                      } else {
                        actionBtnHtml = `<span class="muted" style="font-size:11.5px;">未关联 OpenLucky 规则</span>`;
                      }

                      return `
                        <div class="ol-row ol-waf-route-grid ${r && !r.enabled ? 'is-disabled' : ''}">
                          ${renderServiceIdentityHtml({
                            title,
                            rawName: r?.name || item.domain,
                            prefix,
                            domain: item.domain,
                            dotTone: r?.viaWaf && r?.enabled ? 'ok' : r ? 'warn' : 'muted',
                            dotAttr: '',
                            allowIconPick: isPluginEnabled('iconhub'),
                          })}

                          <div class="ol-cell-target">
                            ${renderCompactTargetBtn(item.realUpstream)}
                          </div>

                          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            ${statusBadgeHtml}
                          </div>

                          <div class="ol-cell-actions">
                            ${actionBtnHtml}
                          </div>
                        </div>
                      `;
                    })
                    .join('')}`
                : `<div class="ol-table-empty">
                    当前暂无受 WAF 保护的${isHome ? '内网 (home)' : '公网 (default)'}路由；可在「反向代理服务」任意规则上点击「WAF 关」一键接入。
                  </div>`
            }
          </div>
        </section>
      `;
    };

    return `
      <div style="display:flex;flex-direction:column;gap:16px;">
        <!-- WAF Engine Status Bento Hero Card -->
        <section class="bento-card ol-waf-hero reveal-item">
          <div class="ol-waf-hero-top">
            <div style="display:flex;align-items:flex-start;gap:14px;min-width:0;flex:1;">
              <div class="icon-tile ${wafMeta.tone === 'ok' ? 'tone-ok' : wafMeta.tone === 'danger' ? 'tone-danger' : wafMeta.tone === 'warn' ? 'tone-warn' : 'tone-indigo'}" style="width:46px;height:46px;border-radius:15px;">
                ${ICONS.shield}
              </div>
              <div style="display:flex;flex-direction:column;gap:6px;min-width:0;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <h2 style="margin:0;font-size:17px;font-weight:700;letter-spacing:-0.02em;color:var(--text-primary);">
                    ${esc(waf.engine || 'ModSecurity + OWASP CRS')}
                  </h2>
                  <span class="badge badge-${wafMeta.tone}" style="display:inline-flex;align-items:center;gap:5px;">
                    <span class="pulse-dot ${wafMeta.tone === 'neutral' ? 'muted' : wafMeta.tone}"></span>
                    ${esc(wafMeta.modeLabel)}
                  </span>
                  ${
                    waf.syncEnabled
                      ? ''
                      : wafMeta.isDemo
                        ? badgeHtml('Demo 模拟同步', 'warn')
                        : badgeHtml('只读路由表', 'neutral')
                  }
                </div>
                ${waf.message ? `<div class="text-danger" style="font-size:12px;display:inline-flex;align-items:center;gap:5px;">${OL_SVG_ALERT}<span>${esc(waf.message)}</span></div>` : ''}
              </div>
            </div>

            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex-shrink:0;">
              <button type="button" class="btn btn-primary" id="btn-waf-goto-logs">
                <span>查看 WAF 拦截与异常日志 →</span>
              </button>
              ${
                safeUrl(waf.publicUrl)
                  ? `<a class="btn btn-tonal" href="${esc(safeUrl(waf.publicUrl))}" target="_blank" rel="noopener noreferrer">
                      <span>WAF 原生状态页 ↗</span>
                    </a>`
                  : ''
              }
            </div>
          </div>

          <div class="ol-waf-hero-stats">
            <div class="ol-waf-stat-tile">
              <span class="muted" style="font-size:11.5px;">受保护路由总数</span>
              <div style="display:flex;align-items:baseline;gap:6px;">
                <span class="mono" style="font-size:22px;font-weight:700;color:var(--ok-text);">${totalProtected}</span>
                <span class="muted" style="font-size:11.5px;">条路由</span>
              </div>
            </div>
            <div class="ol-waf-stat-tile">
              <span class="muted" style="font-size:11.5px;">公网 / 内网分布</span>
              <div style="display:flex;align-items:center;gap:10px;font-size:12.5px;font-weight:650;margin-top:3px;">
                <span style="color:var(--ok-text);">公网 <span class="mono">${wanEntries.length}</span></span>
                <span class="muted">·</span>
                <span style="color:var(--accent-text);">内网 <span class="mono">${lanEntries.length}</span></span>
              </div>
            </div>
            <div class="ol-waf-stat-tile">
              <span class="muted" style="font-size:11.5px;">未接入 WAF 规则</span>
              <div style="display:flex;align-items:baseline;gap:6px;">
                <span class="mono" style="font-size:20px;font-weight:700;color:var(--text-primary);">${unprotectedCount}</span>
                <span class="muted" style="font-size:11.5px;">条直连</span>
              </div>
            </div>
            <div class="ol-waf-stat-tile">
              <span class="muted" style="font-size:11.5px;">WAF 监听入口</span>
              <div class="mono truncate" style="font-size:11.5px;color:var(--text-secondary);margin-top:3px;" title="公网：${esc(waf.defaultUpstream || '—')}">
                ${esc(shortTarget(waf.defaultUpstream))}
              </div>
            </div>
          </div>
        </section>

        <!-- Dual Listener Protected Route Lists -->
        <div class="ol-tables-stack">
          ${renderWafListenerCard('default', wanEntries)}

        </div>
      </div>
    `;
  }

  /* --------------------------------------------------------------------------
   * SSL Certificates & Auto-Renew Policy + DDNS / Backups Stages
   * -------------------------------------------------------------------------- */
  function renderCertsStageHtml() {
    const certs = Array.isArray(state.data?.certificates) ? state.data.certificates : [];
    const pairs = computePairedDomains();
    const serviceCountMap = countServicesByCert(pairs);
    const policy = getCertPolicy();
    const lastRes = state.lastAutoRenewResult;

    const lastResBannerHtml = lastRes
      ? (() => {
          const checked = Number(lastRes.checked || 0);
          const renewedCnt = Array.isArray(lastRes.renewed) ? lastRes.renewed.length : Number(lastRes.renewed || 0);
          const skippedArr = Array.isArray(lastRes.skipped) ? lastRes.skipped : [];
          const skippedCnt = Array.isArray(lastRes.skipped) ? skippedArr.length : Number(lastRes.skipped || 0);
          const cooldownCnt = skippedArr.filter((s) => s?.reason === 'cooldown_12h').length;
          const failedCnt = Array.isArray(lastRes.failed) ? lastRes.failed.length : Number(lastRes.failed || 0);
          return `
            <div class="ol-cert-check-banner">
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <strong style="color:var(--text-primary);">最近巡检结果</strong>
                <span>已检查 <strong class="mono">${checked}</strong> 张</span>
                <span style="color:var(--ok-text);">· 成功续签 <strong class="mono">${renewedCnt}</strong></span>
                <span>· 跳过 <strong class="mono">${skippedCnt}</strong>${cooldownCnt > 0 ? `（含 12h 冷却 ${cooldownCnt}）` : ''}</span>
                <span class="${failedCnt > 0 ? 'text-danger' : ''}">· 失败 <strong class="mono">${failedCnt}</strong></span>
              </div>
              <span class="muted" style="font-size:11px;">阈值：到期前 ${esc(lastRes.beforeDays ?? policy.certRenewBeforeDays)} 天</span>
            </div>
          `;
        })()
      : '';

    const policyCardHtml = `
      <section class="bento-card ol-cert-policy-card reveal-item">
        <div class="ol-cert-policy-left">
          <div style="display:flex;align-items:center;gap:9px;flex-wrap:wrap;">
            <span style="font-size:15px;font-weight:700;color:var(--text-primary);">SSL 证书自动续订守护策略</span>
            ${badgeHtml(policy.certAutoRenewEnabled ? '守护运行中' : '守护已暂停', policy.certAutoRenewEnabled ? 'ok' : 'neutral')}
          </div>
          <div class="ol-cert-policy-controls">
            <label style="display:inline-flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;color:var(--text-primary);cursor:pointer;">
              <span class="switch switch-sm">
                <input type="checkbox" id="ol-cert-policy-enabled" ${policy.certAutoRenewEnabled ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </span>
              <span>后台自动续订守护</span>
            </label>

            <label class="ol-cert-days-wrap" for="ol-cert-policy-days">
              <span>到期前</span>
              <input id="ol-cert-policy-days" type="number" min="3" max="60" step="1"
                value="${esc(policy.certRenewBeforeDays)}" class="ol-cert-days-input mono" />
              <span>天自动续签</span>
            </label>

            <button type="button" class="btn btn-tonal btn-sm" id="btn-save-cert-policy" ${state.certPolicySaving ? 'disabled' : ''}>
              ${state.certPolicySaving ? '保存中…' : '保存策略'}
            </button>
          </div>
        </div>

        <div class="ol-cert-policy-right">
          <button type="button" class="btn btn-primary" id="btn-check-cert-autorenew" ${state.certChecking ? 'disabled' : ''}>
            ${state.certChecking ? '正在巡检证书…' : '↻ 立即巡检临期证书'}
          </button>
        </div>

        ${lastResBannerHtml}
      </section>
    `;

    if (!certs.length) {
      return `
        <div style="display:flex;flex-direction:column;gap:14px;">
          ${policyCardHtml}
          <div class="bento-card" style="padding:28px;">
            ${emptyStateHtml({
              title: '暂无 SSL 证书记录',
              desc: 'OpenLucky 尚未配置或未返回 TLS 证书列表。',
            })}
          </div>
        </div>
      `;
    }

    return `
      <div style="display:flex;flex-direction:column;gap:14px;">
        ${policyCardHtml}

        <div class="bento-grid-2">
          ${certs
            .map((c) => {
              const cid = String(c.id);
              const tone = certTone(c.daysLeft);
              const renewing = state.renewingCertIds.has(cid);
              const togglingCert = togglingCertIds.has(cid);
              const domains = Array.isArray(c.domains) ? c.domains : [];
              const boundCount = serviceCountMap.get(cid) || 0;
              const isHighlighted = state.highlightCertId && state.highlightCertId === cid;
              const statusLabel =
                Number.isFinite(Number(c.daysLeft)) && Number(c.daysLeft) < 15
                  ? '即将到期'
                  : c.state === 'valid' || c.state === 'active' || Number(c.daysLeft) > 0
                    ? '有效'
                    : c.state || '异常';

              return `
                <article class="bento-card reveal-item ${isHighlighted ? 'is-highlighted' : ''}" data-cert-card-id="${esc(cid)}"
                  style="display:flex;flex-direction:column;gap:14px;padding:18px;${isHighlighted ? 'border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-dim),0 12px 32px rgba(34,211,238,0.16);' : ''}">
                  <div style="display:flex;align-items:flex-start;gap:16px;">
                    <div style="flex-shrink:0;padding-top:2px;">
                      ${renderRing(c.daysLeft, 72)}
                    </div>

                    <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;">
                      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                        <div style="min-width:0;">
                          <div style="font-size:15px;font-weight:650;color:var(--text-primary);">${esc(c.name || c.id)}</div>
                          <div class="muted" style="font-size:12px;margin-top:2px;">
                            CA：${esc(c.issuer || "Let's Encrypt")} · 到期 <span class="mono">${c.expiresAt ? esc(fmtDate(c.expiresAt)) : '—'}</span>
                          </div>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          ${badgeHtml(statusLabel, tone)}
                          ${c.imported ? badgeHtml('导入', 'neutral') : ''}
                          <label class="ol-cert-autorenew-toggle" title="切换此证书的自动续订状态（写前自动备份）">
                            <span>自动续订</span>
                            <span class="switch switch-sm">
                              <input type="checkbox" data-toggle-cert-autorenew="${esc(cid)}" ${c.autoRenew ? 'checked' : ''} ${togglingCert ? 'disabled' : ''} />
                              <span class="switch-thumb"></span>
                            </span>
                          </label>
                        </div>
                      </div>

                      <div style="display:flex;gap:5px;flex-wrap:wrap;">
                        ${
                          domains.length
                            ? domains
                                .map(
                                  (dm) =>
                                    `<button type="button" class="badge badge-neutral mono" data-copy-target="${esc(dm)}" title="点击复制域名" style="cursor:pointer;">${esc(dm)}</button>`
                                )
                                .join('')
                            : '<span class="muted" style="font-size:11.5px;">无 SAN 域名信息</span>'
                        }
                      </div>

                      <div class="muted" style="font-size:11.5px;">
                        上次检查：${c.lastAttempt ? esc(fmtRelative(c.lastAttempt)) : '暂无记录'}
                      </div>
                    </div>
                  </div>

                  <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:12px;border-top:1px solid var(--border);margin-top:auto;">
                    <button type="button" class="btn btn-tonal btn-sm" data-filter-by-cert="${esc(cid)}"
                      title="点击跳回反代服务并筛选绑定此证书的规则">
                      <span style="width:13px;height:13px;display:inline-flex;">${ICONS.link}</span>
                      <span>已绑定 ${boundCount} 个服务</span>
                    </button>

                    <button type="button" class="btn btn-primary btn-sm" data-renew-cert="${esc(cid)}" ${renewing ? 'disabled' : ''}>
                      ${renewing ? '续签中…' : '↻ 立即续签'}
                    </button>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  function renderDdnsAndBackupsStageHtml() {
    const ddns = Array.isArray(state.data?.ddns) ? state.data.ddns : [];
    const backups = Array.isArray(state.data?.backups) ? state.data.backups : [];

    const ddnsContent = ddns.length
      ? `<div class="bento-grid-3">
          ${ddns
            .map((item) => {
              const ok =
                item.status === 'ok' ||
                item.status === 'synced' ||
                item.status === 'success' ||
                (item.enabled !== false && item.status !== 'error');
              const domains = Array.isArray(item.domains) ? item.domains.join(', ') : item.domain || item.name || '—';
              const ipVal = item.ip || item.currentIp || item.lastIp || '—';
              const recType = item.recordType || item.ipVersion || item.type || 'A';
              const provider = item.provider || item.dnsProvider || 'DNS';

              return `
                <article class="bento-card reveal-item" style="padding:16px;display:flex;flex-direction:column;gap:12px;">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                    <div style="min-width:0;">
                      <div class="mono truncate" style="font-size:14px;font-weight:650;color:var(--text-primary);" title="${esc(domains)}">${esc(domains)}</div>
                      ${item.name && item.name !== domains ? `<div class="muted" style="font-size:11.5px;margin-top:2px;">${esc(item.name)}</div>` : ''}
                    </div>
                    <span class="badge badge-${ok ? 'ok' : 'danger'}" style="display:inline-flex;align-items:center;gap:5px;">
                      <span class="pulse-dot ${ok ? 'ok' : 'danger'}"></span>
                      ${esc(ok ? (item.status === 'synced' ? '已同步' : item.status || '正常') : item.status || '异常')}
                    </span>
                  </div>

                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;border-radius:10px;background:var(--bg-tonal);border:1px solid var(--border-subtle);">
                    <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                      ${badgeHtml(recType, 'accent')}
                      <span class="mono truncate" style="font-size:12.5px;font-weight:600;color:var(--text-primary);" title="${esc(ipVal)}">${esc(ipVal)}</span>
                    </div>
                    <button type="button" class="btn btn-ghost btn-icon btn-sm" data-copy-btn data-copy-value="${esc(ipVal)}"
                      data-copy-label="已复制解析 IP：${esc(ipVal)}" title="复制 IP" style="width:26px;height:26px;padding:0;">
                      ${ICONS.copy}
                    </button>
                  </div>

                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;">
                    ${badgeHtml(provider, 'neutral')}
                    <span class="muted">同步于 ${item.updatedAt || item.lastUpdatedAt ? esc(fmtRelative(item.updatedAt || item.lastUpdatedAt)) : '—'}</span>
                  </div>
                  ${item.lastError ? `<div class="text-danger" style="font-size:11.5px;">${esc(item.lastError)}</div>` : ''}
                </article>
              `;
            })
            .join('')}
        </div>`
      : `<div class="bento-card" style="padding:24px;">${emptyStateHtml({
          title: '暂无 DDNS 条目',
          desc: '当前 OpenLucky 未配置动态域名解析任务。',
        })}</div>`;

    const snapshotsContent = backups.length
      ? `<div style="display:flex;flex-direction:column;">
          ${backups
            .map((b, idx) => {
              const reasonMeta = formatBackupReason(b.reason);
              return `
                <div class="reveal-item" style="display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 16px;${idx > 0 ? 'border-top:1px solid var(--border);' : ''}flex-wrap:wrap;">
                  <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1;">
                    <span style="width:8px;height:8px;border-radius:50%;background:${idx === 0 ? 'var(--ok)' : 'var(--accent)'};flex-shrink:0;"></span>
                    <div style="min-width:0;flex:1;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        ${badgeHtml(reasonMeta.label, reasonMeta.tone)}
                        <button type="button" class="mono truncate" data-copy-target="${esc(b.filename)}"
                          title="点击复制快照文件名" style="font-size:12.5px;font-weight:600;color:var(--text-primary);padding:0;text-align:left;">
                          ${esc(b.filename)}
                        </button>
                      </div>
                      <div class="muted" style="font-size:11.5px;margin-top:3px;">
                        ${b.createdAt ? `${esc(fmtDate(b.createdAt))} · ${esc(fmtRelative(b.createdAt))}` : '—'}
                      </div>
                    </div>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                    <span class="mono muted" style="font-size:12px;">${esc(fmtBytes(b.sizeBytes || 0))}</span>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>`
      : `<div style="padding:24px;">${emptyStateHtml({
          title: '暂无备份快照',
          desc: '每次新增、修改、启停或删除反代规则前，系统均会自动导出 OpenLucky 全量配置快照。',
        })}</div>`;

    return `
      <div style="display:flex;flex-direction:column;gap:22px;">
        <section style="display:flex;flex-direction:column;gap:12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-size:15px;font-weight:650;color:var(--text-primary);">DDNS 动态解析监控</div>
              <div class="muted" style="font-size:12px;margin-top:2px;">只读同步状态；修改 DNS 服务商凭据请前往 OpenLucky 原生后台</div>
            </div>
            ${badgeHtml(`${ddns.length} 条记录`, 'neutral')}
          </div>
          ${ddnsContent}
        </section>

        <section id="ol-snapshots-section" style="display:flex;flex-direction:column;gap:12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-size:15px;font-weight:650;color:var(--text-primary);">写前自动备份快照时间线</div>
              <div class="muted" style="font-size:12px;margin-top:2px;">已留存 ${backups.length} / 30 份</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="btn-manual-backup-stage" ${state.backingUp ? 'disabled' : ''}>
              ${state.backingUp ? '正在备份…' : `${OL_SVG_SAVE}<span>立即备份</span>`}
            </button>
          </div>
          <div class="bento-card" style="padding:0;overflow:hidden;">
            ${snapshotsContent}
          </div>
        </section>
      </div>
    `;
  }

  function renderStage() {
    if (destroyed) return;
    const stageEl = containerEl.querySelector('#ol-stage');
    if (!stageEl) return;

    if (state.activeTab === 'rules') {
      stageEl.innerHTML = renderRulesStageHtml();
    } else if (state.activeTab === 'waf') {
      stageEl.innerHTML = renderWafStageHtml();
    } else if (state.activeTab === 'certs') {
      stageEl.innerHTML = renderCertsStageHtml();
    } else {
      stageEl.innerHTML = renderDdnsAndBackupsStageHtml();
    }

    stageEl.querySelectorAll('.reveal-item').forEach((el) => el.classList.add('revealed'));
    // Sync indeterminate checkbox properties (HTML attribute alone doesn't set DOM property)
    stageEl.querySelectorAll('input.ol-chk[data-indeterminate="1"]').forEach((chk) => {
      chk.indeterminate = true;
    });

    if(state.activeTab==='rules' && ['cards','paired'].includes(state.viewMode)){paginateElements(stageEl,'[data-service-domain].ol-row,article[data-service-domain]','rule-cards-'+state.viewMode,pageMemory,'反代服务分页');}
    if(state.activeTab==='certs'){paginateElements(stageEl,'.bento-grid-2 > article','certs',pageMemory,'证书分页');}
    if(state.activeTab==='ddns') {
      const snap=stageEl.querySelector('#ol-snapshots-section .bento-card');
      if(snap) paginateElements(snap, '.reveal-item','snapshots',pageMemory,'备份快照分页');
      const grid=stageEl.querySelector('.bento-grid-3');
      if(grid) paginateElements(grid.parentElement,'.bento-grid-3 > article','ddns',pageMemory,'DDNS 分页');
    }
    stageEl.querySelectorAll('[data-rules-pager]').forEach(el=>{
      const key='rules-'+el.dataset.rulesPager,p=pageMemory[key];
      bindPager(el,p,(page,size)=>{pageMemory[key]={...p,page,size};renderStage();});
    });
    bindStageEvents(stageEl);
    renderBatchBar();

    if (state.activeTab === 'certs' && state.highlightCertId) {
      const targetCard = stageEl.querySelector(`[data-cert-card-id="${CSS.escape(state.highlightCertId)}"]`);
      if (targetCard) {
        targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => {
          if (destroyed) return;
          state.highlightCertId = '';
          targetCard.classList.remove('is-highlighted');
          targetCard.style.borderColor = '';
          targetCard.style.boxShadow = '';
        }, 2800);
      } else {
        state.highlightCertId = '';
      }
    }
  }

  /* --------------------------------------------------------------------------
   * Stage Event Bindings
   * -------------------------------------------------------------------------- */
  function bindStageEvents(stageEl) {
    anomalyPreviewCleanup?.();
    anomalyPreviewCleanup = bindAnomalyPreviews(stageEl);
    stageEl.querySelectorAll('[data-toggle-access-domain]').forEach(button => button.addEventListener('click', async event => {
      event.stopPropagation();
      const domain = button.dataset.toggleAccessDomain;
      const side = button.dataset.accessSide;
      if (togglingAccessDomains.has(domain)) return;
      const pair = computePairedDomains().find(p => p.domain === domain);
      const rule = side === 'home' ? pair?.homeRule : pair?.defaultRule;
      if (!rule) { openRouteDrawer({pair, completeSide:side, focusSide:side}); return; }
      await saveSiteAccess(pair, { [side === 'home' ? 'lanEnabled' : 'publicEnabled']: !rule.enabled });
    }));

    stageEl.querySelectorAll('[data-anomaly-host]').forEach(b=>b.addEventListener('click',()=>{
      sessionStorage.setItem('homenet.logHost',b.dataset.anomalyHost);location.hash='/logs';
    }));
    stageEl.querySelectorAll('[data-toggle-site-domain]').forEach(input => input.addEventListener('change', () => {
      const pair = computePairedDomains().find(p => p.domain === input.dataset.toggleSiteDomain);
      if (!pair) return;
      const current = Boolean(pair.defaultRule?.enabled || pair.homeRule?.enabled);
      const next = input.checked;
      input.checked = current;
      saveSiteAccess(pair, {
        ...(pair.defaultRule ? {publicEnabled:next} : {}),
        ...(pair.homeRule ? {lanEnabled:next} : {}),
      });
    }));
    bindPopoverMenus(stageEl);

    const pairs = computePairedDomains();
    const pairByDomain = getPairMap(pairs);
    const rules = getWebRules();
    const ruleById = new Map(rules.map((r) => [String(r.id), r]));

    // Stop propagation helper for interactive controls inside collapsible headers
    stageEl.querySelectorAll('[data-stop-toggle]').forEach((el) => {
      el.addEventListener('click', (e) => e.stopPropagation());
    });

    // Empty state actions
    stageEl.querySelector('#btn-reset-filters')?.addEventListener('click', () => {
      state.search = '';
      state.groupFilter = 'all';
      state.scenarioFilter = 'all';
      state.certFilter = '';
      const input = containerEl.querySelector('#ol-search');
      if (input) input.value = '';
      updateShellChrome();
      renderStage();
    });
    stageEl.querySelector('#btn-empty-add-route')?.addEventListener('click', () => {
      openRouteDrawer({ mode: 'create' });
    });

    // Manual backup inside DDNS/Snapshots stage
    stageEl.querySelector('#btn-manual-backup-stage')?.addEventListener('click', triggerManualBackup);

    // Table-level "+ 新增公网规则" / "+ 新增内网规则"
    stageEl.querySelectorAll('[data-add-side-rule]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const side = btn.getAttribute('data-add-side-rule') === 'home' ? 'home' : 'default';
        openRouteDrawer({
          mode: 'create',
          prefill: {
            hasDefault: side === 'default',
            hasHome: side === 'home',
          },
        });
      });
    });

    // Collapse / expand main WAN or LAN table
    stageEl.querySelectorAll('[data-toggle-table]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-add-side-rule]')) return;
        e.stopPropagation();
        const side = el.getAttribute('data-toggle-table');
        if (!side) return;
        const card = stageEl.querySelector(`.ol-table-card[data-table-side="${CSS.escape(side)}"]`);
        if (state.collapsedTables.has(side)) {
          state.collapsedTables.delete(side);
          card?.classList.remove('is-collapsed');
        } else {
          state.collapsedTables.add(side);
          card?.classList.add('is-collapsed');
        }
        refreshCollapseAllButton();
      });
    });

    // Collapse / expand group or host IP subsections
    stageEl.querySelectorAll('[data-toggle-subsec]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-stop-toggle]')) return;
        const key = el.getAttribute('data-toggle-subsec');
        if (!key) return;
        const wrap = el.closest('[data-subsec-key]');
        if (state.collapsedSections.has(key)) {
          state.collapsedSections.delete(key);
          wrap?.classList.remove('is-collapsed');
          el.setAttribute('aria-expanded', 'true');
        } else {
          state.collapsedSections.add(key);
          wrap?.classList.add('is-collapsed');
          el.setAttribute('aria-expanded', 'false');
        }
        refreshCollapseAllButton();
      });
    });

    // Sortable column headers
    stageEl.querySelectorAll('[data-ol-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-ol-sort') || 'domain';
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortKey = key;
          state.sortDir = 'asc';
        }
        renderStage();
      });
    });

    // Row selection checkboxes (individual rule)
    stageEl.querySelectorAll('[data-select-rule]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.getAttribute('data-select-rule');
        if (!id) return;
        if (chk.checked) state.selectedRuleIds.add(id);
        else state.selectedRuleIds.delete(id);
        renderStage();
      });
    });

    // Paired-row selection checkbox (both rules of a domain)
    stageEl.querySelectorAll('[data-select-pair]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const domain = chk.getAttribute('data-select-pair');
        const pair = pairByDomain.get(domain);
        if (!pair) return;
        const ids = [pair.defaultRule, pair.homeRule].filter(Boolean).map((r) => String(r.id));
        ids.forEach((id) => {
          if (chk.checked) state.selectedRuleIds.add(id);
          else state.selectedRuleIds.delete(id);
        });
        renderStage();
      });
    });

    // Table / Subsection select-all checkboxes
    stageEl.querySelectorAll('[data-select-scope]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const scope = chk.getAttribute('data-select-scope') || '';
        const shouldSelect = chk.checked;
        let idsToToggle = [];

        if (scope === 'table:default' || scope === 'table:home') {
          const side = scope.split(':')[1];
          idsToToggle = filterRulesByListener(side).map((r) => String(r.id));
        } else if (scope === 'paired:all') {
          idsToToggle = filterPairs(pairs).flatMap((p) =>
            [p.defaultRule, p.homeRule].filter(Boolean).map((r) => String(r.id))
          );
        } else if (scope.startsWith('subsec:')) {
          const secKey = scope.slice('subsec:'.length);
          const wrap = stageEl.querySelector(`[data-subsec-key="${CSS.escape(secKey)}"]`);
          if (wrap) {
            wrap.querySelectorAll('[data-select-rule]').forEach((c) => {
              const id = c.getAttribute('data-select-rule');
              if (id) idsToToggle.push(id);
            });
            wrap.querySelectorAll('[data-select-pair]').forEach((c) => {
              const dom = c.getAttribute('data-select-pair');
              const p = pairByDomain.get(dom);
              if (p) {
                [p.defaultRule, p.homeRule].filter(Boolean).forEach((r) => idsToToggle.push(String(r.id)));
              }
            });
          }
        }

        idsToToggle.forEach((id) => {
          if (shouldSelect) state.selectedRuleIds.add(id);
          else state.selectedRuleIds.delete(id);
        });
        renderStage();
      });
    });

    // Transient ✓ copy icon buttons
    stageEl.querySelectorAll('[data-copy-btn]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const val = btn.getAttribute('data-copy-value') || '';
        const lbl = btn.getAttribute('data-copy-label') || '已复制到剪贴板';
        const ok = await copyText(val, lbl);
        if (ok) flashCopyFeedback(btn);
      });
    });

    // Clickable domain copy
    stageEl.querySelectorAll('[data-copy-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.getAttribute('data-copy-url') || '';
        copyText(url, `已复制 ${url}`);
      });
    });

    // Clickable target / host / SAN / filename copy
    stageEl.querySelectorAll('[data-copy-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-copy-target') || '';
        if (val && val !== '—') copyText(val, `已复制 ${val}`);
      });
    });

    // Jump from cert pill -> SSL Certs Tab & highlight
    stageEl.querySelectorAll('[data-jump-cert]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cid = btn.getAttribute('data-jump-cert') || '';
        state.highlightCertId = cid;
        switchTab('certs');
      });
    });

    // Reverse filter from SSL Cert Card -> Rules Tab filtered by cert
    stageEl.querySelectorAll('[data-filter-by-cert]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cid = btn.getAttribute('data-filter-by-cert') || '';
        state.certFilter = cid;
        state.groupFilter = 'all';
        state.scenarioFilter = 'all';
        state.activeTab = 'rules';
        updateShellChrome();
        renderStage();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    // Independent per-rule WAF zero-downtime toggle buttons (in WAN/LAN tables, Paired, Cards & WAF Tab)
    stageEl.querySelectorAll('[data-toggle-waf-rule]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-toggle-waf-rule');
        const nextEnable = btn.getAttribute('data-waf-next') === '1';
        if (id) toggleRuleWaf(id, nextEnable);
      });
    });

    // WAF Hero -> Navigate to Logs Center
    stageEl.querySelector('#btn-waf-goto-logs')?.addEventListener('click', () => {
      if (typeof ctx?.navigate === 'function') {
        ctx.navigate('logs');
      } else if (typeof store?.navigate === 'function') {
        store.navigate('logs');
      } else {
        window.location.hash = '#/logs';
      }
    });

    // WAF Route Table -> Jump to Rules Tab
    stageEl.querySelectorAll('[data-waf-goto-rules]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const side = btn.getAttribute('data-waf-goto-rules');
        if (side === 'home' && state.viewMode === 'wan-only') {
          state.viewMode = 'dual-tables';
        } else if (side === 'default' && state.viewMode === 'lan-only') {
          state.viewMode = 'dual-tables';
        }
        switchTab('rules');
      });
    });

    // SSL Cert Auto-Renew Policy Save & Immediate Check
    stageEl.querySelector('#btn-save-cert-policy')?.addEventListener('click', () => {
      const enabledEl = stageEl.querySelector('#ol-cert-policy-enabled');
      const daysEl = stageEl.querySelector('#ol-cert-policy-days');
      saveCertPolicy(Boolean(enabledEl?.checked), Number(daysEl?.value));
    });

    stageEl.querySelector('#btn-check-cert-autorenew')?.addEventListener('click', () => {
      runCertAutoRenewCheck(false);
    });

    // Per-Certificate Auto-Renew iOS Switch
    stageEl.querySelectorAll('[data-toggle-cert-autorenew]').forEach((input) => {
      input.addEventListener('change', () => {
        const cid = input.getAttribute('data-toggle-cert-autorenew');
        if (cid) toggleCertAutoRenew(cid, Boolean(input.checked), input);
      });
    });

    // Renew SSL certificate
    stageEl.querySelectorAll('[data-renew-cert]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-renew-cert');
        if (!id || state.renewingCertIds.has(id)) return;
        state.renewingCertIds.add(id);
        renderStage();
        try {
          const res = await apiPost(`/api/openlucky/certificates/${encodeURIComponent(id)}/renew`, {});
          toast(formatBackupToast('已触发证书续签任务', res?.backupFile), 'ok');
          await fetchOverview(true);
        } catch (err) {
          toast(err?.message || '证书续签失败', 'danger');
        } finally {
          state.renewingCertIds.delete(id);
          if (!destroyed) renderStage();
        }
      });
    });

    // Clickable service avatar -> IconHub quick picker drawer
    stageEl.querySelectorAll('[data-pick-domain-icon]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isPluginEnabled('iconhub')) return;
        const domain = btn.getAttribute('data-pick-domain-icon') || '';
        if (domain) openDomainIconPickerDrawer(domain, pairByDomain.get(domain) || null);
      });
    });

    // Clickable Homepage badge -> jump to #/homepage and highlight card
    stageEl.querySelectorAll('[data-jump-homepage-svc]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isPluginEnabled('portal')) return;
        const serviceId = btn.getAttribute('data-jump-homepage-svc') || '';
        const domain = btn.getAttribute('data-jump-homepage-domain') || '';
        try {
          sessionStorage.setItem(HOMEPAGE_FOCUS_KEY, JSON.stringify({ serviceId, domain }));
        } catch {}
        if (typeof ctx?.navigate === 'function') {
          ctx.navigate('homepage');
        } else {
          store.navigate('homepage');
        }
      });
    });

    // Focused rule edit (from WAN/LAN tables) -> opens drawer highlighting this side & linkable to sibling
    stageEl.querySelectorAll('[data-edit-rule-domain]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const domain = btn.getAttribute('data-edit-rule-domain') || '';
        const side = btn.getAttribute('data-edit-rule-side') || '';
        const pair = pairByDomain.get(domain);
        if (pair) openRouteDrawer({ mode: 'edit', pair, focusSide: side });
      });
    });

    // Dual-route aggregated edit drawer
    stageEl.querySelectorAll('[data-config-domain]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const domain = btn.getAttribute('data-config-domain') || '';
        const pair = pairByDomain.get(domain);
        if (pair) openRouteDrawer({ mode: 'edit', pair });
      });
    });

    // Quick-complete missing listener slot
    stageEl.querySelectorAll('[data-quick-complete-domain]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const domain = btn.getAttribute('data-quick-complete-domain') || '';
        const side = btn.getAttribute('data-quick-complete-side') || 'home';
        const pair = pairByDomain.get(domain);
        if (pair) openRouteDrawer({ mode: 'edit', pair, completeSide: side, focusSide: side });
      });
    });

    // Optimistic Apple Switch toggle with automatic rollback on failure
    stageEl.querySelectorAll('[data-toggle-rule]').forEach((input) => {
      input.addEventListener('change', async () => {
        const id = input.getAttribute('data-toggle-rule');
        if (!id || togglingRuleIds.has(id)) {
          input.checked = !input.checked;
          return;
        }
        const rule = ruleById.get(String(id));
        if (!rule) return;

        const nextEnabled = input.checked;
        const prevEnabled = rule.enabled;
        togglingRuleIds.add(id);

        // Optimistic UI updates (works for single-rule row, paired row, and card!)
        rule.enabled = nextEnabled;

        const singleRow = input.closest('[data-rule-row-id]');
        if (singleRow) {
          singleRow.classList.toggle('is-disabled', !nextEnabled);
          const dot = singleRow.querySelector('[data-row-dot]');
          if (dot) dot.className = `pulse-dot ${nextEnabled ? 'ok' : 'muted'}`;
        }

        const entryEl = input.closest('[data-entry-rule-id]');
        if (entryEl) {
          entryEl.querySelector('[data-entry-body]')?.classList.toggle('is-off', !nextEnabled);
        }

        const trackEl = input.closest('.route-track');
        if (trackEl) {
          trackEl.classList.toggle('is-off', !nextEnabled);
          trackEl.style.opacity = nextEnabled ? '' : '0.56';
        }

        const serviceEl = input.closest('[data-service-domain]');
        if (serviceEl) {
          const dom = serviceEl.getAttribute('data-service-domain');
          const pair = pairByDomain.get(dom);
          if (pair) {
            const present = [pair.defaultRule, pair.homeRule].filter(Boolean);
            const onCnt = present.filter((r) => r.enabled).length;
            const dot = serviceEl.querySelector('[data-card-dot]');
            if (dot) {
              dot.className = `pulse-dot ${onCnt === 0 ? 'muted' : onCnt < present.length ? 'warn' : 'ok'}`;
            }
            serviceEl.classList.toggle('is-disabled', onCnt === 0);
            if (serviceEl.classList.contains('bento-card')) {
              serviceEl.style.opacity = onCnt === 0 ? '0.74' : '';
            }
          }
        }

        try {
          const res = await apiPut(`/api/openlucky/web/${encodeURIComponent(id)}`, {
            ...rule,
            enabled: nextEnabled,
          });
          toast(formatBackupToast(nextEnabled ? '规则已启用' : '规则已停用', res?.backupFile), 'ok');
          await fetchOverview(true);
        } catch (err) {
          // Rollback
          rule.enabled = prevEnabled;
          input.checked = prevEnabled;
          if (singleRow) {
            singleRow.classList.toggle('is-disabled', !prevEnabled);
            const dot = singleRow.querySelector('[data-row-dot]');
            if (dot) dot.className = `pulse-dot ${prevEnabled ? 'ok' : 'muted'}`;
          }
          if (entryEl) {
            entryEl.querySelector('[data-entry-body]')?.classList.toggle('is-off', !prevEnabled);
          }
          if (trackEl) {
            trackEl.classList.toggle('is-off', !prevEnabled);
            trackEl.style.opacity = prevEnabled ? '' : '0.56';
          }
          toast(err?.message || '切换规则启停失败，已自动回滚', 'danger');
        } finally {
          togglingRuleIds.delete(id);
        }
      });
    });

    // Popover menu actions
    stageEl.querySelectorAll('[data-menu-action]').forEach((item) => {
      item.addEventListener('click', async () => {
        const action = item.getAttribute('data-menu-action');
        const domain = item.getAttribute('data-domain') || '';
        const ruleId = item.getAttribute('data-rule-id') || '';
        const targetVal = item.getAttribute('data-target') || '';
        const menu = item.closest('.popover-menu');
        menu?.classList.remove('open', 'align-left', 'open-up');

        const pair = pairByDomain.get(domain);

        if (action === 'copy-url' && domain) {
          copyText(`https://${domain}`, `已复制 https://${domain}`);
          return;
        }

        if (action === 'copy-target' && targetVal) {
          copyText(targetVal, `已复制 ${targetVal}`);
          return;
        }

        if ((action === 'enable-all' || action === 'disable-all') && pair) {
          const targetEnabled = action === 'enable-all';
          const targets = [pair.defaultRule, pair.homeRule].filter((r) => r && r.enabled !== targetEnabled);
          if (!targets.length) return;
          try {
            let lastBackup = '';
            for (const r of targets) {
              const res = await apiPut(`/api/openlucky/web/${encodeURIComponent(r.id)}`, {
                ...r,
                enabled: targetEnabled,
              });
              if (res?.backupFile) lastBackup = res.backupFile;
            }
            toast(
              formatBackupToast(
                `${cleanServiceTitle(pair)} 已${targetEnabled ? '全部启用' : '全部停用'}`,
                lastBackup
              ),
              'ok'
            );
            await fetchOverview(true);
          } catch (err) {
            toast(err?.message || '批量切换状态失败', 'danger');
          }
          return;
        }

        if (action === 'clone-rule' && ruleId) {
          const rule = ruleById.get(String(ruleId));
          if (!rule) return;
          const lst = normalizeListener(rule);
          const sec = getRuleSecurity(rule);
          openRouteDrawer({
            mode: 'create',
            prefill: {
              name: `${stripListenerSuffix(rule.name) || rule.domain || 'Service'} Copy`,
              domain: '',
              groupId: rule.groupId || rule.group_id || '',
              certificateId: rule.certificateId || rule.certificate_id || '',
              hasDefault: lst === 'default',
              hasHome: lst === 'home',
              defaultTarget: rule.target || '',
              homeTarget: rule.target || '',
              sanitizeLanAuthHeader: sec.sanitize,
              waf: sec.waf,
              sso: sec.sso,
              httpsRedirect: rule.httpsRedirect !== false,
              preserveHost: rule.preserveHost !== false,
              options: rule.options || {},
            },
          });
          return;
        }

        if (action === 'clone' && pair) {
          const defSec = getRuleSecurity(pair.defaultRule);
          openRouteDrawer({
            mode: 'create',
            prefill: {
              name: `${cleanServiceTitle(pair)} Copy`,
              domain: '',
              groupId: pair.groupId || '',
              certificateId: pair.certificateId || '',
              hasDefault: Boolean(pair.defaultRule),
              hasHome: Boolean(pair.homeRule),
              defaultTarget: pair.defaultRule?.target || pair.homeRule?.target || '',
              homeTarget: pair.homeRule?.target || pair.defaultRule?.target || '',
              sanitizeLanAuthHeader: defSec.sanitize,
              waf: defSec.waf,
              sso: defSec.sso,
              httpsRedirect: (pair.defaultRule || pair.homeRule)?.httpsRedirect !== false,
              preserveHost: (pair.defaultRule || pair.homeRule)?.preserveHost !== false,
              options: (pair.defaultRule || pair.homeRule)?.options || {},
            },
          });
          return;
        }

        if (action === 'delete-rule' && ruleId) {
          const rule = ruleById.get(String(ruleId));
          if (rule) await deleteSingleRule(rule);
          return;
        }

        if (action === 'delete-service' && pair) {
          await deleteWholeService(pair);
        }
      });
    });
  }

  /* --------------------------------------------------------------------------
   * Write Operations: WAF Toggle, Cert Policy/Auto-Renew, Backup & Delete
   * -------------------------------------------------------------------------- */
  async function saveSiteAccess(pair, changes) {
    const domain = pair.domain;
    if (togglingAccessDomains.has(domain)) return;
    const site = state.data?.sites?.find(s => s.domain === domain);
    togglingAccessDomains.add(domain);
    renderStage();
    try {
      await apiPatch(`/api/openlucky/sites/${encodeURIComponent(domain)}`, { ...changes, ...(site?.revision ? {revision:site.revision} : {}) });
      toast(`${domain} 访问权限已保存`, 'ok');
      await fetchOverview(true);
    } catch (error) {
      toast(error?.message || '保存失败，访问状态未修改', 'danger');
      await fetchOverview(true);
    } finally {
      togglingAccessDomains.delete(domain);
      if (!destroyed) renderStage();
    }
  }

  async function toggleRuleWaf(ruleId, enableWaf, { onAfterSuccess } = {}) {
    const id = String(ruleId || '');
    if (!id || togglingWafRuleIds.has(id)) return null;

    const rule = getWebRules().find((r) => String(r.id) === id);
    const domain = rule?.domain || id;
    const sideLabel = normalizeListener(rule) === 'home' ? '内网 home' : '公网 default';

    togglingWafRuleIds.add(id);
    if (!destroyed) renderStage();

    try {
      const res = await apiPost(`/api/openlucky/web/${encodeURIComponent(id)}/toggle-waf`, {
        enableWaf: Boolean(enableWaf),
      });
      const actionMsg = enableWaf
        ? `已为 ${domain}（${sideLabel}）开启 WAF 防护`
        : `已为 ${domain}（${sideLabel}）关闭 WAF（已切回直连）`;
      toast(formatBackupToast(actionMsg, res?.backupFile), 'ok');
      await fetchOverview(true);
      if (typeof onAfterSuccess === 'function') onAfterSuccess(res);
      return res;
    } catch (err) {
      const rawMsg = String(err?.message || '切换 WAF 状态失败');
      if (rawMsg.includes('WAF_SYNC_URL') || rawMsg.includes('只读')) {
        toast(`只读 WAF 模式：${rawMsg}`, 'warn');
      } else {
        toast(rawMsg, 'danger');
      }
      return null;
    } finally {
      togglingWafRuleIds.delete(id);
      if (!destroyed) renderStage();
    }
  }

  async function toggleCertAutoRenew(certId, nextAutoRenew, inputEl = null) {
    const cid = String(certId || '');
    if (!cid || togglingCertIds.has(cid)) {
      if (inputEl) inputEl.checked = !nextAutoRenew;
      return;
    }
    const cert = (state.data?.certificates || []).find((c) => String(c.id) === cid);
    const certName = cert?.name || cid;

    togglingCertIds.add(cid);
    if (inputEl) inputEl.disabled = true;

    try {
      const res = await apiPut(`/api/openlucky/certificates/${encodeURIComponent(cid)}`, {
        autoRenew: Boolean(nextAutoRenew),
      });
      toast(
        formatBackupToast(
          `证书「${certName}」已${nextAutoRenew ? '开启' : '关闭'}自动续订`,
          res?.backupFile
        ),
        'ok'
      );
      await fetchOverview(true);
    } catch (err) {
      if (inputEl) inputEl.checked = !nextAutoRenew;
      toast(err?.message || '切换证书自动续订失败，已自动回滚', 'danger');
    } finally {
      togglingCertIds.delete(cid);
      if (!destroyed) renderStage();
    }
  }

  async function saveCertPolicy(enabled, rawDays) {
    if (state.certPolicySaving) return;
    const parsedDays = Number(rawDays);
    if (!Number.isFinite(parsedDays) || parsedDays < 3 || parsedDays > 60) {
      toast('提前续签天数需设置在 3 ~ 60 天之间', 'warn');
      return;
    }
    const certRenewBeforeDays = Math.round(parsedDays);
    state.certPolicySaving = true;
    renderStage();
    try {
      const res = await apiPatch('/api/openlucky/certificates/policy', {
        certAutoRenewEnabled: Boolean(enabled),
        certRenewBeforeDays,
      });
      if (state.data && res?.certPolicy) {
        state.data.certPolicy = res.certPolicy;
      }
      toast(
        `已保存证书自动续订策略：${enabled ? `开启（到期前 ${certRenewBeforeDays} 天）` : '已暂停后台守护'}`,
        'ok'
      );
      await fetchOverview(true);
    } catch (err) {
      toast(err?.message || '保存证书续订策略失败', 'danger');
    } finally {
      state.certPolicySaving = false;
      if (!destroyed) renderStage();
    }
  }

  async function runCertAutoRenewCheck(force = false) {
    if (state.certChecking) return;
    state.certChecking = true;
    renderStage();
    try {
      const res = await apiPost('/api/openlucky/certificates/auto-renew-check', {
        force: Boolean(force),
      });
      state.lastAutoRenewResult = res || null;
      const checked = Number(res?.checked || 0);
      const renewedCnt = Array.isArray(res?.renewed) ? res.renewed.length : Number(res?.renewed || 0);
      const skippedArr = Array.isArray(res?.skipped) ? res.skipped : [];
      const skippedCnt = Array.isArray(res?.skipped) ? skippedArr.length : Number(res?.skipped || 0);
      const cooldownCnt = skippedArr.filter((s) => s?.reason === 'cooldown_12h').length;
      const failedCnt = Array.isArray(res?.failed) ? res.failed.length : Number(res?.failed || 0);

      const summary = `巡检完成：检查 ${checked} 张 · 成功续签 ${renewedCnt} · 跳过 ${skippedCnt}${cooldownCnt > 0 ? `（冷却 ${cooldownCnt}）` : ''} · 失败 ${failedCnt}`;
      toast(summary, failedCnt > 0 ? 'warn' : renewedCnt > 0 ? 'ok' : 'info');
      await fetchOverview(true);
    } catch (err) {
      toast(err?.message || '临期证书巡检失败', 'danger');
    } finally {
      state.certChecking = false;
      if (!destroyed) renderStage();
    }
  }

  async function triggerManualBackup() {
    if (state.backingUp) return;
    state.backingUp = true;
    updateShellChrome();
    if (state.activeTab === 'ddns') renderStage();
    try {
      const res = await apiPost('/api/openlucky/backup', { reason: 'manual' });
      const sizeStr = res?.sizeBytes ? ` (${fmtBytes(res.sizeBytes)})` : '';
      toast(`手动快照成功：${res?.backupFile || '已留存'}${sizeStr}`, 'ok');
      await fetchOverview(true);
    } catch (err) {
      toast(err?.message || '触发快照备份失败', 'danger');
    } finally {
      state.backingUp = false;
      if (!destroyed) {
        updateShellChrome();
        if (state.activeTab === 'ddns') renderStage();
      }
    }
  }

  /* --------------------------------------------------------------------------
   * Quick IconHub Icon Picker Drawer (syncs Gateway Route + Homepage Card)
   * -------------------------------------------------------------------------- */
  function openDomainIconPickerDrawer(domain, pair = null) {
    if (!isPluginEnabled('iconhub')) return;
    const portalEnabled = isPluginEnabled('portal');
    const gatewayEnabled = isPluginEnabled('gateway');
    const cleanDomain = normalizeDomainHost(domain);
    if (!cleanDomain) return;
    const title = pair ? cleanServiceTitle(pair) : cleanDomain;
    const existingGw = gatewayEnabled ? state.gatewayByDomain.get(cleanDomain) || null : null;
    const existingPortal = portalEnabled ? state.portalByDomain.get(cleanDomain) || null : null;
    const currentIcon = existingGw?.icon || existingPortal?.icon || resolveServiceIconUrl(title, cleanDomain) || '';
    const realUpstream = sanitizeGatewayUpstream(
      existingGw?.upstreamUrl ||
        getEffectiveUpstream(pair?.defaultRule) ||
        getEffectiveUpstream(pair?.homeRule) ||
        ''
    );
    const defSec = getRuleSecurity(pair?.defaultRule);
    const icons = state.iconhubIcons || [];
    let q = '';
    let sourceFilter = 'all';

    const syncTargets = [];
    if (gatewayEnabled) syncTargets.push('Web 代理');
    if (portalEnabled) syncTargets.push('Homepage 卡片');

    openDrawer({
      title: `为「${title}」更换图标`,
      subtitle: syncTargets.length
        ? `${cleanDomain} · 选图后自动同步至${syncTargets.join('与')}`
        : cleanDomain,
      width: 560,
      contentHtml: `
        <div class="hp-drawer-stack">
          <div class="hp-drawer-row">
            <input class="input" id="olIconPickSearch" type="text" placeholder="搜索 IconHub 图标名称、分组或标识…" style="flex:1;" />
            <button type="button" class="btn btn-tonal btn-sm" id="olGoIconHubFromPicker">去 IconHub 上传 ↗</button>
          </div>
          <div class="hp-icon-picker-meta">
            <div class="ios-segmented" role="tablist" aria-label="图标来源筛选">
              <button type="button" class="ios-seg-btn active" data-ol-icon-src="all">全部 (${icons.length})</button>
              <button type="button" class="ios-seg-btn" data-ol-icon-src="custom">自定义 (${icons.filter((i) => !i.builtin).length})</button>
              <button type="button" class="ios-seg-btn" data-ol-icon-src="builtin">内置 (${icons.filter((i) => i.builtin).length})</button>
            </div>
            <span class="mono muted" id="olIconPickCount" style="font-size:11.5px;"></span>
          </div>
          <div class="icon-picker-grid" id="olIconPickGrid"></div>
          <div class="hp-drawer-foot">
            <button type="button" class="btn btn-ghost btn-sm" id="olClearIconBtn">清除自定义图标</button>
            <button type="button" class="btn btn-tonal btn-sm" id="olCloseIconPickBtn">关闭</button>
          </div>
        </div>
      `,
      onMount(bodyEl) {
        const gridEl = bodyEl.querySelector('#olIconPickGrid');
        const searchEl = bodyEl.querySelector('#olIconPickSearch');
        const countEl = bodyEl.querySelector('#olIconPickCount');

        const applyPickedIcon = async (nextUrl) => {
          try {
            if (gatewayEnabled) {
              await syncGatewayRouteFields(
                cleanDomain,
                {
                  serviceName: existingGw?.serviceName || title,
                  upstreamUrl: realUpstream,
                  authMode: existingGw?.authMode || (defSec.sso ? 'oidc' : 'direct'),
                  icon: nextUrl,
                },
                existingGw
              );
            }
            let portalCount = 0;
            if (portalEnabled && state.portalByDomain.has(cleanDomain)) {
              const pRes = await syncPortalIconForDomain(cleanDomain, nextUrl);
              portalCount = pRes.count || 0;
              if (pRes.portal?.services) {
                store.set({ portalSummary: { total: pRes.portal.services.length } });
              }
            }
            toast(
              nextUrl
                ? portalCount > 0
                  ? `已更新「${title}」图标，并同步 Homepage 卡片`
                  : `已更新「${title}」图标`
                : `已清除「${title}」自定义图标`,
              'ok'
            );
            closeDrawer(false);
            await fetchOverview(true);
          } catch (err) {
            toast(err?.message || '同步图标失败', 'danger');
          }
        };

        const drawIcons = () => {
          const kw = q.trim().toLowerCase();
          const list = icons.filter((i) => {
            if (sourceFilter === 'custom' && i.builtin) return false;
            if (sourceFilter === 'builtin' && !i.builtin) return false;
            if (!kw) return true;
            return (
              String(i.name || '').toLowerCase().includes(kw) ||
              String(i.slug || '').toLowerCase().includes(kw) ||
              String(i.category || '').toLowerCase().includes(kw)
            );
          });
          if (countEl) countEl.textContent = `${list.length} 项`;
          if (!list.length) {
            gridEl.innerHTML = `<div class="muted" style="grid-column:1/-1;text-align:center;padding:24px;">未找到匹配的图标</div>`;
            return;
          }
          gridEl.innerHTML = list
            .map((ic) => {
              const iconSrc = safeUrl(ic.url, { allowRelative: true });
              if (!iconSrc) return '';
              const selected = currentIcon === ic.url || (ic.legacyUrl && currentIcon === ic.legacyUrl);
              return `
                <button type="button" class="icon-picker-btn ${selected ? 'selected' : ''}" data-ol-pick-url="${esc(iconSrc)}" title="${esc(ic.name)} (${esc(ic.url)})">
                  <img src="${esc(iconSrc)}" alt="${esc(ic.name)}" loading="lazy" />
                  <span>${esc(ic.name)}</span>
                </button>
              `;
            })
            .join('');

          gridEl.querySelectorAll('[data-ol-pick-url]').forEach((btn) => {
            btn.addEventListener('click', () => applyPickedIcon(btn.getAttribute('data-ol-pick-url') || ''));
          });
        };

        bodyEl.querySelectorAll('[data-ol-icon-src]').forEach((btn) => {
          btn.addEventListener('click', () => {
            sourceFilter = btn.getAttribute('data-ol-icon-src') || 'all';
            bodyEl.querySelectorAll('[data-ol-icon-src]').forEach((b) =>
              b.classList.toggle('active', b.getAttribute('data-ol-icon-src') === sourceFilter)
            );
            drawIcons();
          });
        });

        searchEl?.addEventListener('input', () => {
          q = searchEl.value;
          drawIcons();
        });
        bodyEl.querySelector('#olClearIconBtn')?.addEventListener('click', () => applyPickedIcon(''));
        bodyEl.querySelector('#olCloseIconPickBtn')?.addEventListener('click', () => closeDrawer(false));
        bodyEl.querySelector('#olGoIconHubFromPicker')?.addEventListener('click', () => {
          closeDrawer(false);
          if (typeof ctx?.navigate === 'function') ctx.navigate('iconhub');
          else store.navigate('iconhub');
        });

        drawIcons();
        searchEl?.focus();
      },
    });
  }

  function confirmDeleteWithLinkage({ title, message, confirmLabel, domain, isFinalRule }) {
    const cleanDomain = normalizeDomainHost(domain);
    const portalSvc = isPluginEnabled('portal') && isFinalRule && cleanDomain ? state.portalByDomain.get(cleanDomain) : null;
    const gwRoute = isPluginEnabled('gateway') && isFinalRule && cleanDomain ? state.gatewayByDomain.get(cleanDomain) : null;

    if (!portalSvc && !gwRoute) {
      return confirmAction({ title, message, confirmLabel, danger: true }).then((ok) => ({
        confirmed: ok,
        removePortal: false,
      }));
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (confirmed, removePortal = false) => {
        if (settled) return;
        settled = true;
        closeModal(false);
        resolve({ confirmed, removePortal });
      };

      openModal({
        title,
        width: 450,
        contentHtml: `
          <p style="font-size:13.5px;color:var(--text-secondary);line-height:1.65;margin:0;">${esc(message)}</p>
          ${
            portalSvc
              ? `<label class="ol-delete-link-check" style="display:flex;align-items:flex-start;gap:9px;margin-top:14px;padding:10px 12px;border-radius:11px;border:1px solid var(--border);background:var(--bg-tonal);font-size:12.5px;cursor:pointer;">
                  <input type="checkbox" id="olDelRemovePortalChk" checked style="margin-top:2px;" />
                  <span>
                    <strong style="color:var(--text-primary);display:block;">同时移除 Homepage 中关联的卡片</strong>
                    <span class="muted" style="font-size:11.5px;">卡片「${esc(portalSvc.name)}」（${esc(portalSvc.href)}）</span>
                  </span>
                </label>`
              : ''
          }
          ${
            gwRoute
              ? `<div class="muted" style="font-size:11.5px;margin-top:10px;">
                  还将同步清理面板登录代理路由记录（<span class="mono">${esc(cleanDomain)}</span>）。
                </div>`
              : ''
          }
          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:20px;">
            <button class="btn btn-tonal" type="button" id="olDelCancelBtn">取消</button>
            <button class="btn btn-danger" type="button" id="olDelConfirmBtn">${esc(confirmLabel)}</button>
          </div>
        `,
        onMount(bodyEl) {
          bodyEl.querySelector('#olDelCancelBtn')?.addEventListener('click', () => finish(false, false));
          bodyEl.querySelector('#olDelConfirmBtn')?.addEventListener('click', () => {
            const removePortal = Boolean(bodyEl.querySelector('#olDelRemovePortalChk')?.checked);
            finish(true, removePortal);
          });
          document.getElementById('activeModalClose')?.addEventListener('click', () => finish(false, false));
          document.getElementById('activeModalBackdrop')?.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) finish(false, false);
          });
        },
      });
    });
  }

  async function cleanupLinkedResourcesAfterDelete(domain, removePortal) {
    const cleanDomain = normalizeDomainHost(domain);
    if (!cleanDomain) return { gwDeleted: false, portalRemoved: 0 };
    let gwDeleted = false;
    let portalRemoved = 0;

    if (isPluginEnabled('gateway') && state.gatewayByDomain.has(cleanDomain)) {
      try {
        await apiDelete(`/api/gateway/routes/${encodeURIComponent(cleanDomain)}`);
        gwDeleted = true;
      } catch {
        // ignore 404 or non-blocking cleanup errors
      }
    }

    if (removePortal && isPluginEnabled('portal')) {
      try {
        const res = await removePortalCardsByDomain(cleanDomain);
        portalRemoved = res.removed || 0;
        if (res.portal?.services) {
          store.set({ portalSummary: { total: res.portal.services.length } });
        }
      } catch {
        // non-blocking
      }
    }

    return { gwDeleted, portalRemoved };
  }

  async function deleteSingleRule(rule) {
    const lst = normalizeListener(rule);
    const domain = normalizeDomainHost(rule.domain || rule.host || '');
    const pair = computePairedDomains().find((p) => p.domain === domain);
    const hasSibling = lst === 'home' ? Boolean(pair?.defaultRule) : Boolean(pair?.homeRule);
    const isFinalRule = !hasSibling;

    const { confirmed, removePortal } = await confirmDeleteWithLinkage({
      title: `删除${lst === 'home' ? '内网' : '公网'}规则？`,
      message: `域名：${rule.domain || rule.name}（${lst === 'home' ? '内网 home' : '公网 default'}）→ ${rule.target || '—'}。删除前系统将自动导出 OpenLucky 全量配置快照。`,
      confirmLabel: '确认删除',
      domain,
      isFinalRule,
    });
    if (!confirmed) return false;
    try {
      const res = await apiDelete(`/api/openlucky/web/${encodeURIComponent(rule.id)}`);
      state.selectedRuleIds.delete(String(rule.id));
      let extraMsg = '';
      if (isFinalRule) {
        const linked = await cleanupLinkedResourcesAfterDelete(domain, removePortal);
        if (linked.portalRemoved > 0) extraMsg = '，已移除关联 Homepage 卡片';
      }
      toast(
        formatBackupToast(
          `已删除 ${lst === 'home' ? '内网' : '公网'}规则「${rule.domain || rule.name}」${extraMsg}`,
          res?.backupFile
        ),
        'ok'
      );
      await fetchOverview(true);
      return true;
    } catch (err) {
      toast(err?.message || '删除反代规则失败', 'danger');
      return false;
    }
  }

  async function deleteWholeService(pair) {
    const rulesToDel = [pair.defaultRule, pair.homeRule].filter(Boolean);
    if (!rulesToDel.length) return false;
    const title = cleanServiceTitle(pair);
    const { confirmed, removePortal } = await confirmDeleteWithLinkage({
      title: `删除整个服务「${title}」？`,
      message: `将移除 ${pair.domain} 下的全部 ${rulesToDel.length} 条监听规则。每次删除前系统均会自动导出全量配置快照。`,
      confirmLabel: `删除全部 ${rulesToDel.length} 条规则`,
      domain: pair.domain,
      isFinalRule: true,
    });
    if (!confirmed) return false;
    try {
      let lastBackup = '';
      for (const r of rulesToDel) {
        const res = await apiDelete(`/api/openlucky/web/${encodeURIComponent(r.id)}`);
        state.selectedRuleIds.delete(String(r.id));
        if (res?.backupFile) lastBackup = res.backupFile;
      }
      const linked = await cleanupLinkedResourcesAfterDelete(pair.domain, removePortal);
      const extraMsg = linked.portalRemoved > 0 ? '，并同步移除 Homepage 卡片' : '';
      toast(formatBackupToast(`已删除服务「${title}」${extraMsg}`, lastBackup), 'ok');
      await fetchOverview(true);
      return true;
    } catch (err) {
      toast(err?.message || '删除服务失败', 'danger');
      return false;
    }
  }

  /* --------------------------------------------------------------------------
   * Unified Dual-Route / Single-Side Visual Config Drawer
   * -------------------------------------------------------------------------- */
  function openRouteDrawer({ mode = 'create', pair = null, completeSide = '', focusSide = '', prefill = {} } = {}) {
    const portalEnabled = isPluginEnabled('portal');
    const iconhubEnabled = isPluginEnabled('iconhub');
    const gatewayEnabled = isPluginEnabled('gateway');
    const isEdit = mode === 'edit' && Boolean(pair);
    const groups = getSortedGroups();
    const certs = Array.isArray(state.data?.certificates) ? state.data.certificates : [];

    let existingDef = isEdit ? pair.defaultRule : null;
    let existingHome = isEdit ? pair.homeRule : null;
    const focusedRule = focusSide === 'home' ? existingHome : focusSide === 'default' ? existingDef : null;
    const baseRule = focusedRule || existingDef || existingHome || null;
    const baseOpts = normalizeOptsForDiff(baseRule?.options || prefill.options || {});
    const defSec = existingDef
      ? getRuleSecurity(existingDef)
      : {
          sanitize: prefill.sanitizeLanAuthHeader !== undefined ? Boolean(prefill.sanitizeLanAuthHeader) : true,
          viaWaf: false,
          waf: Boolean(prefill.waf),
          sso: Boolean(prefill.sso),
        };

    const initialDomain = isEdit ? pair.domain : prefill.domain || '';
    const initialTitle = isEdit
      ? stripListenerSuffix(focusedRule?.name || pair.defaultRule?.name || pair.homeRule?.name || '') || cleanServiceTitle(pair)
      : prefill.serviceName || prefill.name || '';
    const initialGroupId = isEdit
      ? (focusedRule?.groupId ?? pair.groupId ?? '')
      : prefill.groupId ?? (groups[0]?.id || '');
    const initialCertId =
      (isEdit ? focusedRule?.certificateId || pair.certificateId : prefill.certificateId) ||
      findRecommendedCertId(initialDomain, certs);

    const existingGw = initialDomain ? state.gatewayByDomain.get(normalizeDomainHost(initialDomain)) || null : null;
    const gwUpstreamUrl = state.gatewayMeta.gatewayUpstreamUrl || '';
    const gwCookieDomain = state.gatewayMeta.cookieDomain || '.example.com';
    const lanAutologinConfigured = Boolean(state.gatewayMeta.lanAutologinConfigured);

    const initAuthMode =
      gatewayEnabled && existingGw?.authMode === 'gateway' && existingGw?.enabled
        ? 'gateway'
        : existingGw?.authMode === 'oidc' || defSec.sso
          ? 'oidc'
          : 'direct';

    const initHasDefault = isEdit
      ? Boolean(existingDef) || completeSide === 'default'
      : prefill.hasDefault !== undefined
        ? Boolean(prefill.hasDefault)
        : true;
    const initHasHome = isEdit
      ? Boolean(existingHome) || completeSide === 'home'
      : prefill.hasHome !== undefined
        ? Boolean(prefill.hasHome)
        : true;

    const initDefEnabled = existingDef ? Boolean(existingDef.enabled) : true;
    const initHomeEnabled = existingHome ? Boolean(existingHome.enabled) : true;

    const initDefTarget = existingDef?.target || existingHome?.target || prefill.defaultTarget || prefill.target || '';
    const initHomeTarget = existingHome?.target || existingDef?.target || prefill.homeTarget || prefill.target || '';
    const initGatewayRealUpstream =
      existingGw?.upstreamUrl ||
      (gwUpstreamUrl && normalizeTargetCompare(initDefTarget) === normalizeTargetCompare(gwUpstreamUrl)
        ? (normalizeTargetCompare(initHomeTarget) !== normalizeTargetCompare(gwUpstreamUrl) ? initHomeTarget : '')
        : initDefTarget || initHomeTarget) ||
      prefill.target ||
      '';

    const initSameTarget =
      !(
        initHasDefault &&
        initHasHome &&
        initDefTarget &&
        initHomeTarget &&
        normalizeTargetCompare(initDefTarget) !== normalizeTargetCompare(initHomeTarget)
      );

    const initPreset = initHasDefault && initHasHome ? 'both' : initHasHome ? 'home' : 'default';

    // Linked Homepage card (matched by prefill.portalServiceId or domain)
    const portalGroups = state.portalData?.groups?.length
      ? state.portalData.groups
      : [{ id: 'default', name: '常用服务' }];
    const linkedPortalSvc = portalEnabled
      ? (prefill.portalServiceId &&
          (state.portalData?.services || []).find((s) => s.id === prefill.portalServiceId)) ||
        (initialDomain ? state.portalByDomain.get(normalizeDomainHost(initialDomain)) : null) ||
        null
      : null;
    const initSyncPortal = portalEnabled && (!isEdit || Boolean(linkedPortalSvc) || Boolean(prefill.portalServiceId));
    const initPortalGroupId =
      linkedPortalSvc?.groupId ||
      (prefill.portalGroupId && portalGroups.some((g) => g.id === prefill.portalGroupId)
        ? prefill.portalGroupId
        : null) ||
      portalGroups.find((g) => g.name === (pair?.groupName || ''))?.id ||
      portalGroups[0]?.id ||
      'default';
    const initPortalPinned =
      linkedPortalSvc !== null
        ? Boolean(linkedPortalSvc.pinned)
        : prefill.pinned !== undefined
          ? Boolean(prefill.pinned)
          : true;
    const initPortalDesc = linkedPortalSvc?.description || prefill.description || '';
    const extractPathFromHref = (raw) => {
      try {
        const u = new URL(raw);
        return u.pathname && u.pathname !== '/' ? `${u.pathname}${u.search || ''}` : '/';
      } catch {
        return '/';
      }
    };
    const initPortalPath = linkedPortalSvc?.href
      ? extractPathFromHref(linkedPortalSvc.href)
      : prefill.target
        ? extractPathFromHref(prefill.target)
        : '/';

    // Initial IconHub icon
    const autoMatchedIcon = iconhubEnabled
      ? findBestIconMatch(state.iconhubIcons, {
          name: initialTitle,
          domain: initialDomain,
        })
      : null;
    let selectedIconUrl = iconhubEnabled
      ? safeUrl(prefill.icon || existingGw?.icon || linkedPortalSvc?.icon || '', { allowRelative: true }) ||
        safeUrl(autoMatchedIcon?.url || '', { allowRelative: true }) ||
        ''
      : '';
    let userTouchedIcon = Boolean(iconhubEnabled && (prefill.icon || existingGw?.icon || linkedPortalSvc?.icon));
    let currentAuthMode = initAuthMode;
    let inlineIconPickerOpen = false;

    const renderDrawerWafBarHtml = (rule, side) => {
      if (!rule?.id || side === 'home') return '';
      const isOn = Boolean(rule.viaWaf);
      const busy = togglingWafRuleIds.has(String(rule.id));
      const realUp = rule.wafRealUpstream || '';
      return `
        <div class="ol-drawer-waf-bar ${isOn ? 'is-on' : ''}">
          <div style="display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;font-weight:650;color:var(--text-primary);">
              <span style="display:inline-flex;align-items:center;gap:5px;">${OL_SVG_SHIELD}<span>${isOn ? 'WAF 防护已开启' : 'WAF 防护未开启（当前直连）'}</span></span>
              ${isOn ? badgeHtml('经 WAF 转发', 'ok') : badgeHtml('直连模式', 'neutral')}
            </div>
            <div class="muted mono truncate" style="font-size:11px;" title="${esc(isOn && realUp ? `WAF 入口：${rule.target} → 真实后端：${realUp}` : rule.target || '')}">
              ${
                isOn && realUp
                  ? `真实后端：${esc(realUp)}（入口 ${esc(shortTarget(rule.target))}）`
                  : `当前直连目标：${esc(rule.target || '—')}`
              }
            </div>
          </div>
          <button type="button"
            class="ol-waf-pill ol-waf-chip ${isOn ? 'is-on' : 'is-off'} ${busy ? 'is-busy' : ''}"
            style="${
              isOn
                ? 'display:inline-flex;align-items:center;justify-content:center;gap:5px;width:auto;height:26px;padding:0 10px;border-radius:999px;font-size:11.5px;font-weight:650;white-space:nowrap;flex-shrink:0;background:var(--ok-dim);color:var(--ok-text);border:1px solid var(--ok-border);'
                : 'display:inline-flex;align-items:center;justify-content:center;gap:5px;width:auto;height:26px;padding:0 10px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;flex-shrink:0;background:var(--ios-surface-low, var(--bg-tonal));color:var(--text-secondary);border:1px solid var(--ios-divider, var(--border-subtle));'
            }"
            aria-pressed="${isOn}" aria-label="${isOn ? '关闭 WAF 防护' : '开启 WAF 防护'}" title="${isOn ? '关闭 WAF 防护' : '开启 WAF 防护'}"
            data-drawer-toggle-waf="${esc(rule.id)}"
            data-drawer-waf-side="${side}"
            data-drawer-waf-next="${isOn ? '0' : '1'}"
            ${busy ? 'disabled' : ''}>
            <span class="ol-waf-dot" style="width:6.5px;height:6.5px;border-radius:50%;background:${isOn ? 'var(--ok)' : 'currentColor'};${isOn ? '' : 'opacity:0.45;'}flex-shrink:0;" aria-hidden="true"></span>
            <span>${isOn ? 'WAF 已开' : '开启 WAF'}</span>
          </button>
        </div>
      `;
    };

    const defPanelHtml = `
      <div id="ol-panel-default" style="padding:12px 13px;border-radius:13px;border:${focusSide === 'default' ? '1.5px solid var(--ok)' : '1px solid var(--ok-border)'};background:rgba(16,185,129,0.04);display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div style="display:flex;align-items:center;gap:7px;">
            <span style="width:7px;height:7px;border-radius:50%;background:var(--ok);"></span>
            <strong style="font-size:13px;">公网规则 (default)</strong>
            ${existingDef ? badgeHtml('已配置', 'ok') : badgeHtml(completeSide === 'default' ? '待补建' : '未配置', 'neutral')}
            ${focusSide === 'default' ? badgeHtml('当前聚焦', 'accent') : ''}
          </div>
          <label class="switch" title="${existingDef ? '启用或停用公网规则' : '勾选以创建公网规则'}">
            <input type="checkbox" name="useDefault" ${existingDef ? (initDefEnabled ? 'checked' : '') : initHasDefault ? 'checked' : ''} />
            <span class="switch-thumb"></span>
          </label>
        </div>

        <div id="ol-default-fields" style="display:flex;flex-direction:column;gap:10px;">
          <div id="ol-drawer-waf-slot-default">${renderDrawerWafBarHtml(existingDef, 'default')}</div>

          <div class="field" id="ol-default-target-wrap">
            <label>公网目标地址 *</label>
            <input name="defaultTarget" class="mono" value="${esc(initDefTarget)}" placeholder="http://10.0.0.20:5000" />
          </div>

          <div style="display:flex;flex-direction:column;gap:7px;">
            <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
              <span style="display:inline-flex;align-items:center;gap:5px;">${OL_SVG_SHIELD}<span>自动清洗内网鉴权头（防止公网伪造）</span></span>
              <span class="switch">
                <input type="checkbox" name="sanitizeLanAuthHeader" ${defSec.sanitize ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </span>
            </label>
            ${
              !existingDef
                ? `<label style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:9px;border:1px solid var(--border);background:var(--bg-canvas);font-size:12px;cursor:pointer;">
                    <span style="display:inline-flex;align-items:center;gap:5px;">${OL_SVG_SHIELD}<span>WAF 标记</span></span>
                    <span class="switch">
                      <input type="checkbox" name="waf" ${defSec.waf ? 'checked' : ''} />
                      <span class="switch-thumb"></span>
                    </span>
                  </label>`
                : ''
            }
          </div>
        </div>
      </div>
    `;

    const homePanelHtml = `
      <div id="ol-panel-home" style="padding:12px 13px;border-radius:13px;border:${focusSide === 'home' ? '1.5px solid var(--accent)' : '1px solid var(--accent-border)'};background:rgba(59,130,246,0.04);display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div style="display:flex;align-items:center;gap:7px;">
            <span style="width:7px;height:7px;border-radius:50%;background:var(--accent);"></span>
            <strong style="font-size:13px;">内网规则 (home)</strong>
            ${existingHome ? badgeHtml('已配置', 'info') : badgeHtml(completeSide === 'home' ? '待补建' : '未配置', 'neutral')}
            ${focusSide === 'home' ? badgeHtml('当前聚焦', 'accent') : ''}
          </div>
          <label class="switch" title="${existingHome ? '启用或停用内网规则' : '勾选以创建内网规则'}">
            <input type="checkbox" name="useHome" ${existingHome ? (initHomeEnabled ? 'checked' : '') : initHasHome ? 'checked' : ''} />
            <span class="switch-thumb"></span>
          </label>
        </div>

        <div id="ol-home-fields" style="display:flex;flex-direction:column;gap:8px;">
          <div class="muted" style="font-size:11.5px;">内网直接连接服务，不经过 WAF</div>

          <div class="field" id="ol-home-target-wrap">
            <label>内网目标地址 *</label>
            <input name="homeTarget" class="mono" value="${esc(initHomeTarget)}" placeholder="http://10.0.0.20:5001" />
          </div>
        </div>
      </div>
    `;

    // Order the focused side first when editing from a specific table
    const listenerPanelsHtml = focusSide === 'home' ? `${homePanelHtml}${defPanelHtml}` : `${defPanelHtml}${homePanelHtml}`;

    const contentHtml = `
      <form id="ol-route-form" style="display:flex;flex-direction:column;gap:16px;">
        <!-- 1. Real-time Visual Traffic Flow Preview -->
        <div class="route-flow-preview" id="ol-flow-preview"
          style="padding:13px 14px;border-radius:14px;border:1px solid var(--border);background:var(--bg-tonal);display:flex;flex-direction:column;align-items:stretch;gap:8px;">
        </div>

        <!-- 2. 3 Scenario Preset Cards (Create or Quick-Complete) -->
        ${
          !isEdit || completeSide
            ? `<div style="display:flex;flex-direction:column;gap:7px;">
                <div style="font-size:12px;font-weight:600;color:var(--text-secondary);">监听端预设</div>
                <div class="preset-grid" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;">
                  <button type="button" class="preset-card ${initPreset === 'both' ? 'active' : ''}" data-preset="both"
                    style="text-align:left;padding:10px 11px;border-radius:12px;border:1px solid var(--border);background:var(--bg-canvas);display:flex;flex-direction:column;gap:3px;">
                    <div style="font-size:12.5px;font-weight:650;color:var(--text-primary);">双端互通</div>
                    <div class="muted" style="font-size:11px;">公网 + 内网</div>
                  </button>
                  <button type="button" class="preset-card ${initPreset === 'default' ? 'active' : ''}" data-preset="default"
                    style="text-align:left;padding:10px 11px;border-radius:12px;border:1px solid var(--border);background:var(--bg-canvas);display:flex;flex-direction:column;gap:3px;">
                    <div style="font-size:12.5px;font-weight:650;color:var(--text-primary);">仅公网反代</div>
                    <div class="muted" style="font-size:11px;">仅 default 监听</div>
                  </button>
                  <button type="button" class="preset-card ${initPreset === 'home' ? 'active' : ''}" data-preset="home"
                    style="text-align:left;padding:10px 11px;border-radius:12px;border:1px solid var(--border);background:var(--bg-canvas);display:flex;flex-direction:column;gap:3px;">
                    <div style="font-size:12.5px;font-weight:650;color:var(--text-primary);">仅内网访问</div>
                    <div class="muted" style="font-size:11px;">仅 home 监听</div>
                  </button>
                </div>
              </div>`
            : ''
        }

        <!-- 3. Basic Identity -->
        <div class="form-grid">
          <div class="field field-full">
            <label>
              <span>访问域名 *</span>
              <span id="ol-cert-match-hint" class="hint">${initialCertId ? '已匹配证书' : '输入域名自动匹配泛域名证书'}</span>
            </label>
            <input name="domain" required class="mono" value="${esc(initialDomain)}" placeholder="app.example.com" />
          </div>

          <div class="field">
            <label>规则 / 服务名称</label>
            <input name="serviceName" value="${esc(initialTitle)}" placeholder="如 NAS Console（留空取域名）" />
          </div>

          <div class="field">
            <label>服务分组</label>
            <select name="groupId">
              <option value="">未分组</option>
              ${groups
                .map(
                  (g) =>
                    `<option value="${esc(g.id)}" ${String(initialGroupId) === String(g.id) ? 'selected' : ''}>${esc(g.name)}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="field field-full">
            <label>绑定 SSL 证书</label>
            <select name="certificateId">
              <option value="">自动 / 不指定证书</option>
              ${certs
                .map(
                  (c) =>
                    `<option value="${esc(c.id)}" ${String(initialCertId) === String(c.id) ? 'selected' : ''}>${esc(c.name)}（剩 ${esc(c.daysLeft ?? '—')} 天 · ${esc((c.domains || []).slice(0, 2).join(', '))}）</option>`
                )
                .join('')}
            </select>
          </div>
        </div>

        ${
          iconhubEnabled
            ? `<!-- 3.5 IconHub Icon Selector -->
        <div class="ol-drawer-section-box" id="ol-drawer-icon-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
              <div class="ol-drawer-icon-preview" id="ol-drawer-icon-preview"></div>
              <div style="min-width:0;">
                <div style="font-size:12.5px;font-weight:650;color:var(--text-primary);">站点图标（IconHub）</div>
                <div class="muted mono truncate" id="ol-drawer-icon-label" style="font-size:11px;margin-top:2px;">
                  ${selectedIconUrl ? esc(selectedIconUrl) : '输入域名或名称自动模糊匹配'}
                </div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <button type="button" class="btn btn-tonal btn-sm" id="ol-toggle-icon-picker">更换图标</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ol-drawer-goto-iconhub">去 IconHub 上传 ↗</button>
            </div>
          </div>
          <div id="ol-drawer-icon-panel" hidden style="margin-top:10px;display:flex;flex-direction:column;gap:8px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <input class="input" id="ol-drawer-icon-search" type="text" placeholder="搜索 IconHub 图标名称、标识或分类…" style="flex:1;height:32px;" />
              <button type="button" class="btn btn-ghost btn-sm" id="ol-drawer-icon-clear">清除</button>
            </div>
            <div class="icon-picker-grid" id="ol-drawer-icon-grid" style="max-height:190px;"></div>
          </div>
        </div>`
            : ''
        }

        <!-- 3.6 Access & Login Protection (3-way Segmented Control) -->
        <div class="ol-drawer-section-box" id="ol-auth-protect-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="font-size:12.5px;font-weight:650;color:var(--text-primary);">访问与登录保护</div>
            <span class="muted" id="ol-auth-mode-caption" style="font-size:11px;"></span>
          </div>
          <div class="ios-segmented ol-auth-seg" id="ol-auth-mode-seg" role="tablist" aria-label="访问与登录保护模式">
            <button type="button" class="ios-seg-btn ${initAuthMode === 'direct' ? 'active' : ''}" data-auth-mode="direct">${OL_SVG_GLOBE}<span>直通</span></button>
            ${
              gatewayEnabled
                ? `<button type="button" class="ios-seg-btn ${initAuthMode === 'gateway' ? 'active' : ''}" data-auth-mode="gateway">${OL_SVG_SHIELD}<span>面板后端登录代理</span></button>`
                : ''
            }
            <button type="button" class="ios-seg-btn ${initAuthMode === 'oidc' ? 'active' : ''}" data-auth-mode="oidc">${OL_SVG_KEY}<span>应用原生 SSO</span></button>
          </div>

          <div id="ol-gateway-config-box" style="display:${initAuthMode === 'gateway' ? 'flex' : 'none'};flex-direction:column;gap:10px;margin-top:4px;">
            <div class="ol-gw-hint-banner ${gwUpstreamUrl ? '' : 'is-warn'}">
              ${
                gwUpstreamUrl
                  ? `<span>将自动把 OpenLucky 上游指向面板网关（<code class="mono">${esc(gwUpstreamUrl)}</code>），真实内网地址由面板保管并校验 <code class="mono">${esc(gwCookieDomain)}</code> 登录态。</span>`
                  : `<span style="display:inline-flex;align-items:flex-start;gap:5px;">${OL_SVG_ALERT}<span>后端尚未配置 <code class="mono">GATEWAY_UPSTREAM_URL</code>，保存时仅记录面板路由元数据，暂不会自动改写 OpenLucky 上游地址。</span></span>`
              }
            </div>
            ${
              existingDef?.viaWaf
                ? `<div class="ol-gw-hint-banner is-warn">
                    <span>提示：当前公网规则已接入 WAF，为保持 WAF 链路不中断，保存时将保留 WAF 入口地址；如需直切面板网关请先在上方关闭 WAF。</span>
                  </div>`
                : ''
            }
            <div class="field" style="margin:0;">
              <label>真实内网目标 URL *</label>
              <input name="gatewayRealUpstream" class="mono" value="${esc(initGatewayRealUpstream)}" placeholder="http://192.168.31.10:8080" />
            </div>
            <div style="display:flex;flex-direction:column;gap:7px;">
              <label class="ol-gw-chk-row">
                <input type="checkbox" name="gwTlsInsecure" ${existingGw?.tlsInsecure ? 'checked' : ''} />
                <span>允许上游自签 HTTPS 证书（<span class="mono">tlsInsecure</span>）</span>
              </label>
              <label class="ol-gw-chk-row ${lanAutologinConfigured ? '' : 'is-disabled'}" title="${lanAutologinConfigured ? '转发前串接 lan-autologin 自动填密服务' : '后端尚未配置 LAN_AUTOLOGIN_URL'}">
                <input type="checkbox" name="gwUseLanAutologin" ${existingGw?.useLanAutologin && lanAutologinConfigured ? 'checked' : ''} ${lanAutologinConfigured ? '' : 'disabled'} />
                <span>串接 <span class="mono">lan-autologin</span> 自动填密${lanAutologinConfigured ? '' : '（后端未配置）'}</span>
              </label>
            </div>
          </div>
        </div>

        <!-- 4. Dual-Listener Configuration + Shared Target Toggle -->
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div id="ol-same-target-bar" class="field-inline" style="display:${initHasDefault && initHasHome ? 'flex' : 'none'};border-radius:12px;">
            <div>
              <div style="font-size:12.5px;font-weight:600;color:var(--text-primary);">内外网共用同一服务地址</div>
              <div class="muted" style="font-size:11px;">关闭后可为公网与内网分别指定不同服务地址（内外分流）</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="ol-same-target" ${initSameTarget ? 'checked' : ''} />
              <span class="switch-thumb"></span>
            </label>
          </div>

          <div id="ol-shared-target-wrap" class="field" style="display:${initHasDefault && initHasHome && initSameTarget ? '' : 'none'};">
            <label>共用服务地址 *</label>
            <input name="sharedTarget" class="mono" value="${esc(initDefTarget || initHomeTarget)}" placeholder="http://10.0.0.20:5000" />
          </div>

          ${listenerPanelsHtml}
        </div>

        <!-- 5. Collapsible Advanced Protocol Settings -->
        <details class="details-fold" style="border:1px solid var(--border);border-radius:12px;padding:10px 12px;background:var(--bg-canvas);">
          <summary id="ol-adv-summary" style="cursor:pointer;font-size:12px;font-weight:600;color:var(--text-secondary);user-select:none;">
            高级协议与超时设置
          </summary>
          <div class="form-grid" style="margin-top:12px;">
            <div class="field-inline">
              <span>Preserve Host</span>
              <label class="switch">
                <input name="preserveHost" type="checkbox" ${(baseRule ? baseRule.preserveHost : prefill.preserveHost) !== false ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>

            <div class="field-inline">
              <span>强制 HTTPS 跳转</span>
              <label class="switch">
                <input name="httpsRedirect" type="checkbox" ${(baseRule ? baseRule.httpsRedirect : prefill.httpsRedirect) !== false ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>

            <div class="field-inline">
              <span>启用 HTTP/2</span>
              <label class="switch">
                <input name="http2" type="checkbox" ${baseOpts.http2 ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>

            <div class="field-inline">
              <span>启用 HTTP/3 (QUIC)</span>
              <label class="switch">
                <input name="http3" type="checkbox" ${baseOpts.http3 ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>

            <div class="field">
              <label>服务连接协议</label>
              <select name="upstreamProtocol">
                ${['auto', 'http1.1', 'h2c', 'http2']
                  .map((p) => `<option value="${p}" ${baseOpts.upstreamProtocol === p ? 'selected' : ''}>${p}</option>`)
                  .join('')}
              </select>
            </div>

            <div class="field">
              <label>连接超时 (秒)</label>
              <input name="connectTimeoutSec" type="number" min="1" max="300" value="${esc(baseOpts.connectTimeoutSec)}" />
            </div>

            <div class="field field-full">
              <label>响应超时 (秒)</label>
              <input name="responseTimeoutSec" type="number" min="1" max="600" value="${esc(baseOpts.responseTimeoutSec)}" />
            </div>
          </div>
        </details>

        ${
          portalEnabled
            ? `<!-- 5.5 Homepage Linkage Section -->
        <div class="ol-drawer-section-box" id="ol-portal-sync-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
            <label style="display:inline-flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650;color:var(--text-primary);cursor:pointer;">
              <input type="checkbox" name="syncPortal" id="ol-sync-portal-chk" ${initSyncPortal ? 'checked' : ''} />
              <span>${linkedPortalSvc ? '同步更新 Homepage 卡片' : '同步到 Homepage 常用服务'}</span>
            </label>
            ${
              linkedPortalSvc
                ? `<span class="badge badge-ok" style="font-size:10.5px;">已关联卡片</span>`
                : `<span class="muted" style="font-size:11px;">保存后自动上首页</span>`
            }
          </div>
          ${
            prefill.portalServiceId && linkedPortalSvc
              ? `<div class="muted" style="font-size:11.5px;margin-top:4px;">
                  将把原内网卡片「<strong style="color:var(--text-primary);">${esc(linkedPortalSvc.name)}</strong>」（<span class="mono">${esc(linkedPortalSvc.href)}</span>）无缝升级为新反代域名。
                </div>`
              : ''
          }
          <div id="ol-portal-sync-fields" class="form-grid" style="margin-top:10px;display:${initSyncPortal ? 'grid' : 'none'};">
            <div class="field">
              <label>Homepage 目标分组</label>
              <select name="portalGroupId">
                ${portalGroups
                  .map(
                    (g) =>
                      `<option value="${esc(g.id)}" ${g.id === initPortalGroupId ? 'selected' : ''}>${esc(g.name)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label>首页展示</label>
              <label class="ios-switch" style="height:36px;">
                <input type="checkbox" name="portalPinned" ${initPortalPinned ? 'checked' : ''} />
                <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
                <span>置顶到首页</span>
              </label>
            </div>
            <div class="field">
              <label>一句话简介（可选）</label>
              <input name="portalDesc" maxlength="120" value="${esc(initPortalDesc)}" placeholder="留空将默认显示域名" />
            </div>
            <div class="field">
              <label>入口路径</label>
              <input name="portalPath" class="mono" value="${esc(initPortalPath)}" placeholder="/" />
            </div>
          </div>
        </div>`
            : ''
        }

        <!-- 6. Drawer Footer -->
        <div class="drawer-foot" style="margin:4px -20px -18px;justify-content:space-between;">
          <div>
            ${
              isEdit
                ? `<button type="button" class="btn btn-danger btn-sm" id="btn-drawer-delete-service">删除整个服务</button>`
                : ''
            }
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" class="btn" id="btn-cancel-route-drawer">取消</button>
            <button type="submit" class="btn btn-primary" id="btn-save-route">
              ${isEdit ? '备份并保存变更' : '备份并创建路由'}
            </button>
          </div>
        </div>
      </form>
    `;

    const drawerTitle = isEdit
      ? focusSide === 'default'
        ? `编辑公网规则 · ${initialTitle}`
        : focusSide === 'home'
          ? `编辑内网规则 · ${initialTitle}`
          : `配置双端路由 · ${initialTitle}`
      : prefill.hasDefault && !prefill.hasHome
        ? '新增公网反代规则 (default)'
        : !prefill.hasDefault && prefill.hasHome
          ? '新增内网反代规则 (home)'
          : '新增反向代理路由';

    const drawerSub = isEdit ? pair.domain : '';

    openDrawer({
      title: drawerTitle,
      subtitle: drawerSub,
      width: 640,
      contentHtml,
      onMount(drawerEl) {
        const form = drawerEl.querySelector('#ol-route-form');
        const previewEl = drawerEl.querySelector('#ol-flow-preview');
        const advSummaryEl = drawerEl.querySelector('#ol-adv-summary');
        const domainInput = form.querySelector('[name="domain"]');
        const certSelect = form.querySelector('[name="certificateId"]');
        const certHint = drawerEl.querySelector('#ol-cert-match-hint');
        const sameTargetBar = drawerEl.querySelector('#ol-same-target-bar');
        const sameTargetChk = drawerEl.querySelector('#ol-same-target');
        const sharedTargetWrap = drawerEl.querySelector('#ol-shared-target-wrap');
        const sharedTargetInput = form.querySelector('[name="sharedTarget"]');
        const useDefChk = form.querySelector('[name="useDefault"]');
        const useHomeChk = form.querySelector('[name="useHome"]');
        const defFields = drawerEl.querySelector('#ol-default-fields');
        const homeFields = drawerEl.querySelector('#ol-home-fields');
        const defTargetWrap = drawerEl.querySelector('#ol-default-target-wrap');
        const homeTargetWrap = drawerEl.querySelector('#ol-home-target-wrap');
        const defTargetInput = form.querySelector('[name="defaultTarget"]');
        const homeTargetInput = form.querySelector('[name="homeTarget"]');
        const serviceNameInput = form.querySelector('[name="serviceName"]');
        const gwConfigBox = drawerEl.querySelector('#ol-gateway-config-box');
        const gwRealUpstreamInput = form.querySelector('[name="gatewayRealUpstream"]');
        const gwTlsInsecureChk = form.querySelector('[name="gwTlsInsecure"]');
        const gwLanAutologinChk = form.querySelector('[name="gwUseLanAutologin"]');
        const authCaptionEl = drawerEl.querySelector('#ol-auth-mode-caption');
        const iconPreviewEl = drawerEl.querySelector('#ol-drawer-icon-preview');
        const iconLabelEl = drawerEl.querySelector('#ol-drawer-icon-label');
        const iconPanelEl = drawerEl.querySelector('#ol-drawer-icon-panel');
        const iconSearchEl = drawerEl.querySelector('#ol-drawer-icon-search');
        const iconGridEl = drawerEl.querySelector('#ol-drawer-icon-grid');
        const syncPortalChk = drawerEl.querySelector('#ol-sync-portal-chk');
        const portalSyncFields = drawerEl.querySelector('#ol-portal-sync-fields');
        let userTouchedCert = false;

        const renderDrawerIconPreview = () => {
          const safe = safeUrl(selectedIconUrl, { allowRelative: true });
          if (iconPreviewEl) {
            iconPreviewEl.innerHTML = safe
              ? `<img src="${esc(safe)}" alt="" style="width:30px;height:30px;object-fit:contain;border-radius:7px;" />`
              : `<span class="muted" style="font-size:11px;">自动</span>`;
          }
          if (iconLabelEl) {
            iconLabelEl.textContent = safe || '输入域名或名称自动模糊匹配';
          }
        };

        const drawDrawerIconGrid = () => {
          if (!iconGridEl) return;
          const kw = (iconSearchEl?.value || '').trim().toLowerCase();
          const icons = state.iconhubIcons || [];
          const list = kw
            ? icons.filter(
                (ic) =>
                  String(ic.name || '').toLowerCase().includes(kw) ||
                  String(ic.slug || '').toLowerCase().includes(kw) ||
                  String(ic.category || '').toLowerCase().includes(kw)
              )
            : icons;
          if (!list.length) {
            iconGridEl.innerHTML = `<div class="muted" style="grid-column:1/-1;text-align:center;padding:16px;">未找到匹配图标</div>`;
            return;
          }
          iconGridEl.innerHTML = list
            .map((ic) => {
              const src = safeUrl(ic.url, { allowRelative: true });
              if (!src) return '';
              const active = selectedIconUrl === src || (ic.legacyUrl && selectedIconUrl === ic.legacyUrl);
              return `
                <button type="button" class="icon-picker-btn ${active ? 'selected' : ''}" data-drawer-icon-url="${esc(src)}" title="${esc(ic.name)}">
                  <img src="${esc(src)}" alt="${esc(ic.name)}" loading="lazy" />
                  <span>${esc(ic.name)}</span>
                </button>
              `;
            })
            .join('');
          iconGridEl.querySelectorAll('[data-drawer-icon-url]').forEach((btn) => {
            btn.addEventListener('click', () => {
              selectedIconUrl = btn.getAttribute('data-drawer-icon-url') || '';
              userTouchedIcon = true;
              renderDrawerIconPreview();
              drawDrawerIconGrid();
            });
          });
        };

        const tryAutoMatchIcon = () => {
          if (!iconhubEnabled || userTouchedIcon) return;
          const match = findBestIconMatch(state.iconhubIcons, {
            name: serviceNameInput?.value || '',
            domain: domainInput?.value || '',
          });
          selectedIconUrl = safeUrl(match?.url || '', { allowRelative: true }) || '';
          renderDrawerIconPreview();
          if (inlineIconPickerOpen) drawDrawerIconGrid();
        };

        drawerEl.querySelector('#ol-toggle-icon-picker')?.addEventListener('click', () => {
          inlineIconPickerOpen = !inlineIconPickerOpen;
          if (iconPanelEl) iconPanelEl.hidden = !inlineIconPickerOpen;
          if (inlineIconPickerOpen) {
            drawDrawerIconGrid();
            iconSearchEl?.focus();
          }
        });
        iconSearchEl?.addEventListener('input', drawDrawerIconGrid);
        drawerEl.querySelector('#ol-drawer-icon-clear')?.addEventListener('click', () => {
          selectedIconUrl = '';
          userTouchedIcon = true;
          renderDrawerIconPreview();
          if (inlineIconPickerOpen) drawDrawerIconGrid();
        });
        drawerEl.querySelector('#ol-drawer-goto-iconhub')?.addEventListener('click', () => {
          closeDrawer(false);
          if (typeof ctx?.navigate === 'function') ctx.navigate('iconhub');
          else store.navigate('iconhub');
        });
        syncPortalChk?.addEventListener('change', () => {
          if (portalSyncFields) portalSyncFields.style.display = syncPortalChk.checked ? 'grid' : 'none';
        });

        const updateAuthModeUI = (prevMode = currentAuthMode) => {
          drawerEl.querySelectorAll('#ol-auth-mode-seg [data-auth-mode]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-auth-mode') === currentAuthMode);
          });
          if (gwConfigBox) {
            gwConfigBox.style.display = currentAuthMode === 'gateway' ? 'flex' : 'none';
          }
          if (authCaptionEl) {
            authCaptionEl.textContent =
              currentAuthMode === 'gateway'
                ? '经面板校验登录态后转发至真实内网'
                : currentAuthMode === 'oidc'
                  ? '直通转发并写入 options.sso = true'
                  : 'OpenLucky 直接转发至目标地址';
          }
          if (currentAuthMode === 'gateway') {
            if (gwRealUpstreamInput && !gwRealUpstreamInput.value.trim()) {
              const cur =
                (sameTargetChk?.checked ? sharedTargetInput?.value : defTargetInput?.value || homeTargetInput?.value) ||
                '';
              if (cur.trim() && (!gwUpstreamUrl || normalizeTargetCompare(cur) !== normalizeTargetCompare(gwUpstreamUrl))) {
                gwRealUpstreamInput.value = cur.trim();
              }
            }
          } else if (prevMode === 'gateway' && gwRealUpstreamInput?.value.trim() && gwUpstreamUrl) {
            const realVal = gwRealUpstreamInput.value.trim();
            if (sharedTargetInput && normalizeTargetCompare(sharedTargetInput.value) === normalizeTargetCompare(gwUpstreamUrl)) {
              sharedTargetInput.value = realVal;
            }
            if (defTargetInput && normalizeTargetCompare(defTargetInput.value) === normalizeTargetCompare(gwUpstreamUrl)) {
              defTargetInput.value = realVal;
            }
            if (homeTargetInput && normalizeTargetCompare(homeTargetInput.value) === normalizeTargetCompare(gwUpstreamUrl)) {
              homeTargetInput.value = realVal;
            }
          }
          syncVisibility();
        };

        drawerEl.querySelectorAll('#ol-auth-mode-seg [data-auth-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextMode = btn.getAttribute('data-auth-mode') || 'direct';
            if (nextMode === currentAuthMode) return;
            const prev = currentAuthMode;
            currentAuthMode = nextMode;
            updateAuthModeUI(prev);
          });
        });

        serviceNameInput?.addEventListener('input', tryAutoMatchIcon);
        renderDrawerIconPreview();

        drawerEl.querySelector('#btn-cancel-route-drawer')?.addEventListener('click', closeDrawer);
        drawerEl.querySelector('#btn-drawer-delete-service')?.addEventListener('click', async () => {
          if (!pair) return;
          const deleted = await deleteWholeService(pair);
          if (deleted) closeDrawer();
        });

        function refreshDrawerWafSlots() {
          const defSlot = drawerEl.querySelector('#ol-drawer-waf-slot-default');
          const homeSlot = drawerEl.querySelector('#ol-drawer-waf-slot-home');
          if (defSlot) defSlot.innerHTML = renderDrawerWafBarHtml(existingDef, 'default');
          if (homeSlot) homeSlot.innerHTML = renderDrawerWafBarHtml(existingHome, 'home');
          bindDrawerWafButtons();
        }

        function bindDrawerWafButtons() {
          drawerEl.querySelectorAll('[data-drawer-toggle-waf]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const id = btn.getAttribute('data-drawer-toggle-waf');
              const side = btn.getAttribute('data-drawer-waf-side');
              const nextEnable = btn.getAttribute('data-drawer-waf-next') === '1';
              if (!id) return;
              btn.disabled = true;
              btn.textContent = '切换中…';
              const res = await toggleRuleWaf(id, nextEnable);
              if (res?.rule) {
                if (side === 'home') {
                  existingHome = res.rule;
                  if (homeTargetInput) homeTargetInput.value = res.rule.target || '';
                } else {
                  existingDef = res.rule;
                  if (defTargetInput) defTargetInput.value = res.rule.target || '';
                }
                if (sameTargetChk && existingDef && existingHome) {
                  const sameNow =
                    normalizeTargetCompare(existingDef.target) === normalizeTargetCompare(existingHome.target);
                  sameTargetChk.checked = sameNow;
                  if (sameNow && sharedTargetInput) {
                    sharedTargetInput.value = res.rule.target || '';
                  }
                }
                syncVisibility();
              }
              refreshDrawerWafSlots();
            });
          });
        }
        bindDrawerWafButtons();

        certSelect?.addEventListener('change', () => {
          userTouchedCert = true;
          updatePreview();
        });

        function resolveTargets() {
          const defActive = Boolean(existingDef) || Boolean(useDefChk.checked);
          const homeActive = Boolean(existingHome) || Boolean(useHomeChk.checked);
          const canShare = defActive && homeActive;
          const shared = canShare && Boolean(sameTargetChk.checked);
          const sharedVal = sharedTargetInput.value.trim();
          const gwActive = currentAuthMode === 'gateway' && Boolean(gwUpstreamUrl);
          const gwReal = gwRealUpstreamInput?.value.trim() || '';
          const rawDefTarget = shared ? sharedVal : defTargetInput.value.trim();
          const rawHomeTarget = shared ? sharedVal : homeTargetInput.value.trim();
          const defTarget =
            gwActive && !existingDef?.viaWaf
              ? gwUpstreamUrl
              : rawDefTarget || (currentAuthMode === 'gateway' ? gwReal : '');
          const homeTarget =
            gwActive && shared
              ? gwUpstreamUrl
              : rawHomeTarget || (currentAuthMode === 'gateway' ? gwReal : '');
          return { defActive, homeActive, canShare, shared, defTarget, homeTarget, gwReal };
        }

        function syncVisibility() {
          const { defActive, homeActive, canShare, shared } = resolveTargets();
          const gwOverridesShared = currentAuthMode === 'gateway' && Boolean(gwUpstreamUrl) && shared;
          const gwOverridesDef = currentAuthMode === 'gateway' && Boolean(gwUpstreamUrl) && !existingDef?.viaWaf;

          if (sameTargetBar) sameTargetBar.style.display = canShare ? 'flex' : 'none';
          if (sharedTargetWrap) sharedTargetWrap.style.display = shared && !gwOverridesShared ? '' : 'none';

          if (defFields) defFields.style.display = defActive ? 'flex' : 'none';
          if (homeFields) homeFields.style.display = homeActive ? 'flex' : 'none';

          if (defTargetWrap) defTargetWrap.style.display = defActive && !shared && !gwOverridesDef ? '' : 'none';
          if (homeTargetWrap) homeTargetWrap.style.display = homeActive && !shared ? '' : 'none';

          drawerEl.querySelectorAll('[data-preset]').forEach((btn) => {
            const p = btn.getAttribute('data-preset');
            const active =
              (p === 'both' && useDefChk.checked && useHomeChk.checked) ||
              (p === 'home' && !useDefChk.checked && useHomeChk.checked) ||
              (p === 'default' && useDefChk.checked && !useHomeChk.checked);
            btn.classList.toggle('active', active);
            btn.style.borderColor = active ? 'var(--accent)' : 'var(--border)';
            btn.style.background = active ? 'var(--accent-dim)' : 'var(--bg-canvas)';
          });

          updatePreview();
        }

        function updateAdvSummary() {
          if (!advSummaryEl) return;
          const parts = [];
          if (form.querySelector('[name="httpsRedirect"]')?.checked) parts.push('HTTPS跳转');
          if (form.querySelector('[name="preserveHost"]')?.checked) parts.push('PreserveHost');
          if (form.querySelector('[name="http2"]')?.checked) parts.push('H2');
          if (form.querySelector('[name="http3"]')?.checked) parts.push('H3');
          const up = form.querySelector('[name="upstreamProtocol"]')?.value || 'auto';
          const ct = form.querySelector('[name="connectTimeoutSec"]')?.value || '15';
          const rt = form.querySelector('[name="responseTimeoutSec"]')?.value || '60';
          parts.push(`服务地址 ${up}`);
          parts.push(`${ct}s/${rt}s`);
          advSummaryEl.textContent = `高级协议与超时 · ${parts.join(' · ')}`;
        }

        function updatePreview() {
          if (!previewEl) return;
          const dom = domainInput.value.trim() || 'your-app.example.com';
          const cid = certSelect.value;
          const certObj = certs.find((c) => String(c.id) === String(cid));
          const certShort = shortCertLabel(certObj?.name) || '自动证书';
          const { defTarget, homeTarget } = resolveTargets();

          const defOn = Boolean(useDefChk.checked);
          const homeOn = Boolean(useHomeChk.checked);
          const defExists = Boolean(existingDef) || defOn;
          const homeExists = Boolean(existingHome) || homeOn;

          const defBadges = [`TLS ${certShort}`];
          if (form.querySelector('[name="sanitizeLanAuthHeader"]')?.checked) defBadges.push('防伪造鉴权');
          if (existingDef?.viaWaf || form.querySelector('[name="waf"]')?.checked) defBadges.push('WAF');
          if (currentAuthMode === 'gateway') defBadges.push('面板登录代理');
          else if (currentAuthMode === 'oidc') defBadges.push('原生 SSO');

          const homeBadges = [`TLS ${certShort}`];
          if (existingHome?.viaWaf) homeBadges.push('WAF');
          else if (currentAuthMode === 'gateway' && sameTargetChk?.checked) homeBadges.push('面板登录代理');
          else homeBadges.push('内网直连');

          const previewDefTarget =
            currentAuthMode === 'gateway' && gwRealUpstreamInput?.value.trim()
              ? gwRealUpstreamInput.value.trim()
              : existingDef?.viaWaf && existingDef.wafRealUpstream && normalizeTargetCompare(defTarget) === normalizeTargetCompare(existingDef.target)
                ? existingDef.wafRealUpstream
                : defTarget;
          const previewHomeTarget =
            currentAuthMode === 'gateway' && sameTargetChk?.checked && gwRealUpstreamInput?.value.trim()
              ? gwRealUpstreamInput.value.trim()
              : existingHome?.viaWaf && existingHome.wafRealUpstream && normalizeTargetCompare(homeTarget) === normalizeTargetCompare(existingHome.target)
                ? existingHome.wafRealUpstream
                : homeTarget;

          const renderLane = (icon, label, active, exists, midText, targetUrl) => `
            <div class="ol-flow-lane ${active ? '' : 'is-off'}">
              <span class="ol-flow-label">${icon} ${label}</span>
              <span class="ol-flow-domain mono" title="https://${esc(dom)}">https://${esc(dom)}</span>
              <div class="ol-flow-chain">
                <span class="ol-flow-via" title="${esc(active ? midText : exists ? '已停用' : '未配置')}">${esc(active ? midText : exists ? '已停用' : '未配置')}</span>
                <span class="ol-flow-arrow" aria-hidden="true">→</span>
                <span class="ol-flow-target mono" title="${esc(targetUrl || '')}">${esc(active ? shortTarget(targetUrl) || '待填服务地址' : '—')}</span>
              </div>
            </div>
          `;

          previewEl.innerHTML = `
            <div style="font-size:10.5px;font-family:var(--font-mono);letter-spacing:0.06em;color:var(--text-muted);text-transform:uppercase;">实时流量路径预览</div>
            ${renderLane(OL_SVG_GLOBE, '公网', defOn, defExists, defBadges.join(' · '), previewDefTarget)}
            ${renderLane(OL_SVG_HOME, '内网', homeOn, homeExists, homeBadges.join(' · '), previewHomeTarget)}
          `;
          updateAdvSummary();
        }

        drawerEl.querySelectorAll('[data-preset]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const preset = btn.getAttribute('data-preset');
            if (preset === 'both') {
              useDefChk.checked = true;
              useHomeChk.checked = true;
              form.querySelector('[name="sanitizeLanAuthHeader"]').checked = true;
            } else if (preset === 'home') {
              useDefChk.checked = false;
              useHomeChk.checked = true;
            } else if (preset === 'default') {
              useDefChk.checked = true;
              useHomeChk.checked = false;
              form.querySelector('[name="sanitizeLanAuthHeader"]').checked = true;
            }
            syncVisibility();
          });
        });

        sameTargetChk?.addEventListener('change', () => {
          if (sameTargetChk.checked) {
            sharedTargetInput.value = defTargetInput.value.trim() || homeTargetInput.value.trim() || sharedTargetInput.value;
          } else {
            const v = sharedTargetInput.value.trim();
            if (v) {
              if (!defTargetInput.value.trim()) defTargetInput.value = v;
              if (!homeTargetInput.value.trim()) homeTargetInput.value = v;
            }
          }
          syncVisibility();
        });

        useDefChk?.addEventListener('change', syncVisibility);
        useHomeChk?.addEventListener('change', syncVisibility);

        domainInput?.addEventListener('input', () => {
          if (!userTouchedCert) {
            const matchedId = findRecommendedCertId(domainInput.value, certs);
            if (matchedId && certSelect) {
              certSelect.value = matchedId;
              const matchedCert = certs.find((c) => String(c.id) === matchedId);
              if (certHint && matchedCert) {
                certHint.textContent = `✓ 已自动匹配证书：${matchedCert.name}`;
                certHint.className = 'hint text-ok';
              }
            } else if (certHint) {
              certHint.textContent = '未匹配到泛域名证书，可手动选择';
              certHint.className = 'hint';
            }
          }
          tryAutoMatchIcon();
          updatePreview();
        });

        form.addEventListener('input', updatePreview);
        form.addEventListener('change', updatePreview);
        updateAuthModeUI(currentAuthMode);

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const domain = domainInput.value.trim().toLowerCase();
          const serviceName = form.querySelector('[name="serviceName"]').value.trim() || domain;
          const titleChanged = serviceName !== initialTitle;
          const groupId = form.querySelector('[name="groupId"]').value || '';
          const certificateId = certSelect.value || '';
          const httpsRedirect = form.querySelector('[name="httpsRedirect"]').checked;
          const preserveHost = form.querySelector('[name="preserveHost"]').checked;
          const sanitizeLanAuthHeader = Boolean(form.querySelector('[name="sanitizeLanAuthHeader"]')?.checked);
          const waf = existingDef
            ? Boolean(existingDef.options?.waf || existingDef.options?.waf_enabled)
            : Boolean(form.querySelector('[name="waf"]')?.checked);
          const sso = currentAuthMode === 'gateway' || currentAuthMode === 'oidc';
          const sharedOpts = {
            http2: form.querySelector('[name="http2"]').checked,
            http3: form.querySelector('[name="http3"]').checked,
            upstreamProtocol: form.querySelector('[name="upstreamProtocol"]').value || 'auto',
            connectTimeoutSec: Number(form.querySelector('[name="connectTimeoutSec"]').value || 15),
            responseTimeoutSec: Number(form.querySelector('[name="responseTimeoutSec"]').value || 60),
          };

          const { defActive, homeActive, defTarget, homeTarget, gwReal } = resolveTargets();
          const isWildcardDomain = domain.includes('*');

          if (!domain) {
            toast('请输入访问域名', 'warn');
            domainInput.focus();
            return;
          }
          if (!defActive && !homeActive) {
            toast('请至少开启公网或内网其中一个入口', 'warn');
            return;
          }
          if (currentAuthMode === 'gateway') {
            if (isWildcardDomain) {
              toast('泛域名不支持面板后端登录代理，请使用具体子域名', 'warn');
              return;
            }
            if (!sanitizeGatewayUpstream(gwReal)) {
              toast('请填写合法的真实内网目标 URL（http:// 或 https://）', 'warn');
              gwRealUpstreamInput?.focus();
              return;
            }
          }
          if (defActive && !defTarget) {
            toast('请填写公网目标地址', 'warn');
            return;
          }
          if (homeActive && !homeTarget) {
            toast('请填写内网目标地址', 'warn');
            return;
          }

          const shouldSyncPortal = portalEnabled && Boolean(syncPortalChk?.checked) && !isWildcardDomain;
          const portalGroupId = form.querySelector('[name="portalGroupId"]')?.value || initPortalGroupId;
          const portalPinned = Boolean(form.querySelector('[name="portalPinned"]')?.checked);
          const portalDesc = form.querySelector('[name="portalDesc"]')?.value.trim() || '';
          const portalPath = form.querySelector('[name="portalPath"]')?.value.trim() || '/';

          const saveBtn = drawerEl.querySelector('#btn-save-route');
          if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.textContent = '备份并提交中…';
          }

          try {
            let lastBackup = '';
            let gwSynced = false;
            let portalSyncedMode = '';

            // Step 1: When gateway mode is chosen, persist gateway_routes BEFORE OpenLucky rules
            if (gatewayEnabled && !isWildcardDomain && currentAuthMode === 'gateway') {
              await apiPut(`/api/gateway/routes/${encodeURIComponent(domain)}`, {
                serviceName,
                upstreamUrl: sanitizeGatewayUpstream(gwReal),
                authMode: 'gateway',
                tlsInsecure: Boolean(gwTlsInsecureChk?.checked),
                useLanAutologin: lanAutologinConfigured ? Boolean(gwLanAutologinChk?.checked) : false,
                icon: selectedIconUrl || '',
                enabled: true,
              });
              gwSynced = true;
            }

            // Step 2: Save OpenLucky rules
            let olOpsCount = 0;
            if (!isEdit) {
              const listener = defActive && homeActive ? 'both' : homeActive ? 'home' : 'default';
              const payload = {
                name: serviceName,
                domain,
                listener,
                target: defActive ? defTarget : homeTarget,
                ...(listener === 'both' ? { defaultTarget: defTarget, homeTarget } : {}),
                certificateId: certificateId || null,
                groupId: groupId || null,
                enabled: true,
                httpsRedirect,
                preserveHost,
                sanitizeLanAuthHeader: defActive ? sanitizeLanAuthHeader : false,
                options: {
                  ...sharedOpts,
                  ...(defActive ? { waf, sso } : {}),
                },
              };
              const res = await apiPost('/api/openlucky/web', payload);
              lastBackup = res?.backupFile || '';
              olOpsCount = Array.isArray(res?.created) ? res.created.length : listener === 'both' ? 2 : 1;
            } else {
              const ops = [];
              const dualAfter = defActive && homeActive;

              if (existingDef) {
                const nextDefName = titleChanged
                  ? dualAfter
                    ? `${serviceName} (External)`
                    : serviceName
                  : existingDef.name || serviceName;
                const nextDef = {
                  name: nextDefName,
                  domain,
                  listener: 'default',
                  target: defTarget,
                  certificateId: certificateId || '',
                  groupId: groupId || '',
                  enabled: useDefChk.checked,
                  httpsRedirect,
                  preserveHost,
                  sanitizeLanAuthHeader,
                  options: { ...sharedOpts, waf, sso },
                };
                if (isRuleChanged(existingDef, nextDef)) {
                  ops.push(() => apiPut(`/api/openlucky/web/${encodeURIComponent(existingDef.id)}`, nextDef));
                }
              } else if (useDefChk.checked) {
                ops.push(() =>
                  apiPost('/api/openlucky/web', {
                    name: dualAfter ? `${serviceName} (External)` : serviceName,
                    domain,
                    listener: 'default',
                    target: defTarget,
                    certificateId: certificateId || null,
                    groupId: groupId || null,
                    enabled: true,
                    httpsRedirect,
                    preserveHost,
                    sanitizeLanAuthHeader,
                    options: { ...sharedOpts, waf, sso },
                  })
                );
              }

              if (existingHome) {
                const nextHomeName = titleChanged
                  ? dualAfter
                    ? `${serviceName} (LAN)`
                    : serviceName
                  : existingHome.name || serviceName;
                const nextHome = {
                  name: nextHomeName,
                  domain,
                  listener: 'home',
                  target: homeTarget,
                  certificateId: certificateId || '',
                  groupId: groupId || '',
                  enabled: useHomeChk.checked,
                  httpsRedirect,
                  preserveHost,
                  sanitizeLanAuthHeader: false,
                  options: { ...sharedOpts },
                };
                if (isRuleChanged(existingHome, nextHome)) {
                  ops.push(() => apiPut(`/api/openlucky/web/${encodeURIComponent(existingHome.id)}`, nextHome));
                }
              } else if (useHomeChk.checked) {
                ops.push(() =>
                  apiPost('/api/openlucky/web', {
                    name: dualAfter ? `${serviceName} (LAN)` : serviceName,
                    domain,
                    listener: 'home',
                    target: homeTarget,
                    certificateId: certificateId || null,
                    groupId: groupId || null,
                    enabled: true,
                    httpsRedirect,
                    preserveHost,
                    sanitizeLanAuthHeader: false,
                    options: { ...sharedOpts },
                  })
                );
              }

              olOpsCount = ops.length;
              for (const fn of ops) {
                const res = await fn();
                if (res?.backupFile) lastBackup = res.backupFile;
              }
            }

            // Step 3: For direct/oidc mode, persist gateway route metadata (authMode, icon, real upstream)
            if (gatewayEnabled && !isWildcardDomain && currentAuthMode !== 'gateway') {
              const fallbackReal = sanitizeGatewayUpstream(
                defTarget || homeTarget || existingGw?.upstreamUrl || ''
              );
              const needGwWrite =
                Boolean(existingGw) ||
                currentAuthMode === 'oidc' ||
                Boolean(selectedIconUrl);
              if (needGwWrite) {
                await apiPut(`/api/gateway/routes/${encodeURIComponent(domain)}`, {
                  serviceName,
                  upstreamUrl: fallbackReal,
                  authMode: currentAuthMode,
                  tlsInsecure: Boolean(existingGw?.tlsInsecure),
                  useLanAutologin: false,
                  icon: selectedIconUrl || '',
                  enabled: true,
                });
                gwSynced = true;
              }
            }

            // Step 4: Sync to Homepage if checked
            if (shouldSyncPortal) {
              const pRes = await upsertPortalCardForDomain({
                portalServiceId: prefill.portalServiceId || linkedPortalSvc?.id || '',
                domain,
                name: serviceName,
                path: portalPath,
                groupId: portalGroupId,
                icon: selectedIconUrl,
                pinned: portalPinned,
                description: portalDesc,
              });
              portalSyncedMode = pRes.mode;
              if (pRes.portal?.services) {
                store.set({ portalSummary: { total: pRes.portal.services.length } });
              }
            }

            if (isEdit && olOpsCount === 0 && !gwSynced && !portalSyncedMode) {
              toast('未检测到配置变更', 'info');
            } else {
              const parts = [];
              if (!isEdit) parts.push(`已创建 ${olOpsCount} 条路由「${serviceName}」`);
              else if (olOpsCount > 0) parts.push(`已同步 ${olOpsCount} 项路由变更「${serviceName}」`);
              else parts.push(`已更新「${serviceName}」联动配置`);
              if (currentAuthMode === 'gateway' && gwSynced) parts.push('已启用面板登录代理');
              if (portalSyncedMode === 'created') parts.push('已添加到 Homepage');
              else if (portalSyncedMode === 'updated') parts.push('已同步更新 Homepage 卡片');
              toast(formatBackupToast(parts.join('，'), lastBackup), 'ok');
            }

            closeDrawer();
            await fetchOverview(true);
          } catch (err) {
            toast(err?.message || '保存路由配置失败', 'danger');
            if (saveBtn) {
              saveBtn.disabled = false;
              saveBtn.textContent = isEdit ? '备份并保存变更' : '备份并创建路由';
            }
          }
        });
      },
    });
  }

  function consumeExternalPrefill() {
    let raw = null;
    try {
      raw = sessionStorage.getItem(OPENLUCKY_PREFILL_KEY);
      if (raw) sessionStorage.removeItem(OPENLUCKY_PREFILL_KEY);
    } catch {
      raw = null;
    }
    if (!raw || destroyed) return;
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;

    if (data.editDomain) {
      const targetDomain = normalizeDomainHost(data.editDomain);
      const pair = computePairedDomains().find((p) => p.domain === targetDomain);
      if (pair) {
        openRouteDrawer({ mode: 'edit', pair });
      } else {
        openRouteDrawer({
          mode: 'create',
          prefill: {
            domain: targetDomain,
            serviceName: data.serviceName || '',
            target: data.target || '',
            icon: data.icon || '',
            portalServiceId: data.portalServiceId || '',
          },
        });
      }
      return;
    }

    openRouteDrawer({
      mode: 'create',
      prefill: {
        serviceName: data.serviceName || data.name || '',
        domain: data.domain || '',
        target: data.target || '',
        defaultTarget: data.target || data.defaultTarget || '',
        homeTarget: data.target || data.homeTarget || '',
        icon: data.icon || '',
        portalServiceId: data.portalServiceId || '',
        portalGroupId: data.groupId || '',
        description: data.description || '',
        pinned: data.pinned,
      },
    });
  }

  const onAvatarError = (ev) => {
    const img = ev.target;
    if (!(img instanceof HTMLImageElement) || img.dataset.olAvatarImg !== '1') return;
    img.hidden = true;
    img.style.display = 'none';
    const box = img.closest('.ol-svc-avatar');
    box?.classList.remove('ol-svc-avatar-has-img');
    const fb = box?.querySelector('.ol-svc-fallback');
    if (fb) fb.hidden = false;
  };
  containerEl.addEventListener('error', onAvatarError, true);

  await fetchOverview(false);
  consumeExternalPrefill();

  return () => {
    destroyed = true;
    containerEl.removeEventListener('error', onAvatarError, true);
    anomalyPreviewCleanup?.();
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    if (typeof segCleanup === 'function') {
      try {
        segCleanup();
      } catch {}
    }
  };
}
