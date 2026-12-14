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
  };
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
    summary = { totalCount: 0, pinnedMax: 6, pendingProposalCount: 0, categories: [], pinnedItems: [] };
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
      };
      if (!workbenchMounted) {
        renderWorkbenchShell();
      } else {
        syncWorkbenchHeaderAndCategories();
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

        <section id="kcResultsSlot" aria-live="polite"></section>
      </div>
    `;

    bindWorkbenchShellEvents();
    syncWorkbenchHeaderAndCategories();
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

    updateTtlPill();
  }

  function bindWorkbenchShellEvents() {
    hostEl.querySelector('#btnKcCreate')?.addEventListener('click', () => openCreateDrawer());
    hostEl.querySelector('#btnKcImport')?.addEventListener('click', () => openImportMigrateModal());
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

    return `
      <article class="kc-card" data-kc-card-id="${esc(item.id)}">
        <div class="kc-card-top">
          <div class="kc-cat-tile tone-${esc(catId)}">${svgCategoryIcon(catId, 18)}</div>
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
                <button type="button" class="btn btn-tonal btn-sm" id="btnKcEmptyImport">${svgImport(14)}<span>从浏览器 / 随手记 / Vault 迁移</span></button>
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
                <button type="button" class="btn btn-tonal" id="btnKcEmptyImport">${svgImport(15)}<span>从浏览器 / 随手记 / Vault 迁移</span></button>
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
    slot.querySelector('#btnKcEmptyCreate')?.addEventListener('click', () => openCreateDrawer());
    slot.querySelector('#btnKcEmptyImport')?.addEventListener('click', () => openImportMigrateModal());
    slot.querySelector('#btnKcResetFilter')?.addEventListener('click', resetToHome);
    slot.querySelector('#btnKcResetFilter2')?.addEventListener('click', resetToHome);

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
   * Create Credential Drawer
   * ========================================================================== */
  function openCreateDrawer() {
    wipeDecryptedMemory();

    openDrawer({
      title: '新建加密凭据',
      subtitle: '独立 AES-256-GCM 加密入库 · 支持强密码生成',
      width: 580,
      contentHtml: `
        <form class="kc-form" id="kcCreateForm">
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

            const payload = {
              category: mountEl.querySelector('#kcEditCat')?.value || item.category,
              title,
              siteUrl: (mountEl.querySelector('#kcEditSite')?.value || '').trim(),
              pinned: Boolean(mountEl.querySelector('#kcEditPinned')?.checked),
              tags: parseTagsInput(mountEl.querySelector('#kcEditTags')?.value || ''),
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
   * Import & Migration Modal (导入与迁移)
   * ========================================================================== */
  function openImportMigrateModal(initialTab = 'import') {
    let activeTab = initialTab;

    // Tab 1 state (ZERO plaintext stored or rendered)
    let importFormat = 'auto';
    let importContent = '';
    let parseBatch = null; // { batchId, detectedFormat, count, entries }
    let selectedTempIds = new Set();
    let skipDuplicates = true;
    let parsing = false;
    let committingImport = false;

    // Tab 2 state
    let migrateSources = null; // { notes, vaultKeys }
    let loadingSources = false;
    let showSystemKeys = false;
    let selectedNoteIds = new Set();
    let selectedVaultKeys = new Set();
    let committingMigrate = false;

    openModal({
      title: '导入与迁移凭据',
      subtitle: '支持主流密码管理器导出文件，或从随手记 / 旧 Agent Vault 安全迁入',
      width: 680,
      contentHtml: `<div id="kcImportModalHost"></div>`,
      onMount(bodyEl, { close }) {
        const host = bodyEl.querySelector('#kcImportModalHost');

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

        function renderModalBody() {
          if (!host || !document.body.contains(bodyEl)) return;

          const tabsHtml = `
            <div class="kc-modal-tabs">
              <div class="ios-seg" role="tablist">
                <button type="button" class="ios-seg-btn ${activeTab === 'import' ? 'active' : ''}" data-kc-mtab="import">浏览器 CSV / Bitwarden &amp; 1Password JSON</button>
                <button type="button" class="ios-seg-btn ${activeTab === 'migrate' ? 'active' : ''}" data-kc-mtab="migrate">从随手记 / 旧 Agent Vault 迁移</button>
              </div>
            </div>
          `;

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
              const next = btn.getAttribute('data-kc-mtab');
              if (!next || next === activeTab) return;
              activeTab = next;
              if (next === 'migrate' && migrateSources === null && !loadingSources) {
                loadMigrateSources();
              } else {
                renderModalBody();
              }
            });
          });
        }

        if (activeTab === 'migrate') {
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
