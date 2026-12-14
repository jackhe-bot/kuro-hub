/**
 * Kuro Hub Plugin — Personal Keychain (个人钥匙串)
 * Apple Liquid Glass Anti-Peep Frontend UI
 * Zero plaintext on lists/cards · 15s timed reveal · 30s clipboard auto-wipe · Independent PIN Lock
 */

import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import {
  esc,
  safeUrl,
  fmtDate,
  fmtRelative,
  toast,
  openDrawer,
  closeDrawer,
  openModal,
  closeModal,
  confirmAction,
  badgeHtml,
  emptyStateHtml,
} from '/js/components.js';

const API_BASE = '/api/personal/keychain';
const CLIPBOARD_WIPE_MS = 30_000;

/* ============================================================================
 * Category & Audit Dictionaries
 * ============================================================================ */
const CATEGORIES = [
  { id: 'login', label: '网站登录', tone: 'accent' },
  { id: 'ssh', label: '服务器 SSH', tone: 'ok' },
  { id: 'api_token', label: 'API 与 Token', tone: 'indigo' },
  { id: 'license_recovery', label: '软件许可与恢复码', tone: 'warn' },
  { id: 'other', label: '其他', tone: 'teal' },
];

const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.id, c]));

const AUDIT_ACTION_META = {
  reveal: { label: '临时查看', tone: 'warn' },
  view: { label: '临时查看', tone: 'warn' },
  copy: { label: '复制', tone: 'accent' },
  mcp_search: { label: 'MCP 检索', tone: 'teal' },
  mcp_get_meta: { label: 'MCP 元信息读取', tone: 'teal' },
  search: { label: 'MCP 检索', tone: 'teal' },
  mcp_broker_http: { label: 'MCP 代理注入', tone: 'indigo' },
  mcp_broker_http_error: { label: 'MCP 代理异常', tone: 'danger' },
  mcp_proxy: { label: 'MCP 代理注入', tone: 'indigo' },
  proxy: { label: 'MCP 代理注入', tone: 'indigo' },
  proxy_inject: { label: 'MCP 代理注入', tone: 'indigo' },
  mcp_lease_issue: { label: '租约签发', tone: 'indigo' },
  mcp_lease_denied: { label: '租约拒绝', tone: 'danger' },
  lease: { label: '租约签发', tone: 'indigo' },
  lease_issue: { label: '租约签发', tone: 'indigo' },
  mcp_propose_save: { label: 'Agent 写入提案', tone: 'warn' },
  create: { label: '新建', tone: 'ok' },
  update: { label: '更新', tone: 'accent' },
  delete: { label: '删除', tone: 'danger' },
  pin: { label: '置顶变更', tone: 'neutral' },
  unpin: { label: '取消置顶', tone: 'neutral' },
  import: { label: '批量导入', tone: 'ok' },
  migrate: { label: '迁移入库', tone: 'ok' },
  propose: { label: '提交提案', tone: 'warn' },
  proposal_approve: { label: '批准提案', tone: 'ok' },
  proposal_reject: { label: '拒绝提案', tone: 'neutral' },
  pin_unlock: { label: '解锁', tone: 'ok' },
  pin_lock: { label: '锁定', tone: 'neutral' },
  pin_lockout: { label: '触发防爆破锁定', tone: 'danger' },
  pin_unlock_failed: { label: '密码验证失败', tone: 'danger' },
  pin_change_failed: { label: '改密验证失败', tone: 'danger' },
  unlock: { label: '解锁', tone: 'ok' },
  lock: { label: '锁定', tone: 'neutral' },
  pin_setup: { label: '初始化密码', tone: 'ok' },
  pin_change: { label: '修改安全设置', tone: 'warn' },
  bitwarden_sync: { label: 'Bitwarden 同步', tone: 'ok' },
  bitwarden_sync_error: { label: 'Bitwarden 同步异常', tone: 'danger' },
  bitwarden_config: { label: 'Bitwarden 配置', tone: 'accent' },
  bitwarden_disconnect: { label: '断开 Bitwarden', tone: 'neutral' },
};

/* ============================================================================
 * Explicit-Sized Inline SVG Icons (Every <svg> has explicit width & height)
 * ============================================================================ */
function svgShieldKey(size = 28) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><circle cx="12" cy="10.5" r="2"/><path d="M12 12.5v3.5"/><path d="M12 14.5h1.8"/></svg>`;
}

function svgSearch(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7.5"/><line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/></svg>`;
}

function svgClose(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
}

function svgLock(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
}

function svgSettings(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
}

function svgPlus(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
}

function svgStar(size = 15, filled = false) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
}

function svgCopy(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
}

function svgEye(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
}

function svgEyeOff(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
}

function svgSpark(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`;
}

function svgImport(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
}

function svgAudit(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`;
}

function svgSync(size = 14, spinning = false) {
  return `<svg class="${spinning ? 'kc-spin' : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>`;
}

function svgBitwardenShield(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#175DDC" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21.5s7.5-3.8 7.5-9.5V5.2L12 2.5 4.5 5.2V12c0 5.7 7.5 9.5 7.5 9.5z" fill="rgba(23, 93, 220, 0.14)"/><path d="M12 2.5v19"/></svg>`;
}

let bwLogoImgFailed = false;

function resolveBitwardenLogoUrl(iconhubCatalog = []) {
  if (bwLogoImgFailed) return '';
  if (Array.isArray(iconhubCatalog) && iconhubCatalog.length > 0) {
    const exactBw = iconhubCatalog.find((ic) => String(ic?.slug || '').trim().toLowerCase() === 'bitwarden' && ic?.url);
    if (exactBw) return safeUrl(exactBw.url, { allowRelative: true });
    const vw = iconhubCatalog.find((ic) => String(ic?.slug || '').trim().toLowerCase() === 'vaultwarden' && ic?.url);
    if (vw) return '/i/bitwarden';
  }
  return '/i/bitwarden';
}

function renderBitwardenLogoHtml(size = 16, spinning = false, iconhubCatalog = []) {
  if (spinning) return svgSync(size, true);
  const src = resolveBitwardenLogoUrl(iconhubCatalog);
  if (!src) {
    return `<span class="kc-bw-logo" style="width:${size}px;height:${size}px;">${svgBitwardenShield(size)}</span>`;
  }
  return `<span class="kc-bw-logo" style="width:${size}px;height:${size}px;"><img src="${esc(src)}" alt="" width="${size}" height="${size}" data-kc-bw-logo-fb="${size}" /></span>`;
}

function bindBitwardenLogoFallbacks(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('img[data-kc-bw-logo-fb]').forEach((img) => {
    if (img.dataset.kcBwFbBound === '1') return;
    img.dataset.kcBwFbBound = '1';
    img.addEventListener(
      'error',
      () => {
        bwLogoImgFailed = true;
        const size = Number(img.getAttribute('data-kc-bw-logo-fb')) || 16;
        const wrap = img.closest('.kc-bw-logo');
        if (wrap) {
          wrap.innerHTML = svgBitwardenShield(size);
        } else {
          const span = document.createElement('span');
          span.innerHTML = svgBitwardenShield(size);
          img.replaceWith(span.firstElementChild);
        }
      },
      { once: true }
    );
  });
}

function svgPalette(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-4.9-4.5-8.6-10-8.6z"/></svg>`;
}

function svgCategoryIcon(categoryId, size = 16) {
  switch (categoryId) {
    case 'login':
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`;
    case 'ssh':
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><polyline points="8 10 11 13 8 16"/><line x1="13" y1="16" x2="17" y2="16"/></svg>`;
    case 'api_token':
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>`;
    case 'license_recovery':
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 10h6"/><path d="M7 14h4"/><circle cx="16.5" cy="12" r="2"/></svg>`;
    default:
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>`;
  }
}

/* ============================================================================
 * Smart Brand Icon Registry & IconHub Auto-Matcher
 * ============================================================================ */
const EMOJI_PRESETS = [
  '🔐', '🔑', '🌐', '🖥️', '☁️', '🤖', '💬', '🎵',
  '🎬', '🛡️', '🚀', '📦', '💳', '⚡', '🐳', '🐙',
  '📡', '🧩', '🗂️', '⭐', '🔥', '💎', '📱', '🏠',
];

const BRAND_ICON_REGISTRY = [
  {
    id: 'github',
    label: 'GitHub',
    keywords: ['github'],
    bg: 'rgba(36, 41, 47, 0.14)',
    color: '#24292F',
    darkColor: '#E6EDF3',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-2.16c-3.2.7-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.7 1.25 3.36.96.1-.74.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.66.79.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>`,
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    keywords: ['gitlab'],
    bg: 'rgba(252, 109, 38, 0.14)',
    color: '#FC6D26',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22.65 14.39L12 22.13 1.35 14.39a.84.84 0 0 1-.3-.94l1.22-3.78 2.44-7.51a.42.42 0 0 1 .8 0l2.44 7.51h8.1l2.44-7.51a.42.42 0 0 1 .8 0l2.44 7.51 1.22 3.78a.84.84 0 0 1-.3.94z"/></svg>`,
  },
  {
    id: 'telegram',
    label: 'Telegram',
    keywords: ['telegram', 't.me', 'tgbot', 'tg_'],
    bg: 'rgba(42, 171, 238, 0.15)',
    color: '#229ED9',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.93 4.18c.26-1.1-.45-1.6-1.26-1.28L2.78 9.81c-1.22.49-1.21 1.18-.22 1.48l4.59 1.43 10.63-6.7c.5-.31.96-.14.58.19l-8.61 7.77-.32 4.74c.47 0 .68-.22.94-.47l2.26-2.2 4.7 3.47c.87.48 1.49.23 1.7-.8l3.09-14.54z"/></svg>`,
  },
  {
    id: 'spotify',
    label: 'Spotify',
    keywords: ['spotify'],
    bg: 'rgba(29, 185, 84, 0.15)',
    color: '#1DB954',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M7.5 9.8c3.1-.9 6.7-.6 9.3.8"/><path d="M8.3 13.1c2.5-.7 5.3-.5 7.4.7"/><path d="M9.1 16.2c1.9-.5 4-.3 5.6.5"/></svg>`,
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare',
    keywords: ['cloudflare', 'cf_token', 'dash.cloudflare'],
    bg: 'rgba(243, 128, 32, 0.15)',
    color: '#F38020',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 18H7a4.5 4.5 0 0 1-.4-8.98A5.5 5.5 0 0 1 17.3 10.5 3.75 3.75 0 0 1 17.5 18z"/><path d="M19 6l1.5-1.5M21 10h2"/></svg>`,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    keywords: ['openai', 'chatgpt', 'gpt-'],
    bg: 'rgba(16, 163, 127, 0.15)',
    color: '#10A37F',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 3a4.5 4.5 0 0 1 4.1 2.7A4.5 4.5 0 0 1 19.8 12a4.5 4.5 0 0 1-3.7 6.3A4.5 4.5 0 0 1 12 21a4.5 4.5 0 0 1-4.1-2.7A4.5 4.5 0 0 1 4.2 12a4.5 4.5 0 0 1 3.7-6.3A4.5 4.5 0 0 1 12 3z"/></svg>`,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    keywords: ['deepseek'],
    bg: 'rgba(77, 107, 254, 0.16)',
    color: '#4D6BFE',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 13.5c1.5-4.5 5.6-7.5 10-7.5 4 0 7 2.4 8 6-2 1.2-4 1.5-6 1-1.5 2.7-4.4 4.5-7.8 4.5-2.2 0-3.7-.9-4.2-4z"/><circle cx="14.5" cy="10.5" r="1" fill="currentColor" stroke="none"/></svg>`,
  },
  {
    id: 'gemini',
    label: 'Gemini',
    keywords: ['gemini', 'aistudio', 'generativelanguage'],
    bg: 'rgba(99, 102, 241, 0.16)',
    color: '#6366F1',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2c.7 5.2 4.8 9.3 10 10-5.2.7-9.3 4.8-10 10-.7-5.2-4.8-9.3-10-10 5.2-.7 9.3-4.8 10-10z"/></svg>`,
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    keywords: ['antigravity', 'agy'],
    bg: 'rgba(14, 165, 233, 0.15)',
    color: '#0EA5E9',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 17-7-4-7 4 7-17z"/><circle cx="12" cy="11.5" r="1.5" fill="currentColor" stroke="none"/></svg>`,
  },
  {
    id: 'claude',
    label: 'Claude',
    keywords: ['claude', 'anthropic'],
    bg: 'rgba(217, 119, 87, 0.16)',
    color: '#D97757',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/></svg>`,
  },
  {
    id: 'unraid',
    label: 'Unraid',
    keywords: ['unraid'],
    bg: 'rgba(241, 90, 44, 0.16)',
    color: '#F15A2C',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="4" y1="9" x2="4" y2="15"/><line x1="8" y1="6" x2="8" y2="18"/><line x1="12" y1="9" x2="12" y2="15"/><line x1="16" y1="6" x2="16" y2="18"/><line x1="20" y1="9" x2="20" y2="15"/></svg>`,
  },
  {
    id: 'tmdb',
    label: 'TMDB',
    keywords: ['tmdb', 'themoviedb'],
    bg: 'rgba(1, 180, 228, 0.16)',
    color: '#01B4E4',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>`,
  },
  {
    id: 'aliyun',
    label: '阿里云',
    keywords: ['aliyun', 'alibaba', '阿里云', 'oss'],
    bg: 'rgba(255, 106, 0, 0.15)',
    color: '#FF6A00',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 6L3 12l4 6"/><path d="M17 6l4 6-4 6"/><line x1="9" y1="12" x2="15" y2="12"/></svg>`,
  },
  {
    id: 'bitwarden',
    label: 'Bitwarden',
    keywords: ['bitwarden', 'vaultwarden'],
    bg: 'rgba(23, 93, 220, 0.15)',
    color: '#175DDC',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M12 2v20"/></svg>`,
  },
  {
    id: 'proxmox',
    label: 'Proxmox',
    keywords: ['proxmox', 'pve'],
    bg: 'rgba(229, 112, 0, 0.15)',
    color: '#E57000',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 6 11 12 5 18"/><polyline points="19 6 13 12 19 18"/></svg>`,
  },
  {
    id: 'docker',
    label: 'Docker',
    keywords: ['docker', 'ghcr', 'hub.docker'],
    bg: 'rgba(36, 150, 237, 0.15)',
    color: '#2496ED',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="7" width="3" height="3"/><rect x="10" y="7" width="3" height="3"/><rect x="14" y="7" width="3" height="3"/><rect x="10" y="3.5" width="3" height="3"/><path d="M3 13h17c-.5 4-3.5 6.5-8.5 6.5S4 17 3 13z"/></svg>`,
  },
  {
    id: 'tailscale',
    label: 'Tailscale',
    keywords: ['tailscale', 'headscale'],
    bg: 'rgba(59, 130, 246, 0.15)',
    color: '#3B82F6',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="6" r="2" opacity="0.35"/><circle cx="12" cy="6" r="2" opacity="0.35"/><circle cx="18" cy="6" r="2" opacity="0.35"/><circle cx="6" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18" cy="12" r="2"/><circle cx="6" cy="18" r="2" opacity="0.35"/><circle cx="12" cy="18" r="2"/><circle cx="18" cy="18" r="2" opacity="0.35"/></svg>`,
  },
  {
    id: 'rustdesk',
    label: 'RustDesk',
    keywords: ['rustdesk'],
    bg: 'rgba(44, 140, 255, 0.15)',
    color: '#2C8CFF',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 0 1 8.5 6"/><path d="M12 21a9 9 0 0 1-8.5-6"/><circle cx="12" cy="12" r="3"/></svg>`,
  },
  {
    id: 'youtube',
    label: 'YouTube',
    keywords: ['youtube', 'youtu.be'],
    bg: 'rgba(255, 0, 0, 0.14)',
    color: '#FF0000',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="5.5" width="19" height="13" rx="3.5"/><polygon points="10 9 15.5 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>`,
  },
  {
    id: 'google',
    label: 'Google',
    keywords: ['google', 'gmail'],
    bg: 'rgba(66, 133, 244, 0.15)',
    color: '#4285F4',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 12.2c0-.7-.1-1.4-.2-2H12v3.8h4.8c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 2.5-4.3 2.5-7.3z"/><path d="M12 21a9 9 0 1 1 6.3-15.4"/></svg>`,
  },
  {
    id: 'apple',
    label: 'Apple',
    keywords: ['apple', 'icloud'],
    bg: 'rgba(100, 116, 139, 0.16)',
    color: '#475569',
    darkColor: '#CBD5E1',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.36 12.7c0-2.1 1.72-3.12 1.8-3.17-1-1.45-2.53-1.64-3.07-1.67-1.3-.14-2.56.78-3.22.78-.67 0-1.69-.76-2.79-.74-1.43.02-2.76.84-3.5 2.12-1.5 2.6-.38 6.45 1.06 8.56.71 1.03 1.56 2.18 2.68 2.14 1.07-.04 1.48-.69 2.78-.69 1.3 0 1.66.69 2.79.67 1.16-.02 1.89-1.05 2.59-2.08.82-1.2 1.15-2.36 1.17-2.42-.03-.01-2.29-.88-2.29-3.49zM14.24 6.26c.6-.73 1-1.74.89-2.76-.86.04-1.91.57-2.53 1.3-.55.64-1.04 1.68-.91 2.67.96.08 1.95-.49 2.55-1.21z"/></svg>`,
  },
  {
    id: 'microsoft',
    label: 'Microsoft',
    keywords: ['microsoft', 'azure', 'outlook', 'office365', 'live.com'],
    bg: 'rgba(0, 164, 239, 0.15)',
    color: '#00A4EF',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="8.5" height="8.5" rx="1.2"/><rect x="12.5" y="3" width="8.5" height="8.5" rx="1.2" opacity="0.82"/><rect x="3" y="12.5" width="8.5" height="8.5" rx="1.2" opacity="0.82"/><rect x="12.5" y="12.5" width="8.5" height="8.5" rx="1.2" opacity="0.65"/></svg>`,
  },
  {
    id: 'aws',
    label: 'AWS',
    keywords: ['aws', 'amazon'],
    bg: 'rgba(255, 153, 0, 0.15)',
    color: '#FF9900',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 14H7a4 4 0 0 1-.4-7.98A5 5 0 0 1 16.4 7.5 3.3 3.3 0 0 1 17.5 14z"/><path d="M5 17.5c4.5 2.5 9.5 2.5 14 0"/><polyline points="17 16.5 19.5 17.5 18.5 20"/></svg>`,
  },
  {
    id: 'discord',
    label: 'Discord',
    keywords: ['discord'],
    bg: 'rgba(88, 101, 242, 0.16)',
    color: '#5865F2',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 6.5A14 14 0 0 1 15.5 6.5l1.5 2.5a11 11 0 0 1 1.5 7.5l-2.8 1.5-1.2-1.8a11 11 0 0 1-5 0L8.3 18l-2.8-1.5A11 11 0 0 1 7 9l1.5-2.5z"/><circle cx="9.5" cy="12.5" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="12.5" r="1" fill="currentColor" stroke="none"/></svg>`,
  },
  {
    id: 'notion',
    label: 'Notion',
    keywords: ['notion'],
    bg: 'rgba(51, 65, 85, 0.14)',
    color: '#334155',
    darkColor: '#E2E8F0',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 16V8l6 8V8"/></svg>`,
  },
  {
    id: 'fnos',
    label: '飞牛 fnOS',
    keywords: ['fnos', '飞牛', 'fnnas'],
    bg: 'rgba(37, 99, 235, 0.15)',
    color: '#2563EB',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3.5"/><path d="M7.5 15V9h4.5"/><path d="M7.5 12h3.5"/><circle cx="16.5" cy="12" r="2"/></svg>`,
  },
  {
    id: 'synology',
    label: 'NAS',
    keywords: ['synology', '群晖', 'qnap', 'nas'],
    bg: 'rgba(20, 184, 166, 0.15)',
    color: '#0D9488',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><circle cx="7.5" cy="7.5" r="1" fill="currentColor" stroke="none"/><circle cx="7.5" cy="16.5" r="1" fill="currentColor" stroke="none"/></svg>`,
  },
  {
    id: 'netflix',
    label: 'Netflix',
    keywords: ['netflix'],
    bg: 'rgba(229, 9, 20, 0.14)',
    color: '#E50914',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 19.5v-15l11 15v-15"/></svg>`,
  },
  {
    id: 'steam',
    label: 'Steam',
    keywords: ['steam', 'steampowered'],
    bg: 'rgba(27, 40, 56, 0.15)',
    color: '#1B2838',
    darkColor: '#66C0F4',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><circle cx="15" cy="9.5" r="2.5"/><circle cx="9.5" cy="15.5" r="2"/><line x1="13.2" y1="11.3" x2="11" y2="14"/><line x1="3" y1="12.5" x2="7.7" y2="14.7"/></svg>`,
  },
  {
    id: 'npm',
    label: 'npm',
    keywords: ['npmjs', 'npm'],
    bg: 'rgba(203, 56, 55, 0.15)',
    color: '#CB3837',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M8 15V9h8v6"/><line x1="12" y1="9" x2="12" y2="15"/></svg>`,
  },
  {
    id: 'vercel',
    label: 'Vercel',
    keywords: ['vercel'],
    bg: 'rgba(15, 23, 42, 0.14)',
    color: '#0F172A',
    darkColor: '#F8FAFC',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="12 4 21 19 3 19"/></svg>`,
  },
  {
    id: 'gitea',
    label: 'Gitea',
    keywords: ['gitea'],
    bg: 'rgba(96, 153, 38, 0.15)',
    color: '#609926',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8z"/><path d="M16 9h2a2.5 2.5 0 0 1 0 5h-2"/></svg>`,
  },
  {
    id: 'emby',
    label: 'Emby / 影视',
    keywords: ['emby', 'jellyfin', 'plex'],
    bg: 'rgba(82, 181, 75, 0.15)',
    color: '#52B54B',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2.5 21.5 12 12 21.5 2.5 12 12 2.5"/><polygon points="10 8.5 16 12 10 15.5 10 8.5" fill="currentColor" stroke="none"/></svg>`,
  },
  {
    id: 'huggingface',
    label: 'HuggingFace',
    keywords: ['huggingface', 'hf.co'],
    bg: 'rgba(245, 158, 11, 0.16)',
    color: '#D97706',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="9" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1" fill="currentColor" stroke="none"/><path d="M8.5 14.5c1 1.3 2.2 2 3.5 2s2.5-.7 3.5-2"/></svg>`,
  },
  {
    id: 'bilibili',
    label: 'Bilibili',
    keywords: ['bilibili', 'b站'],
    bg: 'rgba(251, 114, 153, 0.16)',
    color: '#FB7299',
    svg: (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="12" rx="3"/><line x1="8" y1="3.5" x2="10.5" y2="7"/><line x1="16" y1="3.5" x2="13.5" y2="7"/><line x1="9" y1="12" x2="9" y2="14"/><line x1="15" y1="12" x2="15" y2="14"/></svg>`,
  },
];

const IGNORED_BRAND_TAGS = new Set([
  'bitwarden',
  '迁移-vault',
  '迁移-随手记',
  'imported',
  'import',
  'default',
  'other',
]);

const ICONHUB_BRAND_ALIASES = {
  bitwarden: ['bitwarden', 'vaultwarden'],
  vaultwarden: ['vaultwarden', 'bitwarden'],
  github: ['github'],
  gitlab: ['gitlab'],
  gitea: ['folder-gitea', 'gitea'],
  telegram: ['telegram'],
  spotify: ['spotify'],
  cloudflare: ['cloudflare'],
  unraid: ['unraid'],
  openai: ['openai', 'chatgpt'],
  chatgpt: ['chatgpt', 'openai'],
  deepseek: ['deepseek'],
  gemini: ['gemini'],
  antigravity: ['antigravity'],
  aliyun: ['aliyun', 'alibaba'],
  阿里云: ['aliyun', 'alibaba'],
  rustdesk: ['rustdesk'],
  tmdb: ['tmdb', 'themoviedb'],
  google: ['google'],
  apple: ['apple'],
  microsoft: ['microsoft'],
  aws: ['aws'],
  docker: ['docker'],
  tailscale: ['tailscale'],
  proxmox: ['pve', 'proxmox'],
  pve: ['pve', 'proxmox'],
  synology: ['synology'],
  群晖: ['synology'],
  fnos: ['fnos'],
  飞牛: ['fnos', '飞牛影视', '飞牛相册'],
  discord: ['discord'],
  netflix: ['netflix'],
  steam: ['steam'],
  npm: ['npm'],
  openlucky: ['lucky', 'openlucky'],
  lucky: ['lucky', 'openlucky'],
  vscode: ['code-server', 'vscode'],
  adguard: ['adguard', 'adguardhome'],
  kuro: ['kuro-hub', 'homenet-hub'],
  homenet: ['kuro-hub', 'homenet-hub'],
  asus: ['asus'],
  router: ['asus'],
  emby: ['emby'],
  minio: ['minio'],
  qbittorrent: ['qbittorrent'],
  authentik: ['authentik'],
};

function tokenizeBrandText(text) {
  const raw = String(text || '').toLowerCase();
  const tokens = new Set();
  for (const part of raw.split(/[^a-z0-9\u4e00-\u9fa5_-]+/)) {
    const clean = part.trim();
    if (clean.length >= 2) tokens.add(clean);
  }
  return { raw, tokens };
}

function extractSearchTokens(item) {
  const primaryText = [
    String(item?.domain || ''),
    String(item?.siteUrl || ''),
    String(item?.title || ''),
  ].join(' ');
  const filteredTags = (Array.isArray(item?.tags) ? item.tags : []).filter(
    (t) => !IGNORED_BRAND_TAGS.has(String(t || '').trim().toLowerCase())
  );
  const primary = tokenizeBrandText(primaryText);
  const full = tokenizeBrandText(`${primaryText} ${filteredTags.join(' ')}`);
  return {
    primaryRaw: primary.raw,
    primaryTokens: primary.tokens,
    raw: full.raw,
    tokens: full.tokens,
  };
}

function matchIconHubWithText(raw, tokens, iconhubCatalog) {
  if (!raw.trim()) return null;
  const expanded = new Set(tokens);
  const preferredOrder = [];
  for (const [key, aliases] of Object.entries(ICONHUB_BRAND_ALIASES)) {
    if (raw.includes(key)) {
      for (const a of aliases) {
        const lower = a.toLowerCase();
        expanded.add(lower);
        preferredOrder.push(lower);
      }
    }
  }

  // Pass 0: preferred alias order (e.g., bitwarden -> /i/bitwarden before /i/vaultwarden)
  for (const pref of preferredOrder) {
    const hit = iconhubCatalog.find((ic) => {
      const slug = String(ic?.slug || '').trim().toLowerCase();
      return slug === pref && ic?.url;
    });
    if (hit) return hit;
  }

  // Pass 1: exact slug or name match
  for (const ic of iconhubCatalog) {
    const slug = String(ic?.slug || '').trim().toLowerCase();
    const name = String(ic?.name || '').trim().toLowerCase();
    if (!slug || !ic?.url) continue;
    if (expanded.has(slug) || (name && expanded.has(name))) {
      return ic;
    }
  }

  // Pass 2: clean substring match for slugs >= 3 chars
  for (const ic of iconhubCatalog) {
    const slug = String(ic?.slug || '').trim().toLowerCase();
    if (!slug || slug.length < 3 || !ic?.url) continue;
    if (raw.includes(slug)) {
      return ic;
    }
  }

  return null;
}

function matchIconHubCatalog(item, iconhubCatalog) {
  if (!Array.isArray(iconhubCatalog) || iconhubCatalog.length === 0) return null;
  const { primaryRaw, primaryTokens, raw, tokens } = extractSearchTokens(item);
  return (
    matchIconHubWithText(primaryRaw, primaryTokens, iconhubCatalog) ||
    matchIconHubWithText(raw, tokens, iconhubCatalog)
  );
}

function matchBuiltinBrand(item) {
  const { primaryRaw, raw } = extractSearchTokens(item);
  // Match domain/siteUrl/title first, then non-generic tags
  for (const haystack of [primaryRaw, raw]) {
    if (!haystack.trim()) continue;
    for (const brand of BRAND_ICON_REGISTRY) {
      for (const kw of brand.keywords) {
        if (haystack.includes(kw)) return brand;
      }
    }
  }
  return null;
}

function resolveAutoIcon(item, iconhubCatalog = []) {
  const ih = matchIconHubCatalog(item, iconhubCatalog);
  if (ih) {
    const safe = safeUrl(ih.url, { allowRelative: true });
    if (safe) {
      return { kind: 'img', src: safe, label: `IconHub · ${ih.name || ih.slug}` };
    }
  }
  const brand = matchBuiltinBrand(item);
  if (brand) {
    return { kind: 'brand', brand, label: `内置品牌 · ${brand.label}` };
  }
  const catId = CATEGORY_MAP.has(item?.category) ? item.category : 'other';
  return { kind: 'category', catId, label: `分类默认 · ${getCategoryLabel(catId)}` };
}

function renderBrandOrCategoryInnerHtml(item, iconSize = 18) {
  const brand = matchBuiltinBrand(item);
  if (brand) {
    return {
      cls: 'is-brand',
      style: `background:${brand.bg};color:${brand.color};`,
      inner: brand.svg(iconSize),
    };
  }
  const catId = CATEGORY_MAP.has(item?.category) ? item.category : 'other';
  return {
    cls: `tone-${esc(catId)}`,
    style: '',
    inner: svgCategoryIcon(catId, iconSize),
  };
}

function renderItemIconVisual(item, iconhubCatalog = [], iconSize = 18) {
  const iconType = String(item?.iconType || 'auto').trim().toLowerCase();
  const iconValue = String(item?.iconValue || '').trim();

  if (iconType === 'emoji' && iconValue) {
    return {
      cls: 'is-emoji',
      style: '',
      inner: `<span aria-hidden="true">${esc(iconValue)}</span>`,
      desc: `Emoji · ${iconValue}`,
    };
  }

  if ((iconType === 'iconhub' || iconType === 'url') && iconValue) {
    const safe = safeUrl(iconValue, { allowRelative: true });
    if (safe) {
      return {
        cls: 'is-img',
        style: '',
        inner: `<img class="kc-brand-img" src="${esc(safe)}" alt="" width="26" height="26" loading="lazy" data-kc-img-fallback="1" data-kc-fb-cat="${esc(item?.category || 'other')}" data-kc-fb-title="${esc(item?.title || '')}" data-kc-fb-domain="${esc(item?.domain || '')}" />`,
        desc: iconType === 'iconhub' ? 'IconHub 图标' : '自定义图片 URL',
      };
    }
  }

  // Default: 'auto'
  const auto = resolveAutoIcon(item, iconhubCatalog);
  if (auto.kind === 'img') {
    return {
      cls: 'is-img',
      style: '',
      inner: `<img class="kc-brand-img" src="${esc(auto.src)}" alt="" width="26" height="26" loading="lazy" data-kc-img-fallback="1" data-kc-fb-cat="${esc(item?.category || 'other')}" data-kc-fb-title="${esc(item?.title || '')}" data-kc-fb-domain="${esc(item?.domain || '')}" />`,
      desc: auto.label,
    };
  }
  if (auto.kind === 'brand') {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const col = isDark && auto.brand.darkColor ? auto.brand.darkColor : auto.brand.color;
    return {
      cls: 'is-brand',
      style: `background:${auto.brand.bg};color:${col};`,
      inner: auto.brand.svg(iconSize),
      desc: auto.label,
    };
  }
  return {
    cls: `tone-${esc(auto.catId)}`,
    style: '',
    inner: svgCategoryIcon(auto.catId, iconSize),
    desc: auto.label,
  };
}

function bindIconImgFallbacks(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('img[data-kc-img-fallback]').forEach((img) => {
    if (img.dataset.kcFbBound === '1') return;
    img.dataset.kcFbBound = '1';
    img.addEventListener(
      'error',
      () => {
        const tile = img.closest('.kc-cat-tile');
        const fallbackItem = {
          category: img.getAttribute('data-kc-fb-cat') || 'other',
          title: img.getAttribute('data-kc-fb-title') || '',
          domain: img.getAttribute('data-kc-fb-domain') || '',
        };
        const fb = renderBrandOrCategoryInnerHtml(fallbackItem, 18);
        if (tile) {
          tile.classList.remove('is-img');
          tile.classList.add(fb.cls);
          if (fb.style) tile.setAttribute('style', fb.style);
          tile.innerHTML = fb.inner;
        } else {
          img.replaceWith(document.createTextNode('🔑'));
        }
      },
      { once: true }
    );
  });
}

/* ============================================================================
 * PIN-Safe Fetch Helper (Prevents 401 Wrong-PIN from triggering Host Logout)
 * ============================================================================ */
async function pinApiPost(path, body) {
  let res;
  try {
    res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body ?? {}),
    });
  } catch (networkErr) {
    const err = new Error('无法连接到 Kuro Hub 服务，请检查网络或服务状态');
    err.status = 0;
    err.cause = networkErr;
    throw err;
  }

  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } else {
    const text = await res.text().catch(() => '');
    data = text ? { error: text } : null;
  }

  if (!res.ok) {
    // Only dispatch host logout if this is genuinely a missing host login cookie
    const isPinRejection =
      data?.remainingAttempts !== undefined ||
      data?.lockedUntil !== undefined ||
      data?.code === 'INVALID_PIN' ||
      data?.code === 'KEYCHAIN_LOCKED' ||
      /PIN|密码|锁/i.test(String(data?.error || data?.message || ''));

    if (res.status === 401 && !isPinRejection) {
      window.dispatchEvent(new CustomEvent('homenet:unauthorized', { detail: { path } }));
    }

    const err = new Error((data && (data.error || data.message)) || `请求失败 (${res.status})`);
    err.status = res.status;
    err.code = data?.code || '';
    err.data = data;
    throw err;
  }

  return data;
}

/* ============================================================================
 * Cryptographically Strong Password Generator + Strength Estimator
 * ============================================================================ */
function secureRandomIndex(max) {
  if (max <= 1) return 0;
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let val = 0;
  do {
    crypto.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return val % max;
}

function generateStrongPassword({ length = 20, upper = true, lower = true, digits = true, symbols = true } = {}) {
  const len = Math.max(12, Math.min(32, Number(length) || 20));
  const pools = [];
  if (upper) pools.push('ABCDEFGHJKLMNPQRSTUVWXYZ');
  if (lower) pools.push('abcdefghijkmnopqrstuvwxyz');
  if (digits) pools.push('23456789');
  if (symbols) pools.push('!@#$%^&*()-_=+[]{}');
  if (!pools.length) pools.push('abcdefghijkmnopqrstuvwxyz23456789');

  const allChars = pools.join('');
  const chars = [];
  for (const pool of pools) {
    chars.push(pool[secureRandomIndex(pool.length)]);
  }
  while (chars.length < len) {
    chars.push(allChars[secureRandomIndex(allChars.length)]);
  }
  // Fisher-Yates shuffle
  for (let i = chars.length - 1; i > 0; i--) {
    const j = secureRandomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

function evaluatePasswordStrength(pw) {
  const s = String(pw || '');
  if (!s) return { pct: 0, label: '未生成', tone: 'danger' };
  let charset = 0;
  if (/[a-z]/.test(s)) charset += 26;
  if (/[A-Z]/.test(s)) charset += 26;
  if (/[0-9]/.test(s)) charset += 10;
  if (/[^a-zA-Z0-9]/.test(s)) charset += 28;
  const entropy = s.length * Math.log2(Math.max(charset, 1));
  if (entropy < 45) return { pct: 28, label: '较弱', tone: 'danger' };
  if (entropy < 68) return { pct: 56, label: '中等', tone: 'warn' };
  if (entropy < 92) return { pct: 80, label: '强', tone: 'accent' };
  return { pct: 100, label: '极强', tone: 'ok' };
}

/* ============================================================================
 * Formatting Helpers
 * ============================================================================ */
function getCategoryLabel(catId) {
  return CATEGORY_MAP.get(catId)?.label || '其他';
}

function getCategoryTone(catId) {
  return CATEGORY_MAP.get(catId)?.tone || 'neutral';
}

function getAuditBadge(action) {
  const key = String(action || '').toLowerCase();
  const meta = AUDIT_ACTION_META[key] || { label: action || '操作', tone: 'neutral' };
  return badgeHtml(meta.label, meta.tone);
}

function formatRemainingMinutes(expiresAt) {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.max(1, Math.ceil(ms / 60_000));
}

function formatLockoutBanner(lockError, lockedUntil, remainingAttempts) {
  const parts = [];
  if (lockError) parts.push(lockError);
  if (lockedUntil) {
    const ms = new Date(lockedUntil).getTime() - Date.now();
    if (Number.isFinite(ms) && ms > 0) {
      const mins = Math.max(1, Math.ceil(ms / 60_000));
      parts.push(`已触发防爆破锁定，约 ${mins} 分钟后可重试（至 ${fmtDate(lockedUntil).slice(11)}）`);
    }
  } else if (typeof remainingAttempts === 'number' && remainingAttempts >= 0 && lockError) {
    if (!lockError.includes('剩余') && !lockError.includes('还可尝试')) {
      parts.push(`还可尝试 ${remainingAttempts} 次`);
    }
  }
  return parts.join(' · ');
}

function parseTagsInput(raw) {
  return String(raw || '')
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((v, i, arr) => arr.indexOf(v) === i);
}

/* ============================================================================
 * Main Native-ESM Plugin View Entry
 * ============================================================================ */
export async function renderView(hostEl, _ctx) {
  let destroyed = false;

  // Lock & Auth state
  let checkingLock = true;
  let lockSubmitting = false;
  let lockError = '';
  let lockState = {
    pinConfigured: false,
    unlocked: false,
    expiresAt: null,
    autoLockMinutes: 15,
    lockedUntil: null,
    remainingAttempts: null,
  };

  // Workbench state (NEVER holds plaintext passwords!)
  let workbenchMounted = false;
  let summary = {
    totalCount: 0,
    pinnedMax: 6,
    pendingProposalCount: 0,
    categories: [],
    pinnedItems: [],
    bitwardenSync: {
      configured: false,
      enabled: false,
      autoSyncEnabled: false,
      syncIntervalMinutes: 360,
      serverHost: '',
      lastSyncAt: '',
      lastSyncStatus: '',
      lastSyncError: '',
      lastSyncSummary: null,
    },
  };
  let iconhubCatalog = [];
  let iconhubLoadStarted = false;
  let quickSyncing = false;
  let searchQuery = '';
  let selectedCategory = '';
  let isComposing = false;
  let searchLoading = false;
  let searchResults = [];
  let searchTotalMatched = 0;
  let searchReqSeq = 0;

  // Ephemeral memory & timers (strictly wiped on lock / drawer close / unmount)
  let searchDebounceTimer = null;
  let ttlTickInterval = null;
  let clipboardWipeTimer = null;
  let lastCopiedSecret = '';
  const activeRevealIntervals = new Set();
  const decryptedMemory = new Map();

  function wipeDecryptedMemory() {
    for (const id of activeRevealIntervals) {
      clearInterval(id);
    }
    activeRevealIntervals.clear();
    decryptedMemory.clear();
  }

  function clearClipboardTimer() {
    if (clipboardWipeTimer) {
      clearTimeout(clipboardWipeTimer);
      clipboardWipeTimer = null;
    }
    lastCopiedSecret = '';
  }

  async function writeClipboard(text) {
    const val = String(text ?? '');
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(val);
      return true;
    }
    const ta = document.createElement('textarea');
    ta.value = val;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('execCommand copy failed');
    return true;
  }

  async function copySecretWithAutoWipe(secretValue, toastMsg = '已复制密码（30 秒后自动清空剪贴板）') {
    try {
      await writeClipboard(secretValue);
      toast(toastMsg, 'ok', 3600);
      clearClipboardTimer();
      lastCopiedSecret = String(secretValue ?? '');
      clipboardWipeTimer = setTimeout(async () => {
        const expected = lastCopiedSecret;
        lastCopiedSecret = '';
        clipboardWipeTimer = null;
        try {
          if (navigator.clipboard && window.isSecureContext) {
            let shouldClear = true;
            try {
              const current = await navigator.clipboard.readText();
              if (current && expected && current !== expected) {
                shouldClear = false;
              }
            } catch {
              // readText permission may not be granted; proceed with best-effort clear
            }
            if (shouldClear) {
              await navigator.clipboard.writeText('');
            }
          }
        } catch {
          // Document may be unfocused; ignore silently
        }
      }, CLIPBOARD_WIPE_MS);
    } catch {
      toast('复制失败，请检查浏览器剪贴板权限', 'warn');
    }
  }

  async function copyPlainField(value, toastMsg = '已复制账号') {
    try {
      await writeClipboard(value);
      toast(toastMsg, 'ok');
    } catch {
      toast('复制失败，请检查浏览器剪贴板权限', 'warn');
    }
  }

  function isLockedError(err) {
    return (
      err?.status === 423 ||
      err?.code === 'KEYCHAIN_LOCKED' ||
      err?.data?.code === 'KEYCHAIN_LOCKED'
    );
  }

  function forceLockLocal(message = '钥匙串会话已过期并自动锁定，请重新解锁') {
    wipeDecryptedMemory();
    clearClipboardTimer();
    stopTtlTicker();
    closeDrawer(true);
    closeModal(true);
    workbenchMounted = false;
    searchQuery = '';
    selectedCategory = '';
    searchResults = [];
    summary = {
      totalCount: 0,
      pinnedMax: 6,
      pendingProposalCount: 0,
      categories: [],
      pinnedItems: [],
      bitwardenSync: { configured: false, enabled: false, autoSyncEnabled: false, syncIntervalMinutes: 360, serverHost: '', lastSyncAt: '', lastSyncStatus: '', lastSyncError: '', lastSyncSummary: null },
    };
    lockState = {
      ...lockState,
      pinConfigured: true,
      unlocked: false,
      expiresAt: null,
    };
    lockError = '';
    if (message) toast(message, 'warn');
    if (!destroyed) render();
  }

  function handleKeychainError(err, fallbackMsg = '操作失败') {
    if (isLockedError(err)) {
      forceLockLocal('钥匙串会话已过期，已自动锁定并清空临时明文');
      return true;
    }
    toast(err?.message || fallbackMsg, 'danger');
    return false;
  }

  /* ==========================================================================
   * TTL Ticker
   * ========================================================================== */
  function stopTtlTicker() {
    if (ttlTickInterval) {
      clearInterval(ttlTickInterval);
      ttlTickInterval = null;
    }
  }

  function updateTtlPill() {
    const pill = hostEl.querySelector('#kcTtlPill');
    if (!pill) return;
    const mins = formatRemainingMinutes(lockState.expiresAt);
    if (mins === 0) {
      forceLockLocal('钥匙串解锁时长已到期，已自动锁定');
      return;
    }
    const label = mins ? `已解锁 · 剩余约 ${mins} 分钟` : '已解锁';
    pill.innerHTML = `<span class="kc-ttl-dot" aria-hidden="true"></span><span>${esc(label)}</span>`;
  }

  function startTtlTicker() {
    stopTtlTicker();
    updateTtlPill();
    ttlTickInterval = setInterval(() => {
      if (destroyed || !lockState.unlocked) {
        stopTtlTicker();
        return;
      }
      updateTtlPill();
    }, 30_000);
  }

  /* ==========================================================================
   * Data Loading
   * ========================================================================== */
  async function loadLockStatus() {
    checkingLock = true;
    render();
    try {
      const res = await apiGet(`${API_BASE}/lock-status`);
      if (destroyed) return;
      lockState = {
        pinConfigured: Boolean(res?.pinConfigured),
        unlocked: Boolean(res?.unlocked),
        expiresAt: res?.expiresAt || null,
        autoLockMinutes: Number(res?.autoLockMinutes) || 15,
        lockedUntil: res?.lockedUntil || null,
        remainingAttempts: res?.remainingAttempts ?? null,
      };
      checkingLock = false;
      if (lockState.unlocked) {
        await refreshWorkbenchData();
      } else {
        render();
      }
    } catch (err) {
      checkingLock = false;
      lockError = err?.message || '无法读取钥匙串安全状态';
      if (!destroyed) render();
    }
  }

  async function loadIconHubCatalogOnce() {
    if (iconhubLoadStarted) return;
    iconhubLoadStarted = true;
    try {
      const res = await apiGet('/api/iconhub/icons');
      if (destroyed) return;
      if (Array.isArray(res?.icons)) {
        iconhubCatalog = res.icons.filter((ic) => ic && ic.url);
        if (workbenchMounted && lockState.unlocked) {
          syncWorkbenchHeaderAndCategories();
          renderBitwardenQuickBar();
          renderResultsSlot();
        }
      }
    } catch {
      // IconHub plugin may be disabled or unavailable: degrade gracefully to built-in brand SVGs
      iconhubCatalog = [];
    }
  }

  async function refreshSummary({ silent = false } = {}) {
    try {
      const res = await apiGet(`${API_BASE}/summary`);
      if (destroyed) return false;
      summary = {
        totalCount: Number(res?.totalCount ?? 0),
        pinnedMax: Number(res?.pinnedMax ?? 6),
        pendingProposalCount: Number(res?.pendingProposalCount ?? 0),
        categories: Array.isArray(res?.categories) ? res.categories : [],
        pinnedItems: Array.isArray(res?.pinnedItems) ? res.pinnedItems : [],
        bitwardenSync: res?.bitwardenSync && typeof res.bitwardenSync === 'object'
          ? res.bitwardenSync
          : { configured: false, enabled: false, autoSyncEnabled: false, syncIntervalMinutes: 360, serverHost: '', lastSyncAt: '', lastSyncStatus: '', lastSyncError: '', lastSyncSummary: null },
      };
      loadIconHubCatalogOnce();
      if (!workbenchMounted) {
        renderWorkbenchShell();
      } else {
        syncWorkbenchHeaderAndCategories();
        renderBitwardenQuickBar();
        if (!searchQuery.trim() && !selectedCategory) {
          renderResultsSlot();
        }
      }
      return true;
    } catch (err) {
      if (handleKeychainError(err, '加载钥匙串概览失败')) return false;
      if (!silent && !workbenchMounted) renderWorkbenchShell();
      return false;
    }
  }

  async function runQuery({ silent = false } = {}) {
    const q = searchQuery.trim();
    const cat = selectedCategory;
    if (!q && !cat) {
      searchLoading = false;
      searchResults = [];
      searchTotalMatched = 0;
      renderResultsSlot();
      return;
    }

    const seq = ++searchReqSeq;
    if (!silent) {
      searchLoading = true;
      renderResultsSlot();
    }

    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (cat) params.set('category', cat);
    params.set('limit', '40');

    try {
      const res = await apiGet(`${API_BASE}/items?${params.toString()}`);
      if (destroyed || seq !== searchReqSeq) return;
      searchLoading = false;
      searchResults = Array.isArray(res?.items) ? res.items : [];
      searchTotalMatched = Number(res?.totalMatched ?? searchResults.length);
      renderResultsSlot();
    } catch (err) {
      if (destroyed || seq !== searchReqSeq) return;
      searchLoading = false;
      if (handleKeychainError(err, '检索凭据失败')) return;
      renderResultsSlot();
    }
  }

  async function refreshWorkbenchData() {
    const ok = await refreshSummary();
    if (!ok || destroyed) return;
    if (searchQuery.trim() || selectedCategory) {
      await runQuery({ silent: true });
    } else {
      renderResultsSlot();
    }
  }

  /* ==========================================================================
   * Render Lock Screen (.kc-lock-shell)
   * ========================================================================== */
  function render() {
    if (destroyed) return;
    if (checkingLock) {
      workbenchMounted = false;
      hostEl.innerHTML = `
        <div class="kc-lock-shell">
          <div class="kc-lock-card is-loading">
            <div class="kc-lock-badge">${svgShieldKey(28)}</div>
            <div class="muted" style="font-size:13px;">正在检查个人钥匙串安全状态…</div>
          </div>
        </div>
      `;
      return;
    }

    if (!lockState.unlocked) {
      workbenchMounted = false;
      stopTtlTicker();
      renderLockScreen();
      return;
    }

    if (!workbenchMounted) {
      renderWorkbenchShell();
    } else {
      syncWorkbenchHeaderAndCategories();
      renderResultsSlot();
    }
  }

  function renderLockScreen() {
    if (!lockState.pinConfigured) {
      hostEl.innerHTML = `
        <div class="kc-lock-shell">
          <section class="kc-lock-card" aria-label="初始化个人钥匙串独立密码">
            <div class="kc-lock-badge">${svgShieldKey(28)}</div>
            <div class="kc-lock-head">
              <h2 class="kc-lock-title">初始化个人钥匙串</h2>
              <p class="kc-lock-desc">独立加密存储，与往来账密码及底层 Agent 密钥库物理隔离。请设置 4–64 位独立主解锁密码。</p>
            </div>
            ${lockError ? `<div class="kc-lock-error" role="alert">${esc(lockError)}</div>` : ''}
            <form class="kc-lock-form" id="kcSetupPinForm">
              <div class="field">
                <label for="kcSetupPin1">设置解锁密码 <span class="muted mono" style="font-weight:500;">4–64 位</span></label>
                <input id="kcSetupPin1" type="password" minlength="4" maxlength="64" autocomplete="new-password" placeholder="输入独立解锁密码" required />
              </div>
              <div class="field">
                <label for="kcSetupPin2">确认解锁密码</label>
                <input id="kcSetupPin2" type="password" minlength="4" maxlength="64" autocomplete="new-password" placeholder="再次输入以确认" required />
              </div>
              <button type="submit" class="btn btn-primary btn-lg" id="btnKcSetupPin" ${lockSubmitting ? 'disabled' : ''}>
                ${lockSubmitting ? '初始化加密库中…' : '创建钥匙串并解锁'}
              </button>
            </form>
            <div class="kc-lock-hint">
              ${svgLock(14)}
              <span>全部账号、密码与私钥均使用独立 AES-256-GCM 加密落盘，列表与卡片默认防窥不展示明文。</span>
            </div>
          </section>
        </div>
      `;

      const pin1El = hostEl.querySelector('#kcSetupPin1');
      pin1El?.focus();

      hostEl.querySelector('#kcSetupPinForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (lockSubmitting) return;
        const pin = hostEl.querySelector('#kcSetupPin1')?.value || '';
        const confirmPin = hostEl.querySelector('#kcSetupPin2')?.value || '';
        if (pin.length < 4 || pin.length > 64) {
          lockError = '解锁密码长度须为 4–64 位';
          render();
          return;
        }
        if (pin !== confirmPin) {
          lockError = '两次输入的解锁密码不一致';
          render();
          return;
        }
        lockSubmitting = true;
        lockError = '';
        render();
        try {
          const res = await pinApiPost(`${API_BASE}/pin/setup`, { pin, confirmPin });
          lockSubmitting = false;
          lockState = {
            pinConfigured: true,
            unlocked: Boolean(res?.unlocked ?? true),
            expiresAt: res?.expiresAt || null,
            autoLockMinutes: Number(res?.autoLockMinutes) || 15,
            lockedUntil: null,
            remainingAttempts: null,
          };
          toast('个人钥匙串已创建并解锁', 'ok');
          await refreshWorkbenchData();
        } catch (err) {
          lockSubmitting = false;
          lockError = err?.message || '初始化解锁密码失败';
          if (!destroyed) render();
        }
      });
      return;
    }

    const bannerText = formatLockoutBanner(
      lockError,
      lockState.lockedUntil,
      lockState.remainingAttempts
    );
    const isLockedOut = Boolean(
      lockState.lockedUntil && new Date(lockState.lockedUntil).getTime() > Date.now()
    );

    hostEl.innerHTML = `
      <div class="kc-lock-shell">
        <section class="kc-lock-card" aria-label="解锁个人钥匙串">
          <div class="kc-lock-badge">${svgShieldKey(28)}</div>
          <div class="kc-lock-head">
            <h2 class="kc-lock-title">个人钥匙串已锁定</h2>
            <p class="kc-lock-desc">独立加密存储，与往来账密码及底层 Agent 密钥库物理隔离。输入独立密码以解锁当前会话。</p>
          </div>
          ${
            bannerText
              ? `<div class="kc-lock-error ${isLockedOut ? 'is-warn' : ''}" role="alert">${esc(bannerText)}</div>`
              : ''
          }
          <form class="kc-lock-form" id="kcUnlockPinForm">
            <div class="field">
              <label for="kcUnlockPinInput">钥匙串解锁密码</label>
              <input id="kcUnlockPinInput" type="password" autocomplete="current-password" placeholder="输入密码后按 Enter 解锁" required ${isLockedOut ? 'disabled' : ''} />
            </div>
            <button type="submit" class="btn btn-primary btn-lg" id="btnKcUnlockPin" ${lockSubmitting || isLockedOut ? 'disabled' : ''}>
              ${lockSubmitting ? '验证中…' : '解锁进入钥匙串'}
            </button>
          </form>
          <div class="kc-lock-hint">
            ${svgLock(14)}
            <span>解锁后默认 <strong>${esc(String(lockState.autoLockMinutes || 15))} 分钟</strong>自动重新锁定，支持随时一键手动锁定。</span>
          </div>
        </section>
      </div>
    `;

    const inputEl = hostEl.querySelector('#kcUnlockPinInput');
    if (!isLockedOut) inputEl?.focus();

    hostEl.querySelector('#kcUnlockPinForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (lockSubmitting) return;
      const pin = hostEl.querySelector('#kcUnlockPinInput')?.value || '';
      if (!pin) {
        lockError = '请输入解锁密码';
        render();
        return;
      }
      lockSubmitting = true;
      lockError = '';
      render();
      try {
        const res = await pinApiPost(`${API_BASE}/pin/unlock`, { pin });
        lockSubmitting = false;
        lockState = {
          pinConfigured: true,
          unlocked: Boolean(res?.unlocked ?? true),
          expiresAt: res?.expiresAt || null,
          autoLockMinutes: Number(res?.autoLockMinutes) || lockState.autoLockMinutes || 15,
          lockedUntil: null,
          remainingAttempts: null,
        };
        toast('个人钥匙串已解锁', 'ok');
        await refreshWorkbenchData();
      } catch (err) {
        lockSubmitting = false;
        if (err?.data) {
          if (err.data.lockedUntil !== undefined) lockState.lockedUntil = err.data.lockedUntil;
          if (err.data.remainingAttempts !== undefined) {
            lockState.remainingAttempts = err.data.remainingAttempts;
          }
        }
        lockError = err?.message || '解锁密码错误';
        if (!destroyed) render();
      }
    });
  }

  /* ==========================================================================
   * Render Anti-Peep Main Workbench Shell (Mounted Once -> IME-Safe Search)
   * ========================================================================== */
  function renderWorkbenchShell() {
    workbenchMounted = true;
    const mins = formatRemainingMinutes(lockState.expiresAt);
    const ttlLabel = mins ? `已解锁 · 剩余约 ${mins} 分钟` : '已解锁';

    hostEl.innerHTML = `
      <div class="kc-shell">
        <header class="kc-topbar">
          <div class="kc-topbar-brand">
            <div class="kc-brand-badge">${svgShieldKey(22)}</div>
            <div class="kc-brand-text">
              <h1 class="kc-brand-title">个人钥匙串</h1>
              <div class="kc-brand-sub">
                独立 AES-256-GCM 加密 · 共 <strong id="kcTotalCount">${esc(String(summary.totalCount))}</strong> 条凭据 · 防窥按需召回
              </div>
            </div>
          </div>

          <div class="kc-topbar-actions">
            <span class="kc-ttl-pill" id="kcTtlPill" title="会话到期后自动锁定并清空临时明文">
              <span class="kc-ttl-dot" aria-hidden="true"></span>
              <span>${esc(ttlLabel)}</span>
            </span>

            <button type="button" class="btn btn-ghost btn-sm kc-proposal-btn" id="btnKcProposals">
              待审提案
            </button>

            <button type="button" class="btn btn-ghost btn-sm" id="btnKcAudit">
              ${svgAudit(14)}<span>审计日志</span>
            </button>

            <button type="button" class="btn btn-tonal btn-sm kc-bw-btn" id="btnKcBitwarden" title="配置或拉取自托管 Bitwarden / Vaultwarden 同步">
              ${renderBitwardenLogoHtml(15, false, iconhubCatalog)}<span>Bitwarden 同步</span>
            </button>

            <button type="button" class="btn btn-tonal btn-sm" id="btnKcImport">
              ${svgImport(14)}<span>导入迁移</span>
            </button>

            <button type="button" class="btn btn-ghost btn-icon btn-sm" id="btnKcSettings" title="安全设置（修改密码 / 自动锁定）" aria-label="安全设置">
              ${svgSettings(16)}
            </button>

            <button type="button" class="btn btn-ghost btn-sm" id="btnKcLockNow">
              ${svgLock(14)}<span>立即锁定</span>
            </button>

            <button type="button" class="btn btn-primary btn-sm" id="btnKcCreate">
              ${svgPlus(14)}<span>新建凭据</span>
            </button>
          </div>
        </header>

        <section class="kc-hero-panel" aria-label="防窥按需检索">
          <div class="kc-search-wrap">
            <span class="kc-search-icon">${svgSearch(18)}</span>
            <input
              type="text"
              id="kcSearchInput"
              class="kc-search-input"
              placeholder="搜索站点、标题、域名、账号或标签…"
              autocomplete="off"
              spellcheck="false"
              value="${esc(searchQuery)}"
            />
            <div class="kc-search-right">
              <button
                type="button"
                id="btnKcSearchClear"
                class="kc-search-clear ${searchQuery ? '' : 'is-hidden'}"
                aria-label="清空搜索"
                title="清空搜索"
              >
                ${svgClose(13)}
              </button>
              <kbd class="kc-kbd-hint" aria-hidden="true">/</kbd>
            </div>
          </div>

          <div class="kc-cat-strip" id="kcCatStrip" role="group" aria-label="按分类召回"></div>
        </section>

        <div id="kcBwQuickBarSlot"></div>

        <section id="kcResultsSlot" aria-live="polite"></section>
      </div>
    `;

    bindWorkbenchShellEvents();
    syncWorkbenchHeaderAndCategories();
    renderBitwardenQuickBar();
    renderResultsSlot();
    startTtlTicker();
  }

  function syncWorkbenchHeaderAndCategories() {
    const countEl = hostEl.querySelector('#kcTotalCount');
    if (countEl) countEl.textContent = String(summary.totalCount);

    const propBtn = hostEl.querySelector('#btnKcProposals');
    if (propBtn) {
      const pending = Number(summary.pendingProposalCount || 0);
      if (pending > 0) {
        propBtn.className = 'btn btn-sm kc-proposal-btn has-pending';
        propBtn.innerHTML = `<span class="kc-proposal-dot" aria-hidden="true"></span><span>待审提案 (${esc(String(pending))})</span>`;
      } else {
        propBtn.className = 'btn btn-ghost btn-sm kc-proposal-btn';
        propBtn.textContent = '待审提案';
      }
    }

    const catStrip = hostEl.querySelector('#kcCatStrip');
    if (catStrip) {
      const countMap = new Map();
      for (const c of summary.categories || []) {
        countMap.set(c.id, Number(c.count || 0));
      }
      catStrip.innerHTML = CATEGORIES.map((cat) => {
        const active = selectedCategory === cat.id;
        const cnt = countMap.has(cat.id) ? countMap.get(cat.id) : 0;
        return `
          <button
            type="button"
            class="kc-cat-pill ${active ? 'is-active' : ''}"
            data-kc-cat="${esc(cat.id)}"
            aria-pressed="${active ? 'true' : 'false'}"
          >
            ${svgCategoryIcon(cat.id, 14)}
            <span>${esc(cat.label)}</span>
            <span class="kc-cat-count">${esc(String(cnt))}</span>
          </button>
        `;
      }).join('');

      catStrip.querySelectorAll('[data-kc-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const catId = btn.getAttribute('data-kc-cat') || '';
          selectedCategory = selectedCategory === catId ? '' : catId;
          syncWorkbenchHeaderAndCategories();
          runQuery();
        });
      });
    }

    const bwBtn = hostEl.querySelector('#btnKcBitwarden');
    if (bwBtn) {
      const bw = summary.bitwardenSync || {};
      let dotHtml = '';
      if (bw.configured) {
        const dotCls =
          bw.lastSyncStatus === 'ok'
            ? 'is-ok'
            : bw.lastSyncStatus === 'error'
              ? 'is-err'
              : 'is-idle';
        dotHtml = `<span class="kc-bw-dot ${dotCls}" aria-hidden="true"></span>`;
      }
      bwBtn.innerHTML = `${renderBitwardenLogoHtml(15, quickSyncing, iconhubCatalog)}<span>Bitwarden 同步</span>${dotHtml}`;
      bindBitwardenLogoFallbacks(bwBtn);
    }

    updateTtlPill();
  }

  function renderBitwardenQuickBar() {
    const slot = hostEl.querySelector('#kcBwQuickBarSlot');
    if (!slot) return;
    const bw = summary.bitwardenSync || {};
    if (!bw.configured) {
      slot.innerHTML = '';
      return;
    }

    const statusBadge =
      bw.lastSyncStatus === 'ok'
        ? badgeHtml('同步正常', 'ok')
        : bw.lastSyncStatus === 'error'
          ? badgeHtml('上次同步异常', 'danger')
          : badgeHtml('已配置 · 待同步', 'accent');

    const sum = bw.lastSyncSummary || null;
    const metricText = sum
      ? `新增 ${Number(sum.createdCount || 0)} · 更新 ${Number(sum.updatedCount || 0)} · 总计 ${Number(sum.totalSynced ?? sum.totalUpstream ?? 0)}`
      : '';
    const lastTimeText = bw.lastSyncAt ? `上次同步 ${fmtRelative(bw.lastSyncAt)}` : '尚未执行首次同步';
    const autoText = bw.autoSyncEnabled
      ? `自动同步每 ${bw.syncIntervalMinutes >= 60 ? `${Math.round(bw.syncIntervalMinutes / 60)} 小时` : `${bw.syncIntervalMinutes} 分钟`}`
      : '手动同步';

    slot.innerHTML = `
      <div class="kc-bw-quickbar" aria-label="Bitwarden 快捷同步栏">
        <div class="kc-bw-quickbar-left">
          <span class="kc-bw-quickbar-title">${renderBitwardenLogoHtml(16, quickSyncing, iconhubCatalog)}<span>Bitwarden 直连</span></span>
          ${bw.serverHost ? `<span class="kc-domain-pill">${esc(bw.serverHost)}</span>` : ''}
          ${statusBadge}
          <span title="${bw.lastSyncAt ? esc(fmtDate(bw.lastSyncAt)) : ''}">${esc(lastTimeText)}</span>
          ${metricText ? `<span class="mono" style="font-size:11.5px;">${esc(metricText)}</span>` : ''}
          <span class="muted">${esc(autoText)}</span>
        </div>
        <div class="kc-bw-quickbar-actions">
          <button type="button" class="btn btn-primary btn-sm" id="btnKcBwQuickSync" ${quickSyncing ? 'disabled' : ''}>
            ${svgSync(13, quickSyncing)}<span>${quickSyncing ? '拉取同步中…' : '立即同步'}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" id="btnKcBwQuickCfg">配置</button>
        </div>
      </div>
    `;

    bindBitwardenLogoFallbacks(slot);
    slot.querySelector('#btnKcBwQuickCfg')?.addEventListener('click', () => openImportMigrateModal('bitwarden'));
    slot.querySelector('#btnKcBwQuickSync')?.addEventListener('click', async () => {
      if (quickSyncing) return;
      quickSyncing = true;
      syncWorkbenchHeaderAndCategories();
      renderBitwardenQuickBar();
      try {
        const res = await apiPost(`${API_BASE}/bitwarden/sync`, {});
        quickSyncing = false;
        toast(
          `Bitwarden 同步完成：新增 ${res?.createdCount ?? 0} · 更新 ${res?.updatedCount ?? 0} · 共 ${res?.totalSynced ?? 0} 条`,
          'ok'
        );
        await refreshWorkbenchData();
      } catch (err) {
        quickSyncing = false;
        if (err?.code === 'BITWARDEN_2FA_REQUIRED' || /2FA|两步验证/.test(String(err?.message || ''))) {
          toast(err.message, 'warn', 5000);
          openImportMigrateModal('bitwarden');
        } else {
          handleKeychainError(err, 'Bitwarden 拉取同步失败');
        }
        await refreshSummary({ silent: true });
      }
    });
  }

  function bindWorkbenchShellEvents() {
    hostEl.querySelector('#btnKcCreate')?.addEventListener('click', () => openCreateDrawer());
    hostEl.querySelector('#btnKcBitwarden')?.addEventListener('click', () => openImportMigrateModal('bitwarden'));
    hostEl.querySelector('#btnKcImport')?.addEventListener('click', () => openImportMigrateModal('import'));
    hostEl.querySelector('#btnKcAudit')?.addEventListener('click', () => openGlobalAuditDrawer());
    hostEl.querySelector('#btnKcProposals')?.addEventListener('click', () => openProposalsDrawer());
    hostEl.querySelector('#btnKcSettings')?.addEventListener('click', () => openSecuritySettingsModal());

    hostEl.querySelector('#btnKcLockNow')?.addEventListener('click', async () => {
      try {
        await apiPost(`${API_BASE}/pin/lock`);
      } catch {
        // Always lock locally even if request fails
      }
      forceLockLocal('个人钥匙串已锁定');
    });

    const searchInput = hostEl.querySelector('#kcSearchInput');
    const clearBtn = hostEl.querySelector('#btnKcSearchClear');

    const syncClearBtn = () => {
      if (!clearBtn) return;
      clearBtn.classList.toggle('is-hidden', !searchQuery);
    };

    const scheduleSearch = () => {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        runQuery();
      }, 220);
    };

    searchInput?.addEventListener('compositionstart', () => {
      isComposing = true;
    });
    searchInput?.addEventListener('compositionend', () => {
      isComposing = false;
      searchQuery = searchInput.value;
      syncClearBtn();
      scheduleSearch();
    });
    searchInput?.addEventListener('input', () => {
      searchQuery = searchInput.value;
      syncClearBtn();
      if (!isComposing) scheduleSearch();
    });
    searchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && searchQuery) {
        e.preventDefault();
        searchQuery = '';
        searchInput.value = '';
        syncClearBtn();
        runQuery();
      }
    });

    clearBtn?.addEventListener('click', () => {
      searchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      syncClearBtn();
      runQuery();
    });
  }

  /* ==========================================================================
   * Render Results Slot (#kcResultsSlot): Anti-Peep Home vs Filtered Grid
   * ========================================================================== */
  function renderCardHtml(item) {
    const catId = CATEGORY_MAP.has(item.category) ? item.category : 'other';
    const catLabel = getCategoryLabel(catId);
    const catTone = getCategoryTone(catId);
    const safeSite = safeUrl(item.siteUrl || '');
    const domainText = item.domain || '';
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const shownTags = tags.slice(0, 4);
    const extraTags = tags.length - shownTags.length;
    const iconVis = renderItemIconVisual(item, iconhubCatalog, 19);

    return `
      <article class="kc-card" data-kc-card-id="${esc(item.id)}">
        <div class="kc-card-top">
          <button
            type="button"
            class="kc-cat-tile kc-icon-trigger ${iconVis.cls}"
            ${iconVis.style ? `style="${esc(iconVis.style)}"` : ''}
            data-kc-quick-icon="${esc(item.id)}"
            title="点击更换图标（当前：${esc(iconVis.desc)}）"
            aria-label="更换凭据图标"
          >${iconVis.inner}</button>
          <div class="kc-card-heading">
            <div class="kc-card-title" title="${esc(item.title)}">${esc(item.title)}</div>
            <div class="kc-card-meta-row">
              ${badgeHtml(catLabel, catTone)}
              ${
                domainText
                  ? safeSite
                    ? `<a class="kc-domain-pill" href="${esc(safeSite)}" target="_blank" rel="noopener noreferrer" title="${esc(safeSite)}">${esc(domainText)}</a>`
                    : `<span class="kc-domain-pill" title="${esc(domainText)}">${esc(domainText)}</span>`
                  : ''
              }
            </div>
          </div>
          <button
            type="button"
            class="kc-pin-btn ${item.pinned ? 'is-pinned' : ''}"
            data-kc-toggle-pin="${esc(item.id)}"
            data-kc-pinned="${item.pinned ? '1' : '0'}"
            title="${item.pinned ? '取消置顶' : '置顶到防窥首页（最多 6 条）'}"
            aria-label="${item.pinned ? '取消置顶' : '置顶'}"
          >
            ${svgStar(15, Boolean(item.pinned))}
          </button>
        </div>

        <div class="kc-card-body">
          <div class="kc-user-line">
            <span class="kc-user-val" title="防窥掩码账号">${esc(item.usernamePreview || '未设置账号')}</span>
            ${item.hasSecret ? `<span class="kc-secret-dots" aria-label="密码已加密隐藏">••••••••</span>` : ''}
          </div>
          <div class="kc-tag-row">
            ${shownTags.map((t) => `<span class="kc-tag">${esc(t)}</span>`).join('')}
            ${extraTags > 0 ? `<span class="kc-tag">+${esc(String(extraTags))}</span>` : ''}
            ${item.hasSecondarySecret ? `<span class="kc-tag is-sec">含辅助密钥</span>` : ''}
          </div>
        </div>

        <div class="kc-card-actions">
          <button
            type="button"
            class="kc-card-btn"
            data-kc-copy-user="${esc(item.id)}"
            ${item.usernamePreview ? '' : 'disabled'}
            title="复制账号"
          >
            ${svgCopy(13)}<span>复制账号</span>
          </button>
          <button
            type="button"
            class="kc-card-btn is-primary-act"
            data-kc-copy-secret="${esc(item.id)}"
            ${item.hasSecret ? '' : 'disabled'}
            title="复制密码（30 秒后自动清空剪贴板）"
          >
            ${svgCopy(13)}<span>复制密码</span>
          </button>
          <button
            type="button"
            class="kc-card-btn"
            data-kc-open-detail="${esc(item.id)}"
            title="查看或编辑凭据详情"
          >
            <span>详情</span>
          </button>
        </div>
      </article>
    `;
  }

  function renderResultsSlot() {
    const slot = hostEl.querySelector('#kcResultsSlot');
    if (!slot) return;

    const q = searchQuery.trim();
    const cat = selectedCategory;
    const isFiltering = Boolean(q || cat);

    if (!isFiltering) {
      // Anti-Peep Default Home: ONLY pinned items (max 6)
      const pinned = (summary.pinnedItems || []).slice(0, summary.pinnedMax || 6);
      const hiddenCount = Math.max(0, summary.totalCount - pinned.length);

      if (pinned.length > 0) {
        slot.innerHTML = `
          <div class="kc-stage-card">
            <div class="kc-stage-head">
              <div class="kc-stage-title-row">
                <h2 class="kc-stage-title">置顶常用</h2>
                <span class="kc-stage-pill">${esc(String(pinned.length))} / ${esc(String(summary.pinnedMax || 6))}</span>
                <span class="kc-stage-sub">卡片永不显示明文密码，点击即按需复制</span>
              </div>
            </div>
            <div class="kc-card-grid">
              ${pinned.map((item) => renderCardHtml(item)).join('')}
            </div>
            <div class="kc-antipeep-footer">
              ${svgEyeOff(15)}
              <span>
                ${
                  hiddenCount > 0
                    ? `其余 ${esc(String(hiddenCount))} 条凭据已默认隐藏，输入关键词或点击上方分类按需召回`
                    : `共 ${esc(String(summary.totalCount))} 条凭据均处于防窥保护，卡片永不展示明文密码`
                }
              </span>
            </div>
          </div>
        `;
      } else if (summary.totalCount > 0) {
        slot.innerHTML = `
          <div class="kc-stage-card">
            <div class="kc-empty-vault">
              <div class="kc-empty-icon">${svgEyeOff(28)}</div>
              <h3 class="kc-empty-title">共 ${esc(String(summary.totalCount))} 条加密凭据已默认隐藏</h3>
              <p class="kc-empty-desc">
                为防止旁人窥屏，首页默认不平铺全量清单。请输入上方搜索关键词或点击分类按需召回，也可在常用凭据上点亮星标置顶（最多 ${esc(String(summary.pinnedMax || 6))} 条）。
              </p>
              <div class="kc-empty-actions">
                <button type="button" class="btn btn-primary btn-sm" id="btnKcEmptyCreate">${svgPlus(14)}<span>新建凭据</span></button>
                <button type="button" class="btn btn-tonal btn-sm" id="btnKcEmptyImport">${svgSync(14)}<span>连接 Bitwarden / 导入迁移</span></button>
              </div>
            </div>
          </div>
        `;
      } else {
        slot.innerHTML = `
          <div class="kc-stage-card">
            <div class="kc-empty-vault">
              <div class="kc-empty-icon">${svgShieldKey(30)}</div>
              <h3 class="kc-empty-title">个人钥匙串已就绪</h3>
              <p class="kc-empty-desc">
                所有凭据均采用独立 AES-256-GCM 加密存储，支持防窥按需召回、15 秒限时查看与 30 秒剪贴板自动清空。
              </p>
              <div class="kc-empty-actions">
                <button type="button" class="btn btn-primary" id="btnKcEmptyCreate">${svgPlus(15)}<span>新建第一条凭据</span></button>
                <button type="button" class="btn btn-tonal" id="btnKcEmptyImport">${svgSync(15)}<span>连接 Bitwarden / 导入迁移</span></button>
              </div>
            </div>
          </div>
        `;
      }

      bindResultSlotEvents(slot);
      return;
    }

    // Filtered / Search Results
    const filterBadges = [];
    if (cat) filterBadges.push(`分类：${getCategoryLabel(cat)}`);
    if (q) filterBadges.push(`关键词「${q}」`);

    if (searchLoading) {
      slot.innerHTML = `
        <div class="kc-stage-card">
          <div class="kc-stage-head">
            <div class="kc-stage-title-row">
              <h2 class="kc-stage-title">按需召回结果</h2>
              <span class="kc-stage-sub">${esc(filterBadges.join(' · '))}</span>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="btnKcResetFilter">返回防窥首页</button>
          </div>
          <div class="kc-loading-row">正在安全检索加密索引…</div>
        </div>
      `;
      bindResultSlotEvents(slot);
      return;
    }

    slot.innerHTML = `
      <div class="kc-stage-card">
        <div class="kc-stage-head">
          <div class="kc-stage-title-row">
            <h2 class="kc-stage-title">按需召回结果</h2>
            <span class="kc-stage-pill">命中 ${esc(String(searchTotalMatched))} 条</span>
            <span class="kc-stage-sub">${esc(filterBadges.join(' · '))}</span>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="btnKcResetFilter">返回防窥首页</button>
        </div>
        ${
          searchResults.length > 0
            ? `<div class="kc-card-grid">${searchResults.map((item) => renderCardHtml(item)).join('')}</div>`
            : emptyStateHtml({
                title: '未找到匹配的凭据',
                desc: '请尝试缩短关键词、切换分类，或直接新建凭据。',
                actionHtml: `
                  <div style="display:flex;gap:8px;justify-content:center;margin-top:10px;">
                    <button type="button" class="btn btn-tonal btn-sm" id="btnKcResetFilter2">返回防窥首页</button>
                    <button type="button" class="btn btn-primary btn-sm" id="btnKcEmptyCreate">新建凭据</button>
                  </div>
                `,
              })
        }
      </div>
    `;

    bindResultSlotEvents(slot);
  }

  function resetToHome() {
    searchQuery = '';
    selectedCategory = '';
    const inputEl = hostEl.querySelector('#kcSearchInput');
    if (inputEl) inputEl.value = '';
    hostEl.querySelector('#btnKcSearchClear')?.classList.add('is-hidden');
    syncWorkbenchHeaderAndCategories();
    renderResultsSlot();
  }

  function bindResultSlotEvents(slot) {
    bindIconImgFallbacks(slot);
    slot.querySelector('#btnKcEmptyCreate')?.addEventListener('click', () => openCreateDrawer());
    slot.querySelector('#btnKcEmptyImport')?.addEventListener('click', () => openImportMigrateModal('bitwarden'));
    slot.querySelector('#btnKcResetFilter')?.addEventListener('click', resetToHome);
    slot.querySelector('#btnKcResetFilter2')?.addEventListener('click', resetToHome);

    slot.querySelectorAll('[data-kc-quick-icon]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-kc-quick-icon');
        if (!id) return;
        const pool = [...(summary.pinnedItems || []), ...(searchResults || [])];
        const found = pool.find((x) => x.id === id);
        if (found) openQuickIconModal(found);
      });
    });

    slot.querySelectorAll('[data-kc-toggle-pin]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-kc-toggle-pin');
        const nextPinned = btn.getAttribute('data-kc-pinned') !== '1';
        btn.disabled = true;
        try {
          await apiPost(`${API_BASE}/items/${encodeURIComponent(id)}/pin`, { pinned: nextPinned });
          toast(nextPinned ? '已置顶到防窥首页' : '已取消置顶', 'ok');
          await refreshWorkbenchData();
        } catch (err) {
          btn.disabled = false;
          handleKeychainError(err, '更新置顶状态失败');
        }
      });
    });

    slot.querySelectorAll('[data-kc-copy-user]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-kc-copy-user');
        btn.disabled = true;
        try {
          const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(id)}/reveal`, {
            field: 'username',
            reason: 'copy',
          });
          const val = res?.data?.username ?? '';
          if (!val) {
            toast('该凭据未设置账号', 'info');
          } else {
            await copyPlainField(val, '已复制账号');
          }
        } catch (err) {
          handleKeychainError(err, '复制账号失败');
        } finally {
          btn.disabled = false;
        }
      });
    });

    slot.querySelectorAll('[data-kc-copy-secret]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-kc-copy-secret');
        btn.disabled = true;
        try {
          const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(id)}/reveal`, {
            field: 'secret',
            reason: 'copy',
          });
          const val = res?.data?.secret ?? '';
          if (!val) {
            toast('该凭据未设置主密码', 'info');
          } else {
            await copySecretWithAutoWipe(val, '已复制密码（30 秒后自动清空剪贴板）');
          }
        } catch (err) {
          handleKeychainError(err, '复制密码失败');
        } finally {
          btn.disabled = false;
        }
      });
    });

    slot.querySelectorAll('[data-kc-open-detail]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-kc-open-detail');
        if (id) openDetailDrawer(id);
      });
    });
  }

  /* ==========================================================================
   * Strong Password Generator Widget Helper (Reusable in Create & Edit Drawers)
   * ========================================================================== */
  function renderPasswordGeneratorHtml(prefix) {
    return `
      <div class="kc-pwgen-panel is-hidden" id="${prefix}PwgenPanel">
        <div class="kc-pwgen-preview" id="${prefix}PwgenPreview">—</div>
        <div class="kc-pwgen-strength">
          <div class="kc-strength-track">
            <div class="kc-strength-fill tone-ok" id="${prefix}PwgenBar" style="width:100%;"></div>
          </div>
          <span class="mono" id="${prefix}PwgenStrengthLbl" style="min-width:34px;text-align:right;font-weight:700;">极强</span>
        </div>
        <div class="kc-pwgen-slider-row">
          <span>长度</span>
          <input type="range" min="12" max="32" value="20" id="${prefix}PwgenLen" />
          <span class="mono" id="${prefix}PwgenLenVal" style="min-width:26px;text-align:right;font-weight:700;">20</span>
        </div>
        <div class="kc-pwgen-opts">
          <label class="kc-check-row"><input type="checkbox" id="${prefix}PwgenUpper" checked /><span>大写 A-Z</span></label>
          <label class="kc-check-row"><input type="checkbox" id="${prefix}PwgenLower" checked /><span>小写 a-z</span></label>
          <label class="kc-check-row"><input type="checkbox" id="${prefix}PwgenDigits" checked /><span>数字 0-9</span></label>
          <label class="kc-check-row"><input type="checkbox" id="${prefix}PwgenSymbols" checked /><span>符号 !@#</span></label>
        </div>
        <div class="kc-pwgen-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="${prefix}PwgenRegen">重新生成</button>
          <button type="button" class="btn btn-primary btn-sm" id="${prefix}PwgenApply">一键填入主密码</button>
        </div>
      </div>
    `;
  }

  function bindPasswordGenerator(bodyEl, prefix, onApply) {
    const panel = bodyEl.querySelector(`#${prefix}PwgenPanel`);
    const previewEl = bodyEl.querySelector(`#${prefix}PwgenPreview`);
    const barEl = bodyEl.querySelector(`#${prefix}PwgenBar`);
    const lblEl = bodyEl.querySelector(`#${prefix}PwgenStrengthLbl`);
    const lenEl = bodyEl.querySelector(`#${prefix}PwgenLen`);
    const lenValEl = bodyEl.querySelector(`#${prefix}PwgenLenVal`);
    const upperEl = bodyEl.querySelector(`#${prefix}PwgenUpper`);
    const lowerEl = bodyEl.querySelector(`#${prefix}PwgenLower`);
    const digitsEl = bodyEl.querySelector(`#${prefix}PwgenDigits`);
    const symbolsEl = bodyEl.querySelector(`#${prefix}PwgenSymbols`);
    if (!panel) return { toggle: () => {} };

    let currentPw = '';

    const regen = () => {
      const len = Number(lenEl?.value || 20);
      if (lenValEl) lenValEl.textContent = String(len);
      // Guarantee at least one character set remains checked
      if (!upperEl?.checked && !lowerEl?.checked && !digitsEl?.checked && !symbolsEl?.checked) {
        if (lowerEl) lowerEl.checked = true;
      }
      currentPw = generateStrongPassword({
        length: len,
        upper: Boolean(upperEl?.checked),
        lower: Boolean(lowerEl?.checked),
        digits: Boolean(digitsEl?.checked),
        symbols: Boolean(symbolsEl?.checked),
      });
      if (previewEl) previewEl.textContent = currentPw;
      const st = evaluatePasswordStrength(currentPw);
      if (barEl) {
        barEl.style.width = `${st.pct}%`;
        barEl.className = `kc-strength-fill tone-${st.tone}`;
      }
      if (lblEl) lblEl.textContent = st.label;
    };

    lenEl?.addEventListener('input', regen);
    [upperEl, lowerEl, digitsEl, symbolsEl].forEach((el) => el?.addEventListener('change', regen));
    bodyEl.querySelector(`#${prefix}PwgenRegen`)?.addEventListener('click', regen);
    bodyEl.querySelector(`#${prefix}PwgenApply`)?.addEventListener('click', () => {
      if (!currentPw) regen();
      onApply(currentPw);
      panel.classList.add('is-hidden');
      toast('已填入高强度随机密码', 'ok');
    });

    return {
      toggle() {
        const opening = panel.classList.contains('is-hidden');
        panel.classList.toggle('is-hidden', !opening);
        if (opening) regen();
      },
      wipe() {
        currentPw = '';
        if (previewEl) previewEl.textContent = '—';
      },
    };
  }

  /* ==========================================================================
   * Custom Key-Value Field Rows Helper
   * ========================================================================== */
  function renderCustomFieldRowHtml(field = { label: '', value: '', sensitive: false }) {
    const labelText = field.label ?? field.name ?? '';
    return `
      <div class="kc-custom-row" data-kc-cf-row>
        <input type="text" class="kc-input" data-kc-cf-name placeholder="字段名" value="${esc(labelText)}" />
        <input type="${field.sensitive ? 'password' : 'text'}" class="kc-input mono" data-kc-cf-val placeholder="字段值" value="${esc(field.value || '')}" />
        <label class="kc-check-row" title="标记为敏感字段">
          <input type="checkbox" data-kc-cf-sens ${field.sensitive ? 'checked' : ''} />
          <span style="font-size:12px;">敏感</span>
        </label>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-kc-cf-del aria-label="删除字段" title="删除字段">
          ${svgClose(13)}
        </button>
      </div>
    `;
  }

  function bindCustomFieldRowEvents(row) {
    const sensEl = row.querySelector('[data-kc-cf-sens]');
    const valEl = row.querySelector('[data-kc-cf-val]');
    sensEl?.addEventListener('change', () => {
      if (valEl) valEl.type = sensEl.checked ? 'password' : 'text';
    });
    row.querySelector('[data-kc-cf-del]')?.addEventListener('click', () => row.remove());
  }

  function collectCustomFields(containerEl) {
    const result = [];
    containerEl?.querySelectorAll('[data-kc-cf-row]').forEach((row) => {
      const label = (row.querySelector('[data-kc-cf-name]')?.value || '').trim();
      const value = row.querySelector('[data-kc-cf-val]')?.value || '';
      const sensitive = Boolean(row.querySelector('[data-kc-cf-sens]')?.checked);
      if (label || value) {
        result.push({ label: label || '未命名字段', value, sensitive });
      }
    });
    return result;
  }

  /* ==========================================================================
   * Configurable Credential Icon Picker (Auto / IconHub / Custom URL / Emoji)
   * ========================================================================== */
  function renderIconPickerMountHtml(prefix) {
    return `<div class="kc-field" id="${prefix}IconMount"></div>`;
  }

  function bindIconPicker(containerEl, prefix, initialState, getPreviewMeta, { startExpanded = false } = {}) {
    const mount = containerEl.querySelector(`#${prefix}IconMount`);
    const state = {
      iconType: ['auto', 'iconhub', 'url', 'emoji'].includes(String(initialState?.iconType || 'auto'))
        ? String(initialState.iconType)
        : 'auto',
      iconValue: String(initialState?.iconValue || ''),
      expanded: Boolean(startExpanded),
      hubFilter: '',
    };

    if (!mount) {
      return {
        getValue: () => ({ iconType: state.iconType, iconValue: state.iconValue }),
        refreshPreview: () => {},
      };
    }

    const renderPicker = () => {
      const meta = typeof getPreviewMeta === 'function' ? getPreviewMeta() : {};
      const previewItem = {
        ...meta,
        iconType: state.iconType,
        iconValue: state.iconValue,
      };
      const vis = renderItemIconVisual(previewItem, iconhubCatalog, 20);
      const autoInfo = resolveAutoIcon(meta, iconhubCatalog);

      let panelBodyHtml = '';
      if (state.iconType === 'auto') {
        panelBodyHtml = `
          <div class="muted" style="font-size:12px;line-height:1.55;">
            根据站点域名与标题自动优先匹配 IconHub 品牌图标，未命中时使用内置彩色品牌图标（GitHub、Telegram、OpenAI、Cloudflare、DeepSeek、Gemini、Unraid 等）。
            <div style="margin-top:6px;color:var(--text-primary);font-weight:600;">当前自动命中：${esc(autoInfo.label)}</div>
          </div>
        `;
      } else if (state.iconType === 'iconhub') {
        const q = state.hubFilter.trim().toLowerCase();
        const filtered = iconhubCatalog.filter((ic) => {
          if (!q) return true;
          const hay = `${ic.slug || ''} ${ic.name || ''} ${ic.category || ''}`.toLowerCase();
          return hay.includes(q);
        });
        panelBodyHtml = `
          <input
            type="text"
            class="kc-input"
            id="${prefix}IhSearch"
            placeholder="搜索 IconHub 图标名称、标识或分类…"
            value="${esc(state.hubFilter)}"
            autocomplete="off"
          />
          ${
            iconhubCatalog.length === 0
              ? `<div class="muted" style="font-size:12px;padding:8px 2px;">未检测到可用的 IconHub 图标库（可能未启用 IconHub 插件），您仍可使用「自动匹配」「图片 URL」或「Emoji」。</div>`
              : filtered.length === 0
                ? `<div class="muted" style="font-size:12px;padding:8px 2px;">没有匹配的 IconHub 图标，请更换关键词。</div>`
                : `<div class="kc-icon-grid">
                    ${filtered
                      .slice(0, 60)
                      .map((ic) => {
                        const safe = safeUrl(ic.url, { allowRelative: true });
                        if (!safe) return '';
                        const selected = state.iconValue === safe || state.iconValue === ic.url;
                        return `
                          <button
                            type="button"
                            class="kc-icon-opt ${selected ? 'is-selected' : ''}"
                            data-kc-pick-ih="${esc(safe)}"
                            title="${esc(ic.name || ic.slug)}"
                          >
                            <img src="${esc(safe)}" alt="" width="26" height="26" loading="lazy" />
                            <span class="kc-icon-opt-label">${esc(ic.name || ic.slug)}</span>
                          </button>
                        `;
                      })
                      .join('')}
                  </div>`
          }
        `;
      } else if (state.iconType === 'url') {
        const validUrl = !state.iconValue || Boolean(safeUrl(state.iconValue, { allowRelative: true }));
        panelBodyHtml = `
          <div class="kc-field">
            <input
              type="text"
              class="kc-input mono"
              id="${prefix}IconUrlInput"
              placeholder="https://example.com/favicon.png 或 /i/vaultwarden"
              value="${esc(state.iconValue)}"
              autocomplete="off"
            />
            <div class="muted" style="font-size:11.5px;">
              ${
                validUrl
                  ? '支持 https:// 图标地址或站内 /i/ 路径，加载失败将自动回退为品牌图标。'
                  : '<span style="color:var(--danger-text);">地址格式无效，仅允许 http(s):// 或 / 开头的站内路径</span>'
              }
            </div>
          </div>
        `;
      } else if (state.iconType === 'emoji') {
        panelBodyHtml = `
          <input
            type="text"
            class="kc-input"
            id="${prefix}IconEmojiInput"
            maxlength="16"
            placeholder="输入或从下方点选 Emoji（如 🔐）"
            value="${esc(state.iconValue)}"
            autocomplete="off"
          />
          <div class="kc-emoji-grid">
            ${EMOJI_PRESETS.map(
              (em) => `
                <button
                  type="button"
                  class="kc-emoji-opt ${state.iconValue === em ? 'is-selected' : ''}"
                  data-kc-pick-emoji="${esc(em)}"
                >${esc(em)}</button>
              `
            ).join('')}
          </div>
        `;
      }

      mount.innerHTML = `
        <div class="kc-icon-field-bar">
          <div class="kc-icon-field-left">
            <div class="kc-cat-tile ${vis.cls}" ${vis.style ? `style="${esc(vis.style)}"` : ''} id="${prefix}IconPreviewTile">
              ${vis.inner}
            </div>
            <div class="kc-icon-field-meta">
              <span class="kc-icon-field-name">凭据图标</span>
              <span class="kc-icon-field-sub">${esc(vis.desc)}</span>
            </div>
          </div>
          <button type="button" class="btn btn-tonal btn-sm" id="${prefix}ToggleIconPicker">
            ${svgPalette(13)}<span>${state.expanded ? '收起选择器' : '更换图标'}</span>
          </button>
        </div>
        <div class="kc-icon-picker-panel ${state.expanded ? '' : 'is-hidden'}" id="${prefix}IconPickerPanel">
          <div class="ios-seg" role="tablist">
            <button type="button" class="ios-seg-btn ${state.iconType === 'auto' ? 'active' : ''}" data-kc-imode="auto">自动匹配</button>
            <button type="button" class="ios-seg-btn ${state.iconType === 'iconhub' ? 'active' : ''}" data-kc-imode="iconhub">IconHub${iconhubCatalog.length ? ` (${iconhubCatalog.length})` : ''}</button>
            <button type="button" class="ios-seg-btn ${state.iconType === 'url' ? 'active' : ''}" data-kc-imode="url">图片 URL</button>
            <button type="button" class="ios-seg-btn ${state.iconType === 'emoji' ? 'active' : ''}" data-kc-imode="emoji">Emoji</button>
          </div>
          ${panelBodyHtml}
        </div>
      `;

      bindIconImgFallbacks(mount);

      mount.querySelector(`#${prefix}ToggleIconPicker`)?.addEventListener('click', () => {
        state.expanded = !state.expanded;
        renderPicker();
      });

      mount.querySelectorAll('[data-kc-imode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.getAttribute('data-kc-imode');
          if (!mode || mode === state.iconType) return;
          state.iconType = mode;
          if (mode === 'auto') {
            state.iconValue = '';
          } else if (mode === 'emoji' && !state.iconValue) {
            state.iconValue = '🔑';
          }
          renderPicker();
        });
      });

      const ihSearch = mount.querySelector(`#${prefix}IhSearch`);
      if (ihSearch) {
        ihSearch.addEventListener('input', (e) => {
          state.hubFilter = e.target.value || '';
          const pos = e.target.selectionStart;
          renderPicker();
          const nextInp = mount.querySelector(`#${prefix}IhSearch`);
          if (nextInp) {
            nextInp.focus();
            if (typeof pos === 'number') nextInp.setSelectionRange(pos, pos);
          }
        });
      }

      mount.querySelectorAll('[data-kc-pick-ih]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.iconType = 'iconhub';
          state.iconValue = btn.getAttribute('data-kc-pick-ih') || '';
          renderPicker();
        });
      });

      const urlInp = mount.querySelector(`#${prefix}IconUrlInput`);
      if (urlInp) {
        urlInp.addEventListener('change', (e) => {
          state.iconType = 'url';
          state.iconValue = (e.target.value || '').trim();
          renderPicker();
        });
        urlInp.addEventListener('input', (e) => {
          state.iconType = 'url';
          state.iconValue = (e.target.value || '').trim();
        });
      }

      const emojiInp = mount.querySelector(`#${prefix}IconEmojiInput`);
      if (emojiInp) {
        emojiInp.addEventListener('input', (e) => {
          state.iconType = 'emoji';
          state.iconValue = (e.target.value || '').trim().slice(0, 16);
          const tile = mount.querySelector(`#${prefix}IconPreviewTile`);
          if (tile && state.iconValue) {
            tile.className = 'kc-cat-tile is-emoji';
            tile.removeAttribute('style');
            tile.innerHTML = `<span aria-hidden="true">${esc(state.iconValue)}</span>`;
          }
        });
      }

      mount.querySelectorAll('[data-kc-pick-emoji]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.iconType = 'emoji';
          state.iconValue = btn.getAttribute('data-kc-pick-emoji') || '🔑';
          renderPicker();
        });
      });
    };

    renderPicker();

    return {
      getValue() {
        const cleanType = state.iconType;
        const cleanValue = cleanType === 'auto' ? '' : String(state.iconValue || '').trim();
        return { iconType: cleanType, iconValue: cleanValue };
      },
      refreshPreview() {
        if (state.iconType === 'auto') renderPicker();
      },
    };
  }

  function openQuickIconModal(item) {
    let saving = false;
    openModal({
      title: `更换图标 · ${item.title || '凭据'}`,
      subtitle: '支持智能品牌匹配、IconHub 图标库、自定义图片 URL 或 Emoji',
      width: 520,
      contentHtml: `
        <div class="kc-form" id="kcQuickIconHost">
          ${renderIconPickerMountHtml('kcQuick')}
          <div class="kc-modal-foot">
            <button type="button" class="btn btn-tonal" id="btnKcQuickIconCancel">取消</button>
            <button type="button" class="btn btn-primary" id="btnKcQuickIconSave">保存图标</button>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        const picker = bindIconPicker(
          bodyEl,
          'kcQuick',
          { iconType: item.iconType || 'auto', iconValue: item.iconValue || '' },
          () => ({ category: item.category, title: item.title, domain: item.domain, siteUrl: item.siteUrl, tags: item.tags }),
          { startExpanded: true }
        );

        bodyEl.querySelector('#btnKcQuickIconCancel')?.addEventListener('click', () => close());
        bodyEl.querySelector('#btnKcQuickIconSave')?.addEventListener('click', async () => {
          if (saving) return;
          const { iconType, iconValue } = picker.getValue();
          if ((iconType === 'iconhub' || iconType === 'url') && !safeUrl(iconValue, { allowRelative: true })) {
            toast('请选择有效图标或输入合法的 http(s) / 站内图标地址', 'warn');
            return;
          }
          if (iconType === 'emoji' && !iconValue) {
            toast('请输入或点选一个 Emoji 图标', 'warn');
            return;
          }
          saving = true;
          const saveBtn = bodyEl.querySelector('#btnKcQuickIconSave');
          if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.textContent = '保存中…';
          }
          try {
            await apiPut(`${API_BASE}/items/${encodeURIComponent(item.id)}`, { iconType, iconValue });
            toast('凭据图标已更新', 'ok');
            close();
            await refreshWorkbenchData();
          } catch (err) {
            saving = false;
            if (saveBtn) {
              saveBtn.disabled = false;
              saveBtn.textContent = '保存图标';
            }
            handleKeychainError(err, '更新图标失败');
          }
        });
      },
    });
  }

  /* ==========================================================================
   * Create Credential Drawer
   * ========================================================================== */
  function openCreateDrawer() {
    wipeDecryptedMemory();

    openDrawer({
      title: '新建加密凭据',
      subtitle: '独立 AES-256-GCM 加密入库 · 支持强密码生成与图标定制',
      width: 580,
      contentHtml: `
        <form class="kc-form" id="kcCreateForm">
          ${renderIconPickerMountHtml('kcNew')}

          <div class="kc-form-row-2">
            <div class="kc-field">
              <label class="kc-field-label" for="kcNewCat">分类</label>
              <select id="kcNewCat" class="kc-select">
                ${CATEGORIES.map((c) => `<option value="${esc(c.id)}" ${c.id === (selectedCategory || 'login') ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
              </select>
            </div>
            <div class="kc-field">
              <label class="kc-field-label" for="kcNewTitle">标题 *</label>
              <input id="kcNewTitle" class="kc-input" type="text" placeholder="例如：GitHub 个人账号" required />
            </div>
          </div>

          <div class="kc-field">
            <label class="kc-field-label" for="kcNewSite">站点地址 / 主机（可选）</label>
            <input id="kcNewSite" class="kc-input mono" type="text" placeholder="https://example.com 或 ssh.example.com:22" />
          </div>

          <label class="kc-check-row">
            <input type="checkbox" id="kcNewPinned" />
            <span>置顶常用（防窥首页最多展示 ${esc(String(summary.pinnedMax || 6))} 条）</span>
          </label>

          <div class="kc-field">
            <label class="kc-field-label" for="kcNewUsername">账号 / 用户名 / Key ID</label>
            <input id="kcNewUsername" class="kc-input mono" type="text" autocomplete="off" placeholder="邮箱、用户名或登录账号" />
          </div>

          <div class="kc-field">
            <div class="kc-field-label">
              <label for="kcNewSecret">主密码 / API Key / 私钥</label>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-ghost btn-sm" id="btnKcNewToggleSecret" style="height:24px;padding:0 8px;font-size:11.5px;">显示/隐藏</button>
                <button type="button" class="btn btn-tonal btn-sm" id="btnKcNewPwgen" style="height:24px;padding:0 9px;font-size:11.5px;">
                  ${svgSpark(12)}<span>生成强密码</span>
                </button>
              </div>
            </div>
            <input id="kcNewSecret" class="kc-input mono" type="password" autocomplete="new-password" placeholder="输入主密码或密钥（加密存储）" />
            ${renderPasswordGeneratorHtml('kcNew')}
          </div>

          <div class="kc-field">
            <div class="kc-field-label">
              <label for="kcNewSecondary">辅助密钥 / TOTP 种子 / 恢复码（可选）</label>
              <button type="button" class="btn btn-ghost btn-sm" id="btnKcNewToggleSec" style="height:24px;padding:0 8px;font-size:11.5px;">显示/隐藏</button>
            </div>
            <input id="kcNewSecondary" class="kc-input mono" type="password" autocomplete="new-password" placeholder="如二次验证恢复码、SSH Passphrase" />
          </div>

          <div class="kc-field">
            <div class="kc-field-label">
              <span>自定义键值字段</span>
              <button type="button" class="btn btn-ghost btn-sm" id="btnKcNewAddCf" style="height:24px;padding:0 8px;font-size:11.5px;">+ 添加字段</button>
            </div>
            <div class="kc-custom-list" id="kcNewCfList"></div>
          </div>

          <div class="kc-field">
            <label class="kc-field-label" for="kcNewTags">标签（逗号分隔）</label>
            <input id="kcNewTags" class="kc-input" type="text" placeholder="工作, 生产环境, 常用" />
          </div>

          <div class="kc-field">
            <label class="kc-field-label" for="kcNewNotes">安全备注（加密保存）</label>
            <textarea id="kcNewNotes" class="kc-textarea" placeholder="补充说明、绑定手机或安全提示…"></textarea>
          </div>

          <div class="kc-drawer-foot">
            <div class="kc-drawer-foot-right">
              <button type="button" class="btn btn-tonal" id="btnKcNewCancel">取消</button>
              <button type="submit" class="btn btn-primary" id="btnKcNewSubmit">加密保存</button>
            </div>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#kcNewTitle')?.focus();

        const iconPicker = bindIconPicker(
          bodyEl,
          'kcNew',
          { iconType: 'auto', iconValue: '' },
          () => ({
            category: bodyEl.querySelector('#kcNewCat')?.value || selectedCategory || 'login',
            title: bodyEl.querySelector('#kcNewTitle')?.value || '',
            siteUrl: bodyEl.querySelector('#kcNewSite')?.value || '',
            domain: bodyEl.querySelector('#kcNewSite')?.value || '',
          })
        );
        bodyEl.querySelector('#kcNewCat')?.addEventListener('change', () => iconPicker.refreshPreview());
        bodyEl.querySelector('#kcNewTitle')?.addEventListener('input', () => iconPicker.refreshPreview());
        bodyEl.querySelector('#kcNewSite')?.addEventListener('input', () => iconPicker.refreshPreview());

        const secretInput = bodyEl.querySelector('#kcNewSecret');
        const secInput = bodyEl.querySelector('#kcNewSecondary');
        const cfList = bodyEl.querySelector('#kcNewCfList');

        bodyEl.querySelector('#btnKcNewToggleSecret')?.addEventListener('click', () => {
          if (secretInput) secretInput.type = secretInput.type === 'password' ? 'text' : 'password';
        });
        bodyEl.querySelector('#btnKcNewToggleSec')?.addEventListener('click', () => {
          if (secInput) secInput.type = secInput.type === 'password' ? 'text' : 'password';
        });

        const pwgen = bindPasswordGenerator(bodyEl, 'kcNew', (pw) => {
          if (secretInput) {
            secretInput.value = pw;
            secretInput.type = 'text';
          }
        });
        bodyEl.querySelector('#btnKcNewPwgen')?.addEventListener('click', () => pwgen.toggle());

        bodyEl.querySelector('#btnKcNewAddCf')?.addEventListener('click', () => {
          const wrap = document.createElement('div');
          wrap.innerHTML = renderCustomFieldRowHtml();
          const row = wrap.firstElementChild;
          if (row && cfList) {
            cfList.appendChild(row);
            bindCustomFieldRowEvents(row);
          }
        });

        bodyEl.querySelector('#btnKcNewCancel')?.addEventListener('click', () => {
          pwgen.wipe();
          close();
        });

        bodyEl.querySelector('#kcCreateForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const title = (bodyEl.querySelector('#kcNewTitle')?.value || '').trim();
          if (!title) {
            toast('请填写凭据标题', 'warn');
            return;
          }
          const submitBtn = bodyEl.querySelector('#btnKcNewSubmit');
          if (submitBtn) submitBtn.disabled = true;

          const { iconType, iconValue } = iconPicker.getValue();
          const payload = {
            category: bodyEl.querySelector('#kcNewCat')?.value || 'login',
            title,
            siteUrl: (bodyEl.querySelector('#kcNewSite')?.value || '').trim(),
            username: bodyEl.querySelector('#kcNewUsername')?.value || '',
            secret: secretInput?.value || '',
            secondarySecret: secInput?.value || '',
            notes: bodyEl.querySelector('#kcNewNotes')?.value || '',
            customFields: collectCustomFields(cfList),
            tags: parseTagsInput(bodyEl.querySelector('#kcNewTags')?.value || ''),
            pinned: Boolean(bodyEl.querySelector('#kcNewPinned')?.checked),
            iconType,
            iconValue,
          };

          try {
            await apiPost(`${API_BASE}/items`, payload);
            pwgen.wipe();
            toast('已加密保存新凭据', 'ok');
            close();
            await refreshWorkbenchData();
          } catch (err) {
            if (submitBtn) submitBtn.disabled = false;
            handleKeychainError(err, '保存凭据失败');
          }
        });
      },
    });
  }

  /* ==========================================================================
   * Right Slide-Out Detail / Edit / Audit Drawer (15s Timed Reveal!)
   * ========================================================================== */
  async function openDetailDrawer(itemId) {
    wipeDecryptedMemory();

    let item = null;
    try {
      const res = await apiGet(`${API_BASE}/items/${encodeURIComponent(itemId)}`);
      item = res?.item || null;
    } catch (err) {
      handleKeychainError(err, '加载凭据详情失败');
      return;
    }
    if (!item || destroyed) {
      toast('未找到该凭据', 'warn');
      return;
    }

    let activeTab = 'detail';
    let auditLogs = null;
    let auditLoading = false;

    // Track which sensitive fields the user explicitly chose to edit
    let usernameDirty = false;
    let secretDirty = false;
    let secondaryDirty = false;
    let notesDirty = false;
    let customFieldsDirty = false;
    let loadedCustomFields = [];

    const catLabel = getCategoryLabel(item.category);
    const drawerTitle = item.title || '凭据详情';
    const drawerSubtitle = `${catLabel}${item.domain ? ` · ${item.domain}` : ''}`;

    const drawerBody = openDrawer({
      title: drawerTitle,
      subtitle: drawerSubtitle,
      width: 600,
      contentHtml: `<div id="kcDetailMount"></div>`,
      onMount(bodyEl, { close }) {
        // Ensure wiping decrypted memory when drawer closes via backdrop, X, or Escape
        const onDrawerClosed = () => wipeDecryptedMemory();
        document.getElementById('activeDrawerClose')?.addEventListener('click', onDrawerClosed, { once: true });
        document.getElementById('activeDrawerBackdrop')?.addEventListener('click', (e) => {
          if (e.target === e.currentTarget) onDrawerClosed();
        });

        const mountEl = bodyEl.querySelector('#kcDetailMount');

        function isDrawerAlive() {
          return !destroyed && document.body.contains(mountEl);
        }

        function startFieldRevealCountdown(fieldKey, plaintext, ttlSec, onRenderSlot) {
          const totalSec = Math.max(5, Number(ttlSec) || 15);
          let remaining = totalSec;

          // Clear any existing countdown for this fieldKey
          const existing = decryptedMemory.get(fieldKey);
          if (existing?.intervalId) {
            clearInterval(existing.intervalId);
            activeRevealIntervals.delete(existing.intervalId);
          }

          const stateObj = { value: String(plaintext ?? ''), remaining, totalSec, intervalId: null };
          decryptedMemory.set(fieldKey, stateObj);

          const stopAndWipe = () => {
            if (stateObj.intervalId) {
              clearInterval(stateObj.intervalId);
              activeRevealIntervals.delete(stateObj.intervalId);
            }
            stateObj.value = '';
            decryptedMemory.delete(fieldKey);
            if (isDrawerAlive()) onRenderSlot(null);
          };

          onRenderSlot(stateObj, stopAndWipe);

          stateObj.intervalId = setInterval(() => {
            if (!isDrawerAlive()) {
              stopAndWipe();
              return;
            }
            stateObj.remaining -= 1;
            if (stateObj.remaining <= 0) {
              stopAndWipe();
            } else {
              onRenderSlot(stateObj, stopAndWipe);
            }
          }, 1000);
          activeRevealIntervals.add(stateObj.intervalId);
        }

        async function loadItemAudit() {
          auditLoading = true;
          renderDrawerContent();
          try {
            const res = await apiGet(`${API_BASE}/items/${encodeURIComponent(item.id)}/audit`);
            if (!isDrawerAlive()) return;
            auditLogs = Array.isArray(res?.logs) ? res.logs : [];
            auditLoading = false;
            renderDrawerContent();
          } catch (err) {
            auditLoading = false;
            if (handleKeychainError(err, '加载访问审计失败')) return;
            auditLogs = [];
            if (isDrawerAlive()) renderDrawerContent();
          }
        }

        function renderDrawerContent() {
          if (!mountEl || !isDrawerAlive()) return;
          const safeSite = safeUrl(item.siteUrl || '');

          const tabsHtml = `
            <div class="kc-drawer-tabs">
              <div class="ios-seg" role="tablist">
                <button type="button" class="ios-seg-btn ${activeTab === 'detail' ? 'active' : ''}" data-kc-dtab="detail">凭据详情</button>
                <button type="button" class="ios-seg-btn ${activeTab === 'audit' ? 'active' : ''}" data-kc-dtab="audit">访问审计</button>
              </div>
              <span class="muted mono" style="font-size:11.5px;">更新于 ${esc(fmtRelative(item.updatedAt))}</span>
            </div>
          `;

          if (activeTab === 'audit') {
            mountEl.innerHTML = `
              ${tabsHtml}
              ${
                auditLoading
                  ? `<div class="kc-loading-row">正在加载访问审计记录…</div>`
                  : !auditLogs || auditLogs.length === 0
                    ? emptyStateHtml({ title: '暂无访问审计记录', desc: '每次临时查看、复制或 MCP 安全检索都会记录在此。' })
                    : `<div class="kc-audit-list">
                        ${auditLogs
                          .map(
                            (log) => `
                            <div class="kc-audit-item">
                              <div class="kc-audit-top">
                                <div class="kc-audit-left">
                                  ${getAuditBadge(log.action)}
                                  <span class="kc-audit-actor">${esc(log.actor || '用户')}</span>
                                </div>
                                <span class="kc-audit-time" title="${esc(fmtDate(log.createdAt))}">${esc(fmtRelative(log.createdAt))}</span>
                              </div>
                              ${log.detail ? `<div class="kc-audit-detail">${esc(log.detail)}</div>` : ''}
                            </div>
                          `
                          )
                          .join('')}
                      </div>`
              }
            `;

            mountEl.querySelectorAll('[data-kc-dtab]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const next = btn.getAttribute('data-kc-dtab');
                if (next === activeTab) return;
                activeTab = next;
                renderDrawerContent();
              });
            });
            return;
          }

          // Tab 1: Detail & Edit Form
          const cfNames = Array.isArray(item.customFieldNames) ? item.customFieldNames : [];
          mountEl.innerHTML = `
            ${tabsHtml}
            <div class="kc-meta-banner">
              ${badgeHtml(catLabel, getCategoryTone(item.category))}
              ${
                safeSite
                  ? `<a class="kc-domain-pill" href="${esc(safeSite)}" target="_blank" rel="noopener noreferrer">${esc(item.domain || safeSite)}</a>`
                  : item.domain
                    ? `<span class="kc-domain-pill">${esc(item.domain)}</span>`
                    : ''
              }
              <span>最近使用：${esc(item.lastUsedAt ? fmtRelative(item.lastUsedAt) : '尚未使用')}</span>
              ${item.source ? `<span class="muted">来源：${esc(item.source)}</span>` : ''}
            </div>

            <form class="kc-form" id="kcEditForm">
              ${renderIconPickerMountHtml('kcEdit')}

              <div class="kc-form-row-2">
                <div class="kc-field">
                  <label class="kc-field-label" for="kcEditCat">分类</label>
                  <select id="kcEditCat" class="kc-select">
                    ${CATEGORIES.map((c) => `<option value="${esc(c.id)}" ${c.id === item.category ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
                  </select>
                </div>
                <div class="kc-field">
                  <label class="kc-field-label" for="kcEditTitle">标题 *</label>
                  <input id="kcEditTitle" class="kc-input" type="text" value="${esc(item.title || '')}" required />
                </div>
              </div>

              <div class="kc-field">
                <label class="kc-field-label" for="kcEditSite">站点地址 / 主机</label>
                <input id="kcEditSite" class="kc-input mono" type="text" value="${esc(item.siteUrl || '')}" placeholder="https://example.com" />
              </div>

              <label class="kc-check-row">
                <input type="checkbox" id="kcEditPinned" ${item.pinned ? 'checked' : ''} />
                <span>置顶常用（最多 ${esc(String(summary.pinnedMax || 6))} 条）</span>
              </label>

              <!-- Username Box -->
              <div class="kc-field">
                <div class="kc-field-label">
                  <span>账号 / 用户名</span>
                  <button type="button" class="btn btn-ghost btn-sm" id="btnKcEditUserMode" style="height:24px;padding:0 8px;font-size:11.5px;">修改账号</button>
                </div>
                <div class="kc-secret-box" id="kcUserBox">
                  <div class="kc-secret-display">
                    <span class="kc-secret-value ${item.usernamePreview ? '' : 'is-masked'}" id="kcUserDisp">${esc(item.usernamePreview || '未设置')}</span>
                    <span id="kcUserTimerSlot"></span>
                  </div>
                  <div id="kcUserBarSlot"></div>
                  <div class="kc-secret-toolbar">
                    <button type="button" class="btn btn-tonal btn-sm" id="btnKcRevealUser" ${item.usernamePreview ? '' : 'disabled'}>
                      ${svgEye(13)}<span>限时查看 (15s)</span>
                    </button>
                    <button type="button" class="btn btn-ghost btn-sm" id="btnKcCopyUser" ${item.usernamePreview ? '' : 'disabled'}>
                      ${svgCopy(13)}<span>复制</span>
                    </button>
                  </div>
                </div>
                <input id="kcEditUserInput" class="kc-input mono" type="text" style="display:none;" placeholder="输入新账号" autocomplete="off" />
              </div>

              <!-- Primary Secret Box -->
              <div class="kc-field">
                <div class="kc-field-label">
                  <span>主密码 / 密钥</span>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="btn btn-ghost btn-sm" id="btnKcEditSecretMode" style="height:24px;padding:0 8px;font-size:11.5px;">修改密码</button>
                    <button type="button" class="btn btn-tonal btn-sm" id="btnKcEditPwgen" style="height:24px;padding:0 9px;font-size:11.5px;">
                      ${svgSpark(12)}<span>生成强密码</span>
                    </button>
                  </div>
                </div>
                <div class="kc-secret-box" id="kcSecretBox">
                  <div class="kc-secret-display">
                    <span class="kc-secret-value is-masked" id="kcSecretDisp">${item.hasSecret ? '••••••••••••' : '未设置'}</span>
                    <span id="kcSecretTimerSlot"></span>
                  </div>
                  <div id="kcSecretBarSlot"></div>
                  <div class="kc-secret-toolbar">
                    <button type="button" class="btn btn-tonal btn-sm" id="btnKcRevealSecret" ${item.hasSecret ? '' : 'disabled'}>
                      ${svgEye(13)}<span>限时查看 (15s)</span>
                    </button>
                    <button type="button" class="btn btn-primary btn-sm" id="btnKcCopySecret" ${item.hasSecret ? '' : 'disabled'}>
                      ${svgCopy(13)}<span>复制密码</span>
                    </button>
                  </div>
                </div>
                <input id="kcEditSecretInput" class="kc-input mono" type="password" style="display:none;" autocomplete="new-password" placeholder="留空不修改，输入新密码将覆盖保存" />
                ${renderPasswordGeneratorHtml('kcEdit')}
              </div>

              <!-- Secondary Secret Box -->
              <div class="kc-field">
                <div class="kc-field-label">
                  <span>辅助密钥 / TOTP / 恢复码</span>
                  <button type="button" class="btn btn-ghost btn-sm" id="btnKcEditSecMode" style="height:24px;padding:0 8px;font-size:11.5px;">修改辅助密钥</button>
                </div>
                <div class="kc-secret-box" id="kcSecBox">
                  <div class="kc-secret-display">
                    <span class="kc-secret-value is-masked" id="kcSecDisp">${item.hasSecondarySecret ? '••••••••••••' : '未设置'}</span>
                    <span id="kcSecTimerSlot"></span>
                  </div>
                  <div id="kcSecBarSlot"></div>
                  <div class="kc-secret-toolbar">
                    <button type="button" class="btn btn-tonal btn-sm" id="btnKcRevealSec" ${item.hasSecondarySecret ? '' : 'disabled'}>
                      ${svgEye(13)}<span>限时查看 (15s)</span>
                    </button>
                    <button type="button" class="btn btn-ghost btn-sm" id="btnKcCopySec" ${item.hasSecondarySecret ? '' : 'disabled'}>
                      ${svgCopy(13)}<span>复制</span>
                    </button>
                  </div>
                </div>
                <input id="kcEditSecInput" class="kc-input mono" type="password" style="display:none;" autocomplete="new-password" placeholder="输入新的辅助密钥 / TOTP / 恢复码" />
              </div>

              <!-- Custom Fields -->
              <div class="kc-field">
                <div class="kc-field-label">
                  <span>自定义字段 ${cfNames.length ? `(${cfNames.length})` : ''}</span>
                  <div style="display:flex;gap:6px;">
                    ${
                      cfNames.length
                        ? `<button type="button" class="btn btn-tonal btn-sm" id="btnKcRevealCf" style="height:24px;padding:0 8px;font-size:11.5px;">${svgEye(12)}<span>查看/编辑</span></button>`
                        : ''
                    }
                    <button type="button" class="btn btn-ghost btn-sm" id="btnKcEditAddCf" style="height:24px;padding:0 8px;font-size:11.5px;">+ 添加字段</button>
                  </div>
                </div>
                <div id="kcEditCfPreview">
                  ${
                    cfNames.length
                      ? `<div class="kc-tag-row">${cfNames.map((n) => `<span class="kc-tag">${esc(n)} · ••••</span>`).join('')}</div>`
                      : `<div class="muted" style="font-size:12px;">暂无自定义字段</div>`
                  }
                </div>
                <div class="kc-custom-list" id="kcEditCfList" style="display:none;"></div>
              </div>

              <!-- Notes -->
              <div class="kc-field">
                <div class="kc-field-label">
                  <span>安全备注</span>
                  <div style="display:flex;gap:6px;">
                    ${
                      item.hasNotes
                        ? `<button type="button" class="btn btn-tonal btn-sm" id="btnKcRevealNotes" style="height:24px;padding:0 8px;font-size:11.5px;">${svgEye(12)}<span>限时查看 (15s)</span></button>`
                        : ''
                    }
                    <button type="button" class="btn btn-ghost btn-sm" id="btnKcEditNotesMode" style="height:24px;padding:0 8px;font-size:11.5px;">编辑备注</button>
                  </div>
                </div>
                <div class="kc-secret-box" id="kcNotesBox">
                  <div class="kc-secret-display">
                    <span class="kc-secret-value ${item.hasNotes ? 'is-masked' : ''}" id="kcNotesDisp" style="white-space:pre-wrap;">${item.hasNotes ? '已加密保存备注（点击查看或编辑）' : '无备注'}</span>
                    <span id="kcNotesTimerSlot"></span>
                  </div>
                  <div id="kcNotesBarSlot"></div>
                </div>
                <textarea id="kcEditNotesInput" class="kc-textarea" style="display:none;" placeholder="输入加密备注…"></textarea>
              </div>

              <!-- Tags -->
              <div class="kc-field">
                <label class="kc-field-label" for="kcEditTags">标签（逗号分隔）</label>
                <input id="kcEditTags" class="kc-input" type="text" value="${esc((item.tags || []).join(', '))}" placeholder="工作, 生产环境" />
              </div>

              <div class="kc-drawer-foot">
                <button type="button" class="btn btn-danger btn-sm" id="btnKcDeleteItem">删除凭据</button>
                <div class="kc-drawer-foot-right">
                  <button type="button" class="btn btn-tonal" id="btnKcEditCancel">关闭</button>
                  <button type="submit" class="btn btn-primary" id="btnKcEditSave">保存修改</button>
                </div>
              </div>
            </form>
          `;

          // Tab events
          mountEl.querySelectorAll('[data-kc-dtab]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const next = btn.getAttribute('data-kc-dtab');
              if (next === activeTab) return;
              wipeDecryptedMemory();
              activeTab = next;
              if (next === 'audit' && auditLogs === null) {
                loadItemAudit();
              } else {
                renderDrawerContent();
              }
            });
          });

          const editIconPicker = bindIconPicker(
            mountEl,
            'kcEdit',
            { iconType: item.iconType || 'auto', iconValue: item.iconValue || '' },
            () => ({
              category: mountEl.querySelector('#kcEditCat')?.value || item.category,
              title: mountEl.querySelector('#kcEditTitle')?.value || item.title,
              siteUrl: mountEl.querySelector('#kcEditSite')?.value || item.siteUrl,
              domain: item.domain || '',
              tags: item.tags || [],
            })
          );
          mountEl.querySelector('#kcEditCat')?.addEventListener('change', () => editIconPicker.refreshPreview());
          mountEl.querySelector('#kcEditTitle')?.addEventListener('input', () => editIconPicker.refreshPreview());
          mountEl.querySelector('#kcEditSite')?.addEventListener('input', () => editIconPicker.refreshPreview());

          // Helper to wire 15s reveal display box
          const bindRevealSlot = ({ fieldKey, apiField, dispId, timerId, barId, maskedText }) => {
            const dispEl = mountEl.querySelector(`#${dispId}`);
            const timerEl = mountEl.querySelector(`#${timerId}`);
            const barEl = mountEl.querySelector(`#${barId}`);

            return async () => {
              try {
                const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(item.id)}/reveal`, {
                  field: apiField,
                  reason: 'view',
                });
                const val = res?.data?.[apiField] ?? '';
                const ttl = Number(res?.ttlSec || 15);
                startFieldRevealCountdown(fieldKey, val, ttl, (st, stopFn) => {
                  if (!dispEl || !timerEl || !barEl) return;
                  if (!st) {
                    dispEl.textContent = maskedText;
                    dispEl.classList.add('is-masked');
                    timerEl.innerHTML = '';
                    barEl.innerHTML = '';
                    return;
                  }
                  dispEl.textContent = st.value || '（空）';
                  dispEl.classList.remove('is-masked');
                  const pct = Math.max(0, Math.round((st.remaining / st.totalSec) * 100));
                  timerEl.innerHTML = `
                    <span class="kc-reveal-timer">
                      <span>${esc(String(st.remaining))}s</span>
                      <button type="button" style="color:inherit;display:inline-flex;align-items:center;" data-kc-hide-now title="立即隐藏">${svgClose(11)}</button>
                    </span>
                  `;
                  timerEl.querySelector('[data-kc-hide-now]')?.addEventListener('click', stopFn);
                  barEl.innerHTML = `<div class="kc-reveal-bar"><div class="kc-reveal-bar-fill" style="width:${pct}%;"></div></div>`;
                });
              } catch (err) {
                handleKeychainError(err, '限时查看失败');
              }
            };
          };

          // Username reveal / copy / edit
          mountEl.querySelector('#btnKcRevealUser')?.addEventListener(
            'click',
            bindRevealSlot({
              fieldKey: 'username',
              apiField: 'username',
              dispId: 'kcUserDisp',
              timerId: 'kcUserTimerSlot',
              barId: 'kcUserBarSlot',
              maskedText: item.usernamePreview || '未设置',
            })
          );
          mountEl.querySelector('#btnKcCopyUser')?.addEventListener('click', async () => {
            try {
              const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(item.id)}/reveal`, {
                field: 'username',
                reason: 'copy',
              });
              const val = res?.data?.username ?? '';
              if (val) await copyPlainField(val, '已复制账号');
            } catch (err) {
              handleKeychainError(err, '复制账号失败');
            }
          });
          mountEl.querySelector('#btnKcEditUserMode')?.addEventListener('click', async () => {
            const inp = mountEl.querySelector('#kcEditUserInput');
            if (!inp) return;
            usernameDirty = true;
            inp.style.display = 'block';
            mountEl.querySelector('#kcUserBox').style.display = 'none';
            if (item.usernamePreview && !inp.value) {
              try {
                const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(item.id)}/reveal`, {
                  field: 'username',
                  reason: 'view',
                });
                inp.value = res?.data?.username ?? '';
              } catch (err) {
                handleKeychainError(err, '读取原账号失败');
              }
            }
            inp.focus();
          });

          // Primary secret reveal / copy / edit / generator
          mountEl.querySelector('#btnKcRevealSecret')?.addEventListener(
            'click',
            bindRevealSlot({
              fieldKey: 'secret',
              apiField: 'secret',
              dispId: 'kcSecretDisp',
              timerId: 'kcSecretTimerSlot',
              barId: 'kcSecretBarSlot',
              maskedText: item.hasSecret ? '••••••••••••' : '未设置',
            })
          );
          mountEl.querySelector('#btnKcCopySecret')?.addEventListener('click', async () => {
            try {
              const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(item.id)}/reveal`, {
                field: 'secret',
                reason: 'copy',
              });
              const val = res?.data?.secret ?? '';
              if (val) await copySecretWithAutoWipe(val, '已复制密码（30 秒后自动清空剪贴板）');
            } catch (err) {
              handleKeychainError(err, '复制密码失败');
            }
          });

          const editSecretInput = mountEl.querySelector('#kcEditSecretInput');
          const enableSecretEdit = () => {
            secretDirty = true;
            if (editSecretInput) {
              editSecretInput.style.display = 'block';
              editSecretInput.focus();
            }
          };
          mountEl.querySelector('#btnKcEditSecretMode')?.addEventListener('click', enableSecretEdit);

          const pwgen = bindPasswordGenerator(mountEl, 'kcEdit', (pw) => {
            secretDirty = true;
            if (editSecretInput) {
              editSecretInput.style.display = 'block';
              editSecretInput.type = 'text';
              editSecretInput.value = pw;
            }
          });
          mountEl.querySelector('#btnKcEditPwgen')?.addEventListener('click', () => pwgen.toggle());

          // Secondary secret reveal / copy / edit
          mountEl.querySelector('#btnKcRevealSec')?.addEventListener(
            'click',
            bindRevealSlot({
              fieldKey: 'secondarySecret',
              apiField: 'secondarySecret',
              dispId: 'kcSecDisp',
              timerId: 'kcSecTimerSlot',
              barId: 'kcSecBarSlot',
              maskedText: item.hasSecondarySecret ? '••••••••••••' : '未设置',
            })
          );
          mountEl.querySelector('#btnKcCopySec')?.addEventListener('click', async () => {
            try {
              const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(item.id)}/reveal`, {
                field: 'secondarySecret',
                reason: 'copy',
              });
              const val = res?.data?.secondarySecret ?? '';
              if (val) await copySecretWithAutoWipe(val, '已复制辅助密钥（30 秒后自动清空剪贴板）');
            } catch (err) {
              handleKeychainError(err, '复制辅助密钥失败');
            }
          });
          mountEl.querySelector('#btnKcEditSecMode')?.addEventListener('click', () => {
            secondaryDirty = true;
            const inp = mountEl.querySelector('#kcEditSecInput');
            if (inp) {
              inp.style.display = 'block';
              inp.focus();
            }
          });

          // Custom fields reveal & edit
          const openCustomFieldsEditor = async (appendBlank = false) => {
            const listEl = mountEl.querySelector('#kcEditCfList');
            const prevEl = mountEl.querySelector('#kcEditCfPreview');
            if (!listEl) return;

            if (!customFieldsDirty) {
              if (cfNames.length > 0) {
                try {
                  const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(item.id)}/reveal`, {
                    field: 'all',
                    reason: 'view',
                  });
                  loadedCustomFields = Array.isArray(res?.data?.customFields) ? res.data.customFields : [];
                } catch (err) {
                  handleKeychainError(err, '加载自定义字段失败');
                  return;
                }
              } else {
                loadedCustomFields = [];
              }
              customFieldsDirty = true;
              listEl.innerHTML = loadedCustomFields.map((f) => renderCustomFieldRowHtml(f)).join('');
              listEl.querySelectorAll('[data-kc-cf-row]').forEach(bindCustomFieldRowEvents);
              listEl.style.display = 'flex';
              if (prevEl) prevEl.style.display = 'none';
            }

            if (appendBlank) {
              const wrap = document.createElement('div');
              wrap.innerHTML = renderCustomFieldRowHtml();
              const row = wrap.firstElementChild;
              if (row) {
                listEl.appendChild(row);
                bindCustomFieldRowEvents(row);
              }
            }
          };

          mountEl.querySelector('#btnKcRevealCf')?.addEventListener('click', () => openCustomFieldsEditor(false));
          mountEl.querySelector('#btnKcEditAddCf')?.addEventListener('click', () => openCustomFieldsEditor(true));

          // Notes reveal & edit
          mountEl.querySelector('#btnKcRevealNotes')?.addEventListener(
            'click',
            bindRevealSlot({
              fieldKey: 'notes',
              apiField: 'notes',
              dispId: 'kcNotesDisp',
              timerId: 'kcNotesTimerSlot',
              barId: 'kcNotesBarSlot',
              maskedText: item.hasNotes ? '已加密保存备注（点击查看或编辑）' : '无备注',
            })
          );
          mountEl.querySelector('#btnKcEditNotesMode')?.addEventListener('click', async () => {
            const ta = mountEl.querySelector('#kcEditNotesInput');
            if (!ta) return;
            notesDirty = true;
            ta.style.display = 'block';
            mountEl.querySelector('#kcNotesBox').style.display = 'none';
            if (item.hasNotes && !ta.value) {
              try {
                const res = await apiPost(`${API_BASE}/items/${encodeURIComponent(item.id)}/reveal`, {
                  field: 'notes',
                  reason: 'view',
                });
                ta.value = res?.data?.notes ?? '';
              } catch (err) {
                handleKeychainError(err, '读取原备注失败');
              }
            }
            ta.focus();
          });

          // Footer Cancel / Delete / Save
          mountEl.querySelector('#btnKcEditCancel')?.addEventListener('click', () => {
            wipeDecryptedMemory();
            pwgen.wipe();
            close();
          });

          mountEl.querySelector('#btnKcDeleteItem')?.addEventListener('click', async () => {
            const ok = await confirmAction({
              title: '删除加密凭据',
              message: `确认永久删除凭据「${item.title}」吗？删除后无法恢复。`,
              confirmLabel: '确认删除',
              danger: true,
            });
            if (!ok) return;
            try {
              await apiDelete(`${API_BASE}/items/${encodeURIComponent(item.id)}`);
              wipeDecryptedMemory();
              pwgen.wipe();
              toast('凭据已删除', 'ok');
              close();
              await refreshWorkbenchData();
            } catch (err) {
              handleKeychainError(err, '删除凭据失败');
            }
          });

          mountEl.querySelector('#kcEditForm')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const title = (mountEl.querySelector('#kcEditTitle')?.value || '').trim();
            if (!title) {
              toast('请填写凭据标题', 'warn');
              return;
            }
            const saveBtn = mountEl.querySelector('#btnKcEditSave');
            if (saveBtn) saveBtn.disabled = true;

            const { iconType, iconValue } = editIconPicker.getValue();
            const payload = {
              category: mountEl.querySelector('#kcEditCat')?.value || item.category,
              title,
              siteUrl: (mountEl.querySelector('#kcEditSite')?.value || '').trim(),
              pinned: Boolean(mountEl.querySelector('#kcEditPinned')?.checked),
              tags: parseTagsInput(mountEl.querySelector('#kcEditTags')?.value || ''),
              iconType,
              iconValue,
            };

            if (usernameDirty) {
              payload.username = mountEl.querySelector('#kcEditUserInput')?.value ?? '';
            }
            if (secretDirty) {
              const nextSecret = editSecretInput?.value ?? '';
              if (nextSecret !== '') payload.secret = nextSecret;
            }
            if (secondaryDirty) {
              const nextSec = mountEl.querySelector('#kcEditSecInput')?.value ?? '';
              if (nextSec !== '') payload.secondarySecret = nextSec;
            }
            if (notesDirty) {
              payload.notes = mountEl.querySelector('#kcEditNotesInput')?.value ?? '';
            }
            if (customFieldsDirty) {
              payload.customFields = collectCustomFields(mountEl.querySelector('#kcEditCfList'));
            }

            try {
              await apiPut(`${API_BASE}/items/${encodeURIComponent(item.id)}`, payload);
              wipeDecryptedMemory();
              pwgen.wipe();
              toast('凭据已更新并重新加密', 'ok');
              close();
              await refreshWorkbenchData();
            } catch (err) {
              if (saveBtn) saveBtn.disabled = false;
              handleKeychainError(err, '保存修改失败');
            }
          });
        }

        renderDrawerContent();
      },
    });

    return drawerBody;
  }

  /* ==========================================================================
   * Global Audit Drawer (审计日志)
   * ========================================================================== */
  async function openGlobalAuditDrawer() {
    openDrawer({
      title: '钥匙串访问审计日志',
      subtitle: '最近 60 条解密查看、复制、Agent 检索与租约签发记录',
      width: 600,
      contentHtml: `<div class="kc-loading-row" id="kcGlobalAuditHost">正在加载审计日志…</div>`,
      async onMount(bodyEl, { close }) {
        try {
          const res = await apiGet(`${API_BASE}/audit?limit=60`);
          if (!document.body.contains(bodyEl)) return;
          const logs = Array.isArray(res?.logs) ? res.logs : [];
          if (!logs.length) {
            bodyEl.innerHTML = emptyStateHtml({
              title: '暂无审计记录',
              desc: '解锁、临时查看、复制密码以及 Agent 检索行为都会安全留痕。',
            });
            return;
          }

          bodyEl.innerHTML = `
            <div class="kc-audit-list">
              ${logs
                .map(
                  (log) => `
                  <div class="kc-audit-item">
                    <div class="kc-audit-top">
                      <div class="kc-audit-left">
                        ${getAuditBadge(log.action)}
                        <span class="kc-audit-actor">${esc(log.actor || '用户')}</span>
                        ${
                          log.itemTitle
                            ? log.itemId
                              ? `<button type="button" class="kc-domain-pill" data-kc-audit-item="${esc(log.itemId)}" style="cursor:pointer;">${esc(log.itemTitle)}</button>`
                              : `<span class="kc-domain-pill">${esc(log.itemTitle)}</span>`
                            : ''
                        }
                      </div>
                      <span class="kc-audit-time" title="${esc(fmtDate(log.createdAt))}">${esc(fmtRelative(log.createdAt))}</span>
                    </div>
                    ${log.detail ? `<div class="kc-audit-detail">${esc(log.detail)}</div>` : ''}
                  </div>
                `
                )
                .join('')}
            </div>
          `;

          bodyEl.querySelectorAll('[data-kc-audit-item]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const targetId = btn.getAttribute('data-kc-audit-item');
              if (targetId) {
                close();
                setTimeout(() => openDetailDrawer(targetId), 60);
              }
            });
          });
        } catch (err) {
          if (handleKeychainError(err, '加载全局审计日志失败')) return;
          bodyEl.innerHTML = emptyStateHtml({
            title: '加载审计日志失败',
            desc: err?.message || '请稍后重试',
          });
        }
      },
    });
  }

  /* ==========================================================================
   * Agent Proposals Review Drawer (待审提案)
   * ========================================================================== */
  function openProposalsDrawer() {
    openDrawer({
      title: 'Agent 凭据写入提案',
      subtitle: '所有 Agent 提议的新增/更新均须经您人工确认后才加密入库',
      width: 580,
      contentHtml: `<div class="kc-loading-row" id="kcProposalsHost">正在加载待审提案…</div>`,
      onMount(bodyEl) {
        const loadProposals = async () => {
          bodyEl.innerHTML = `<div class="kc-loading-row">正在加载待审提案…</div>`;
          try {
            const res = await apiGet(`${API_BASE}/proposals?status=pending`);
            if (!document.body.contains(bodyEl)) return;
            const list = Array.isArray(res?.proposals) ? res.proposals : [];
            if (!list.length) {
              bodyEl.innerHTML = emptyStateHtml({
                title: '当前没有待审核提案',
                desc: '当 Agent 发现新凭据并提交写入提案时，会出现在此处等待您的审批。',
              });
              return;
            }

            bodyEl.innerHTML = `
              <div class="kc-proposal-list">
                ${list
                  .map((p) => {
                    const isUpdate = p.action === 'update' || Boolean(p.targetItemId);
                    const tags = Array.isArray(p.tags) ? p.tags : [];
                    return `
                      <article class="kc-proposal-card" data-kc-prop-id="${esc(p.id)}">
                        <div class="kc-proposal-head">
                          <div style="min-width:0;">
                            <div class="kc-proposal-title">${esc(p.title || '未命名凭据')}</div>
                            <div class="kc-card-meta-row" style="margin-top:5px;">
                              ${badgeHtml(isUpdate ? '更新提案' : '新建提案', isUpdate ? 'warn' : 'ok')}
                              ${badgeHtml(getCategoryLabel(p.category), getCategoryTone(p.category))}
                              ${p.requestedByRole ? badgeHtml(`角色：${p.requestedByRole}`, 'indigo') : ''}
                              ${p.domain ? `<span class="kc-domain-pill">${esc(p.domain)}</span>` : ''}
                            </div>
                          </div>
                          <span class="kc-audit-time">${esc(fmtRelative(p.createdAt))}</span>
                        </div>

                        <div class="kc-user-line">
                          <span class="kc-user-val">${esc(p.usernamePreview || '未提供账号')}</span>
                          <span class="kc-secret-dots">加密提案</span>
                        </div>

                        ${
                          tags.length
                            ? `<div class="kc-tag-row">${tags.map((t) => `<span class="kc-tag">${esc(t)}</span>`).join('')}</div>`
                            : ''
                        }

                        ${p.reason ? `<div class="kc-proposal-reason"><strong>提议说明：</strong>${esc(p.reason)}</div>` : ''}

                        <div class="kc-proposal-actions">
                          <button type="button" class="btn btn-ghost btn-sm" data-kc-prop-reject="${esc(p.id)}">拒绝</button>
                          <button type="button" class="btn btn-primary btn-sm" data-kc-prop-approve="${esc(p.id)}">批准并加密入库</button>
                        </div>
                      </article>
                    `;
                  })
                  .join('')}
              </div>
            `;

            bodyEl.querySelectorAll('[data-kc-prop-approve]').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const pid = btn.getAttribute('data-kc-prop-approve');
                btn.disabled = true;
                try {
                  await apiPost(`${API_BASE}/proposals/${encodeURIComponent(pid)}/approve`);
                  toast('已批准并加密写入个人钥匙串', 'ok');
                  await Promise.all([loadProposals(), refreshWorkbenchData()]);
                } catch (err) {
                  btn.disabled = false;
                  handleKeychainError(err, '批准提案失败');
                }
              });
            });

            bodyEl.querySelectorAll('[data-kc-prop-reject]').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const pid = btn.getAttribute('data-kc-prop-reject');
                btn.disabled = true;
                try {
                  await apiPost(`${API_BASE}/proposals/${encodeURIComponent(pid)}/reject`);
                  toast('已拒绝该提案', 'info');
                  await Promise.all([loadProposals(), refreshWorkbenchData()]);
                } catch (err) {
                  btn.disabled = false;
                  handleKeychainError(err, '拒绝提案失败');
                }
              });
            });
          } catch (err) {
            if (handleKeychainError(err, '加载提案失败')) return;
            bodyEl.innerHTML = emptyStateHtml({ title: '加载提案失败', desc: err?.message || '请稍后重试' });
          }
        };

        loadProposals();
      },
    });
  }

  /* ==========================================================================
   * Import, Bitwarden Sync & Migration Modal (同步 / 导入 / 迁移)
   * ========================================================================== */
  function openImportMigrateModal(initialTab = 'bitwarden') {
    let activeTab = ['bitwarden', 'import', 'migrate'].includes(initialTab) ? initialTab : 'bitwarden';

    // Tab 1 state: Bitwarden / Vaultwarden Direct Sync
    let bwLoading = false;
    let bwLoaded = false;
    let bwConfig = null;
    let bwForm = {
      serverUrl: '',
      authMode: 'api_key',
      email: '',
      masterPassword: '',
      clientId: '',
      clientSecret: '',
      totpCode: '',
      tlsInsecure: false,
      autoSyncEnabled: false,
      syncIntervalMinutes: 360,
    };
    let bwTesting = false;
    let bwSaving = false;
    let bwSyncing = false;
    let bwDisconnecting = false;
    let bwTestResult = null;
    let bwFeedbackErr = '';

    // Tab 2 state (ZERO plaintext stored or rendered)
    let importFormat = 'auto';
    let importContent = '';
    let parseBatch = null; // { batchId, detectedFormat, count, entries }
    let selectedTempIds = new Set();
    let skipDuplicates = true;
    let parsing = false;
    let committingImport = false;

    // Tab 3 state
    let migrateSources = null; // { notes, vaultKeys }
    let loadingSources = false;
    let showSystemKeys = false;
    let selectedNoteIds = new Set();
    let selectedVaultKeys = new Set();
    let committingMigrate = false;

    openModal({
      title: 'Bitwarden 同步 · 导入与迁移',
      subtitle: '直连自托管 Bitwarden / Vaultwarden 单向拉取，或导入 CSV/JSON 与迁入随手记/Vault',
      width: 720,
      contentHtml: `<div id="kcImportModalHost"></div>`,
      onMount(bodyEl, { close }) {
        const host = bodyEl.querySelector('#kcImportModalHost');

        async function loadBitwardenConfig() {
          bwLoading = true;
          renderModalBody();
          try {
            const res = await apiGet(`${API_BASE}/bitwarden/config`);
            if (!document.body.contains(bodyEl)) return;
            bwConfig = res?.config || null;
            bwLoaded = true;
            if (bwConfig) {
              bwForm = {
                serverUrl: bwConfig.serverUrl || '',
                authMode: bwConfig.authMode === 'password' ? 'password' : 'api_key',
                email: bwConfig.email || '',
                masterPassword: '',
                clientId: '',
                clientSecret: '',
                totpCode: '',
                tlsInsecure: Boolean(bwConfig.tlsInsecure),
                autoSyncEnabled: Boolean(bwConfig.autoSyncEnabled),
                syncIntervalMinutes: Number(bwConfig.syncIntervalMinutes || 360),
              };
            }
            bwLoading = false;
            renderModalBody();
          } catch (err) {
            bwLoading = false;
            bwLoaded = true;
            if (handleKeychainError(err, '读取 Bitwarden 同步配置失败')) return;
            if (document.body.contains(bodyEl)) renderModalBody();
          }
        }

        async function loadMigrateSources() {
          loadingSources = true;
          renderModalBody();
          try {
            const res = await apiGet(`${API_BASE}/migrate/sources`);
            if (!document.body.contains(bodyEl)) return;
            migrateSources = {
              notes: Array.isArray(res?.notes) ? res.notes : [],
              vaultKeys: Array.isArray(res?.vaultKeys) ? res.vaultKeys : [],
            };
            loadingSources = false;
            renderModalBody();
          } catch (err) {
            loadingSources = false;
            if (handleKeychainError(err, '加载迁移数据源失败')) return;
            migrateSources = { notes: [], vaultKeys: [] };
            if (document.body.contains(bodyEl)) renderModalBody();
          }
        }

        function collectBwFormValues() {
          const readVal = (sel) => host.querySelector(sel)?.value;
          const readChk = (sel) => host.querySelector(sel)?.checked;
          if (readVal('#kcBwUrl') !== undefined) bwForm.serverUrl = String(readVal('#kcBwUrl')).trim();
          if (readVal('#kcBwEmail') !== undefined) bwForm.email = String(readVal('#kcBwEmail')).trim();
          if (readVal('#kcBwMasterPw') !== undefined) bwForm.masterPassword = String(readVal('#kcBwMasterPw'));
          if (readVal('#kcBwClientId') !== undefined) bwForm.clientId = String(readVal('#kcBwClientId')).trim();
          if (readVal('#kcBwClientSecret') !== undefined) bwForm.clientSecret = String(readVal('#kcBwClientSecret')).trim();
          if (readVal('#kcBwTotp') !== undefined) bwForm.totpCode = String(readVal('#kcBwTotp')).trim();
          if (readChk('#kcBwTlsInsecure') !== undefined) bwForm.tlsInsecure = Boolean(readChk('#kcBwTlsInsecure'));
          if (readChk('#kcBwAutoSync') !== undefined) bwForm.autoSyncEnabled = Boolean(readChk('#kcBwAutoSync'));
          if (readVal('#kcBwInterval') !== undefined) {
            bwForm.syncIntervalMinutes = Number(readVal('#kcBwInterval')) || 360;
          }
          return { ...bwForm };
        }

        function buildBwConfigPayload(formData) {
          const payload = {
            enabled: true,
            serverUrl: formData.serverUrl,
            authMode: formData.authMode,
            email: formData.email,
            tlsInsecure: Boolean(formData.tlsInsecure),
            autoSyncEnabled: Boolean(formData.autoSyncEnabled),
            syncIntervalMinutes: Number(formData.syncIntervalMinutes) || 360,
          };
          if (formData.masterPassword) payload.masterPassword = formData.masterPassword;
          if (formData.clientId) payload.clientId = formData.clientId;
          if (formData.clientSecret) payload.clientSecret = formData.clientSecret;
          return payload;
        }

        function renderModalBody() {
          if (!host || !document.body.contains(bodyEl)) return;

          const tabsHtml = `
            <div class="kc-modal-tabs">
              <div class="ios-seg" role="tablist">
                <button type="button" class="ios-seg-btn ${activeTab === 'bitwarden' ? 'active' : ''}" data-kc-mtab="bitwarden">Bitwarden / Vaultwarden 直连</button>
                <button type="button" class="ios-seg-btn ${activeTab === 'import' ? 'active' : ''}" data-kc-mtab="import">CSV / JSON 导入</button>
                <button type="button" class="ios-seg-btn ${activeTab === 'migrate' ? 'active' : ''}" data-kc-mtab="migrate">随手记 / Vault 迁移</button>
              </div>
            </div>
          `;

          if (activeTab === 'bitwarden') {
            const busy = bwTesting || bwSaving || bwSyncing || bwDisconnecting;
            const cfg = bwConfig || {};
            const sum = cfg.lastSyncSummary || null;
            const statusTone =
              cfg.lastSyncStatus === 'ok'
                ? 'is-ok'
                : cfg.lastSyncStatus === 'error'
                  ? 'is-err'
                  : '';
            const statusBadge =
              cfg.lastSyncStatus === 'ok'
                ? badgeHtml('同步正常', 'ok')
                : cfg.lastSyncStatus === 'error'
                  ? badgeHtml('同步异常', 'danger')
                  : cfg.configured
                    ? badgeHtml('已保存 · 待同步', 'accent')
                    : badgeHtml('未配置', 'neutral');

            const intervalOptions = [
              { val: 30, label: '每 30 分钟' },
              { val: 120, label: '每 2 小时' },
              { val: 360, label: '每 6 小时' },
              { val: 1440, label: '每 24 小时' },
            ];
            const curInterval = Number(bwForm.syncIntervalMinutes) || 360;

            host.innerHTML = `
              ${tabsHtml}
              ${
                bwLoading
                  ? `<div class="kc-loading-row">正在读取 Bitwarden 同步配置…</div>`
                  : `
                    <div class="kc-form">
                      <div class="kc-bw-panel-head">
                        <div class="kc-bw-panel-logo">${renderBitwardenLogoHtml(26, bwSyncing, iconhubCatalog)}</div>
                        <div class="kc-bw-panel-head-text">
                          <div class="kc-bw-panel-title">Bitwarden / Vaultwarden 单向只读直连</div>
                          <div class="kc-bw-panel-desc">仅在服务端内存解密并重加密存入本地独立钥匙串，绝不回写上游；重同步严格保留本地置顶与自定义图标。</div>
                        </div>
                      </div>

                      ${
                        cfg.configured || bwTestResult
                          ? `
                            <div class="kc-bw-status-card ${statusTone}">
                              <div class="kc-bw-status-head">
                                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                                  ${statusBadge}
                                  ${
                                    cfg.lastSyncAt
                                      ? `<span title="${esc(fmtDate(cfg.lastSyncAt))}">上次同步：${esc(fmtRelative(cfg.lastSyncAt))}</span>`
                                      : `<span class="muted">尚未执行拉取同步</span>`
                                  }
                                </div>
                                ${
                                  bwTestResult
                                    ? badgeHtml(`测试通过 · ${bwTestResult.cipherCount} 条 / ${bwTestResult.folderCount} 文件夹 · ${bwTestResult.latencyMs}ms`, 'ok')
                                    : sum?.kdfLabel
                                      ? `<span class="muted mono" style="font-size:11px;">${esc(sum.kdfLabel)}</span>`
                                      : ''
                                }
                              </div>
                              ${
                                sum
                                  ? `
                                    <div class="kc-bw-status-metrics">
                                      <span>新增 ${esc(String(sum.createdCount ?? 0))}</span>
                                      <span>更新 ${esc(String(sum.updatedCount ?? 0))}</span>
                                      <span>总计 ${esc(String(sum.totalSynced ?? sum.totalUpstream ?? 0))}</span>
                                      ${sum.skippedCount ? `<span>跳过 ${esc(String(sum.skippedCount))}</span>` : ''}
                                    </div>
                                  `
                                  : ''
                              }
                              ${cfg.lastSyncError ? `<div class="kc-bw-status-err">最近错误：${esc(cfg.lastSyncError)}</div>` : ''}
                            </div>
                          `
                          : ''
                      }

                      ${bwFeedbackErr ? `<div class="kc-lock-error" role="alert">${esc(bwFeedbackErr)}</div>` : ''}

                      <div class="kc-field">
                        <label class="kc-field-label" for="kcBwUrl">服务器地址 *</label>
                        <input
                          id="kcBwUrl"
                          class="kc-input mono"
                          type="text"
                          placeholder="https://bitwarden.local:8443 或 http://192.168.x.x:8080"
                          value="${esc(bwForm.serverUrl)}"
                          autocomplete="off"
                        />
                      </div>

                      <div class="kc-field">
                        <span class="kc-field-label">登录认证方式</span>
                        <div class="ios-seg" role="tablist">
                          <button type="button" class="ios-seg-btn ${bwForm.authMode === 'api_key' ? 'active' : ''}" data-kc-bwmode="api_key">API Key + 主密码（推荐，免 2FA）</button>
                          <button type="button" class="ios-seg-btn ${bwForm.authMode === 'password' ? 'active' : ''}" data-kc-bwmode="password">邮箱 + 主密码</button>
                        </div>
                      </div>

                      <div class="kc-form-row-2">
                        <div class="kc-field">
                          <label class="kc-field-label" for="kcBwEmail">账号邮箱 *</label>
                          <input
                            id="kcBwEmail"
                            class="kc-input mono"
                            type="email"
                            placeholder="user@example.com"
                            value="${esc(bwForm.email)}"
                            autocomplete="off"
                          />
                        </div>
                        <div class="kc-field">
                          <label class="kc-field-label" for="kcBwMasterPw">
                            <span>主密码（用于本地解密）*</span>
                            ${cfg.hasMasterPassword ? `<span class="muted" style="font-weight:400;">已加密保存</span>` : ''}
                          </label>
                          <input
                            id="kcBwMasterPw"
                            class="kc-input mono"
                            type="password"
                            autocomplete="new-password"
                            placeholder="${cfg.hasMasterPassword ? '留空保持已加密主密码不变' : '输入 Bitwarden 主密码'}"
                            value="${esc(bwForm.masterPassword)}"
                          />
                        </div>
                      </div>

                      ${
                        bwForm.authMode === 'api_key'
                          ? `
                            <div class="kc-form-row-2">
                              <div class="kc-field">
                                <label class="kc-field-label" for="kcBwClientId">
                                  <span>Client ID *</span>
                                  ${cfg.clientIdMasked ? `<span class="muted mono" style="font-weight:400;">${esc(cfg.clientIdMasked)}</span>` : ''}
                                </label>
                                <input
                                  id="kcBwClientId"
                                  class="kc-input mono"
                                  type="text"
                                  autocomplete="off"
                                  placeholder="${cfg.hasApiKey ? '留空保持已保存 Client ID' : 'user.xxxxxxxx-xxxx-...'}"
                                  value="${esc(bwForm.clientId)}"
                                />
                              </div>
                              <div class="kc-field">
                                <label class="kc-field-label" for="kcBwClientSecret">
                                  <span>Client Secret *</span>
                                  ${cfg.hasApiKey ? `<span class="muted" style="font-weight:400;">已加密保存</span>` : ''}
                                </label>
                                <input
                                  id="kcBwClientSecret"
                                  class="kc-input mono"
                                  type="password"
                                  autocomplete="new-password"
                                  placeholder="${cfg.hasApiKey ? '留空保持已加密 Secret' : '在 Bitwarden 安全设置中查看 API Key'}"
                                  value="${esc(bwForm.clientSecret)}"
                                />
                              </div>
                            </div>
                          `
                          : `
                            <div class="kc-field">
                              <label class="kc-field-label" for="kcBwTotp">6 位 TOTP 验证码 <span class="muted" style="font-weight:400;">如开启 2FA 可临时填写（不落盘）</span></label>
                              <input
                                id="kcBwTotp"
                                class="kc-input mono"
                                type="text"
                                inputmode="numeric"
                                maxlength="12"
                                autocomplete="one-time-code"
                                placeholder="可选，例如 123456（定时自动同步建议改用 API Key 模式）"
                                value="${esc(bwForm.totpCode)}"
                              />
                            </div>
                          `
                      }

                      <div class="kc-bw-opts-row">
                        <label class="kc-check-row">
                          <input type="checkbox" id="kcBwTlsInsecure" ${bwForm.tlsInsecure ? 'checked' : ''} />
                          <span>信任局域网自签名 TLS 证书</span>
                        </label>
                        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                          <label class="kc-check-row">
                            <input type="checkbox" id="kcBwAutoSync" ${bwForm.autoSyncEnabled ? 'checked' : ''} />
                            <span>开启定时自动同步</span>
                          </label>
                          <div class="kc-bw-interval-wrap">
                            <select id="kcBwInterval" class="kc-select" ${bwForm.autoSyncEnabled ? '' : 'disabled'}>
                              ${intervalOptions
                                .map(
                                  (opt) =>
                                    `<option value="${opt.val}" ${curInterval === opt.val ? 'selected' : ''}>${esc(opt.label)}</option>`
                                )
                                .join('')}
                            </select>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div class="kc-modal-foot is-split">
                      <div>
                        ${
                          cfg.configured
                            ? `<button type="button" class="btn btn-ghost btn-sm" id="btnKcBwDisconnect" style="color:var(--danger-text);" ${busy ? 'disabled' : ''}>断开并清除凭据</button>`
                            : `<button type="button" class="btn btn-tonal" id="btnKcBwClose">关闭</button>`
                        }
                      </div>
                      <div class="kc-modal-foot-right">
                        <button type="button" class="btn btn-tonal" id="btnKcBwTest" ${busy ? 'disabled' : ''}>
                          ${bwTesting ? '测试中…' : '测试连接'}
                        </button>
                        <button type="button" class="btn btn-tonal" id="btnKcBwSave" ${busy ? 'disabled' : ''}>
                          ${bwSaving ? '保存中…' : '保存配置'}
                        </button>
                        <button type="button" class="btn btn-primary" id="btnKcBwSyncNow" ${busy ? 'disabled' : ''}>
                          ${svgSync(14, bwSyncing)}<span>${bwSyncing ? '拉取同步中…' : '立即拉取同步'}</span>
                        </button>
                      </div>
                    </div>
                  `
              }
            `;

            bindModalTabEvents();
            bindBitwardenLogoFallbacks(host);

            host.querySelectorAll('[data-kc-bwmode]').forEach((btn) => {
              btn.addEventListener('click', () => {
                collectBwFormValues();
                const nextMode = btn.getAttribute('data-kc-bwmode');
                if (!nextMode || nextMode === bwForm.authMode) return;
                bwForm.authMode = nextMode;
                bwFeedbackErr = '';
                renderModalBody();
              });
            });

            host.querySelector('#kcBwAutoSync')?.addEventListener('change', (e) => {
              bwForm.autoSyncEnabled = Boolean(e.target.checked);
              const sel = host.querySelector('#kcBwInterval');
              if (sel) sel.disabled = !bwForm.autoSyncEnabled;
            });

            host.querySelector('#btnKcBwClose')?.addEventListener('click', () => close());

            host.querySelector('#btnKcBwDisconnect')?.addEventListener('click', async () => {
              const ok = await confirmAction({
                title: '断开 Bitwarden 同步配置',
                message: '确认清除保存的 Bitwarden 服务器地址与加密凭据吗？已经同步到本机钥匙串的条目会完整保留，不会被删除。',
                confirmLabel: '确认清除',
                danger: true,
              });
              if (!ok) return;
              bwDisconnecting = true;
              bwFeedbackErr = '';
              renderModalBody();
              try {
                const res = await apiDelete(`${API_BASE}/bitwarden/config`);
                bwDisconnecting = false;
                bwConfig = res?.config || null;
                bwTestResult = null;
                bwForm = {
                  serverUrl: '',
                  authMode: 'api_key',
                  email: '',
                  masterPassword: '',
                  clientId: '',
                  clientSecret: '',
                  totpCode: '',
                  tlsInsecure: false,
                  autoSyncEnabled: false,
                  syncIntervalMinutes: 360,
                };
                toast('已清除 Bitwarden 同步配置', 'info');
                renderModalBody();
                await refreshSummary({ silent: true });
              } catch (err) {
                bwDisconnecting = false;
                if (handleKeychainError(err, '清除配置失败')) return;
                bwFeedbackErr = err?.message || '清除配置失败';
                renderModalBody();
              }
            });

            host.querySelector('#btnKcBwTest')?.addEventListener('click', async () => {
              const formData = collectBwFormValues();
              if (!formData.serverUrl) {
                bwFeedbackErr = '请先填写 Bitwarden / Vaultwarden 服务器地址';
                renderModalBody();
                return;
              }
              bwTesting = true;
              bwFeedbackErr = '';
              bwTestResult = null;
              renderModalBody();
              try {
                const payload = buildBwConfigPayload(formData);
                if (formData.totpCode) payload.totpCode = formData.totpCode;
                const res = await apiPost(`${API_BASE}/bitwarden/test`, payload);
                bwTesting = false;
                bwTestResult = res;
                toast(
                  `连接与解密验证通过！发现 ${res?.cipherCount ?? 0} 条凭据、${res?.folderCount ?? 0} 个文件夹（${res?.kdfLabel || 'OK'}）`,
                  'ok',
                  4500
                );
                renderModalBody();
              } catch (err) {
                bwTesting = false;
                if (handleKeychainError(err, '测试连接失败')) return;
                bwFeedbackErr = err?.message || '测试连接失败';
                renderModalBody();
              }
            });

            host.querySelector('#btnKcBwSave')?.addEventListener('click', async () => {
              const formData = collectBwFormValues();
              if (!formData.serverUrl) {
                bwFeedbackErr = '请先填写 Bitwarden / Vaultwarden 服务器地址';
                renderModalBody();
                return;
              }
              bwSaving = true;
              bwFeedbackErr = '';
              renderModalBody();
              try {
                const res = await apiPut(`${API_BASE}/bitwarden/config`, buildBwConfigPayload(formData));
                bwSaving = false;
                bwConfig = res?.config || bwConfig;
                bwForm.masterPassword = '';
                bwForm.clientId = '';
                bwForm.clientSecret = '';
                toast('Bitwarden 同步配置已加密保存', 'ok');
                renderModalBody();
                await refreshSummary({ silent: true });
              } catch (err) {
                bwSaving = false;
                if (handleKeychainError(err, '保存配置失败')) return;
                bwFeedbackErr = err?.message || '保存配置失败';
                renderModalBody();
              }
            });

            host.querySelector('#btnKcBwSyncNow')?.addEventListener('click', async () => {
              const formData = collectBwFormValues();
              if (!formData.serverUrl) {
                bwFeedbackErr = '请先填写 Bitwarden / Vaultwarden 服务器地址';
                renderModalBody();
                return;
              }
              bwSyncing = true;
              bwFeedbackErr = '';
              renderModalBody();
              try {
                // Save latest config & encrypted credentials first
                const savedRes = await apiPut(`${API_BASE}/bitwarden/config`, buildBwConfigPayload(formData));
                bwConfig = savedRes?.config || bwConfig;

                // Execute live read-only pull & idempotent upsert
                const syncPayload = {};
                if (formData.totpCode) syncPayload.totpCode = formData.totpCode;
                const res = await apiPost(`${API_BASE}/bitwarden/sync`, syncPayload);
                bwSyncing = false;
                bwConfig = res?.config || bwConfig;
                bwForm.masterPassword = '';
                bwForm.clientId = '';
                bwForm.clientSecret = '';
                bwForm.totpCode = '';
                toast(
                  `Bitwarden 拉取同步完成：新增 ${res?.createdCount ?? 0} · 更新 ${res?.updatedCount ?? 0} · 未变 ${res?.unchangedCount ?? 0}`,
                  'ok',
                  4500
                );
                await refreshWorkbenchData();
                renderModalBody();
              } catch (err) {
                bwSyncing = false;
                if (handleKeychainError(err, '拉取同步失败')) return;
                bwFeedbackErr = err?.message || 'Bitwarden 拉取同步失败';
                renderModalBody();
                await refreshSummary({ silent: true });
              }
            });
            return;
          }

          if (activeTab === 'import') {
            const entries = parseBatch?.entries || [];
            const allChecked = entries.length > 0 && selectedTempIds.size === entries.length;

            host.innerHTML = `
              ${tabsHtml}
              <div class="kc-form">
                <div class="kc-dropzone">
                  <div>
                    <div style="font-weight:600;color:var(--text-primary);">选择导出文件（.csv / .json）或直接在下方粘贴内容</div>
                    <div class="muted" style="font-size:11.5px;margin-top:2px;">仅解析预览元信息与掩码账号，预览界面绝不展示任何明文密码</div>
                  </div>
                  <label class="btn btn-tonal btn-sm" style="cursor:pointer;">
                    <span>选择文件</span>
                    <input type="file" id="kcImportFile" accept=".csv,.json,text/csv,application/json" style="display:none;" />
                  </label>
                </div>

                <div class="kc-form-row-2" style="align-items:end;">
                  <div class="kc-field">
                    <label class="kc-field-label" for="kcImportFormat">源文件格式</label>
                    <select id="kcImportFormat" class="kc-select">
                      <option value="auto" ${importFormat === 'auto' ? 'selected' : ''}>自动识别</option>
                      <option value="chrome_csv" ${importFormat === 'chrome_csv' ? 'selected' : ''}>Chrome / Edge 密码 CSV</option>
                      <option value="bitwarden_json" ${importFormat === 'bitwarden_json' ? 'selected' : ''}>Bitwarden JSON</option>
                      <option value="onepassword_json" ${importFormat === 'onepassword_json' ? 'selected' : ''}>1Password JSON</option>
                    </select>
                  </div>
                  <div style="display:flex;justify-content:flex-end;gap:8px;">
                    <button type="button" class="btn btn-primary" id="btnKcParseImport" ${parsing ? 'disabled' : ''}>
                      ${parsing ? '解析中…' : '解析预览'}
                    </button>
                  </div>
                </div>

                <div class="kc-field">
                  <label class="kc-field-label" for="kcImportContent">导入内容</label>
                  <textarea id="kcImportContent" class="kc-textarea mono" style="min-height:92px;font-size:12px;" placeholder="粘贴 Chrome CSV、Bitwarden JSON 或 1Password JSON 原文…">${esc(importContent)}</textarea>
                </div>

                ${
                  parseBatch
                    ? `
                      <div>
                        <div class="kc-import-toolbar">
                          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                            ${badgeHtml(`识别格式：${parseBatch.detectedFormat || importFormat}`, 'accent')}
                            <label class="kc-check-row">
                              <input type="checkbox" id="kcImportAll" ${allChecked ? 'checked' : ''} />
                              <span style="font-size:12.5px;">全选 (${esc(String(selectedTempIds.size))}/${esc(String(entries.length))})</span>
                            </label>
                            <label class="kc-check-row">
                              <input type="checkbox" id="kcSkipDup" ${skipDuplicates ? 'checked' : ''} />
                              <span style="font-size:12.5px;">跳过重复项</span>
                            </label>
                          </div>
                          <button type="button" class="btn btn-ghost btn-sm" id="btnKcClearBatch">清空预览</button>
                        </div>

                        <div class="kc-import-list">
                          ${
                            entries.length
                              ? entries
                                  .map((en) => {
                                    const checked = selectedTempIds.has(en.tempId);
                                    return `
                                      <label class="kc-import-row" style="cursor:pointer;">
                                        <input type="checkbox" data-kc-imp-id="${esc(en.tempId)}" ${checked ? 'checked' : ''} />
                                        <div class="kc-import-main">
                                          <div class="kc-import-title">${esc(en.title || en.domain || '未命名条目')}</div>
                                          <div class="kc-import-sub">
                                            ${esc(en.domain || '无域名')} · ${esc(en.usernamePreview || '无账号')}${en.hasSecret ? ' · 含密码' : ''}
                                          </div>
                                        </div>
                                        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                                          ${badgeHtml(getCategoryLabel(en.category), getCategoryTone(en.category))}
                                          ${
                                            en.duplicateOfTitle
                                              ? badgeHtml(`重复：${en.duplicateOfTitle}`, 'warn')
                                              : ''
                                          }
                                        </div>
                                      </label>
                                    `;
                                  })
                                  .join('')
                              : `<div class="muted" style="text-align:center;padding:18px;">未解析出有效凭据条目</div>`
                          }
                        </div>
                      </div>
                    `
                    : ''
                }
              </div>

              <div class="kc-modal-foot">
                <button type="button" class="btn btn-tonal" id="btnKcImpClose">取消</button>
                <button
                  type="button"
                  class="btn btn-primary"
                  id="btnKcCommitImport"
                  ${!parseBatch || selectedTempIds.size === 0 || committingImport ? 'disabled' : ''}
                >
                  ${committingImport ? '加密导入中…' : `加密导入选中项 (${esc(String(selectedTempIds.size))})`}
                </button>
              </div>
            `;

            bindModalTabEvents();
            bindBitwardenLogoFallbacks(host);

            host.querySelector('#kcImportFormat')?.addEventListener('change', (e) => {
              importFormat = e.target.value || 'auto';
            });
            host.querySelector('#kcImportContent')?.addEventListener('input', (e) => {
              importContent = e.target.value;
            });
            host.querySelector('#kcImportFile')?.addEventListener('change', (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => {
                importContent = String(reader.result || '');
                const ta = host.querySelector('#kcImportContent');
                if (ta) ta.value = importContent;
                toast(`已载入文件：${file.name}`, 'info');
              };
              reader.onerror = () => toast('读取文件失败', 'danger');
              reader.readAsText(file);
            });

            host.querySelector('#btnKcParseImport')?.addEventListener('click', async () => {
              const content = (host.querySelector('#kcImportContent')?.value || '').trim();
              if (!content) {
                toast('请先选择文件或粘贴导入内容', 'warn');
                return;
              }
              importContent = content;
              parsing = true;
              renderModalBody();
              try {
                const res = await apiPost(`${API_BASE}/import/parse`, {
                  format: importFormat,
                  content: importContent,
                });
                parsing = false;
                const parsedEntries = Array.isArray(res?.entries) ? res.entries : [];
                parseBatch = {
                  batchId: res?.batchId || '',
                  detectedFormat: res?.detectedFormat || importFormat,
                  count: Number(res?.count ?? parsedEntries.length),
                  entries: parsedEntries,
                };
                selectedTempIds = new Set(
                  parsedEntries.filter((x) => !x.duplicateOfTitle).map((x) => x.tempId)
                );
                if (selectedTempIds.size === 0 && parsedEntries.length > 0) {
                  selectedTempIds = new Set(parsedEntries.map((x) => x.tempId));
                }
                renderModalBody();
              } catch (err) {
                parsing = false;
                if (handleKeychainError(err, '解析导入内容失败')) return;
                renderModalBody();
              }
            });

            host.querySelector('#btnKcClearBatch')?.addEventListener('click', () => {
              parseBatch = null;
              selectedTempIds.clear();
              renderModalBody();
            });

            host.querySelector('#kcImportAll')?.addEventListener('change', (e) => {
              if (e.target.checked) {
                selectedTempIds = new Set((parseBatch?.entries || []).map((x) => x.tempId));
              } else {
                selectedTempIds.clear();
              }
              renderModalBody();
            });

            host.querySelector('#kcSkipDup')?.addEventListener('change', (e) => {
              skipDuplicates = Boolean(e.target.checked);
            });

            host.querySelectorAll('[data-kc-imp-id]').forEach((cb) => {
              cb.addEventListener('change', () => {
                const tid = cb.getAttribute('data-kc-imp-id');
                if (cb.checked) selectedTempIds.add(tid);
                else selectedTempIds.delete(tid);
                const commitBtn = host.querySelector('#btnKcCommitImport');
                if (commitBtn) {
                  commitBtn.disabled = selectedTempIds.size === 0 || committingImport;
                  commitBtn.textContent = `加密导入选中项 (${selectedTempIds.size})`;
                }
              });
            });

            host.querySelector('#btnKcImpClose')?.addEventListener('click', () => close());
            host.querySelector('#btnKcCommitImport')?.addEventListener('click', async () => {
              if (!parseBatch?.batchId || selectedTempIds.size === 0 || committingImport) return;
              committingImport = true;
              renderModalBody();
              try {
                const res = await apiPost(`${API_BASE}/import/commit`, {
                  batchId: parseBatch.batchId,
                  selectedTempIds: Array.from(selectedTempIds),
                  skipDuplicates,
                });
                committingImport = false;
                importContent = '';
                parseBatch = null;
                toast(
                  `已加密导入 ${res?.importedCount ?? 0} 条凭据${res?.skippedCount ? `（跳过 ${res.skippedCount} 条）` : ''}`,
                  'ok'
                );
                close();
                await refreshWorkbenchData();
              } catch (err) {
                committingImport = false;
                if (handleKeychainError(err, '导入凭据失败')) return;
                renderModalBody();
              }
            });
            return;
          }

          // Tab 2: Migrate from Personal Notes & Legacy Agent Vault
          const notes = migrateSources?.notes || [];
          const allVaultKeys = migrateSources?.vaultKeys || [];
          const visibleVaultKeys = showSystemKeys
            ? allVaultKeys
            : allVaultKeys.filter((k) => !k.isSystemKey);
          const hiddenSysCount = allVaultKeys.filter((k) => k.isSystemKey).length;
          const totalSelected = selectedNoteIds.size + selectedVaultKeys.size;

          host.innerHTML = `
            ${tabsHtml}
            <div class="kc-migrate-notice">
              非破坏性安全迁移：仅将勾选条目加密复制到个人钥匙串，不会删除或改动原随手记与底层 Agent 密钥库。
            </div>
            ${
              loadingSources
                ? `<div class="kc-loading-row">正在扫描随手记与旧 Agent Vault 来源…</div>`
                : `
                  <details class="kc-migrate-section" open>
                    <summary class="kc-migrate-summary">
                      <span>随手记条目 (${esc(String(notes.length))})</span>
                      <button type="button" class="btn btn-ghost btn-sm" id="btnKcPickCredNotes" style="height:24px;padding:0 8px;font-size:11.5px;">一键勾选疑似凭据</button>
                    </summary>
                    <div class="kc-migrate-list">
                      ${
                        notes.length
                          ? notes
                              .map((n) => {
                                const checked = selectedNoteIds.has(n.id);
                                return `
                                  <label class="kc-import-row" style="cursor:pointer;">
                                    <input type="checkbox" data-kc-mig-note="${esc(n.id)}" ${checked ? 'checked' : ''} />
                                    <div class="kc-import-main">
                                      <div class="kc-import-title">${esc(n.title || '无标题随手记')}</div>
                                      <div class="kc-import-sub">${esc(n.preview || '—')} · ${esc(fmtRelative(n.updatedAt))}</div>
                                    </div>
                                    <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                                      ${n.looksLikeCredential ? badgeHtml('疑似凭据', 'warn') : ''}
                                      ${(n.tags || []).slice(0, 2).map((t) => `<span class="kc-tag">${esc(t)}</span>`).join('')}
                                    </div>
                                  </label>
                                `;
                              })
                              .join('')
                          : `<div class="muted" style="font-size:12px;padding:10px 4px;">暂无可迁移的随手记条目</div>`
                      }
                    </div>
                  </details>

                  <details class="kc-migrate-section" open>
                    <summary class="kc-migrate-summary">
                      <span>旧 Agent Vault 密钥 (${esc(String(visibleVaultKeys.length))})</span>
                      <label class="kc-check-row" id="kcShowSysWrap" style="font-size:12px;font-weight:500;">
                        <input type="checkbox" id="kcShowSystemKeys" ${showSystemKeys ? 'checked' : ''} />
                        <span>显示系统内部密钥${hiddenSysCount ? ` (${esc(String(hiddenSysCount))})` : ''}</span>
                      </label>
                    </summary>
                    <div class="kc-migrate-list">
                      ${
                        visibleVaultKeys.length
                          ? visibleVaultKeys
                              .map((v) => {
                                const checked = selectedVaultKeys.has(v.keyName);
                                return `
                                  <label class="kc-import-row" style="cursor:pointer;">
                                    <input type="checkbox" data-kc-mig-vault="${esc(v.keyName)}" ${checked ? 'checked' : ''} />
                                    <div class="kc-import-main">
                                      <div class="kc-import-title">${esc(v.label || v.keyName)}</div>
                                      <div class="kc-import-sub">${esc(v.keyName)} · ${esc(v.preview || '••••')}</div>
                                    </div>
                                    <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                                      ${v.category ? badgeHtml(v.category, 'indigo') : ''}
                                      ${v.isSystemKey ? badgeHtml('系统内部', 'neutral') : ''}
                                    </div>
                                  </label>
                                `;
                              })
                              .join('')
                          : `<div class="muted" style="font-size:12px;padding:10px 4px;">暂无可显示的 Vault 密钥</div>`
                      }
                    </div>
                  </details>
                `
            }
            <div class="kc-modal-foot">
              <button type="button" class="btn btn-tonal" id="btnKcMigClose">取消</button>
              <button
                type="button"
                class="btn btn-primary"
                id="btnKcCommitMigrate"
                ${totalSelected === 0 || committingMigrate ? 'disabled' : ''}
              >
                ${committingMigrate ? '加密迁入中…' : `加密迁入钥匙串 (${esc(String(totalSelected))})`}
              </button>
            </div>
          `;

          bindModalTabEvents();

          host.querySelector('#btnKcPickCredNotes')?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            let picked = 0;
            for (const n of notes) {
              if (n.looksLikeCredential) {
                selectedNoteIds.add(n.id);
                picked++;
              }
            }
            toast(picked ? `已勾选 ${picked} 条疑似凭据随手记` : '未发现标记为疑似凭据的随手记', 'info');
            renderModalBody();
          });

          host.querySelector('#kcShowSysWrap')?.addEventListener('click', (e) => e.stopPropagation());
          host.querySelector('#kcShowSystemKeys')?.addEventListener('change', (e) => {
            showSystemKeys = Boolean(e.target.checked);
            if (!showSystemKeys) {
              for (const v of allVaultKeys) {
                if (v.isSystemKey) selectedVaultKeys.delete(v.keyName);
              }
            }
            renderModalBody();
          });

          const syncMigBtn = () => {
            const total = selectedNoteIds.size + selectedVaultKeys.size;
            const btn = host.querySelector('#btnKcCommitMigrate');
            if (btn) {
              btn.disabled = total === 0 || committingMigrate;
              btn.textContent = `加密迁入钥匙串 (${total})`;
            }
          };

          host.querySelectorAll('[data-kc-mig-note]').forEach((cb) => {
            cb.addEventListener('change', () => {
              const nid = cb.getAttribute('data-kc-mig-note');
              if (cb.checked) selectedNoteIds.add(nid);
              else selectedNoteIds.delete(nid);
              syncMigBtn();
            });
          });

          host.querySelectorAll('[data-kc-mig-vault]').forEach((cb) => {
            cb.addEventListener('change', () => {
              const kname = cb.getAttribute('data-kc-mig-vault');
              if (cb.checked) selectedVaultKeys.add(kname);
              else selectedVaultKeys.delete(kname);
              syncMigBtn();
            });
          });

          host.querySelector('#btnKcMigClose')?.addEventListener('click', () => close());
          host.querySelector('#btnKcCommitMigrate')?.addEventListener('click', async () => {
            if (committingMigrate) return;
            const noteIds = Array.from(selectedNoteIds);
            const vaultKeyNames = Array.from(selectedVaultKeys);
            if (!noteIds.length && !vaultKeyNames.length) return;
            committingMigrate = true;
            renderModalBody();
            try {
              const res = await apiPost(`${API_BASE}/migrate/commit`, { noteIds, vaultKeyNames });
              committingMigrate = false;
              toast(
                `已安全迁入 ${res?.migratedCount ?? 0} 条凭据${res?.skippedCount ? `（跳过 ${res.skippedCount} 条）` : ''}`,
                'ok'
              );
              close();
              await refreshWorkbenchData();
            } catch (err) {
              committingMigrate = false;
              if (handleKeychainError(err, '迁移凭据失败')) return;
              renderModalBody();
            }
          });
        }

        function bindModalTabEvents() {
          host.querySelectorAll('[data-kc-mtab]').forEach((btn) => {
            btn.addEventListener('click', () => {
              if (activeTab === 'bitwarden') collectBwFormValues();
              const next = btn.getAttribute('data-kc-mtab');
              if (!next || next === activeTab) return;
              activeTab = next;
              if (next === 'bitwarden' && !bwLoaded && !bwLoading) {
                loadBitwardenConfig();
              } else if (next === 'migrate' && migrateSources === null && !loadingSources) {
                loadMigrateSources();
              } else {
                renderModalBody();
              }
            });
          });
        }

        if (activeTab === 'bitwarden') {
          loadBitwardenConfig();
        } else if (activeTab === 'migrate') {
          loadMigrateSources();
        } else {
          renderModalBody();
        }
      },
    });
  }

  /* ==========================================================================
   * Security Settings Modal (Change PIN & Auto-Lock Minutes)
   * ========================================================================== */
  function openSecuritySettingsModal() {
    let settingsErr = '';
    let saving = false;

    openModal({
      title: '钥匙串安全设置',
      subtitle: '修改独立解锁密码或调整会话自动锁定时长',
      width: 460,
      contentHtml: `<div id="kcSettingsMount"></div>`,
      onMount(bodyEl, { close }) {
        const mount = bodyEl.querySelector('#kcSettingsMount');

        const renderSettings = () => {
          if (!mount || !document.body.contains(bodyEl)) return;
          const currentMin = Number(lockState.autoLockMinutes) || 15;
          const presets = [5, 10, 15, 30, 60];
          const options = presets.includes(currentMin) ? presets : [...presets, currentMin].sort((a, b) => a - b);

          mount.innerHTML = `
            <form class="kc-form" id="kcSettingsForm">
              ${settingsErr ? `<div class="kc-lock-error" role="alert">${esc(settingsErr)}</div>` : ''}

              <div class="kc-field">
                <label class="kc-field-label" for="kcSetCurPin">当前解锁密码 *</label>
                <input id="kcSetCurPin" class="kc-input" type="password" autocomplete="current-password" placeholder="输入当前钥匙串密码以验证身份" required />
              </div>

              <div class="kc-field">
                <label class="kc-field-label" for="kcSetNewPin">新解锁密码 <span class="muted" style="font-weight:400;">留空则保持原密码不变</span></label>
                <input id="kcSetNewPin" class="kc-input" type="password" minlength="4" maxlength="64" autocomplete="new-password" placeholder="4–64 位新密码（可选）" />
              </div>

              <div class="kc-field">
                <label class="kc-field-label" for="kcSetNewPin2">确认新解锁密码</label>
                <input id="kcSetNewPin2" class="kc-input" type="password" minlength="4" maxlength="64" autocomplete="new-password" placeholder="再次输入新密码" />
              </div>

              <div class="kc-field">
                <label class="kc-field-label" for="kcSetAutoLock">自动锁定时长</label>
                <select id="kcSetAutoLock" class="kc-select">
                  ${options.map((m) => `<option value="${m}" ${m === currentMin ? 'selected' : ''}>${m} 分钟后自动锁定</option>`).join('')}
                </select>
              </div>

              <div class="kc-modal-foot">
                <button type="button" class="btn btn-tonal" id="btnKcSetCancel">取消</button>
                <button type="submit" class="btn btn-primary" id="btnKcSetSave" ${saving ? 'disabled' : ''}>
                  ${saving ? '保存中…' : '保存安全设置'}
                </button>
              </div>
            </form>
          `;

          mount.querySelector('#btnKcSetCancel')?.addEventListener('click', () => close());

          mount.querySelector('#kcSettingsForm')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (saving) return;
            const currentPin = mount.querySelector('#kcSetCurPin')?.value || '';
            const newPin = mount.querySelector('#kcSetNewPin')?.value || '';
            const newPin2 = mount.querySelector('#kcSetNewPin2')?.value || '';
            const autoLockMinutes = Number(mount.querySelector('#kcSetAutoLock')?.value || 15);

            if (!currentPin) {
              settingsErr = '请输入当前解锁密码';
              renderSettings();
              return;
            }
            if (newPin) {
              if (newPin.length < 4 || newPin.length > 64) {
                settingsErr = '新密码长度须为 4–64 位';
                renderSettings();
                return;
              }
              if (newPin !== newPin2) {
                settingsErr = '两次输入的新密码不一致';
                renderSettings();
                return;
              }
            }

            saving = true;
            settingsErr = '';
            renderSettings();

            try {
              const body = { currentPin, autoLockMinutes };
              if (newPin) body.newPin = newPin;
              const res = await pinApiPost(`${API_BASE}/pin/change`, body);
              saving = false;
              lockState = {
                ...lockState,
                unlocked: Boolean(res?.unlocked ?? true),
                expiresAt: res?.expiresAt || lockState.expiresAt,
                autoLockMinutes: Number(res?.autoLockMinutes || autoLockMinutes),
              };
              updateTtlPill();
              toast(newPin ? '解锁密码与安全设置已更新' : '自动锁定时长已更新', 'ok');
              close();
            } catch (err) {
              saving = false;
              if (isLockedError(err)) {
                forceLockLocal('钥匙串会话已过期，请重新解锁');
                return;
              }
              settingsErr = err?.message || '更新安全设置失败';
              renderSettings();
            }
          });
        };

        renderSettings();
      },
    });
  }

  /* ==========================================================================
   * Global '/' Keyboard Shortcut to Focus Anti-Peep Search
   * ========================================================================== */
  const onGlobalKeydown = (e) => {
    if (destroyed || !lockState.unlocked || e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    const active = document.activeElement;
    const tag = active?.tagName?.toLowerCase() || '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || active?.isContentEditable) {
      return;
    }
    // Don't hijack when a drawer or modal is open
    if (
      document.querySelector('#drawerHost .drawer-backdrop:not(.closing)') ||
      document.querySelector('#modalHost .modal-backdrop:not(.closing)')
    ) {
      return;
    }
    const searchInput = hostEl.querySelector('#kcSearchInput');
    if (searchInput) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  };
  window.addEventListener('keydown', onGlobalKeydown);

  /* ==========================================================================
   * Initial Boot & Cleanup Teardown
   * ========================================================================== */
  await loadLockStatus();

  return () => {
    destroyed = true;
    window.removeEventListener('keydown', onGlobalKeydown);
    clearTimeout(searchDebounceTimer);
    stopTtlTicker();
    wipeDecryptedMemory();
    clearClipboardTimer();
  };
}
