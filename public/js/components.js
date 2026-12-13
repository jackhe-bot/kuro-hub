/**
 * HomeNet Hub — Shared UI Utilities, Formatting, Drawers, Modals, Toasts & Bento Atomics
 */

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Strictly validate dynamic URLs before assigning to href / window.open / location.
 * Only permits http:, https:, optional clash:, and optional single-slash relative paths.
 * Blocks javascript:, data:, vbscript:, file:, protocol-relative //, and backslash tricks.
 */
export function safeUrl(rawUrl, { allowClash = false, allowRelative = false } = {}) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return '';

  if (allowRelative && trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'http:' || proto === 'https:') {
      return parsed.hostname ? parsed.href : '';
    }
    if (allowClash && proto === 'clash:') {
      return trimmed;
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * Build a safe https:// URL from a bare domain name, rejecting path/scheme/credential injection.
 */
export function safeHttpsDomainUrl(domain) {
  const clean = String(domain ?? '').trim().toLowerCase();
  if (!clean || clean.length > 253) return '';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(clean)) {
    return '';
  }
  return `https://${clean}`;
}

export function fmtBytes(b) {
  const num = Number(b);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let idx = 0;
  let val = num;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const digits = idx === 0 ? 0 : val >= 100 ? 1 : 2;
  return `${val.toFixed(digits)} ${units[idx]}`;
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function fmtRelative(iso) {
  if (!iso) return '从未';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const diffSec = Math.floor((Date.now() - t) / 1000);
  if (diffSec < 0) {
    const abs = Math.abs(diffSec);
    if (abs < 3600) return `${Math.ceil(abs / 60)} 分钟后`;
    if (abs < 86400) return `${Math.ceil(abs / 3600)} 小时后`;
    return `${Math.ceil(abs / 86400)} 天后`;
  }
  if (diffSec < 15) return '刚刚';
  if (diffSec < 60) return `${diffSec} 秒前`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

export function fmtLatency(ms) {
  if (ms === null || ms === undefined || ms === '' || Number(ms) < 0) return '—';
  const n = Math.round(Number(ms));
  if (!Number.isFinite(n)) return '—';
  return `${n} ms`;
}

/* ============================================================================
 * Top-Center Apple Dynamic Capsule Toast (Max 2 visible at once)
 * ============================================================================ */
function getToastStack() {
  let el = document.getElementById('toastStack');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toastStack';
    el.className = 'toast-stack';
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  return el;
}

function dismissToastEl(item) {
  if (!item || item.dataset.closing === '1') return;
  item.dataset.closing = '1';
  item.classList.add('closing');
  setTimeout(() => item.remove(), 220);
}

export function toast(msg, type = 'info', opts = 3200) {
  const stack = getToastStack();
  const duration = typeof opts === 'number'
    ? opts
    : Number(opts?.duration) > 0
      ? Number(opts.duration)
      : 3200;

  const tone = ['ok', 'warn', 'danger', 'error', 'info'].includes(type) ? type : 'info';
  const dotClass =
    tone === 'ok'
      ? 'ok'
      : tone === 'warn'
        ? 'warn'
        : tone === 'danger' || tone === 'error'
          ? 'danger'
          : '';

  // Keep at most 2 capsules on screen so content is never obscured
  const activeToasts = Array.from(stack.querySelectorAll('.toast:not(.closing)'));
  while (activeToasts.length >= 2) {
    dismissToastEl(activeToasts.shift());
  }

  const item = document.createElement('div');
  item.className = `toast ${tone}`;
  item.innerHTML = `
    <span class="pulse-dot ${dotClass}" aria-hidden="true"></span>
    <span class="toast-msg">${esc(msg)}</span>
  `;
  stack.appendChild(item);

  const timer = setTimeout(() => dismissToastEl(item), duration);
  item.addEventListener('click', () => {
    clearTimeout(timer);
    dismissToastEl(item);
  });
}

/* ============================================================================
 * Shared Global Overlay Singleton (Survives Duplicate Module URL Imports)
 * ============================================================================ */
const UI_OVERLAY_SINGLETON_KEY = '__HOMENET_UI_OVERLAY_SINGLETON__';
const overlayState =
  globalThis[UI_OVERLAY_SINGLETON_KEY] ||
  (globalThis[UI_OVERLAY_SINGLETON_KEY] = {
    drawerEscHandler: null,
    drawerCloseTimer: null,
    modalEscHandler: null,
    modalCloseTimer: null,
    activePopoverMenu: null,
    activePopoverTrigger: null,
    globalPopoverBound: false,
    richTooltipEl: null,
  });

/* ============================================================================
 * Apple Sheet Floating Drawer (Enter + Smooth .closing Exit)
 * ============================================================================ */
export function closeDrawer(immediate = false) {
  const host = document.getElementById('drawerHost');
  if (overlayState.drawerEscHandler) {
    window.removeEventListener('keydown', overlayState.drawerEscHandler);
    overlayState.drawerEscHandler = null;
  }
  if (overlayState.drawerCloseTimer) {
    clearTimeout(overlayState.drawerCloseTimer);
    overlayState.drawerCloseTimer = null;
  }
  if (!host) return;
  const backdrop = host.querySelector('.drawer-backdrop');
  if (!backdrop || immediate) {
    host.innerHTML = '';
    return;
  }
  backdrop.classList.add('closing');
  overlayState.drawerCloseTimer = setTimeout(() => {
    if (host.contains(backdrop)) host.innerHTML = '';
    overlayState.drawerCloseTimer = null;
  }, 240);
}

export function openDrawer({ title = '', subtitle = '', width = 540, contentHtml = '', onMount } = {}) {
  closeDrawer(true);
  let host = document.getElementById('drawerHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'drawerHost';
    document.body.appendChild(host);
  }

  host.innerHTML = `
    <div class="drawer-backdrop" id="activeDrawerBackdrop">
      <aside class="drawer" style="max-width:${Number(width) || 540}px" role="dialog" aria-modal="true">
        <div class="drawer-head">
          <div style="min-width:0;">
            <div class="drawer-title">${esc(title)}</div>
            ${subtitle ? `<div class="drawer-sub">${esc(subtitle)}</div>` : ''}
          </div>
          <button class="btn btn-ghost btn-icon btn-sm" type="button" id="activeDrawerClose" aria-label="关闭">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="drawer-body" id="activeDrawerBody">${contentHtml}</div>
      </aside>
    </div>
  `;

  const backdrop = document.getElementById('activeDrawerBackdrop');
  const closeBtn = document.getElementById('activeDrawerClose');
  const bodyEl = document.getElementById('activeDrawerBody');

  closeBtn?.addEventListener('click', () => closeDrawer(false));
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) closeDrawer(false);
  });

  overlayState.drawerEscHandler = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.querySelector('#modalHost .modal-backdrop:not(.closing)')) return;
    closeDrawer(false);
  };
  window.addEventListener('keydown', overlayState.drawerEscHandler);

  if (typeof onMount === 'function' && bodyEl) {
    onMount(bodyEl, { close: () => closeDrawer(false) });
  }
  return bodyEl;
}

/* ============================================================================
 * Centered Modal Dialog (Enter + Smooth .closing Exit)
 * ============================================================================ */
export function closeModal(immediate = false) {
  const host = document.getElementById('modalHost');
  if (overlayState.modalEscHandler) {
    window.removeEventListener('keydown', overlayState.modalEscHandler);
    overlayState.modalEscHandler = null;
  }
  if (overlayState.modalCloseTimer) {
    clearTimeout(overlayState.modalCloseTimer);
    overlayState.modalCloseTimer = null;
  }
  if (!host) return;
  const backdrop = host.querySelector('.modal-backdrop');
  if (!backdrop || immediate) {
    host.innerHTML = '';
    return;
  }
  backdrop.classList.add('closing');
  overlayState.modalCloseTimer = setTimeout(() => {
    if (host.contains(backdrop)) host.innerHTML = '';
    overlayState.modalCloseTimer = null;
  }, 200);
}

export function openModal({ title = '', subtitle = '', width = 480, contentHtml = '', onMount } = {}) {
  closeModal(true);
  let host = document.getElementById('modalHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'modalHost';
    document.body.appendChild(host);
  }

  host.innerHTML = `
    <div class="modal-backdrop" id="activeModalBackdrop">
      <div class="modal" style="max-width:${Number(width) || 480}px" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div style="min-width:0;">
            <div class="modal-title">${esc(title)}</div>
            ${subtitle ? `<div class="modal-sub">${esc(subtitle)}</div>` : ''}
          </div>
          <button class="btn btn-ghost btn-icon btn-sm" type="button" id="activeModalClose" aria-label="关闭">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="modal-body" id="activeModalBody">${contentHtml}</div>
      </div>
    </div>
  `;

  const backdrop = document.getElementById('activeModalBackdrop');
  const closeBtn = document.getElementById('activeModalClose');
  const bodyEl = document.getElementById('activeModalBody');

  closeBtn?.addEventListener('click', () => closeModal(false));
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal(false);
  });

  overlayState.modalEscHandler = (e) => {
    if (e.key === 'Escape') closeModal(false);
  };
  window.addEventListener('keydown', overlayState.modalEscHandler);

  if (typeof onMount === 'function' && bodyEl) {
    onMount(bodyEl, { close: () => closeModal(false) });
  }
  return bodyEl;
}

export function confirmAction({
  title = '确认操作',
  message = '确定要继续执行此操作吗？',
  confirmLabel = '确认执行',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closeModal(false);
      resolve(val);
    };

    openModal({
      title,
      width: 420,
      contentHtml: `
        <p style="font-size:13.5px;color:var(--text-secondary);line-height:1.65;">${esc(message)}</p>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:22px;">
          <button class="btn btn-tonal" type="button" id="confirmCancelBtn">取消</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="button" id="confirmOkBtn">${esc(confirmLabel)}</button>
        </div>
      `,
      onMount(bodyEl) {
        bodyEl.querySelector('#confirmCancelBtn')?.addEventListener('click', () => finish(false));
        bodyEl.querySelector('#confirmOkBtn')?.addEventListener('click', () => finish(true));
        const backdrop = document.getElementById('activeModalBackdrop');
        const closeBtn = document.getElementById('activeModalClose');
        closeBtn?.addEventListener('click', () => finish(false));
        backdrop?.addEventListener('click', (e) => {
          if (e.target === backdrop) finish(false);
        });
      },
    });
  });
}

export async function copyText(text, label = '已复制到剪贴板') {
  const value = String(text ?? '');
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
    } else {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(label, 'ok');
    return true;
  } catch {
    toast('复制失败，请手动选中复制', 'warn');
    return false;
  }
}

export function badgeHtml(text, tone = 'neutral') {
  const safeTone = ['ok', 'warn', 'danger', 'accent', 'info', 'indigo', 'teal', 'neutral'].includes(tone)
    ? tone
    : 'neutral';
  return `<span class="badge badge-${safeTone}">${esc(text)}</span>`;
}

export function emptyStateHtml({ title = '暂无数据', desc = '', actionHtml = '' } = {}) {
  return `
    <div class="empty-state">
      <div class="empty-state-title">${esc(title)}</div>
      ${desc ? `<div class="empty-state-desc">${esc(desc)}</div>` : ''}
      ${actionHtml ? `<div style="margin-top:10px;">${actionHtml}</div>` : ''}
    </div>
  `;
}

export function skeletonHtml(rows = 4) {
  const n = Math.max(1, Number(rows) || 4);
  return `
    <div class="bento-card" style="padding:22px;display:flex;flex-direction:column;gap:12px;">
      ${Array.from({ length: n }, (_, i) => `<div class="skeleton-row" style="width:${94 - (i % 3) * 14}%;"></div>`).join('')}
    </div>
  `;
}

/* ============================================================================
 * New Atomic Bento Components (Shared across all views)
 * ============================================================================ */

const TONE_COLOR_VAR = {
  accent: 'var(--accent)',
  blue: 'var(--accent)',
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  danger: 'var(--danger)',
  indigo: 'var(--indigo)',
  teal: 'var(--teal)',
  neutral: 'var(--text-muted)',
};

export function ringGaugeSvg(pct, { size = 64, stroke = 6, tone = 'accent', label = '', sublabel = '' } = {}) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const sz = Math.max(36, Number(size) || 64);
  const sw = Math.max(3, Number(stroke) || 6);
  const r = (sz - sw) / 2;
  const cx = sz / 2;
  const cy = sz / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - clamped / 100);
  const color = TONE_COLOR_VAR[tone] || TONE_COLOR_VAR.accent;
  const displayLabel = label !== '' && label !== null && label !== undefined ? String(label) : `${Math.round(clamped)}%`;

  return `
    <div class="ring-gauge" style="width:${sz}px;height:${sz}px;" aria-label="${esc(displayLabel)}">
      <svg width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}" fill="none">
        <circle cx="${cx}" cy="${cy}" r="${r.toFixed(2)}" stroke="var(--border)" stroke-width="${sw}" opacity="0.85"/>
        <circle
          class="ring-gauge-arc"
          cx="${cx}"
          cy="${cy}"
          r="${r.toFixed(2)}"
          stroke="${color}"
          stroke-width="${sw}"
          stroke-linecap="round"
          stroke-dasharray="${circ.toFixed(2)}"
          stroke-dashoffset="${offset.toFixed(2)}"
          transform="rotate(-90 ${cx} ${cy})"
        />
      </svg>
      <div class="ring-gauge-center">
        <span class="ring-gauge-val mono">${esc(displayLabel)}</span>
        ${sublabel ? `<span class="ring-gauge-sub">${esc(sublabel)}</span>` : ''}
      </div>
    </div>
  `;
}

export function sparklineSvg(values, { width = 76, height = 30, tone = 'accent' } = {}) {
  const arr = Array.isArray(values) && values.length
    ? values.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0))
    : [0, 0];
  const ptsInput = arr.length === 1 ? [arr[0], arr[0]] : arr;
  const w = Math.max(40, Number(width) || 76);
  const h = Math.max(18, Number(height) || 30);
  const padX = 4;
  const padY = 4;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2;

  const minV = Math.min(...ptsInput);
  const maxV = Math.max(...ptsInput);
  const span = maxV - minV || 1;

  const pts = ptsInput.map((v, i) => ({
    x: padX + (i / (ptsInput.length - 1)) * innerW,
    y: padY + innerH - ((v - minV) / span) * innerH,
  }));

  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }

  const last = pts[pts.length - 1];
  const color = TONE_COLOR_VAR[tone] || TONE_COLOR_VAR.accent;
  const uid = `spk_${Math.random().toString(36).slice(2, 8)}`;
  const areaD = `${d} L ${last.x.toFixed(1)} ${(h - 1).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(h - 1).toFixed(1)} Z`;

  return `
    <svg class="sparkline-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <path d="${areaD}" fill="url(#${uid})"/>
      <path d="${d}" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="2.6" fill="${color}"/>
    </svg>
  `;
}

export function skeletonCardsHtml(count = 6, variant = 'card') {
  const n = Math.max(1, Number(count) || 6);
  const gridCls = variant === 'kpi'
    ? 'bento-grid-4'
    : variant === 'list'
      ? 'bento-grid'
      : 'bento-grid-3';

  return `
    <div class="${gridCls}">
      ${Array.from({ length: n }, () => `
        <div class="skeleton-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div class="skeleton-row" style="width:36px;height:36px;border-radius:12px;"></div>
            <div class="skeleton-row" style="width:68px;height:20px;border-radius:999px;"></div>
          </div>
          <div class="skeleton-row" style="width:62%;height:22px;margin-top:16px;"></div>
          <div class="skeleton-row" style="width:88%;height:12px;margin-top:10px;"></div>
          ${variant !== 'kpi' ? `<div class="skeleton-row" style="width:100%;height:34px;margin-top:16px;border-radius:12px;"></div>` : ''}
        </div>
      `).join('')}
    </div>
  `;
}

export function renderViewLoadingStageHtml({
  title = '正在加载页面…',
  subtitle = '',
  layout = 'workspace',
  tone = 'blue',
  compact = false,
} = {}) {
  const safeLayout = ['chat', 'cards', 'table', 'workspace'].includes(layout)
    ? layout
    : 'workspace';
  const safeTone = ['blue', 'teal', 'indigo', 'purple', 'amber', 'green'].includes(tone)
    ? tone
    : 'blue';

  let previewHtml = '';
  if (safeLayout === 'chat') {
    previewHtml = `
      <div class="hn-vl-split">
        <div class="hn-vl-pane">
          <div class="hn-vl-line skeleton-row" style="width:42%;height:12px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:86%;height:16px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:72%;height:14px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:58%;height:14px;"></div>
        </div>
        <div class="hn-vl-pane">
          <div class="hn-vl-block skeleton-row" style="width:100%;height:52px;border-radius:12px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:78%;height:12px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:62%;height:12px;"></div>
        </div>
      </div>
    `;
  } else if (safeLayout === 'cards') {
    previewHtml = `
      <div class="hn-vl-grid">
        <div class="hn-vl-tile">
          <div class="hn-vl-line skeleton-row" style="width:48%;height:12px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:82%;height:18px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:64%;height:11px;"></div>
        </div>
        <div class="hn-vl-tile">
          <div class="hn-vl-line skeleton-row" style="width:44%;height:12px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:76%;height:18px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:58%;height:11px;"></div>
        </div>
        <div class="hn-vl-tile">
          <div class="hn-vl-line skeleton-row" style="width:52%;height:12px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:80%;height:18px;"></div>
          <div class="hn-vl-line skeleton-row" style="width:68%;height:11px;"></div>
        </div>
      </div>
    `;
  } else if (safeLayout === 'table') {
    previewHtml = `
      <div class="hn-vl-rows">
        <div class="hn-vl-row skeleton-row" style="width:96%;height:14px;"></div>
        <div class="hn-vl-row skeleton-row" style="width:88%;height:14px;"></div>
        <div class="hn-vl-row skeleton-row" style="width:92%;height:14px;"></div>
        <div class="hn-vl-row skeleton-row" style="width:76%;height:14px;"></div>
      </div>
    `;
  } else {
    previewHtml = `
      <div class="hn-vl-workspace">
        <div class="hn-vl-bar skeleton-row" style="width:100%;height:28px;border-radius:10px;"></div>
        <div class="hn-vl-blocks">
          <div class="hn-vl-block skeleton-row" style="width:100%;height:68px;border-radius:12px;"></div>
          <div class="hn-vl-block skeleton-row" style="width:100%;height:68px;border-radius:12px;"></div>
        </div>
      </div>
    `;
  }

  return `
    <div class="hn-view-loading is-layout-${esc(safeLayout)} is-tone-${esc(safeTone)}${compact ? ' is-compact' : ''}" role="status" aria-live="polite" aria-busy="true">
      <div class="hn-vl-card">
        <div class="hn-vl-head">
          <div class="hn-vl-beacon" aria-hidden="true">
            <span class="hn-vl-ring"></span>
            <span class="hn-vl-core"></span>
          </div>
          <div class="hn-vl-copy">
            <div class="hn-vl-title">${esc(title)}</div>
            ${subtitle ? `<div class="hn-vl-sub">${esc(subtitle)}</div>` : ''}
          </div>
        </div>
        <div class="hn-vl-shimmer-preview" aria-hidden="true">
          ${previewHtml}
        </div>
      </div>
    </div>
  `;
}

/* ============================================================================
 * Spring Segmented Control Indicator Binder
 * ============================================================================ */
export function bindSegmentedIndicators(rootEl = document) {
  if (!rootEl) return () => {};
  const controls = Array.from(rootEl.querySelectorAll('.seg-control'));
  if (!controls.length) return () => {};

  const updateOne = (ctrl, animate = true) => {
    let indicator = ctrl.querySelector(':scope > .seg-indicator');
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'seg-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      ctrl.insertBefore(indicator, ctrl.firstChild);
    }
    const activeBtn = ctrl.querySelector('button.active') || ctrl.querySelector('button');
    if (!activeBtn) {
      indicator.style.opacity = '0';
      return;
    }
    const x = activeBtn.offsetLeft;
    const w = activeBtn.offsetWidth;
    if (!animate) {
      const prev = indicator.style.transition;
      indicator.style.transition = 'none';
      indicator.style.width = `${w}px`;
      indicator.style.transform = `translate3d(${x}px, 0, 0)`;
      indicator.style.opacity = w > 0 ? '1' : '0';
      // Force layout reflow before restoring transition
      void indicator.offsetWidth;
      indicator.style.transition = prev;
    } else {
      indicator.style.width = `${w}px`;
      indicator.style.transform = `translate3d(${x}px, 0, 0)`;
      indicator.style.opacity = w > 0 ? '1' : '0';
    }
  };

  controls.forEach((ctrl) => {
    if (ctrl.dataset.segBound === '1') {
      updateOne(ctrl, true);
      return;
    }
    ctrl.dataset.segBound = '1';
    updateOne(ctrl, false);
    ctrl.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('button');
      if (!btn || !ctrl.contains(btn)) return;
      requestAnimationFrame(() => updateOne(ctrl, true));
    });
  });

  const onResize = () => {
    controls.forEach((ctrl) => {
      if (document.body.contains(ctrl)) updateOne(ctrl, false);
    });
  };
  window.addEventListener('resize', onResize, { passive: true });
  requestAnimationFrame(() => controls.forEach((ctrl) => updateOne(ctrl, false)));

  return () => {
    window.removeEventListener('resize', onResize);
  };
}

/* ============================================================================
 * Popover Menu Binder (Viewport-Safe, Click-Outside & ESC Close)
 * ============================================================================ */
function closeAllPopovers(exceptMenu = null, { restoreFocus = false } = {}) {
  const prevTrigger = !exceptMenu ? overlayState.activePopoverTrigger : null;
  document.querySelectorAll('.popover-menu.open').forEach((menu) => {
    if (menu !== exceptMenu) {
      menu.classList.remove('open', 'align-left', 'open-up');
      if (menu.hasAttribute('popover')) menu.hidePopover();
      menu.style.removeProperty('max-height');
      const wrap = menu.closest('.popover-wrap');
      wrap?.querySelector('[data-popover-trigger]')?.setAttribute('aria-expanded', 'false');
    }
  });
  if (!exceptMenu) {
    overlayState.activePopoverMenu = null;
    overlayState.activePopoverTrigger = null;
    if (restoreFocus && prevTrigger && document.contains(prevTrigger)) {
      prevTrigger.focus({ preventScroll: true });
    }
  }
}

function ensureGlobalPopoverListeners() {
  if (overlayState.globalPopoverBound) return;
  overlayState.globalPopoverBound = true;

  document.addEventListener('click', (e) => {
    if (!overlayState.activePopoverMenu) return;
    if (e.target?.closest?.('.popover-wrap')) return;
    closeAllPopovers();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlayState.activePopoverMenu) {
      e.preventDefault();
      closeAllPopovers(null, { restoreFocus: true });
    }
  });
  window.addEventListener('resize', () => closeAllPopovers());
  window.addEventListener('scroll', (e) => {
    if (overlayState.activePopoverMenu && !overlayState.activePopoverMenu.contains(e.target)) closeAllPopovers();
  }, true);
}

export function bindPopoverMenus(rootEl = document) {
  if (!rootEl) return;
  ensureGlobalPopoverListeners();

  rootEl.querySelectorAll('.popover-wrap').forEach((wrap) => {
    if (wrap.dataset.popoverBound === '1') return;
    wrap.dataset.popoverBound = '1';

    const trigger = wrap.querySelector('[data-popover-trigger]');
    const menu = wrap.querySelector('.popover-menu');
    if (!trigger || !menu) return;
    const useTopLayer = typeof menu.showPopover === 'function';
    if (useTopLayer) menu.setAttribute('popover', 'manual');

    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !menu.classList.contains('open');
      closeAllPopovers(willOpen ? menu : null);

      if (willOpen) {
        menu.classList.remove('align-left', 'open-up');
        menu.style.removeProperty('max-height');
        menu.classList.add('open');
        if (useTopLayer) menu.showPopover();
        trigger.setAttribute('aria-expanded', 'true');
        overlayState.activePopoverMenu = menu;
        overlayState.activePopoverTrigger = trigger;

        // Measure unscaled layout size against viewport edges
        const trigRect = trigger.getBoundingClientRect();
        const menuW = menu.offsetWidth || menu.getBoundingClientRect().width;
        const menuH = menu.offsetHeight || menu.getBoundingClientRect().height;
        const spaceBelow = window.innerHeight - trigRect.bottom - 12;
        const spaceAbove = trigRect.top - 12;

        if (trigRect.right - menuW < 10 && trigRect.left + menuW <= window.innerWidth - 10) {
          menu.classList.add('align-left');
        }
        const openUp = spaceBelow < menuH + 6 && spaceAbove > spaceBelow;
        if (openUp) {
          menu.classList.add('open-up');
        }
        menu.style.maxHeight = `${Math.max(0, (openUp ? spaceAbove : spaceBelow) - 6)}px`;
        if (useTopLayer) {
          // Keep table scrolling intact: the top layer escapes clipping without
          // moving menu elements or losing their bound action handlers.
          menu.style.left = `${Math.max(12, Math.min(trigRect.right - menuW, window.innerWidth - menuW - 12))}px`;
          menu.style.top = `${openUp ? trigRect.top - menu.offsetHeight - 6 : trigRect.bottom + 6}px`;
        }
      } else {
        menu.classList.remove('open', 'align-left', 'open-up');
        trigger.setAttribute('aria-expanded', 'false');
        overlayState.activePopoverMenu = null;
        overlayState.activePopoverTrigger = null;
      }
    });

    menu.addEventListener('click', (e) => {
      const item = e.target?.closest?.('.popover-item');
      if (!item || item.disabled || item.getAttribute('aria-disabled') === 'true') return;
      closeAllPopovers();
    });
  });
}

/* ============================================================================
 * iOS Rich Tooltip Binder (Replaces plain native title attributes)
 * ============================================================================ */
function ensureRichTooltip() {
  if (!overlayState.richTooltipEl || !document.contains(overlayState.richTooltipEl)) {
    const existing = document.getElementById('iosRichTooltip');
    if (existing) {
      overlayState.richTooltipEl = existing;
    } else {
      const el = document.createElement('div');
      el.id = 'iosRichTooltip';
      el.className = 'ios-rich-tooltip';
      el.setAttribute('role', 'tooltip');
      document.body.appendChild(el);
      overlayState.richTooltipEl = el;
    }
  }
  return overlayState.richTooltipEl;
}

export function hideRichTooltip() {
  if (overlayState.richTooltipEl) overlayState.richTooltipEl.classList.remove('visible');
}

export function showRichTooltip(anchor, { title = '', body = '', badge = '' } = {}) {
  if (!anchor || (!title && !body)) return;
  const tip = ensureRichTooltip();
  tip.innerHTML = `
    ${title ? `<div class="ios-rich-tooltip-title"><span>${esc(title)}</span>${badge ? `<span class="badge badge-info">${esc(badge)}</span>` : ''}</div>` : ''}
    ${body ? `<div class="ios-rich-tooltip-body">${esc(body)}</div>` : ''}
  `;
  const r = anchor.getBoundingClientRect();
  tip.style.left = '-9999px';
  tip.style.top = '-9999px';
  tip.classList.add('visible');
  const tw = tip.offsetWidth || 260;
  const th = tip.offsetHeight || 72;
  const left = Math.max(12, Math.min(window.innerWidth - tw - 12, r.left + r.width / 2 - tw / 2));
  const top = r.top - th - 10 > 12 ? r.top - th - 10 : Math.min(window.innerHeight - th - 12, r.bottom + 10);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

export function bindRichTooltips(rootEl = document) {
  if (!rootEl) return;
  rootEl.querySelectorAll('[data-rich-tip]').forEach((el) => {
    if (el.dataset.richTipBound === '1') return;
    el.dataset.richTipBound = '1';
    const open = () =>
      showRichTooltip(el, {
        title: el.dataset.richTipTitle || '',
        body: el.dataset.richTip || '',
        badge: el.dataset.richTipBadge || '',
      });
    el.addEventListener('mouseenter', open);
    el.addEventListener('mouseleave', hideRichTooltip);
    el.addEventListener('focus', open);
    el.addEventListener('blur', hideRichTooltip);
  });
}
