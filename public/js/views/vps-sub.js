import {paginateElements} from '../pagination.js';
import { apiGet, apiPost, apiPatch, apiDelete } from '../api.js';
import { store } from '../state.js';
import {
  esc,
  safeUrl,
  fmtBytes,
  fmtDate,
  fmtRelative,
  fmtLatency,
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
  ringGaugeSvg,
  sparklineSvg,
  bindSegmentedIndicators,
  bindPopoverMenus,
} from '../components.js';
import { renderAreaChart, animateCountUps, staggerReveal } from '../effects.js';
import { renderQrSvg } from '../qrcode.js';
import { detectSystemOsMeta, renderOsIconSvg } from '../os-icons.js';
import { createRoutingTemplateManager, routingSummary } from './routing-templates.js';

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

const ICONS = {
  search:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7.5"/><line x1="20" y1="20" x2="16.4" y2="16.4"/></svg>',
  more:
    '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>',
  bolt:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
  spinner:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" width="13" height="13" style="animation:hnhSpin 0.8s linear infinite;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="13" height="13"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  qr:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="13" height="13"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM19 14h2v2h-2zM14 19h2v2h-2zM18 18h3v3h-3z"/></svg>',
  server:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><line x1="6" y1="7" x2="6.01" y2="7"/><line x1="6" y1="17" x2="6.01" y2="17"/></svg>',
  sub:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1.5" fill="currentColor"/></svg>',
  grid:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="14" height="14"><rect x="3" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8"/></svg>',
  list:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="14" height="14"><line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
  importIcon:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="13" height="13"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  device:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="14" height="14"><rect x="5" y="2" width="14" height="20" rx="2.2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
  kick:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  info:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="15" height="15"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
};

const DEVICE_LIMIT_PRESETS = [
  { value: 0, short: '不限', full: '不限' },
  { value: 1, short: '1', full: '1 台' },
  { value: 2, short: '2', full: '2 台' },
  { value: 3, short: '3', full: '3 台' },
  { value: 5, short: '5', full: '5 台' },
  { value: 10, short: '10', full: '10 台' },
];

function subMaxDevices(sub) {
  const n = Number(sub?.maxDevices ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function subActiveDeviceCount(sub) {
  const n = Number(sub?.activeDeviceCount ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function renderDevicePresetChips(currentVal, groupName, fullLabel = true) {
  const cur = Math.max(0, Math.floor(Number(currentVal || 0)));
  return `
    <div class="chip-row" data-device-preset-row="${esc(groupName)}">
      ${DEVICE_LIMIT_PRESETS.map(
        (p) => `
          <button
            type="button"
            class="chip ${cur === p.value ? 'active' : ''}"
            data-device-preset="${p.value}"
            data-preset-group="${esc(groupName)}"
            style="height:28px;padding:0 11px;font-size:12px;"
          >${esc(fullLabel ? p.full : p.short)}</button>
        `
      ).join('')}
    </div>
  `;
}

function bindDevicePresetControl(root, inputEl, groupName) {
  if (!root || !inputEl) return;
  const chips = Array.from(root.querySelectorAll(`[data-preset-group="${groupName}"][data-device-preset]`));
  const syncActive = () => {
    const raw = inputEl.value.trim();
    const num = raw === '' ? 0 : Math.max(0, Math.floor(Number(raw) || 0));
    chips.forEach((chip) => {
      const val = Number(chip.getAttribute('data-device-preset'));
      chip.classList.toggle('active', Number.isFinite(val) && val === num);
    });
  };
  chips.forEach((chip) => {
    chip.addEventListener('click', () => {
      const val = Math.max(0, Math.floor(Number(chip.getAttribute('data-device-preset') || 0)));
      inputEl.value = String(val);
      syncActive();
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
  inputEl.addEventListener('input', syncActive);
  inputEl.addEventListener('change', syncActive);
  syncActive();
}

function renderSubDevicePill(sub) {
  const max = subMaxDevices(sub);
  const active = subActiveDeviceCount(sub);
  const isFull = max > 0 && active >= max;
  let bg = 'var(--neutral-dim)';
  let border = 'var(--border)';
  let color = 'var(--neutral-text)';
  if (isFull) {
    bg = 'var(--warn-dim)';
    border = 'var(--warn-border)';
    color = 'var(--warn-text)';
  } else if (max > 0 && active > 0) {
    bg = 'var(--accent-dim)';
    border = 'var(--accent-border)';
    color = 'var(--accent-text)';
  }
  const text = max > 0 ? `${active} / ${max} 设备` : `${active} 在线 · 不限设备`;
  const title = max > 0
    ? isFull
      ? `活跃设备已达上限 (${active}/${max}) · 点击管理在线设备或踢出下线`
      : `当前 ${active} / ${max} 台活跃设备 · 点击管理在线设备`
    : `当前 ${active} 台活跃设备（不限上限）· 点击查看在线设备`;
  return `
    <button
      type="button"
      data-devices-sub="${esc(sub.id)}"
      title="${esc(title)}"
      class="mono"
      style="display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;font-size:11.5px;font-weight:600;border:1px solid ${border};background:${bg};color:${color};cursor:pointer;white-space:nowrap;transition:transform 140ms var(--spring-snappy),border-color 140ms ease,opacity 140ms ease;"
    >${VS_SVG_PHONE}<span>${esc(text)}</span></button>
  `;
}

const VS_SVG_ZAP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
const VS_SVG_CHART = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>';
const VS_SVG_PHONE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';
const VS_SVG_KEY = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>';
const VS_SVG_ALERT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
const VS_SVG_GLOBE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
const VS_SVG_BOX = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>';
const VS_SVG_SPARK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/></svg>';
const VS_SVG_GEAR = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const VS_SVG_EYE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const VS_SVG_EYE_OFF = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

function getClientAppMeta(device) {
  const app = String(device?.clientApp || '').trim();
  const ua = String(device?.userAgent || '').trim();
  const hay = `${app} ${ua}`.toLowerCase();
  if (hay.includes('clash verge') || hay.includes('clash-verge')) {
    return { label: app || 'Clash Verge', tone: 'accent', icon: VS_SVG_ZAP };
  }
  if (hay.includes('mihomo') || hay.includes('clash.meta') || hay.includes('clash-meta')) {
    return { label: app || 'Mihomo', tone: 'indigo', icon: VS_SVG_BOX };
  }
  if (hay.includes('shadowrocket')) {
    return { label: app || 'Shadowrocket', tone: 'teal', icon: VS_SVG_ZAP };
  }
  if (hay.includes('stash')) {
    return { label: app || 'Stash', tone: 'accent', icon: VS_SVG_BOX };
  }
  if (hay.includes('surge') || hay.includes('quantumult') || hay.includes('loon')) {
    return { label: app || 'iOS Proxy', tone: 'indigo', icon: VS_SVG_GLOBE };
  }
  if (hay.includes('sing-box') || hay.includes('hiddify') || hay.includes('v2ray') || hay.includes('flclash')) {
    return { label: app || 'Proxy Client', tone: 'ok', icon: VS_SVG_GLOBE };
  }
  if (hay.includes('clash')) {
    return { label: app || 'Clash', tone: 'accent', icon: VS_SVG_ZAP };
  }
  return { label: app || '订阅客户端', tone: 'neutral', icon: VS_SVG_PHONE };
}

function formatDeviceWindowLabel(hours) {
  const h = Number(hours);
  if (!Number.isFinite(h)) return '24 小时内活跃';
  const clamped = Math.max(0, Math.floor(h));
  return clamped === 0 ? '持久绑定（需手动踢出）' : `${clamped} 小时内活跃`;
}

function ensureSpinKeyframes() {
  if (document.getElementById('hnh-spin-keyframes')) return;
  const style = document.createElement('style');
  style.id = 'hnh-spin-keyframes';
  style.textContent = '@keyframes hnhSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }';
  document.head.appendChild(style);
}

function ensureSubSettingsStyles() {
  if (document.getElementById('hnh-sub-settings-styles')) return;
  const style = document.createElement('style');
  style.id = 'hnh-sub-settings-styles';
  style.textContent = `
    .vs-mac-drawer {
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .vs-mac-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .vs-mac-section-title {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.025em;
      color: var(--text-muted);
      padding: 0 0 0 6px;
      margin: 0;
    }
    .vs-mac-card {
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      overflow: hidden;
      background: rgba(255, 255, 255, 0.84);
      border: 1px solid rgba(15, 23, 42, 0.085);
      box-shadow:
        0 2px 10px -4px rgba(15, 23, 42, 0.06),
        inset 0 1px 0 rgba(255, 255, 255, 0.92);
    }
    [data-theme="dark"] .vs-mac-card {
      background: rgba(255, 255, 255, 0.045);
      border-color: rgba(255, 255, 255, 0.085);
      box-shadow:
        0 6px 20px -10px rgba(0, 0, 0, 0.48),
        inset 0 1px 0 rgba(255, 255, 255, 0.055);
    }
    .vs-mac-row {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 13px 16px;
      background: transparent;
      transition: background-color 150ms ease;
    }
    .vs-mac-row:hover {
      background: rgba(37, 99, 235, 0.025);
    }
    [data-theme="dark"] .vs-mac-row:hover {
      background: rgba(255, 255, 255, 0.028);
    }
    .vs-mac-row:not(:last-child)::after {
      content: "";
      position: absolute;
      left: 16px;
      right: 16px;
      bottom: 0;
      height: 1px;
      background: rgba(15, 23, 42, 0.068);
      pointer-events: none;
    }
    [data-theme="dark"] .vs-mac-row:not(:last-child)::after {
      background: rgba(255, 255, 255, 0.068);
    }
    .vs-mac-row:has(+ .vs-mac-disclosure)::after {
      display: none;
    }
    .vs-mac-row.vs-mac-row-stack {
      flex-direction: column;
      align-items: stretch;
      gap: 9px;
    }
    .vs-mac-row-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .vs-mac-secret-wrap {
      position: relative;
      display: flex;
      align-items: center;
      flex: 1;
      min-width: 0;
    }
    .vs-mac-secret-input {
      width: 100%;
      padding-right: 36px !important;
    }
    .vs-mac-secret-input.is-masked {
      -webkit-text-security: disc;
      text-security: disc;
    }
    .vs-mac-secret-input.is-revealed {
      -webkit-text-security: none;
      text-security: none;
    }
    .vs-mac-secret-eye {
      position: absolute;
      right: 6px;
      top: 50%;
      transform: translateY(-50%);
      width: 26px;
      height: 26px;
      border-radius: 7px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--text-muted);
      background: transparent;
      border: 0;
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease;
    }
    .vs-mac-secret-eye:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .vs-mac-disclosure {
      margin: 0 14px 14px;
      padding: 13px 15px;
      border-radius: 12px;
      background: rgba(241, 246, 254, 0.78);
      border: 1px solid rgba(15, 23, 42, 0.08);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    [data-theme="dark"] .vs-mac-disclosure {
      background: rgba(255, 255, 255, 0.035);
      border-color: rgba(255, 255, 255, 0.085);
    }
    @media (max-width: 520px) {
      .vs-mac-row:not(.vs-mac-row-stack) {
        flex-wrap: wrap;
      }
      .vs-mac-card .codex-select {
        min-width: 170px;
        width: 100%;
      }
    }
  `;
  document.head.appendChild(style);
}

function maskSecretPreview(raw) {
  const s = String(raw || '').trim();
  if (!s) return '<YOUR_WEBHOOK_SECRET>';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 3)}••••••${s.slice(-3)}`;
}

function vsIosSwitchHtml(id, checked) {
  return `
    <label class="ios-switch" style="position:relative;">
      <input id="${esc(id)}" type="checkbox" ${checked ? 'checked' : ''} />
      <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
    </label>
  `;
}

function getPublicBaseUrl() {
  const st = store?.get ? store.get() : store;
  const configured = safeUrl(st?.app?.baseUrl || st?.settings?.baseUrl || '');
  return (configured || window.location.origin).replace(/\/+$/, '');
}

function nodeUsedBytes(node) {
  return Math.max(0, Number(node?.uploadBytes || 0) + Number(node?.downloadBytes || 0));
}

function nodeQuotaBytes(node) {
  return Math.max(0, Number(node?.monthlyQuotaGb || 0) * GB);
}

function nodeUsedPct(node) {
  const q = nodeQuotaBytes(node);
  if (!q) return 0;
  return Math.round((nodeUsedBytes(node) / q) * 1000) / 10;
}

function subUsedBytes(sub) {
  return Math.max(0, Number(sub?.uploadBytes || 0) + Number(sub?.downloadBytes || 0));
}

function subRemainingBytes(sub) {
  const q = Math.max(0, Number(sub?.quotaBytes || 0));
  return Math.max(0, q - subUsedBytes(sub));
}

function subUsedPct(sub) {
  const q = Number(sub?.quotaBytes || 0);
  if (!q) return 0;
  return Math.round((subUsedBytes(sub) / q) * 1000) / 10;
}

function isSubExpired(sub) {
  if (!sub?.expireAt) return false;
  const ts = Date.parse(sub.expireAt);
  return Number.isFinite(ts) && ts < Date.now();
}

function getEffectiveSubStatus(sub) {
  if (!sub) return 'paused';
  if (sub.status === 'revoked') return 'revoked';
  if (sub.status === 'paused') return 'paused';
  if (isSubExpired(sub) || sub.status === 'expired') return 'expired';
  if (
    sub.status === 'exhausted' ||
    (Number(sub.quotaBytes || 0) > 0 && subUsedBytes(sub) >= Number(sub.quotaBytes))
  ) {
    return 'exhausted';
  }
  return 'active';
}

function renderAdapterSourceBadge(adapterType) {
  const raw = String(adapterType || 'manual').trim().toLowerCase();
  if (raw === '3x-ui') return badgeHtml('来源: 3x-ui', 'accent');
  if (raw === 'xray-stats') return badgeHtml('来源: xray-stats', 'indigo');
  if (raw === 'webhook') return badgeHtml('来源: webhook', 'teal');
  if (raw === 'manual' || !raw) return badgeHtml('手动添加', 'neutral');
  return badgeHtml(`来源: ${raw}`, 'neutral');
}

function formatProtocolLine(node) {
  const proto = String(node.protocol || 'vless').toUpperCase();
  const parts = [proto];
  if (node.realityPublicKey) {
    parts.push('Reality');
  } else if (node.network && node.network !== 'tcp') {
    parts.push(node.tls ? `${String(node.network).toUpperCase()}/TLS` : String(node.network).toUpperCase());
  } else if (node.tls) {
    parts.push('TLS');
  } else if (node.network) {
    parts.push(String(node.network).toUpperCase());
  }
  parts.push(`:${node.port || 443}`);
  return parts.join(' · ');
}

function progressToneClass(pct, warnThreshold = 80) {
  if (pct >= 100) return 'danger';
  if (pct >= warnThreshold) return 'warn';
  return 'ok';
}

function renderProgressBar(pct, toneClass = '', lg = false) {
  const clamped = Math.max(0, Math.min(100, Number(pct || 0)));
  return `
    <div class="progress-bar ${lg ? 'lg' : ''}" aria-valuenow="${clamped}" aria-valuemin="0" aria-valuemax="100">
      <div class="progress-fill ${toneClass}" style="width:${clamped}%;"></div>
    </div>
  `;
}

function regionTileTone(region) {
  const code = String(region || '').trim().toUpperCase();
  if (['HK', 'TW', 'MO', 'CN'].includes(code)) return 'warn';
  if (['JP', 'KR', 'SG'].includes(code)) return 'ok';
  if (['DE', 'GB', 'NL', 'FR', 'EU'].includes(code)) return 'indigo';
  if (['US', 'CA'].includes(code)) return 'blue';
  return 'teal';
}

function latencyPillInfo(node, isProbing) {
  if (isProbing) {
    return {
      bg: 'var(--accent-dim)',
      color: 'var(--accent-text)',
      border: 'var(--accent-border)',
      label: '测速中…',
      icon: ICONS.spinner,
    };
  }
  if (!node.enabled) {
    return {
      bg: 'var(--neutral-dim)',
      color: 'var(--neutral-text)',
      border: 'var(--border)',
      label: '已停用',
      icon: '',
    };
  }
  const st = String(node.status || 'unknown').toLowerCase();
  const ms = Number(node.latencyMs);
  if (st === 'offline' || st === 'error' || st === 'unreachable' || st === 'exhausted') {
    return {
      bg: 'var(--danger-dim)',
      color: 'var(--danger-text)',
      border: 'var(--danger-border)',
      label: st === 'exhausted' ? '超额熔断' : '离线',
      icon: '',
    };
  }
  if (!Number.isFinite(ms) || ms <= 0 || st === 'unknown') {
    return {
      bg: 'var(--warn-dim)',
      color: 'var(--warn-text)',
      border: 'var(--warn-border)',
      label: '点击测速',
      icon: ICONS.bolt,
    };
  }
  if (ms < 80) {
    return {
      bg: 'var(--ok-dim)',
      color: 'var(--ok-text)',
      border: 'var(--ok-border)',
      label: `${Math.round(ms)} ms`,
      icon: '',
    };
  }
  if (ms <= 180) {
    return {
      bg: 'var(--warn-dim)',
      color: 'var(--warn-text)',
      border: 'var(--warn-border)',
      label: `${Math.round(ms)} ms`,
      icon: '',
    };
  }
  return {
    bg: 'var(--danger-dim)',
    color: 'var(--danger-text)',
    border: 'var(--danger-border)',
    label: `${Math.round(ms)} ms`,
    icon: '',
  };
}

function renderLatencyButton(node, isProbing) {
  const lat = latencyPillInfo(node, isProbing);
  const title = node.lastProbedAt
    ? `上次探测 ${fmtRelative(node.lastProbedAt)} · 点击立即测速`
    : '点击立即执行单节点测速';
  return `
    <button
      type="button"
      data-probe-node="${esc(node.id)}"
      ${isProbing ? 'disabled' : ''}
      title="${esc(title)}"
      style="display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid ${lat.border};background:${lat.bg};color:${lat.color};cursor:${isProbing ? 'wait' : 'pointer'};flex-shrink:0;transition:transform 140ms var(--spring-snappy),opacity 140ms ease;"
    >
      ${lat.icon}
      <span class="mono">${esc(lat.label)}</span>
    </button>
  `;
}

function subStatusBadge(status, pct = 0) {
  switch (status) {
    case 'active':
      if (pct >= 80) return badgeHtml('临近超额', 'warn');
      return badgeHtml('正常', 'ok');
    case 'exhausted':
      return badgeHtml('已超额熔断', 'danger');
    case 'paused':
      return badgeHtml('已暂停', 'neutral');
    case 'expired':
      return badgeHtml('已过期', 'danger');
    case 'revoked':
      return badgeHtml('已吊销', 'danger');
    default:
      return badgeHtml(status || '未知', 'neutral');
  }
}

function subTileTone(status, pct = 0) {
  if (status === 'exhausted' || status === 'expired' || status === 'revoked') return 'danger';
  if (status === 'paused') return 'neutral';
  if (pct >= 80) return 'warn';
  return 'ok';
}

function buildSshCommand(node) {
  const host = node.sshHost || node.publicIp || node.tailscaleIp || node.domain || 'us.example.com';
  const user = node.sshUser || 'root';
  const port = Number(node.sshPort || 22);
  return port !== 22 ? `ssh -p ${port} ${user}@${host}` : `ssh ${user}@${host}`;
}

function toDateInputValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function daysUntil(iso) {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return Math.ceil((ts - Date.now()) / (24 * 3600 * 1000));
}

function highlightYaml(rawYaml) {
  const lines = String(rawYaml || '').split(/\r?\n/);
  return lines
    .map((line) => {
      const escaped = esc(line);
      if (/^\s*#/.test(line)) {
        return `<span style="color:var(--text-muted);font-style:italic;">${escaped}</span>`;
      }
      const m = line.match(/^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(:)(\s*)(.*)$/);
      if (m) {
        const [, indent, key, colon, space, rest] = m;
        let valHtml = esc(rest);
        if (/^(true|false|null|~)$/i.test(rest.trim())) {
          valHtml = `<span class="text-warn">${esc(rest)}</span>`;
        } else if (/^-?\d+(?:\.\d+)?$/.test(rest.trim())) {
          valHtml = `<span class="text-ok">${esc(rest)}</span>`;
        } else if (rest.trim().startsWith('"') || rest.trim().startsWith("'")) {
          valHtml = `<span style="color:var(--accent-bright);">${esc(rest)}</span>`;
        }
        return `${esc(indent)}<span class="text-accent">${esc(key)}</span>${colon}${esc(space)}${valHtml}`;
      }
      if (/^\s*-\s+/.test(line)) {
        const listM = line.match(/^(\s*-\s+)(.*)$/);
        if (listM) {
          return `<span class="text-warn">${esc(listM[1])}</span><span>${esc(listM[2])}</span>`;
        }
      }
      return escaped;
    })
    .join('\n');
}

function downloadTextFile(filename, content, mime = 'text/yaml;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function renderView(containerEl, ctx = {}) {
  const pageMemory={};
  ensureSpinKeyframes();
  ensureSubSettingsStyles();

  let destroyed = false;
  let shellMounted = false;
  let segCleanup = null;
  let nodeSearchTimer = null;
  let subSearchTimer = null;
  let nodeComposing = false;
  let subComposing = false;

  const state = {
    activeTab: ctx?.tab === 'subs' || ctx?.sub === 'subs' ? 'subs' : 'nodes',
    nodeViewMode: localStorage.getItem('homenet.vpsViewMode') === 'table' ? 'table' : 'card',
    nodes: [],
    nodesSummary: {},
    subscriptions: [],
    ruleTemplates: [],
    ruleGroups: [],
    defaultTemplateId: 'standard',
    subsSummary: {},
    trafficSeries: { h24: [], d7: [] },
    chartRange: 'h24',
    nodeSearch: '',
    nodeFilter: 'all',
    subSearch: '',
    subFilter: 'all',
    probingAll: false,
    probingIds: new Set(),
    loading: true,
    error: null,
    didInitialAnimate: false,
  };

  const routingManager = createRoutingTemplateManager({ state, refresh: () => fetchAll(true) });

  containerEl.innerHTML = `${skeletonCardsHtml(4, 'kpi')}${skeletonCardsHtml(6, 'card')}`;

  const onThemeChange = () => {
    if (destroyed || !shellMounted) return;
    if (state.activeTab === 'subs') {
      renderTrafficChart();
    }
  };
  window.addEventListener('homenet:theme-change', onThemeChange);

  function rebindSegments(root = containerEl) {
    if (root === containerEl && typeof segCleanup === 'function') {
      segCleanup();
      segCleanup = null;
    }
    const clean = bindSegmentedIndicators(root);
    if (root === containerEl) segCleanup = clean;
  }

  async function fetchAll(silent = false) {
    if (!silent) {
      state.loading = true;
      state.error = null;
    }
    try {
      const [nodesRes, subsRes, overviewRes, templatesRes, groupsRes] = await Promise.all([
        apiGet('/api/vps/nodes'),
        apiGet('/api/subscriptions'),
        apiGet('/api/overview').catch(() => null),
        apiGet('/api/rule-templates'),
        apiGet('/api/rule-groups'),
      ]);
      if (destroyed) return;
      state.nodes = Array.isArray(nodesRes?.nodes) ? nodesRes.nodes : [];
      state.nodesSummary = nodesRes?.summary || {};
      state.subscriptions = Array.isArray(subsRes?.subscriptions) ? subsRes.subscriptions : [];
      state.subsSummary = subsRes?.summary || {};
      state.ruleTemplates = templatesRes.templates || [];
      state.ruleGroups = groupsRes.groups || [];
      state.defaultTemplateId = templatesRes.defaultTemplateId || 'standard';
      if (overviewRes?.trafficSeries) {
        state.trafficSeries = {
          h24: Array.isArray(overviewRes.trafficSeries.h24) ? overviewRes.trafficSeries.h24 : [],
          d7: Array.isArray(overviewRes.trafficSeries.d7) ? overviewRes.trafficSeries.d7 : [],
        };
      }
      state.loading = false;
      store.set({
        vpsSummary: {
          total: state.nodes.length,
          online: state.nodes.filter((n) => n.status === 'online').length,
        },
      });
      renderAll();
      if (silent && typeof ctx?.refreshOverview === 'function') {
        ctx.refreshOverview().catch(() => {});
      }
    } catch (err) {
      if (destroyed) return;
      state.loading = false;
      state.error = err?.message || '数据加载失败';
      shellMounted = false;
      renderError();
    }
  }

  function renderError() {
    containerEl.innerHTML = `
      <section class="bento-card">
        ${emptyStateHtml({
          title: '加载 VPS 与订阅数据失败',
          desc: state.error,
          actionHtml: '<button type="button" class="btn btn-primary" id="btn-retry-vps">重试加载</button>',
        })}
      </section>
    `;
    containerEl.querySelector('#btn-retry-vps')?.addEventListener('click', () => fetchAll(false));
  }

  function computeAggregates() {
    const nodes = state.nodes;
    const subs = state.subscriptions;
    const totalUsedBytes = nodes.reduce((acc, n) => acc + nodeUsedBytes(n), 0);
    const totalQuotaBytes = nodes.reduce((acc, n) => acc + nodeQuotaBytes(n), 0);
    const quotaPct = totalQuotaBytes > 0 ? Math.round((totalUsedBytes / totalQuotaBytes) * 1000) / 10 : 0;
    const unverifiedCount = nodes.filter((n) => n.quotaVerified === false).length;

    const onlineNodes = nodes.filter((n) => n.enabled && n.status === 'online');
    const latencies = onlineNodes
      .map((n) => Number(n.latencyMs))
      .filter((v) => Number.isFinite(v) && v > 0);
    const avgLatency = latencies.length
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : state.nodesSummary?.avgLatencyMs ?? null;

    const activeSubs = subs.filter((s) => getEffectiveSubStatus(s) === 'active').length;
    const exhaustedSubs = subs.filter((s) => getEffectiveSubStatus(s) === 'exhausted').length;
    const totalPulls = subs.reduce((acc, s) => acc + Number(s.pullCount || 0), 0);
    const latestPull = subs
      .map((s) => s.lastPullAt)
      .filter(Boolean)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0];

    const seriesRaw = state.trafficSeries.h24.length ? state.trafficSeries.h24 : state.trafficSeries.d7;
    const sparkPoints = seriesRaw.map((p) =>
      Number(p.totalBytes ?? Number(p.uploadBytes || 0) + Number(p.downloadBytes || 0))
    );

    return {
      totalUsedBytes,
      totalQuotaBytes,
      quotaPct,
      unverifiedCount,
      nodesTotal: nodes.length,
      nodesOnline: onlineNodes.length,
      avgLatency,
      subsTotal: subs.length,
      activeSubs,
      exhaustedSubs,
      totalPulls,
      latestPull,
      sparkPoints,
    };
  }

  function filteredNodes() {
    const q = state.nodeSearch.trim().toLowerCase();
    return state.nodes.filter((n) => {
      if (state.nodeFilter === 'online' && !(n.enabled && n.status === 'online')) return false;
      if (state.nodeFilter === 'offline' && n.enabled && n.status === 'online') return false;
      if (state.nodeFilter === 'unverified' && n.quotaVerified !== false) return false;
      if (state.nodeFilter === 'warn') {
        const pct = nodeUsedPct(n);
        const warnTh = Number(n.warnThresholdPct || 80);
        if (pct < warnTh) return false;
      }
      if (!q) return true;
      const hay = [
        n.name,
        n.region,
        n.provider,
        n.domain,
        n.publicIp,
        n.tailscaleIp,
        n.protocol,
        n.network,
        n.notes,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function filteredSubs() {
    const q = state.subSearch.trim().toLowerCase();
    return state.subscriptions.filter((s) => {
      const eff = getEffectiveSubStatus(s);
      const pct = subUsedPct(s);
      if (state.subFilter === 'active' && eff !== 'active') return false;
      if (state.subFilter === 'near' && !(eff === 'active' && pct >= 80)) return false;
      if (state.subFilter === 'exhausted' && eff !== 'exhausted') return false;
      if (state.subFilter === 'paused' && eff !== 'paused') return false;
      if (state.subFilter === 'expired' && eff !== 'expired') return false;
      if (!q) return true;
      const hay = [s.name, s.email, s.token, s.notes, s.ruleTemplate]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function mountShell() {
    containerEl.innerHTML = `
      <section id="vs-kpi-host" class="bento-grid-4"></section>

      <section class="bento-card" style="padding:16px 20px;display:flex;flex-direction:column;gap:14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div class="seg-control" id="vs-main-tabs">
            <button type="button" class="${state.activeTab === 'nodes' ? 'active' : ''}" data-main-tab="nodes">
              VPS 节点与月流量池 <span class="mono muted" id="vs-tab-nodes-cnt" style="margin-left:4px;">0</span>
            </button>
            <button type="button" class="${state.activeTab === 'subs' ? 'active' : ''}" data-main-tab="subs">
              Clash Verge 订阅管理 <span class="mono muted" id="vs-tab-subs-cnt" style="margin-left:4px;">0</span>
            </button>
            <button type="button" class="${state.activeTab === 'templates' ? 'active' : ''}" data-main-tab="templates">规则与模板</button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-tonal btn-sm" id="btn-sub-settings" style="display:inline-flex;align-items:center;gap:6px;">
              ${VS_SVG_GEAR}<span>订阅设置</span>
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btn-refresh-vps-sub">↻ 刷新数据</button>
          </div>
        </div>

        <div id="vs-nodes-controls" style="${state.activeTab === 'nodes' ? '' : 'display:none;'}padding-top:12px;border-top:1px solid var(--border-subtle);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div class="toolbar-group" style="flex:1;min-width:240px;">
              <div class="search-box">
                ${ICONS.search}
                <input id="node-search" type="search" autocomplete="off" placeholder="搜索节点名、地区、服务商、域名、IP 或协议…" value="${esc(state.nodeSearch)}" />
              </div>
              <div class="filter-pills">
                ${[
                  ['all', '全部'],
                  ['online', '在线'],
                  ['offline', '离线/停用'],
                  ['unverified', '待核实'],
                  ['warn', '高水位'],
                ]
                  .map(
                    ([val, label]) =>
                      `<button type="button" class="pill ${state.nodeFilter === val ? 'active' : ''}" data-node-filter="${val}">${esc(label)} <span class="count" data-nf-cnt="${val}">0</span></button>`
                  )
                  .join('')}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <div class="seg-control" id="vs-node-view-seg">
                <button type="button" class="${state.nodeViewMode === 'card' ? 'active' : ''}" data-node-view="card" style="display:inline-flex;align-items:center;gap:5px;">
                  ${ICONS.grid} <span>卡片</span>
                </button>
                <button type="button" class="${state.nodeViewMode === 'table' ? 'active' : ''}" data-node-view="table" style="display:inline-flex;align-items:center;gap:5px;">
                  ${ICONS.list} <span>紧凑列表</span>
                </button>
              </div>
              <button type="button" class="btn btn-tonal btn-sm" id="btn-probe-all">${VS_SVG_ZAP}<span>全节点测速</span></button>
              <button type="button" class="btn btn-primary btn-sm" id="btn-add-node">+ 添加 VPS 节点</button>
            </div>
          </div>
        </div>

        <div id="vs-subs-controls" style="${state.activeTab === 'subs' ? '' : 'display:none;'}padding-top:12px;border-top:1px solid var(--border-subtle);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div class="toolbar-group" style="flex:1;min-width:240px;">
              <div class="search-box">
                ${ICONS.search}
                <input id="sub-search" type="search" autocomplete="off" placeholder="搜索订阅名称、邮箱标识、Token 或备注…" value="${esc(state.subSearch)}" />
              </div>
              <div class="filter-pills">
                ${[
                  ['all', '全部'],
                  ['active', '正常'],
                  ['near', '临近超额'],
                  ['exhausted', '已熔断'],
                  ['paused', '已暂停'],
                  ['expired', '已过期'],
                ]
                  .map(
                    ([val, label]) =>
                      `<button type="button" class="pill ${state.subFilter === val ? 'active' : ''}" data-sub-filter="${val}">${esc(label)} <span class="count" data-sf-cnt="${val}">0</span></button>`
                  )
                  .join('')}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="btn-add-sub">+ 新建订阅</button>
            </div>
          </div>
        </div>
      </section>

      <section class="bento-card" id="vs-chart-card" style="${state.activeTab === 'subs' ? '' : 'display:none;'}">
        <div class="section-head" style="margin-bottom:12px;">
          <div class="section-head-left">
            <div class="section-title">订阅流量趋势</div>
            <div class="section-sub mono" id="vs-chart-summary">区间汇总：—</div>
          </div>
          <div class="seg-control" id="vs-chart-seg">
            <button type="button" class="${state.chartRange === 'h24' ? 'active' : ''}" data-chart-range="h24">24 小时</button>
            <button type="button" class="${state.chartRange === 'd7' ? 'active' : ''}" data-chart-range="d7">近 7 天</button>
          </div>
        </div>
        <div id="vps-sub-area-chart"></div>
      </section>

      <div id="vs-stage"></div>
    `;

    shellMounted = true;
    bindShellEvents();
    rebindSegments(containerEl);
  }

  function bindShellEvents() {
    containerEl.querySelectorAll('[data-main-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-main-tab');
        if (!tab || tab === state.activeTab) return;
        state.activeTab = tab;
        syncTabVisibility();
        renderStage();
        if (state.activeTab === 'subs') {
          renderTrafficChart();
        }
        rebindSegments(containerEl);
      });
    });

    containerEl.querySelector('#btn-sub-settings')?.addEventListener('click', () => openSubSettingsDrawer());
    containerEl.querySelector('#btn-refresh-vps-sub')?.addEventListener('click', () => fetchAll(false));
    containerEl.querySelector('#btn-probe-all')?.addEventListener('click', handleProbeAll);
    containerEl.querySelector('#btn-add-node')?.addEventListener('click', () => openNodeDrawer(null));
    containerEl.querySelector('#btn-add-sub')?.addEventListener('click', openCreateSubModal);

    containerEl.querySelectorAll('[data-node-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-node-view') || 'card';
        if (mode === state.nodeViewMode) return;
        state.nodeViewMode = mode;
        localStorage.setItem('homenet.vpsViewMode', mode);
        containerEl.querySelectorAll('[data-node-view]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-node-view') === mode);
        });
        rebindSegments(containerEl);
        renderStage();
      });
    });

    // Zero-IME-break debounced node search
    const nodeSearchEl = containerEl.querySelector('#node-search');
    nodeSearchEl?.addEventListener('compositionstart', () => {
      nodeComposing = true;
    });
    nodeSearchEl?.addEventListener('compositionend', (e) => {
      nodeComposing = false;
      state.nodeSearch = e.target.value;
      clearTimeout(nodeSearchTimer);
      renderStage();
    });
    nodeSearchEl?.addEventListener('input', (e) => {
      state.nodeSearch = e.target.value;
      if (nodeComposing) return;
      clearTimeout(nodeSearchTimer);
      nodeSearchTimer = setTimeout(() => {
        if (!destroyed) renderStage();
      }, 140);
    });

    // Zero-IME-break debounced subscription search
    const subSearchEl = containerEl.querySelector('#sub-search');
    subSearchEl?.addEventListener('compositionstart', () => {
      subComposing = true;
    });
    subSearchEl?.addEventListener('compositionend', (e) => {
      subComposing = false;
      state.subSearch = e.target.value;
      clearTimeout(subSearchTimer);
      renderStage();
    });
    subSearchEl?.addEventListener('input', (e) => {
      state.subSearch = e.target.value;
      if (subComposing) return;
      clearTimeout(subSearchTimer);
      subSearchTimer = setTimeout(() => {
        if (!destroyed) renderStage();
      }, 140);
    });

    containerEl.querySelectorAll('[data-node-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.nodeFilter = btn.getAttribute('data-node-filter') || 'all';
        containerEl.querySelectorAll('[data-node-filter]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-node-filter') === state.nodeFilter);
        });
        renderStage();
      });
    });

    containerEl.querySelectorAll('[data-sub-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.subFilter = btn.getAttribute('data-sub-filter') || 'all';
        containerEl.querySelectorAll('[data-sub-filter]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-sub-filter') === state.subFilter);
        });
        renderStage();
      });
    });

    containerEl.querySelectorAll('[data-chart-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const range = btn.getAttribute('data-chart-range') || 'h24';
        if (range === state.chartRange) return;
        state.chartRange = range;
        containerEl.querySelectorAll('[data-chart-range]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-chart-range') === range);
        });
        rebindSegments(containerEl);
        renderTrafficChart();
      });
    });
  }

  function syncTabVisibility() {
    containerEl.querySelectorAll('[data-main-tab]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-main-tab') === state.activeTab);
    });
    const nodesCtrl = containerEl.querySelector('#vs-nodes-controls');
    const subsCtrl = containerEl.querySelector('#vs-subs-controls');
    const chartCard = containerEl.querySelector('#vs-chart-card');
    if (nodesCtrl) nodesCtrl.style.display = state.activeTab === 'nodes' ? '' : 'none';
    if (subsCtrl) subsCtrl.style.display = state.activeTab === 'subs' ? '' : 'none';
    if (chartCard) chartCard.style.display = state.activeTab === 'subs' ? '' : 'none';
  }

  function renderKpis() {
    const kpiHost = containerEl.querySelector('#vs-kpi-host');
    if (!kpiHost) return;
    const agg = computeAggregates();
    const quotaTone = progressToneClass(agg.quotaPct, 80);
    const revCls = state.didInitialAnimate ? 'reveal-item revealed' : 'reveal-item';

    kpiHost.innerHTML = `
      <div class="bento-card bento-kpi ${revCls}">
        <div class="bento-kpi-top">
          <span class="kpi-label">月流量池水位</span>
          ${agg.unverifiedCount > 0 ? badgeHtml(`${agg.unverifiedCount} 待核实`, 'warn') : badgeHtml('配额已核实', 'ok')}
        </div>
        <div class="bento-kpi-mid">
          <div>
            <div class="kpi-value">
              <span data-countup="${agg.quotaPct}" data-decimals="1" data-suffix="%">${agg.quotaPct}%</span>
            </div>
            <div class="muted mono" style="font-size:11.5px;margin-top:4px;">
              ${esc(fmtBytes(agg.totalUsedBytes))} / ${esc(fmtBytes(agg.totalQuotaBytes))}
            </div>
          </div>
          ${ringGaugeSvg(agg.quotaPct, { size: 60, stroke: 6, tone: quotaTone, label: `${Math.round(agg.quotaPct)}%` })}
        </div>
      </div>

      <div class="bento-card bento-kpi ${revCls}">
        <div class="bento-kpi-top">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="icon-tile sm ${agg.nodesOnline > 0 ? 'tone-ok' : 'tone-danger'}">${ICONS.server}</div>
            <span class="kpi-label">在线节点与均延迟</span>
          </div>
          <span class="pulse-dot ${agg.nodesOnline > 0 ? 'ok ping' : 'danger'}"></span>
        </div>
        <div class="kpi-value">
          <span data-countup="${agg.nodesOnline}">${agg.nodesOnline}</span>
          <span class="kpi-unit">/ ${agg.nodesTotal} 节点</span>
        </div>
        <div class="bento-kpi-foot">
          <span>实时平均延迟</span>
          <strong class="mono ${agg.avgLatency && agg.avgLatency < 80 ? 'text-ok' : agg.avgLatency && agg.avgLatency <= 180 ? 'text-warn' : 'text-accent'}">
            ${esc(fmtLatency(agg.avgLatency))}
          </strong>
        </div>
      </div>

      <div class="bento-card bento-kpi ${revCls}">
        <div class="bento-kpi-top">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="icon-tile sm ${agg.exhaustedSubs > 0 ? 'tone-danger' : 'tone-blue'}">${ICONS.sub}</div>
            <span class="kpi-label">活跃 / 熔断订阅</span>
          </div>
          ${agg.exhaustedSubs > 0 ? badgeHtml(`${agg.exhaustedSubs} 已熔断`, 'danger') : badgeHtml('无熔断', 'ok')}
        </div>
        <div class="kpi-value">
          <span data-countup="${agg.activeSubs}">${agg.activeSubs}</span>
          <span class="kpi-unit">/ ${agg.subsTotal} 订阅</span>
        </div>
        <div class="bento-kpi-foot">
          <span>超额自动拦截</span>
          <strong class="mono ${agg.exhaustedSubs > 0 ? 'text-danger' : ''}">${agg.exhaustedSubs}</strong>
        </div>
      </div>

      <div class="bento-card bento-kpi ${revCls}">
        <div class="bento-kpi-top">
          <span class="kpi-label">累计下发拉取</span>
        </div>
        <div class="bento-kpi-mid">
          <div class="kpi-value">
            <span data-countup="${agg.totalPulls}">${agg.totalPulls}</span>
            <span class="kpi-unit">次拉取</span>
          </div>
          ${sparklineSvg(agg.sparkPoints.length ? agg.sparkPoints : [0, 0, 0, 0], { width: 84, height: 32, tone: 'accent' })}
        </div>
        <div class="bento-kpi-foot">
          <span>最近拉取</span>
          <span>${agg.latestPull ? esc(fmtRelative(agg.latestPull)) : '暂无记录'}</span>
        </div>
      </div>
    `;
  }

  function syncToolbarCounts() {
    const nodesTabCnt = containerEl.querySelector('#vs-tab-nodes-cnt');
    const subsTabCnt = containerEl.querySelector('#vs-tab-subs-cnt');
    if (nodesTabCnt) nodesTabCnt.textContent = String(state.nodes.length);
    if (subsTabCnt) subsTabCnt.textContent = String(state.subscriptions.length);

    const probeAllBtn = containerEl.querySelector('#btn-probe-all');
    if (probeAllBtn) {
      probeAllBtn.disabled = state.probingAll;
      probeAllBtn.innerHTML = state.probingAll ? `${ICONS.spinner}<span>测速中…</span>` : `${VS_SVG_ZAP}<span>全节点测速</span>`;
    }

    const nodeCounts = {
      all: state.nodes.length,
      online: state.nodes.filter((n) => n.enabled && n.status === 'online').length,
      offline: state.nodes.filter((n) => !(n.enabled && n.status === 'online')).length,
      unverified: state.nodes.filter((n) => n.quotaVerified === false).length,
      warn: state.nodes.filter((n) => nodeUsedPct(n) >= Number(n.warnThresholdPct || 80)).length,
    };
    Object.entries(nodeCounts).forEach(([k, v]) => {
      const el = containerEl.querySelector(`[data-nf-cnt="${k}"]`);
      if (el) el.textContent = String(v);
    });

    const subCounts = {
      all: state.subscriptions.length,
      active: state.subscriptions.filter((s) => getEffectiveSubStatus(s) === 'active').length,
      near: state.subscriptions.filter((s) => getEffectiveSubStatus(s) === 'active' && subUsedPct(s) >= 80).length,
      exhausted: state.subscriptions.filter((s) => getEffectiveSubStatus(s) === 'exhausted').length,
      paused: state.subscriptions.filter((s) => getEffectiveSubStatus(s) === 'paused').length,
      expired: state.subscriptions.filter((s) => getEffectiveSubStatus(s) === 'expired').length,
    };
    Object.entries(subCounts).forEach(([k, v]) => {
      const el = containerEl.querySelector(`[data-sf-cnt="${k}"]`);
      if (el) el.textContent = String(v);
    });
  }

  function renderTrafficChart() {
    const chartEl = containerEl.querySelector('#vps-sub-area-chart');
    const summaryEl = containerEl.querySelector('#vs-chart-summary');
    const series = state.chartRange === 'd7' ? state.trafficSeries.d7 : state.trafficSeries.h24;
    if (summaryEl) {
      const up = series.reduce((a, p) => a + Number(p.uploadBytes || 0), 0);
      const down = series.reduce((a, p) => a + Number(p.downloadBytes || 0), 0);
      summaryEl.textContent = `区间汇总：↑ ${fmtBytes(up)} · ↓ ${fmtBytes(down)} · 合计 ${fmtBytes(up + down)}`;
    }
    if (!chartEl) return;
    try {
      renderAreaChart(chartEl, series);
    } catch (err) {
      chartEl.innerHTML = emptyStateHtml({
        title: '暂无流量趋势数据',
        desc: err?.message || '等待流量上报或记账记录',
      });
    }
  }

  function renderNodeCard(n) {
    const used = nodeUsedBytes(n);
    const pct = nodeUsedPct(n);
    const tone = progressToneClass(pct, Number(n.warnThresholdPct || 80));
    const renewDays = daysUntil(n.renewalDate);
    const isProbing = state.probingAll || state.probingIds.has(n.id);
    const regionCode = String(n.region || 'EDGE').trim().toUpperCase().slice(0, 4);
    const osMeta = detectSystemOsMeta({ name: n.name, os: n.os, type: 'vps' });
    const sshCmd = buildSshCommand(n);
    const ipCopyVal = n.publicIp || n.tailscaleIp || '';

    return `
      <article
        class="bento-card reveal-item"
        data-node-card="${esc(n.id)}"
        style="display:flex;flex-direction:column;gap:14px;${!n.enabled ? 'opacity:0.78;' : ''}${pct >= 100 ? 'border-color:var(--danger-border);' : ''}"
      >
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
          <div style="display:flex;align-items:center;gap:11px;min-width:0;flex:1;">
            <div class="icon-tile os-brand-tile tone-${osMeta.tone} is-os-${esc(osMeta.id)}" title="${esc(osMeta.label)} · ${esc(regionCode)}">
              ${renderOsIconSvg(osMeta, { size: 22 })}
            </div>
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                <span class="pulse-dot ${!n.enabled ? 'muted' : n.status === 'online' ? 'ok ping' : 'danger'}"></span>
                <strong class="truncate" style="font-size:15px;color:var(--text-primary);" title="${esc(n.name)}">${esc(n.name)}</strong>
                ${n.region ? badgeHtml(regionCode, 'accent') : ''}
              </div>
              <div class="muted truncate" style="font-size:12px;margin-top:2px;">
                ${esc(n.provider || '自建节点')} · ${n.credentialMode === 'per_subscription' ? '独立 UUID' : '静态凭据'}
              </div>
            </div>
          </div>

          ${renderLatencyButton(n, isProbing)}
        </div>

        <div class="tonal-panel" style="display:flex;align-items:center;gap:14px;border-radius:16px;background:var(--ios-surface-low, var(--bg-tonal));border:1px solid var(--ios-divider, var(--border-subtle));">
          ${ringGaugeSvg(pct, { size: 64, stroke: 6, tone, label: `${Math.round(pct)}%` })}
          <div style="flex:1;min-width:0;">
            <div class="mono" style="font-size:14.5px;font-weight:700;color:var(--text-primary);">
              ${esc(fmtBytes(used))}
              <span class="muted" style="font-size:12px;font-weight:500;">/ ${esc(n.monthlyQuotaGb || 0)} GB</span>
            </div>
            <div class="mono muted" style="font-size:11.5px;margin-top:4px;">
              ↑ ${esc(fmtBytes(n.uploadBytes || 0))} · ↓ ${esc(fmtBytes(n.downloadBytes || 0))}
            </div>
            <div class="muted" style="font-size:11.5px;margin-top:6px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${renderAdapterSourceBadge(n.adapterType)}
              <span>每月 ${Number(n.resetDay || 1)} 日重置</span>
              ${n.autoCircuitBreak ? `<span class="badge badge-ok" style="font-size:10.5px;">${VS_SVG_ZAP}<span>自动熔断</span></span>` : ''}
            </div>
          </div>
        </div>

        ${
          n.quotaVerified === false
            ? `<button
                type="button"
                data-edit-node-quota="${esc(n.id)}"
                style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:9px 13px;border-radius:13px;border:1px solid var(--warn-border);background:var(--warn-dim);color:var(--warn-text);font-size:12.5px;font-weight:600;cursor:pointer;"
              >
                <span style="display:inline-flex;align-items:center;gap:5px;">${VS_SVG_ALERT}<span>配额待核实 · 去校准</span></span>
                <span>→</span>
              </button>`
            : ''
        }

        <div class="chip-row">
          <span class="badge badge-accent mono">${esc(formatProtocolLine(n))}</span>
          ${
            n.domain
              ? `<button type="button" class="chip mono" data-copy="${esc(n.domain)}" title="点击复制域名" style="height:26px;padding:0 10px;font-size:11.5px;max-width:100%;">
                  ${ICONS.copy}
                  <span class="truncate" style="max-width:170px;">${esc(n.domain)}</span>
                </button>`
              : ''
          }
          ${
            n.tailscaleIp
              ? `<button type="button" class="chip mono" data-copy="${esc(n.tailscaleIp)}" title="点击复制 Tailscale IP" style="height:26px;padding:0 10px;font-size:11.5px;">
                  TS ${esc(n.tailscaleIp)}
                </button>`
              : n.publicIp
                ? `<button type="button" class="chip mono" data-copy="${esc(n.publicIp)}" title="点击复制公网 IP" style="height:26px;padding:0 10px;font-size:11.5px;">
                    ${esc(n.publicIp)}
                  </button>`
                : ''
          }
        </div>

        ${
          n.monthlyCost || n.renewalDate || n.notes
            ? `<div class="muted" style="font-size:11.5px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;">
                ${n.monthlyCost ? `<span>月费 ${esc(n.monthlyCost)}</span>` : ''}
                ${
                  n.renewalDate
                    ? `<span class="${renewDays !== null && renewDays <= 7 ? 'text-warn' : ''}">续费 ${esc(toDateInputValue(n.renewalDate))}${renewDays !== null ? ` (${renewDays}天)` : ''}</span>`
                    : ''
                }
                ${n.notes ? `<span class="truncate" title="${esc(n.notes)}">${esc(n.notes)}</span>` : ''}
              </div>`
            : ''
        }

        <div style="margin-top:auto;padding-top:12px;border-top:1px solid var(--border-subtle);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <label class="switch" title="${n.enabled ? '已启用，点击停用' : '已停用，点击启用'}">
            <input type="checkbox" data-toggle-node="${esc(n.id)}" ${n.enabled ? 'checked' : ''} />
            <span class="switch-thumb"></span>
          </label>

          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-tonal btn-sm" data-probe-node="${esc(n.id)}" ${isProbing ? 'disabled' : ''}>
              ${isProbing ? ICONS.spinner : VS_SVG_ZAP}<span>测速</span>
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-traffic-node="${esc(n.id)}">${VS_SVG_CHART}<span>记流量</span></button>
            <button type="button" class="btn btn-ghost btn-sm" data-edit-node="${esc(n.id)}">编辑</button>

            <div class="popover-wrap">
              <button type="button" class="btn btn-ghost btn-sm btn-icon" data-popover-trigger title="更多操作" aria-label="更多操作">
                ${ICONS.more}
              </button>
              <div class="popover-menu" role="menu">
                ${n.domain ? `<button type="button" class="popover-item" data-copy="${esc(n.domain)}">复制域名</button>` : ''}
                ${ipCopyVal ? `<button type="button" class="popover-item" data-copy="${esc(ipCopyVal)}">复制 IP (${esc(ipCopyVal)})</button>` : ''}
                ${n.tailscaleIp && n.publicIp ? `<button type="button" class="popover-item" data-copy="${esc(n.tailscaleIp)}">复制 Tailscale IP</button>` : ''}
                <button type="button" class="popover-item" data-copy="${esc(sshCmd)}">复制 SSH 命令</button>
                <div class="popover-sep"></div>
                <button type="button" class="popover-item danger" data-delete-node="${esc(n.id)}">删除节点</button>
              </div>
            </div>
          </div>
        </div>
      </article>
    `;
  }

  function renderNodesTable(list) {
    const rowsHtml = list
      .map((n) => {
        const used = nodeUsedBytes(n);
        const pct = nodeUsedPct(n);
        const tone = progressToneClass(pct, Number(n.warnThresholdPct || 80));
        const isProbing = state.probingAll || state.probingIds.has(n.id);
        const sshCmd = buildSshCommand(n);
        const ipCopyVal = n.publicIp || n.tailscaleIp || '';
        const osMeta = detectSystemOsMeta({ name: n.name, os: n.os, type: 'vps' });

        return `
          <tr class="reveal-item ${pct >= 100 ? 'row-danger' : ''}" data-row-id="${esc(n.id)}">
            <td>
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <div class="icon-tile sm os-brand-tile tone-${osMeta.tone} is-os-${esc(osMeta.id)}" title="${esc(osMeta.label)}">${renderOsIconSvg(osMeta, { size: 17 })}</div>
                <div style="min-width:0;">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span class="pulse-dot ${!n.enabled ? 'muted' : n.status === 'online' ? 'ok ping' : 'danger'}"></span>
                    <strong>${esc(n.name)}</strong>
                    ${n.region ? badgeHtml(n.region, 'accent') : ''}
                  </div>
                  <div class="muted" style="font-size:11.5px;margin-top:2px;">${esc(n.provider || '自建节点')}</div>
                </div>
              </div>
            </td>
            <td>
              <div class="mono" style="font-size:12px;">${esc(n.domain || '—')}</div>
              <div class="muted mono" style="font-size:11px;margin-top:2px;">
                ${esc([n.publicIp, n.tailscaleIp ? `TS:${n.tailscaleIp}` : ''].filter(Boolean).join(' · ') || '—')}
              </div>
            </td>
            <td><span class="badge badge-accent mono">${esc(formatProtocolLine(n))}</span></td>
            <td style="min-width:200px;">
              <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:5px;">
                <span class="mono"><strong>${esc(fmtBytes(used))}</strong> / ${esc(n.monthlyQuotaGb || 0)} GB</span>
                <span class="mono">${pct}%</span>
              </div>
              ${renderProgressBar(pct, tone)}
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px;">
                ${renderAdapterSourceBadge(n.adapterType)}
                ${
                  n.quotaVerified === false
                    ? `<button type="button" class="badge badge-warn" data-edit-node-quota="${esc(n.id)}" style="cursor:pointer;">${VS_SVG_ALERT}<span>待核实 · 去校准</span></button>`
                    : ''
                }
              </div>
            </td>
            <td>${renderLatencyButton(n, isProbing)}</td>
            <td>
              <div class="table-actions">
                <label class="switch" title="${n.enabled ? '停用' : '启用'}">
                  <input type="checkbox" data-toggle-node="${esc(n.id)}" ${n.enabled ? 'checked' : ''} />
                  <span class="switch-thumb"></span>
                </label>
                <button type="button" class="btn btn-ghost btn-sm" data-traffic-node="${esc(n.id)}">记流量</button>
                <button type="button" class="btn btn-ghost btn-sm" data-edit-node="${esc(n.id)}">编辑</button>
                <div class="popover-wrap">
                  <button type="button" class="btn btn-ghost btn-sm btn-icon" data-popover-trigger aria-label="更多操作">
                    ${ICONS.more}
                  </button>
                  <div class="popover-menu" role="menu">
                    ${n.domain ? `<button type="button" class="popover-item" data-copy="${esc(n.domain)}">复制域名</button>` : ''}
                    ${ipCopyVal ? `<button type="button" class="popover-item" data-copy="${esc(ipCopyVal)}">复制 IP</button>` : ''}
                    <button type="button" class="popover-item" data-copy="${esc(sshCmd)}">复制 SSH 命令</button>
                    <div class="popover-sep"></div>
                    <button type="button" class="popover-item danger" data-delete-node="${esc(n.id)}">删除节点</button>
                  </div>
                </div>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    return `
      <section class="bento-card" style="padding:0;overflow:visible;">
        <div class="table-wrap" style="overflow-x:auto;overflow-y:visible;">
          <table class="data-table">
            <thead>
              <tr>
                <th>节点 / 地区</th>
                <th>域名与 IP</th>
                <th>协议端口</th>
                <th>月流量水位</th>
                <th>实时延迟</th>
                <th style="text-align:right;">操作</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </section>
    `;
  }

  function renderSubCard(sub, nodeMap, baseUrl) {
    const eff = getEffectiveSubStatus(sub);
    const used = subUsedBytes(sub);
    const quota = Math.max(0, Number(sub.quotaBytes || 0));
    const remain = subRemainingBytes(sub);
    const pct = subUsedPct(sub);
    const tone = eff === 'exhausted' ? 'danger' : progressToneClass(pct, 80);
    const subUrl = `${baseUrl}/sub/${sub.token}`;
    const shareUrl = `${baseUrl}/share/${sub.token}`;
    const clashUri = `clash://install-config?url=${encodeURIComponent(subUrl)}&name=${encodeURIComponent(sub.name)}`;
    const boundIds = Array.isArray(sub.nodeIds) ? sub.nodeIds : [];
    const boundNodes = boundIds.map((id) => nodeMap.get(id)).filter(Boolean);
    const visibleNodes = boundNodes.slice(0, 4);
    const overflowCount = Math.max(0, boundIds.length - visibleNodes.length);
    const expDays = daysUntil(sub.expireAt);

    const remainHeroHtml =
      eff === 'exhausted' || (quota > 0 && remain <= 0)
        ? `<div class="mono text-danger" style="font-size:24px;font-weight:700;letter-spacing:-0.025em;line-height:1.15;">0 B <span style="font-size:13px;font-weight:600;">· 已熔断</span></div>`
        : quota > 0
          ? `<div class="mono" style="font-size:24px;font-weight:700;letter-spacing:-0.025em;line-height:1.15;color:var(--text-primary);">${esc(fmtBytes(remain))} <span class="muted" style="font-size:12.5px;font-weight:500;">剩余</span></div>`
          : `<div class="mono" style="font-size:22px;font-weight:700;color:var(--text-primary);">不限流量</div>`;

    const expireLabel = sub.expireAt
      ? expDays !== null
        ? expDays >= 0
          ? `剩 ${expDays} 天`
          : '已过期'
        : toDateInputValue(sub.expireAt)
      : '永不过期';

    return `
      <article
        class="bento-card reveal-item"
        data-sub-card="${esc(sub.id)}"
        data-card-key="${esc(sub.id)}"
        style="display:flex;flex-direction:column;gap:14px;${eff === 'exhausted' ? 'border-color:var(--danger-border);' : ''}${eff === 'paused' ? 'opacity:0.82;' : ''}"
      >
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
          <div style="display:flex;align-items:center;gap:11px;min-width:0;flex:1;">
            <div class="icon-tile tone-${subTileTone(eff, pct)}">${ICONS.sub}</div>
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <strong class="truncate" style="font-size:15.5px;color:var(--text-primary);">${esc(sub.name)}</strong>
                ${badgeHtml(templateName(sub.ruleTemplate), 'neutral')}
              </div>
              <div class="muted mono truncate" style="font-size:11.5px;margin-top:2px;">${esc(sub.email || sub.id)}</div>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex-shrink:0;">
            ${subStatusBadge(eff, pct)}
            ${renderSubDevicePill(sub)}
          </div>
        </div>

        <div class="tonal-panel" style="display:flex;flex-direction:column;gap:10px;border-radius:16px;background:var(--ios-surface-low, var(--bg-tonal));border:1px solid var(--ios-divider, var(--border-subtle));">
          <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div>
              <div class="muted" style="font-size:11px;margin-bottom:3px;">剩余可用配额</div>
              ${remainHeroHtml}
            </div>
            <div style="text-align:right;">
              <div class="mono" style="font-size:12.5px;font-weight:600;color:var(--text-primary);">
                ${esc(fmtBytes(used))} <span class="muted" style="font-weight:400;">/ ${esc(fmtBytes(quota))}</span>
              </div>
              <div class="mono ${tone === 'danger' ? 'text-danger' : tone === 'warn' ? 'text-warn' : 'text-ok'}" style="font-size:11.5px;font-weight:600;margin-top:2px;">
                已用 ${pct}%
              </div>
            </div>
          </div>

          ${renderProgressBar(pct, tone, true)}

          <div class="muted" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11.5px;">
            <span class="mono">↑ ${esc(fmtBytes(sub.uploadBytes || 0))} · ↓ ${esc(fmtBytes(sub.downloadBytes || 0))}</span>
            <span style="display:inline-flex;align-items:center;gap:10px;">
              <span class="${expDays !== null && expDays <= 7 ? 'text-danger' : ''}">${esc(expireLabel)}</span>
              <span>拉取 <strong class="mono">${Number(sub.pullCount || 0)}</strong> 次</span>
            </span>
          </div>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="muted" style="font-size:11.5px;flex-shrink:0;">绑定节点 (${boundIds.length})</span>
          <div class="chip-row" style="flex:1;min-width:0;">
            ${
              visibleNodes.length
                ? visibleNodes
                    .map(
                      (node) =>
                        `<span class="badge badge-neutral" style="font-size:11px;">${node.region ? `<span class="mono text-accent">${esc(node.region)}</span> ` : ''}${esc(node.name)}</span>`
                    )
                    .join('') +
                  (overflowCount > 0
                    ? `<span class="badge badge-accent mono" title="${esc(boundNodes.map((x) => x.name).join(' / '))}">+${overflowCount}</span>`
                    : '')
                : '<span class="muted" style="font-size:11.5px;">尚未绑定节点</span>'
            }
          </div>
        </div>

        <div style="margin-top:auto;padding-top:12px;border-top:1px solid var(--border-subtle);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-tonal btn-sm" data-copy-sub="${esc(subUrl)}">${ICONS.copy} 复制订阅</button>
            <button type="button" class="btn btn-ghost btn-sm" data-qr-sub="${esc(sub.id)}">${ICONS.qr} 扫码</button>
            <a class="btn btn-ghost btn-sm" href="${esc(safeUrl(clashUri, { allowClash: true }) || '#')}">${ICONS.importIcon} 一键导入</a>
          </div>

          <div style="display:flex;align-items:center;gap:6px;">
            <button type="button" class="btn btn-primary btn-sm" data-detail-sub="${esc(sub.id)}">详情 / YAML</button>
            <div class="popover-wrap">
              <button type="button" class="btn btn-ghost btn-sm btn-icon" data-popover-trigger title="更多操作" aria-label="更多操作">
                ${ICONS.more}
              </button>
              <div class="popover-menu" role="menu">
                ${safeUrl(shareUrl) ? `<a class="popover-item" href="${esc(safeUrl(shareUrl))}" target="_blank" rel="noopener noreferrer">打开独立分享页 ↗</a>` : ''}
                <button type="button" class="popover-item" data-consume-sub="${esc(sub.id)}">+ 流量记账</button>
                <button type="button" class="popover-item" data-reset-sub="${esc(sub.id)}">↺ 重置流量</button>
                <button type="button" class="popover-item" data-rotate-sub="${esc(sub.id)}">${VS_SVG_KEY}<span>轮换 Token</span></button>
                <button type="button" class="popover-item" data-toggle-sub-status="${esc(sub.id)}">${eff === 'paused' ? '▶ 恢复订阅' : '⏸ 暂停订阅'}</button>
                <div class="popover-sep"></div>
                <button type="button" class="popover-item danger" data-delete-sub="${esc(sub.id)}">删除订阅</button>
              </div>
            </div>
          </div>
        </div>
      </article>
    `;
  }

  function renderStage() {
    const stageEl = containerEl.querySelector('#vs-stage');
    if (!stageEl) return;
    if (state.activeTab === 'templates') {
      renderRuleTemplates(stageEl);
      return;
    }

    if (state.activeTab === 'nodes') {
      const list = filteredNodes();
      if (!list.length) {
        stageEl.innerHTML = `
          <section class="bento-card">
            ${emptyStateHtml({
              title: '暂无匹配的 VPS 节点',
              desc: '点击「+ 添加 VPS 节点」，支持粘贴 vless:// / trojan:// / hysteria2:// 链接或 Clash Proxy YAML 一键导入。',
              actionHtml: '<button type="button" class="btn btn-primary btn-sm" id="btn-empty-add-node">+ 添加 VPS 节点</button>',
            })}
          </section>
        `;
        stageEl.querySelector('#btn-empty-add-node')?.addEventListener('click', () => openNodeDrawer(null));
      } else if (state.nodeViewMode === 'table') {
        stageEl.innerHTML = renderNodesTable(list);
      } else {
        stageEl.innerHTML = `<div class="bento-grid-3">${list.map(renderNodeCard).join('')}</div>`;
      }
    } else {
      const list = filteredSubs();
      const baseUrl = getPublicBaseUrl();
      const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
      if (!list.length) {
        stageEl.innerHTML = `
          <section class="bento-card">
            ${emptyStateHtml({
              title: '暂无匹配的 Clash Verge 订阅',
              desc: '点击「+ 新建订阅」生成独立订阅 Token、实时流量水位头与权威 Clash Verge YAML 配置。',
              actionHtml: '<button type="button" class="btn btn-primary btn-sm" id="btn-empty-add-sub">+ 新建订阅</button>',
            })}
          </section>
        `;
        stageEl.querySelector('#btn-empty-add-sub')?.addEventListener('click', openCreateSubModal);
      } else {
        stageEl.innerHTML = `<div class="bento-grid-2">${list.map((s) => renderSubCard(s, nodeMap, baseUrl)).join('')}</div>`;
      }
    }

    const pageKey = state.activeTab === 'nodes' ? 'vps-nodes' : 'vps-subs';
    const pageLabel = state.activeTab === 'nodes' ? 'VPS 节点分页' : '订阅列表分页';
    paginateElements(stageEl, '.bento-grid-3 > article, .bento-grid-2 > article, tbody > tr', pageKey, pageMemory, pageLabel);
    bindStageEvents(stageEl);
    bindPopoverMenus(stageEl);

    if (state.didInitialAnimate) {
      stageEl.querySelectorAll('.reveal-item').forEach((el) => el.classList.add('revealed'));
    }
  }

  function bindStageEvents(stageEl) {
    stageEl.querySelectorAll('[data-copy]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const val = el.getAttribute('data-copy');
        if (val) copyText(val, '已复制到剪贴板');
      });
    });

    stageEl.querySelectorAll('[data-toggle-node]').forEach((input) => {
      input.addEventListener('change', async () => {
        const id = input.getAttribute('data-toggle-node');
        const enabled = input.checked;
        try {
          const res = await apiPatch(`/api/vps/nodes/${encodeURIComponent(id)}`, { enabled });
          const idx = state.nodes.findIndex((x) => x.id === id);
          if (idx >= 0 && res?.node) state.nodes[idx] = res.node;
          toast(enabled ? '节点已启用' : '节点已停用', 'ok');
          renderKpis();
          syncToolbarCounts();
          renderStage();
        } catch (err) {
          input.checked = !enabled;
          toast(err?.message || '更新节点状态失败', 'danger');
        }
      });
    });

    stageEl.querySelectorAll('[data-probe-node]').forEach((btn) => {
      btn.addEventListener('click', () => handleProbeSingle(btn.getAttribute('data-probe-node')));
    });

    stageEl.querySelectorAll('[data-traffic-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const node = state.nodes.find((n) => n.id === btn.getAttribute('data-traffic-node'));
        if (node) openNodeTrafficModal(node);
      });
    });

    stageEl.querySelectorAll('[data-edit-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const node = state.nodes.find((n) => n.id === btn.getAttribute('data-edit-node'));
        if (node) openNodeDrawer(node, false);
      });
    });

    stageEl.querySelectorAll('[data-edit-node-quota]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const node = state.nodes.find((n) => n.id === btn.getAttribute('data-edit-node-quota'));
        if (node) openNodeDrawer(node, true);
      });
    });

    stageEl.querySelectorAll('[data-delete-node]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const node = state.nodes.find((n) => n.id === btn.getAttribute('data-delete-node'));
        if (!node) return;
        const ok = await confirmAction({
          title: `删除 VPS 节点「${node.name}」？`,
          message: `将删除节点 ${node.domain || node.name} 并自动从关联订阅的绑定列表中移除，此操作不可撤销。`,
          confirmLabel: '确认删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiDelete(`/api/vps/nodes/${encodeURIComponent(node.id)}`);
          toast(`已删除节点 ${node.name}`, 'ok');
          await fetchAll(true);
        } catch (err) {
          toast(err?.message || '删除节点失败', 'danger');
        }
      });
    });

    stageEl.querySelectorAll('[data-copy-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        copyText(btn.getAttribute('data-copy-sub'), 'Clash Verge 订阅链接已复制');
      });
    });

    stageEl.querySelectorAll('[data-qr-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sub = state.subscriptions.find((s) => s.id === btn.getAttribute('data-qr-sub'));
        if (sub) openSubQrModal(sub);
      });
    });

    stageEl.querySelectorAll('[data-consume-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sub = state.subscriptions.find((s) => s.id === btn.getAttribute('data-consume-sub'));
        if (sub) openSubConsumeModal(sub);
      });
    });

    stageEl.querySelectorAll('[data-reset-sub]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sub = state.subscriptions.find((s) => s.id === btn.getAttribute('data-reset-sub'));
        if (!sub) return;
        const ok = await confirmAction({
          title: `重置订阅「${sub.name}」已用流量？`,
          message: '将清空该订阅已用上下行计数，并在未过期前提下恢复为正常（active）状态。',
          confirmLabel: '确认重置',
        });
        if (!ok) return;
        try {
          await apiPost(`/api/subscriptions/${encodeURIComponent(sub.id)}/reset`, {});
          toast(`已重置「${sub.name}」流量并恢复启用`, 'ok');
          await fetchAll(true);
        } catch (err) {
          toast(err?.message || '重置订阅流量失败', 'danger');
        }
      });
    });

    stageEl.querySelectorAll('[data-rotate-sub]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sub = state.subscriptions.find((s) => s.id === btn.getAttribute('data-rotate-sub'));
        if (!sub) return;
        const ok = await confirmAction({
          title: `轮换订阅「${sub.name}」Token？`,
          message: '轮换后旧的 /sub/:token 与 /share/:token 链接将立即失效，客户端需要重新导入新链接。',
          confirmLabel: '确认轮换',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiPost(`/api/subscriptions/${encodeURIComponent(sub.id)}/rotate-token`, {});
          toast('已轮换订阅 Token，请重新复制订阅链接', 'ok');
          await fetchAll(true);
        } catch (err) {
          toast(err?.message || '轮换 Token 失败', 'danger');
        }
      });
    });

    stageEl.querySelectorAll('[data-toggle-sub-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sub = state.subscriptions.find((s) => s.id === btn.getAttribute('data-toggle-sub-status'));
        if (!sub) return;
        const eff = getEffectiveSubStatus(sub);
        const nextStatus = eff === 'paused' ? 'active' : 'paused';
        try {
          await apiPatch(`/api/subscriptions/${encodeURIComponent(sub.id)}`, { status: nextStatus });
          toast(nextStatus === 'paused' ? `已暂停「${sub.name}」` : `已恢复「${sub.name}」`, 'ok');
          await fetchAll(true);
        } catch (err) {
          toast(err?.message || '更新订阅状态失败', 'danger');
        }
      });
    });

    stageEl.querySelectorAll('[data-delete-sub]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sub = state.subscriptions.find((s) => s.id === btn.getAttribute('data-delete-sub'));
        if (!sub) return;
        const ok = await confirmAction({
          title: `删除订阅「${sub.name}」？`,
          message: '删除后该订阅链接立即失效且无法恢复。',
          confirmLabel: '永久删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiDelete(`/api/subscriptions/${encodeURIComponent(sub.id)}`);
          toast(`已删除订阅「${sub.name}」`, 'ok');
          await fetchAll(true);
        } catch (err) {
          toast(err?.message || '删除订阅失败', 'danger');
        }
      });
    });

    stageEl.querySelectorAll('[data-detail-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sub = state.subscriptions.find((s) => s.id === btn.getAttribute('data-detail-sub'));
        if (sub) openSubDetailDrawer(sub);
      });
    });

    stageEl.querySelectorAll('[data-devices-sub]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sub = state.subscriptions.find((s) => s.id === btn.getAttribute('data-devices-sub'));
        if (sub) openSubDetailDrawer(sub, 'devices');
      });
    });
  }

  function renderAll() {
    if (destroyed) return;
    if (!shellMounted) mountShell();
    syncTabVisibility();
    renderKpis();
    syncToolbarCounts();
    renderStage();
    if (state.activeTab === 'subs') {
      renderTrafficChart();
    }
    rebindSegments(containerEl);

    try {
      if (!state.didInitialAnimate) {
        animateCountUps(containerEl);
        staggerReveal(containerEl);
        state.didInitialAnimate = true;
      } else {
        containerEl.querySelectorAll('.reveal-item').forEach((el) => el.classList.add('revealed'));
      }
    } catch {}
  }

  async function handleProbeAll() {
    if (state.probingAll) return;
    state.probingAll = true;
    syncToolbarCounts();
    renderStage();
    try {
      const res = await apiPost('/api/vps/nodes/probe-all', {});
      if (Array.isArray(res?.nodes)) {
        state.nodes = res.nodes;
        store.set({
          vpsSummary: {
            total: state.nodes.length,
            online: state.nodes.filter((n) => n.status === 'online').length,
          },
        });
      } else {
        await fetchAll(true);
      }
      const results = Array.isArray(res?.results) ? res.results : [];
      const okCount = results.filter((r) => r.reachable).length;
      toast(results.length ? `全节点测速完成：${okCount}/${results.length} 可达` : '全节点测速已完成', 'ok');
    } catch (err) {
      toast(err?.message || '全节点测速失败', 'danger');
    } finally {
      state.probingAll = false;
      renderKpis();
      syncToolbarCounts();
      renderStage();
    }
  }

  async function handleProbeSingle(id) {
    if (!id || state.probingIds.has(id)) return;
    state.probingIds.add(id);
    renderStage();
    try {
      const res = await apiPost(`/api/vps/nodes/${encodeURIComponent(id)}/probe`, {});
      const idx = state.nodes.findIndex((n) => n.id === id);
      if (idx >= 0 && res?.node) {
        state.nodes[idx] = res.node;
      }
      if (res?.reachable) {
        toast(`节点探测连通：${fmtLatency(res.latencyMs)}`, 'ok');
      } else {
        toast(`节点探测不可达：${res?.error || '连接超时'}`, 'warn');
      }
    } catch (err) {
      toast(err?.message || '节点测速失败', 'danger');
    } finally {
      state.probingIds.delete(id);
      renderKpis();
      syncToolbarCounts();
      renderStage();
    }
  }

  function openNodeDrawer(existingNode = null, focusQuota = false) {
    const isEdit = Boolean(existingNode);
    const n = existingNode || {
      name: '',
      region: 'US',
      provider: '',
      domain: '',
      publicIp: '',
      tailscaleIp: '',
      sshHost: '',
      sshPort: 22,
      sshUser: 'root',
      monthlyQuotaGb: 1000,
      quotaVerified: true,
      warnThresholdPct: 80,
      resetDay: 1,
      monthlyCost: '',
      renewalDate: '',
      protocol: 'vless',
      port: 20000,
      network: 'tcp',
      tls: true,
      udp: true,
      flow: '',
      sni: 'www.amazon.com',
      fingerprint: 'chrome',
      realityPublicKey: '',
      realityShortId: '',
      wsPath: '',
      wsHost: '',
      credentialMode: 'node_static',
      adapterType: 'manual',
      adapterEndpoint: '',
      adapterInboundId: 1,
      enabled: true,
      autoCircuitBreak: true,
      notes: '',
    };

    const contentHtml = `
      <form id="vps-node-form" style="display:flex;flex-direction:column;gap:18px;">
        <details class="details-fold" ${isEdit ? '' : 'open'} style="border-style:dashed;border-color:var(--accent-border);">
          <summary style="color:var(--accent-text);">
            <span style="display:inline-flex;align-items:center;gap:6px;">${VS_SVG_SPARK}<span>一键解析导入（vless:// · trojan:// · hysteria2:// · Clash YAML）</span></span>
          </summary>
          <div class="field">
            <textarea id="parse-import-input" rows="3" class="mono" style="font-size:11.5px;"
              placeholder="示例：vless://00000000-0000-4000-8000-000000000000@us.example.com:20000?security=reality&sni=www.amazon.com&fp=chrome#America"></textarea>
            <div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;">
              <button type="button" class="btn btn-primary btn-sm" id="btn-parse-import">解析并回填表单</button>
            </div>
          </div>
        </details>

        <fieldset style="border:none;padding:0;margin:0;">
          <legend style="font-weight:700;font-size:13px;margin-bottom:10px;color:var(--accent-text);">① 基础与资产档案</legend>
          <div class="form-grid">
            <div class="field">
              <label>节点名称 *</label>
              <input name="name" required value="${esc(n.name)}" placeholder="例如：America-01" />
            </div>
            <div class="field">
              <label>地区码</label>
              <input name="region" value="${esc(n.region || '')}" placeholder="US / JP / HK / SG" />
            </div>
            <div class="field">
              <label>服务商</label>
              <input name="provider" value="${esc(n.provider || '')}" placeholder="例如：Cloud Provider" />
            </div>
            <div class="field">
              <label>公网域名 *</label>
              <input name="domain" required class="mono" value="${esc(n.domain || '')}" placeholder="us.example.com" />
            </div>
            <div class="field">
              <label>公网 IP</label>
              <input name="publicIp" class="mono" value="${esc(n.publicIp || '')}" placeholder="198.51.100.10" />
            </div>
            <div class="field">
              <label>Tailscale IP</label>
              <input name="tailscaleIp" class="mono" value="${esc(n.tailscaleIp || '')}" placeholder="100.64.0.10" />
            </div>
            <div class="field">
              <label>SSH 主机</label>
              <input name="sshHost" class="mono" value="${esc(n.sshHost || '')}" placeholder="us.example.com" />
            </div>
            <div class="field">
              <label>SSH 端口</label>
              <input name="sshPort" type="number" min="1" max="65535" value="${esc(n.sshPort ?? 22)}" />
            </div>
            <div class="field">
              <label>SSH 用户</label>
              <input name="sshUser" class="mono" value="${esc(n.sshUser || 'root')}" placeholder="root" />
            </div>
            <div class="field">
              <label>月费备注</label>
              <input name="monthlyCost" value="${esc(n.monthlyCost || '')}" placeholder="例如：$5/月" />
            </div>
            <div class="field">
              <label>续费到期日</label>
              <input name="renewalDate" type="date" value="${esc(toDateInputValue(n.renewalDate))}" />
            </div>
            <div class="field field-full">
              <label>资产备注</label>
              <input name="notes" value="${esc(n.notes || '')}" placeholder="机房线路、用途或维护说明" />
            </div>
          </div>
        </fieldset>

        <fieldset id="fieldset-quota" style="border:${focusQuota ? '1.5px solid var(--warn)' : 'none'};border-radius:16px;padding:${focusQuota ? '14px' : '0'};background:${focusQuota ? 'var(--warn-dim)' : 'transparent'};margin:0;">
          <legend style="font-weight:700;font-size:13px;margin-bottom:10px;color:var(--accent-text);">② 月流量与告警配额</legend>
          <div class="form-grid">
            <div class="field">
              <label>月流量上限 (GB) *</label>
              <input name="monthlyQuotaGb" type="number" min="1" step="1" required value="${esc(n.monthlyQuotaGb ?? 1000)}" />
            </div>
            <div class="field">
              <label>告警阈值 (%)</label>
              <input name="warnThresholdPct" type="number" min="10" max="100" value="${esc(n.warnThresholdPct ?? 80)}" />
            </div>
            <div class="field">
              <label>每月重置日 (1-28)</label>
              <input name="resetDay" type="number" min="1" max="28" value="${esc(n.resetDay ?? 1)}" />
            </div>
            <div class="field-inline">
              <span>配额已核实</span>
              <label class="switch">
                <input name="quotaVerified" type="checkbox" ${n.quotaVerified !== false ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>
            <div class="field-inline">
              <span>超额自动熔断</span>
              <label class="switch">
                <input name="autoCircuitBreak" type="checkbox" ${n.autoCircuitBreak !== false ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>
            <div class="field-inline">
              <span>启用该节点</span>
              <label class="switch">
                <input name="enabled" type="checkbox" ${n.enabled !== false ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>
          </div>
        </fieldset>

        <fieldset style="border:none;padding:0;margin:0;">
          <legend style="font-weight:700;font-size:13px;margin-bottom:10px;color:var(--accent-text);">③ 代理协议参数与静态凭据</legend>
          <div class="form-grid">
            <div class="field">
              <label>协议 (Protocol)</label>
              <select name="protocol">
                ${['vless', 'trojan', 'hysteria2', 'vmess', 'shadowsocks']
                  .map((p) => `<option value="${p}" ${n.protocol === p ? 'selected' : ''}>${p.toUpperCase()}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label>服务端口</label>
              <input name="port" type="number" min="1" max="65535" value="${esc(n.port ?? 20000)}" />
            </div>
            <div class="field">
              <label>传输网络 (Network)</label>
              <select name="network">
                ${['tcp', 'udp', 'ws', 'grpc', 'h2', 'xhttp']
                  .map((net) => `<option value="${net}" ${n.network === net ? 'selected' : ''}>${net}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label>Flow</label>
              <input name="flow" class="mono" value="${esc(n.flow || '')}" placeholder="如 xtls-rprx-vision" />
            </div>
            <div class="field">
              <label>SNI / Servername</label>
              <input name="sni" class="mono" value="${esc(n.sni || '')}" placeholder="www.amazon.com" />
            </div>
            <div class="field">
              <label>Client Fingerprint</label>
              <select name="fingerprint">
                ${['chrome', 'firefox', 'safari', 'ios', 'edge', 'randomized', '']
                  .map(
                    (fp) =>
                      `<option value="${fp}" ${(n.fingerprint || '') === fp ? 'selected' : ''}>${fp || '（不指定）'}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="field-inline">
              <span>启用 TLS</span>
              <label class="switch">
                <input name="tls" type="checkbox" ${n.tls !== false ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>
            <div class="field-inline">
              <span>启用 UDP 转发</span>
              <label class="switch">
                <input name="udp" type="checkbox" ${n.udp !== false ? 'checked' : ''} />
                <span class="switch-thumb"></span>
              </label>
            </div>
            <div class="field field-full">
              <label>Reality Public-Key</label>
              <input name="realityPublicKey" class="mono" value="${esc(n.realityPublicKey || '')}" placeholder="使用 Reality 时填写公钥" />
            </div>
            <div class="field">
              <label>Reality Short-Id</label>
              <input name="realityShortId" class="mono" value="${esc(n.realityShortId || '')}" placeholder="如 1a2b3c4d" />
            </div>
            <div class="field">
              <label>WS Path</label>
              <input name="wsPath" class="mono" value="${esc(n.wsPath || '')}" placeholder="/ws" />
            </div>
            <div class="field">
              <label>WS Host</label>
              <input name="wsHost" class="mono" value="${esc(n.wsHost || '')}" placeholder="us.example.com" />
            </div>
            <div class="field">
              <label>凭据模式</label>
              <select name="credentialMode">
                <option value="node_static" ${n.credentialMode !== 'per_subscription' ? 'selected' : ''}>节点静态凭据 (node_static)</option>
                <option value="per_subscription" ${n.credentialMode === 'per_subscription' ? 'selected' : ''}>按订阅独立 UUID (per_subscription)</option>
              </select>
            </div>
            <div class="field field-full">
              <label>
                <span>节点静态 UUID / 密码</span>
                ${
                  isEdit && n.hasStaticCredential
                    ? `<span class="hint mono">已保存 ${esc(n.staticCredentialMasked || '****')} · 留空不修改</span>`
                    : ''
                }
              </label>
              <input name="staticCredential" type="password" autocomplete="new-password" class="mono"
                placeholder="${isEdit && n.hasStaticCredential ? '留空表示保持原凭据不变' : '填写 UUID 或代理密码'}" />
            </div>
          </div>
        </fieldset>

        <fieldset style="border:none;padding:0;margin:0;">
          <legend style="font-weight:700;font-size:13px;margin-bottom:10px;color:var(--accent-text);">④ 流量监控适配器</legend>
          <div class="form-grid">
            <div class="field">
              <label>适配器类型</label>
              <select name="adapterType">
                ${[
                  ['manual', '手动记账 (manual)'],
                  ['webhook', 'Webhook 增量上报 (webhook)'],
                  ['3x-ui', '3x-ui 面板拉取 (3x-ui)'],
                  ['xray-stats', 'Xray gRPC Stats (xray-stats)'],
                ]
                  .map(([v, l]) => `<option value="${v}" ${(n.adapterType || 'manual') === v ? 'selected' : ''}>${l}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label>Inbound ID</label>
              <input name="adapterInboundId" type="number" min="0" value="${esc(n.adapterInboundId ?? 1)}" />
            </div>
            <div class="field field-full">
              <label>适配器 Endpoint</label>
              <input name="adapterEndpoint" class="mono" value="${esc(n.adapterEndpoint || '')}" placeholder="http://10.0.0.10:2053" />
            </div>
            <div class="field">
              <label>适配器用户名（可选）</label>
              <input name="adapterUsername" autocomplete="off" value="" placeholder="${isEdit && n.hasAdapterSecret ? '留空保持不变' : '可选'}" />
            </div>
            <div class="field">
              <label>
                <span>适配器密码 / Token</span>
                ${isEdit && n.hasAdapterSecret ? '<span class="hint">已配置，留空不变</span>' : ''}
              </label>
              <input name="adapterSecret" type="password" autocomplete="new-password" placeholder="${isEdit && n.hasAdapterSecret ? '留空保持不变' : '可选'}" />
            </div>
          </div>
        </fieldset>

        <div class="drawer-foot" style="margin:6px -20px -18px;">
          <button type="button" class="btn btn-tonal" id="btn-cancel-node-drawer">取消</button>
          <button type="submit" class="btn btn-primary" id="btn-save-node">${isEdit ? '保存节点修改' : '创建 VPS 节点'}</button>
        </div>
      </form>
    `;

    openDrawer({
      title: isEdit ? `编辑 VPS 节点 · ${n.name}` : '添加 VPS 节点',
      subtitle: isEdit ? `${n.domain || ''} · ID ${n.id}` : '',
      width: 640,
      contentHtml,
      onMount(drawerEl) {
        const form = drawerEl.querySelector('#vps-node-form');
        drawerEl.querySelector('#btn-cancel-node-drawer')?.addEventListener('click', () => closeDrawer(false));

        if (focusQuota) {
          setTimeout(() => {
            const qInput = form?.querySelector('[name="monthlyQuotaGb"]');
            qInput?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            qInput?.focus();
            qInput?.select?.();
          }, 90);
        }

        const parseBtn = drawerEl.querySelector('#btn-parse-import');
        const parseInput = drawerEl.querySelector('#parse-import-input');
        parseBtn?.addEventListener('click', async () => {
          const text = (parseInput?.value || '').trim();
          if (!text) {
            toast('请先粘贴分享链接或 Clash Proxy YAML 片段', 'warn');
            return;
          }
          parseBtn.disabled = true;
          parseBtn.textContent = '解析中…';
          try {
            const res = await apiPost('/api/vps/parse-import', { text, raw: text, input: text });
            const parsed = res?.parsed || res || {};
            const filled = [];
            const setVal = (name, val) => {
              if (val === undefined || val === null || val === '') return;
              const el = form.querySelector(`[name="${name}"]`);
              if (!el) return;
              if (el.type === 'checkbox') {
                el.checked = Boolean(val);
              } else {
                el.value = String(val);
              }
              if (el.tagName === 'SELECT') {
                el.dispatchEvent(new Event('change', { bubbles: true }));
              }
              filled.push(name);
            };
            [
              'name',
              'region',
              'domain',
              'publicIp',
              'protocol',
              'port',
              'network',
              'tls',
              'udp',
              'flow',
              'sni',
              'fingerprint',
              'realityPublicKey',
              'realityShortId',
              'wsPath',
              'wsHost',
              'credentialMode',
              'staticCredential',
            ].forEach((k) => setVal(k, parsed[k]));
            toast(
              filled.length ? `已自动回填 ${filled.length} 项协议字段` : '解析完成，未发现可填充字段',
              filled.length ? 'ok' : 'warn'
            );
          } catch (err) {
            toast(err?.message || '链接 / YAML 解析失败', 'danger');
          } finally {
            parseBtn.disabled = false;
            parseBtn.textContent = '解析并回填表单';
          }
        });

        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const saveBtn = drawerEl.querySelector('#btn-save-node');
          const fd = new FormData(form);
          const payload = {
            name: String(fd.get('name') || '').trim(),
            region: String(fd.get('region') || '').trim(),
            provider: String(fd.get('provider') || '').trim(),
            domain: String(fd.get('domain') || '').trim(),
            publicIp: String(fd.get('publicIp') || '').trim(),
            tailscaleIp: String(fd.get('tailscaleIp') || '').trim(),
            sshHost: String(fd.get('sshHost') || '').trim(),
            sshPort: Number(fd.get('sshPort') || 22),
            sshUser: String(fd.get('sshUser') || 'root').trim(),
            monthlyCost: String(fd.get('monthlyCost') || '').trim(),
            renewalDate: String(fd.get('renewalDate') || '').trim(),
            notes: String(fd.get('notes') || '').trim(),
            monthlyQuotaGb: Number(fd.get('monthlyQuotaGb') || 1000),
            warnThresholdPct: Number(fd.get('warnThresholdPct') || 80),
            resetDay: Number(fd.get('resetDay') || 1),
            quotaVerified: form.querySelector('[name="quotaVerified"]').checked,
            autoCircuitBreak: form.querySelector('[name="autoCircuitBreak"]').checked,
            enabled: form.querySelector('[name="enabled"]').checked,
            protocol: String(fd.get('protocol') || 'vless'),
            port: Number(fd.get('port') || 443),
            network: String(fd.get('network') || 'tcp'),
            tls: form.querySelector('[name="tls"]').checked,
            udp: form.querySelector('[name="udp"]').checked,
            flow: String(fd.get('flow') || '').trim(),
            sni: String(fd.get('sni') || '').trim(),
            fingerprint: String(fd.get('fingerprint') || '').trim(),
            realityPublicKey: String(fd.get('realityPublicKey') || '').trim(),
            realityShortId: String(fd.get('realityShortId') || '').trim(),
            wsPath: String(fd.get('wsPath') || '').trim(),
            wsHost: String(fd.get('wsHost') || '').trim(),
            credentialMode: String(fd.get('credentialMode') || 'node_static'),
            adapterType: String(fd.get('adapterType') || 'manual'),
            adapterEndpoint: String(fd.get('adapterEndpoint') || '').trim(),
            adapterInboundId: Number(fd.get('adapterInboundId') || 1),
          };

          const staticCred = String(fd.get('staticCredential') || '').trim();
          if (staticCred) payload.staticCredential = staticCred;
          const adapterUser = String(fd.get('adapterUsername') || '').trim();
          if (adapterUser) payload.adapterUsername = adapterUser;
          const adapterSec = String(fd.get('adapterSecret') || '').trim();
          if (adapterSec) payload.adapterSecret = adapterSec;

          if (!payload.name || !payload.domain) {
            toast('节点名称与公网域名为必填项', 'warn');
            return;
          }

          if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.textContent = '保存中…';
          }
          try {
            if (isEdit) {
              await apiPatch(`/api/vps/nodes/${encodeURIComponent(n.id)}`, payload);
              toast(`已更新节点「${payload.name}」`, 'ok');
            } else {
              await apiPost('/api/vps/nodes', payload);
              toast(`已添加 VPS 节点「${payload.name}」`, 'ok');
            }
            closeDrawer(false);
            await fetchAll(true);
          } catch (err) {
            toast(err?.message || '保存节点失败', 'danger');
            if (saveBtn) {
              saveBtn.disabled = false;
              saveBtn.textContent = isEdit ? '保存节点修改' : '创建 VPS 节点';
            }
          }
        });
      },
    });
  }

  function openNodeTrafficModal(node) {
    const currentUpGb = +(Number(node.uploadBytes || 0) / GB).toFixed(2);
    const currentDownGb = +(Number(node.downloadBytes || 0) / GB).toFixed(2);

    const contentHtml = `
      <form id="node-traffic-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="tonal-panel" style="border-radius:16px;background:var(--ios-surface-low, var(--bg-tonal));border:1px solid var(--ios-divider, var(--border-subtle));">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
            <div class="stat-mini-label" style="margin:0;">当前已用月流量</div>
            ${renderAdapterSourceBadge(node.adapterType)}
          </div>
          <div class="stat-mini-value">${esc(fmtBytes(nodeUsedBytes(node)))} <span class="muted" style="font-size:12px;">/ ${esc(node.monthlyQuotaGb || 0)} GB</span></div>
          <div class="muted mono" style="font-size:11px;margin-top:2px;">↑ ${esc(fmtBytes(node.uploadBytes || 0))} · ↓ ${esc(fmtBytes(node.downloadBytes || 0))}</div>
        </div>

        <div class="seg-control" style="align-self:flex-start;">
          <button type="button" class="active" data-tmode="add">追加消耗</button>
          <button type="button" data-tmode="set">校准当前已用</button>
          <button type="button" data-tmode="reset">一键清零本月</button>
        </div>
        <input type="hidden" name="mode" value="add" />

        <div id="traffic-inputs-wrap" class="form-grid">
          <div class="field">
            <label>上行流量 (GB)</label>
            <input name="uploadGb" type="number" step="0.01" min="0" value="0" />
          </div>
          <div class="field">
            <label>下行流量 (GB)</label>
            <input name="downloadGb" type="number" step="0.01" min="0" value="1" />
          </div>
        </div>

        <div id="traffic-reset-tip" class="inline-approve-bar" style="display:none;font-size:12.5px;">
          将把该节点本月上行与下行累计流量清零为 0 B。
        </div>

        <div id="traffic-preview" class="tonal-panel mono" style="font-size:12px;"></div>

        <div class="modal-foot" style="margin:6px -20px -18px;">
          <button type="button" class="btn btn-tonal" id="btn-cancel-traffic">取消</button>
          <button type="submit" class="btn btn-primary" id="btn-submit-traffic">确认提交</button>
        </div>
      </form>
    `;

    openModal({
      title: `流量记账与校准 · ${node.name}`,
      width: 480,
      contentHtml,
      onMount(modalEl) {
        const form = modalEl.querySelector('#node-traffic-form');
        const modeInput = form.querySelector('[name="mode"]');
        const upInput = form.querySelector('[name="uploadGb"]');
        const downInput = form.querySelector('[name="downloadGb"]');
        const inputsWrap = modalEl.querySelector('#traffic-inputs-wrap');
        const resetTip = modalEl.querySelector('#traffic-reset-tip');
        const previewEl = modalEl.querySelector('#traffic-preview');

        bindSegmentedIndicators(modalEl);
        modalEl.querySelector('#btn-cancel-traffic')?.addEventListener('click', () => closeModal(false));

        function updatePreview() {
          const mode = modeInput.value;
          const upB = Math.round(Math.max(0, Number(upInput.value || 0)) * GB);
          const downB = Math.round(Math.max(0, Number(downInput.value || 0)) * GB);
          let nextTotal = 0;
          if (mode === 'add') nextTotal = nodeUsedBytes(node) + upB + downB;
          else if (mode === 'set') nextTotal = upB + downB;
          else nextTotal = 0;
          const quotaB = nodeQuotaBytes(node);
          const nextPct = quotaB ? Math.round((nextTotal / quotaB) * 1000) / 10 : 0;
          previewEl.innerHTML = `变更后预计总计：<strong>${esc(fmtBytes(nextTotal))}</strong> / ${esc(node.monthlyQuotaGb || 0)} GB（<strong class="${nextPct >= 100 ? 'text-danger' : nextPct >= 80 ? 'text-warn' : 'text-ok'}">${nextPct}%</strong>）`;
        }

        modalEl.querySelectorAll('[data-tmode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const m = btn.getAttribute('data-tmode');
            modeInput.value = m;
            modalEl.querySelectorAll('[data-tmode]').forEach((b) => b.classList.toggle('active', b === btn));
            inputsWrap.style.display = m === 'reset' ? 'none' : '';
            resetTip.style.display = m === 'reset' ? 'flex' : 'none';
            if (m === 'set') {
              upInput.value = String(currentUpGb);
              downInput.value = String(currentDownGb);
            } else if (m === 'add') {
              upInput.value = '0';
              downInput.value = '1';
            }
            bindSegmentedIndicators(modalEl);
            updatePreview();
          });
        });

        upInput.addEventListener('input', updatePreview);
        downInput.addEventListener('input', updatePreview);
        updatePreview();

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const mode = modeInput.value;
          const uploadBytes = mode === 'reset' ? 0 : Math.round(Math.max(0, Number(upInput.value || 0)) * GB);
          const downloadBytes = mode === 'reset' ? 0 : Math.round(Math.max(0, Number(downInput.value || 0)) * GB);
          const btn = modalEl.querySelector('#btn-submit-traffic');
          if (btn) {
            btn.disabled = true;
            btn.textContent = '提交中…';
          }
          try {
            await apiPost(`/api/vps/nodes/${encodeURIComponent(node.id)}/traffic`, {
              mode,
              uploadBytes,
              downloadBytes,
            });
            toast(mode === 'reset' ? `已清零「${node.name}」本月流量` : `已更新「${node.name}」流量记录`, 'ok');
            closeModal(false);
            await fetchAll(true);
          } catch (err) {
            toast(err?.message || '流量更新失败', 'danger');
            if (btn) {
              btn.disabled = false;
              btn.textContent = '确认提交';
            }
          }
        });
      },
    });
  }

  function templateName(id) {
    return state.ruleTemplates.find((item) => item.id === id)?.name || (id === 'minimal' ? '极简分流' : id === 'standard' ? '标准分流' : '模板不可用');
  }

  function templateSummary(template) { return routingSummary(template); }

  function renderTemplateSelector(selectedId, prefix) {
    const exists = state.ruleTemplates.some((item) => item.id === selectedId);
    return `<div class="field field-full">
      <label for="${prefix}-select">规则模板</label>
      <select name="ruleTemplate" id="${prefix}-select" data-searchable="true" required aria-describedby="${prefix}-preview">
        ${exists ? '' : '<option value="" selected disabled>请选择规则模板</option>'}
        ${state.ruleTemplates.map((item) => `<option value="${esc(item.id)}" ${item.id === selectedId ? 'selected' : ''}>${esc(item.name)}${item.id === state.defaultTemplateId ? '（新订阅默认）' : ''}</option>`).join('')}
      </select>
      <div class="rt-preview" id="${prefix}-preview" aria-live="polite" style="border-radius:14px;background:var(--ios-surface-low, var(--bg-tonal));border:1px solid var(--ios-divider, var(--border-subtle));">${templateSummary(state.ruleTemplates.find((item) => item.id === selectedId))}</div>
    </div>`;
  }

  function bindTemplateSelector(root, prefix) {
    const select = root.querySelector(`#${prefix}-select`), preview = root.querySelector(`#${prefix}-preview`);
    select?.addEventListener('change', () => {
      if (preview) preview.innerHTML = templateSummary(state.ruleTemplates.find((item) => item.id === select.value));
    });
  }

  function renderRuleTemplates(stageEl) { routingManager.render(stageEl); }

  function renderNodeCheckboxes(selectedIds = []) {
    const selectedSet = new Set(selectedIds);
    if (!state.nodes.length) {
      return '<div class="muted" style="font-size:12px;">暂无可用 VPS 节点，请先在「VPS 节点」标签中添加节点。</div>';
    }
    return `
      <div class="tonal-panel" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px;max-height:190px;overflow-y:auto;">
        ${state.nodes
          .map(
            (n) => `
              <label style="display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;color:var(--text-primary);justify-content:flex-start;">
                <input type="checkbox" name="nodeIds" value="${esc(n.id)}" ${selectedSet.has(n.id) ? 'checked' : ''} style="width:auto;" />
                <span class="truncate">
                  <strong>${esc(n.name)}</strong>
                  <span class="muted">(${esc(n.region || n.protocol || '')})</span>
                </span>
              </label>
            `
          )
          .join('')}
      </div>
    `;
  }

  function openCreateSubModal() {
    const defaultExpire = toDateInputValue(new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString());
    const enabledIds = state.nodes.filter((n) => n.enabled).map((n) => n.id);
    const contentHtml = `
      <form id="create-sub-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="form-grid">
          <div class="field">
            <label>订阅名称 *</label>
            <input name="name" required placeholder="例如：主力设备订阅" />
          </div>
          <div class="field">
            <label>标识 / 邮箱</label>
            <input name="email" class="mono" placeholder="device@example.local" />
          </div>
          <div class="field">
            <label>总流量配额 (GB) *</label>
            <input name="quotaGb" type="number" min="1" step="1" required value="500" />
          </div>
          <div class="field">
            <label>到期日期</label>
            <input name="expireAt" type="date" value="${esc(defaultExpire)}" />
          </div>
          ${renderTemplateSelector(state.defaultTemplateId, 'create-sub-template')}
          <div class="field">
            <label>备注</label>
            <input name="notes" placeholder="设备归属或说明" />
          </div>
          <div class="field field-full">
            <label>
              <span>同时允许设备数上限</span>
              <span class="hint mono">0 = 不限制</span>
            </label>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <input name="maxDevices" id="create-sub-max-devices" type="number" min="0" max="999" step="1" value="0" style="width:112px;flex:0 0 auto;" />
              ${renderDevicePresetChips(0, 'create-sub', true)}
            </div>
          </div>
        </div>
        <div class="field">
          <label>
            <span>绑定 VPS 节点</span>
            <span style="display:flex;gap:6px;">
              <button type="button" class="btn btn-ghost btn-sm" id="btn-sub-select-all">全选</button>
              <button type="button" class="btn btn-ghost btn-sm" id="btn-sub-select-none">清空</button>
            </span>
          </label>
          ${renderNodeCheckboxes(enabledIds)}
        </div>
        <div class="modal-foot" style="margin:6px -20px -18px;">
          <button type="button" class="btn btn-tonal" id="btn-cancel-create-sub">取消</button>
          <button type="submit" class="btn btn-primary" id="btn-submit-create-sub">创建订阅</button>
        </div>
      </form>
    `;

    openModal({
      title: '新建 Clash Verge 订阅',
      width: 580,
      contentHtml,
      onMount(modalEl) {
        const form = modalEl.querySelector('#create-sub-form');
        bindTemplateSelector(form, 'create-sub-template');
        bindDevicePresetControl(modalEl, form.querySelector('#create-sub-max-devices'), 'create-sub');
        modalEl.querySelector('#btn-cancel-create-sub')?.addEventListener('click', () => closeModal(false));
        modalEl.querySelector('#btn-sub-select-all')?.addEventListener('click', () => {
          form.querySelectorAll('input[name="nodeIds"]').forEach((c) => (c.checked = true));
        });
        modalEl.querySelector('#btn-sub-select-none')?.addEventListener('click', () => {
          form.querySelectorAll('input[name="nodeIds"]').forEach((c) => (c.checked = false));
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const name = String(fd.get('name') || '').trim();
          const quotaGb = Number(fd.get('quotaGb') || 500);
          const rawMaxDevices = Number(fd.get('maxDevices') || 0);
          const maxDevices = Number.isFinite(rawMaxDevices) && rawMaxDevices > 0 ? Math.floor(rawMaxDevices) : 0;
          const expireRaw = String(fd.get('expireAt') || '').trim();
          const nodeIds = Array.from(form.querySelectorAll('input[name="nodeIds"]:checked')).map((c) => c.value);
          if (!name) {
            toast('请输入订阅名称', 'warn');
            return;
          }
          const btn = modalEl.querySelector('#btn-submit-create-sub');
          if (btn) {
            btn.disabled = true;
            btn.textContent = '创建中…';
          }
          try {
            await apiPost('/api/subscriptions', {
              name,
              email: String(fd.get('email') || '').trim(),
              quotaBytes: Math.round(quotaGb * GB),
              quotaGb,
              maxDevices,
              expireAt: expireRaw ? new Date(`${expireRaw}T23:59:59.000Z`).toISOString() : null,
              ruleTemplate: String(fd.get('ruleTemplate') || 'standard'),
              nodeIds,
              notes: String(fd.get('notes') || '').trim(),
            });
            toast(`已创建订阅「${name}」`, 'ok');
            closeModal(false);
            await fetchAll(true);
          } catch (err) {
            toast(err?.message || '创建订阅失败', 'danger');
            if (btn) {
              btn.disabled = false;
              btn.textContent = '创建订阅';
            }
          }
        });
      },
    });
  }

  function openSubQrModal(sub) {
    const baseUrl = getPublicBaseUrl();
    const subUrl = `${baseUrl}/sub/${sub.token}`;
    const shareUrl = `${baseUrl}/share/${sub.token}`;
    const clashUri = `clash://install-config?url=${encodeURIComponent(subUrl)}&name=${encodeURIComponent(sub.name)}`;

    let qrSvgSub = '';
    let qrSvgShare = '';
    try {
      qrSvgSub = renderQrSvg(subUrl, 176);
      qrSvgShare = renderQrSvg(shareUrl, 176);
    } catch {
      qrSvgSub = '<div class="muted" style="padding:20px;">二维码渲染不可用</div>';
      qrSvgShare = '<div class="muted" style="padding:20px;">二维码渲染不可用</div>';
    }

    const contentHtml = `
      <div class="form-grid" style="gap:16px;">
        <div class="tonal-panel" style="text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px;">
          <div style="font-weight:600;">Clash Verge 订阅链接</div>
          <div class="qr-frame">${qrSvgSub}</div>
          <div class="mono muted" style="font-size:11px;word-break:break-all;">${esc(subUrl)}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;">
            <button type="button" class="btn btn-primary btn-sm" id="btn-qr-copy-sub">复制订阅链接</button>
            <a class="btn btn-tonal btn-sm" href="${esc(safeUrl(clashUri, { allowClash: true }) || '#')}">一键导入 Clash</a>
          </div>
        </div>
        <div class="tonal-panel" style="text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px;">
          <div style="font-weight:600;">独立流量状态分享页</div>
          <div class="qr-frame">${qrSvgShare}</div>
          <div class="mono muted" style="font-size:11px;word-break:break-all;">${esc(shareUrl)}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;">
            <button type="button" class="btn btn-tonal btn-sm" id="btn-qr-copy-share">复制分享链接</button>
            ${safeUrl(shareUrl) ? `<a class="btn btn-ghost btn-sm" href="${esc(safeUrl(shareUrl))}" target="_blank" rel="noopener noreferrer">打开分享页 ↗</a>` : ''}
          </div>
        </div>
      </div>
      <div class="modal-foot" style="margin:16px -20px -18px;">
        <button type="button" class="btn btn-tonal" id="btn-qr-close">关闭</button>
      </div>
    `;

    openModal({
      title: `订阅扫码与快捷导入 · ${sub.name}`,
      width: 620,
      contentHtml,
      onMount(modalEl) {
        modalEl.querySelector('#btn-qr-close')?.addEventListener('click', () => closeModal(false));
        modalEl.querySelector('#btn-qr-copy-sub')?.addEventListener('click', () => copyText(subUrl, '订阅链接已复制'));
        modalEl.querySelector('#btn-qr-copy-share')?.addEventListener('click', () => copyText(shareUrl, '分享页链接已复制'));
      },
    });
  }

  function openSubConsumeModal(sub) {
    const contentHtml = `
      <form id="sub-consume-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="tonal-panel">
          <div class="stat-mini-label">当前已用配额</div>
          <div class="stat-mini-value">${esc(fmtBytes(subUsedBytes(sub)))} <span class="muted" style="font-size:12px;">/ ${esc(fmtBytes(sub.quotaBytes || 0))} (${subUsedPct(sub)}%)</span></div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>增加上行 (MB)</label>
            <input name="uploadMb" type="number" min="0" step="1" value="128" />
          </div>
          <div class="field">
            <label>增加下行 (MB)</label>
            <input name="downloadMb" type="number" min="0" step="1" value="1024" />
          </div>
        </div>
        <div class="modal-foot" style="margin:6px -20px -18px;">
          <button type="button" class="btn btn-tonal" id="btn-cancel-consume">取消</button>
          <button type="submit" class="btn btn-primary" id="btn-submit-consume">确认记账</button>
        </div>
      </form>
    `;

    openModal({
      title: `订阅流量记账 · ${sub.name}`,
      width: 440,
      contentHtml,
      onMount(modalEl) {
        modalEl.querySelector('#btn-cancel-consume')?.addEventListener('click', () => closeModal(false));
        const form = modalEl.querySelector('#sub-consume-form');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const uploadMb = Math.max(0, Number(fd.get('uploadMb') || 0));
          const downloadMb = Math.max(0, Number(fd.get('downloadMb') || 0));
          const btn = modalEl.querySelector('#btn-submit-consume');
          if (btn) {
            btn.disabled = true;
            btn.textContent = '提交中…';
          }
          try {
            const res = await apiPost(`/api/subscriptions/${encodeURIComponent(sub.id)}/consume`, {
              uploadMb,
              downloadMb,
              uploadBytes: Math.round(uploadMb * MB),
              downloadBytes: Math.round(downloadMb * MB),
            });
            if (res?.newlyExhausted) {
              toast(`已记账，订阅「${sub.name}」已达到配额上限并触发熔断`, 'warn');
            } else {
              toast(`已为「${sub.name}」追加消耗记录`, 'ok');
            }
            closeModal(false);
            await fetchAll(true);
          } catch (err) {
            toast(err?.message || '记账失败', 'danger');
            if (btn) {
              btn.disabled = false;
              btn.textContent = '确认记账';
            }
          }
        });
      },
    });
  }

  function openSubDetailDrawer(sub, initialTab = 'config') {
    let currentSub = { ...sub };
    const activeTabInit = ['config', 'devices', 'yaml'].includes(initialTab) ? initialTab : 'config';
    const baseUrl = getPublicBaseUrl();
    const subUrl = `${baseUrl}/sub/${currentSub.token}`;
    const shareUrl = `${baseUrl}/share/${currentSub.token}`;
    const clashUri = `clash://install-config?url=${encodeURIComponent(subUrl)}&name=${encodeURIComponent(currentSub.name)}`;
    const quotaGb = Math.max(1, Math.round((Number(currentSub.quotaBytes || 0) / GB) * 100) / 100);
    const effStatus = getEffectiveSubStatus(currentSub);
    const initMaxDevices = subMaxDevices(currentSub);
    const initActiveDevices = subActiveDeviceCount(currentSub);
    const formatTabDeviceCount = (act, max) => `(${act} / ${max > 0 ? max : '∞'})`;

    const contentHtml = `
      <div style="display:flex;flex-direction:column;gap:16px;">
        <div class="seg-control" id="sub-detail-seg" style="align-self:flex-start;max-width:100%;flex-wrap:wrap;">
          <button type="button" class="${activeTabInit === 'config' ? 'active' : ''}" data-sub-dtab="config">配额与节点</button>
          <button type="button" class="${activeTabInit === 'devices' ? 'active' : ''}" data-sub-dtab="devices">
            在线设备 <span class="mono muted" id="sub-dtab-devices-cnt" style="margin-left:4px;">${esc(formatTabDeviceCount(initActiveDevices, initMaxDevices))}</span>
          </button>
          <button type="button" class="${activeTabInit === 'yaml' ? 'active' : ''}" data-sub-dtab="yaml">Clash YAML 预览</button>
        </div>

        <div id="sub-dtab-config" style="${activeTabInit === 'config' ? '' : 'display:none;'}">
          <div class="tonal-panel" style="margin-bottom:16px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <span style="font-weight:600;font-size:12.5px;">订阅下发入口</span>
              ${subStatusBadge(effStatus, subUsedPct(currentSub))}
            </div>
            <div class="mono text-secondary" style="font-size:11.5px;word-break:break-all;margin-bottom:10px;">${esc(subUrl)}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="btn-drawer-copy-sub">复制订阅链接</button>
              <a class="btn btn-tonal btn-sm" href="${esc(safeUrl(clashUri, { allowClash: true }) || '#')}">${VS_SVG_ZAP}<span>一键导入 Clash</span></a>
              ${safeUrl(shareUrl) ? `<a class="btn btn-ghost btn-sm" href="${esc(safeUrl(shareUrl))}" target="_blank" rel="noopener noreferrer">独立分享页 ↗</a>` : ''}
            </div>
          </div>

          <form id="edit-sub-form" style="display:flex;flex-direction:column;gap:14px;">
            <div class="form-grid">
              <div class="field">
                <label>订阅名称 *</label>
                <input name="name" required value="${esc(currentSub.name)}" />
              </div>
              <div class="field">
                <label>标识 / 邮箱</label>
                <input name="email" class="mono" value="${esc(currentSub.email || '')}" placeholder="device@example.local" />
              </div>
              <div class="field">
                <label>总流量配额 (GB)</label>
                <input name="quotaGb" type="number" min="1" step="1" required value="${esc(quotaGb)}" />
              </div>
              <div class="field">
                <label>到期日期</label>
                <input name="expireAt" type="date" value="${esc(toDateInputValue(currentSub.expireAt))}" />
              </div>
              <div class="field field-full">
                <label>
                  <span>同时允许设备数上限</span>
                  <span class="hint mono">0 = 不限制 · 随时可改并即时生效</span>
                </label>
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  <input name="maxDevices" id="edit-sub-max-devices" type="number" min="0" max="999" step="1" value="${esc(initMaxDevices)}" style="width:112px;flex:0 0 auto;" />
                  ${renderDevicePresetChips(initMaxDevices, 'edit-sub', false)}
                </div>
              </div>
              ${renderTemplateSelector(currentSub.ruleTemplate, 'edit-sub-template')}
              <div class="field">
                <label>备注</label>
                <input name="notes" value="${esc(currentSub.notes || '')}" />
              </div>
            </div>

            <div class="field">
              <label>绑定 VPS 节点（多选）</label>
              ${renderNodeCheckboxes(currentSub.nodeIds || [])}
            </div>

            <div style="display:flex;justify-content:flex-end;">
              <button type="submit" class="btn btn-primary" id="btn-save-sub-cfg">保存配额与节点配置</button>
            </div>
          </form>

          <hr style="border:none;border-top:1px solid var(--border);margin:18px 0;" />

          <div>
            <div style="font-weight:600;font-size:12.5px;margin-bottom:10px;">状态控制与安全运维</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-tonal btn-sm" id="btn-sub-toggle-pause">
                ${effStatus === 'paused' ? '▶ 恢复启用订阅' : '⏸ 暂停订阅'}
              </button>
              <button type="button" class="btn btn-tonal btn-sm" id="btn-sub-reset-drawer">↺ 重置已用流量</button>
              <button type="button" class="btn btn-tonal btn-sm" id="btn-sub-rotate-token">${VS_SVG_KEY}<span>轮换订阅 Token</span></button>
              <button type="button" class="btn btn-danger btn-sm" id="btn-sub-delete-drawer">删除订阅</button>
            </div>
          </div>
        </div>

        <div id="sub-dtab-devices" style="${activeTabInit === 'devices' ? '' : 'display:none;'}">
          <div id="sub-devices-container">
            ${skeletonCardsHtml(2, 'list')}
          </div>
        </div>

        <div id="sub-dtab-yaml" style="${activeTabInit === 'yaml' ? '' : 'display:none;'}">
          <div id="sub-yaml-container">
            ${skeletonCardsHtml(2, 'list')}
          </div>
        </div>
      </div>
    `;

    openDrawer({
      title: `订阅详情 · ${currentSub.name}`,
      subtitle: `ID ${currentSub.id} · 已用 ${fmtBytes(subUsedBytes(currentSub))} / ${fmtBytes(currentSub.quotaBytes || 0)}`,
      width: 700,
      contentHtml,
      onMount(drawerEl) {
        let yamlLoaded = false;
        let devicesLoaded = false;
        let quickLimitOpen = false;
        const editMaxInput = drawerEl.querySelector('#edit-sub-max-devices');
        bindDevicePresetControl(drawerEl, editMaxInput, 'edit-sub');
        bindTemplateSelector(drawerEl, 'edit-sub-template');
        bindSegmentedIndicators(drawerEl);

        function syncDeviceCounters(activeCount, maxDevices) {
          const safeActive = Math.max(0, Math.floor(Number(activeCount ?? 0)));
          const safeMax = Math.max(0, Math.floor(Number(maxDevices ?? 0)));
          currentSub.activeDeviceCount = safeActive;
          currentSub.maxDevices = safeMax;

          const tabCnt = drawerEl.querySelector('#sub-dtab-devices-cnt');
          if (tabCnt) tabCnt.textContent = formatTabDeviceCount(safeActive, safeMax);

          if (editMaxInput && Number(editMaxInput.value) !== safeMax) {
            editMaxInput.value = String(safeMax);
            editMaxInput.dispatchEvent(new Event('change', { bubbles: true }));
          }

          const idx = state.subscriptions.findIndex((s) => s.id === currentSub.id);
          if (idx >= 0) {
            state.subscriptions[idx] = {
              ...state.subscriptions[idx],
              activeDeviceCount: safeActive,
              maxDevices: safeMax,
            };
            renderStage();
          }
          bindSegmentedIndicators(drawerEl);
        }

        async function loadDevicesPanel(showSkeleton = true) {
          const wrap = drawerEl.querySelector('#sub-devices-container');
          if (!wrap) return;
          if (showSkeleton) wrap.innerHTML = skeletonCardsHtml(2, 'list');

          try {
            const res = await apiGet(`/api/subscriptions/${encodeURIComponent(currentSub.id)}/devices`);
            devicesLoaded = true;
            const devices = Array.isArray(res?.devices) ? res.devices : [];
            const activeCount = Math.max(
              0,
              Math.floor(Number(res?.activeCount ?? devices.filter((d) => d.active).length))
            );
            const maxDevices = Math.max(0, Math.floor(Number(res?.maxDevices ?? currentSub.maxDevices ?? 0)));
            const deviceWindowHours = Number.isFinite(Number(res?.deviceWindowHours))
              ? Math.max(0, Math.floor(Number(res.deviceWindowHours)))
              : 24;

            syncDeviceCounters(activeCount, maxDevices);

            const slotPct = maxDevices > 0 ? Math.min(100, Math.round((activeCount / maxDevices) * 1000) / 10) : 0;
            const isFull = maxDevices > 0 && activeCount >= maxDevices;
            const barTone = isFull ? 'warn' : slotPct >= 80 ? 'warn' : 'ok';

            const devicesListHtml = devices.length
              ? `
                <div style="display:flex;flex-direction:column;gap:10px;">
                  ${devices
                    .map((d) => {
                      const cm = getClientAppMeta(d);
                      const isActive = Boolean(d.active);
                      const devTitle = d.deviceName || cm.label || '未知设备';
                      const uaText = String(d.userAgent || '').trim();
                      return `
                        <div
                          class="bento-card"
                          style="padding:13px 15px;border-radius:18px;box-shadow:none;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;${
                            isActive
                              ? 'background:var(--ios-surface, var(--bg-card));border-color:var(--ios-outline-variant, var(--border));'
                              : 'background:var(--ios-surface-low, var(--bg-tonal));border-color:var(--ios-divider, var(--border-subtle));opacity:0.84;'
                          }"
                        >
                          <div style="display:flex;align-items:flex-start;gap:11px;min-width:0;flex:1;">
                            <div class="icon-tile sm tone-${cm.tone === 'accent' ? 'blue' : cm.tone}">
                              ${cm.icon}
                            </div>
                            <div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:4px;">
                              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                                <strong style="font-size:13.5px;color:var(--text-primary);word-break:break-word;">${esc(devTitle)}</strong>
                                ${badgeHtml(cm.label, cm.tone)}
                                ${badgeHtml(isActive ? '活跃' : '历史', isActive ? 'ok' : 'neutral')}
                              </div>
                              <div class="muted" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:11.5px;">
                                <span class="mono">IP ${esc(d.ip || '—')}</span>
                                <span>·</span>
                                <span>拉取 <strong class="mono">${Number(d.pullCount || 0)}</strong> 次</span>
                                <span>·</span>
                                <span title="最后活跃 ${esc(fmtDate(d.lastSeenAt))}">最后活跃 ${esc(fmtRelative(d.lastSeenAt))}</span>
                                ${d.firstSeenAt ? `<span>·</span><span title="首次登记 ${esc(fmtDate(d.firstSeenAt))}">首次 ${esc(fmtRelative(d.firstSeenAt))}</span>` : ''}
                              </div>
                              ${
                                uaText
                                  ? `<div class="mono muted truncate" style="font-size:10.5px;max-width:460px;" title="${esc(uaText)}">${esc(uaText)}</div>`
                                  : ''
                              }
                            </div>
                          </div>
                          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                            <button
                              type="button"
                              class="btn btn-danger btn-sm"
                              data-kick-device="${esc(d.id)}"
                              data-kick-name="${esc(devTitle)}"
                              title="踢出该设备并立即释放占用槽位"
                            >${ICONS.kick} 踢出下线</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              `
              : `
                <div class="bento-card" style="padding:10px;box-shadow:none;">
                  ${emptyStateHtml({
                    title: '暂无设备拉取记录',
                    desc: '当 Clash Verge、Mihomo 或 Shadowrocket 首次拉取该订阅链接后，将自动登记设备指纹、来源 IP 与客户端类型。',
                  })}
                </div>
              `;

            wrap.innerHTML = `
              <div style="display:flex;flex-direction:column;gap:14px;">
                <div class="tonal-panel" style="display:flex;flex-direction:column;gap:12px;border-radius:18px;background:var(--ios-surface-low, var(--bg-tonal));border:1px solid ${isFull ? 'var(--warn-border)' : 'var(--ios-divider, var(--border-subtle))'};padding:15px 16px;">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                    <div style="display:flex;flex-direction:column;gap:4px;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span style="font-size:12px;color:var(--text-muted);font-weight:500;">当前设备槽位</span>
                        ${
                          isFull
                            ? badgeHtml('槽位已满 · 新设备将被拦截', 'warn')
                            : maxDevices > 0
                              ? badgeHtml(`剩余 ${Math.max(0, maxDevices - activeCount)} 槽位`, 'ok')
                              : badgeHtml('不限设备数', 'neutral')
                        }
                      </div>
                      <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
                        <span class="mono ${isFull ? 'text-warn' : ''}" style="font-size:24px;font-weight:700;letter-spacing:-0.025em;line-height:1.15;">
                          ${esc(activeCount)}${maxDevices > 0 ? ` <span class="muted" style="font-size:14px;font-weight:500;">/ ${esc(maxDevices)} 台活跃</span>` : ` <span class="muted" style="font-size:13.5px;font-weight:500;">台活跃 · 不限上限</span>`}
                        </span>
                      </div>
                      <div class="muted" style="font-size:11.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span>判定窗口：<strong style="color:var(--text-secondary);">${esc(formatDeviceWindowLabel(deviceWindowHours))}</strong></span>
                        <span>·</span>
                        <span>共登记 <strong class="mono">${devices.length}</strong> 台设备</span>
                      </div>
                    </div>

                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-tonal btn-sm" id="btn-toggle-quick-limit">
                        ${quickLimitOpen ? '收起上限调整' : '调整上限'}
                      </button>
                      <button type="button" class="btn btn-danger btn-sm" id="btn-clear-all-devices" ${devices.length === 0 ? 'disabled' : ''}>
                        一键清空全部设备
                      </button>
                      <button type="button" class="btn btn-ghost btn-sm" id="btn-reload-devices" title="刷新设备列表">↻</button>
                    </div>
                  </div>

                  ${maxDevices > 0 ? renderProgressBar(slotPct, barTone, false) : ''}

                  <div id="quick-limit-editor" style="${quickLimitOpen ? '' : 'display:none;'}padding-top:10px;border-top:1px solid var(--border-subtle);">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;">
                        <input id="quick-max-devices-input" type="number" min="0" max="999" step="1" value="${esc(maxDevices)}" style="width:92px;height:32px;" />
                        ${renderDevicePresetChips(maxDevices, 'quick-limit', false)}
                      </div>
                      <button type="button" class="btn btn-primary btn-sm" id="btn-apply-quick-limit">应用上限</button>
                    </div>
                  </div>
                </div>

                ${devicesListHtml}
              </div>
            `;

            const quickInput = wrap.querySelector('#quick-max-devices-input');
            bindDevicePresetControl(wrap, quickInput, 'quick-limit');

            wrap.querySelector('#btn-toggle-quick-limit')?.addEventListener('click', () => {
              quickLimitOpen = !quickLimitOpen;
              const editor = wrap.querySelector('#quick-limit-editor');
              const toggleBtn = wrap.querySelector('#btn-toggle-quick-limit');
              if (editor) editor.style.display = quickLimitOpen ? '' : 'none';
              if (toggleBtn) toggleBtn.textContent = quickLimitOpen ? '收起上限调整' : '调整上限';
              if (quickLimitOpen) quickInput?.focus();
            });

            wrap.querySelector('#btn-apply-quick-limit')?.addEventListener('click', async () => {
              const btn = wrap.querySelector('#btn-apply-quick-limit');
              const parsed = Number(quickInput?.value || 0);
              const nextMax = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
              if (btn) {
                btn.disabled = true;
                btn.textContent = '保存中…';
              }
              try {
                await apiPatch(`/api/subscriptions/${encodeURIComponent(currentSub.id)}`, { maxDevices: nextMax });
                quickLimitOpen = false;
                yamlLoaded = false;
                toast(nextMax > 0 ? `已将允许设备上限调整为 ${nextMax} 台` : '已取消该订阅的设备数上限', 'ok');
                await loadDevicesPanel(false);
                fetchAll(true);
              } catch (err) {
                toast(err?.message || '更新设备上限失败', 'danger');
                if (btn) {
                  btn.disabled = false;
                  btn.textContent = '应用上限';
                }
              }
            });

            wrap.querySelector('#btn-reload-devices')?.addEventListener('click', () => loadDevicesPanel(true));

            wrap.querySelector('#btn-clear-all-devices')?.addEventListener('click', async () => {
              const ok = await confirmAction({
                title: `清空「${currentSub.name}」全部设备记录？`,
                message: `将移除当前已登记的 ${devices.length} 台设备并立即释放全部槽位，客户端下次拉取时将重新登记。`,
                confirmLabel: '确认清空',
                danger: true,
              });
              if (!ok) return;
              try {
                const clearRes = await apiPost(`/api/subscriptions/${encodeURIComponent(currentSub.id)}/devices/clear`, {});
                const removed = Number(clearRes?.removed ?? devices.length);
                yamlLoaded = false;
                toast(`已清空 ${removed} 台设备记录`, 'ok');
                await loadDevicesPanel(false);
                fetchAll(true);
              } catch (err) {
                toast(err?.message || '清空设备失败', 'danger');
              }
            });

            wrap.querySelectorAll('[data-kick-device]').forEach((kickBtn) => {
              kickBtn.addEventListener('click', async () => {
                const deviceId = kickBtn.getAttribute('data-kick-device');
                const devName = kickBtn.getAttribute('data-kick-name') || '该设备';
                if (!deviceId) return;
                kickBtn.disabled = true;
                kickBtn.textContent = '踢出中…';
                try {
                  await apiDelete(
                    `/api/subscriptions/${encodeURIComponent(currentSub.id)}/devices/${encodeURIComponent(deviceId)}`
                  );
                  yamlLoaded = false;
                  toast(`已将「${devName}」踢出下线`, 'ok');
                  await loadDevicesPanel(false);
                  fetchAll(true);
                } catch (err) {
                  toast(err?.message || '踢出设备失败', 'danger');
                  kickBtn.disabled = false;
                  kickBtn.innerHTML = `${ICONS.kick} 踢出下线`;
                }
              });
            });
          } catch (err) {
            wrap.innerHTML = emptyStateHtml({
              title: '加载在线设备列表失败',
              desc: err?.message || '请检查后端服务状态后重试',
              actionHtml: '<button type="button" class="btn btn-primary btn-sm" id="btn-retry-devices">重新加载</button>',
            });
            wrap.querySelector('#btn-retry-devices')?.addEventListener('click', () => loadDevicesPanel(true));
          }
        }

        async function loadYamlPreview() {
          const wrap = drawerEl.querySelector('#sub-yaml-container');
          if (!wrap) return;
          wrap.innerHTML = skeletonCardsHtml(2, 'list');
          try {
            const res = await apiGet(`/api/subscriptions/${encodeURIComponent(currentSub.id)}/yaml`);
            yamlLoaded = true;
            const rawHeaders = res?.headers || {};
            const yamlText = res?.yaml || '';
            const blocked = Boolean(res?.blocked);
            const reason = res?.reason || '';

            const mergedHeaders = { ...rawHeaders };
            const lowerKeys = new Set(Object.keys(mergedHeaders).map((k) => k.toLowerCase()));
            const curMax = subMaxDevices(currentSub);
            const curActive = subActiveDeviceCount(currentSub);
            if (!lowerKeys.has('x-device-limit')) {
              mergedHeaders['X-Device-Limit'] = curMax > 0 ? String(curMax) : 'unlimited';
            }
            if (!lowerKeys.has('x-active-devices')) {
              mergedHeaders['X-Active-Devices'] = String(curActive);
            }

            const headerEntries = Object.entries(mergedHeaders);
            wrap.innerHTML = `
              ${
                blocked
                  ? `<div style="padding:11px 14px;border-radius:14px;margin-bottom:12px;background:var(--danger-dim);border:1px solid var(--danger-border);color:var(--danger-text);font-size:12.5px;display:flex;align-items:flex-start;gap:7px;">
                      <span style="margin-top:2px;">${VS_SVG_ALERT}</span>
                      <span>当前订阅处于拦截状态：<strong>${esc(reason || '已超额或已停用')}</strong>（客户端拉取将按全局策略返回 403 或提示占位配置）</span>
                    </div>`
                  : ''
              }

              <div style="margin-bottom:14px;">
                <div class="code-block-header">
                  <span>HTTP RESPONSE HEADERS (Subscription-Userinfo · Device Gate)</span>
                  <span>200 OK</span>
                </div>
                <div class="code-block" style="white-space:pre-wrap;">${
                  headerEntries.length
                    ? headerEntries
                        .map(([k, v]) => `<span class="text-accent">${esc(k)}:</span> ${esc(String(v))}`)
                        .join('\n')
                    : '<span class="muted">无附加响应头</span>'
                }</div>
              </div>

              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                <button type="button" class="btn btn-primary btn-sm" id="btn-copy-yaml">复制完整 YAML</button>
                <button type="button" class="btn btn-tonal btn-sm" id="btn-download-yaml">下载 .yaml 文件</button>
                <a class="btn btn-tonal btn-sm" href="${esc(safeUrl(clashUri, { allowClash: true }) || '#')}">${VS_SVG_ZAP}<span>Clash Verge 一键导入</span></a>
                <button type="button" class="btn btn-ghost btn-sm" id="btn-reload-yaml">↻ 刷新预览</button>
              </div>

              <div class="code-block-header">
                <span>CLASH VERGE AUTHORITATIVE YAML</span>
                <span>${yamlText.split(/\r?\n/).length} LINES</span>
              </div>
              <pre class="code-block" style="max-height:460px;overflow:auto;">${highlightYaml(yamlText)}</pre>
            `;

            wrap.querySelector('#btn-copy-yaml')?.addEventListener('click', () => copyText(yamlText, 'YAML 内容已复制'));
            wrap.querySelector('#btn-download-yaml')?.addEventListener('click', () => {
              const safeName = String(currentSub.name || 'clash-verge').replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
              downloadTextFile(`${safeName}.yaml`, yamlText);
              toast('已触发 YAML 文件下载', 'ok');
            });
            wrap.querySelector('#btn-reload-yaml')?.addEventListener('click', loadYamlPreview);
          } catch (err) {
            wrap.innerHTML = emptyStateHtml({
              title: '获取 YAML 预览失败',
              desc: err?.message || '请检查后端服务状态',
            });
          }
        }

        drawerEl.querySelectorAll('[data-sub-dtab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = btn.getAttribute('data-sub-dtab');
            drawerEl.querySelectorAll('[data-sub-dtab]').forEach((b) => b.classList.toggle('active', b === btn));
            drawerEl.querySelector('#sub-dtab-config').style.display = target === 'config' ? '' : 'none';
            drawerEl.querySelector('#sub-dtab-devices').style.display = target === 'devices' ? '' : 'none';
            drawerEl.querySelector('#sub-dtab-yaml').style.display = target === 'yaml' ? '' : 'none';
            bindSegmentedIndicators(drawerEl);
            if (target === 'devices' && !devicesLoaded) loadDevicesPanel(true);
            if (target === 'yaml' && !yamlLoaded) loadYamlPreview();
          });
        });

        if (activeTabInit === 'devices') loadDevicesPanel(true);
        if (activeTabInit === 'yaml') loadYamlPreview();

        drawerEl.querySelector('#btn-drawer-copy-sub')?.addEventListener('click', () => {
          copyText(subUrl, '订阅链接已复制');
        });

        drawerEl.querySelector('#edit-sub-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const fd = new FormData(form);
          const nextQuotaGb = Number(fd.get('quotaGb') || quotaGb);
          const rawMaxDevices = Number(fd.get('maxDevices') || 0);
          const nextMaxDevices = Number.isFinite(rawMaxDevices) && rawMaxDevices > 0 ? Math.floor(rawMaxDevices) : 0;
          const expireRaw = String(fd.get('expireAt') || '').trim();
          const nodeIds = Array.from(form.querySelectorAll('input[name="nodeIds"]:checked')).map((c) => c.value);
          const btn = drawerEl.querySelector('#btn-save-sub-cfg');
          if (btn) {
            btn.disabled = true;
            btn.textContent = '保存中…';
          }
          try {
            const res = await apiPatch(`/api/subscriptions/${encodeURIComponent(currentSub.id)}`, {
              name: String(fd.get('name') || '').trim(),
              email: String(fd.get('email') || '').trim(),
              quotaBytes: Math.round(nextQuotaGb * GB),
              quotaGb: nextQuotaGb,
              maxDevices: nextMaxDevices,
              expireAt: expireRaw ? new Date(`${expireRaw}T23:59:59.000Z`).toISOString() : null,
              ruleTemplate: String(fd.get('ruleTemplate') || 'standard'),
              nodeIds,
              notes: String(fd.get('notes') || '').trim(),
            });
            toast('订阅配额、设备上限与节点配置已保存', 'ok');
            yamlLoaded = false;
            devicesLoaded = false;
            await fetchAll(true);
            if (res?.subscription) {
              closeDrawer(true);
              openSubDetailDrawer(res.subscription, 'config');
            }
          } catch (err) {
            toast(err?.message || '保存订阅配置失败', 'danger');
            if (btn) {
              btn.disabled = false;
              btn.textContent = '保存配额与节点配置';
            }
          }
        });

        drawerEl.querySelector('#btn-sub-toggle-pause')?.addEventListener('click', async () => {
          const nextStatus = effStatus === 'paused' ? 'active' : 'paused';
          try {
            const res = await apiPatch(`/api/subscriptions/${encodeURIComponent(currentSub.id)}`, { status: nextStatus });
            toast(nextStatus === 'paused' ? '订阅已暂停' : '订阅已恢复启用', 'ok');
            await fetchAll(true);
            closeDrawer(true);
            if (res?.subscription) openSubDetailDrawer(res.subscription, 'config');
          } catch (err) {
            toast(err?.message || '状态更新失败', 'danger');
          }
        });

        drawerEl.querySelector('#btn-sub-reset-drawer')?.addEventListener('click', async () => {
          const ok = await confirmAction({
            title: `重置订阅「${currentSub.name}」流量？`,
            message: '已用上下行流量将清零并恢复正常状态。',
            confirmLabel: '确认重置',
          });
          if (!ok) return;
          try {
            const res = await apiPost(`/api/subscriptions/${encodeURIComponent(currentSub.id)}/reset`, {});
            toast('已重置订阅流量', 'ok');
            await fetchAll(true);
            closeDrawer(true);
            if (res?.subscription) openSubDetailDrawer(res.subscription, 'config');
          } catch (err) {
            toast(err?.message || '重置失败', 'danger');
          }
        });

        drawerEl.querySelector('#btn-sub-rotate-token')?.addEventListener('click', async () => {
          const ok = await confirmAction({
            title: '轮换订阅 Token？',
            message: '轮换后旧的 /sub/:token 与 /share/:token 链接将立即失效，客户端需要重新导入新链接。',
            confirmLabel: '确认轮换',
            danger: true,
          });
          if (!ok) return;
          try {
            const res = await apiPost(`/api/subscriptions/${encodeURIComponent(currentSub.id)}/rotate-token`, {});
            toast('已轮换订阅 Token，请复制新链接', 'ok');
            await fetchAll(true);
            closeDrawer(true);
            if (res?.subscription) openSubDetailDrawer(res.subscription, 'config');
          } catch (err) {
            toast(err?.message || '轮换 Token 失败', 'danger');
          }
        });

        drawerEl.querySelector('#btn-sub-delete-drawer')?.addEventListener('click', async () => {
          const ok = await confirmAction({
            title: `删除订阅「${currentSub.name}」？`,
            message: '删除后该订阅链接立即失效且无法恢复。',
            confirmLabel: '永久删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await apiDelete(`/api/subscriptions/${encodeURIComponent(currentSub.id)}`);
            toast(`已删除订阅「${currentSub.name}」`, 'ok');
            closeDrawer(false);
            await fetchAll(true);
          } catch (err) {
            toast(err?.message || '删除订阅失败', 'danger');
          }
        });
      },
    });
  }

  function sanitizeSubSettingsPayload(draft) {
    const parsedInterval = Number(draft.profileUpdateInterval);
    const profileUpdateInterval =
      Number.isFinite(parsedInterval) && parsedInterval >= 1
        ? Math.min(168, Math.round(parsedInterval))
        : 12;

    const parsedProbe = Number(draft.probeIntervalMin);
    const probeIntervalMin =
      Number.isFinite(parsedProbe) && parsedProbe >= 1
        ? Math.min(1440, Math.round(parsedProbe))
        : 15;

    const parsedDeviceWindow =
      draft.deviceWindowHours === '' || draft.deviceWindowHours === undefined
        ? 24
        : Number(draft.deviceWindowHours);
    const deviceWindowHours =
      Number.isFinite(parsedDeviceWindow) && parsedDeviceWindow >= 0
        ? Math.min(720, Math.floor(parsedDeviceWindow))
        : 24;

    const payload = {
      baseUrl: String(draft.baseUrl || '').trim().replace(/\/+$/, ''),
      profileUpdateInterval,
      deviceWindowHours,
      sendUserInfoHeader: Boolean(draft.sendUserInfoHeader),
      autoCircuitBreak: Boolean(draft.autoCircuitBreak),
      blockedSubBehavior: draft.blockedSubBehavior === 'notice' ? 'notice' : 'reject',
      probeIntervalMin,
    };

    if (
      draft.defaultRuleTemplate &&
      state.ruleTemplates.some((item) => item.id === draft.defaultRuleTemplate)
    ) {
      payload.defaultRuleTemplate = String(draft.defaultRuleTemplate);
    }

    return payload;
  }

  function openSubSettingsDrawer() {
    let drawerAlive = true;
    let savingSettings = false;
    let testingWebhook = false;
    let webhookDocOpen = false;
    let webhookSecretRevealed = false;
    let webhookSecretDraft = '';
    let webhookStatusInfo = null; // { tone: 'ok' | 'warn' | 'danger' | 'neutral', text: string }

    let draft = {
      baseUrl: '',
      profileUpdateInterval: 12,
      deviceWindowHours: 24,
      sendUserInfoHeader: true,
      autoCircuitBreak: true,
      blockedSubBehavior: 'reject',
      probeIntervalMin: 15,
      defaultRuleTemplate: state.defaultTemplateId || 'standard',
    };

    const resolveEffectiveBase = (rawBase) => {
      const cleaned = safeUrl(String(rawBase || '').trim());
      return (cleaned || window.location.origin).replace(/\/+$/, '');
    };

    const buildWebhookCurlText = (base, secretForCopy) => {
      const sec = String(secretForCopy || '').trim() || '<YOUR_WEBHOOK_SECRET>';
      return `curl -sS -X POST "${base}/api/webhook/usage" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Webhook-Secret: ${sec}" \\\n  -d '{\n    "email": "user@example.com",\n    "uploadBytes": 104857600,\n    "downloadBytes": 524288000\n  }'`;
    };

    const loadingHtml = `
      <div class="vs-mac-drawer">
        ${skeletonCardsHtml(3, 'list')}
      </div>
    `;

    openDrawer({
      title: '订阅与探针设置',
      subtitle: '分发策略、超额熔断、后台巡检与流量 Webhook',
      width: 560,
      contentHtml: loadingHtml,
      onMount(drawerEl) {
        function renderDrawerForm() {
          if (!drawerAlive) return;
          const effBase = resolveEffectiveBase(draft.baseUrl);
          const webhookEndpoint = `${effBase}/api/webhook/usage`;
          const maskedCurlPreview = buildWebhookCurlText(effBase, maskSecretPreview(webhookSecretDraft));
          const hasTemplates = Array.isArray(state.ruleTemplates) && state.ruleTemplates.length > 0;

          drawerEl.innerHTML = `
            <form id="vs-sub-settings-form" class="vs-mac-drawer" novalidate>
              <!-- 卡片 1 · 订阅分发 -->
              <section class="vs-mac-section">
                <h3 class="vs-mac-section-title">订阅分发</h3>
                <div class="vs-mac-card">
                  <div class="vs-mac-row vs-mac-row-stack">
                    <div class="vs-mac-row-info codex-settings-row-info">
                      <label class="codex-settings-row-title" for="vsCfgBaseUrl">
                        <span>订阅基准地址 (Base URL)</span>
                        ${badgeHtml('支持脱敏分享页', 'neutral')}
                      </label>
                      <div class="codex-settings-row-desc">
                        留空时自动跟随当前访问域名生成 <code class="mono">/sub/:token</code> 与公开脱敏状态页 <code class="mono">/share/:token</code>
                      </div>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:6px;">
                      <input
                        class="codex-input mono"
                        style="width:100%;"
                        id="vsCfgBaseUrl"
                        type="url"
                        autocomplete="off"
                        placeholder="https://hub.example.com（留空跟随当前访问域名）"
                        value="${esc(draft.baseUrl)}"
                      />
                      <div class="muted mono" id="vsCfgBasePreview" style="font-size:11px;word-break:break-all;">
                        当前生效基址：${esc(effBase)}
                      </div>
                    </div>
                  </div>

                  <div class="vs-mac-row">
                    <div class="codex-settings-row-info">
                      <label class="codex-settings-row-title" for="vsCfgProfileInterval">客户端刷新间隔</label>
                      <div class="codex-settings-row-desc">向 Clash Verge / Mihomo 下发 Profile-Update-Interval 周期（1~168 小时）</div>
                    </div>
                    <div class="codex-settings-row-ctrl">
                      <div class="codex-num-group">
                        <input
                          class="codex-input codex-input-num"
                          id="vsCfgProfileInterval"
                          type="number"
                          min="1"
                          max="168"
                          step="1"
                          value="${esc(draft.profileUpdateInterval)}"
                        />
                        <span class="codex-unit">小时</span>
                      </div>
                    </div>
                  </div>

                  <div class="vs-mac-row">
                    <div class="codex-settings-row-info">
                      <div class="codex-settings-row-title">下发 Subscription-Userinfo 头</div>
                      <div class="codex-settings-row-desc">让 Clash Verge / Shadowrocket 实时展示剩余流量与到期日</div>
                    </div>
                    <div class="codex-settings-row-ctrl">
                      ${vsIosSwitchHtml('vsCfgSendUserInfo', draft.sendUserInfoHeader)}
                    </div>
                  </div>

                  ${
                    hasTemplates
                      ? `
                    <div class="vs-mac-row">
                      <div class="codex-settings-row-info">
                        <label class="codex-settings-row-title" for="vsCfgDefaultTemplate">新订阅默认分流模板</label>
                        <div class="codex-settings-row-desc">新建订阅时默认预选的权威 Clash 分流规则模板</div>
                      </div>
                      <div class="codex-settings-row-ctrl">
                        <select class="codex-select" id="vsCfgDefaultTemplate" style="min-width:176px;">
                          ${state.ruleTemplates
                            .map(
                              (tpl) =>
                                `<option value="${esc(tpl.id)}" ${tpl.id === draft.defaultRuleTemplate ? 'selected' : ''}>${esc(tpl.name)}</option>`
                            )
                            .join('')}
                        </select>
                      </div>
                    </div>
                  `
                      : ''
                  }
                </div>
              </section>

              <!-- 卡片 2 · 超额与熔断保护 -->
              <section class="vs-mac-section">
                <h3 class="vs-mac-section-title">超额与熔断保护</h3>
                <div class="vs-mac-card">
                  <div class="vs-mac-row">
                    <div class="codex-settings-row-info">
                      <div class="codex-settings-row-title">启用超额自动熔断保护</div>
                      <div class="codex-settings-row-desc">Webhook 或记账达到订阅 100% 配额阈值时自动切换为 exhausted</div>
                    </div>
                    <div class="codex-settings-row-ctrl">
                      ${vsIosSwitchHtml('vsCfgAutoBreak', draft.autoCircuitBreak)}
                    </div>
                  </div>

                  <div class="vs-mac-row">
                    <div class="codex-settings-row-info">
                      <label class="codex-settings-row-title" for="vsCfgBlockedBehavior">超额 / 停用订阅策略</label>
                      <div class="codex-settings-row-desc">订阅被熔断、停用、过期或并发设备超限时拉取接口的返回行为</div>
                    </div>
                    <div class="codex-settings-row-ctrl">
                      <select class="codex-select" id="vsCfgBlockedBehavior">
                        <option value="reject" ${draft.blockedSubBehavior !== 'notice' ? 'selected' : ''}>返回 HTTP 403 拒绝拉取</option>
                        <option value="notice" ${draft.blockedSubBehavior === 'notice' ? 'selected' : ''}>返回熔断提示占位 YAML</option>
                      </select>
                    </div>
                  </div>

                  <div class="vs-mac-row">
                    <div class="codex-settings-row-info">
                      <label class="codex-settings-row-title" for="vsCfgDeviceWindowHours">设备活跃窗口</label>
                      <div class="codex-settings-row-desc">统计并发活跃设备槽位的时间窗口（0~720 小时，0 表示持久绑定）</div>
                    </div>
                    <div class="codex-settings-row-ctrl">
                      <div class="codex-num-group">
                        <input
                          class="codex-input codex-input-num"
                          id="vsCfgDeviceWindowHours"
                          type="number"
                          min="0"
                          max="720"
                          step="1"
                          value="${esc(draft.deviceWindowHours)}"
                        />
                        <span class="codex-unit">小时</span>
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              <!-- 卡片 3 · 巡检与流量 Webhook -->
              <section class="vs-mac-section">
                <h3 class="vs-mac-section-title">巡检与流量 Webhook</h3>
                <div class="vs-mac-card">
                  <div class="vs-mac-row">
                    <div class="codex-settings-row-info">
                      <label class="codex-settings-row-title" for="vsCfgProbeInterval">后台探针巡检周期</label>
                      <div class="codex-settings-row-desc">定期探测已启用 VPS 节点连通性与延迟的时间间隔（1~1440 分钟）</div>
                    </div>
                    <div class="codex-settings-row-ctrl">
                      <div class="codex-num-group">
                        <input
                          class="codex-input codex-input-num"
                          id="vsCfgProbeInterval"
                          type="number"
                          min="1"
                          max="1440"
                          step="1"
                          value="${esc(draft.probeIntervalMin)}"
                        />
                        <span class="codex-unit">分钟</span>
                      </div>
                    </div>
                  </div>

                  <div class="vs-mac-row vs-mac-row-stack">
                    <div class="vs-mac-row-head">
                      <div class="codex-settings-row-info">
                        <div class="codex-settings-row-title">
                          <span>Webhook 流量上报接口</span>
                          ${badgeHtml('POST /api/webhook/usage', 'accent')}
                        </div>
                        <div class="codex-settings-row-desc">节点采集脚本定时上报增量字节并联动超额自动熔断</div>
                      </div>
                      <button type="button" class="btn btn-ghost btn-sm" id="btnCopyWebhookEndpoint" style="display:inline-flex;align-items:center;gap:5px;">
                        ${ICONS.copy}<span>复制地址</span>
                      </button>
                    </div>
                    <input
                      class="codex-input mono"
                      id="vsWebhookEndpointDisplay"
                      type="text"
                      readonly
                      style="width:100%;color:var(--text-secondary);cursor:default;"
                      value="${esc(webhookEndpoint)}"
                    />
                  </div>

                  <div class="vs-mac-row vs-mac-row-stack">
                    <div class="vs-mac-row-head">
                      <div class="codex-settings-row-info">
                        <label class="codex-settings-row-title" for="vsWebhookSecretInput">
                          <span>鉴权密钥请求头</span>
                          <code class="mono" style="font-size:11.5px;color:var(--accent-text);">X-Webhook-Secret</code>
                        </label>
                        <div class="codex-settings-row-desc">
                          服务端密钥由环境变量 <code class="mono">WEBHOOK_SECRET</code> 管控；在此填入可执行无副作用连通探测或复制 cURL
                        </div>
                      </div>
                    </div>

                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <div class="vs-mac-secret-wrap">
                        <input
                          id="vsWebhookSecretInput"
                          type="text"
                          inputmode="text"
                          autocomplete="off"
                          autocapitalize="off"
                          autocorrect="off"
                          spellcheck="false"
                          data-lpignore="true"
                          data-1p-ignore="true"
                          class="codex-input mono vs-mac-secret-input ${webhookSecretRevealed ? 'is-revealed' : 'is-masked'}"
                          placeholder="输入 X-Webhook-Secret 用于校验连通或生成 cURL"
                          value="${esc(webhookSecretDraft)}"
                        />
                        <button
                          type="button"
                          class="vs-mac-secret-eye"
                          id="btnToggleWebhookSecret"
                          title="${webhookSecretRevealed ? '隐藏密钥' : '显示密钥'}"
                          aria-label="${webhookSecretRevealed ? '隐藏密钥' : '显示密钥'}"
                        >${webhookSecretRevealed ? VS_SVG_EYE_OFF : VS_SVG_EYE}</button>
                      </div>
                      <button type="button" class="btn btn-tonal btn-sm" id="btnTestWebhook" ${testingWebhook ? 'disabled' : ''}>
                        ${testingWebhook ? '校验中…' : '连通测试'}
                      </button>
                    </div>

                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <div id="vsWebhookStatusHost" style="min-height:22px;display:flex;align-items:center;">
                        ${webhookStatusInfo ? badgeHtml(webhookStatusInfo.text, webhookStatusInfo.tone) : '<span class="muted" style="font-size:11.5px;">未存储明文 · 空探针测试不会产生流量记账</span>'}
                      </div>
                      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="btn btn-ghost btn-sm" id="btnCopyWebhookCurl">复制 cURL</button>
                        <button type="button" class="btn btn-tonal btn-sm" id="btnToggleWebhookDoc">${webhookDocOpen ? '收起文档' : '接口文档'}</button>
                      </div>
                    </div>
                  </div>

                  ${
                    webhookDocOpen
                      ? `
                    <div class="vs-mac-disclosure">
                      <div class="codex-disclosure-meta">
                        <span>鉴权请求头：</span><code class="mono" id="vsWebhookHeaderPreview">X-Webhook-Secret: ${esc(maskSecretPreview(webhookSecretDraft))}</code>
                      </div>
                      <div class="muted" style="font-size:11.5px;line-height:1.55;">
                        增量上报字段：<code class="mono">email</code> / <code class="mono">subscriptionId</code> / <code class="mono">nodeId</code>（匹配对象）、<code class="mono">uploadBytes</code>（增量上传字节）、<code class="mono">downloadBytes</code>（增量下载字节）；累计快照接口为 <code class="mono">POST /api/webhook/usage-snapshot</code>。
                      </div>
                      <pre class="code-block codex-code-block" id="vsWebhookCurlPreview">${esc(maskedCurlPreview)}</pre>
                    </div>
                  `
                      : ''
                  }
                </div>
              </section>

              <div class="drawer-foot" style="margin:4px -20px -18px;">
                <button type="button" class="btn btn-tonal" id="btnCancelSubSettings">取消</button>
                <button type="submit" class="btn btn-primary" id="btnSaveSubSettings" ${savingSettings ? 'disabled' : ''}>
                  ${savingSettings ? '保存中…' : '保存设置'}
                </button>
              </div>
            </form>
          `;

          bindDrawerEvents();
        }

        function bindDrawerEvents() {
          const form = drawerEl.querySelector('#vs-sub-settings-form');
          const baseInput = drawerEl.querySelector('#vsCfgBaseUrl');
          const basePreview = drawerEl.querySelector('#vsCfgBasePreview');
          const endpointInput = drawerEl.querySelector('#vsWebhookEndpointDisplay');
          const curlPreview = drawerEl.querySelector('#vsWebhookCurlPreview');
          const headerPreview = drawerEl.querySelector('#vsWebhookHeaderPreview');
          const intervalInput = drawerEl.querySelector('#vsCfgProfileInterval');
          const sendUserInfoInput = drawerEl.querySelector('#vsCfgSendUserInfo');
          const tplSelect = drawerEl.querySelector('#vsCfgDefaultTemplate');
          const autoBreakInput = drawerEl.querySelector('#vsCfgAutoBreak');
          const blockedSelect = drawerEl.querySelector('#vsCfgBlockedBehavior');
          const devWindowInput = drawerEl.querySelector('#vsCfgDeviceWindowHours');
          const probeInput = drawerEl.querySelector('#vsCfgProbeInterval');
          const secretInput = drawerEl.querySelector('#vsWebhookSecretInput');
          const secretEyeBtn = drawerEl.querySelector('#btnToggleWebhookSecret');

          const syncDerivedUrls = () => {
            const effBase = resolveEffectiveBase(draft.baseUrl);
            if (basePreview) basePreview.textContent = `当前生效基址：${effBase}`;
            if (endpointInput) endpointInput.value = `${effBase}/api/webhook/usage`;
            if (curlPreview) {
              curlPreview.textContent = buildWebhookCurlText(effBase, maskSecretPreview(webhookSecretDraft));
            }
          };

          baseInput?.addEventListener('input', () => {
            draft.baseUrl = baseInput.value;
            syncDerivedUrls();
          });
          intervalInput?.addEventListener('input', () => {
            draft.profileUpdateInterval = intervalInput.value;
          });
          sendUserInfoInput?.addEventListener('change', () => {
            draft.sendUserInfoHeader = Boolean(sendUserInfoInput.checked);
          });
          tplSelect?.addEventListener('change', () => {
            draft.defaultRuleTemplate = tplSelect.value;
          });
          autoBreakInput?.addEventListener('change', () => {
            draft.autoCircuitBreak = Boolean(autoBreakInput.checked);
          });
          blockedSelect?.addEventListener('change', () => {
            draft.blockedSubBehavior = blockedSelect.value;
          });
          devWindowInput?.addEventListener('input', () => {
            draft.deviceWindowHours = devWindowInput.value;
          });
          probeInput?.addEventListener('input', () => {
            draft.probeIntervalMin = probeInput.value;
          });

          secretInput?.addEventListener('input', () => {
            webhookSecretDraft = secretInput.value;
            const masked = maskSecretPreview(webhookSecretDraft);
            if (headerPreview) {
              headerPreview.textContent = `X-Webhook-Secret: ${masked}`;
            }
            if (curlPreview) {
              const effBase = resolveEffectiveBase(draft.baseUrl);
              curlPreview.textContent = buildWebhookCurlText(effBase, masked);
            }
          });

          secretEyeBtn?.addEventListener('click', () => {
            webhookSecretRevealed = !webhookSecretRevealed;
            if (secretInput) {
              secretInput.classList.toggle('is-revealed', webhookSecretRevealed);
              secretInput.classList.toggle('is-masked', !webhookSecretRevealed);
            }
            const label = webhookSecretRevealed ? '隐藏密钥' : '显示密钥';
            secretEyeBtn.title = label;
            secretEyeBtn.setAttribute('aria-label', label);
            secretEyeBtn.innerHTML = webhookSecretRevealed ? VS_SVG_EYE_OFF : VS_SVG_EYE;
          });

          drawerEl.querySelector('#btnCopyWebhookEndpoint')?.addEventListener('click', () => {
            const effBase = resolveEffectiveBase(draft.baseUrl);
            copyText(`${effBase}/api/webhook/usage`, 'Webhook 上报地址已复制');
          });

          drawerEl.querySelector('#btnCopyWebhookCurl')?.addEventListener('click', () => {
            const effBase = resolveEffectiveBase(draft.baseUrl);
            const curlText = buildWebhookCurlText(effBase, webhookSecretDraft);
            copyText(
              curlText,
              webhookSecretDraft.trim() ? '已复制包含密钥的 Webhook cURL 命令' : 'Webhook cURL 示例已复制'
            );
          });

          drawerEl.querySelector('#btnToggleWebhookDoc')?.addEventListener('click', () => {
            webhookDocOpen = !webhookDocOpen;
            renderDrawerForm();
          });

          drawerEl.querySelector('#btnTestWebhook')?.addEventListener('click', async () => {
            if (testingWebhook) return;
            const trimmedSecret = String(webhookSecretDraft || '').trim();
            if (!trimmedSecret) {
              webhookStatusInfo = { tone: 'warn', text: '请先输入待校验的 X-Webhook-Secret' };
              renderDrawerForm();
              drawerEl.querySelector('#vsWebhookSecretInput')?.focus();
              toast('请先填写 X-Webhook-Secret 再执行连通测试', 'warn');
              return;
            }
            testingWebhook = true;
            renderDrawerForm();
            try {
              // Use raw fetch so HTTP 401 from X-Webhook-Secret check never broadcasts global session expiry
              const res = await fetch('/api/webhook/usage', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                  Accept: 'application/json',
                  'Content-Type': 'application/json',
                  'X-Webhook-Secret': trimmedSecret,
                },
                body: JSON.stringify({}),
              });
              if (res.status === 404 || res.status === 200) {
                webhookStatusInfo = { tone: 'ok', text: '鉴权通过 · Webhook 接口就绪' };
                toast('Webhook 接口连通且 X-Webhook-Secret 校验通过', 'ok');
              } else if (res.status === 401) {
                webhookStatusInfo = { tone: 'danger', text: '401 鉴权未通过 · 密钥不匹配或服务端未配置' };
                toast('鉴权未通过：密钥不匹配或服务端未设置 WEBHOOK_SECRET', 'warn');
              } else {
                webhookStatusInfo = { tone: 'warn', text: `接口返回 HTTP ${res.status}` };
                toast(`Webhook 探测返回状态码 ${res.status}`, 'warn');
              }
            } catch (err) {
              webhookStatusInfo = { tone: 'danger', text: '网络请求异常 · 无法连接接口' };
              toast(err?.message || 'Webhook 连通测试失败', 'danger');
            } finally {
              testingWebhook = false;
              if (drawerAlive) renderDrawerForm();
            }
          });

          drawerEl.querySelector('#btnCancelSubSettings')?.addEventListener('click', () => {
            drawerAlive = false;
            closeDrawer(false);
          });

          form?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (savingSettings) return;

            const rawBase = String(draft.baseUrl || '').trim();
            if (rawBase && !safeUrl(rawBase)) {
              toast('订阅基准地址须为有效的 http:// 或 https:// 地址，或留空跟随当前域名', 'warn');
              baseInput?.focus();
              return;
            }

            savingSettings = true;
            const saveBtn = drawerEl.querySelector('#btnSaveSubSettings');
            if (saveBtn) {
              saveBtn.disabled = true;
              saveBtn.textContent = '保存中…';
            }

            try {
              const payload = sanitizeSubSettingsPayload(draft);
              const res = await apiPatch('/api/settings', payload);
              if (res?.settings) {
                if (res.settings.defaultRuleTemplate) {
                  state.defaultTemplateId = res.settings.defaultRuleTemplate;
                }
              } else if (payload.defaultRuleTemplate) {
                state.defaultTemplateId = payload.defaultRuleTemplate;
              }
              await ctx?.refreshAuth?.();
              if (!destroyed && shellMounted) {
                renderKpis();
                renderStage();
              }
              toast('订阅与探针设置已保存并生效', 'ok');
              drawerAlive = false;
              closeDrawer(false);
            } catch (err) {
              toast(err?.message || '保存订阅与探针设置失败', 'danger');
              savingSettings = false;
              if (drawerAlive && saveBtn) {
                saveBtn.disabled = false;
                saveBtn.textContent = '保存设置';
              }
            }
          });
        }

        async function loadDrawerSettings() {
          try {
            const res = await apiGet('/api/settings');
            if (!drawerAlive || destroyed) return;
            const s = res?.settings || {};
            draft = {
              baseUrl: s.baseUrl || '',
              profileUpdateInterval: s.profileUpdateInterval ?? 12,
              deviceWindowHours: s.deviceWindowHours ?? 24,
              sendUserInfoHeader: s.sendUserInfoHeader !== false,
              autoCircuitBreak: s.autoCircuitBreak !== false,
              blockedSubBehavior: s.blockedSubBehavior === 'notice' ? 'notice' : 'reject',
              probeIntervalMin: s.probeIntervalMin ?? 15,
              defaultRuleTemplate: s.defaultRuleTemplate || state.defaultTemplateId || 'standard',
            };
            renderDrawerForm();
          } catch (err) {
            if (!drawerAlive || destroyed) return;
            drawerEl.innerHTML = emptyStateHtml({
              title: '加载订阅与探针设置失败',
              desc: err?.message || '无法读取 /api/settings，请稍后重试',
              actionHtml: '<button type="button" class="btn btn-primary btn-sm" id="btnRetrySubSettings">重新加载</button>',
            });
            drawerEl.querySelector('#btnRetrySubSettings')?.addEventListener('click', () => {
              drawerEl.innerHTML = loadingHtml;
              loadDrawerSettings();
            });
          }
        }

        loadDrawerSettings();
      },
    });
  }

  await fetchAll(false);
  if (!destroyed && (ctx?.sub === 'settings' || ctx?.openSettings === true)) {
    openSubSettingsDrawer();
  }

  return () => {
    destroyed = true;
    clearTimeout(nodeSearchTimer);
    clearTimeout(subSearchTimer);
    if (typeof segCleanup === 'function') segCleanup();
    window.removeEventListener('homenet:theme-change', onThemeChange);
  };
}
