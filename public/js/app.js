/**
 * HomeNet Hub — Apple Liquid Glass Shell, Router,
 * Global Topbar Segmented Switcher (💬 Chat | 🖥 Work),
 * Single-Layer Chat Channel Sidebar, Forest Xiaohei Assistant Drawer (Ctrl+J),
 * Theme Manager, Spotlight & View Lifecycle
 */

import { installUnifiedSelects } from './unified-select.js';
import { initMotionSystem, prefersReducedMotion } from './motion.js';
import { initGlobalFeishuMdAutoEnhance } from './feishu-md-editor.js';
import { mountFeishuChatComposerOnTextarea } from './components/feishu-chat-composer.js';
import { apiDelete, apiGet, apiPost } from './api.js';
import {
  store,
  ASSISTANT_ROOM_ID,
  AI_SPACE_VIEWS,
  normalizeViewName,
  buildSpaceStateForView,
  isSettingsHash,
  isAssistantRoom,
  isDmRoom,
  isSubagentRoom,
  isSpawnedChannel,
  safeSetStorage,
  refreshAuth,
  refreshOverview,
} from './state.js';
import { extractNextParam, parseNextTarget } from './hub-linkage.js';
import {
  esc,
  safeUrl,
  fmtRelative,
  toast,
  openModal,
  closeDrawer,
  closeModal,
  hideRichTooltip,
  renderViewLoadingStageHtml,
} from './components.js';
import { renderAuthView } from './views/auth.js';
import {
  renderRoleAvatar,
  bindAvatarImageFallback,
  renderMarkdownLite,
  shortModelName,
  fmtClock,
  fmtElapsed,
  normalizeRoomContract,
  normalizeRoomsList,
  patchChannelRoom,
  renderSpawnedChannelCardHtml,
  renderPanelCardsHtml,
  extractLegacyPanelSnapshot,
} from './views/agent-chat.js';
import { renderGenUiBlocksHtml, bindGenUiInteractions } from './gen-ui.js';

AI_SPACE_VIEWS.add('agent-vault');

/* ============================================================================
 * Microkernel Plugin Bootstrap State & Zero-Core-Edit Dynamic View Resolution
 * ============================================================================ */
let pluginsBootstrap = null;

const BUILTIN_VIEW_PLUGIN_MAP = Object.freeze({
  homepage: 'portal',
  iconhub: 'iconhub',
  notes: 'personal-notes',
  ledger: 'personal-ledger',
  pve: 'pve',
  'vps-sub': 'vps-sub',
  mesh: 'mesh',
  openlucky: 'openlucky',
  logs: 'logs',
  'agent-vault': 'vault',
});

const ALWAYS_SAFE_CORE_VIEWS = new Set([
  'home',
  'logs',
  'plugins',
  'settings',
  'agent-chat',
  'agent-inbox',
  'agent-schedules',
  'agent-artifacts',
  'agent-usage',
  'agent-settings',
]);

const FALLBACK_ASSET_VERSION = '20261214v164';

function versionedAssetUrl(relPath, { bust = false } = {}) {
  const raw = String(relPath || '').trim();
  if (!raw) return raw;
  const hashIdx = raw.indexOf('#');
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const hashSuffix = hashIdx >= 0 ? raw.slice(hashIdx) : '';
  const qIdx = withoutHash.indexOf('?');
  const basePath = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;

  let absPath = basePath;
  if (basePath.startsWith('./')) {
    absPath = `/js/${basePath.slice(2)}`;
  } else if (basePath.startsWith('../')) {
    absPath = `/${basePath.replace(/^(?:\.\.\/)+/, '')}`;
  } else if (!basePath.startsWith('/')) {
    absPath = `/js/${basePath}`;
  }

  const manifest = typeof window !== 'undefined' ? window.__KURO_ASSET_MANIFEST__ : null;
  const manifestMap =
    manifest && typeof manifest === 'object'
      ? manifest.assets && typeof manifest.assets === 'object'
        ? manifest.assets
        : manifest
      : null;
  const ver =
    manifestMap && typeof manifestMap[absPath] === 'string' && manifestMap[absPath].trim()
      ? manifestMap[absPath].trim()
      : FALLBACK_ASSET_VERSION;

  const params = new URLSearchParams();
  params.set('v', ver);
  if (bust) params.set('retry', String(Date.now()));
  return `${basePath}?${params.toString()}${hashSuffix}`;
}

const DYNAMIC_GROUP_META = Object.freeze({
  workspace: { id: 'portal-assets', title: '导航与图标', tone: 'teal' },
  'portal-assets': { id: 'portal-assets', title: '导航与图标', tone: 'teal' },
  personal: { id: 'personal-space', title: '个人空间', tone: 'indigo' },
  'personal-space': { id: 'personal-space', title: '个人空间', tone: 'indigo' },
  infra: { id: 'net-compute', title: '网络与计算', tone: 'purple' },
  'net-compute': { id: 'net-compute', title: '网络与计算', tone: 'purple' },
  'gateway-sec': { id: 'gateway-sec', title: '网关与安全', tone: 'green' },
  tools: { id: 'tools', title: '效率工具', tone: 'teal' },
  custom: { id: 'custom', title: '自定义与扩展', tone: 'blue' },
});

const GENERIC_PLUGIN_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.8"/><rect x="14" y="3" width="7" height="7" rx="1.8"/><rect x="14" y="14" width="7" height="7" rx="1.8"/><rect x="3" y="14" width="7" height="7" rx="1.8"/></svg>`;

const LUCIDE_PLUGIN_ICON_SVGS = Object.freeze({
  film: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="17" x2="22" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/></svg>`,
  clapperboard: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>`,
  'key-round': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/></svg>`,
  tv: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="2"/><polyline points="17 2 12 7 7 2"/></svg>`,
  sparkles: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  database: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></svg>`,
  globe: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`,
  folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`,
});

function getBootstrapViewKey(v) {
  return String(v?.view || v?.viewId || v?.id || '').trim().toLowerCase();
}

function findBootstrapView(rawKey) {
  const key = String(rawKey || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
  if (!key || !pluginsBootstrap) return null;
  const aliasMapped = pluginsBootstrap.viewAliases?.[key] || key;
  const views = Array.isArray(pluginsBootstrap.views) ? pluginsBootstrap.views : [];
  return views.find((v) => getBootstrapViewKey(v) === aliasMapped || String(v?.id || '').toLowerCase() === aliasMapped) || null;
}

function isBootstrapPluginEnabled(pluginId) {
  if (!pluginId) return true;
  if (!pluginsBootstrap || !Array.isArray(pluginsBootstrap.enabledPluginIds)) return true;
  return pluginsBootstrap.enabledPluginIds.includes(pluginId);
}

function getDisabledPluginInfoForView(viewKey) {
  if (!viewKey || ALWAYS_SAFE_CORE_VIEWS.has(viewKey)) return null;
  if (!pluginsBootstrap || !Array.isArray(pluginsBootstrap.enabledPluginIds)) return null;
  const pluginId = BUILTIN_VIEW_PLUGIN_MAP[viewKey];
  if (!pluginId) return null;
  if (pluginsBootstrap.enabledPluginIds.includes(pluginId)) return null;
  const staticItem = ALL_NAV_ITEMS.find((it) => it.id === viewKey);
  return {
    pluginId,
    viewKey,
    label: staticItem?.label || pluginId,
    desc: staticItem?.desc || '',
  };
}

function injectPluginStyles(stylesList) {
  if (!Array.isArray(stylesList) || typeof document === 'undefined') return;
  for (const rawHref of stylesList) {
    const href = safeUrl(String(rawHref || '').trim(), { allowRelative: true });
    if (!href) continue;
    const exists = Array.from(document.querySelectorAll('link[rel="stylesheet"][data-plugin-style]')).some(
      (lnk) => lnk.getAttribute('data-plugin-style') === href || lnk.getAttribute('href') === href
    );
    if (exists) continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute('data-plugin-style', href);
    document.head.appendChild(link);
  }
}

function renderDynamicPluginIconHtml(iconSpec, fallbackSvg = GENERIC_PLUGIN_ICON_SVG) {
  if (!iconSpec || typeof iconSpec !== 'object') return fallbackSvg;
  const t = String(iconSpec.type || '').toLowerCase();
  const val = String(iconSpec.value || '').trim();
  if (t === 'lucide' && val) {
    const svg = LUCIDE_PLUGIN_ICON_SVGS[val.toLowerCase()];
    if (svg) return svg;
  }
  if (t === 'emoji' && val) {
    return `<span class="nav-plugin-emoji" style="display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;font-size:14px;line-height:1;">${esc(val)}</span>`;
  }
  if (t === 'url' && val) {
    const safe = safeUrl(val, { allowRelative: true });
    if (safe) {
      return `<img src="${esc(safe)}" alt="" style="width:16px;height:16px;object-fit:contain;border-radius:4px;" loading="lazy" />`;
    }
  }
  if (t === 'iconhub' && val) {
    const slug = val.replace(/^\/?i\//, '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (slug) {
      return `<img src="${esc(`/i/${slug}`)}" alt="" style="width:16px;height:16px;object-fit:contain;border-radius:4px;" loading="lazy" />`;
    }
  }
  return fallbackSvg;
}

function normalizeAppViewName(raw) {
  const key = String(raw || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
  if (key === 'plugins' || key === 'plugin-center' || key === 'plugin-manager') {
    return 'plugins';
  }
  if (key === 'agent-vault' || key === 'secret-vault' || key === 'secrets') {
    return 'agent-vault';
  }
  const dyn = findBootstrapView(key);
  if (dyn) {
    return getBootstrapViewKey(dyn);
  }
  return normalizeViewName(raw);
}

function isKnownAppView(viewKey) {
  if (!viewKey) return false;
  return Boolean(VIEW_LOADERS[viewKey] || findBootstrapView(viewKey));
}

if (typeof store.navigate === 'function' && !store.__vaultNavigatePatched) {
  const origNavigate = store.navigate.bind(store);
  store.navigate = (view, params = null) => {
    const key = String(view || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
    if (key === 'plugins' || key === 'plugin-center' || key === 'plugin-manager') {
      const target = 'plugins';
      const spacePatch = buildSpaceStateForView(target, store.get());
      const pluginId = String(params?.pluginId || params?.plugin || '').trim();
      const nextHash = pluginId ? `#/${target}?plugin=${encodeURIComponent(pluginId)}` : `#/${target}`;
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
      store.set({
        ...spacePatch,
        currentView: target,
        routeParams: params || null,
      });
      if (renderedViewKey === 'plugins' && pluginId) {
        window.dispatchEvent(new CustomEvent('kuro:open-plugin-config', { detail: { pluginId, tab: params?.tab || 'config' } }));
      }
      return;
    }
    if (key === 'agent-vault' || key === 'secret-vault' || key === 'secrets') {
      const target = 'agent-vault';
      const spacePatch = buildSpaceStateForView(target, store.get());
      const nextHash = `#/${target}`;
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
      store.set({
        ...spacePatch,
        currentView: target,
        routeParams: params || null,
      });
      return;
    }
    const dynView = findBootstrapView(key);
    if (dynView && !VIEW_LOADERS[getBootstrapViewKey(dynView)]) {
      const target = getBootstrapViewKey(dynView);
      const isChatZone = dynView.zone === 'chat-sidebar';
      const prev = store.get();
      const spacePatch = isChatZone
        ? {
            navSpace: 'ai',
            appMode: 'chat',
            lastAiView: target,
            lastInfraView: prev.lastInfraView || 'home',
            lastBusinessView: prev.lastInfraView || prev.lastBusinessView || 'home',
            copilotOpen: false,
          }
        : {
            navSpace: 'infra',
            appMode: 'work',
            lastInfraView: target,
            lastAiView: prev.lastAiView || 'agent-chat',
            lastBusinessView: target,
          };
      const nextHash = `#/${target}`;
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
      store.set({
        ...spacePatch,
        currentView: target,
        routeParams: params || null,
      });
      return;
    }
    return origNavigate(view, params);
  };
  store.__vaultNavigatePatched = true;
}

{
  const initTarget = normalizeAppViewName(window.location.hash || '');
  if ((initTarget === 'agent-vault' || initTarget === 'plugins') && store.get().currentView !== initTarget) {
    const spacePatch = buildSpaceStateForView(initTarget, store.get());
    store.set({ ...spacePatch, currentView: initTarget });
  }
}

const THEME_STORAGE_KEY = 'homenet-theme';
const GROUP_COLLAPSE_KEY = 'homenet.navGroupCollapsed';

export function getTheme() {
  const cur = document.documentElement.dataset.theme;
  if (cur === 'dark' || cur === 'light') return cur;
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  return saved === 'dark' ? 'dark' : 'light';
}

export function applyTheme(nextTheme) {
  const theme = nextTheme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore storage restriction
  }
  window.dispatchEvent(new CustomEvent('homenet:theme-change', { detail: { theme } }));
  return theme;
}

export function toggleTheme() {
  return applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
}

const SUN_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const MOON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const CHEVRON_SVG = `<svg class="nav-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
const SCHED_ICON_SVG = `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.6 1.6"/><path d="M9 2h6"/><path d="M19.5 6.5L21 5"/></svg>`;
const INBOX_ICON_SVG = `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`;
const CHIEF_INBOX_ROOM_ID = 'room-chief-inbox';
const MODE_CHAT_SVG = `<svg class="mode-btn-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M12 7.5v2M11 8.5h2M9 13h6"/></svg>`;
const MODE_WORK_SVG = `<svg class="mode-btn-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.8"/><rect x="14" y="3" width="7" height="7" rx="1.8"/><rect x="14" y="14" width="7" height="7" rx="1.8"/><rect x="3" y="14" width="7" height="7" rx="1.8"/></svg>`;
const FOOT_ARTIFACTS_SVG = `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`;
const FOOT_USAGE_SVG = `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>`;
const FOOT_SETTINGS_SVG = `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>`;
const PLUS_ICO_SVG = `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>`;
const PENCIL_ICO_SVG = `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`;
const TRASH_ICO_SVG = `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
const PAPERCLIP_ICO_SVG = `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;
const USERS_ICO_SVG = `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`;
const SEND_ICO_SVG = `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>`;
const PIN_ICO_SVG = `<svg class="ac-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
const MAP_PIN_ICO_SVG = `<svg class="ac-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`;
const FILE_ICO_SVG = `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>`;
const IMAGE_ICO_SVG = `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`;
const ALERT_ICO_SVG = `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;
const SHIELD_ICO_SVG = `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;
const SPARKLE_HERO_SVG = `<svg class="ac-ico chat-hero-sparkle" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>`;
const BELL_ICO_SVG = `<svg class="topbar-notif-bell-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>`;
const TREE_CHEVRON_SVG = `<svg class="sidebar-tree-chev-svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>`;
const ARCHIVE_ICO_SVG = `<svg class="ac-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>`;

const HOME_NAV_ITEM = {
  id: 'home',
  groupTitle: 'Panel · 主面板',
  label: '首页',
  desc: '常用服务快捷入口、PVE 虚拟机实时监控与全网健康摘要',
  icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/></svg>`,
};

const LOGS_NAV_ITEM = {
  id: 'logs',
  groupTitle: 'Panel · 日志中心',
  label: '日志中心',
  desc: '统一日志管理中心：安全与反代报错、模块任务执行、工具与密钥调用及门户操作审计',
  icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M7.5 12h2.2l1.3-2.6 2 5.2 1.3-2.6h2.2"/></svg>`,
};

const PLUGINS_NAV_ITEM = {
  id: 'plugins',
  groupTitle: 'Panel · 插件中心',
  label: '插件中心',
  desc: '管理内置与自定义插件、参数与 Vault 凭据、Panel 导航编排、AI/MCP 权限与首页卡片',
  icon: GENERIC_PLUGIN_ICON_SVG,
};

/* Work (Infra) Control Plane Navigation Groups */
const NAV_GROUPS = [
  {
    id: 'portal-assets',
    title: '导航与图标',
    tone: 'teal',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.8"/><rect x="14" y="3" width="7" height="7" rx="1.8"/><rect x="3" y="14" width="7" height="7" rx="1.8"/><circle cx="17.5" cy="17.5" r="3.5"/></svg>`,
    items: [
      {
        id: 'homepage',
        label: 'Homepage 管理',
        desc: '卡片化管理门户分组、快捷服务入口、首页槽位与反代导入',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><line x1="9" y1="4" x2="9" y2="20"/><line x1="13" y1="9" x2="17" y2="9"/><line x1="13" y1="13" x2="17" y2="13"/></svg>`,
      },
      {
        id: 'iconhub',
        label: 'IconHub 图标库',
        desc: '自托管图标资产库、上传与远程导入、/i/:slug 直链分发与绑定',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5l2.5-3 2 2.5 2.5-3.5 2 4H8.5z"/><circle cx="9.5" cy="9" r="1.2"/></svg>`,
      },
    ],
  },
  {
    id: 'personal-space',
    title: '个人空间',
    tone: 'indigo',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>`,
    items: [
      {
        id: 'notes',
        label: '随手记',
        desc: '个人灵感、时间线与日历笔记',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><line x1="9" y1="7" x2="16" y2="7"/><line x1="9" y1="11" x2="14" y2="11"/></svg>`,
      },
      {
        id: 'ledger',
        label: '往来账',
        desc: '人情与借贷往来账（二级密码保护）',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2.5"/><line x1="2" y1="10" x2="22" y1="10" y2="10"/><path d="M16 14h2.5"/></svg>`,
      },
    ],
  },
  {
    id: 'net-compute',
    title: '网络与计算',
    tone: 'purple',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><circle cx="6" cy="7" r="1"/><circle cx="6" cy="17" r="1"/></svg>`,
    items: [
      {
        id: 'pve',
        label: '虚拟机 PVE',
        desc: 'Proxmox VE 多主机管理、VM/LXC 电源、存储、备份、运维与原生控制台',
        icon: `<svg class="pve-brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="m5 4 14 16M19 4 5 20M3 4l8 8-8 8M21 4l-8 8 8 8"/></svg>`,
      },
      {
        id: 'vps-sub',
        label: '订阅与规则',
        desc: 'VPS 节点探针、配额、Clash 订阅分发与 35 类分流规则工坊',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`,
      },
      {
        id: 'mesh',
        label: '组网 Mesh',
        desc: 'Headscale / Tailscale 设备拓扑、路由审批、Split DNS 与密钥',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M10.8 7.2L6.2 15.8M13.2 7.2l4.6 8.6M7.5 18h9"/></svg>`,
      },
    ],
  },
  {
    id: 'gateway-sec',
    title: '网关与安全',
    tone: 'green',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>`,
    items: [
      {
        id: 'openlucky',
        label: '反代与证书',
        desc: 'OpenLucky 公网/内网配对规则、WAF 零中断联动、SSL 与快照',
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M2 12h20"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`,
      },
    ],
  },
];

const BUILTIN_GROUP_ICON_MAP = Object.freeze({
  'portal-assets': NAV_GROUPS[0].icon,
  personal: NAV_GROUPS[1].icon,
  'personal-space': NAV_GROUPS[1].icon,
  'net-compute': NAV_GROUPS[2].icon,
  'gateway-sec': NAV_GROUPS[3].icon,
});

/* Chat Space Views Metadata (for Breadcrumbs & Spotlight) */
const AI_NAV_ITEMS = [
  {
    id: 'agent-chat',
    groupTitle: 'Chat',
    tone: 'blue',
    label: '协同频道',
    desc: '主助理小黑与 #频道',
  },
  {
    id: 'agent-schedules',
    groupTitle: 'Chat',
    tone: 'teal',
    label: '定时任务',
    desc: 'Cron 与 DSH 计划',
  },
  {
    id: 'agent-artifacts',
    groupTitle: 'Chat',
    tone: 'indigo',
    label: '产物管理',
    desc: '统一产物库与外置存储',
  },
  {
    id: 'agent-usage',
    groupTitle: 'Chat',
    tone: 'purple',
    label: '模型与额度',
    desc: '订阅额度与模型管理',
  },
  {
    id: 'agent-settings',
    groupTitle: 'Chat',
    tone: 'amber',
    label: '角色与技能',
    desc: '角色池、Skill 中心、引擎与 MCP',
  },
  {
    id: 'agent-vault',
    groupTitle: 'Chat',
    tone: 'green',
    label: '密钥库',
    desc: '安全守卫托管密钥、加密凭据与访问审计日志',
    hiddenInMenu: true,
  },
];

const ALL_NAV_ITEMS = [
  HOME_NAV_ITEM,
  ...NAV_GROUPS.flatMap((g) => g.items.map((item) => ({ ...item, groupId: g.id, groupTitle: g.title }))),
  LOGS_NAV_ITEM,
  PLUGINS_NAV_ITEM,
  ...AI_NAV_ITEMS,
];

const QUICK_ASK_SCENARIO_CHIPS = {
  home: ['执行全网基础设施健康快检', '汇总异常告警与证书状态', '检查 PVE 与节点在线率'],
  pve: ['巡检当前集群虚拟机状态', '检查存储池水位', '查看高负载节点与备份状态'],
  notes: ['帮我记一条随手记：', '查看最近保存的运维随手记'],
  openlucky: ['检查站点与 SSL 证书到期状态', '排查近期反代 502/504 异常'],
  logs: ['分析近 24h 安全异常摘要', '统计高频攻击源 IP 与拦截路径'],
  plugins: ['列出当前已启用的插件和 MCP 工具', '如何新增自定义 Webhook 或 iframe 插件'],
  'vps-sub': ['探测节点状态与订阅配额', '检查流量即将耗尽的 VPS 节点'],
  mesh: ['检查组网节点在线与延迟状态', '查看子网路由审批与 DERP 状态'],
  homepage: ['巡检门户服务卡片可达性', '检查首页分组与快捷入口状态'],
  iconhub: ['统计自托管图标资产数量', '检查最近导入的图标直链'],
  ledger: ['查看往来账安全锁状态', '说明往来账二级 PIN 保护规则'],
};

const VIEW_MODULE_SPECS = {
  home: './views/home.js',
  'agent-chat': './views/agent-chat.js',
  'agent-inbox': './views/inbox.js',
  'agent-schedules': './views/agent-schedules.js',
  'agent-artifacts': './views/agent-artifacts.js',
  'agent-vault': './views/agent-vault.js',
  'agent-usage': './views/agent-usage.js',
  'agent-settings': './views/agent-settings.js',
  homepage: './views/homepage.js',
  iconhub: './views/iconhub.js',
  notes: './views/notes.js',
  ledger: './views/ledger.js',
  pve: './views/pve.js',
  'vps-sub': './views/vps-sub.js',
  mesh: './views/mesh.js',
  openlucky: './views/openlucky.js',
  logs: './views/logs.js',
  plugins: './views/plugins.js',
  settings: './views/settings.js',
};

const VIEW_LOADING_SPECS = {
  'agent-chat': { layout: 'chat', tone: 'blue' },
  'agent-schedules': { layout: 'workspace', tone: 'teal' },
  'agent-artifacts': { layout: 'workspace', tone: 'indigo' },
  'agent-usage': { layout: 'workspace', tone: 'purple' },
  'agent-settings': { layout: 'workspace', tone: 'amber' },
  'agent-vault': { layout: 'workspace', tone: 'green' },
  'agent-inbox': {
    label: '收件箱',
    desc: '集中处理异步消息、任务审批与系统提醒',
    layout: 'workspace',
    tone: 'blue',
  },
  home: { layout: 'cards', tone: 'blue' },
  pve: { layout: 'cards', tone: 'purple' },
  mesh: { layout: 'cards', tone: 'purple' },
  openlucky: { layout: 'cards', tone: 'green' },
  'vps-sub': { layout: 'cards', tone: 'purple' },
  notes: { layout: 'table', tone: 'indigo' },
  ledger: { layout: 'table', tone: 'indigo' },
  logs: { layout: 'table', tone: 'green' },
  plugins: {
    label: '插件配置中心',
    desc: '管理内置与自定义插件、配置参数、Panel 布局与 AI/MCP 权限',
    layout: 'cards',
    tone: 'indigo',
  },
  homepage: { layout: 'cards', tone: 'teal' },
  iconhub: { layout: 'cards', tone: 'teal' },
};

function getEffectiveWorkNav(state = store.get()) {
  if (!pluginsBootstrap || !Array.isArray(pluginsBootstrap.enabledPluginIds)) {
    return {
      topItems: [],
      groups: NAV_GROUPS,
      bottomItems: [],
      logsManaged: false,
    };
  }

  const enabledSet = new Set(pluginsBootstrap.enabledPluginIds);
  const bootstrapViews = Array.isArray(pluginsBootstrap.views) ? pluginsBootstrap.views : [];

  // Map viewKey -> bootstrap view override/def
  const bootViewByKey = new Map();
  for (const bv of bootstrapViews) {
    const vk = getBootstrapViewKey(bv);
    if (vk) bootViewByKey.set(vk, bv);
  }

  // Authoritative 1:1 mirror backed by `pluginsBootstrap.panelLayout`
  const panelLayout = pluginsBootstrap.panelLayout;
  if (panelLayout && typeof panelLayout === 'object' && Array.isArray(panelLayout.groups)) {
    const layoutGroups = [...panelLayout.groups]
      .filter((g) => g && g.id)
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    const placements =
      panelLayout.placements && typeof panelLayout.placements === 'object' ? panelLayout.placements : {};

    const groupMap = new Map();
    const groupOrder = [];
    for (const lg of layoutGroups) {
      const gid = String(lg.id).trim();
      if (!gid || groupMap.has(gid)) continue;
      groupMap.set(gid, {
        id: gid,
        title: String(lg.label || lg.title || gid),
        tone: String(lg.tone || 'blue'),
        icon: BUILTIN_GROUP_ICON_MAP[gid] || GENERIC_PLUGIN_ICON_SVG,
        order: Number.isFinite(Number(lg.order)) ? Number(lg.order) : (groupOrder.length + 1) * 10,
        items: [],
      });
      groupOrder.push(gid);
    }

    const resolveTargetGroup = (rawGid, fallbackGid = '') => {
      const candidates = [rawGid, fallbackGid].filter(Boolean).map((s) => String(s).trim());
      for (const c of candidates) {
        if (groupMap.has(c)) return groupMap.get(c);
        if (c === 'personal-space' && groupMap.has('personal')) return groupMap.get('personal');
        if (c === 'personal' && groupMap.has('personal-space')) return groupMap.get('personal-space');
        const mapped = DYNAMIC_GROUP_META[c.toLowerCase()];
        if (mapped) {
          if (groupMap.has(mapped.id)) return groupMap.get(mapped.id);
          if (mapped.id === 'personal-space' && groupMap.has('personal')) return groupMap.get('personal');
        }
      }
      return groupOrder.length > 0 ? groupMap.get(groupOrder[0]) : null;
    };

    const topItems = [];
    const bottomItems = [];
    const placedViewKeys = new Set();

    const placeViewItem = (viewKey, item, bv, fallbackGroupId = '', defaultStandalone = false, defaultOrder = 100) => {
      placedViewKeys.add(viewKey);
      const pl = placements[viewKey] && typeof placements[viewKey] === 'object' ? placements[viewKey] : null;
      const isHidden = pl ? Boolean(pl.hidden) : Boolean(bv?.hiddenInNav);
      if (isHidden) return;

      const isStandalone = pl
        ? Boolean(pl.standalone) || pl.groupId === '__standalone__'
        : defaultStandalone || bv?.zone === 'panel-bottom';
      const order =
        pl && Number.isFinite(Number(pl.order))
          ? Number(pl.order)
          : Number.isFinite(Number(bv?.order))
            ? Number(bv.order)
            : defaultOrder;

      const label = bv?.label || item.label || bv?.shortLabel || viewKey;
      const iconHtml =
        bv?.icon && (bv.icon.type === 'lucide' || bv.icon.type === 'emoji' || bv.icon.type === 'url' || bv.icon.type === 'iconhub')
          ? renderDynamicPluginIconHtml(bv.icon, item.icon || GENERIC_PLUGIN_ICON_SVG)
          : item.icon || GENERIC_PLUGIN_ICON_SVG;

      if (isStandalone) {
        bottomItems.push({
          ...item,
          id: viewKey,
          label,
          icon: iconHtml,
          tone: bv?.icon?.tone || item.tone || (viewKey === 'logs' ? 'amber' : 'teal'),
          order,
        });
        return;
      }

      if (!pl && bv?.zone === 'panel-top') {
        topItems.push({
          ...item,
          id: viewKey,
          label,
          icon: iconHtml,
          tone: bv?.icon?.tone || item.tone || 'blue',
          order,
        });
        return;
      }

      const targetGrp = resolveTargetGroup(pl?.groupId || bv?.groupId || '', fallbackGroupId);
      if (!targetGrp) {
        bottomItems.push({
          ...item,
          id: viewKey,
          label,
          icon: iconHtml,
          tone: bv?.icon?.tone || item.tone || 'teal',
          order,
        });
        return;
      }

      targetGrp.items.push({
        ...item,
        id: viewKey,
        label,
        icon: iconHtml,
        tone: bv?.icon?.tone || item.tone || targetGrp.tone || 'blue',
        order,
      });
    };

    // 1a. Place enabled built-in Panel views
    for (const baseGroup of NAV_GROUPS) {
      const normalizedFallbackGid = baseGroup.id === 'personal-space' ? 'personal' : baseGroup.id;
      for (let idx = 0; idx < baseGroup.items.length; idx += 1) {
        const item = baseGroup.items[idx];
        const pid = BUILTIN_VIEW_PLUGIN_MAP[item.id];
        if (pid && !enabledSet.has(pid)) continue;
        const bv = bootViewByKey.get(item.id);
        placeViewItem(
          item.id,
          { ...item, tone: item.tone || baseGroup.tone, pluginId: pid || bv?.pluginId || '' },
          bv,
          normalizedFallbackGid,
          false,
          (idx + 1) * 10
        );
      }
    }

    // 1b. Place enabled `logs` view according to panelLayout (defaults to standalone)
    if (!placedViewKeys.has('logs') && enabledSet.has('logs')) {
      const bv = bootViewByKey.get('logs');
      placeViewItem('logs', { ...LOGS_NAV_ITEM, tone: 'amber', pluginId: 'logs' }, bv, '', true, 10);
    }

    // 2. Place any additional enabled custom / drop-in Panel plugin views
    for (const bv of bootstrapViews) {
      const vk = getBootstrapViewKey(bv);
      if (!vk || placedViewKeys.has(vk) || ALWAYS_SAFE_CORE_VIEWS.has(vk)) continue;
      if (bv.zone === 'chat-sidebar' || bv.zone === 'settings-tab') continue;
      const hasExplicitPlacement = Boolean(placements[vk]);
      if (bv.zone === 'hidden' && !hasExplicitPlacement) continue;

      const dynItem = {
        id: vk,
        label: bv.label || bv.shortLabel || vk,
        desc: bv.description || `${bv.protocol || 'plugin'} · ${bv.pluginId || ''}`,
        icon: renderDynamicPluginIconHtml(bv.icon, GENERIC_PLUGIN_ICON_SVG),
        tone: bv.icon?.tone || 'blue',
        pluginId: bv.pluginId || '',
        isDynamicPlugin: true,
      };
      placeViewItem(vk, dynItem, bv, bv.groupId || '', bv.zone === 'panel-bottom', 100);
    }

    topItems.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    bottomItems.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

    // Only hide empty groups in the left sidebar (empty groups remain visible in Panel Layout editor)
    const groups = groupOrder
      .map((id) => groupMap.get(id))
      .filter((g) => g && g.items.length > 0)
      .map((g) => ({
        ...g,
        items: [...g.items].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)),
      }));

    return { topItems, groups, bottomItems, logsManaged: true };
  }

  // Fallback when server does not yet provide panelLayout
  const groupMap = new Map();
  const groupOrder = [];
  NAV_GROUPS.forEach((g, idx) => {
    groupMap.set(g.id, {
      id: g.id,
      title: g.title,
      tone: g.tone,
      icon: g.icon,
      order: (idx + 1) * 10,
      items: [],
    });
    groupOrder.push(g.id);
  });

  const topItems = [];
  const bottomItems = [];
  const placedViewKeys = new Set();

  const ensureGroup = (rawGroupId, fallbackLabel = '') => {
    const raw = String(rawGroupId || 'custom').trim().toLowerCase();
    const mapped = DYNAMIC_GROUP_META[raw];
    const targetId = mapped ? mapped.id : raw || 'custom';
    if (!groupMap.has(targetId)) {
      groupMap.set(targetId, {
        id: targetId,
        title: fallbackLabel || mapped?.title || raw || '扩展模块',
        tone: mapped?.tone || 'blue',
        icon: GENERIC_PLUGIN_ICON_SVG,
        order: 90,
        items: [],
      });
      groupOrder.push(targetId);
    }
    return groupMap.get(targetId);
  };

  for (const baseGroup of NAV_GROUPS) {
    for (let idx = 0; idx < baseGroup.items.length; idx += 1) {
      const item = baseGroup.items[idx];
      const pid = BUILTIN_VIEW_PLUGIN_MAP[item.id];
      if (pid && !enabledSet.has(pid)) {
        continue;
      }
      const bv = bootViewByKey.get(item.id);
      if (bv && bv.hiddenInNav) {
        placedViewKeys.add(item.id);
        continue;
      }
      const effectiveZone = bv?.zone || 'panel-group';
      const label = bv?.label || item.label;
      const iconHtml =
        bv?.icon && (bv.icon.type === 'lucide' || bv.icon.type === 'emoji' || bv.icon.type === 'url' || bv.icon.type === 'iconhub')
          ? renderDynamicPluginIconHtml(bv.icon, item.icon)
          : item.icon;
      const order = Number.isFinite(Number(bv?.order)) ? Number(bv.order) : (idx + 1) * 10;
      const mergedItem = {
        ...item,
        label,
        icon: iconHtml,
        tone: bv?.icon?.tone || baseGroup.tone || 'blue',
        order,
        pluginId: pid || bv?.pluginId || '',
      };
      placedViewKeys.add(item.id);

      if (effectiveZone === 'panel-top') {
        topItems.push(mergedItem);
      } else if (effectiveZone === 'panel-bottom') {
        bottomItems.push(mergedItem);
      } else if (effectiveZone === 'panel-group') {
        const overrideGroupRaw = bv?.groupId || '';
        const targetGrp =
          overrideGroupRaw &&
          overrideGroupRaw !== 'workspace' &&
          overrideGroupRaw !== 'infra' &&
          overrideGroupRaw !== 'personal' &&
          groupMap.has(overrideGroupRaw)
            ? groupMap.get(overrideGroupRaw)
            : overrideGroupRaw && DYNAMIC_GROUP_META[overrideGroupRaw] && DYNAMIC_GROUP_META[overrideGroupRaw].id !== baseGroup.id && bv?.groupId && (bv.groupId === 'tools' || bv.groupId === 'custom')
              ? ensureGroup(overrideGroupRaw)
              : groupMap.get(baseGroup.id);
        targetGrp.items.push(mergedItem);
      }
    }
  }

  for (const bv of bootstrapViews) {
    const vk = getBootstrapViewKey(bv);
    if (!vk || placedViewKeys.has(vk) || ALWAYS_SAFE_CORE_VIEWS.has(vk)) continue;
    if (bv.hiddenInNav) continue;
    if (bv.zone === 'hidden' || bv.zone === 'chat-sidebar' || bv.zone === 'settings-tab') continue;

    const dynItem = {
      id: vk,
      label: bv.label || bv.shortLabel || vk,
      desc: bv.description || `${bv.protocol || 'plugin'} · ${bv.pluginId || ''}`,
      icon: renderDynamicPluginIconHtml(bv.icon, GENERIC_PLUGIN_ICON_SVG),
      tone: bv.icon?.tone || 'blue',
      order: Number.isFinite(Number(bv.order)) ? Number(bv.order) : 100,
      pluginId: bv.pluginId || '',
      isDynamicPlugin: true,
    };
    placedViewKeys.add(vk);

    if (bv.zone === 'panel-top') {
      topItems.push(dynItem);
    } else if (bv.zone === 'panel-bottom') {
      bottomItems.push(dynItem);
    } else {
      const grpMeta = (pluginsBootstrap.navGroups || []).find((g) => g.id === bv.groupId);
      const grp = ensureGroup(bv.groupId || 'custom', grpMeta?.label || '');
      grp.items.push(dynItem);
    }
  }

  topItems.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  bottomItems.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  const groups = groupOrder
    .map((id) => groupMap.get(id))
    .filter((g) => g && g.items.length > 0)
    .map((g) => ({
      ...g,
      items: [...g.items].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)),
    }));

  return { topItems, groups, bottomItems, logsManaged: false };
}

function getEffectiveAllNavItems() {
  const { topItems, groups, bottomItems } = getEffectiveWorkNav();
  const dynamicFlat = [
    ...topItems.map((it) => ({ ...it, groupTitle: 'Panel' })),
    ...groups.flatMap((g) => g.items.map((it) => ({ ...it, groupId: g.id, groupTitle: g.title }))),
    ...bottomItems.map((it) => ({ ...it, groupTitle: 'Panel' })),
  ];
  const aiItems = AI_NAV_ITEMS.filter((it) => {
    if (it.hiddenInMenu) return false;
    const pid = BUILTIN_VIEW_PLUGIN_MAP[it.id];
    return !pid || isBootstrapPluginEnabled(pid);
  });
  const hasLogs = dynamicFlat.some((it) => it.id === 'logs');
  return [HOME_NAV_ITEM, ...dynamicFlat, ...(hasLogs ? [] : [LOGS_NAV_ITEM]), PLUGINS_NAV_ITEM, ...aiItems];
}

function getViewLoadingMeta(viewKey) {
  const navItem = getEffectiveAllNavItems().find((it) => it.id === viewKey) || ALL_NAV_ITEMS.find((it) => it.id === viewKey);
  const bv = findBootstrapView(viewKey);
  const spec = VIEW_LOADING_SPECS[viewKey] || {};
  const label = navItem?.label || bv?.label || spec.label || viewKey || '页面';
  const subtitle = navItem?.desc || spec.desc || '';
  return {
    title: `正在切换到「${label}」`,
    subtitle,
    layout: spec.layout || 'workspace',
    tone: spec.tone || navItem?.tone || bv?.icon?.tone || 'blue',
  };
}

const VIEW_LOADERS = Object.fromEntries(
  Object.entries(VIEW_MODULE_SPECS).map(([key, spec]) => [
    key,
    (bust = false) => import(bust ? versionedAssetUrl(spec, { bust: true }) : spec),
  ])
);

function isDynamicImportFetchError(err) {
  const msg = String(err?.message || err || '');
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Load failed/i.test(
    msg
  );
}

async function loadViewModuleWithRetry(viewKey, { bustCache = false } = {}) {
  const loader = VIEW_LOADERS[viewKey];
  if (!loader) throw new Error(`未知视图模块: ${viewKey}`);
  try {
    return await loader(bustCache);
  } catch (err) {
    if (!isDynamicImportFetchError(err)) throw err;
    await new Promise((r) => setTimeout(r, 450));
    return await loader(true);
  }
}

function readCollapsedGroups() {
  try {
    const raw = JSON.parse(localStorage.getItem(GROUP_COLLAPSE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function saveCollapsedGroups(map) {
  try {
    localStorage.setItem(GROUP_COLLAPSE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

let collapsedGroups = readCollapsedGroups();
let shellMounted = false;
let currentCleanup = null;
let authCleanup = null;
let shellDocClickHandler = null;
let shellScrollHandler = null;
let renderedViewKey = null;
let mountingViewKey = null;
let renderSeq = 0;
let currentMountAbortController = null;
let settingsModPromise = null;

function abortCurrentMount() {
  if (currentMountAbortController) {
    try {
      currentMountAbortController.abort();
    } catch {
      // ignore abort errors
    }
    currentMountAbortController = null;
  }
  mountingViewKey = null;
}

function recoverViewIfHostMismatch(targetView) {
  if (!shellMounted || !store.get().authenticated) return;
  const viewHost = document.getElementById('viewHost');
  if (!viewHost) return;
  const requested = targetView || store.get().currentView || 'home';
  const resolvedKey =
    VIEW_LOADERS[requested] || findBootstrapView(requested) || getDisabledPluginInfoForView(requested)
      ? requested
      : 'home';
  const activeSlotKey = viewHost.querySelector(':scope > .view-mount-slot')?.dataset?.viewKey || '';
  if (activeSlotKey !== resolvedKey || (renderedViewKey !== resolvedKey && mountingViewKey !== resolvedKey)) {
    mountCurrentView(true);
  }
}
let pendingOpenSettings = isSettingsHash(window.location.hash);

/* ============================================================================
 * Single-Layer Chat Sidebar Channels State
 * ============================================================================ */
let sidebarChannelQuery = '';
let sidebarArchivedExpanded = false;
let sidebarRolesExpanded = false;
let sidebarRenamingRoomId = '';
let sidebarRenamingDraft = '';
let sidebarRenamingBusy = false;
let sidebarRolesFetching = false;
let sidebarDmOpeningRoleId = '';
const sidebarDmTreeExpanded = new Map(); // roleId -> boolean explicit user toggle
let sidebarSessionBusy = false;

/* ============================================================================
 * Right Floating Forest Xiaohei Assistant Drawer State (`Ctrl+J` in Work Mode)
 * ============================================================================ */
let adOpen = false;
let adBootstrapped = false;
let adLoadingHistory = false;
let adSending = false;
let adImeComposing = false;
let adPollTimer = null;
let adDeltaRafId = null;
let adRefreshDebounceTimer = null;
let adHistoryFetching = false;
let adHistoryRefetchQueued = null;
let adInputText = '';
let adRoles = [];
let adMessages = [];
let adOpenTraceIds = new Set();
let adEditingSpawnCardKey = '';
let adEditingSpawnDraft = '';
let adPendingAttachments = [];
let adUploading = false;
const adAppliedMutationKeys = new Set();

/* ============================================================================
 * Top-Right Assistant Notification / Follow-up Center State (Global across Panel & Chat)
 * ============================================================================ */
let notifOpen = false;
let notifTab = 'active'; // 'active' | 'resolved'
let notifTierFilter = 'all'; // 'all' | 'action_required' | 'alert' | 'notice'
let notifConfirmClear = false;
let notifClearing = false;
let notifLoading = false;
let notifRefreshing = false;
let notifFetching = false;
let notifItems = [];
let notifResolvedItems = [];
let notifBadgeCount = 0; // unread action_required + unread alert ONLY
let notifUnreadCount = 0;
let notifHighUnreadCount = 0;
let notifActionRequiredCount = 0;
let notifAlertCount = 0;
let notifNoticeCount = 0;
let notifUnreadActionRequiredCount = 0;
let notifUnreadAlertCount = 0;
let notifUnreadNoticeCount = 0;
let notifTotalCount = 0;
let notifOpeningKey = '';
const notifBusyKeys = new Set();
const notifCollapsedTiers = new Set();
let notifPollTimer = null;
let notifRefreshDebounceTimer = null;

export async function refreshCurrentView() {
  renderedViewKey = null;
  mountingViewKey = null;
  await mountCurrentView(true);
}

async function loadPluginsBootstrap() {
  try {
    const res = await apiGet('/api/plugins/bootstrap');
    if (res && typeof res === 'object' && Array.isArray(res.enabledPluginIds)) {
      pluginsBootstrap = res;
      store.set({ pluginsBootstrap: res });
      return res;
    }
  } catch {
    // Gracefully degrade to static NAV_GROUPS if plugin bootstrap is unavailable
  }
  return pluginsBootstrap;
}

function getPluginsBootstrap() {
  return pluginsBootstrap;
}

async function refreshPluginsBootstrap(preloaded = null) {
  if (preloaded && typeof preloaded === 'object' && Array.isArray(preloaded.enabledPluginIds)) {
    pluginsBootstrap = preloaded;
    store.set({ pluginsBootstrap: preloaded });
  } else {
    await loadPluginsBootstrap();
  }
  if (shellMounted) {
    refreshWorkSidebarNav();
    updateShellChrome(store.get());
    const curView = store.get().currentView;
    if (curView === 'home' || getDisabledPluginInfoForView(curView) || findBootstrapView(curView)) {
      await mountCurrentView(true);
    }
  }
  return pluginsBootstrap;
}

function buildViewCtx(extra = {}) {
  return {
    store,
    routeParams: store.get().routeParams,
    navigate: (v, params) => store.navigate(v, params),
    consumeRouteParams: () => store.consumeRouteParams(),
    refreshAuth,
    refreshOverview,
    refreshCurrentView,
    refreshPluginsBootstrap,
    getPluginsBootstrap,
    openCommandPalette,
    openSettings,
    versionedAssetUrl,
    getTheme,
    applyTheme,
    toggleTheme,
    ...extra,
  };
}

function getEffectiveChannelsList(state = store.get()) {
  const raw = Array.isArray(state?.channelsList) ? state.channelsList : [];
  return normalizeRoomsList(raw).filter((r) => !isSubagentRoom(r));
}

async function refreshAiSummaryQuietly() {
  if (!store.get().authenticated) return;
  const reqEpoch = unreadRoomsSyncEpoch;
  try {
    const [bootRes, schedRes] = await Promise.all([
      apiGet('/api/agent-chat/bootstrap').catch(() => null),
      apiGet('/api/agent-chat/schedules').catch(() => null),
    ]);
    if (!bootRes && !schedRes) return;

    const curState = store.get();
    const cur = curState.aiSummary || {};
    const prevRooms = getEffectiveChannelsList(curState);
    let rooms = prevRooms;
    const isFreshEpoch = reqEpoch === unreadRoomsSyncEpoch;

    if (bootRes) {
      adBootstrapped = true;
      if (Array.isArray(bootRes.roles) && bootRes.roles.length) {
        adRoles = bootRes.roles;
      }
      if (isFreshEpoch && Array.isArray(bootRes.rooms)) {
        const isVisible = document.visibilityState === 'visible';
        const isChatVisible = curState.currentView === 'agent-chat' && isVisible;
        const isDrawerVisible = adOpen && isVisible;
        const activeId = curState.activeChannelId || ASSISTANT_ROOM_ID;
        rooms = normalizeRoomsList(
          bootRes.rooms
            .filter((r) => r && !isSubagentRoom(r))
            .map((rm) => {
              const rawUnread = Math.max(0, Number(rm.unreadCount || 0));
              const isReadNow =
                (isChatVisible && rm.id === activeId) ||
                (isDrawerVisible && rm.id === ASSISTANT_ROOM_ID);
              return {
                ...rm,
                unreadCount: isReadNow ? 0 : rawUnread,
              };
            })
        ).filter((r) => !isSubagentRoom(r));
        const activePreserved = prevRooms.find(
          (r) =>
            r &&
            r.id === activeId &&
            (r.archived || r.origin === 'inbox_task' || isInboxBoundTaskRoom(r) || r.kind === 'subagent' || isSubagentRoom(r)) &&
            !isRecentlyDeletedRoom(r.id) &&
            !rooms.some((nr) => nr.id === r.id)
        );
        if (activePreserved) {
          rooms.push(activePreserved);
        }
      }
    }

    const runningCount = bootRes ? computeRoomsRunningTotal(rooms) : cur.runningCount ?? 0;
    const models = Array.isArray(bootRes?.models) ? bootRes.models : [];
    const availModels = models.filter((m) => m.available !== false).length;
    const modelsLabel = models.length > 0 ? String(availModels) : cur.modelsLabel || '';

    const nextUnreadSchedules = Number.isFinite(Number(schedRes?.unreadResultsCount))
      ? Math.max(0, Number(schedRes.unreadResultsCount))
      : Number.isFinite(Number(bootRes?.unreadScheduleResultsCount))
        ? Math.max(0, Number(bootRes.unreadScheduleResultsCount))
        : Math.max(0, Number(cur.unreadScheduleResultsCount ?? unreadScheduleResultsCount ?? 0));
    unreadScheduleResultsCount = nextUnreadSchedules;

    const keepCurrentChatRoom = Boolean(
      curState.currentView === 'agent-chat' &&
        curState.activeChannelId &&
        !isRecentlyDeletedRoom(curState.activeChannelId)
    );
    const nextActiveChannelId =
      curState.activeChannelId &&
      !isRecentlyDeletedRoom(curState.activeChannelId) &&
      (keepCurrentChatRoom || rooms.some((r) => r.id === curState.activeChannelId))
        ? curState.activeChannelId
        : bootRes?.assistantRoomId || ASSISTANT_ROOM_ID;

    store.set({
      ...(isFreshEpoch ? { channelsList: rooms } : {}),
      rolesList: adRoles.length ? adRoles : curState.rolesList || [],
      activeChannelId: nextActiveChannelId,
      ...(bootRes?.aiEngineStatus ? { aiEngineStatus: bootRes.aiEngineStatus } : {}),
      aiSummary: {
        runningCount,
        unreadScheduleResultsCount: nextUnreadSchedules,
        modelsLabel,
        toolsCount: cur.toolsCount || 42,
      },
    });
  } catch {
    // ignore background summary error
  }
}

/* ============================================================================
 * Sidebar Channels Rendering & Inline Rename (`PATCH /api/agent-chat/rooms/:id`)
 * ============================================================================ */
function renderSidebarChannelRowHtml(room, state, spawned = false) {
  const isChatView = state.currentView === 'agent-chat';
  const isActive = isChatView && state.activeChannelId === room.id;
  const isRenaming = sidebarRenamingRoomId === room.id;
  const runningCount = Number(room.runningCount || 0) + Number(room.runningChildSubagentCount || 0);
  const pendingCount = Number(room.pendingApprovalCount || 0) + Number(room.pendingInteractionCount || 0);

  if (isRenaming) {
    return `
      <div class="sidebar-channel-row is-editing ${spawned ? 'is-spawned' : ''}" data-channel-row="${esc(room.id)}">
        <span class="ch-prefix">${spawned ? '✦#' : '#'}</span>
        <input
          type="text"
          id="sidebarChannelRenameInput"
          class="sidebar-channel-rename-input"
          data-sidebar-rename-input="${esc(room.id)}"
          maxlength="40"
          value="${esc(sidebarRenamingDraft)}"
          aria-label="修改频道名称"
        />
      </div>
    `;
  }

  const unreadCount = isActive ? 0 : Math.max(0, Number(room.unreadCount || 0));
  const unreadBadgeHtml =
    unreadCount > 0
      ? `<span class="chat-sb-unread mono" title="${unreadCount} 条未读消息">${esc(formatUnreadBadge(unreadCount))}</span>`
      : '';

  return `
    <div
      class="sidebar-channel-row ${isActive ? 'active' : ''} ${spawned ? 'is-spawned' : ''} ${room.archived ? 'is-archived' : ''} ${unreadCount > 0 ? 'has-unread' : ''} ${runningCount > 0 ? 'is-running' : ''} ${pendingCount > 0 ? 'has-approval' : ''}"
      data-channel-row="${esc(room.id)}"
    >
      <button
        type="button"
        class="sidebar-channel-main"
        data-select-sidebar-channel="${esc(room.id)}"
        title="${esc(`${spawned ? '✦ ' : ''}# ${room.name}${room.topic ? ` · ${room.topic}` : ''}`)}"
      >
        <span class="ch-prefix-box">
          ${spawned ? '<span class="ch-spawn-mark">✦</span>' : ''}
          <span class="ch-hash-pill">#</span>
        </span>
        <span class="ch-name" data-sidebar-ch-dbl="${esc(room.id)}" data-cur-name="${esc(room.name || '')}">${esc(room.name || '未命名频道')}</span>
        ${
          runningCount > 0
            ? `${renderSidebarRunningPillHtml(runningCount, `${runningCount} 个角色工作中`)}${unreadBadgeHtml}`
            : unreadBadgeHtml
              ? unreadBadgeHtml
              : pendingCount > 0
                ? `<span class="ch-warn-pill" title="有 ${pendingCount} 项待你交互/确认">待交互</span>`
                : ''
        }
      </button>
      <button
        type="button"
        class="sidebar-channel-rename-btn sidebar-channel-pin-btn ${room.pinned ? 'is-pinned' : ''}"
        data-sidebar-pin-btn="${esc(room.id)}"
        data-cur-pinned="${room.pinned ? '1' : '0'}"
        data-room-name="${esc(room.name || '未命名频道')}"
        title="${room.pinned ? `取消置顶 #${esc(room.name || '')}` : `置顶频道 #${esc(room.name || '')}`}"
        aria-label="${room.pinned ? '取消置顶频道' : '置顶频道'}"
        aria-pressed="${room.pinned ? 'true' : 'false'}"
      >${PIN_ICO_SVG}</button>
      <button
        type="button"
        class="sidebar-channel-rename-btn"
        data-sidebar-rename-btn="${esc(room.id)}"
        data-cur-name="${esc(room.name || '')}"
        title="重命名 #${esc(room.name || '')}"
        aria-label="重命名频道"
      >${PENCIL_ICO_SVG}</button>
      <button
        type="button"
        class="sidebar-channel-rename-btn sidebar-channel-disband-btn"
        data-chat-disband-room="${esc(room.id)}"
        data-room-name="${esc(room.name || '未命名频道')}"
        title="解散频道 #${esc(room.name || '')}"
        aria-label="解散频道"
      >${TRASH_ICO_SVG}</button>
    </div>
  `;
}

function resolveDmRoleForRoom(room, state = store.get()) {
  const roles = Array.isArray(state?.rolesList) && state.rolesList.length ? state.rolesList : adRoles;
  const rawSg = String(room?.sessionGroupId || '').trim();
  const targetRoleId =
    room?.dmRoleId ||
    room?.targetRoleId ||
    room?.defaultRoleId ||
    (rawSg.startsWith('room-dm-') ? rawSg.slice('room-dm-'.length) : '') ||
    (Array.isArray(room?.members) && room.members.length === 1 ? room.members[0] : '') ||
    (String(room?.id || '').startsWith('room-dm-')
      ? String(room.id)
          .slice('room-dm-'.length)
          .split('-s-')[0]
          .split('--')[0]
          .split('-sess-')[0]
      : '');
  const found = roles.find((r) => r.id === targetRoleId);
  if (found) return found;
  return {
    id: targetRoleId || 'chief',
    name: String(room?.name || targetRoleId || '角色').replace(/^💬\s*/, '').replace(/\s*·\s*私聊$/, ''),
    avatar: targetRoleId || 'custom',
  };
}

function sortSidebarSessions(arr) {
  return [...(Array.isArray(arr) ? arr : [])].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    const ta = Date.parse(a.updatedAt || a.createdAt || '') || 0;
    const tb = Date.parse(b.updatedAt || b.createdAt || '') || 0;
    return tb - ta;
  });
}

function getSidebarSessionTitle(room, roleObj = null) {
  if (!room) return '新对话';
  const nm = String(room.name || '').trim();
  if (room.id === ASSISTANT_ROOM_ID) {
    return !nm || nm === '主助理 · 小黑' ? '默认会话' : nm;
  }
  if (isDmRoom(room)) {
    const rName = String(roleObj?.name || '').trim();
    const expectedPrimaryId = roleObj?.id ? `room-dm-${roleObj.id}` : '';
    if (!nm) return '新对话';
    if (
      expectedPrimaryId &&
      room.id === expectedPrimaryId &&
      rName &&
      (nm === rName ||
        nm === `💬 ${rName} · 私聊` ||
        nm === `${rName} · 私聊` ||
        nm === `💬 ${rName}`)
    ) {
      return '默认会话';
    }
    return nm;
  }
  return nm || '新对话';
}

function isInboxRoom(room) {
  return Boolean(room && (room.id === CHIEF_INBOX_ROOM_ID || room.isInbox || room.origin === 'inbox'));
}

function isInboxBoundTaskRoom(room) {
  if (!room) return false;
  return Boolean(
    room.origin === 'inbox_task' ||
    room.isInboxBound ||
    String(room.sessionGroupId || '').trim() === CHIEF_INBOX_ROOM_ID
  );
}

function isInboxCurrentlyActive(state = store.get()) {
  if (state.currentView === 'agent-inbox') return true;
  if (state.currentView !== 'agent-chat') return false;
  if (state.activeChannelId === CHIEF_INBOX_ROOM_ID) return true;
  const activeRm = getEffectiveChannelsList(state).find((r) => r.id === state.activeChannelId);
  return isInboxRoom(activeRm) || isInboxBoundTaskRoom(activeRm);
}

function getActiveAssistantSessions(state = store.get()) {
  return sortSidebarSessions(
    getEffectiveChannelsList(state).filter(
      (r) =>
        isAssistantRoom(r) &&
        !isInboxRoom(r) &&
        !isInboxBoundTaskRoom(r) &&
        !isSubagentRoom(r) &&
        !r.archived
    )
  );
}

function getActiveDmSessionsForRole(roleId, state = store.get()) {
  const cleanId = String(roleId || '').trim();
  if (!cleanId) return [];
  return sortSidebarSessions(
    getEffectiveChannelsList(state).filter((r) => {
      if (!isDmRoom(r) || isSubagentRoom(r) || r.archived) return false;
      const dmRole = resolveDmRoleForRoom(r, state);
      return dmRole?.id === cleanId || r.sessionGroupId === `room-dm-${cleanId}` || r.id === `room-dm-${cleanId}`;
    })
  );
}

function isAssistantCurrentlyActive(state = store.get()) {
  if (state.currentView !== 'agent-chat') return false;
  if (isInboxCurrentlyActive(state)) return false;
  const activeRm = getEffectiveChannelsList(state).find((r) => r.id === state.activeChannelId);
  if (isInboxBoundTaskRoom(activeRm)) return false;
  return (
    state.activeChannelId === ASSISTANT_ROOM_ID ||
    !state.activeChannelId ||
    (activeRm
      ? isAssistantRoom(activeRm) && !isInboxRoom(activeRm) && !isInboxBoundTaskRoom(activeRm)
      : String(state.activeChannelId || '').startsWith('room-chief-s-'))
  );
}

function isRoleDmCurrentlyActive(roleId, sessions = [], state = store.get()) {
  if (state.currentView !== 'agent-chat') return false;
  const cleanId = String(roleId || '').trim();
  if (!cleanId) return false;
  if (Array.isArray(sessions) && sessions.some((r) => r.id === state.activeChannelId)) {
    return true;
  }
  if (
    state.activeChannelId === `room-dm-${cleanId}` ||
    String(state.activeChannelId || '').startsWith(`room-dm-${cleanId}-s-`)
  ) {
    return true;
  }
  const activeChannelObj = getEffectiveChannelsList(state).find((r) => r.id === state.activeChannelId);
  return Boolean(
    activeChannelObj &&
      isDmRoom(activeChannelObj) &&
      (activeChannelObj.defaultRoleId === cleanId ||
        activeChannelObj.dmRoleId === cleanId ||
        activeChannelObj.sessionGroupId === `room-dm-${cleanId}`)
  );
}

function isDmRoleTreeExpanded(roleId, sessions, isActive) {
  if (!Array.isArray(sessions) || sessions.length === 0) return false;
  if (sidebarDmTreeExpanded.has(roleId)) return Boolean(sidebarDmTreeExpanded.get(roleId));
  return sessions.length > 1 || Boolean(isActive);
}

function renderSidebarSessionItemHtml(room, state, { roleObj = null } = {}) {
  const isChatView = state.currentView === 'agent-chat';
  const isCurrent = isChatView && state.activeChannelId === room.id;
  const runningCount = Number(room.runningCount || 0);
  const unreadCount = isCurrent ? 0 : Math.max(0, Number(room.unreadCount || 0));
  const title = getSidebarSessionTitle(room, roleObj);
  const preview = String(room.lastMessagePreview || '').replace(/\s+/g, ' ').trim();
  const tooltip = preview ? `${title} · ${preview.slice(0, 60)}` : title;

  return `
    <div
      class="sidebar-session-item ${isCurrent ? 'active' : ''} ${runningCount > 0 ? 'is-running' : ''} ${unreadCount > 0 ? 'has-unread' : ''}"
      data-sidebar-session-row="${esc(room.id)}"
      role="listitem"
    >
      <button
        type="button"
        class="sidebar-session-main"
        data-select-sidebar-session="${esc(room.id)}"
        title="${esc(tooltip)}"
      >
        ${
          runningCount > 0
            ? `<span class="sidebar-session-run-dot" title="运行中"><span class="space-pulse-dot"></span></span>`
            : `<span class="sidebar-session-dot" aria-hidden="true"></span>`
        }
        <span class="sidebar-session-title">${esc(title)}</span>
        ${
          unreadCount > 0
            ? `<span class="chat-sb-unread mono sidebar-session-unread" title="${unreadCount} 条未读消息">${esc(formatUnreadBadge(unreadCount))}</span>`
            : ''
        }
      </button>
      <button
        type="button"
        class="sidebar-session-arch-btn"
        data-archive-sidebar-session="${esc(room.id)}"
        title="归档此会话"
        aria-label="归档会话 ${esc(title)}"
        ${sidebarSessionBusy ? 'disabled' : ''}
      >${ARCHIVE_ICO_SVG}</button>
    </div>
  `;
}

function bindSidebarSessionTreeEvents(container) {
  if (!container) return;

  container.querySelectorAll('[data-select-sidebar-session]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const roomId = btn.getAttribute('data-select-sidebar-session') || '';
      if (!roomId) return;
      handleSelectChannelFromShell(roomId, {
        focusComposer: true,
        explicitSession: true,
      });
    });
  });

  container.querySelectorAll('[data-archive-sidebar-session]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const roomId = btn.getAttribute('data-archive-sidebar-session') || '';
      if (!roomId) return;
      handleArchiveSidebarSession(roomId);
    });
  });
}

async function createSidebarSessionCore({ kind, roleId = '', silentToast = false, focusComposer = true } = {}) {
  const effectiveKind = kind === 'dm' && roleId && roleId !== 'chief' ? 'dm' : 'assistant';
  const payload =
    effectiveKind === 'dm'
      ? { kind: 'dm', roleId: String(roleId).trim() }
      : { kind: 'assistant' };
  const res = await apiPost('/api/agent-chat/sessions', payload);
  const curRooms = getEffectiveChannelsList(store.get());
  const byId = new Map(curRooms.map((r) => [r.id, r]));

  if (Array.isArray(res?.sessions)) {
    for (const raw of res.sessions) {
      const norm = normalizeRoomContract(raw);
      if (norm && norm.id) {
        byId.set(norm.id, { ...(byId.get(norm.id) || {}), ...norm });
      }
    }
  }
  const newRoom = res?.room ? normalizeRoomContract(res.room) : null;
  if (newRoom && newRoom.id) {
    byId.set(newRoom.id, { ...(byId.get(newRoom.id) || {}), ...newRoom });
  }
  const nextRooms = normalizeRoomsList(Array.from(byId.values()));

  if (effectiveKind === 'dm' && roleId) {
    sidebarDmTreeExpanded.set(String(roleId).trim(), true);
  }

  store.set({ channelsList: nextRooms });
  window.dispatchEvent(
    new CustomEvent('homenet:channels-sync', {
      detail: {
        rooms: nextRooms,
        ...(newRoom ? { room: newRoom } : {}),
        source: 'shell',
      },
    })
  );

  if (newRoom && newRoom.id) {
    if (!silentToast) {
      toast(`已新建空白会话「${newRoom.name || '新对话'}」`, 'ok');
    }
    handleSelectChannelFromShell(newRoom.id, {
      focusComposer,
      explicitSession: true,
    });
    return newRoom;
  }
  return null;
}

async function handleCreateSidebarSession({ kind, roleId = '' } = {}) {
  if (sidebarSessionBusy) return null;
  sidebarSessionBusy = true;
  refreshSidebarChannelsDom();
  try {
    return await createSidebarSessionCore({ kind, roleId, silentToast: false, focusComposer: true });
  } catch (err) {
    toast(err?.message || '新建独立会话失败', 'danger');
    return null;
  } finally {
    sidebarSessionBusy = false;
    refreshSidebarChannelsDom();
  }
}

async function handleArchiveSidebarSession(sessionId) {
  const cleanId = String(sessionId || '').trim();
  if (!cleanId || sidebarSessionBusy) return;
  const startState = store.get();
  const startRooms = getEffectiveChannelsList(startState);
  const targetRoom = startRooms.find((r) => r.id === cleanId);
  if (!targetRoom) return;

  const isAsst = isAssistantRoom(targetRoom);
  const isDm = isDmRoom(targetRoom);
  const dmRoleId = isDm ? resolveDmRoleForRoom(targetRoom, startState)?.id || '' : '';
  const wasActive = startState.activeChannelId === cleanId;

  sidebarSessionBusy = true;
  refreshSidebarChannelsDom();
  try {
    const updated = await patchChannelRoom(cleanId, { archived: true });
    const latestState = store.get();
    const latestRooms = getEffectiveChannelsList(latestState);
    const nextRooms = normalizeRoomsList(
      latestRooms.map((r) => (r.id === cleanId ? { ...r, ...(updated || {}), archived: true } : r))
    );

    store.set({ channelsList: nextRooms });
    window.dispatchEvent(
      new CustomEvent('homenet:channels-sync', {
        detail: {
          rooms: nextRooms,
          ...(updated ? { room: updated } : {}),
          source: 'shell',
        },
      })
    );
    toast('会话已归档', 'ok');

    if (wasActive && (isAsst || isDm)) {
      const remaining = isAsst
        ? sortSidebarSessions(
            nextRooms.filter(
              (r) =>
                isAssistantRoom(r) &&
                !isInboxRoom(r) &&
                !isInboxBoundTaskRoom(r) &&
                !r.archived &&
                r.id !== cleanId
            )
          )
        : sortSidebarSessions(
            nextRooms.filter(
              (r) =>
                isDmRoom(r) &&
                !r.archived &&
                r.id !== cleanId &&
                resolveDmRoleForRoom(r, latestState)?.id === dmRoleId
            )
          );
      const shouldFocus = latestState.currentView === 'agent-chat';
      if (remaining.length > 0) {
        handleSelectChannelFromShell(remaining[0].id, {
          focusComposer: shouldFocus,
          explicitSession: true,
        });
      } else {
        await createSidebarSessionCore({
          kind: isAsst ? 'assistant' : 'dm',
          roleId: dmRoleId,
          silentToast: true,
          focusComposer: shouldFocus,
        });
      }
    }
  } catch (err) {
    toast(err?.message || '归档会话失败', 'danger');
  } finally {
    sidebarSessionBusy = false;
    refreshSidebarChannelsDom();
  }
}

function formatUnreadBadge(count) {
  const n = Math.max(0, Math.floor(Number(count || 0)));
  if (n <= 0) return '';
  return n > 99 ? '99+' : String(n);
}

function isRoomExcludedFromUnread(room) {
  return Boolean(!room || room.archived || isSubagentRoom(room) || isInboxRoom(room) || isInboxBoundTaskRoom(room));
}

function computeRoomsRunningTotal(rooms = []) {
  let total = 0;
  for (const r of Array.isArray(rooms) ? rooms : []) {
    if (isRoomExcludedFromUnread(r)) continue;
    total += Number(r.runningCount || 0) + Number(r.runningChildSubagentCount || 0);
  }
  return total;
}

function hasChannelsSummaryChanged(prevList = [], nextList = []) {
  if (prevList.length !== nextList.length) return true;
  for (let i = 0; i < nextList.length; i += 1) {
    const a = prevList[i];
    const b = nextList[i];
    if (!a || !b) return true;
    if (
      a.id !== b.id ||
      Number(a.unreadCount || 0) !== Number(b.unreadCount || 0) ||
      Number(a.runningCount || 0) !== Number(b.runningCount || 0) ||
      Number(a.runningChildSubagentCount || 0) !== Number(b.runningChildSubagentCount || 0) ||
      Number(a.pendingApprovalCount || 0) !== Number(b.pendingApprovalCount || 0) ||
      Number(a.pendingInteractionCount || 0) !== Number(b.pendingInteractionCount || 0) ||
      Boolean(a.archived) !== Boolean(b.archived) ||
      Boolean(a.settled) !== Boolean(b.settled) ||
      Boolean(a.pinned) !== Boolean(b.pinned) ||
      String(a.name || '') !== String(b.name || '')
    ) {
      return true;
    }
  }
  return false;
}

function computeTotalUnreadCount(rooms = [], state = store.get()) {
  const isVisible = document.visibilityState === 'visible';
  const isChatVisible = state.currentView === 'agent-chat' && isVisible;
  const isDrawerVisible = adOpen && isVisible;
  const activeId = state.activeChannelId || ASSISTANT_ROOM_ID;
  let total = 0;
  for (const r of Array.isArray(rooms) ? rooms : []) {
    if (isRoomExcludedFromUnread(r)) continue;
    if (isChatVisible && r.id === activeId) continue;
    if (isDrawerVisible && r.id === ASSISTANT_ROOM_ID) continue;
    total += Math.max(0, Number(r.unreadCount || 0));
  }
  return total;
}

function renderSidebarDmRowHtml(room, state) {
  const isChatView = state.currentView === 'agent-chat';
  const isActive = isChatView && state.activeChannelId === room.id;
  const runningCount = Number(room.runningCount || 0) + Number(room.runningChildSubagentCount || 0);
  const pendingCount = Number(room.pendingApprovalCount || 0) + Number(room.pendingInteractionCount || 0);
  const unreadCount = isActive ? 0 : Math.max(0, Number(room.unreadCount || 0));
  const dmRole = resolveDmRoleForRoom(room, state);
  const dispName = dmRole?.name || room.name || '私聊角色';

  return `
    <div
      class="sidebar-channel-row sidebar-dm-row ${isActive ? 'active' : ''} ${unreadCount > 0 ? 'has-unread' : ''}"
      data-channel-row="${esc(room.id)}"
    >
      <button
        type="button"
        class="sidebar-channel-main"
        data-select-sidebar-channel="${esc(room.id)}"
        title="${esc(`与 ${dispName} 1v1 私聊`)}"
      >
        <span class="sidebar-dm-av">${renderRoleAvatar(dmRole, 'xs')}</span>
        <span class="ch-name">${esc(dispName)}</span>
        ${
          unreadCount > 0
            ? `<span class="chat-sb-unread mono" title="${unreadCount} 条未读消息">${esc(formatUnreadBadge(unreadCount))}</span>`
            : runningCount > 0
              ? `<span class="ch-live-pill" title="运行中"><span class="space-pulse-dot"></span></span>`
              : pendingCount > 0
                ? `<span class="ch-warn-pill" title="有 ${pendingCount} 项待你交互/确认">待交互</span>`
                : ''
        }
      </button>
      <button
        type="button"
        class="sidebar-channel-rename-btn sidebar-dm-close-btn"
        data-sidebar-close-dm="${esc(room.id)}"
        data-dm-name="${esc(dispName)}"
        title="关闭与 ${esc(dispName)} 的私聊"
        aria-label="关闭私聊"
      >✕</button>
    </div>
  `;
}

async function ensureSidebarRolesLoaded() {
  const cur = store.get();
  if (!cur.authenticated || sidebarRolesFetching) return;
  if ((Array.isArray(cur.rolesList) && cur.rolesList.length) || adRoles.length) return;
  sidebarRolesFetching = true;
  try {
    const res = await apiGet('/api/agent-chat/roles').catch(() => null);
    const list = Array.isArray(res?.roles) ? res.roles : Array.isArray(res) ? res : [];
    if (list.length) {
      adRoles = list;
      store.set({ rolesList: list });
    }
  } catch {
    // ignore background roles load error
  } finally {
    sidebarRolesFetching = false;
  }
}

async function handleSidebarOpenRoleDm(roleId) {
  const cleanRoleId = String(roleId || '').trim();
  if (!cleanRoleId || sidebarDmOpeningRoleId) return;
  const curState = store.get();
  const sessions = getActiveDmSessionsForRole(cleanRoleId, curState);

  if (sessions.length > 0) {
    const preferred = sessions.find((r) => r.id === curState.activeChannelId) || sessions[0];
    handleSelectChannelFromShell(preferred.id, { focusComposer: true });
    return;
  }

  const rooms = getEffectiveChannelsList(curState);
  sidebarDmOpeningRoleId = cleanRoleId;
  try {
    const res = await apiPost('/api/agent-chat/dm', { roleId: cleanRoleId });
    const dmRoom = res?.room ? normalizeRoomContract(res.room) : null;
    if (!dmRoom || !dmRoom.id) {
      toast('发起 1v1 私聊失败', 'danger');
      return;
    }
    const nextRooms = normalizeRoomsList([...rooms.filter((r) => r.id !== dmRoom.id), dmRoom]);
    sidebarDmTreeExpanded.set(cleanRoleId, true);
    store.set({ channelsList: nextRooms });
    window.dispatchEvent(
      new CustomEvent('homenet:channels-sync', {
        detail: { rooms: nextRooms, room: dmRoom, source: 'shell' },
      })
    );
    handleSelectChannelFromShell(dmRoom.id, { focusComposer: true, explicitSession: true });
  } catch (err) {
    toast(err?.message || '发起 1v1 私聊失败', 'danger');
  } finally {
    sidebarDmOpeningRoleId = '';
  }
}

function renderSidebarRunningPillHtml(count = 1, titleText = '') {
  const n = Math.max(1, Number(count || 1));
  const tip = titleText || (n > 1 ? `${n} 个角色工作中` : '正在工作中');
  return `<span class="sidebar-running-pill" title="${esc(tip)}"><svg class="sidebar-running-spin" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-opacity="0.28" stroke-width="2"></circle><path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"></path></svg><span class="sidebar-running-pill-txt">${n > 1 ? `工作中 ${n}` : '工作中'}</span></span>`;
}

function renderSidebarRoleDmRowHtml(role, dmSessions, state) {
  const isChatView = state.currentView === 'agent-chat';
  const sessions = Array.isArray(dmSessions) ? dmSessions : dmSessions ? [dmSessions] : [];
  const primaryDm = sessions.find((r) => r.id === state.activeChannelId) || sessions[0] || null;
  const isActive = isRoleDmCurrentlyActive(role.id, sessions, state);
  const runningCount = sessions.reduce((acc, r) => acc + Number(r.runningCount || 0), 0);
  const pendingCount = sessions.reduce((acc, r) => acc + Number(r.pendingApprovalCount || 0), 0);
  const unreadCount = sessions.reduce((acc, r) => {
    const isCur = isChatView && r.id === state.activeChannelId;
    return acc + (isCur ? 0 : Math.max(0, Number(r.unreadCount || 0)));
  }, 0);
  const expanded = isDmRoleTreeExpanded(role.id, sessions, isActive);
  const dispName = role.name || role.id;
  const rawPreview = String(primaryDm?.lastMessagePreview || '')
    .replace(/\s+/g, ' ')
    .trim();
  const subText = rawPreview
    ? rawPreview.length > 24
      ? `${rawPreview.slice(0, 24)}…`
      : rawPreview
    : String(role.title || role.roleDesc || role.desc || '').trim() || '1v1 专属对话';
  const statusDotKind =
    runningCount > 0 ? 'running' : pendingCount > 0 ? 'approval' : unreadCount > 0 ? 'unread' : '';
  const statusBadgesHtml = [
    unreadCount > 0
      ? `<span class="chat-sb-unread mono" title="${unreadCount} 条已完成未读消息">${esc(formatUnreadBadge(unreadCount))}</span>`
      : '',
    runningCount === 0 && unreadCount === 0 && pendingCount > 0
      ? `<span class="ch-warn-pill" title="${pendingCount} 项待审批">${pendingCount}</span>`
      : '',
  ]
    .filter(Boolean)
    .join('');

  return `
    <div
      class="sidebar-channel-row sidebar-dm-row sidebar-dm-role-row ${isActive ? 'active' : ''} ${unreadCount > 0 ? 'has-unread' : ''} ${runningCount > 0 ? 'is-running' : ''} ${pendingCount > 0 ? 'has-approval' : ''}"
      data-dm-role-row="${esc(role.id)}"
    >
      <button
        type="button"
        class="sidebar-channel-main"
        data-sidebar-dm-role="${esc(role.id)}"
        title="${esc(`${dispName}${runningCount > 0 ? ' · 工作中' : ''}${subText ? ' · ' + subText : ''}`)}"
      >
        <span class="sidebar-dm-role-av">
          ${renderRoleAvatar(role, 'xs')}
          ${
            statusDotKind
              ? `<span class="sidebar-dm-role-dot is-${statusDotKind}" aria-hidden="true"></span>`
              : ''
          }
        </span>
        <span class="sidebar-dm-role-meta">
          <span class="sidebar-dm-role-top">
            <span class="sidebar-dm-role-name">${esc(dispName)}</span>
          </span>
        </span>
        ${statusBadgesHtml ? `<span class="sidebar-dm-role-badges">${statusBadgesHtml}</span>` : ''}
      </button>
    </div>
  `;
}

function countVisibleSidebarChannels(state = store.get()) {
  const allRooms = getEffectiveChannelsList(state);
  return allRooms.filter(
    (r) => !isAssistantRoom(r) && !isSubagentRoom(r) && !isInboxBoundTaskRoom(r) && !r.archived && !isDmRoom(r)
  ).length;
}

function renderSidebarChannelsInnerHtml(state = store.get()) {
  const allRooms = getEffectiveChannelsList(state);
  const nonAssistant = allRooms.filter((r) => !isAssistantRoom(r) && !isSubagentRoom(r) && !isInboxBoundTaskRoom(r));
  const q = sidebarChannelQuery.trim().toLowerCase();
  const knownRoles =
    Array.isArray(state?.rolesList) && state.rolesList.length
      ? state.rolesList
      : Array.isArray(adRoles) && adRoles.length
        ? adRoles
        : [];
  if (!knownRoles.length && state?.authenticated) {
    ensureSidebarRolesLoaded();
  }

  const sortChannels = (arr) => sortSidebarSessions(arr);

  const matchesQuery = (r) => {
    if (!q) return true;
    const dmRole = isDmRoom(r) ? resolveDmRoleForRoom(r, state) : null;
    return (
      String(r.name || '').toLowerCase().includes(q) ||
      String(r.topic || r.description || '').toLowerCase().includes(q) ||
      String(dmRole?.name || '').toLowerCase().includes(q) ||
      String(dmRole?.id || '').toLowerCase().includes(q)
    );
  };

  const allActiveDms = sortChannels(
    nonAssistant.filter((r) => !r.archived && isDmRoom(r))
  );
  const allDmSessionsByRoleId = new Map();
  for (const dm of allActiveDms) {
    const dmRole = resolveDmRoleForRoom(dm, state);
    if (!dmRole?.id) continue;
    if (!allDmSessionsByRoleId.has(dmRole.id)) {
      allDmSessionsByRoleId.set(dmRole.id, []);
    }
    allDmSessionsByRoleId.get(dmRole.id).push(dm);
  }
  const activeDms = q ? allActiveDms.filter(matchesQuery) : allActiveDms;
  const dmSessionsByRoleId = new Map();
  for (const dm of activeDms) {
    const dmRole = resolveDmRoleForRoom(dm, state);
    if (!dmRole?.id) continue;
    if (!dmSessionsByRoleId.has(dmRole.id)) {
      dmSessionsByRoleId.set(dmRole.id, []);
    }
    dmSessionsByRoleId.get(dmRole.id).push(dm);
  }

  const directRoles = knownRoles.filter((r) => {
    if (!r || !r.id || r.id === 'chief' || r.enabled === false) return false;
    if (!q) return true;
    return (
      String(r.name || '').toLowerCase().includes(q) ||
      String(r.id || '').toLowerCase().includes(q) ||
      String(r.title || '').toLowerCase().includes(q) ||
      String(r.roleDesc || r.desc || '').toLowerCase().includes(q) ||
      dmSessionsByRoleId.has(r.id)
    );
  });
  const directRoleIdSet = new Set(directRoles.map((r) => r.id));
  const extraDms = activeDms.filter((dm) => {
    const dmRole = resolveDmRoleForRoom(dm, state);
    return !dmRole?.id || !directRoleIdSet.has(dmRole.id);
  });

  const activeRegular = sortChannels(
    nonAssistant.filter((r) => !r.archived && !isDmRoom(r) && !isSpawnedChannel(r) && matchesQuery(r))
  );
  const activeSpawned = sortChannels(
    nonAssistant.filter((r) => !r.archived && !isDmRoom(r) && isSpawnedChannel(r) && matchesQuery(r))
  );
  const archivedList = sortChannels(
    nonAssistant.filter((r) => Boolean(r.archived) && !isDmRoom(r) && matchesQuery(r))
  );

  const totalVisibleChannels = nonAssistant.filter((r) => !r.archived && !isDmRoom(r)).length;
  const hasManyChannels = totalVisibleChannels >= 8 || Boolean(sidebarChannelQuery);
  const showFilter = hasManyChannels;

  let groupsHtml = '';
  if (!directRoles.length && !activeDms.length && !activeRegular.length && !activeSpawned.length && !archivedList.length) {
    groupsHtml = `<div class="sidebar-channels-empty">${q ? '无匹配会话' : '暂无频道，点击右上新建'}</div>`;
  } else {
    if (activeRegular.length) {
      groupsHtml += `
        <div class="sidebar-ch-group">
          ${activeSpawned.length > 0 ? '<div class="sidebar-ch-subhead">常驻频道</div>' : ''}
          ${activeRegular.map((r) => renderSidebarChannelRowHtml(r, state, false)).join('')}
        </div>
      `;
    }
    if (activeSpawned.length) {
      groupsHtml += `
        <div class="sidebar-ch-group">
          <div class="sidebar-ch-subhead is-spawn">✦ 助理派生</div>
          ${activeSpawned.map((r) => renderSidebarChannelRowHtml(r, state, true)).join('')}
        </div>
      `;
    }
    if (directRoles.length || extraDms.length) {
      const rolesExpanded = sidebarRolesExpanded || Boolean(q);
      groupsHtml += `
        <div class="sidebar-ch-group is-dm-group${rolesExpanded ? '' : ' is-collapsed'}">
          <button
            type="button"
            class="sidebar-ch-subhead is-dm sidebar-archived-toggle sidebar-roles-toggle${rolesExpanded ? ' is-expanded' : ''}"
            data-toggle-sidebar-roles="1"
            aria-expanded="${rolesExpanded ? 'true' : 'false'}"
          >
            <span class="sidebar-roles-toggle-l">
              <span class="sidebar-roles-chev" aria-hidden="true">${rolesExpanded ? '▾' : '▸'}</span>
              <span>专长角色</span>
            </span>
            <span class="sidebar-dm-count mono">${directRoles.length + extraDms.length}</span>
          </button>
          <div class="sidebar-dm-role-list${rolesExpanded ? '' : ' is-collapsed'}"${rolesExpanded ? '' : ' hidden'}>
            ${directRoles
              .map((role) =>
                renderSidebarRoleDmRowHtml(
                  role,
                  dmSessionsByRoleId.get(role.id) || (q ? allDmSessionsByRoleId.get(role.id) || [] : []),
                  state
                )
              )
              .join('')}
            ${extraDms.map((r) => renderSidebarDmRowHtml(r, state)).join('')}
          </div>
        </div>
      `;
    }
    if (archivedList.length) {
      groupsHtml += `
        <div class="sidebar-ch-group is-archived-group">
          <button
            type="button"
            class="sidebar-archived-toggle"
            id="btnToggleArchivedChannels"
            aria-expanded="${String(sidebarArchivedExpanded)}"
          >
            <span>${sidebarArchivedExpanded ? '▾' : '▸'} 已归档 (${archivedList.length})</span>
          </button>
          ${
            sidebarArchivedExpanded
              ? `<div class="sidebar-archived-list">${archivedList
                  .map((r) => renderSidebarChannelRowHtml(r, state, isSpawnedChannel(r)))
                  .join('')}</div>`
              : ''
          }
        </div>
      `;
    }
  }

  return `
    ${
      showFilter
        ? `
      <div class="sidebar-channel-filter-wrap${hasManyChannels ? ' has-many-channels' : ''}">
        <input
          type="text"
          id="sidebarChannelFilter"
          class="sidebar-channel-filter"
          placeholder="过滤 #频道…"
          value="${esc(sidebarChannelQuery)}"
          aria-label="过滤频道列表"
        />
      </div>
    `
        : ''
    }
    <div class="sidebar-channels-scroll" id="sidebarChannelsScroll">
      ${groupsHtml}
    </div>
  `;
}

async function commitSidebarOrDrawerRename(roomId, rawNextName) {
  const cleanName = String(rawNextName || '').trim();
  const curRooms = getEffectiveChannelsList();
  const existing = curRooms.find((r) => r.id === roomId);
  if (!roomId || !cleanName || (existing && existing.name === cleanName)) {
    sidebarRenamingRoomId = '';
    sidebarRenamingDraft = '';
    adEditingSpawnCardKey = '';
    adEditingSpawnDraft = '';
    refreshSidebarChannelsDom();
    if (adOpen) renderAssistantDrawerStream();
    return;
  }
  if (sidebarRenamingBusy) return;
  sidebarRenamingBusy = true;
  try {
    const updated = await patchChannelRoom(roomId, { name: cleanName });
    sidebarRenamingRoomId = '';
    sidebarRenamingDraft = '';
    adEditingSpawnCardKey = '';
    adEditingSpawnDraft = '';
    if (updated) {
      const nextRooms = curRooms.map((r) => (r.id === updated.id ? { ...r, ...updated } : r));
      if (!nextRooms.some((r) => r.id === updated.id)) nextRooms.push(updated);
      adMessages = adMessages.map((m) =>
        m?.spawnedChannel?.roomId === updated.id
          ? { ...m, spawnedChannel: { ...m.spawnedChannel, name: updated.name } }
          : m
      );
      store.set({ channelsList: nextRooms });
      window.dispatchEvent(
        new CustomEvent('homenet:channels-sync', {
          detail: { rooms: nextRooms, room: updated, source: 'shell' },
        })
      );
      toast(`已重命名频道为 #${updated.name}`, 'ok');
    }
    refreshSidebarChannelsDom();
    if (adOpen) renderAssistantDrawerStream();
  } catch (err) {
    toast(err?.message || '重命名频道失败', 'danger');
  } finally {
    sidebarRenamingBusy = false;
  }
}

function openDisbandChannelConfirmModal(roomId, roomName) {
  if (!roomId || roomId === ASSISTANT_ROOM_ID) return;
  openModal({
    title: `解散频道 #${roomName}`,
    width: 440,
    contentHtml: `
      <div class="ac-disband-confirm">
        <p class="ac-disband-warn">解散后仅删除本频道聊天记录；已生成的产物与上传文件仍完整保存在磁盘/外置存储和「产物管理」库中，绝不被删除。</p>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
          <button type="button" class="ac-btn subtle sm" id="btnCancelDisbandRoom">取消</button>
          <button type="button" class="ac-btn danger sm" id="btnConfirmDisbandRoom">确认解散</button>
        </div>
      </div>
    `,
    onMount(modalEl) {
      modalEl.querySelector('#btnCancelDisbandRoom')?.addEventListener('click', () => closeModal());
      const confirmBtn = modalEl.querySelector('#btnConfirmDisbandRoom');
      confirmBtn?.addEventListener('click', async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = '解散中…';
        const finalizeDisband = (ghostNotFound = false) => {
          rememberRecentlyDeletedRoom(roomId);
          markUnreadRoomsLocalMutation();
          const curState = store.get();
          const nextRooms = getEffectiveChannelsList(curState).filter((r) => r.id !== roomId);
          const fallbackId =
            nextRooms.find((r) => isAssistantRoom(r) && !isInboxRoom(r) && !isInboxBoundTaskRoom(r))?.id ||
            ASSISTANT_ROOM_ID;
          store.set({
            channelsList: nextRooms,
            activeChannelId: fallbackId,
          });
          window.dispatchEvent(
            new CustomEvent('homenet:channels-sync', {
              detail: { rooms: nextRooms, deletedRoomId: roomId, source: 'shell' },
            })
          );
          refreshSidebarChannelsDom();
          closeModal();
          toast(
            ghostNotFound
              ? `频道 #${roomName} 已不存在，已从列表移除`
              : `已解散频道 #${roomName}（历史产物已保留）`,
            'info'
          );
          handleSelectChannelFromShell(fallbackId, { focusComposer: false });
        };
        try {
          await apiDelete(`/api/agent-chat/rooms/${encodeURIComponent(roomId)}`);
          finalizeDisband(false);
        } catch (err) {
          if (isRoomNotFoundError(err)) {
            finalizeDisband(true);
            return;
          }
          confirmBtn.disabled = false;
          confirmBtn.textContent = '确认解散';
          toast(err?.message || '解散频道失败', 'danger');
        }
      });
    },
  });
}

const LAST_ASSISTANT_SESSION_STORAGE_KEY = 'kuro_ac_last_assistant_session_id';

function readLastAssistantSessionId() {
  try {
    return String(localStorage.getItem(LAST_ASSISTANT_SESSION_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

function resolvePreferredAssistantSessionId(state = store.get()) {
  const asstSessions = getActiveAssistantSessions(state);
  const curActiveId = String(state?.activeChannelId || '').trim();
  if (curActiveId && asstSessions.some((r) => r.id === curActiveId)) {
    return curActiveId;
  }
  const rememberedId = readLastAssistantSessionId();
  if (rememberedId && asstSessions.some((r) => r.id === rememberedId)) {
    return rememberedId;
  }
  if (asstSessions.length > 0) {
    const latest = [...asstSessions].sort(
      (a, b) =>
        (Date.parse(b.updatedAt || b.createdAt || '') || 0) -
        (Date.parse(a.updatedAt || a.createdAt || '') || 0)
    )[0];
    if (latest?.id) return latest.id;
  }
  return ASSISTANT_ROOM_ID;
}

function handleSelectChannelFromShell(
  roomId,
  { focusComposer = false, jumpMsgId = '', focusMessageId = '', explicitSession = false } = {}
) {
  if (!roomId) return;
  const effectiveFocusMsgId = String(focusMessageId || jumpMsgId || '').trim();
  const cur = store.get();
  closeSettings(true);
  closeTopbarNotifPopover();
  hideNavFloatTip();
  hideRichTooltip();
  document.getElementById('appShell')?.classList.remove('mobile-nav-open');
  document.getElementById('sidebarScrim')?.classList.remove('open');

  if (adOpen) {
    closeAssistantDrawer();
  }

  // Optimistically clear unread badge on selected room immediately
  const existingRooms = getEffectiveChannelsList(cur);
  // When clicking pinned 主助理 · 小黑 without explicitSession, restore the most recently active non-archived, non-inbox assistant session
  if (!explicitSession && roomId === ASSISTANT_ROOM_ID) {
    const preferredAsstId = resolvePreferredAssistantSessionId(cur);
    if (preferredAsstId) roomId = preferredAsstId;
  }
  const targetRoom = existingRooms.find((r) => r.id === roomId);
  if (
    targetRoom &&
    isAssistantRoom(targetRoom) &&
    !isInboxRoom(targetRoom) &&
    !isInboxBoundTaskRoom(targetRoom) &&
    !isSubagentRoom(targetRoom) &&
    !targetRoom.archived
  ) {
    safeSetStorage(LAST_ASSISTANT_SESSION_STORAGE_KEY, targetRoom.id);
  }
  const clearedRooms =
    targetRoom && Number(targetRoom.unreadCount || 0) > 0
      ? existingRooms.map((r) => (r.id === roomId ? { ...r, unreadCount: 0 } : r))
      : null;
  if (clearedRooms) {
    markUnreadRoomsLocalMutation();
  }

  if (cur.currentView === 'agent-chat') {
    store.set({
      activeChannelId: roomId,
      ...(clearedRooms ? { channelsList: clearedRooms } : {}),
    });
    window.dispatchEvent(
      new CustomEvent('homenet:select-channel', {
        detail: {
          roomId,
          focusComposer,
          jumpMsgId: effectiveFocusMsgId,
          focusMessageId: effectiveFocusMsgId,
          explicitSession,
        },
      })
    );
  } else {
    if (clearedRooms) store.set({ channelsList: clearedRooms });
    store.navigate('agent-chat', {
      roomId,
      focusComposer,
      jumpMsgId: effectiveFocusMsgId,
      focusMessageId: effectiveFocusMsgId,
      explicitSession,
    });
  }
}

/* ============================================================================
 * Top-Right Assistant Notification / Follow-up Center (`/api/assistant/notifications`)
 * ============================================================================ */
const NOTIF_TRIAGE_TIERS = [
  { key: 'action_required', label: '必须处理', dot: '🔴', cls: 'action' },
  { key: 'alert', label: '告警', dot: '🟠', cls: 'alert' },
  { key: 'notice', label: '通知', dot: '🔵', cls: 'notice' },
];
const NOTIF_TRIAGE_MAP = Object.fromEntries(NOTIF_TRIAGE_TIERS.map((t) => [t.key, t]));

function isHighSeverityNotif(item) {
  const sev = String(item?.severity || '').toLowerCase();
  return sev === 'high' || sev === 'critical' || sev === 'danger' || sev === 'urgent';
}

function normalizeNotifTriageLevel(item) {
  const explicit = String(item?.triageLevel || item?.triage_level || '').trim().toLowerCase();
  if (explicit === 'action_required' || explicit === 'alert' || explicit === 'notice') {
    return explicit;
  }
  const kind = String(item?.kind || '').trim().toLowerCase();
  const sev = String(item?.severity || '').trim().toLowerCase();
  if (kind === 'proposal' || kind.includes('proposal') || isHighSeverityNotif(item)) {
    return 'action_required';
  }
  if (kind === 'open_loop' || kind.includes('loop') || sev === 'medium' || sev === 'warn' || sev === 'warning') {
    return 'alert';
  }
  return 'notice';
}

function normalizeNotifItem(raw) {
  if (!raw || typeof raw !== 'object' || !raw.key) return null;
  const resolvedStatus = String(raw.resolvedStatus || raw.resolved_status || '').trim().toLowerCase();
  return {
    ...raw,
    key: String(raw.key),
    triageLevel: normalizeNotifTriageLevel(raw),
    resolvedStatus: resolvedStatus === 'done' || resolvedStatus === 'dismissed' ? resolvedStatus : '',
    resolvedAt: raw.resolvedAt || raw.resolved_at || null,
    unread: Boolean(raw.unread),
  };
}

function resolveNotifSourceMeta(item) {
  const src = String(item?.source || '').toLowerCase();
  const kind = String(item?.kind || '').toLowerCase();
  const explicitLabel = String(item?.sourceLabel || '').trim();
  if (src.includes('mail') || src.includes('email') || kind.includes('mail')) {
    return { label: explicitLabel || '重要邮件', cls: 'mail' };
  }
  if (src.includes('proposal') || kind.includes('proposal')) {
    return { label: explicitLabel || '待确认提案', cls: 'proposal' };
  }
  if (src.includes('ledger') || src.includes('finance') || kind.includes('ledger')) {
    return { label: explicitLabel || '记账动态', cls: 'ledger' };
  }
  if (src.includes('followup') || src.includes('todo') || src.includes('loop') || kind.includes('followup') || kind.includes('loop')) {
    return { label: explicitLabel || '待跟进事项', cls: 'followup' };
  }
  if (
    src.includes('infra') ||
    src.includes('pve') ||
    src.includes('vps') ||
    src.includes('mesh') ||
    src.includes('gateway') ||
    src.includes('alert') ||
    kind.includes('infra')
  ) {
    return { label: explicitLabel || '基础设施', cls: 'infra' };
  }
  return { label: explicitLabel || '重要通知', cls: 'default' };
}

function recomputeNotifCountsLocally() {
  let unread = 0;
  let highUnread = 0;
  let actionRequiredCount = 0;
  let alertCount = 0;
  let noticeCount = 0;
  let unreadActionRequiredCount = 0;
  let unreadAlertCount = 0;
  let unreadNoticeCount = 0;
  for (const it of notifItems) {
    if (!it) continue;
    const tier = normalizeNotifTriageLevel(it);
    if (tier === 'action_required') {
      actionRequiredCount += 1;
      if (it.unread) unreadActionRequiredCount += 1;
    } else if (tier === 'alert') {
      alertCount += 1;
      if (it.unread) unreadAlertCount += 1;
    } else {
      noticeCount += 1;
      if (it.unread) unreadNoticeCount += 1;
    }
    if (it.unread) {
      unread += 1;
      if (tier === 'action_required' || isHighSeverityNotif(it)) highUnread += 1;
    }
  }
  notifUnreadCount = unread;
  notifHighUnreadCount = highUnread;
  notifActionRequiredCount = actionRequiredCount;
  notifAlertCount = alertCount;
  notifNoticeCount = noticeCount;
  notifUnreadActionRequiredCount = unreadActionRequiredCount;
  notifUnreadAlertCount = unreadAlertCount;
  notifUnreadNoticeCount = unreadNoticeCount;
  notifBadgeCount = unreadActionRequiredCount + unreadAlertCount;
  notifTotalCount = notifItems.length;
}

function applyNotifPayload(res) {
  if (!res || typeof res !== 'object') return;
  if (Array.isArray(res.items)) {
    const activeList = [];
    const mixedResolved = [];
    for (const raw of res.items) {
      const norm = normalizeNotifItem(raw);
      if (!norm) continue;
      if (norm.resolvedStatus === 'done' || norm.resolvedStatus === 'dismissed') {
        mixedResolved.push(norm);
      } else {
        activeList.push(norm);
      }
    }
    notifItems = activeList;
    if (Array.isArray(res.resolvedItems)) {
      const seen = new Set();
      const resolvedList = [];
      for (const raw of [...res.resolvedItems, ...mixedResolved]) {
        const norm = normalizeNotifItem(raw);
        if (!norm || seen.has(norm.key)) continue;
        if (!norm.resolvedStatus) norm.resolvedStatus = 'done';
        seen.add(norm.key);
        resolvedList.push(norm);
      }
      notifResolvedItems = resolvedList;
    } else if (mixedResolved.length) {
      const seen = new Set(mixedResolved.map((it) => it.key));
      notifResolvedItems = [...mixedResolved, ...notifResolvedItems.filter((it) => !seen.has(it.key))];
    }
  } else if (Array.isArray(res.resolvedItems)) {
    const seen = new Set();
    const resolvedList = [];
    for (const raw of res.resolvedItems) {
      const norm = normalizeNotifItem(raw);
      if (!norm || seen.has(norm.key)) continue;
      if (!norm.resolvedStatus) norm.resolvedStatus = 'done';
      seen.add(norm.key);
      resolvedList.push(norm);
    }
    notifResolvedItems = resolvedList;
  }

  recomputeNotifCountsLocally();

  if (Number.isFinite(Number(res.actionRequiredCount))) {
    notifActionRequiredCount = Math.max(0, Number(res.actionRequiredCount));
  }
  if (Number.isFinite(Number(res.alertCount))) {
    notifAlertCount = Math.max(0, Number(res.alertCount));
  }
  if (Number.isFinite(Number(res.noticeCount))) {
    notifNoticeCount = Math.max(0, Number(res.noticeCount));
  }
  if (Number.isFinite(Number(res.unreadActionRequiredCount))) {
    notifUnreadActionRequiredCount = Math.max(0, Number(res.unreadActionRequiredCount));
  }
  if (Number.isFinite(Number(res.unreadAlertCount))) {
    notifUnreadAlertCount = Math.max(0, Number(res.unreadAlertCount));
  }
  if (Number.isFinite(Number(res.unreadNoticeCount))) {
    notifUnreadNoticeCount = Math.max(0, Number(res.unreadNoticeCount));
  }
  if (Number.isFinite(Number(res.unreadCount))) {
    notifUnreadCount = Math.max(0, Number(res.unreadCount));
  }
  if (Number.isFinite(Number(res.highUnreadCount))) {
    notifHighUnreadCount = Math.max(0, Number(res.highUnreadCount));
  }
  if (Number.isFinite(Number(res.totalCount))) {
    notifTotalCount = Math.max(notifItems.length, Number(res.totalCount));
  }
  if (Number.isFinite(Number(res.badgeCount))) {
    notifBadgeCount = Math.max(0, Number(res.badgeCount));
  } else {
    notifBadgeCount = notifUnreadActionRequiredCount + notifUnreadAlertCount;
  }
}

function syncSidebarInboxBadge(state = store.get()) {
  const inboxNavBtn = document.getElementById('navChatInbox');
  const inboxBadgeEl = document.getElementById('sidebarInboxBadge');
  if (!inboxNavBtn && !inboxBadgeEl) return;

  const isInboxActive = isInboxCurrentlyActive(state);
  const unreadNotifs = Math.max(0, Number(notifUnreadCount || 0));
  const pendingCount = Math.max(unreadNotifs, Math.max(0, Number(notifBadgeCount || 0)));
  const urgentCount = Math.max(0, Number(notifUnreadActionRequiredCount || 0));

  if (inboxNavBtn) {
    inboxNavBtn.classList.toggle('active', isInboxActive);
    inboxNavBtn.classList.toggle('has-unread', pendingCount > 0);
    inboxNavBtn.classList.toggle('has-urgent', urgentCount > 0);
    inboxNavBtn.title =
      pendingCount > 0
        ? `收件箱 · ${pendingCount} 条待处理/未读动态${urgentCount > 0 ? `（含 ${urgentCount} 条高危）` : ''}`
        : '收件箱 · 动态与告警流';
  }
  if (inboxBadgeEl) {
    if (pendingCount > 0) {
      inboxBadgeEl.textContent = formatUnreadBadge(pendingCount);
      inboxBadgeEl.title = `${pendingCount} 条待处理或未读动态`;
      inboxBadgeEl.classList.toggle('is-urgent', urgentCount > 0);
      inboxBadgeEl.style.display = 'inline-flex';
    } else {
      inboxBadgeEl.textContent = '';
      inboxBadgeEl.classList.remove('is-urgent');
      inboxBadgeEl.style.display = 'none';
    }
  }
}

let unreadScheduleResultsCount = 0;

function setUnreadScheduleResultsCount(rawCount, { syncStore = true } = {}) {
  const next = Math.max(0, Number.isFinite(Number(rawCount)) ? Math.floor(Number(rawCount)) : 0);
  unreadScheduleResultsCount = next;
  if (syncStore) {
    const curState = store.get();
    const curAi = curState.aiSummary || {};
    if (Number(curAi.unreadScheduleResultsCount ?? -1) !== next) {
      store.set({
        aiSummary: {
          ...curAi,
          unreadScheduleResultsCount: next,
        },
      });
      return;
    }
  }
  if (shellMounted) {
    syncSidebarSchedulesBadge(store.get());
  }
}

function syncSidebarSchedulesBadge(state = store.get()) {
  const schedNavBtn = document.getElementById('navChatSchedules');
  const schedBadgeEl =
    document.getElementById('sidebarSchedulesBadge') ||
    document.querySelector('[data-nav-badge="agent-schedules"]');
  if (!schedNavBtn && !schedBadgeEl) return;

  const storeCount = state?.aiSummary?.unreadScheduleResultsCount;
  const unread = Math.max(
    0,
    Number.isFinite(Number(storeCount)) ? Number(storeCount) : Number(unreadScheduleResultsCount || 0)
  );

  if (schedNavBtn) {
    schedNavBtn.classList.toggle('has-unread', unread > 0);
    schedNavBtn.classList.toggle('has-urgent', unread > 0);
    schedNavBtn.title = unread > 0 ? `定时任务 · ${unread} 条未读执行结果` : '定时任务';
  }
  if (schedBadgeEl) {
    if (unread > 0) {
      schedBadgeEl.textContent = formatUnreadBadge(unread);
      schedBadgeEl.title = `${unread} 条未读定时任务结果`;
      schedBadgeEl.classList.add('is-urgent');
      schedBadgeEl.style.display = 'inline-flex';
    } else {
      schedBadgeEl.textContent = '';
      schedBadgeEl.style.display = 'none';
    }
  }
}

function syncTopbarNotifBadge() {
  const btn = document.getElementById('btnTopbarNotif');
  const badge = document.getElementById('topbarNotifBadge');
  const badgeCnt = Math.max(0, Number(notifBadgeCount || 0));
  const urgentUnread = Math.max(0, Number(notifUnreadActionRequiredCount || 0));
  const activeCnt = notifItems.length;

  if (btn) {
    btn.classList.toggle('active', notifOpen);
    btn.classList.toggle('has-unread', badgeCnt > 0);
    btn.classList.toggle('has-urgent', urgentUnread > 0);
    btn.setAttribute('aria-expanded', String(notifOpen));
    btn.title =
      badgeCnt > 0
        ? `小黑待处理中心 · ${badgeCnt} 条未读必办/告警${urgentUnread > 0 ? `（含 ${urgentUnread} 条必须处理）` : ''}`
        : activeCnt > 0
          ? `小黑待处理中心 · ${activeCnt} 条待处理`
          : '小黑待处理中心';
  }
  if (badge) {
    if (badgeCnt > 0) {
      badge.textContent = formatUnreadBadge(badgeCnt);
      badge.style.display = 'inline-flex';
      badge.classList.toggle('is-urgent', urgentUnread > 0);
    } else {
      badge.textContent = '';
      badge.style.display = 'none';
      badge.classList.remove('is-urgent');
    }
  }
  syncSidebarInboxBadge();
}

function renderTopbarNotifCardHtml(item, { resolved = false } = {}) {
  const key = String(item?.key || '');
  const tierKey = normalizeNotifTriageLevel(item);
  const tierMeta = NOTIF_TRIAGE_MAP[tierKey] || NOTIF_TRIAGE_MAP.notice;
  const isUnread = !resolved && Boolean(item?.unread);
  const isAction = tierKey === 'action_required';
  const isAlert = tierKey === 'alert';
  const srcMeta = resolveNotifSourceMeta(item);
  const occ = Math.max(1, Number(item?.occurrenceCount || 1));
  const ts = resolved ? item?.resolvedAt || item?.createdAt : item?.createdAt;
  const relTime = ts ? fmtRelative(ts) : '刚刚';
  const isOpening = Boolean(notifOpeningKey && notifOpeningKey === key);
  const isBusy = notifBusyKeys.has(key) || notifClearing;
  const hasRoom = Boolean(item?.roomId);
  const footerText = isOpening
    ? '正在打开会话…'
    : hasRoom
      ? '继续会话 →'
      : '进入专属会话 →';

  const cardClasses = [
    'topbar-notif-card',
    `tier-${tierMeta.cls}`,
    isUnread ? 'is-unread' : '',
    isAction && !resolved ? 'is-high' : '',
    isAlert && !resolved ? 'is-alert' : '',
    resolved ? 'is-resolved' : '',
    isOpening ? 'is-opening' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const actionsHtml = resolved
    ? `
      <span class="topbar-notif-status-pill ${item?.resolvedStatus === 'dismissed' ? 'is-dismissed' : 'is-done'}">
        ${item?.resolvedStatus === 'dismissed' ? '已忽略' : '已完成'}
      </span>
      <button
        type="button"
        class="topbar-notif-card-btn is-reopen"
        data-notif-resolve="${esc(key)}"
        data-resolution="reopen"
        title="重新放回待处理"
        ${isBusy ? 'disabled' : ''}
      >重新打开</button>
    `
    : `
      <button
        type="button"
        class="topbar-notif-card-btn is-done"
        data-notif-resolve="${esc(key)}"
        data-resolution="done"
        title="标记为已完成"
        ${isBusy ? 'disabled' : ''}
      >✓ 已完成</button>
      <button
        type="button"
        class="topbar-notif-card-btn is-dismiss"
        data-notif-resolve="${esc(key)}"
        data-resolution="dismissed"
        title="忽略此事项"
        ${isBusy ? 'disabled' : ''}
      >✕ 忽略</button>
    `;

  return `
    <div
      class="${cardClasses}"
      role="button"
      tabindex="0"
      data-notif-open="${esc(key)}"
      aria-busy="${String(isOpening || isBusy)}"
    >
      <div class="topbar-notif-meta">
        ${isUnread ? '<span class="topbar-notif-unread-dot" title="未读" aria-label="未读"></span>' : ''}
        <span class="topbar-notif-tier-pill tier-${tierMeta.cls}">
          <span class="topbar-notif-tier-dot" aria-hidden="true"></span>${esc(tierMeta.label)}
        </span>
        <span class="topbar-notif-source-pill src-${srcMeta.cls}">${esc(srcMeta.label)}</span>
        ${occ > 1 ? `<span class="topbar-notif-occ-pill mono" title="累计触发 ${occ} 次">×${esc(String(occ))}</span>` : ''}
        <span class="topbar-notif-time mono">${esc(relTime)}</span>
      </div>
      <div class="topbar-notif-title">${esc(item?.title || '小黑重要提醒')}</div>
      ${item?.summary ? `<div class="topbar-notif-summary">${esc(item.summary)}</div>` : ''}
      ${item?.reason ? `<div class="topbar-notif-reason">${esc(item.reason)}</div>` : ''}
      <div class="topbar-notif-foot">
        <span class="topbar-notif-foot-hint">${esc(footerText)}</span>
        <div class="topbar-notif-foot-actions">${actionsHtml}</div>
      </div>
    </div>
  `;
}

function renderTopbarNotifPopover() {
  const pop = document.getElementById('topbarNotifPopover');
  if (!pop) return;

  const activeCnt = notifItems.length;
  const resolvedCnt = notifResolvedItems.length;
  const activeTab = notifTab === 'resolved' ? 'resolved' : 'active';
  const tierFilter =
    notifTierFilter === 'action_required' || notifTierFilter === 'alert' || notifTierFilter === 'notice'
      ? notifTierFilter
      : 'all';

  let bodyHtml = '';
  if (notifLoading && !activeCnt && !resolvedCnt) {
    bodyHtml = `
      <div class="topbar-notif-empty">
        <div class="topbar-notif-empty-title">正在同步待处理事项…</div>
      </div>
    `;
  } else if (activeTab === 'resolved') {
    if (!resolvedCnt) {
      bodyHtml = `
        <div class="topbar-notif-empty">
          <div class="topbar-notif-empty-ic" aria-hidden="true">${BELL_ICO_SVG}</div>
          <div class="topbar-notif-empty-title">暂无已结束记录</div>
          <div class="topbar-notif-empty-desc">已完成或忽略的事项会保留在这里，随时可重新打开</div>
        </div>
      `;
    } else {
      bodyHtml = notifResolvedItems.map((it) => renderTopbarNotifCardHtml(it, { resolved: true })).join('');
    }
  } else {
    const filteredActive =
      tierFilter === 'all' ? notifItems : notifItems.filter((it) => normalizeNotifTriageLevel(it) === tierFilter);
    if (!filteredActive.length) {
      const emptyTierMeta = tierFilter !== 'all' ? NOTIF_TRIAGE_MAP[tierFilter] : null;
      bodyHtml = `
        <div class="topbar-notif-empty">
          <div class="topbar-notif-empty-ic" aria-hidden="true">${BELL_ICO_SVG}</div>
          <div class="topbar-notif-empty-title">${emptyTierMeta ? `暂无「${esc(emptyTierMeta.label)}」事项` : '暂无待处理事项'}</div>
          <div class="topbar-notif-empty-desc">小黑正在按你的关注清单静默值守，点击事项进入会话不会自动消除</div>
          ${
            emptyTierMeta && activeCnt > 0
              ? `<button type="button" class="topbar-notif-switch-all" data-notif-reset-tier="1">查看全部 ${activeCnt} 条待处理</button>`
              : ''
          }
        </div>
      `;
    } else if (tierFilter === 'all') {
      const sections = [];
      for (const tier of NOTIF_TRIAGE_TIERS) {
        const groupItems = notifItems.filter((it) => normalizeNotifTriageLevel(it) === tier.key);
        if (!groupItems.length) continue;
        const collapsed = notifCollapsedTiers.has(tier.key);
        const unreadInTier = groupItems.filter((it) => it.unread).length;
        sections.push(`
          <section class="topbar-notif-tier-group tier-${tier.cls} ${collapsed ? 'is-collapsed' : ''}">
            <button
              type="button"
              class="topbar-notif-tier-head"
              data-notif-toggle-tier="${tier.key}"
              aria-expanded="${String(!collapsed)}"
            >
              <span class="topbar-notif-tier-head-left">
                <span class="topbar-notif-tier-emoji" aria-hidden="true">${tier.dot}</span>
                <span class="topbar-notif-tier-head-label">${esc(tier.label)}</span>
                <span class="topbar-notif-tier-head-cnt mono">${groupItems.length}</span>
                ${unreadInTier > 0 ? `<span class="topbar-notif-tier-unread mono">${unreadInTier} 未读</span>` : ''}
              </span>
              <span class="topbar-notif-tier-chev" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
            </button>
            ${
              collapsed
                ? ''
                : `<div class="topbar-notif-tier-body">${groupItems.map((it) => renderTopbarNotifCardHtml(it, { resolved: false })).join('')}</div>`
            }
          </section>
        `);
      }
      bodyHtml = sections.join('');
    } else {
      bodyHtml = filteredActive.map((it) => renderTopbarNotifCardHtml(it, { resolved: false })).join('');
    }
  }

  const headPillCls =
    notifUnreadActionRequiredCount > 0 || notifActionRequiredCount > 0
      ? 'is-urgent'
      : notifBadgeCount > 0 || activeCnt > 0
        ? 'has-unread'
        : '';
  const headPillText =
    activeCnt > 0
      ? notifUnreadActionRequiredCount > 0
        ? `${notifUnreadActionRequiredCount} 必办未读`
        : `${activeCnt} 待处理`
      : '已清空';

  const confirmClearBarHtml =
    notifConfirmClear && activeCnt > 0
      ? `
        <div class="topbar-notif-clear-bar" role="region" aria-label="清空待处理确认">
          <div class="topbar-notif-clear-text">选择清空范围（移入「已结束」可恢复）：</div>
          <div class="topbar-notif-clear-ops">
            ${
              notifNoticeCount > 0
                ? `<button type="button" class="topbar-notif-clear-btn is-notice" data-notif-clear-confirm="notice" ${notifClearing ? 'disabled' : ''}>仅清空通知类 (${notifNoticeCount})</button>`
                : ''
            }
            <button type="button" class="topbar-notif-clear-btn is-danger" data-notif-clear-confirm="all" ${notifClearing ? 'disabled' : ''}>清空全部待处理 (${activeCnt})</button>
            <button type="button" class="topbar-notif-clear-btn" data-notif-clear-cancel="1" ${notifClearing ? 'disabled' : ''}>取消</button>
          </div>
        </div>
      `
      : '';

  const tierBarHtml =
    activeTab === 'active'
      ? `
        <div class="topbar-notif-tier-bar" role="group" aria-label="事态分级筛选">
          <button type="button" class="topbar-notif-tier-chip ${tierFilter === 'all' ? 'active' : ''}" data-notif-tier="all">
            全部 <span class="mono">${activeCnt}</span>
          </button>
          <button type="button" class="topbar-notif-tier-chip tier-action ${tierFilter === 'action_required' ? 'active' : ''}" data-notif-tier="action_required">
            <span class="topbar-notif-tier-dot" aria-hidden="true"></span>必须处理 <span class="mono">${notifActionRequiredCount}</span>
          </button>
          <button type="button" class="topbar-notif-tier-chip tier-alert ${tierFilter === 'alert' ? 'active' : ''}" data-notif-tier="alert">
            <span class="topbar-notif-tier-dot" aria-hidden="true"></span>告警 <span class="mono">${notifAlertCount}</span>
          </button>
          <button type="button" class="topbar-notif-tier-chip tier-notice ${tierFilter === 'notice' ? 'active' : ''}" data-notif-tier="notice">
            <span class="topbar-notif-tier-dot" aria-hidden="true"></span>通知 <span class="mono">${notifNoticeCount}</span>
          </button>
        </div>
      `
      : '';

  pop.innerHTML = `
    <div class="topbar-notif-head">
      <div class="topbar-notif-head-left">
        <span class="topbar-notif-head-title">小黑待处理</span>
        <span class="topbar-notif-head-pill mono ${headPillCls}">${esc(headPillText)}</span>
      </div>
      <div class="topbar-notif-head-actions">
        <button
          type="button"
          class="topbar-notif-act-btn is-icon ${notifRefreshing ? 'is-spinning' : ''}"
          id="btnTopbarNotifRefresh"
          title="立即刷新"
          aria-label="刷新通知"
        >↻</button>
        <button
          type="button"
          class="topbar-notif-act-btn ${notifConfirmClear ? 'is-danger-active' : ''}"
          id="btnTopbarNotifClearToggle"
          ${activeCnt <= 0 || notifClearing ? 'disabled' : ''}
          title="批量清空待处理项"
        >${notifClearing ? '清空中…' : '清空'}</button>
        <button
          type="button"
          class="topbar-notif-act-btn is-accent"
          id="btnTopbarNotifWatchlist"
          title="前往管理我的动态关注清单"
        >⚙ 关注清单</button>
      </div>
    </div>
    ${confirmClearBarHtml}
    <div class="topbar-notif-tabs" role="tablist" aria-label="通知视图">
      <button
        type="button"
        role="tab"
        aria-selected="${String(activeTab === 'active')}"
        class="topbar-notif-tab ${activeTab === 'active' ? 'active' : ''}"
        data-notif-tab="active"
      >待处理 <span class="mono">(${activeCnt})</span></button>
      <button
        type="button"
        role="tab"
        aria-selected="${String(activeTab === 'resolved')}"
        class="topbar-notif-tab ${activeTab === 'resolved' ? 'active' : ''}"
        data-notif-tab="resolved"
      >已结束 <span class="mono">(${resolvedCnt})</span></button>
    </div>
    ${tierBarHtml}
    <div class="topbar-notif-list" id="topbarNotifList">
      ${bodyHtml}
    </div>
  `;
}

function closeTopbarNotifPopover() {
  if (!notifOpen) return;
  notifOpen = false;
  notifConfirmClear = false;
  const pop = document.getElementById('topbarNotifPopover');
  if (pop) {
    pop.classList.remove('open');
    pop.setAttribute('aria-hidden', 'true');
  }
  syncTopbarNotifBadge();
}

function openTopbarNotifPopover() {
  if (!store.get().authenticated) return;
  const dropdown = document.getElementById('userDropdown');
  const userBtn = document.getElementById('btnUserMenu');
  dropdown?.classList.remove('open');
  userBtn?.setAttribute('aria-expanded', 'false');

  notifOpen = true;
  notifConfirmClear = false;
  const pop = document.getElementById('topbarNotifPopover');
  if (pop) {
    renderTopbarNotifPopover();
    pop.classList.add('open');
    pop.setAttribute('aria-hidden', 'false');
  }
  syncTopbarNotifBadge();
  fetchAssistantNotifications({ silent: notifItems.length > 0 || notifResolvedItems.length > 0, forceRender: true });
}

function toggleTopbarNotifPopover() {
  if (notifOpen) closeTopbarNotifPopover();
  else openTopbarNotifPopover();
}

async function fetchAssistantNotifications({ silent = true, forceRender = false, manual = false } = {}) {
  if (!store.get().authenticated) return;
  if (notifFetching && !manual) return;
  notifFetching = true;
  if (!silent && !notifItems.length && !notifResolvedItems.length) {
    notifLoading = true;
    if (notifOpen || forceRender) renderTopbarNotifPopover();
  }
  if (manual) {
    notifRefreshing = true;
    if (notifOpen) renderTopbarNotifPopover();
  }
  try {
    const res = await apiGet('/api/assistant/notifications?includeRead=1&includeResolved=1&limit=60');
    if (!store.get().authenticated || !res) return;
    applyNotifPayload(res);
    syncTopbarNotifBadge();
    if (notifOpen || forceRender) {
      renderTopbarNotifPopover();
    }
  } catch (err) {
    if (manual) {
      toast(err?.message || '刷新通知失败', 'warn');
    }
  } finally {
    notifLoading = false;
    notifRefreshing = false;
    notifFetching = false;
    if (notifOpen && manual) {
      renderTopbarNotifPopover();
    }
  }
}

async function resolveAssistantNotifications({ key = '', all = false, triageLevel = '', resolution = 'done' } = {}) {
  if (!store.get().authenticated) return;
  const cleanKey = String(key || '').trim();
  const cleanTier =
    triageLevel === 'action_required' || triageLevel === 'alert' || triageLevel === 'notice' ? triageLevel : '';
  const cleanRes = resolution === 'dismissed' || resolution === 'reopen' ? resolution : 'done';
  if (!all && !cleanKey) return;
  if (cleanKey && notifBusyKeys.has(cleanKey)) return;
  if (all && notifClearing) return;

  if (cleanKey) notifBusyKeys.add(cleanKey);
  if (all) {
    notifClearing = true;
    notifConfirmClear = false;
  }
  if (notifOpen) renderTopbarNotifPopover();

  try {
    const payload = { resolution: cleanRes };
    if (cleanKey) payload.key = cleanKey;
    if (all) payload.all = true;
    if (cleanTier) payload.triageLevel = cleanTier;

    const res = await apiPost('/api/assistant/notifications/resolve', payload);
    const hasListsFromServer = Array.isArray(res?.items) || Array.isArray(res?.resolvedItems);
    if (hasListsFromServer) {
      applyNotifPayload(res);
    } else {
      const nowIso = new Date().toISOString();
      if (all) {
        const kept = [];
        const moved = [];
        for (const it of notifItems) {
          const matches = !cleanTier || normalizeNotifTriageLevel(it) === cleanTier;
          if (matches) {
            moved.push({ ...it, unread: false, resolvedStatus: cleanRes === 'reopen' ? '' : cleanRes, resolvedAt: nowIso });
          } else {
            kept.push(it);
          }
        }
        notifItems = kept;
        const movedKeys = new Set(moved.map((m) => m.key));
        notifResolvedItems = [...moved, ...notifResolvedItems.filter((r) => !movedKeys.has(r.key))];
      } else if (cleanRes === 'reopen') {
        const target = notifResolvedItems.find((r) => r.key === cleanKey);
        notifResolvedItems = notifResolvedItems.filter((r) => r.key !== cleanKey);
        if (target) {
          notifItems = [{ ...target, unread: false, resolvedStatus: '', resolvedAt: null }, ...notifItems.filter((a) => a.key !== cleanKey)];
        }
      } else {
        const target = notifItems.find((a) => a.key === cleanKey);
        notifItems = notifItems.filter((a) => a.key !== cleanKey);
        if (target) {
          notifResolvedItems = [
            { ...target, unread: false, resolvedStatus: cleanRes, resolvedAt: nowIso },
            ...notifResolvedItems.filter((r) => r.key !== cleanKey),
          ];
        }
      }
      applyNotifPayload(res || {});
    }

    syncTopbarNotifBadge();
    if (notifOpen) renderTopbarNotifPopover();
    window.dispatchEvent(
      new CustomEvent('homenet:proactive-updated', {
        detail: { source: 'topbar-notif', resolution: cleanRes, key: cleanKey, all, triageLevel: cleanTier },
      })
    );

    if (all) {
      toast(cleanTier === 'notice' ? '已清空所有通知类事项' : '已清空全部待处理事项', 'ok');
    } else if (cleanRes === 'done') {
      toast('已标记为已完成', 'ok');
    } else if (cleanRes === 'dismissed') {
      toast('已忽略该事项', 'info');
    } else if (cleanRes === 'reopen') {
      toast('已重新放回待处理', 'ok');
    }
  } catch (err) {
    toast(err?.message || '更新通知状态失败', 'danger');
  } finally {
    if (cleanKey) notifBusyKeys.delete(cleanKey);
    if (all) notifClearing = false;
    if (notifOpen) renderTopbarNotifPopover();
  }
}

async function openAssistantNotificationSession(key) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey || notifOpeningKey) return;
  const item =
    notifItems.find((it) => it.key === cleanKey) ||
    notifResolvedItems.find((it) => it.key === cleanKey);

  notifOpeningKey = cleanKey;
  if (notifOpen) renderTopbarNotifPopover();

  try {
    if (item?.unread) {
      try {
        await apiPost('/api/assistant/notifications/read', { key: cleanKey });
      } catch {
        // non-blocking read sync
      }
      notifItems = notifItems.map((it) => (it.key === cleanKey ? { ...it, unread: false } : it));
      recomputeNotifCountsLocally();
      syncTopbarNotifBadge();
    }
    closeTopbarNotifPopover();
    closeMobileNav();

    store.set({ pendingInboxItemKey: cleanKey });
    if (store.get().currentView === 'agent-inbox') {
      window.dispatchEvent(new CustomEvent('homenet:inbox-select', { detail: { itemKey: cleanKey } }));
    } else {
      store.navigate('agent-inbox', { itemKey: cleanKey });
    }
    refreshAiSummaryQuietly();
  } catch (err) {
    toast(err?.message || '打开收件箱条目失败', 'danger');
  } finally {
    notifOpeningKey = '';
    if (notifOpen) renderTopbarNotifPopover();
  }
}

function closeMobileNav() {
  document.getElementById('appShell')?.classList.remove('mobile-nav-open');
  document.getElementById('sidebarScrim')?.classList.remove('open');
}

function stopAssistantNotifPoll() {
  if (notifPollTimer) {
    clearTimeout(notifPollTimer);
    notifPollTimer = null;
  }
  if (notifRefreshDebounceTimer) {
    clearTimeout(notifRefreshDebounceTimer);
    notifRefreshDebounceTimer = null;
  }
}

function resetAssistantNotifState() {
  stopAssistantNotifPoll();
  closeTopbarNotifPopover();
  notifTab = 'active';
  notifTierFilter = 'all';
  notifConfirmClear = false;
  notifClearing = false;
  notifLoading = false;
  notifRefreshing = false;
  notifFetching = false;
  notifItems = [];
  notifResolvedItems = [];
  notifBadgeCount = 0;
  notifUnreadCount = 0;
  notifHighUnreadCount = 0;
  notifActionRequiredCount = 0;
  notifAlertCount = 0;
  notifNoticeCount = 0;
  notifUnreadActionRequiredCount = 0;
  notifUnreadAlertCount = 0;
  notifUnreadNoticeCount = 0;
  notifTotalCount = 0;
  notifOpeningKey = '';
  notifBusyKeys.clear();
  notifCollapsedTiers.clear();
  syncTopbarNotifBadge();
}

function scheduleAssistantNotifPoll() {
  if (notifPollTimer) {
    clearTimeout(notifPollTimer);
    notifPollTimer = null;
  }
  if (!store.get().authenticated) return;
  notifPollTimer = setTimeout(async () => {
    notifPollTimer = null;
    if (!store.get().authenticated) return;
    if (document.visibilityState === 'visible') {
      await fetchAssistantNotifications({ silent: true });
    }
    scheduleAssistantNotifPoll();
  }, 60000);
}

function startAssistantNotifPoll() {
  stopAssistantNotifPoll();
  fetchAssistantNotifications({ silent: true });
  scheduleAssistantNotifPoll();
}

function scheduleDebouncedNotifRefresh() {
  if (!store.get().authenticated) return;
  if (notifRefreshDebounceTimer) {
    clearTimeout(notifRefreshDebounceTimer);
  }
  notifRefreshDebounceTimer = setTimeout(() => {
    notifRefreshDebounceTimer = null;
    if (store.get().authenticated && document.visibilityState === 'visible') {
      fetchAssistantNotifications({ silent: true });
    }
  }, 400);
}

function bindSidebarChannelsEvents(host) {
  if (!host) return;

  const filterInput = host.querySelector('#sidebarChannelFilter');
  if (filterInput) {
    filterInput.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      sidebarChannelQuery = e.target.value;
      refreshSidebarChannelsDom({ focusFilterPos: pos });
    });
  }

  host.querySelector('#btnToggleArchivedChannels')?.addEventListener('click', () => {
    sidebarArchivedExpanded = !sidebarArchivedExpanded;
    refreshSidebarChannelsDom();
  });

  host.querySelector('[data-toggle-sidebar-roles]')?.addEventListener('click', () => {
    sidebarRolesExpanded = !sidebarRolesExpanded;
    refreshSidebarChannelsDom();
  });

  host.querySelectorAll('[data-select-sidebar-channel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const roomId = btn.getAttribute('data-select-sidebar-channel') || '';
      handleSelectChannelFromShell(roomId);
    });
  });

  host.querySelectorAll('[data-sidebar-dm-role]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rid = btn.getAttribute('data-sidebar-dm-role') || '';
      if (rid) handleSidebarOpenRoleDm(rid);
    });
  });

  host.querySelectorAll('[data-toggle-dm-tree]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rid = btn.getAttribute('data-toggle-dm-tree') || '';
      if (!rid) return;
      const curState = store.get();
      const sessions = getActiveDmSessionsForRole(rid, curState);
      const isAct = isRoleDmCurrentlyActive(rid, sessions, curState);
      const curExpanded = isDmRoleTreeExpanded(rid, sessions, isAct);
      sidebarDmTreeExpanded.set(rid, !curExpanded);
      refreshSidebarChannelsDom();
    });
  });

  host.querySelectorAll('[data-new-dm-session]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rid = btn.getAttribute('data-new-dm-session') || '';
      if (!rid) return;
      handleCreateSidebarSession({ kind: 'dm', roleId: rid });
    });
  });

  bindSidebarSessionTreeEvents(host);

  const startSidebarRename = (roomId, curName) => {
    if (!roomId || roomId === ASSISTANT_ROOM_ID) return;
    sidebarRenamingRoomId = roomId;
    sidebarRenamingDraft = curName || '';
    refreshSidebarChannelsDom({ focusRenameInput: true });
  };

  host.querySelectorAll('[data-sidebar-close-dm]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const dmRoomId = btn.getAttribute('data-sidebar-close-dm') || '';
      const dmName = btn.getAttribute('data-dm-name') || '私聊';
      if (!dmRoomId) return;
      try {
        let alreadyGone = false;
        try {
          await apiDelete(`/api/agent-chat/rooms/${encodeURIComponent(dmRoomId)}`);
        } catch (delErr) {
          if (isRoomNotFoundError(delErr)) {
            alreadyGone = true;
          } else if (delErr?.status === 405) {
            await patchChannelRoom(dmRoomId, { archived: true });
          } else {
            throw delErr;
          }
        }
        rememberRecentlyDeletedRoom(dmRoomId);
        markUnreadRoomsLocalMutation();
        const curState = store.get();
        const nextRooms = getEffectiveChannelsList(curState).filter((r) => r.id !== dmRoomId);
        const needSwitch = curState.activeChannelId === dmRoomId;
        const fallbackId =
          nextRooms.find((r) => isAssistantRoom(r) && !isInboxRoom(r) && !isInboxBoundTaskRoom(r))?.id ||
          ASSISTANT_ROOM_ID;
        store.set({
          channelsList: nextRooms,
          ...(needSwitch ? { activeChannelId: fallbackId } : {}),
        });
        window.dispatchEvent(
          new CustomEvent('homenet:channels-sync', {
            detail: { rooms: nextRooms, deletedRoomId: dmRoomId, source: 'shell' },
          })
        );
        if (needSwitch && curState.currentView === 'agent-chat') {
          window.dispatchEvent(
            new CustomEvent('homenet:select-channel', {
              detail: { roomId: fallbackId, focusComposer: false },
            })
          );
        }
        refreshSidebarChannelsDom();
        toast(alreadyGone ? `与 ${dmName} 的私聊已不存在，已从列表移除` : `已关闭与 ${dmName} 的私聊`, 'info');
      } catch (err) {
        toast(err?.message || '关闭私聊失败', 'danger');
      }
    });
  });

  host.querySelectorAll('[data-sidebar-pin-btn]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const roomId = btn.getAttribute('data-sidebar-pin-btn') || '';
      const roomName = btn.getAttribute('data-room-name') || '未命名频道';
      if (!roomId || roomId === ASSISTANT_ROOM_ID || btn.disabled) return;
      const curPinned = btn.getAttribute('data-cur-pinned') === '1';
      const nextPinned = !curPinned;
      btn.disabled = true;
      try {
        const updated = await patchChannelRoom(roomId, { pinned: nextPinned });
        const curState = store.get();
        const curRooms = getEffectiveChannelsList(curState);
        const nextRooms = curRooms.map((r) =>
          r.id === roomId ? { ...r, ...(updated || {}), pinned: updated ? Boolean(updated.pinned) : nextPinned } : r
        );
        store.set({ channelsList: nextRooms });
        window.dispatchEvent(
          new CustomEvent('homenet:channels-sync', {
            detail: {
              rooms: nextRooms,
              ...(updated ? { room: updated } : {}),
              source: 'shell',
            },
          })
        );
        refreshSidebarChannelsDom();
        toast(nextPinned ? `已置顶频道 #${roomName}` : `已取消置顶 #${roomName}`, 'ok');
      } catch (err) {
        toast(err?.message || (nextPinned ? '置顶频道失败' : '取消置顶失败'), 'danger');
      } finally {
        btn.disabled = false;
      }
    });
  });

  host.querySelectorAll('[data-sidebar-rename-btn]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      startSidebarRename(
        btn.getAttribute('data-sidebar-rename-btn') || '',
        btn.getAttribute('data-cur-name') || ''
      );
    });
  });

  host.querySelectorAll('[data-chat-disband-room]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const roomId = btn.getAttribute('data-chat-disband-room') || '';
      const roomName = btn.getAttribute('data-room-name') || '未命名频道';
      if (!roomId || roomId === ASSISTANT_ROOM_ID) return;
      openDisbandChannelConfirmModal(roomId, roomName);
    });
  });

  host.querySelectorAll('[data-sidebar-ch-dbl]').forEach((span) => {
    span.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      startSidebarRename(
        span.getAttribute('data-sidebar-ch-dbl') || '',
        span.getAttribute('data-cur-name') || ''
      );
    });
  });

  const renameInput = host.querySelector('#sidebarChannelRenameInput');
  if (renameInput) {
    let committed = false;
    const roomId = renameInput.getAttribute('data-sidebar-rename-input') || '';
    renameInput.addEventListener('input', (e) => {
      sidebarRenamingDraft = e.target.value;
    });
    renameInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (committed) return;
        committed = true;
        commitSidebarOrDrawerRename(roomId, renameInput.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        committed = true;
        sidebarRenamingRoomId = '';
        sidebarRenamingDraft = '';
        refreshSidebarChannelsDom();
      }
    });
    renameInput.addEventListener('blur', () => {
      if (committed) return;
      committed = true;
      commitSidebarOrDrawerRename(roomId, renameInput.value);
    });
  }
}

function refreshSidebarChannelsDom({ focusFilterPos = null, focusRenameInput = false } = {}) {
  const host = document.getElementById('sidebarChannelsDynamic');
  if (!host) return;
  const curState = store.get();
  const hasManyChannels = countVisibleSidebarChannels(curState) >= 8 || Boolean(sidebarChannelQuery);
  const secEl = document.getElementById('sidebarChannelsSec');
  if (secEl) secEl.classList.toggle('has-many-channels', hasManyChannels);
  const prevScroll = host.querySelector('#sidebarChannelsScroll')?.scrollTop ?? null;
  host.innerHTML = renderSidebarChannelsInnerHtml(curState);
  const filterWrap = host.querySelector('.sidebar-channel-filter-wrap');
  if (filterWrap) filterWrap.classList.toggle('has-many-channels', hasManyChannels);
  bindSidebarChannelsEvents(host);
  const nextScroll = host.querySelector('#sidebarChannelsScroll');
  if (nextScroll && prevScroll !== null) {
    nextScroll.scrollTop = prevScroll;
  }
  if (focusRenameInput) {
    const inp = host.querySelector('#sidebarChannelRenameInput');
    if (inp) {
      inp.focus();
      inp.select();
    }
  } else if (typeof focusFilterPos === 'number') {
    const f = host.querySelector('#sidebarChannelFilter');
    if (f) {
      f.focus();
      try {
        f.setSelectionRange(focusFilterPos, focusFilterPos);
      } catch {
        // ignore
      }
    }
  }
}

/* ============================================================================
 * Right Floating Forest Xiaohei Assistant Drawer (`#aiAssistantDrawer`)
 * ============================================================================ */
function isAssistantRunning() {
  if (adSending) return true;
  const aisRun = Number(store.get().aiSummary?.runningCount || 0);
  if (aisRun > 0) return true;
  return adMessages.some(
    (m) =>
      m.status === 'queued' ||
      m.status === 'running' ||
      Number(m.spawnedChannel?.runningCount || 0) > 0
  );
}

function stopAssistantPolling() {
  if (adPollTimer) {
    clearTimeout(adPollTimer);
    adPollTimer = null;
  }
}

function checkAndHandleMutatedViews(payloadOrMsg, uniqueKey) {
  if (!payloadOrMsg || !uniqueKey || adAppliedMutationKeys.has(uniqueKey)) return;
  const candidates = [];
  if (Array.isArray(payloadOrMsg.mutatedViews)) candidates.push(...payloadOrMsg.mutatedViews);
  if (Array.isArray(payloadOrMsg.meta?.mutatedViews)) candidates.push(...payloadOrMsg.meta.mutatedViews);
  if (Array.isArray(payloadOrMsg.message?.mutatedViews)) candidates.push(...payloadOrMsg.message.mutatedViews);
  if (Array.isArray(payloadOrMsg.message?.meta?.mutatedViews)) {
    candidates.push(...payloadOrMsg.message.meta.mutatedViews);
  }
  if (Array.isArray(payloadOrMsg.agentMessages)) {
    for (const am of payloadOrMsg.agentMessages) {
      if (Array.isArray(am?.mutatedViews)) candidates.push(...am.mutatedViews);
      if (Array.isArray(am?.meta?.mutatedViews)) candidates.push(...am.meta.mutatedViews);
    }
  }
  const mutated = [...new Set(candidates.filter(Boolean))];
  if (mutated.length === 0) return;

  adAppliedMutationKeys.add(uniqueKey);
  if (!AI_SPACE_VIEWS.has(store.get().currentView)) {
    refreshCurrentView().catch(() => {});
  }
  refreshOverview().catch(() => {});
  toast('✦ 小黑已同步更新左侧页面数据', 'ok');
}

function syncSpawnedChannelsIntoGlobalStore(msgs = []) {
  const curState = store.get();
  let nextRooms = getEffectiveChannelsList(curState);
  let touched = false;
  let needBootRefresh = false;

  for (const m of msgs) {
    const sc = m?.spawnedChannel;
    if (!sc || !sc.roomId) continue;
    const idx = nextRooms.findIndex((r) => r.id === sc.roomId);
    if (idx >= 0) {
      const cur = nextRooms[idx];
      const nextName = sc.name || cur.name;
      const nextRun = sc.runningCount ?? cur.runningCount ?? 0;
      const nextPend = sc.pendingApprovalCount ?? cur.pendingApprovalCount ?? 0;
      const nextCnt = sc.messageCount ?? cur.messageCount ?? 0;
      const nextPrev = sc.lastMessagePreview ?? cur.lastMessagePreview ?? '';
      if (
        cur.name !== nextName ||
        cur.runningCount !== nextRun ||
        cur.pendingApprovalCount !== nextPend ||
        cur.messageCount !== nextCnt ||
        cur.lastMessagePreview !== nextPrev
      ) {
        nextRooms[idx] = {
          ...cur,
          name: nextName,
          runningCount: nextRun,
          pendingApprovalCount: nextPend,
          messageCount: nextCnt,
          lastMessagePreview: nextPrev,
        };
        touched = true;
      }
    } else if (sc.exists !== false) {
      nextRooms = [
        ...nextRooms,
        normalizeRoomContract({
          id: sc.roomId,
          name: sc.name || '协同频道',
          topic: sc.reason || '主助理自动派生的多角色协同频道',
          kind: 'channel',
          origin: 'assistant_spawn',
          parentRoomId: ASSISTANT_ROOM_ID,
          spawnedByMsgId: m.id,
          archived: Boolean(sc.archived),
          members: Array.isArray(sc.memberRoleIds) ? sc.memberRoleIds : [],
          runningCount: Number(sc.runningCount || 0),
          pendingApprovalCount: Number(sc.pendingApprovalCount || 0),
          messageCount: Number(sc.messageCount || 0),
          lastMessagePreview: sc.lastMessagePreview || '',
        }),
      ];
      touched = true;
      needBootRefresh = true;
    }
  }

  if (touched) {
    const totalRunning = nextRooms.reduce((acc, r) => acc + Number(r.runningCount || 0), 0);
    store.set({
      channelsList: nextRooms,
      aiSummary: {
        ...(curState.aiSummary || {}),
        runningCount: totalRunning,
      },
    });
    window.dispatchEvent(
      new CustomEvent('homenet:channels-sync', { detail: { rooms: nextRooms, source: 'drawer' } })
    );
  }
  if (needBootRefresh) {
    refreshAiSummaryQuietly();
  }
}

async function ensureAssistantBootstrap() {
  if (adBootstrapped && adRoles.length) return;
  const data = await apiGet('/api/agent-chat/bootstrap');
  adBootstrapped = true;
  adRoles = Array.isArray(data?.roles) ? data.roles : [];
  const patch = {};
  if (Array.isArray(data?.rooms)) {
    patch.channelsList = normalizeRoomsList(data.rooms);
    patch.rolesList = adRoles;
  }
  if (data?.aiEngineStatus) {
    patch.aiEngineStatus = data.aiEngineStatus;
  }
  if (Number.isFinite(Number(data?.unreadScheduleResultsCount))) {
    const nextUnread = Math.max(0, Number(data.unreadScheduleResultsCount));
    unreadScheduleResultsCount = nextUnread;
    patch.aiSummary = {
      ...(store.get().aiSummary || {}),
      unreadScheduleResultsCount: nextUnread,
    };
  }
  if (Object.keys(patch).length) {
    store.set(patch);
  }
}

async function fetchAssistantHistory({ silent = false, scrollBottom = false } = {}) {
  if (!store.get().authenticated) return;
  if (adHistoryFetching) {
    adHistoryRefetchQueued = {
      silent: adHistoryRefetchQueued ? adHistoryRefetchQueued.silent && silent : silent,
      scrollBottom: Boolean(adHistoryRefetchQueued?.scrollBottom || scrollBottom),
    };
    return;
  }
  adHistoryFetching = true;
  if (!silent) {
    adLoadingHistory = true;
    renderAssistantDrawerStream();
  }
  try {
    await ensureAssistantBootstrap();
    const shouldMarkDrawerRead = adOpen && document.visibilityState === 'visible';
    const qs = shouldMarkDrawerRead ? '?markRead=1' : '';
    const data = await apiGet(`/api/agent-chat/rooms/${encodeURIComponent(ASSISTANT_ROOM_ID)}/messages${qs}`);
    const nextMsgs = Array.isArray(data?.messages) ? data.messages : [];
    const prevCount = adMessages.length;
    adLoadingHistory = false;
    adMessages = nextMsgs;
    if (shouldMarkDrawerRead) {
      applyOptimisticRoomsPatch(
        (list) => list.map((r) => (r && r.id === ASSISTANT_ROOM_ID && Number(r.unreadCount || 0) > 0 ? { ...r, unreadCount: 0 } : r)),
        { syncExternal: true }
      );
    }

    for (const m of nextMsgs) {
      if (m.senderType === 'agent' && (m.status === 'completed' || m.status === 'approval_required')) {
        checkAndHandleMutatedViews(m, `msg:${m.id}:${m.status}`);
      }
    }
    syncSpawnedChannelsIntoGlobalStore(nextMsgs);
    syncAssistantTriggerButton();

    if (adOpen && !adEditingSpawnCardKey && !adImeComposing) {
      renderAssistantDrawerStream({
        scrollBottom: scrollBottom || nextMsgs.length > prevCount,
        stickIfNearBottom: silent,
      });
    }
  } catch (err) {
    adLoadingHistory = false;
    if (!silent && adOpen) {
      renderAssistantDrawerStream();
      toast(err?.message || '读取主助理对话历史失败', 'warn');
    }
  } finally {
    adHistoryFetching = false;
    if (adHistoryRefetchQueued && store.get().authenticated) {
      const nextOpts = adHistoryRefetchQueued;
      adHistoryRefetchQueued = null;
      await fetchAssistantHistory(nextOpts);
    }
  }
}

function scheduleAssistantPoll() {
  stopAssistantPolling();
  if (!store.get().authenticated || !adOpen) return;
  const hasLiveWork = adMessages.some(
    (m) =>
      m.status === 'queued' ||
      m.status === 'running' ||
      Number(m.spawnedChannel?.runningCount || 0) > 0
  );
  const delay = agentChatSseConnected
    ? hasLiveWork
      ? 15000
      : 45000
    : hasLiveWork
      ? 1500
      : 8000;
  adPollTimer = setTimeout(async () => {
    if (!adOpen) return;
    await fetchAssistantHistory({ silent: true, scrollBottom: false });
    scheduleAssistantPoll();
  }, delay);
}

function syncAssistantTriggerButton() {
  const btn = document.getElementById('btnTopbarAssistant');
  if (!btn) return;
  const running = isAssistantRunning();
  btn.classList.toggle('active', adOpen);
  btn.classList.toggle('is-running', running);
}

function renderAssistantChipsHtml(state) {
  const chips = (QUICK_ASK_SCENARIO_CHIPS[state.currentView] || QUICK_ASK_SCENARIO_CHIPS.home).slice(0, 3);
  const regularHtml = chips
    .map(
      (label) =>
        `<button type="button" class="qa-chip" data-ad-chip="${esc(label)}">${esc(label)}</button>`
    )
    .join('');
  return `${regularHtml}<button type="button" class="qa-chip is-spawn-chip" data-ad-multi-chip="1" title="请小黑按需联合多角色后台深度巡检">${USERS_ICO_SVG}<span>多角色联合巡检</span></button>`;
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const commaIdx = res.indexOf(',');
      resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function renderDrawerAttachBar() {
  const bar = document.getElementById('adAttachBar');
  if (!bar) return;
  if (!adPendingAttachments.length && !adUploading) {
    bar.innerHTML = '';
    bar.classList.remove('has-items');
    return;
  }
  bar.classList.add('has-items');
  const chipsHtml = adPendingAttachments
    .map((att) => {
      const isImg = att.category === 'image' || String(att.mimeType || '').startsWith('image/');
      const cleanName = String(att.filename || att.title || att.label || (isImg ? '图片' : '文件')).replace(/^(?:🖼️|📄|📎)\s*/, '');
      return `
        <span class="ad-attach-chip ${isImg ? 'is-image' : 'is-file'}" data-ad-att-id="${esc(att.id)}">
          ${isImg && att.previewUrl ? `<img class="ad-attach-thumb" src="${esc(att.previewUrl)}" alt="" />` : isImg ? IMAGE_ICO_SVG : FILE_ICO_SVG}
          <span class="ad-attach-name">${esc(cleanName)}</span>
          <button type="button" class="ad-attach-x" data-ad-remove-att="${esc(att.id)}" aria-label="移除附件">✕</button>
        </span>
      `;
    })
    .join('');
  bar.innerHTML = `${chipsHtml}${adUploading ? `<span class="ad-attach-chip is-uploading">上传中…</span>` : ''}`;
  bar.querySelectorAll('[data-ad-remove-att]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-ad-remove-att') || '';
      adPendingAttachments = adPendingAttachments.filter((a) => a.id !== id);
      renderDrawerAttachBar();
    });
  });
}

async function uploadDrawerFiles(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  adUploading = true;
  renderDrawerAttachBar();
  let okCount = 0;
  try {
    for (const file of files) {
      try {
        const dataBase64 = await readFileAsBase64(file);
        const res = await apiPost('/api/agent-chat/artifacts/upload', {
          filename: file.name || `clipboard-${Date.now()}.png`,
          mimeType: file.type || 'application/octet-stream',
          dataBase64,
          roomId: ASSISTANT_ROOM_ID,
        });
        const art = res?.artifact;
        if (art && art.id) {
          adPendingAttachments = [
            ...adPendingAttachments,
            {
              id: art.id,
              label: art.label || art.title || art.filename || file.name,
              filename: art.filename || file.name,
              category: art.category || (String(file.type || '').startsWith('image/') ? 'image' : 'file'),
              mimeType: art.mimeType || file.type || '',
              sizeBytes: art.sizeBytes || file.size || 0,
              previewUrl: art.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content`,
            },
          ];
          okCount += 1;
        }
      } catch (err) {
        toast(err?.message || `上传 ${file.name || '文件'} 失败`, 'danger');
      }
    }
    if (okCount > 0) {
      toast(`已附加 ${okCount} 个文件`, 'ok');
    }
  } finally {
    adUploading = false;
    renderDrawerAttachBar();
  }
}

function renderDrawerMsgAttachmentsHtml(meta) {
  const list = [
    ...(Array.isArray(meta?.attachments) ? meta.attachments : []),
    ...(Array.isArray(meta?.artifacts) ? meta.artifacts : []),
  ];
  const seen = new Set();
  const items = [];
  for (const it of list) {
    const id = it?.id || it?.artifactId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push(it);
  }
  if (!items.length) return '';
  return `
    <div class="ad-msg-attachments">
      ${items
        .map((att) => {
          const id = att.id || att.artifactId;
          const isImg = att.category === 'image' || String(att.mimeType || '').startsWith('image/');
          const url = att.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(id)}/content`;
          const name = String(att.title || att.filename || att.label || '附件').replace(/^(?:🖼️|📄|📎)\s*/, '');
          if (isImg) {
            return `
              <a class="ad-msg-img-card" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(name)}">
                <img src="${esc(url)}" alt="${esc(name)}" loading="lazy" />
                <span>${esc(name)}</span>
              </a>
            `;
          }
          return `
            <a class="ad-msg-file-pill" href="${esc(`${url}?download=1`)}" target="_blank" rel="noopener noreferrer" title="${esc(name)}">
              ${FILE_ICO_SVG}
              <span>${esc(name)}</span>
            </a>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderAssistantMessageHtml(m, rMap) {
  if (m.senderType === 'divider') {
    return `
      <div class="ac-divider" data-ad-msg-id="${esc(m.id)}">
        <span class="ac-divider-pill">✨ ${esc(m.content || '上下文分段')}</span>
      </div>
    `;
  }

  const isUser = m.senderType === 'user';
  if (isUser) {
    const pageCtxLabel = m.pageContext?.enabled && m.pageContext?.label ? m.pageContext.label : '';
    const attHtml = renderDrawerMsgAttachmentsHtml(m.meta);
    return `
      <div class="qa-user-row" data-ad-msg-id="${esc(m.id)}">
        ${pageCtxLabel ? `<span class="qa-ctx-mini ac-title-with-ico">${MAP_PIN_ICO_SVG}<span>${esc(pageCtxLabel)}</span></span>` : ''}
        <div class="qa-user-bubble ad-user-bubble">${renderMarkdownLite(m.content || '')}${attHtml}</div>
      </div>
    `;
  }

  const isChief = !m.roleId || m.roleId === 'chief';
  const role = rMap.get(m.roleId) || {
    id: m.roleId || 'chief',
    name: isChief ? '小黑' : m.roleName || m.senderName || '小黑',
    avatar: m.roleId || 'chief',
  };
  const roleName = isChief ? '小黑' : m.roleName || m.senderName || role.name || '小黑';
  const isAiUnconfigured = Boolean(m.meta?.aiNotConfigured);
  const isRun = m.status === 'queued' || m.status === 'running';
  const statusHtml = isRun
    ? `<span class="ac-pill blue"><span class="ac-pulse"></span>思考执行中…</span>`
    : m.status === 'failed'
      ? `<span class="ac-pill danger">失败</span>`
      : m.status === 'approval_required'
        ? `<span class="ac-pill warn">待审批</span>`
        : `<span class="mono" style="font-size:10px;color:var(--text-muted);">${esc(fmtClock(m.updatedAt || m.createdAt))}</span>`;

  // Compact Thinking + Tool Steps Disclosure (suppress internal plumbing & lifecycle traces)
  const internalTraceTools = new Set([
    'queued',
    'running',
    'completed',
    'event',
    'pending',
    'dispatch',
    'model_gateway_chat',
    'model_gateway_error',
    'model_switch',
    'cancel',
    'interrupt_merge',
    'guided_note',
    'local_acp_fallback',
    'context_loader',
    'demo_exec_error',
  ]);
  const stepItems = [];
  let drawerToolCnt = 0;
  if (!isAiUnconfigured) {
    if (m.thinkingText) {
      stepItems.push(`
        <div class="ac-step-item">
          <div style="font-weight:650;color:var(--indigo-text);">✦ 思考与路由</div>
          <div>${esc(m.thinkingText).replace(/\n/g, '<br>')}</div>
        </div>
      `);
    }
    if (Array.isArray(m.traces) && m.traces.length) {
      for (const tr of m.traces) {
        if (!tr || typeof tr !== 'object') continue;
        const tName = String(tr.name || '').trim().toLowerCase();
        const tTool = String(tr.tool || '').trim().toLowerCase();
        if (
          (tName && internalTraceTools.has(tName)) ||
          (tTool && internalTraceTools.has(tTool))
        ) {
          continue;
        }
        drawerToolCnt += 1;
        const stCls = tr.status === 'running' ? 'blue' : tr.status === 'error' ? 'danger' : 'ok';
        const stTxt = tr.status === 'running' ? '执行中…' : tr.status === 'error' ? '失败' : fmtElapsed(tr.durationMs) || '完成';
        stepItems.push(`
          <div class="ac-step-item">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <span class="mono" style="font-weight:650;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">⌘ ${esc(tr.name || tr.tool || 'tool')}</span>
              <span class="ac-pill ${stCls} mono">${esc(stTxt)}</span>
            </div>
            ${tr.output ? `<pre class="ac-code">${esc(tr.output)}</pre>` : ''}
          </div>
        `);
      }
    }
  }
  let stepsHtml = '';
  if (!isAiUnconfigured && stepItems.length) {
    const sid = `ad-steps-${m.id}`;
    const isOpen = adOpenTraceIds.has(sid);
    stepsHtml = `
      <div class="ac-steps-wrap ${isOpen ? 'open' : ''}">
        <button type="button" class="ac-steps-head" data-ad-toggle-trace="${esc(sid)}">
          <span class="ac-trace-icon ${drawerToolCnt ? 'tool' : 'think'}">${drawerToolCnt ? '⌘' : '✦'}</span>
          <span style="flex:1;">${esc(drawerToolCnt ? `${stepItems.length} 个步骤 · ${drawerToolCnt} 次工具调用` : `${stepItems.length} 段思考过程`)}</span>
          <span class="ac-steps-arrow" style="font-size:10.5px;color:var(--text-muted);">${isOpen ? '▾' : '▸'}</span>
        </button>
        <div class="ac-steps-body"><div class="ac-steps-inner"><div class="ac-steps-timeline">${stepItems.join('')}</div></div></div>
      </div>
    `;
  }

  const unconfiguredCtaHtml = isAiUnconfigured
    ? `
      <div class="ac-unconfigured-cta">
        <button type="button" class="ac-btn primary sm" data-go-ai-config="agent-settings">配置 12 号机 DSH / 角色池 ↗</button>
        <button type="button" class="ac-btn subtle sm" data-go-ai-config="agent-usage">配置模型网关与额度 ↗</button>
      </div>
    `
    : '';

  let approvalHtml = '';
  if (m.approval) {
    const ap = m.approval;
    const stCls = ap.state === 'approved' ? 'approved' : ap.state === 'denied' ? 'denied' : '';
    approvalHtml = `
      <div class="ac-approval-card qa-approval-card ${stCls}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-weight:700;font-size:11.5px;">
          <span class="ac-title-with-ico">${SHIELD_ICO_SVG}<span>${ap.state === 'approved' ? '已批准执行' : ap.state === 'denied' ? '已拒绝' : '高危操作待确认'}</span></span>
          <span class="ac-msg-model">${esc(ap.tool || 'dsh.task')}</span>
        </div>
        <div style="font-size:11.5px;color:var(--text-secondary);">${esc(ap.desc || ap.summary || '请确认是否放行该操作')}</div>
        ${
          ap.state === 'pending'
            ? `
          <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;">
            <button type="button" class="ac-btn ok sm" data-ad-approve="${esc(m.id)}" data-ad-digest="${esc(ap.digest || '')}" data-decision="approve">✓ 批准</button>
            <button type="button" class="ac-btn danger sm" data-ad-approve="${esc(m.id)}" data-ad-digest="${esc(ap.digest || '')}" data-decision="deny">拒绝</button>
          </div>
        `
            : ''
        }
      </div>
    `;
  }

  const msgUiBlocks =
    Array.isArray(m.meta?.uiBlocks) && m.meta.uiBlocks.length > 0
      ? m.meta.uiBlocks
      : Array.isArray(m.uiBlocks) && m.uiBlocks.length > 0
        ? m.uiBlocks
        : [];
  const hasUiBlocks = msgUiBlocks.length > 0;
  const hasExplicitPanelCards = !hasUiBlocks && Array.isArray(m.panelCards) && m.panelCards.length > 0;
  const legacySnap = !hasUiBlocks && !hasExplicitPanelCards ? extractLegacyPanelSnapshot(m.content || '') : null;
  const displayContent = legacySnap ? legacySnap.cleanedContent : m.content || '';
  const effectivePanelCards = hasExplicitPanelCards
    ? m.panelCards
    : legacySnap?.fallbackCards || [];
  const genUiHtml = hasUiBlocks ? renderGenUiBlocksHtml(msgUiBlocks, { compact: true }) : '';
  const panelCardsHtml =
    !hasUiBlocks && effectivePanelCards.length
      ? renderPanelCardsHtml(effectivePanelCards, { compact: true })
      : '';

  const spawnedHtml = m.spawnedChannel
    ? renderSpawnedChannelCardHtml(m.spawnedChannel, adRoles, {
        editingKey: adEditingSpawnCardKey,
        draftName: adEditingSpawnDraft,
        cardKey: `drawer-${m.id}`,
      })
    : '';

  const agentAttHtml = renderDrawerMsgAttachmentsHtml(m.meta);

  return `
    <div class="qa-agent-card" data-ad-msg-id="${esc(m.id)}">
      <div class="qa-agent-head">
        ${renderRoleAvatar(role, '')}
        <div style="min-width:0;flex:1;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          <strong style="font-size:12px;">${esc(roleName)}</strong>
          ${!isAiUnconfigured && m.modelUsed ? `<span class="ac-msg-model">${esc(shortModelName(m.modelUsed))}</span>` : ''}
        </div>
        ${statusHtml}
      </div>
      ${stepsHtml}
      ${
        isRun && (!displayContent || (/正在思考与执行|正在排队|正在拉起协同频道|处理中…/.test(displayContent) && displayContent.length <= 120))
          ? `
            <div class="ac-thinking-stage is-compact">
              <div class="ac-thinking-head">
                <span class="ac-thinking-orb" aria-hidden="true"></span>
                <span class="ac-thinking-label">${esc(m.status === 'queued' ? '已提交调度，等待执行…' : '正在思考并组织回答…')}</span>
              </div>
              <div class="ac-thinking-bars" aria-hidden="true"><span></span><span></span></div>
            </div>
          `
          : displayContent
            ? `<div class="qa-agent-text ac-msg-text ${isRun ? 'is-streaming-reveal' : ''}">${renderMarkdownLite(displayContent)}${isRun ? '<span class="ac-stream-caret" aria-hidden="true"></span>' : ''}</div>`
            : ''
      }
      ${agentAttHtml}
      ${genUiHtml}
      ${panelCardsHtml}
      ${unconfiguredCtaHtml}
      ${spawnedHtml}
      ${approvalHtml}
      ${
        !isRun && !isAiUnconfigured
          ? `<div class="ac-msg-actions" style="margin-top:6px;">
              <button type="button" class="ac-act-btn ${m.status === 'failed' || m.status === 'error' || m.status === 'expired' ? 'is-retry-primary' : ''}" data-ad-retry-msg="${esc(m.id)}">↻ 重新回答</button>
            </div>`
          : ''
      }
    </div>
  `;
}

function renderAssistantDrawerStream({ scrollBottom = false, stickIfNearBottom = false } = {}) {
  const streamEl = document.getElementById('adMessageStream');
  if (!streamEl) return;

  const wasNearBottom =
    streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight <= 72;
  const prevScrollTop = streamEl.scrollTop;

  const state = store.get();
  const activeItem = ALL_NAV_ITEMS.find((i) => i.id === state.currentView) || HOME_NAV_ITEM;

  if (adLoadingHistory && !adMessages.length) {
    streamEl.innerHTML = `<div class="qa-empty"><div class="qa-empty-desc">正在同步主助理小黑历史对话…</div></div>`;
    return;
  }

  if (!adMessages.length) {
    streamEl.innerHTML = `
      <div class="qa-empty">
        <div class="qa-empty-title">小黑</div>
        <div class="qa-empty-desc ac-title-with-ico" style="justify-content:center;">${MAP_PIN_ICO_SVG}<span>${esc(activeItem.label)}</span></div>
      </div>
    `;
    return;
  }

  const rMap = new Map(adRoles.map((r) => [r.id, r]));
  streamEl.innerHTML = adMessages.map((m) => renderAssistantMessageHtml(m, rMap)).join('');

  if (scrollBottom || (stickIfNearBottom && wasNearBottom)) {
    streamEl.scrollTop = streamEl.scrollHeight;
  } else {
    streamEl.scrollTop = prevScrollTop;
  }

  streamEl.querySelectorAll('[data-ad-toggle-trace]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.getAttribute('data-ad-toggle-trace') || '';
      const willOpen = !adOpenTraceIds.has(sid);
      if (willOpen) adOpenTraceIds.add(sid);
      else adOpenTraceIds.delete(sid);
      btn.closest('.ac-steps-wrap')?.classList.toggle('open', willOpen);
      const arrow = btn.querySelector('.ac-steps-arrow');
      if (arrow) arrow.textContent = willOpen ? '▾' : '▸';
    });
  });

  streamEl.querySelectorAll('[data-ad-approve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const msgId = btn.getAttribute('data-ad-approve');
      const decision = btn.getAttribute('data-decision') || 'approve';
      const digest = btn.getAttribute('data-ad-digest') || '';
      if (!msgId) return;
      btn.disabled = true;
      try {
        const res = await apiPost(`/api/agent-chat/messages/${encodeURIComponent(msgId)}/approve`, {
          decision,
          scope: 'once',
          ...(digest ? { digest } : {}),
        });
        toast(decision === 'approve' ? '已批准并执行操作' : '已拒绝该操作', 'info');
        if (res?.message) {
          adMessages = adMessages.map((m) => (m.id === msgId ? res.message : m));
        }
        if (decision === 'approve') {
          checkAndHandleMutatedViews(res, `approve:${msgId}`);
          if (!adAppliedMutationKeys.has(`approve:${msgId}`)) {
            adAppliedMutationKeys.add(`approve:${msgId}`);
            refreshCurrentView().catch(() => {});
            refreshOverview().catch(() => {});
            toast('✦ 小黑已同步更新当前页面', 'ok');
          }
        }
        window.dispatchEvent(
          new CustomEvent('homenet:assistant-messages-updated', { detail: { source: 'drawer' } })
        );
        renderAssistantDrawerStream();
        scheduleAssistantPoll();
      } catch (err) {
        btn.disabled = false;
        toast(err?.message || '审批操作失败', 'danger');
      }
    });
  });

  streamEl.querySelectorAll('[data-ad-retry-msg]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const msgId = btn.getAttribute('data-ad-retry-msg') || '';
      if (!msgId) return;
      btn.disabled = true;
      try {
        await apiPost(
          `/api/agent-chat/rooms/${encodeURIComponent(ASSISTANT_ROOM_ID)}/messages/${encodeURIComponent(msgId)}/retry`,
          {}
        );
        toast('已按当前模型重新发起回答', 'info');
        await fetchAssistantHistory({ silent: true, scrollBottom: true });
        scheduleAssistantPoll();
        window.dispatchEvent(
          new CustomEvent('homenet:assistant-messages-updated', { detail: { source: 'drawer' } })
        );
      } catch (err) {
        btn.disabled = false;
        toast(err?.message || '重新回答失败', 'danger');
      }
    });
  });

  streamEl.querySelectorAll('[data-enter-spawn-channel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const roomId = btn.getAttribute('data-enter-spawn-channel') || '';
      if (roomId) {
        handleSelectChannelFromShell(roomId);
      }
    });
  });

  const openDrawerSpawnRename = (cardKey, curName) => {
    if (!cardKey) return;
    adEditingSpawnCardKey = cardKey;
    adEditingSpawnDraft = curName || '';
    renderAssistantDrawerStream();
    const inp = streamEl.querySelector(`[data-spawn-card-key="${CSS.escape(cardKey)}"][data-spawn-rename-input]`);
    if (inp) {
      inp.focus();
      inp.select();
    }
  };

  streamEl.querySelectorAll('[data-spawn-rename-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openDrawerSpawnRename(
        btn.getAttribute('data-spawn-card-key') || '',
        btn.getAttribute('data-spawn-cur-name') || ''
      );
    });
  });

  streamEl.querySelectorAll('[data-spawn-title-dbl]').forEach((el) => {
    el.addEventListener('dblclick', () => {
      openDrawerSpawnRename(
        el.getAttribute('data-spawn-card-key') || '',
        el.getAttribute('data-spawn-cur-name') || ''
      );
    });
  });

  streamEl.querySelectorAll('[data-spawn-rename-input]').forEach((inp) => {
    let committed = false;
    const roomId = inp.getAttribute('data-spawn-rename-input') || '';
    inp.addEventListener('input', (e) => {
      adEditingSpawnDraft = e.target.value;
    });
    inp.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (committed) return;
        committed = true;
        commitSidebarOrDrawerRename(roomId, inp.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        committed = true;
        adEditingSpawnCardKey = '';
        adEditingSpawnDraft = '';
        renderAssistantDrawerStream();
      }
    });
    inp.addEventListener('blur', () => {
      if (committed) return;
      committed = true;
      commitSidebarOrDrawerRename(roomId, inp.value);
    });
  });

  streamEl.querySelectorAll('[data-ac-copy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = btn.getAttribute('data-ac-copy') || '';
      navigator.clipboard?.writeText?.(text).then(
        () => toast('已复制到剪贴板', 'ok'),
        () => toast('复制失败', 'warn')
      );
    });
  });

  streamEl.querySelectorAll('[data-go-ai-config]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetView = btn.getAttribute('data-go-ai-config') || 'agent-settings';
      closeAssistantDrawer();
      store.navigate(targetView, targetView === 'agent-settings' ? { section: 'dsh' } : null);
    });
  });

  streamEl.querySelectorAll('[data-panel-nav-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetView = btn.getAttribute('data-panel-nav-view') || 'home';
      store.navigate(targetView);
    });
  });

  bindGenUiInteractions(streamEl, {
    onNavigate: (view) => {
      if (view) store.navigate(view);
    },
    onSendPrompt: (promptText) => {
      const cleanPrompt = String(promptText || '').trim();
      if (cleanPrompt) {
        sendAssistantMessage({ overrideText: cleanPrompt });
      }
    },
    onCopy: (_val, info) => {
      toast(info?.ok === false ? '复制失败' : '已复制到剪贴板', info?.ok === false ? 'warn' : 'ok');
    },
  });
}

function syncAssistantDrawerChrome(state) {
  const drawer = document.getElementById('aiAssistantDrawer');
  if (!drawer) return;
  const activeItem = ALL_NAV_ITEMS.find((i) => i.id === state.currentView) || HOME_NAV_ITEM;
  const ctxEnabled = Boolean(state.copilotContextAware);
  const ctxBtn = document.getElementById('adBtnCtxToggle');
  if (ctxBtn) {
    ctxBtn.classList.toggle('enabled', ctxEnabled);
    ctxBtn.innerHTML = `${MAP_PIN_ICO_SVG}<span>${esc(ctxEnabled ? `当前页：${activeItem.label}` : `当前页：${activeItem.label} (已关)`)}</span>`;
  }
  const unconfBanner = document.getElementById('adUnconfiguredBanner');
  if (unconfBanner) {
    unconfBanner.classList.toggle('visible', state.aiEngineStatus?.mode === 'unconfigured');
  }
  const chipsBar = document.getElementById('adChipsBar');
  if (chipsBar) {
    chipsBar.innerHTML = renderAssistantChipsHtml(state);
    bindAssistantChipEvents(chipsBar);
  }
  if (!adMessages.length && !adLoadingHistory) {
    renderAssistantDrawerStream();
  }
}

function bindAssistantChipEvents(chipsBar) {
  chipsBar.querySelectorAll('[data-ad-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const promptText = btn.getAttribute('data-ad-chip') || '';
      const inputEl = document.getElementById('adInput');
      if (promptText.endsWith('：') || promptText.endsWith(':')) {
        adInputText = promptText;
        if (inputEl) {
          inputEl.value = promptText;
          syncAdInputHeight(inputEl);
          inputEl.focus();
          inputEl.setSelectionRange(promptText.length, promptText.length);
        }
        return;
      }
      sendAssistantMessage({ overrideText: promptText });
    });
  });

  chipsBar.querySelectorAll('[data-ad-multi-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const state = store.get();
      const activeItem = ALL_NAV_ITEMS.find((i) => i.id === state.currentView) || HOME_NAV_ITEM;
      const promptText = `请针对当前「${activeItem.label}」关联的节点、网关、安全与资源状态执行多角色联合深度巡检，并输出交叉复核结论与优化建议。`;
      sendAssistantMessage({ overrideText: promptText });
    });
  });
}

function syncAdInputHeight(el = document.getElementById('adInput')) {
  if (!el || el.tagName !== 'TEXTAREA') return;
  el.style.height = 'auto';
  const minH = 36;
  const maxH = 112;
  const nextH = Math.min(Math.max(el.scrollHeight || minH, minH), maxH);
  el.style.height = `${nextH}px`;
}

async function sendAssistantMessage({ overrideText = '' } = {}) {
  const inputEl = document.getElementById('adInput');
  const rawText = String(overrideText || (inputEl ? inputEl.value : adInputText)).trim();
  const attachmentsToSend = overrideText ? [] : [...adPendingAttachments];
  const attachmentIds = attachmentsToSend.map((a) => a.id).filter(Boolean);
  const text = rawText || attachmentsToSend.map((a) => a.label || a.filename).join(' ');
  if ((!text && !attachmentIds.length) || adSending) return;

  const state = store.get();
  const activeItem = ALL_NAV_ITEMS.find((i) => i.id === state.currentView) || HOME_NAV_ITEM;
  const ctxEnabled = Boolean(state.copilotContextAware);

  adSending = true;
  if (!overrideText) {
    adInputText = '';
    if (inputEl) {
      inputEl.value = '';
      syncAdInputHeight(inputEl);
    }
    adPendingAttachments = [];
    renderDrawerAttachBar();
  }
  syncAssistantDrawerChrome(state);

  const sendBtn = document.getElementById('adBtnSend');
  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.textContent = '发送中…';
  }

  const tempUserMsg = {
    id: `temp-u-${Date.now()}`,
    senderType: 'user',
    content: text,
    meta: attachmentIds.length ? { attachments: attachmentsToSend } : {},
    pageContext: { view: state.currentView, label: activeItem.label, enabled: ctxEnabled },
    createdAt: new Date().toISOString(),
  };
  const tempAgentMsg = {
    id: `temp-a-${Date.now()}`,
    senderType: 'agent',
    roleId: 'chief',
    roleName: '小黑',
    status: 'running',
    content: '',
    createdAt: new Date().toISOString(),
  };
  adMessages = [...adMessages, tempUserMsg, tempAgentMsg];
  renderAssistantDrawerStream({ scrollBottom: true });
  syncAssistantTriggerButton();

  try {
    await ensureAssistantBootstrap();
    const res = await apiPost(
      `/api/agent-chat/rooms/${encodeURIComponent(ASSISTANT_ROOM_ID)}/messages`,
      {
        content: text,
        pageContext: {
          view: state.currentView,
          label: activeItem.label,
          enabled: ctxEnabled,
        },
        ...(attachmentIds.length ? { attachmentIds } : {}),
      }
    );

    checkAndHandleMutatedViews(res, `post:${res?.userMessage?.id || Date.now()}`);
    const spawnedMsg = (Array.isArray(res?.agentMessages) ? res.agentMessages : []).find(
      (am) => am?.spawnedChannel?.roomId
    );
    if (spawnedMsg?.spawnedChannel) {
      syncSpawnedChannelsIntoGlobalStore([spawnedMsg]);
      toast(`✦ 小黑已自动新建协同频道 #${spawnedMsg.spawnedChannel.name || '协同频道'}`, 'ok');
    }

    window.dispatchEvent(
      new CustomEvent('homenet:assistant-messages-updated', { detail: { source: 'drawer' } })
    );
    await fetchAssistantHistory({ silent: true, scrollBottom: true });
    scheduleAssistantPoll();
    refreshAiSummaryQuietly();
  } catch (err) {
    adMessages = adMessages.filter((m) => m !== tempUserMsg && m !== tempAgentMsg);
    if (!overrideText) {
      adInputText = rawText;
      if (inputEl) {
        inputEl.value = rawText;
        syncAdInputHeight(inputEl);
      }
      if (attachmentsToSend.length) {
        adPendingAttachments = [...attachmentsToSend];
        renderDrawerAttachBar();
      }
    }
    renderAssistantDrawerStream();
    syncAssistantDrawerChrome(store.get());
    toast(err?.message || '发送指令失败', 'danger');
  } finally {
    adSending = false;
    const nextBtn = document.getElementById('adBtnSend');
    if (nextBtn) {
      nextBtn.disabled = false;
      nextBtn.innerHTML = `<span>发送</span>${SEND_ICO_SVG}`;
    }
    syncAssistantTriggerButton();
  }
}

function closeAssistantDrawer() {
  adOpen = false;
  adImeComposing = false;
  adEditingSpawnCardKey = '';
  stopAssistantPolling();
  if (adRefreshDebounceTimer) {
    clearTimeout(adRefreshDebounceTimer);
    adRefreshDebounceTimer = null;
  }
  if (adDeltaRafId !== null) {
    cancelAnimationFrame(adDeltaRafId);
    adDeltaRafId = null;
  }
  const drawer = document.getElementById('aiAssistantDrawer');
  if (drawer) {
    drawer.classList.remove('open', 'is-open');
    drawer.setAttribute('aria-hidden', 'true');
  }
  if (store.get().copilotOpen) {
    store.set({ copilotOpen: false });
  }
  syncAssistantTriggerButton();
}

function openAssistantDrawer() {
  const state = store.get();
  if (!state.authenticated) return;

  // In Chat mode: switch directly to top-pinned `✦ 主助理 · 小黑` and focus composer (NO overlapping drawer!)
  if (AI_SPACE_VIEWS.has(state.currentView) || state.navSpace === 'ai') {
    handleSelectChannelFromShell(ASSISTANT_ROOM_ID, { focusComposer: true });
    return;
  }

  adOpen = true;
  adImeComposing = false;
  store.set({ copilotOpen: true });
  applyOptimisticRoomsPatch(
    (list) =>
      list.map((r) =>
        r && r.id === ASSISTANT_ROOM_ID && Number(r.unreadCount || 0) > 0 ? { ...r, unreadCount: 0 } : r
      ),
    { syncExternal: true }
  );
  const drawer = document.getElementById('aiAssistantDrawer');
  if (drawer) {
    syncAssistantDrawerChrome(store.get());
    drawer.classList.add('open', 'is-open');
    drawer.setAttribute('aria-hidden', 'false');
  }
  syncAssistantTriggerButton();
  fetchAssistantHistory({ silent: adMessages.length > 0, scrollBottom: adMessages.length === 0 }).then(() => {
    if (adOpen) scheduleAssistantPoll();
  });
  requestAnimationFrame(() => {
    const inputEl = document.getElementById('adInput');
    if (inputEl) {
      syncAdInputHeight(inputEl);
      inputEl.focus();
    }
  });
}

function toggleAssistantDrawer() {
  const state = store.get();
  if (!state.authenticated) return;
  if (AI_SPACE_VIEWS.has(state.currentView) || state.navSpace === 'ai') {
    handleSelectChannelFromShell(ASSISTANT_ROOM_ID, { focusComposer: true });
    return;
  }
  if (adOpen) closeAssistantDrawer();
  else openAssistantDrawer();
}

async function openSettings(options = {}) {
  if (!store.get().authenticated) return;
  const requestedTab = typeof options === 'string' ? options : options?.tab;
  if (String(requestedTab || '').trim().toLowerCase() === 'plugins') {
    const pid = typeof options === 'object' ? options?.pluginId || options?.plugin || '' : '';
    store.navigate('plugins', pid ? { pluginId: pid } : null);
    return;
  }
  try {
    settingsModPromise = settingsModPromise || import('./views/settings.js');
    const mod = await settingsModPromise;
    if (typeof mod.openSettingsModal === 'function') {
      mod.openSettingsModal(buildViewCtx(), options);
    }
  } catch (err) {
    settingsModPromise = null;
    console.error('[app] failed to open settings modal:', err);
    toast(err?.message || '打开系统设置失败', 'danger');
  }
}

function closeSettings(immediate = true) {
  if (settingsModPromise) {
    settingsModPromise
      .then((mod) => {
        if (typeof mod.closeSettingsModal === 'function') {
          mod.closeSettingsModal(immediate);
        }
      })
      .catch(() => {});
  }
  const backdrop = document.getElementById('codexSettingsBackdrop');
  if (backdrop) {
    backdrop.classList.remove('open');
    backdrop.style.display = 'none';
    backdrop.remove();
  }
}

function runCleanup(fn) {
  if (typeof fn === 'function') {
    try {
      fn();
    } catch (err) {
      console.error('[app] cleanup error:', err);
    }
  }
}

function syncThemeToggleButton() {
  const theme = getTheme();
  const iconEl = document.getElementById('topbarThemeIcon');
  const labelEl = document.getElementById('topbarThemeLabel');
  if (iconEl) iconEl.innerHTML = theme === 'dark' ? SUN_SVG : MOON_SVG;
  if (labelEl) labelEl.textContent = theme === 'dark' ? '浅色' : '深色';
}

/* ============================================================================
 * Spotlight Command Palette (Ctrl+K / Cmd+K)
 * ============================================================================ */
function closeCommandPalette() {
  const host = document.getElementById('cmdPaletteHost');
  if (host) host.innerHTML = '';
}

function openCommandPalette() {
  const state = store.get();
  if (!state.authenticated) return;
  closeTopbarNotifPopover();
  const host = document.getElementById('cmdPaletteHost');
  if (!host) return;

  const isDark = getTheme() === 'dark';
  const channelActions = getEffectiveChannelsList(state)
    .filter((r) => !isAssistantRoom(r) && !isSubagentRoom(r) && !isInboxBoundTaskRoom(r) && !r.archived)
    .map((r) => ({
      id: `ch:${r.id}`,
      title: `进入频道 #${r.name}`,
      sub: r.topic || (isSpawnedChannel(r) ? '✦ 主助理自动派生协同频道' : '多角色协作频道'),
      tag: '# CHANNEL',
      run: () => handleSelectChannelFromShell(r.id),
    }));

  const actions = [
    {
      id: 'act:assistant-main',
      title: '前往 ✦ 主助理 · 小黑',
      sub: '打开 Chat 主助理 1v1 会话（与 Panel 右侧悬浮栏互通）',
      tag: 'Chat',
      run: () => handleSelectChannelFromShell(ASSISTANT_ROOM_ID, { focusComposer: true }),
    },
    {
      id: 'act:chief-inbox',
      title: '前往 收件箱 · 统一分诊工作台',
      sub: '集中处理告警通知、待拍板提案、待跟进事项与每日简报',
      tag: 'Inbox',
      run: () => store.navigate('agent-inbox'),
    },
    {
      id: 'act:assistant-drawer',
      title: '唤醒 / 聚焦 AI 助理 · 小黑 (Ctrl+J)',
      sub: '在 Panel 页面滑出右侧悬浮助理边栏，或在 Chat 页面聚焦主助理',
      tag: 'Ctrl J',
      run: () => toggleAssistantDrawer(),
    },
    {
      id: 'act:switch-chat',
      title: '切换至 Chat 协同模块',
      sub: '进入主助理小黑、#频道 多角色工作空间与定时任务',
      tag: 'Chat',
      run: () => switchTopbarMode('chat'),
    },
    {
      id: 'act:switch-work',
      title: '切换至 Panel 控制平面',
      sub: '返回基础设施监控、门户、个人空间、网络与安全业务页',
      tag: 'Panel',
      run: () => switchTopbarMode('work'),
    },
    ...channelActions,
    ...getEffectiveAllNavItems().map((item) => ({
      id: `nav:${item.id}`,
      title: `前往 ${item.label}`,
      sub: item.desc,
      tag: item.groupTitle || 'Panel',
      run: () => store.navigate(item.id),
    })),
    {
      id: 'act:dsh-settings',
      title: '配置 12 号机 DSH 连接与罗小黑角色池',
      sub: '前往角色池与 MCP 管理 DSH Token、LiteLLM 密钥与 19 款栖序罗小黑角色外观',
      tag: 'Chat',
      run: () => store.navigate('agent-settings', { section: 'dsh' }),
    },
    {
      id: 'act:mcp-settings',
      title: '打开 Kuro Hub MCP 42 工具授权与在线调试台',
      sub: '管理分级授权令牌、12 号机 DSH 一键接入向导与 42 项全站工具在线试跑',
      tag: 'Chat',
      run: () => store.navigate('agent-settings', { section: 'mcp' }),
    },
    {
      id: 'act:plugins',
      title: '插件配置中心',
      sub: '管理内置与自定义插件、配置参数与 Vault 凭据、Panel 导航布局与 AI/MCP 权限',
      tag: 'PLUGINS',
      run: () => store.navigate('plugins'),
    },
    {
      id: 'act:settings',
      title: '系统设置',
      sub: '账号安全、模型网关、主题外观、核心运行状态与快照备份',
      tag: 'SETTINGS',
      run: () => openSettings(),
    },
    {
      id: 'act:pve-hosts',
      title: '管理 PVE 主机连接与 API Token',
      sub: '添加、编辑或测试多台 Proxmox VE 宿主机节点',
      tag: 'PVE',
      run: () => {
        store.navigate('pve');
        setTimeout(() => window.dispatchEvent(new CustomEvent('homenet:pve-open-hosts')), 180);
      },
    },
    {
      id: 'act:theme',
      title: isDark ? '切换为浅色外观（Apple Porcelain）' : '切换为深色外观（Apple Graphite）',
      sub: '即时切换全局明暗主题并重绘图表与拓扑',
      tag: 'THEME',
      run: () => {
        const next = toggleTheme();
        toast(next === 'dark' ? '已切换至深色外观' : '已切换至浅色外观', 'info');
      },
    },
    {
      id: 'ext:pve',
      title: '打开 PVE 原生管理面板',
      sub: '/native/pve/',
      tag: 'NATIVE ↗',
      run: () => window.open('/native/pve/', '_blank', 'noopener,noreferrer'),
    },
    {
      id: 'ext:openlucky',
      title: '打开 OpenLucky 原生控制台',
      sub: '/native/openlucky/',
      tag: 'NATIVE ↗',
      run: () => window.open('/native/openlucky/', '_blank', 'noopener,noreferrer'),
    },
    {
      id: 'act:refresh',
      title: '刷新当前视图与遥测数据',
      sub: '重新拉取当前模块实时状态',
      tag: 'ACTION',
      run: () => refreshCurrentView(),
    },
    {
      id: 'act:logout',
      title: '退出登录',
      sub: '销毁当前管理会话并返回登录页',
      tag: 'AUTH',
      run: () => handleLogout(),
    },
  ];

  let selectedIdx = -1;
  let filtered = actions;

  host.innerHTML = `
    <div class="cmd-backdrop" id="cmdBackdrop">
      <div class="cmd-box" role="dialog" aria-modal="true" aria-label="Spotlight 快捷命令">
        <div class="cmd-input-row">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="cmdSearchInput" type="text" placeholder="搜索 #频道、Panel 页面或快捷操作…" aria-label="搜索模块、频道或快捷操作" autocomplete="off" />
          <span class="kbd">ESC</span>
        </div>
        <div class="cmd-list" id="cmdList"></div>
      </div>
    </div>
  `;

  const input = document.getElementById('cmdSearchInput');
  const listEl = document.getElementById('cmdList');
  const backdrop = document.getElementById('cmdBackdrop');

  function renderList() {
    if (!filtered.length) {
      listEl.innerHTML = `<div style="padding:22px;text-align:center;color:var(--text-muted);font-size:12.5px;">没有匹配的命令</div>`;
      return;
    }
    listEl.innerHTML = filtered
      .map(
        (item, idx) => `
      <button type="button" class="cmd-item ${idx === selectedIdx ? 'selected' : ''}" data-cmd-idx="${idx}">
        <div class="cmd-item-left">
          <div>
            <div class="cmd-item-title">${esc(item.title)}</div>
            <div class="cmd-item-sub">${esc(item.sub)}</div>
          </div>
        </div>
        <span class="kbd">${esc(item.tag)}</span>
      </button>
    `
      )
      .join('');

    listEl.querySelectorAll('[data-cmd-idx]').forEach((btn) => {
      btn.addEventListener('mouseenter', () => {
        const idx = Number(btn.getAttribute('data-cmd-idx'));
        if (idx !== selectedIdx) {
          selectedIdx = idx;
          listEl.querySelectorAll('[data-cmd-idx]').forEach((el, i) => {
            el.classList.toggle('selected', i === selectedIdx);
          });
        }
      });
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-cmd-idx'));
        const item = filtered[idx];
        closeCommandPalette();
        item?.run();
      });
    });
  }

  input?.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    filtered = q
      ? actions.filter(
          (a) =>
            a.title.toLowerCase().includes(q) ||
            a.sub.toLowerCase().includes(q) ||
            a.tag.toLowerCase().includes(q)
        )
      : actions;
    selectedIdx = -1;
    renderList();
  });

  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeCommandPalette();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!filtered.length) return;
      selectedIdx = selectedIdx < 0 ? 0 : (selectedIdx + 1) % filtered.length;
      renderList();
      listEl.querySelector(`[data-cmd-idx="${selectedIdx}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!filtered.length) return;
      selectedIdx = selectedIdx <= 0 ? filtered.length - 1 : selectedIdx - 1;
      renderList();
      listEl.querySelector(`[data-cmd-idx="${selectedIdx}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const q = (input?.value || '').trim();
      const targetIdx = selectedIdx >= 0 ? selectedIdx : q ? 0 : -1;
      if (targetIdx < 0) return;
      const item = filtered[targetIdx];
      closeCommandPalette();
      item?.run();
    }
  });

  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) closeCommandPalette();
  });

  renderList();
  input?.focus();
}

function switchTopbarMode(targetMode) {
  const cur = store.get();
  closeSettings(true);
  closeTopbarNotifPopover();
  hideNavFloatTip();
  hideRichTooltip();
  document.getElementById('appShell')?.classList.remove('mobile-nav-open');
  document.getElementById('sidebarScrim')?.classList.remove('open');

  if (targetMode === 'chat') {
    if (adOpen) closeAssistantDrawer();
    if (cur.navSpace !== 'ai' || !AI_SPACE_VIEWS.has(cur.currentView)) {
      store.navigate(cur.lastAiView || 'agent-chat');
    }
  } else if (cur.navSpace !== 'infra' || AI_SPACE_VIEWS.has(cur.currentView)) {
    store.navigate(cur.lastInfraView || 'home');
  }
  syncTopbarModeSlider({ animate: true });
}

/* ============================================================================
 * Auth / Logout
 * ============================================================================ */
async function handleLogout() {
  try {
    await apiPost('/api/auth/logout');
  } catch {
    // ignore logout error
  }
  stopAgentChatSse();
  stopUnreadRoomsPoll();
  stopOverviewPoll();
  stopAssistantPolling();
  resetAssistantNotifState();
  unreadScheduleResultsCount = 0;
  closeAssistantDrawer();
  adMessages = [];
  sidebarDmTreeExpanded.clear();
  sidebarSessionBusy = false;
  closeDrawer(true);
  closeModal(true);
  closeSettings(true);
  closeCommandPalette();
  hideRichTooltip();
  shellMounted = false;
  abortCurrentMount();
  renderedViewKey = null;
  document.body.classList.remove('is-agent-chat-view', 'is-ai-space-shell');
  document.getElementById('appShell')?.classList.remove('is-agent-chat-view', 'is-ai-space-shell');
  runCleanup(currentCleanup);
  currentCleanup = null;
  store.set({
    authenticated: false,
    user: null,
    overview: null,
    overviewUpdatedAt: 0,
    meshSummary: null,
    vpsSummary: null,
    openluckySummary: null,
    pveSummary: null,
    aiSummary: null,
    aiEngineStatus: null,
    agentChatSummary: null,
  });
  installUnifiedSelects();
  bootstrap();
}

/* ============================================================================
 * Shell Rendering (Single-Layer Chat / Work Sidebar + Topbar Switch + Right Drawer)
 * ============================================================================ */
function resolveTopbarMeta(state) {
  const isAiSpace = state.navSpace === 'ai';
  if (state.currentView === 'agent-inbox') {
    return {
      groupTitle: 'Chat',
      label: '收件箱',
      desc: '统一分诊与动态中心',
    };
  }
  if (state.currentView === 'agent-chat') {
    const rooms = getEffectiveChannelsList(state);
    const activeRoom = rooms.find((r) => r.id === state.activeChannelId);
    if (state.activeChannelId === CHIEF_INBOX_ROOM_ID || isInboxRoom(activeRoom) || isInboxBoundTaskRoom(activeRoom)) {
      return {
        groupTitle: 'Chat',
        label: isInboxBoundTaskRoom(activeRoom) ? activeRoom.name || '收件箱追踪' : '收件箱',
        desc: isInboxBoundTaskRoom(activeRoom) ? '收件箱追踪会话' : '动态与告警流',
      };
    }
    if (!activeRoom || isAssistantRoom(activeRoom)) {
      return {
        groupTitle: 'Chat',
        label: '✦ 主助理 · 小黑',
        desc: '',
      };
    }
    return {
      groupTitle: isSpawnedChannel(activeRoom) ? '✦ 助理派生' : '频道',
      label: `# ${activeRoom.name}`,
      desc: activeRoom.description || activeRoom.topic || '',
    };
  }
  const activeItem =
    getEffectiveAllNavItems().find((i) => i.id === state.currentView) ||
    ALL_NAV_ITEMS.find((i) => i.id === state.currentView) ||
    HOME_NAV_ITEM;
  return {
    groupTitle: activeItem.groupTitle || (isAiSpace ? 'Chat' : 'Panel'),
    label: activeItem.label,
    desc: activeItem.desc || '',
  };
}

function renderWorkSidebarPaneHtml(state) {
  const { topItems, groups, bottomItems, logsManaged } = getEffectiveWorkNav(state);
  return `
    <button
      type="button"
      class="nav-home-solo ${state.currentView === 'home' ? 'active' : ''}"
      data-nav-view="home"
      title="首页"
    >
      <span class="nav-group-icon-box tone-blue">${HOME_NAV_ITEM.icon}</span>
      <span class="nav-label">首页</span>
      <span class="nav-badge" data-nav-badge="home" style="display:none;"></span>
    </button>

    ${topItems
      .map(
        (item) => `
      <button
        type="button"
        class="nav-home-solo ${item.id === state.currentView ? 'active' : ''}"
        data-nav-view="${esc(item.id)}"
        title="${esc(item.label)}"
      >
        <span class="nav-group-icon-box tone-${esc(item.tone || 'blue')}">${item.icon}</span>
        <span class="nav-label">${esc(item.label)}</span>
        <span class="nav-badge" data-nav-badge="${esc(item.id)}" style="display:none;"></span>
      </button>
    `
      )
      .join('')}

    ${groups
      .map((group) => {
        const hasActive = group.items.some((i) => i.id === state.currentView);
        const isCollapsed = Boolean(collapsedGroups[group.id]) && !hasActive;
        return `
          <div class="nav-group ${hasActive ? 'has-active' : ''} ${isCollapsed ? 'collapsed' : ''}" data-nav-group="${esc(group.id)}">
            <button type="button" class="nav-group-trigger" data-toggle-group="${esc(group.id)}" aria-expanded="${String(!isCollapsed)}">
              <span class="nav-group-icon-box tone-${esc(group.tone || 'blue')}">${group.icon}</span>
              <span class="nav-group-title">${esc(group.title)}</span>
              ${CHEVRON_SVG}
            </button>
            <div class="nav-sublist" style="max-height:${group.items.length * 42 + 12}px;">
              ${group.items
                .map(
                  (item) => `
                <button
                  type="button"
                  class="nav-item ${item.id === state.currentView ? 'active' : ''}"
                  data-nav-view="${esc(item.id)}"
                  title="${esc(item.label)}"
                >
                  ${item.icon}
                  <span class="nav-label">${esc(item.label)}</span>
                  <span class="nav-badge" data-nav-badge="${esc(item.id)}" style="display:none;"></span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>
        `;
      })
      .join('')}

    ${bottomItems
      .map(
        (item) => `
      <button
        type="button"
        class="nav-home-solo ${item.id === 'logs' ? 'nav-logs-solo' : ''} ${item.id === state.currentView ? 'active' : ''}"
        data-nav-view="${esc(item.id)}"
        title="${esc(item.id === 'logs' ? '统一日志管理中心' : item.label)}"
      >
        <span class="nav-group-icon-box tone-${esc(item.tone || (item.id === 'logs' ? 'amber' : 'teal'))}">${item.icon}</span>
        <span class="nav-label">${esc(item.label)}</span>
        <span class="nav-badge" data-nav-badge="${esc(item.id)}" style="display:none;"></span>
      </button>
    `
      )
      .join('')}

    ${
      !logsManaged
        ? `
    <button
      type="button"
      class="nav-home-solo nav-logs-solo ${state.currentView === 'logs' ? 'active' : ''}"
      data-nav-view="logs"
      title="统一日志管理中心"
    >
      <span class="nav-group-icon-box tone-amber">${LOGS_NAV_ITEM.icon}</span>
      <span class="nav-label">${esc(LOGS_NAV_ITEM.label)}</span>
      <span class="nav-badge" data-nav-badge="logs" style="display:none;"></span>
    </button>
    `
        : ''
    }

    <button
      type="button"
      class="nav-home-solo nav-plugins-solo ${state.currentView === 'plugins' ? 'active' : ''}"
      id="navPanelPlugins"
      data-nav-view="plugins"
      title="插件配置中心 · 管理内置与自定义插件"
    >
      <span class="nav-group-icon-box tone-indigo">${PLUGINS_NAV_ITEM.icon}</span>
      <span class="nav-label">插件中心</span>
      <span class="nav-badge" data-nav-badge="plugins" style="display:none;"></span>
    </button>
  `;
}

function bindWorkSidebarPaneEvents(paneEl) {
  if (!paneEl) return;
  paneEl.querySelectorAll('[data-toggle-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const gid = btn.getAttribute('data-toggle-group');
      const groupEl = gid ? paneEl.querySelector(`[data-nav-group="${CSS.escape(gid)}"]`) : null;
      if (!groupEl) return;
      const nextCollapsed = !groupEl.classList.contains('collapsed');
      groupEl.classList.toggle('collapsed', nextCollapsed);
      btn.setAttribute('aria-expanded', String(!nextCollapsed));
      collapsedGroups[gid] = nextCollapsed;
      saveCollapsedGroups(collapsedGroups);
    });
  });

  paneEl.querySelectorAll('[data-nav-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-nav-view');
      if (target !== 'settings') closeSettings(true);
      hideNavFloatTip();
      hideRichTooltip();
      closeMobileNav();
      const wasActive = store.get().currentView === target;
      store.navigate(target);
      if (wasActive && target) {
        recoverViewIfHostMismatch(target);
      }
    });
    if (btn.getAttribute('data-nav-view') === 'logs') {
      btn.addEventListener('mouseenter', () => showNavFloatTip(btn));
      btn.addEventListener('mouseleave', hideNavFloatTip);
      btn.addEventListener('focus', () => showNavFloatTip(btn));
      btn.addEventListener('blur', hideNavFloatTip);
    }
  });
}

function refreshWorkSidebarNav() {
  const pane = document.getElementById('sidebarInfraPane');
  if (!pane) return;
  pane.innerHTML = renderWorkSidebarPaneHtml(store.get());
  bindWorkSidebarPaneEvents(pane);
}

function buildShellHtml(state) {
  const user = state.user || {};
  const username = user.username || 'admin';
  const activeWorkItem = ALL_NAV_ITEMS.find((i) => i.id === state.currentView) || HOME_NAV_ITEM;
  const isDark = getTheme() === 'dark';
  const isAiSpace = state.navSpace === 'ai';
  const ctxEnabled = Boolean(state.copilotContextAware);
  const isInboxActive = isInboxCurrentlyActive(state);
  const isAssistantActive = isAssistantCurrentlyActive(state);
  const isChatView = state.currentView === 'agent-chat';
  const isAiSpaceShell = AI_SPACE_VIEWS.has(state.currentView);
  const hasManyChannels = countVisibleSidebarChannels(state) >= 8 || Boolean(sidebarChannelQuery);

  return `
    <div class="app-shell ${state.sidebarCollapsed ? 'sidebar-collapsed' : ''} ${isAiSpaceShell ? 'is-ai-space-shell' : ''} ${isChatView ? 'is-agent-chat-view' : ''}" id="appShell">
      <div class="sidebar-scrim" id="sidebarScrim"></div>

      <aside class="sidebar ${isAiSpace ? 'is-chat-mode' : 'is-work-mode'}" aria-label="主导航">
        <div class="sidebar-head">
          <div class="brand">
            <span class="brand-mark" aria-hidden="true">
              <img src="/icon-128.png?v=20261205v10" alt="Kuro Hub" width="34" height="34" />
            </span>
            <div class="brand-title-col">
              <span class="brand-name">KURO HUB</span>
              <span class="brand-sub" id="sidebarBrandSub">${isAiSpace ? 'CHAT · MULTI-AGENT' : 'PANEL · CONTROL PLANE'}</span>
            </div>
          </div>
          <button class="sidebar-collapse-btn" id="btnToggleSidebar" type="button" title="折叠/展开侧边栏" aria-label="折叠侧边栏">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
        </div>

        <nav class="sidebar-nav" aria-label="模块导航">
          <!-- Mode 1: Work (Infra Control Plane) -->
          <div class="sidebar-space-pane ${isAiSpace ? 'is-hidden' : ''}" data-space-pane="infra" id="sidebarInfraPane">
            ${renderWorkSidebarPaneHtml(state)}
          </div>

          <!-- Mode 2: Single-Layer 💬 Chat Navigation (No Nested Room Column!) -->
          <div class="sidebar-space-pane sidebar-chat-pane ${!isAiSpace ? 'is-hidden' : ''}" data-space-pane="ai" id="sidebarAiPane">
            <div class="sidebar-chat-core">
              <button
                type="button"
                class="chat-sb-hero-assistant ${isAssistantActive ? 'active' : ''}"
                id="navChatAssistantMain"
                title="主助理 · 小黑"
              >
                <span class="chat-hero-avatar-wrap">
                  ${renderRoleAvatar({ id: 'chief', name: '小黑', avatar: 'chief' }, 'lg')}
                  <span class="chat-hero-online-dot" aria-hidden="true"></span>
                </span>
                <span class="chat-hero-col">
                  <span class="chat-hero-title">主助理 · 小黑</span>
                </span>
                <span class="nav-badge" id="sidebarAssistantBadge" style="display:none;"></span>
                <span class="chat-sb-unread mono" id="sidebarAssistantUnread" style="display:none;"></span>
                <span class="chat-hero-cue" id="sidebarAssistantCue" aria-hidden="true">${SPARKLE_HERO_SVG}</span>
              </button>

              <div class="chat-sb-quick-grid">
                <button
                  type="button"
                  class="chat-sb-nav-item chat-sb-inbox-item ${isInboxActive ? 'active' : ''}"
                  id="navChatInbox"
                  title="收件箱 · 动态与告警流"
                >
                  <span class="chat-sb-nav-ic" aria-hidden="true">${INBOX_ICON_SVG}</span>
                  <span class="chat-sb-nav-label">收件箱</span>
                  <span class="chat-sb-inbox-badge mono" id="sidebarInboxBadge" style="display:none;"></span>
                </button>

                <button
                  type="button"
                  class="chat-sb-nav-item ${state.currentView === 'agent-schedules' ? 'active' : ''}"
                  id="navChatSchedules"
                  data-nav-view="agent-schedules"
                  title="定时任务"
                >
                  <span class="chat-sb-nav-ic" aria-hidden="true">${SCHED_ICON_SVG}</span>
                  <span class="chat-sb-nav-label">定时任务</span>
                  <span class="chat-sb-inbox-badge is-urgent mono" id="sidebarSchedulesBadge" data-nav-badge="agent-schedules" style="display:none;"></span>
                </button>
              </div>
            </div>

            <div class="sidebar-channels-sec ${hasManyChannels ? 'has-many-channels' : ''}" id="sidebarChannelsSec">
              <div class="sidebar-channels-head">
                <span class="sidebar-channels-label">频道</span>
                <button
                  type="button"
                  class="sidebar-new-channel-btn"
                  id="btnSidebarNewChannel"
                  title="新建频道"
                  aria-label="新建频道"
                >
                  <span class="new-ch-plus">${PLUS_ICO_SVG}</span>
                </button>
              </div>
              <div class="sidebar-channels-dynamic" id="sidebarChannelsDynamic">
                ${renderSidebarChannelsInnerHtml(state)}
              </div>
            </div>
          </div>
        </nav>

        <!-- Mode-Aware Sidebar Footer (Hidden in Work mode, 3-Row Dock in Chat mode) -->
        <div class="sidebar-foot ${!isAiSpace ? 'is-hidden' : ''}" id="sidebarFoot">

          <div class="sidebar-foot-pane chat-sb-footer-dock ${!isAiSpace ? 'is-hidden' : ''}" data-foot-pane="ai">
            <button
              type="button"
              class="chat-sb-dock-item ${state.currentView === 'agent-artifacts' ? 'active' : ''}"
              id="navFootArtifacts"
              data-nav-view="agent-artifacts"
              data-view="agent-artifacts"
              title="产物管理"
            >
              <span class="foot-svg-ic" aria-hidden="true">${FOOT_ARTIFACTS_SVG}</span>
              <span class="native-link-text">产物管理</span>
            </button>
            <button
              type="button"
              class="chat-sb-dock-item ${state.currentView === 'agent-usage' ? 'active' : ''}"
              id="navFootUsage"
              data-nav-view="agent-usage"
              title="模型与额度"
            >
              <span class="foot-svg-ic" aria-hidden="true">${FOOT_USAGE_SVG}</span>
              <span class="native-link-text">模型与额度</span>
            </button>
            <button
              type="button"
              class="chat-sb-dock-item ${state.currentView === 'agent-settings' ? 'active' : ''}"
              id="navFootSettings"
              data-nav-view="agent-settings"
              title="角色与技能"
            >
              <span class="foot-svg-ic" aria-hidden="true">${FOOT_SETTINGS_SVG}</span>
              <span class="native-link-text">角色与技能</span>
            </button>
          </div>
        </div>
      </aside>

      <div class="workspace-col">
        <header class="topbar" id="appTopbar">
          <div class="topbar-left">
            <button class="mobile-menu-btn" id="btnMobileMenu" type="button" aria-label="打开导航菜单">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
            </button>

            <button class="cmd-trigger" id="btnOpenCmdPalette" type="button" title="Spotlight 快捷搜索 (Ctrl+K)">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <span class="cmd-trigger-label">搜索或跳转…</span>
              <span class="kbd">Ctrl K</span>
            </button>
            ${state.app?.demoMode ? `<span class="badge badge-indigo mono">DEMO</span>` : ''}
          </div>

          <!-- Centerpiece Apple Liquid Glass Segmented Switcher: Chat | Work -->
          <div class="topbar-center">
            <div class="topbar-mode-switch has-slider" id="topbarModeSwitch" role="tablist" aria-label="主模块切换">
              <span class="topbar-mode-slider ${isAiSpace ? 'is-chat' : 'is-work'} no-anim" id="topbarModeSlider" aria-hidden="true"></span>
              <button
                type="button"
                role="tab"
                id="btnModeChat"
                aria-selected="${String(isAiSpace)}"
                class="topbar-mode-btn mode-chat is-chat ${isAiSpace ? 'active' : ''}"
                data-mode-switch="chat"
                title="进入 Chat 多角色协同与主助理空间"
              >
                <span class="topbar-mode-ic" aria-hidden="true">${MODE_CHAT_SVG}</span>
                <span>Chat</span>
                <span class="topbar-chat-unread-badge mono" id="topbarChatUnreadBadge" style="display:none;"></span>
                <span class="topbar-mode-live-badge" id="topbarChatLiveBadge" style="display:none;"></span>
              </button>
              <button
                type="button"
                role="tab"
                id="btnModeWork"
                aria-selected="${String(!isAiSpace)}"
                class="topbar-mode-btn mode-work is-work ${!isAiSpace ? 'active' : ''}"
                data-mode-switch="work"
                title="返回 Panel 基础设施控制平面"
              >
                <span class="topbar-mode-ic" aria-hidden="true">${MODE_WORK_SVG}</span>
                <span>Panel</span>
              </button>
            </div>
          </div>

          <div class="topbar-right">
            <!-- Forest Xiaohei AI Assistant Trigger (Ctrl+J, Work Mode only) -->
            <button
              class="ai-assistant-trigger ${adOpen ? 'active' : ''} ${isAiSpace ? 'is-hidden-in-chat' : ''}"
              id="btnTopbarAssistant"
              type="button"
              title="森林小黑 · AI 助理 (Ctrl+J)"
            >
              <span class="ai-assistant-avatar-ring">
                ${renderRoleAvatar({ id: 'chief', name: '小黑', avatar: 'chief' }, 'xs')}
              </span>
              <span class="ai-assistant-label">AI 助理</span>
              <span class="kbd">Ctrl J</span>
            </button>

            <!-- Global Assistant Notification Center (Visible in BOTH Panel & Chat modes) -->
            <div class="topbar-notif-wrap" id="topbarNotifWrap">
              <button
                class="topbar-notif-btn"
                id="btnTopbarNotif"
                type="button"
                aria-haspopup="dialog"
                aria-expanded="false"
                aria-controls="topbarNotifPopover"
                title="小黑重要通知"
              >
                ${BELL_ICO_SVG}
                <span class="topbar-notif-badge mono" id="topbarNotifBadge" style="display:none;"></span>
              </button>
              <div
                class="topbar-notif-popover"
                id="topbarNotifPopover"
                role="dialog"
                aria-label="小黑重要通知中心"
                aria-hidden="true"
              ></div>
            </div>

            <button class="theme-toggle-btn" id="btnTopbarTheme" type="button" title="一键切换明暗外观" aria-label="切换明暗主题">
              <span class="theme-toggle-icon" id="topbarThemeIcon">${isDark ? SUN_SVG : MOON_SVG}</span>
              <span class="theme-toggle-label" id="topbarThemeLabel">${isDark ? '浅色' : '深色'}</span>
            </button>

            <div class="user-menu-wrap">
              <button class="user-chip" id="btnUserMenu" type="button" aria-haspopup="menu" aria-expanded="false">
                <span class="user-avatar">${esc(username.slice(0, 1).toUpperCase())}</span>
                <span class="mono" style="font-size:12px;">${esc(username)}</span>
              </button>
              <div class="user-dropdown" id="userDropdown" role="menu">
                <div class="user-dropdown-meta">
                  <div class="user-dropdown-name">${esc(username)}</div>
                  <div class="user-dropdown-sub">${esc(user.role || 'admin')} · ${esc(user.authMethod || 'local')}</div>
                </div>
                <button class="dropdown-item" type="button" id="menuGoPlugins">插件中心</button>
                <button class="dropdown-item" type="button" id="menuGoSettings">系统设置</button>
                <button class="dropdown-item" type="button" id="menuForceRefresh">刷新当前模块</button>
                <button class="dropdown-item danger" type="button" id="menuLogout">退出登录</button>
              </div>
            </div>
          </div>
        </header>

        <!-- Right Floating Liquid Glass Forest Xiaohei Assistant Drawer (Work Mode) -->
        <aside
          class="ai-assistant-drawer ${adOpen ? 'open' : ''}"
          id="aiAssistantDrawer"
          role="complementary"
          aria-label="AI 助理 · 小黑"
        >
          <div class="ad-head">
            <div class="ad-head-left">
              ${renderRoleAvatar({ id: 'chief', name: '小黑', avatar: 'chief' }, '')}
              <div class="ad-head-meta">
                <span class="ad-head-title">AI 助理 · 小黑</span>
                <button
                  type="button"
                  class="qa-ctx-pill ${ctxEnabled ? 'enabled' : ''}"
                  id="adBtnCtxToggle"
                  title="点击切换是否附带左侧当前 Panel 页面实时上下文"
                >${MAP_PIN_ICO_SVG}<span>${esc(ctxEnabled ? `当前页：${activeWorkItem.label}` : `当前页：${activeWorkItem.label} (已关)`)}</span></button>
              </div>
            </div>
            <div class="ad-head-right">
              <button type="button" class="qa-expand-btn" id="adBtnOpenInChat" title="切入 Chat 模块查看完整主助理会话">在 Chat 打开 ↗</button>
              <button type="button" class="qa-close-btn" id="adBtnClose" aria-label="收起 AI 助理边栏">✕</button>
            </div>
          </div>

          <button
            type="button"
            class="ad-unconfigured-banner ${state.aiEngineStatus?.mode === 'unconfigured' ? 'visible' : ''}"
            id="adUnconfiguredBanner"
            title="前往配置 12 号机 DSH 或模型网关"
          >
            <span class="ac-title-with-ico">${ALERT_ICO_SVG}<span>未连接 AI 引擎 · 点此配置 ↗</span></span>
          </button>

          <div class="qa-chips-bar ad-chips-bar" id="adChipsBar">
            ${renderAssistantChipsHtml(state)}
          </div>

          <div class="ad-stream" id="adMessageStream"></div>

          <div class="ad-foot" id="adFootDropZone">
            <div class="ad-attach-bar" id="adAttachBar"></div>
            <div class="ad-foot-bar">
              <div class="ad-foot-tools">
                <button
                  type="button"
                  class="ad-spawn-toggle"
                  id="adBtnAttach"
                  title="上传文件或图片（支持粘贴截图）"
                >${PAPERCLIP_ICO_SVG}<span>附件</span></button>
                <input type="file" id="adFileInput" multiple hidden />
              </div>
            </div>
            <div class="ad-input-row ad-composer-box">
              <textarea
                id="adInput"
                class="qa-input ad-input ad-textarea"
                rows="1"
                data-no-feishu-md
                placeholder="问小黑，可粘贴截图或拖拽文件…"
              >${esc(adInputText)}</textarea>
              <button type="button" class="ac-btn primary sm ac-send-btn" id="adBtnSend"><span>发送</span>${SEND_ICO_SVG}</button>
            </div>
          </div>
        </aside>

        <main class="view-host" id="viewHost"></main>
      </div>
    </div>
  `;
}

let lastRenderedNavSpace = '';
let topbarModeSliderReady = false;
let topbarModeSliderRo = null;
let topbarModeSliderRafId = null;

function triggerTransientAnim(el, cls, clearClasses = [cls], fallbackMs = 300) {
  if (!el || prefersReducedMotion()) return;
  el.classList.remove(...clearClasses);
  void el.offsetWidth;
  el.classList.add(cls);
  let done = false;
  const clear = () => {
    if (done) return;
    done = true;
    el.classList.remove(...clearClasses);
  };
  el.addEventListener('animationend', clear, { once: true });
  setTimeout(clear, fallbackMs);
}

export function syncTopbarModeSlider({ animate = true } = {}) {
  const sw = document.getElementById('topbarModeSwitch');
  const slider = document.getElementById('topbarModeSlider');
  if (!sw || !slider) return false;
  const activeBtn = sw.querySelector('.topbar-mode-btn.active');
  if (!activeBtn) return false;

  const isChat =
    activeBtn.classList.contains('is-chat') ||
    activeBtn.classList.contains('mode-chat') ||
    activeBtn.getAttribute('data-mode-switch') === 'chat';

  slider.classList.toggle('is-chat', isChat);
  slider.classList.toggle('is-work', !isChat);

  const x = activeBtn.offsetLeft;
  const w = activeBtn.offsetWidth;
  if (w <= 0) return false;

  const shouldSnap = !animate || prefersReducedMotion();
  if (shouldSnap) {
    slider.classList.add('no-anim');
  } else {
    slider.classList.remove('no-anim');
  }

  slider.style.transform = `translate3d(${x}px, 0, 0)`;
  slider.style.width = `${w}px`;
  slider.classList.add('is-ready');

  if (shouldSnap && !prefersReducedMotion()) {
    void slider.offsetWidth;
    requestAnimationFrame(() => {
      if (slider.isConnected) {
        slider.classList.remove('no-anim');
      }
    });
  }
  return true;
}

function scheduleTopbarModeSliderSync({ animate = topbarModeSliderReady } = {}) {
  if (topbarModeSliderRafId !== null) {
    cancelAnimationFrame(topbarModeSliderRafId);
  }
  topbarModeSliderRafId = requestAnimationFrame(() => {
    topbarModeSliderRafId = null;
    syncTopbarModeSlider({ animate });
  });
}

function bindTopbarModeSliderObservers() {
  if (topbarModeSliderRo) {
    try {
      topbarModeSliderRo.disconnect();
    } catch {
      // ignore disconnect errors
    }
    topbarModeSliderRo = null;
  }
  topbarModeSliderReady = false;

  const sw = document.getElementById('topbarModeSwitch');
  if (!sw) return;

  if (typeof ResizeObserver === 'function') {
    topbarModeSliderRo = new ResizeObserver(() => {
      scheduleTopbarModeSliderSync({ animate: topbarModeSliderReady });
    });
    topbarModeSliderRo.observe(sw);
    sw.querySelectorAll('.topbar-mode-btn, #topbarChatLiveBadge, #topbarChatUnreadBadge').forEach((el) => {
      try {
        topbarModeSliderRo.observe(el);
      } catch {
        // ignore observe errors
      }
    });
  }

  // First paint settles layout without sliding in from 0px; subsequent interactions glide with spring physics
  syncTopbarModeSlider({ animate: false });
  requestAnimationFrame(() => {
    syncTopbarModeSlider({ animate: false });
    requestAnimationFrame(() => {
      syncTopbarModeSlider({ animate: false });
      topbarModeSliderReady = true;
    });
  });
}

function updateShellChrome(state) {
  const isAiSpaceShell = AI_SPACE_VIEWS.has(state.currentView);
  const isChatView = state.currentView === 'agent-chat';
  document.body.classList.toggle('is-ai-space-shell', isAiSpaceShell);
  document.body.classList.toggle('is-agent-chat-view', isChatView);
  const shell = document.getElementById('appShell') || document.querySelector('.app-shell');
  if (!shell) return;
  shell.classList.toggle('is-ai-space-shell', isAiSpaceShell);
  shell.classList.toggle('is-agent-chat-view', isChatView);

  shell.classList.toggle('sidebar-collapsed', Boolean(state.sidebarCollapsed));

  const isAiSpace = state.navSpace === 'ai';
  const navSpaceChanged = Boolean(lastRenderedNavSpace) && lastRenderedNavSpace !== state.navSpace;
  lastRenderedNavSpace = state.navSpace;
  const sidebarEl = shell.querySelector('.sidebar');
  if (sidebarEl) {
    sidebarEl.classList.toggle('is-chat-mode', isAiSpace);
    sidebarEl.classList.toggle('is-work-mode', !isAiSpace);
  }

  const brandSub = document.getElementById('sidebarBrandSub');
  if (brandSub) brandSub.textContent = isAiSpace ? 'CHAT · MULTI-AGENT' : 'PANEL · CONTROL PLANE';

  // Sync topbar 💬 Chat | 🖥 Panel segmented switcher & liquid-glass sliding pill
  shell.querySelectorAll('[data-mode-switch]').forEach((btn) => {
    const mode = btn.getAttribute('data-mode-switch');
    const active = (mode === 'chat' && isAiSpace) || (mode === 'work' && !isAiSpace);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  syncTopbarModeSlider({ animate: topbarModeSliderReady });

  // Sync sidebar panes & footer panes (directional slide on workspace switch)
  const paneAnimClasses = ['hn-pane-slide-from-left', 'hn-pane-slide-from-right', 'ac-sb-swap'];
  shell.querySelectorAll('[data-space-pane]').forEach((pane) => {
    const sp = pane.getAttribute('data-space-pane');
    const show = (sp === 'ai' && isAiSpace) || (sp === 'infra' && !isAiSpace);
    pane.classList.toggle('is-hidden', !show);
    if (show && navSpaceChanged) {
      const dirCls = isAiSpace ? 'hn-pane-slide-from-left' : 'hn-pane-slide-from-right';
      triggerTransientAnim(pane, dirCls, paneAnimClasses, 300);
    }
  });

  const sidebarFootEl = document.getElementById('sidebarFoot');
  if (sidebarFootEl) {
    sidebarFootEl.classList.toggle('is-hidden', !isAiSpace);
    if (isAiSpace && navSpaceChanged) {
      triggerTransientAnim(sidebarFootEl, 'hn-foot-slide-up', ['hn-foot-slide-up'], 300);
    }
  }

  shell.querySelectorAll('[data-foot-pane]').forEach((pane) => {
    const fp = pane.getAttribute('data-foot-pane');
    const show = (fp === 'ai' && isAiSpace) || (fp === 'infra' && !isAiSpace);
    pane.classList.toggle('is-hidden', !show);
    if (show && navSpaceChanged) {
      triggerTransientAnim(pane, 'hn-foot-slide-up', ['hn-foot-slide-up', 'ac-sb-swap'], 300);
    }
  });

  // Auto-collapse right assistant drawer & hide topbar drawer trigger in Chat mode
  const topbarAsstBtn = document.getElementById('btnTopbarAssistant');
  if (topbarAsstBtn) {
    topbarAsstBtn.classList.toggle('is-hidden-in-chat', isAiSpace);
  }
  if ((AI_SPACE_VIEWS.has(state.currentView) || isAiSpace) && adOpen) {
    closeAssistantDrawer();
  } else if (adOpen) {
    syncAssistantDrawerChrome(state);
  }

  // Sync unconfigured AI engine banner inside drawer & keep browser tab title updated
  const unconfBanner = document.getElementById('adUnconfiguredBanner');
  if (unconfBanner) {
    unconfBanner.classList.toggle('visible', state.aiEngineStatus?.mode === 'unconfigured');
  }
  const topMeta = resolveTopbarMeta(state);
  document.title = `${topMeta.label} · Kuro Hub`;

  // Active nav buttons (Work views + Chat schedules / usage / settings)
  shell.querySelectorAll('[data-nav-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-nav-view') === state.currentView);
  });

  // Assistant main item active state & aggregated live/unread badge + expandable session tree
  const asstNavBtn = document.getElementById('navChatAssistantMain');
  const rooms = getEffectiveChannelsList(state);
  const asstSessions = getActiveAssistantSessions(state);
  const isAsstActive = isAssistantCurrentlyActive(state);
  if (asstNavBtn) {
    asstNavBtn.classList.toggle('active', isAsstActive);
  }
  syncSidebarInboxBadge(state);
  syncSidebarSchedulesBadge(state);

  const asstBadge = document.getElementById('sidebarAssistantBadge');
  const asstUnreadEl = document.getElementById('sidebarAssistantUnread');
  const asstCueEl = document.getElementById('sidebarAssistantCue');
  const arRun = asstSessions.reduce((acc, r) => acc + Number(r.runningCount || 0), 0);
  const arPend = asstSessions.reduce((acc, r) => acc + Number(r.pendingApprovalCount || 0), 0);
  const asstUnread = asstSessions.reduce((acc, r) => {
    const isCur = state.currentView === 'agent-chat' && r.id === state.activeChannelId;
    return acc + (isCur ? 0 : Math.max(0, Number(r.unreadCount || 0)));
  }, 0);

  if (asstNavBtn) {
    asstNavBtn.classList.toggle('is-running', arRun > 0);
    asstNavBtn.classList.toggle('has-unread', arRun === 0 && asstUnread > 0);
    asstNavBtn.classList.toggle('has-approval', arRun === 0 && arPend > 0);
  }

  if (asstUnreadEl) {
    if (asstUnread > 0) {
      asstUnreadEl.textContent = formatUnreadBadge(asstUnread);
      asstUnreadEl.title = `${asstUnread} 条未读消息`;
      asstUnreadEl.style.display = 'inline-flex';
    } else {
      asstUnreadEl.style.display = 'none';
    }
  }
  if (asstCueEl) {
    asstCueEl.style.display = 'none';
  }
  if (asstBadge) {
    if (arRun > 0) {
      asstBadge.className = 'sidebar-running-pill sidebar-asst-running-pill';
      asstBadge.innerHTML = `<svg class="sidebar-running-spin" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-opacity="0.28" stroke-width="2"></circle><path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"></path></svg><span class="sidebar-running-pill-txt">${arRun > 1 ? `工作中 ${arRun}` : '工作中'}</span>`;
      asstBadge.title = `${arRun} 个小黑会话工作中`;
      asstBadge.style.display = 'inline-flex';
    } else if (asstUnread > 0) {
      asstBadge.style.display = 'none';
    } else if (arPend > 0) {
      asstBadge.className = 'nav-badge';
      asstBadge.textContent = `${arPend} 待批`;
      asstBadge.title = `${arPend} 项待审批`;
      asstBadge.style.display = '';
    } else {
      asstBadge.style.display = 'none';
    }
  }

  // Refresh sidebar #channels list unless user is actively typing inside sidebar filter/rename input
  const activeDomEl = document.activeElement;
  const isEditingInSidebarChannels =
    activeDomEl &&
    (activeDomEl.id === 'sidebarChannelFilter' || activeDomEl.id === 'sidebarChannelRenameInput');
  if (!isEditingInSidebarChannels) {
    refreshSidebarChannelsDom();
  }

  // Ensure active item's parent group in Work space is highlighted & expanded
  const effGroups = getEffectiveWorkNav(state).groups;
  shell.querySelectorAll('[data-nav-group]').forEach((groupEl) => {
    const gid = groupEl.getAttribute('data-nav-group');
    const grp = effGroups.find((g) => g.id === gid);
    const hasActive = Boolean(grp?.items.some((i) => i.id === state.currentView));
    groupEl.classList.toggle('has-active', hasActive);
    if (hasActive) {
      groupEl.classList.remove('collapsed');
      groupEl.querySelector('[data-toggle-group]')?.setAttribute('aria-expanded', 'true');
    }
  });

  const setBadge = (key, value) => {
    const b = shell.querySelector(`[data-nav-badge="${key}"]`);
    if (!b) return;
    if (value) {
      b.textContent = value;
      b.style.display = '';
    } else {
      b.style.display = 'none';
    }
  };

  if (state.portalSummary?.total !== undefined) {
    setBadge('homepage', String(state.portalSummary.total));
  }
  if (state.iconhubSummary?.total !== undefined) {
    setBadge('iconhub', String(state.iconhubSummary.total));
  }
  if (state.personalNotesSummary?.total !== undefined) {
    setBadge('notes', String(state.personalNotesSummary.total));
  }

  // Topbar Chat unread badge (Work mode priority) & live pulse badge
  const ais = state.aiSummary;
  const topbarUnreadBadge = document.getElementById('topbarChatUnreadBadge');
  const topbarLiveBadge = document.getElementById('topbarChatLiveBadge');
  const totalUnread = computeTotalUnreadCount(rooms, state);
  const roomsRunningTotal = computeRoomsRunningTotal(rooms);
  const runningCount =
    rooms.length > 0
      ? roomsRunningTotal
      : Number(ais?.runningCount ?? state.agentChatSummary?.runningCount ?? 0);
  const showTopbarUnread = !isAiSpace && totalUnread > 0;
  if (topbarUnreadBadge) {
    if (showTopbarUnread) {
      topbarUnreadBadge.textContent = formatUnreadBadge(totalUnread);
      topbarUnreadBadge.title = `Chat 有 ${totalUnread} 条未读回复${runningCount > 0 ? ` · ${runningCount} 个角色运行中` : ''}`;
      topbarUnreadBadge.style.display = 'inline-flex';
    } else {
      topbarUnreadBadge.style.display = 'none';
    }
  }
  if (topbarLiveBadge) {
    if (!showTopbarUnread && runningCount > 0) {
      topbarLiveBadge.innerHTML = `<span class="space-pulse-dot"></span><span>${esc(String(runningCount))}</span>`;
      topbarLiveBadge.style.display = 'inline-flex';
    } else {
      topbarLiveBadge.innerHTML = '';
      topbarLiveBadge.style.display = 'none';
    }
  }
  scheduleTopbarModeSliderSync({ animate: topbarModeSliderReady });
  syncSidebarSchedulesBadge(state);
  syncAssistantTriggerButton();
  syncTopbarNotifBadge();

  const ov = state.overview;
  const s = ov?.summary || {};
  const vpsLive = state.vpsSummary;
  const meshLive = state.meshSummary;
  const olLive = state.openluckySummary;
  const pveLive = state.pveSummary;

  const vpsTotal = vpsLive?.total !== undefined ? Number(vpsLive.total) : s.vpsTotal;
  const vpsOnline = vpsLive?.online !== undefined ? Number(vpsLive.online) : s.vpsOnline;
  if (vpsTotal !== undefined) {
    setBadge('vps-sub', `${vpsOnline || 0}/${vpsTotal}`);
  } else if (ov) {
    setBadge('vps-sub', '');
  }

  const meshTotal = meshLive?.total !== undefined ? Number(meshLive.total) : s.meshTotal;
  const meshOnline = meshLive?.online !== undefined ? Number(meshLive.online) : s.meshOnline;
  if (meshTotal !== undefined) {
    setBadge('mesh', `${meshOnline || 0}/${meshTotal}`);
  } else if (ov) {
    setBadge('mesh', '');
  }

  const proxyTotal = olLive?.domainsTotal !== undefined ? Number(olLive.domainsTotal) : s.proxyTotal;
  if (proxyTotal !== undefined) {
    setBadge('openlucky', `${proxyTotal}`);
  } else if (ov) {
    setBadge('openlucky', '');
  }

  const pveRunning = pveLive
    ? Number(pveLive.vmsRunning || 0) + Number(pveLive.lxcRunning || 0)
    : s.pveRunning !== undefined
      ? Number(s.pveRunning)
      : s.pveVmsRunning !== undefined
        ? Number(s.pveVmsRunning) + Number(s.pveLxcRunning || 0)
        : null;
  const pveTotal = pveLive
    ? Number(pveLive.vmsTotal || 0) + Number(pveLive.lxcTotal || 0)
    : s.pveTotal !== undefined
      ? Number(s.pveTotal)
      : s.pveVmsTotal !== undefined
        ? Number(s.pveVmsTotal) + Number(s.pveLxcTotal || 0)
        : null;
  if (pveRunning !== null && pveTotal !== null) {
    setBadge('pve', pveTotal > 0 ? `${pveRunning}/${pveTotal}` : '');
  } else if (ov) {
    setBadge('pve', '');
  }

  if (ov) {
    const logsBtn = shell.querySelector('[data-nav-view="logs"]');
    const logsBadge = shell.querySelector('[data-nav-badge="logs"]');
    if (logsBtn && logsBadge && s.anomalyHits24h !== undefined) {
      const totalHits = Number(s.anomalyHits24h || 0);
      const attackHits = Number(s.attackHits24h || 0);
      const proxyHits = Number(s.proxyErrors24h || 0);
      const infraAuthHits = Number(s.infraAuthErrors24h || 0);
      const permTotal = Number(s.permanentAttackTotal || 0);

      logsBadge.textContent = totalHits > 999 ? '999+' : String(totalHits);
      logsBadge.style.display = '';
      logsBadge.classList.remove('nav-badge-danger', 'nav-badge-warn', 'nav-badge-muted');
      if (attackHits > 0) logsBadge.classList.add('nav-badge-danger');
      else if (totalHits > 0) logsBadge.classList.add('nav-badge-warn');
      else logsBadge.classList.add('nav-badge-muted');

      logsBtn.dataset.navTipTitle = `近 24h 异常命中 ${totalHits} 次`;
      logsBtn.dataset.navTipDetail = `攻击拦截 ${attackHits} · 反代异常 ${proxyHits} · 节点/登录 ${infraAuthHits}`;
      logsBtn.dataset.navTipFoot =
        permTotal > 0 ? `已永久归档攻击事件 ${permTotal} 条 · 点击查看日志` : '点击查看异常与审计日志';
      logsBtn.dataset.navTipTone = attackHits > 0 ? 'danger' : totalHits > 0 ? 'warn' : 'muted';
    }
  }
}

function hideNavFloatTip() {
  const el = document.getElementById('navFloatTip');
  if (el) el.classList.remove('visible');
}

function showNavFloatTip(anchorEl) {
  const title = anchorEl?.dataset?.navTipTitle;
  if (!title) return;
  let tip = document.getElementById('navFloatTip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'navFloatTip';
    tip.className = 'nav-float-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
  }
  const tone = anchorEl.dataset.navTipTone || 'muted';
  const dotCls = tone === 'danger' ? 'danger' : tone === 'warn' ? 'warn' : '';
  tip.innerHTML = `
    <div class="nav-float-tip-head">
      <span class="pulse-dot ${dotCls}"></span>
      <span>${esc(title)}</span>
    </div>
    <div class="nav-float-tip-body">${esc(anchorEl.dataset.navTipDetail || '')}</div>
    <div class="nav-float-tip-foot">${esc(anchorEl.dataset.navTipFoot || '')}</div>
  `;
  const rect = anchorEl.getBoundingClientRect();
  const top = Math.max(12, Math.min(window.innerHeight - 96, rect.top + rect.height / 2 - 36));
  const left = Math.min(window.innerWidth - 292, rect.right + 12);
  tip.style.top = `${top}px`;
  tip.style.left = `${left}px`;
  tip.classList.add('visible');
}

function mountShell(state) {
  const rootEl = document.getElementById('appRoot');
  if (!rootEl) return;

  runCleanup(authCleanup);
  authCleanup = null;

  rootEl.innerHTML = buildShellHtml(state);
  shellMounted = true;

  const shell = document.getElementById('appShell');
  const scrim = document.getElementById('sidebarScrim');
  const dropdown = document.getElementById('userDropdown');
  const topbar = document.getElementById('appTopbar');
  const adDrawer = document.getElementById('aiAssistantDrawer');

  if (shell) bindAvatarImageFallback(shell);

  // Topbar primary 💬 Chat | 🖥 Work segmented switcher
  shell?.querySelectorAll('[data-mode-switch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetMode = btn.getAttribute('data-mode-switch') === 'chat' ? 'chat' : 'work';
      switchTopbarMode(targetMode);
    });
  });

  // Work sidebar pane (dynamic groups + nav buttons)
  const infraPane = document.getElementById('sidebarInfraPane');
  bindWorkSidebarPaneEvents(infraPane);

  // Chat sidebar / footer navigation buttons outside #sidebarInfraPane
  shell?.querySelectorAll('[data-nav-view]').forEach((btn) => {
    if (infraPane && infraPane.contains(btn)) return;
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-nav-view');
      if (target !== 'settings') closeSettings(true);
      hideNavFloatTip();
      hideRichTooltip();
      closeMobileNav();
      const wasActive = store.get().currentView === target;
      store.navigate(target);
      if (wasActive && target) {
        recoverViewIfHostMismatch(target);
      }
    });
  });

  // Chat sidebar: pinned `✦ 主助理 · 小黑` + `+ 新建` channel button + dynamic channels list
  document.getElementById('navChatAssistantMain')?.addEventListener('click', () => {
    const curState = store.get();
    const alreadyActive = isAssistantCurrentlyActive(curState);
    const targetRoomId = resolvePreferredAssistantSessionId(curState);
    handleSelectChannelFromShell(targetRoomId, { focusComposer: true });
    if (alreadyActive) {
      window.dispatchEvent(
        new CustomEvent('homenet:focus-assistant-session', {
          detail: { roomId: targetRoomId },
        })
      );
    }
  });

  document.getElementById('navChatInbox')?.addEventListener('click', () => {
    closeMobileNav();
    store.navigate('agent-inbox');
  });

  document.getElementById('btnSidebarNewChannel')?.addEventListener('click', () => {
    closeMobileNav();
    const cur = store.get();
    if (cur.currentView === 'agent-chat') {
      window.dispatchEvent(new CustomEvent('homenet:open-new-channel'));
    } else {
      store.navigate('agent-chat', { openCreateChannel: true });
    }
  });

  bindSidebarChannelsEvents(document.getElementById('sidebarChannelsDynamic'));

  document.getElementById('btnToggleSidebar')?.addEventListener('click', () => {
    const next = !store.get().sidebarCollapsed;
    safeSetStorage('homenet.sidebarCollapsed', next ? '1' : '0');
    store.set({ sidebarCollapsed: next });
  });

  document.getElementById('btnMobileMenu')?.addEventListener('click', () => {
    const open = !shell.classList.contains('mobile-nav-open');
    shell.classList.toggle('mobile-nav-open', open);
    scrim.classList.toggle('open', open);
  });

  scrim?.addEventListener('click', closeMobileNav);

  document.getElementById('btnOpenCmdPalette')?.addEventListener('click', openCommandPalette);

  // Right Floating Forest Xiaohei Assistant Drawer bindings
  document.getElementById('btnTopbarAssistant')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTopbarNotifPopover();
    toggleAssistantDrawer();
  });

  // Top-Right Assistant Notification Center bindings (delegated once per shell mount)
  document.getElementById('btnTopbarNotif')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleTopbarNotifPopover();
  });

  const notifPopover = document.getElementById('topbarNotifPopover');
  notifPopover?.addEventListener('click', (e) => {
    e.stopPropagation();
    const target = e.target;
    if (!(target instanceof Element)) return;

    if (target.closest('#btnTopbarNotifRefresh')) {
      fetchAssistantNotifications({ silent: false, forceRender: true, manual: true });
      return;
    }
    if (target.closest('#btnTopbarNotifClearToggle')) {
      notifConfirmClear = !notifConfirmClear;
      renderTopbarNotifPopover();
      return;
    }
    if (target.closest('[data-notif-clear-cancel]')) {
      notifConfirmClear = false;
      renderTopbarNotifPopover();
      return;
    }
    const clearConfirmBtn = target.closest('[data-notif-clear-confirm]');
    if (clearConfirmBtn) {
      const mode = clearConfirmBtn.getAttribute('data-notif-clear-confirm') || 'all';
      resolveAssistantNotifications({
        all: true,
        triageLevel: mode === 'notice' ? 'notice' : '',
        resolution: 'dismissed',
      });
      return;
    }
    if (target.closest('#btnTopbarNotifWatchlist')) {
      closeTopbarNotifPopover();
      closeSettings(true);
      store.navigate('agent-settings', { section: 'proactive' });
      return;
    }
    const tabBtn = target.closest('[data-notif-tab]');
    if (tabBtn) {
      const nextTab = tabBtn.getAttribute('data-notif-tab') === 'resolved' ? 'resolved' : 'active';
      notifTab = nextTab;
      notifConfirmClear = false;
      renderTopbarNotifPopover();
      return;
    }
    const tierBtn = target.closest('[data-notif-tier]');
    if (tierBtn) {
      const nextTier = tierBtn.getAttribute('data-notif-tier') || 'all';
      notifTierFilter =
        nextTier === 'action_required' || nextTier === 'alert' || nextTier === 'notice' ? nextTier : 'all';
      renderTopbarNotifPopover();
      return;
    }
    if (target.closest('[data-notif-reset-tier]')) {
      notifTierFilter = 'all';
      renderTopbarNotifPopover();
      return;
    }
    const toggleTierBtn = target.closest('[data-notif-toggle-tier]');
    if (toggleTierBtn) {
      const tKey = toggleTierBtn.getAttribute('data-notif-toggle-tier') || '';
      if (tKey) {
        if (notifCollapsedTiers.has(tKey)) notifCollapsedTiers.delete(tKey);
        else notifCollapsedTiers.add(tKey);
        renderTopbarNotifPopover();
      }
      return;
    }
    const resolveBtn = target.closest('[data-notif-resolve]');
    if (resolveBtn) {
      const key = resolveBtn.getAttribute('data-notif-resolve') || '';
      const resolution = resolveBtn.getAttribute('data-resolution') || 'done';
      if (key) resolveAssistantNotifications({ key, resolution });
      return;
    }
    const cardEl = target.closest('[data-notif-open]');
    if (cardEl) {
      const key = cardEl.getAttribute('data-notif-open') || '';
      if (key) openAssistantNotificationSession(key);
    }
  });
  notifPopover?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest('[data-notif-resolve]') || target.tagName === 'BUTTON') return;
    const cardEl = target.closest('[data-notif-open]');
    if (cardEl) {
      e.preventDefault();
      const key = cardEl.getAttribute('data-notif-open') || '';
      if (key) openAssistantNotificationSession(key);
    }
  });

  document.getElementById('adBtnClose')?.addEventListener('click', () => {
    closeAssistantDrawer();
  });

  document.getElementById('adUnconfiguredBanner')?.addEventListener('click', () => {
    closeAssistantDrawer();
    store.navigate('agent-settings', { section: 'dsh' });
  });

  document.getElementById('adBtnCtxToggle')?.addEventListener('click', () => {
    const next = !store.get().copilotContextAware;
    safeSetStorage('homenet.copilotCtx', next ? '1' : '0');
    store.set({ copilotContextAware: next });
  });

  document.getElementById('adBtnOpenInChat')?.addEventListener('click', () => {
    const lastMsg = adMessages[adMessages.length - 1];
    closeAssistantDrawer();
    handleSelectChannelFromShell(ASSISTANT_ROOM_ID, {
      jumpMsgId: lastMsg?.id && !String(lastMsg.id).startsWith('temp-') ? lastMsg.id : '',
      focusComposer: true,
      explicitSession: true,
    });
  });

  const adFileInput = document.getElementById('adFileInput');
  document.getElementById('adBtnAttach')?.addEventListener('click', () => {
    adFileInput?.click();
  });
  adFileInput?.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      uploadDrawerFiles(e.target.files);
      e.target.value = '';
    }
  });

  const adFootDrop = document.getElementById('adFootDropZone');
  if (adFootDrop) {
    adFootDrop.addEventListener('dragover', (e) => {
      e.preventDefault();
      adFootDrop.classList.add('is-dragover');
    });
    adFootDrop.addEventListener('dragleave', () => {
      adFootDrop.classList.remove('is-dragover');
    });
    adFootDrop.addEventListener('drop', (e) => {
      e.preventDefault();
      adFootDrop.classList.remove('is-dragover');
      if (e.dataTransfer?.files?.length) {
        uploadDrawerFiles(e.dataTransfer.files);
      }
    });
  }

  const chipsBar = document.getElementById('adChipsBar');
  if (chipsBar) bindAssistantChipEvents(chipsBar);

  const initialAdInput = document.getElementById('adInput');
  if (initialAdInput?._feishuEditor?.destroy) {
    initialAdInput._feishuEditor.destroy();
  }
  if (initialAdInput) {
    mountFeishuChatComposerOnTextarea(initialAdInput, {
      variant: 'drawer',
      enterToSend: true,
      placeholder: initialAdInput.getAttribute('placeholder') || '问小黑，可粘贴截图或拖拽文件…',
      onSend: () => sendAssistantMessage(),
      onCtrlEnter: () => {
        adImeComposing = false;
        sendAssistantMessage();
      },
      onEscape: (e) => {
        e.preventDefault();
        closeAssistantDrawer();
      },
      onChange: (md) => {
        adInputText = md;
      },
      onPasteFiles: (files) => {
        const imgFiles = files.filter((f) => String(f.type || '').startsWith('image/'));
        if (imgFiles.length) {
          uploadDrawerFiles(imgFiles);
          return true;
        }
        return false;
      },
    });
  }

  if (adDrawer) {
    adDrawer.addEventListener('compositionstart', () => {
      adImeComposing = true;
    });
    adDrawer.addEventListener('compositionend', () => {
      adImeComposing = false;
    });
    adDrawer.addEventListener('compositioncancel', () => {
      adImeComposing = false;
    });
    adDrawer.addEventListener('focusout', (e) => {
      if (e.target?.id === 'adInput') {
        adImeComposing = false;
      }
    });
    adDrawer.addEventListener('input', (e) => {
      if (e.target?.id !== 'adInput') return;
      adInputText = e.target.value;
      syncAdInputHeight(e.target);
    });
    adDrawer.addEventListener('paste', (e) => {
      if (e.target?.id !== 'adInput') return;
      const items = Array.from(e.clipboardData?.items || []);
      const imgFiles = items
        .filter((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter(Boolean);
      if (imgFiles.length) {
        e.preventDefault();
        uploadDrawerFiles(imgFiles);
      }
    });
    adDrawer.addEventListener('keydown', (e) => {
      if (e.target?.id !== 'adInput') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAssistantDrawer();
        return;
      }
      const isEnterKey = e.key === 'Enter' || e.code === 'NumpadEnter' || (e.keyCode === 13 && !e.isComposing);
      if (!isEnterKey) return;
      if (e.ctrlKey || e.metaKey) {
        // Ctrl/Cmd+Enter force-sends even if an IME left adImeComposing stale
        adImeComposing = false;
        e.preventDefault();
        sendAssistantMessage();
        return;
      }
      if (!e.shiftKey && !e.altKey) {
        if (e.isComposing || e.keyCode === 229 || adImeComposing) return;
        e.preventDefault();
        sendAssistantMessage();
      }
    });
    adDrawer.addEventListener('click', (e) => {
      const sendBtn = e.target?.closest?.('#adBtnSend');
      if (sendBtn && !sendBtn.disabled) {
        sendAssistantMessage();
      }
    });
  }

  document.getElementById('btnTopbarTheme')?.addEventListener('click', () => {
    const next = toggleTheme();
    toast(next === 'dark' ? '已切换至 Apple Graphite 深色模式' : '已切换至 Apple Porcelain 浅色模式', 'info');
  });

  const userBtn = document.getElementById('btnUserMenu');
  userBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTopbarNotifPopover();
    const isOpen = dropdown.classList.toggle('open');
    userBtn.setAttribute('aria-expanded', String(isOpen));
  });

  // Note: Clicking left Work workspace intentionally keeps #aiAssistantDrawer open!
  if (shellDocClickHandler) {
    document.removeEventListener('click', shellDocClickHandler);
  }
  shellDocClickHandler = () => {
    dropdown?.classList.remove('open');
    userBtn?.setAttribute('aria-expanded', 'false');
    closeTopbarNotifPopover();
  };
  document.addEventListener('click', shellDocClickHandler);

  if (shellScrollHandler) {
    window.removeEventListener('scroll', shellScrollHandler);
  }
  shellScrollHandler = () => {
    topbar?.classList.toggle('scrolled', window.scrollY > 10);
  };
  window.addEventListener('scroll', shellScrollHandler, { passive: true });
  shellScrollHandler();

  document.getElementById('menuGoPlugins')?.addEventListener('click', () => {
    dropdown?.classList.remove('open');
    userBtn?.setAttribute('aria-expanded', 'false');
    closeSettings(true);
    store.navigate('plugins');
  });

  document.getElementById('menuGoSettings')?.addEventListener('click', () => {
    dropdown?.classList.remove('open');
    userBtn?.setAttribute('aria-expanded', 'false');
    openSettings();
  });

  document.getElementById('menuForceRefresh')?.addEventListener('click', () => {
    dropdown?.classList.remove('open');
    refreshCurrentView();
  });

  document.getElementById('menuLogout')?.addEventListener('click', () => {
    dropdown?.classList.remove('open');
    handleLogout();
  });

  syncThemeToggleButton();
  syncAssistantTriggerButton();
  syncTopbarNotifBadge();
  renderAssistantDrawerStream();
  updateShellChrome(state);
  bindTopbarModeSliderObservers();
}

async function renderDynamicIframePluginView(viewHost, viewDef, ctx) {
  const { ensureHomeBentoStyles } = await import('./components/home-bento-widgets.js');
  ensureHomeBentoStyles();
  const rawUrl = viewDef?.iframe?.url || viewDef?.render?.url || '';
  const safeHref = safeUrl(rawUrl, { allowRelative: true });
  if (!safeHref) {
    viewHost.innerHTML = `
      <div class="pm-disabled-view-card">
        <div class="pm-disabled-view-title">无效的嵌入地址</div>
        <div class="pm-disabled-view-desc">插件「${esc(viewDef?.label || viewDef?.pluginId || '')}」未配置安全的 HTTP(S) 或相对路径嵌入地址。</div>
        <div class="pm-disabled-view-actions">
          <button type="button" class="btn btn-primary btn-sm" id="btnFixIframePlugin">前往插件配置中心 →</button>
        </div>
      </div>
    `;
    viewHost.querySelector('#btnFixIframePlugin')?.addEventListener('click', () =>
      store.navigate('plugins', viewDef?.pluginId ? { pluginId: viewDef.pluginId } : null)
    );
    return null;
  }

  const sandbox = viewDef?.iframe?.sandbox || 'allow-same-origin allow-scripts allow-forms allow-popups';
  const buildThemeUrl = () => {
    try {
      const u = new URL(safeHref, window.location.origin);
      u.searchParams.set('kuroTheme', getTheme());
      return u.href;
    } catch {
      return safeHref;
    }
  };

  viewHost.innerHTML = `
    <div class="pm-iframe-shell">
      <div class="pm-iframe-bar">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <strong style="font-size:13.5px;">${esc(viewDef?.label || viewDef?.pluginId)}</strong>
          <span class="pm-pill is-protocol mono">iframe-embed</span>
          <span class="muted mono truncate" style="font-size:11.5px;max-width:340px;" title="${esc(safeHref)}">${esc(safeHref)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          <button type="button" class="btn btn-ghost btn-sm" id="btnReloadPluginIframe">刷新</button>
          <a class="btn btn-tonal btn-sm" href="${esc(safeHref)}" target="_blank" rel="noopener noreferrer">新窗口打开 ↗</a>
          <button type="button" class="btn btn-ghost btn-sm" id="btnCfgPluginIframe">插件配置</button>
        </div>
      </div>
      <iframe
        id="pmEmbeddedIframe"
        class="pm-iframe-frame"
        src="${esc(buildThemeUrl())}"
        sandbox="${esc(sandbox)}"
        ${viewDef?.iframe?.allow ? `allow="${esc(viewDef.iframe.allow)}"` : ''}
        loading="lazy"
        referrerpolicy="no-referrer"
      ></iframe>
    </div>
  `;

  const iframeEl = viewHost.querySelector('#pmEmbeddedIframe');
  const syncTheme = (e) => {
    const theme = e?.detail?.theme || getTheme();
    try {
      iframeEl?.contentWindow?.postMessage({ type: 'kuro:theme-change', theme }, '*');
    } catch {
      // ignore cross-origin postMessage restrictions
    }
  };
  window.addEventListener('homenet:theme-change', syncTheme);
  viewHost.querySelector('#btnReloadPluginIframe')?.addEventListener('click', () => {
    if (iframeEl) iframeEl.src = buildThemeUrl();
  });
  viewHost.querySelector('#btnCfgPluginIframe')?.addEventListener('click', () =>
    store.navigate('plugins', viewDef?.pluginId ? { pluginId: viewDef.pluginId } : null)
  );
  return () => {
    window.removeEventListener('homenet:theme-change', syncTheme);
  };
}

async function renderDeclarativePluginView(viewHost, viewDef, ctx) {
  const { ensureHomeBentoStyles, renderTemplateCardHtml } = await import('./components/home-bento-widgets.js');
  ensureHomeBentoStyles();
  let destroyed = false;
  const pluginId = viewDef?.pluginId || '';
  const widgets = (Array.isArray(pluginsBootstrap?.homeWidgets) ? pluginsBootstrap.homeWidgets : []).filter(
    (w) => w && w.pluginId === pluginId
  );

  const dataMap = new Map();
  const errMap = new Map();

  async function fetchWidget(w) {
    try {
      const res = await apiGet(
        `/api/plugins/${encodeURIComponent(w.pluginId)}/widget/${encodeURIComponent(w.id)}/data`
      );
      if (destroyed) return;
      dataMap.set(w.id, res?.data ?? {});
      errMap.delete(w.id);
    } catch (err) {
      if (destroyed) return;
      errMap.set(w.id, err?.message || '卡片数据加载失败');
    }
  }

  function renderPage(loading = false) {
    if (destroyed) return;
    viewHost.innerHTML = `
      <div class="pm-declarative-page">
        <div class="bento-card" style="padding:14px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:10px;">
            <h2 style="margin:0;font-size:16px;font-weight:700;">${esc(viewDef?.label || pluginId)}</h2>
            <span class="pm-pill is-protocol mono">${esc(viewDef?.protocol || 'declarative-card')}</span>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" class="btn btn-tonal btn-sm" id="btnRefreshDeclPage">全部刷新</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btnCfgDeclPage">插件配置</button>
          </div>
        </div>
        ${
          widgets.length
            ? `<div class="pm-declarative-grid">
                ${widgets
                  .map((w) =>
                    renderTemplateCardHtml(w, dataMap.get(w.id), {
                      esc,
                      loading: loading && !dataMap.has(w.id) && !errMap.has(w.id),
                      error: errMap.get(w.id) || '',
                    })
                  )
                  .join('')}
              </div>`
            : `<div class="bento-card"><div class="empty-state"><div class="empty-state-title">该插件暂未声明展示卡片</div><div class="empty-state-desc">可在「插件配置中心」中为其配置数据卡片或切换嵌入地址</div></div></div>`
        }
      </div>
    `;
    viewHost.querySelector('#btnRefreshDeclPage')?.addEventListener('click', async () => {
      await Promise.all(widgets.map((w) => fetchWidget(w)));
      renderPage(false);
    });
    viewHost.querySelector('#btnCfgDeclPage')?.addEventListener('click', () =>
      store.navigate('plugins', pluginId ? { pluginId } : null)
    );
    viewHost.querySelectorAll('[data-hbw-nav]').forEach((el) => {
      el.addEventListener('click', () => store.navigate(el.getAttribute('data-hbw-nav')));
    });
    viewHost.querySelectorAll('[data-hbw-retry]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const wid = btn.getAttribute('data-hbw-retry');
        const target = widgets.find((x) => x.id === wid);
        if (target) {
          await fetchWidget(target);
          renderPage(false);
        }
      });
    });
  }

  renderPage(true);
  await Promise.all(widgets.map((w) => fetchWidget(w)));
  renderPage(false);
  return () => {
    destroyed = true;
  };
}

async function mountCurrentView(force = false, opts = {}) {
  const state = store.get();
  if (!state.authenticated || !shellMounted) return;

  const requestedView = state.currentView || 'home';
  const dynBootstrapView = findBootstrapView(requestedView);
  const disabledInfo = getDisabledPluginInfoForView(requestedView);
  const viewKey =
    VIEW_LOADERS[requestedView] || dynBootstrapView || disabledInfo ? requestedView : 'home';
  const isAiSpaceShell = AI_SPACE_VIEWS.has(viewKey) || dynBootstrapView?.zone === 'chat-sidebar';
  const isChatView = viewKey === 'agent-chat';
  document.body.classList.toggle('is-ai-space-shell', isAiSpaceShell);
  document.body.classList.toggle('is-agent-chat-view', isChatView);
  const appShellEl = document.getElementById('appShell') || document.querySelector('.app-shell');
  if (appShellEl) {
    appShellEl.classList.toggle('is-ai-space-shell', isAiSpaceShell);
    appShellEl.classList.toggle('is-agent-chat-view', isChatView);
  }
  const viewHost = document.getElementById('viewHost');
  if (!viewHost) return;

  const activeSlotKey = viewHost.querySelector(':scope > .view-mount-slot')?.dataset?.viewKey || '';
  if (!force) {
    if (mountingViewKey === viewKey && activeSlotKey === viewKey) return;
    if (renderedViewKey === viewKey && mountingViewKey === null && activeSlotKey === viewKey) return;
  }

  const prevViewKey = renderedViewKey || mountingViewKey;

  // Abort any in-flight previous mount immediately before starting the new mount
  abortCurrentMount();

  const seq = ++renderSeq;
  const mountController = new AbortController();
  currentMountAbortController = mountController;
  mountingViewKey = viewKey;
  renderedViewKey = null;
  const isStale = () => seq !== renderSeq || mountController.signal.aborted;

  closeDrawer(true);
  closeModal(true);
  if (viewKey !== 'settings') closeSettings(true);
  hideRichTooltip();

  runCleanup(currentCleanup);
  currentCleanup = null;

  // Mount each view into an isolated slot so a late-resolving stale view can never overwrite live DOM
  const mountSlot = document.createElement('div');
  mountSlot.className = 'view-mount-slot';
  mountSlot.dataset.viewKey = viewKey;
  mountSlot.style.display = 'contents';

  // 1. Explicitly disabled plugin guard (Zero 404 + clean empty card)
  if (disabledInfo) {
    viewHost.replaceChildren(mountSlot);
    try {
      const { ensureHomeBentoStyles } = await import('./components/home-bento-widgets.js');
      ensureHomeBentoStyles();
    } catch {}
    if (isStale()) return;
    mountSlot.innerHTML = `
      <div class="pm-disabled-view-card">
        <div class="pm-disabled-view-icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        </div>
        <div class="pm-disabled-view-title">插件「${esc(disabledInfo.label)}」当前未启用</div>
        <div class="pm-disabled-view-desc">
          该功能由插件 <code class="mono">${esc(disabledInfo.pluginId)}</code> 提供。启用后其侧边栏入口、首页卡片、API 与 AI/MCP 工具将即时恢复。
        </div>
        <div class="pm-disabled-view-actions">
          <button type="button" class="btn btn-tonal btn-sm" id="btnDisabledBackHome">返回首页</button>
          <button type="button" class="btn btn-primary btn-sm" id="btnDisabledOpenPlugins">前往插件中心开启 →</button>
        </div>
      </div>
    `;
    mountSlot.querySelector('#btnDisabledBackHome')?.addEventListener('click', () => store.navigate('home'));
    mountSlot.querySelector('#btnDisabledOpenPlugins')?.addEventListener('click', () =>
      store.navigate('plugins', disabledInfo?.pluginId ? { pluginId: disabledInfo.pluginId } : null)
    );
    renderedViewKey = viewKey;
    mountingViewKey = null;
    return;
  }

  // Inject any plugin-declared CSS styles (zero-core-edit guarantee)
  if (dynBootstrapView) {
    injectPluginStyles(dynBootstrapView.render?.styles || dynBootstrapView.styles);
  }

  const VIEW_ANIM_CLASSES = ['hn-view-enter', 'hn-view-enter-from-right', 'hn-view-enter-from-left'];
  const prevWasAiSpace = prevViewKey
    ? AI_SPACE_VIEWS.has(prevViewKey) || findBootstrapView(prevViewKey)?.zone === 'chat-sidebar'
    : null;
  const isCrossViewSwitch = prevViewKey !== viewKey;
  if (isCrossViewSwitch || force) {
    viewHost.classList.remove(...VIEW_ANIM_CLASSES);
    mountSlot.innerHTML = renderViewLoadingStageHtml(getViewLoadingMeta(viewKey));
  }
  viewHost.replaceChildren(mountSlot);

  try {
    const ctx = buildViewCtx({
      signal: mountController.signal,
      isStale,
    });
    let cleanup = null;

    // 2. Dynamic bootstrap view NOT in static VIEW_LOADERS (zero-core-edit native-esm, iframe-embed, declarative-card, http-service)
    if (!VIEW_LOADERS[viewKey] && dynBootstrapView) {
      if (dynBootstrapView.zone === 'settings-tab') {
        const targetTab = String(dynBootstrapView.render?.tab || dynBootstrapView.view || '').trim();
        await openSettings({ tab: targetTab });
        if (!isStale()) {
          renderedViewKey = viewKey;
          mountingViewKey = null;
        }
        return;
      }
      const renderSpec = dynBootstrapView.render && typeof dynBootstrapView.render === 'object' ? dynBootstrapView.render : {};
      const entryRaw = String(renderSpec.entry || renderSpec.module || '').trim();
      const isNativeEsm =
        renderSpec.mode === 'native-esm' ||
        renderSpec.type === 'native-view' ||
        Boolean(entryRaw);

      if (isNativeEsm && entryRaw) {
        const safeEntry = safeUrl(entryRaw, { allowRelative: true });
        if (!safeEntry) throw new Error(`插件视图入口路径不安全: ${entryRaw}`);
        const importUrl = opts?.bustCache
          ? `${safeEntry}${safeEntry.includes('?') ? '&' : '?'}retry=${Date.now()}`
          : safeEntry;
        const mod = await import(importUrl);
        if (isStale()) return;
        if (typeof mod.renderView !== 'function') {
          throw new Error(`插件视图模块 ${safeEntry} 未导出 renderView`);
        }
        cleanup = await mod.renderView(mountSlot, ctx);
      } else if (dynBootstrapView.protocol === 'iframe-embed' || dynBootstrapView.iframe?.url) {
        cleanup = await renderDynamicIframePluginView(mountSlot, dynBootstrapView, ctx);
      } else {
        cleanup = await renderDeclarativePluginView(mountSlot, dynBootstrapView, ctx);
      }
    } else {
      // 3. Built-in static view module
      const mod = await loadViewModuleWithRetry(viewKey, { bustCache: Boolean(opts?.bustCache) });
      if (isStale()) {
        return;
      }

      if (typeof mod.renderView !== 'function') {
        throw new Error(`视图模块 ${viewKey}.js 未导出 renderView`);
      }

      cleanup = await mod.renderView(mountSlot, ctx);
    }

    if (isStale()) {
      runCleanup(cleanup);
      return;
    }
    renderedViewKey = viewKey;
    mountingViewKey = null;
    currentCleanup = typeof cleanup === 'function' ? cleanup : null;
    if (isCrossViewSwitch) {
      let enterCls = 'hn-view-enter';
      if (prevWasAiSpace === true && !isAiSpaceShell) {
        enterCls = 'hn-view-enter-from-right';
      } else if (prevWasAiSpace === false && isAiSpaceShell) {
        enterCls = 'hn-view-enter-from-left';
      }
      triggerTransientAnim(viewHost, enterCls, VIEW_ANIM_CLASSES, 320);
    } else {
      viewHost.classList.remove(...VIEW_ANIM_CLASSES);
    }
  } catch (err) {
    if (isStale()) return;
    renderedViewKey = viewKey;
    mountingViewKey = null;
    mountSlot.dataset.viewKey = '';
    console.error(`[app] failed to render view "${viewKey}":`, err);
    mountSlot.innerHTML = `
      <div class="bento-card">
        <div class="empty-state">
          <div class="empty-state-title">视图加载异常 (${esc(viewKey)})</div>
          <div class="empty-state-desc">${esc(err?.message || '模块加载失败，请刷新重试')}</div>
          <button class="btn btn-primary" type="button" id="btnRetryViewMount" style="margin-top:10px;">重新加载</button>
        </div>
      </div>
    `;
    mountSlot
      .querySelector('#btnRetryViewMount')
      ?.addEventListener('click', () => mountCurrentView(true, { bustCache: true }));
  }
}

/* ============================================================================
 * Bootstrap & Global Event Bindings
 * ============================================================================ */
async function bootstrap() {
  const rootEl = document.getElementById('appRoot');
  try {
    await refreshAuth();
  } catch (err) {
    if (rootEl) {
      rootEl.innerHTML = `
        <div class="boot-screen">
          <div style="font-size:16px;font-weight:700;color:var(--text-primary);">无法连接到 Kuro Hub 后端服务</div>
          <div class="muted" style="font-size:13px;">${esc(err?.message || '请检查服务是否已启动')}</div>
          <button class="btn btn-primary" type="button" id="btnBootRetry" style="margin-top:8px;">重试连接</button>
        </div>
      `;
      document.getElementById('btnBootRetry')?.addEventListener('click', bootstrap);
    }
    return;
  }

  const state = store.get();
  if (!state.authenticated || state.setupRequired) {
    document.body.classList.remove('is-agent-chat-view', 'is-ai-space-shell');
  document.getElementById('appShell')?.classList.remove('is-agent-chat-view', 'is-ai-space-shell');
    stopAgentChatSse();
    stopUnreadRoomsPoll();
    stopOverviewPoll();
    stopAssistantNotifPoll();
    shellMounted = false;
    abortCurrentMount();
    renderedViewKey = null;
    runCleanup(currentCleanup);
    currentCleanup = null;
    runCleanup(authCleanup);
    authCleanup = renderAuthView(rootEl, {
      state,
      getTheme,
      toggleTheme,
      onAuthenticated: async () => {
        installUnifiedSelects();
        bootstrap();
      },
    });
    return;
  }

  // Already authenticated: honor safe cross-subdomain ?next= redirect immediately
  const rawNext = extractNextParam();
  if (rawNext) {
    let nextInfo = parseNextTarget(rawNext, { baseUrl: state.app?.baseUrl || '' });
    if (nextInfo && nextInfo.isHttpsExternal && !nextInfo.sameRootValid) {
      try {
        const gw = await apiGet('/api/gateway/routes');
        if (gw?.cookieDomain) {
          nextInfo = parseNextTarget(rawNext, {
            cookieDomain: gw.cookieDomain,
            baseUrl: state.app?.baseUrl || '',
          });
        }
      } catch {
        // ignore gateway lookup error
      }
    }
    if (
      nextInfo &&
      nextInfo.isHttpsExternal &&
      nextInfo.sameRootValid &&
      nextInfo.url !== window.location.href &&
      nextInfo.host !== window.location.hostname.toLowerCase()
    ) {
      window.location.replace(nextInfo.url);
      return;
    }
  }

  await loadPluginsBootstrap();

  // If the initial URL hash points to a dynamic bootstrap plugin view, honor it cleanly
  if (window.location.hash && !isSettingsHash(window.location.hash)) {
    const dynInitTarget = normalizeAppViewName(window.location.hash);
    if (dynInitTarget && dynInitTarget !== store.get().currentView && isKnownAppView(dynInitTarget)) {
      const dynBv = findBootstrapView(dynInitTarget);
      const isChatZone = AI_SPACE_VIEWS.has(dynInitTarget) || dynBv?.zone === 'chat-sidebar';
      const curSt = store.get();
      store.set({
        ...(isChatZone
          ? { navSpace: 'ai', appMode: 'chat', lastAiView: dynInitTarget }
          : { navSpace: 'infra', appMode: 'work', lastInfraView: dynInitTarget, lastBusinessView: dynInitTarget }),
        currentView: dynInitTarget,
      });
    }
  }

  mountShell(store.get());
  await mountCurrentView(true);

  if (pendingOpenSettings) {
    pendingOpenSettings = false;
    if (isSettingsHash(window.location.hash)) {
      window.history.replaceState(null, '', `#/${store.get().currentView || 'home'}`);
    }
    openSettings();
  }

  if (state.currentView !== 'home') {
    refreshOverview().catch(() => {});
  }
  refreshAiSummaryQuietly();
  startUnreadRoomsPoll();
  startOverviewPoll();
  startAssistantNotifPoll();
  startAgentChatSse();
}

/* ============================================================================
 * Shared Agent Chat SSE Manager (`/api/agent-chat/events`)
 * ============================================================================ */
const AGENT_CHAT_SSE_DOMAIN_EVENTS = [
  'message_created',
  'message_updated',
  'message_delta',
  'message_handoff',
  'message_deleted',
  'room_updated',
  'room_deleted',
  'rooms_changed',
  'subagent_updated',
  'subagent_created',
  'subagent_done',
  'todos_updated',
  'notifications_updated',
  'notification_created',
  'inbox_updated',
  'proactive_updated',
  'proposal_created',
  'proposal_updated',
  'briefing_updated',
  'vault_request_created',
  'vault_request_resolved',
  'schedules_changed',
];

let agentChatSse = null;
let agentChatSseConnected = false;
let agentChatSseReconnectTimer = null;
let agentChatSseRetryAttempt = 0;
let unreadRoomsPollTimer = null;
let unreadRoomsDebounceTimer = null;
let unreadRoomsPendingUrgent = false;
let unreadRoomsFetching = false;
let unreadRoomsRefetchQueued = false;
let unreadRoomsSyncEpoch = 0;
let overviewPollTimer = null;
const sseCountedUnreadMsgIds = new Set();

function rememberSseCountedUnreadMsgId(msgId) {
  const key = String(msgId || '').trim();
  if (!key) return false;
  if (sseCountedUnreadMsgIds.has(key)) return true;
  sseCountedUnreadMsgIds.add(key);
  if (sseCountedUnreadMsgIds.size > 200) {
    const oldest = sseCountedUnreadMsgIds.values().next().value;
    if (oldest !== undefined) sseCountedUnreadMsgIds.delete(oldest);
  }
  return false;
}

const RECENTLY_DELETED_ROOM_TTL_MS = 30000;
const recentlyDeletedRoomIds = new Map();

function rememberRecentlyDeletedRoom(roomId) {
  const cleanId = String(roomId || '').trim();
  if (!cleanId) return;
  const now = Date.now();
  for (const [id, exp] of recentlyDeletedRoomIds.entries()) {
    if (exp <= now) recentlyDeletedRoomIds.delete(id);
  }
  recentlyDeletedRoomIds.set(cleanId, now + RECENTLY_DELETED_ROOM_TTL_MS);
}

function isRecentlyDeletedRoom(roomId) {
  const cleanId = String(roomId || '').trim();
  if (!cleanId) return false;
  const exp = recentlyDeletedRoomIds.get(cleanId);
  if (!exp) return false;
  if (exp <= Date.now()) {
    recentlyDeletedRoomIds.delete(cleanId);
    return false;
  }
  return true;
}

function isRoomNotFoundError(err) {
  if (!err) return false;
  if (Number(err.status) === 404) return true;
  const msg = String(err.message || '');
  return /\b404\b/.test(msg) || msg.includes('不存在');
}

function markUnreadRoomsLocalMutation() {
  unreadRoomsSyncEpoch += 1;
  if (unreadRoomsFetching) {
    unreadRoomsRefetchQueued = true;
  }
}

function applyOptimisticRoomsPatch(mutator, { syncExternal = false, deletedRoomId = '' } = {}) {
  const curState = store.get();
  const prevList = getEffectiveChannelsList(curState);
  const nextList = mutator(prevList);
  if (!Array.isArray(nextList) || !hasChannelsSummaryChanged(prevList, nextList)) {
    return false;
  }
  markUnreadRoomsLocalMutation();
  const roomsRunningTotal = computeRoomsRunningTotal(nextList);
  store.set({
    channelsList: nextList,
    ...(curState.aiSummary
      ? { aiSummary: { ...curState.aiSummary, runningCount: roomsRunningTotal } }
      : {}),
    ...(curState.agentChatSummary
      ? { agentChatSummary: { ...curState.agentChatSummary, runningCount: roomsRunningTotal } }
      : {}),
  });
  if (syncExternal) {
    window.dispatchEvent(
      new CustomEvent('homenet:channels-sync', {
        detail: {
          rooms: nextList,
          source: 'shell',
          unreadSync: true,
          ...(deletedRoomId ? { deletedRoomId } : {}),
        },
      })
    );
  }
  return true;
}

window.__kuroAgentChatSseConnected = false;

function isAgentChatSseConnected() {
  return Boolean(agentChatSseConnected);
}

function setAgentChatSseConnected(next) {
  const normalized = Boolean(next);
  window.__kuroAgentChatSseConnected = normalized;
  if (agentChatSseConnected === normalized) return;
  agentChatSseConnected = normalized;
  window.dispatchEvent(
    new CustomEvent('homenet:sse-state', {
      detail: { connected: agentChatSseConnected },
    })
  );
  if (store.get().authenticated) {
    scheduleUnreadRoomsPoll();
    if (adOpen) {
      scheduleAssistantPoll();
    }
  }
}

function scheduleDebouncedUnreadRefresh({ urgent = false } = {}) {
  if (!store.get().authenticated) return;
  const delay = urgent ? 80 : 250;
  if (unreadRoomsDebounceTimer) {
    // Never push back an already-scheduled refresh of equal or higher urgency (prevents starvation during streaming)
    if (urgent && !unreadRoomsPendingUrgent) {
      clearTimeout(unreadRoomsDebounceTimer);
      unreadRoomsDebounceTimer = null;
    } else {
      return;
    }
  }
  unreadRoomsPendingUrgent = Boolean(urgent);
  unreadRoomsDebounceTimer = setTimeout(() => {
    unreadRoomsDebounceTimer = null;
    unreadRoomsPendingUrgent = false;
    if (store.get().authenticated) {
      refreshUnreadRoomsSummary({ allowHidden: true });
    }
  }, delay);
}

function scheduleDebouncedAssistantHistoryRefresh() {
  if (!adOpen || !store.get().authenticated) return;
  if (adRefreshDebounceTimer) {
    clearTimeout(adRefreshDebounceTimer);
  }
  adRefreshDebounceTimer = setTimeout(async () => {
    adRefreshDebounceTimer = null;
    if (!adOpen || !store.get().authenticated) return;
    await fetchAssistantHistory({ silent: true, scrollBottom: false });
    if (adOpen) scheduleAssistantPoll();
  }, 120);
}

function handleAppSseEvent(payload) {
  if (!payload || typeof payload !== 'object') return;
  const evType = payload.type || '';
  const evRoomId = String(payload.roomId || '').trim();
  const evMsgId = String(payload.messageId || payload.message?.id || '').trim();
  const msgStatus = String(payload.status || payload.message?.status || '').toLowerCase();
  const senderType = String(payload.senderType || payload.message?.senderType || '').toLowerCase();
  const isTerminalMsgStatus =
    msgStatus === 'completed' ||
    msgStatus === 'failed' ||
    msgStatus === 'error' ||
    msgStatus === 'cancelled' ||
    msgStatus === 'expired';
  const isUnreadGeneratingStatus = msgStatus === 'completed' || msgStatus === 'failed';

  // 0. Instant sidebar / topbar live running-channel sync on first token / live message event
  const isLiveRunningEvent =
    Boolean(evRoomId) &&
    (evType === 'message_delta' ||
      (evType === 'message_created' &&
        senderType !== 'user' &&
        msgStatus !== 'done' &&
        !isTerminalMsgStatus) ||
      (evType === 'message_updated' && (msgStatus === 'running' || msgStatus === 'queued')));

  if (isLiveRunningEvent) {
    applyOptimisticRoomsPatch((curRooms) =>
      curRooms.map((r) =>
        r && r.id === evRoomId && Number(r.runningCount || 0) === 0 ? { ...r, runningCount: 1 } : r
      )
    );
  }

  // 1. Real-time optimistic unread / room-lifecycle patches + non-starving authoritative refresh
  if (evType === 'room_deleted' || (evType === 'room_updated' && payload.action === 'deleted')) {
    if (evRoomId) {
      rememberRecentlyDeletedRoom(evRoomId);
      applyOptimisticRoomsPatch((curRooms) => curRooms.filter((r) => r && r.id !== evRoomId), {
        syncExternal: true,
        deletedRoomId: evRoomId,
      });
    }
    scheduleDebouncedUnreadRefresh({ urgent: true });
  } else if (evType === 'room_updated' && evRoomId) {
    const hasExplicitUnread = typeof payload.unreadCount === 'number' && Number.isFinite(payload.unreadCount);
    const hasArchivedFlag =
      typeof payload.archived === 'boolean' || typeof payload.room?.archived === 'boolean';
    const nextArchived =
      typeof payload.room?.archived === 'boolean' ? Boolean(payload.room.archived) : Boolean(payload.archived);
    if (payload.action === 'read' || hasExplicitUnread || hasArchivedFlag) {
      const nextUnreadVal = hasExplicitUnread ? Math.max(0, Number(payload.unreadCount)) : 0;
      applyOptimisticRoomsPatch(
        (curRooms) =>
          curRooms.map((r) => {
            if (!r || r.id !== evRoomId) return r;
            return {
              ...r,
              ...(payload.action === 'read' || hasExplicitUnread ? { unreadCount: nextUnreadVal } : {}),
              ...(hasArchivedFlag ? { archived: nextArchived } : {}),
            };
          }),
        { syncExternal: true }
      );
    }
    scheduleDebouncedUnreadRefresh({ urgent: true });
  } else if (
    (evType === 'message_updated' && isTerminalMsgStatus) ||
    (evType === 'message_created' && senderType === 'agent' && isTerminalMsgStatus)
  ) {
    if (evRoomId) {
      const curState = store.get();
      const isVisible = document.visibilityState === 'visible';
      const isChatVisible = curState.currentView === 'agent-chat' && isVisible;
      const isDrawerVisible = adOpen && isVisible;
      const activeId = curState.activeChannelId || ASSISTANT_ROOM_ID;
      const isReadNow =
        (isChatVisible && evRoomId === activeId) ||
        (isDrawerVisible && evRoomId === ASSISTANT_ROOM_ID);
      const isScheduleSilentAutoArchived = Boolean(
        payload.scheduleAutoArchived ||
          payload.silentOk ||
          payload.meta?.scheduleAutoArchived ||
          payload.meta?.silentOk ||
          payload.message?.meta?.scheduleAutoArchived ||
          payload.message?.meta?.silentOk
      );
      const alreadyCounted = evMsgId ? rememberSseCountedUnreadMsgId(evMsgId) : false;
      const shouldIncrementUnread =
        senderType !== 'user' &&
        isUnreadGeneratingStatus &&
        !isReadNow &&
        !alreadyCounted &&
        !isScheduleSilentAutoArchived;

      applyOptimisticRoomsPatch((curRooms) =>
        curRooms.map((r) => {
          if (!r || r.id !== evRoomId) return r;
          const nextRunning =
            evType === 'message_updated'
              ? Math.max(0, Number(r.runningCount || 0) - 1)
              : Number(r.runningCount || 0);
          let nextUnread = Math.max(0, Number(r.unreadCount || 0));
          if (isReadNow) {
            nextUnread = 0;
          } else if (shouldIncrementUnread && !isRoomExcludedFromUnread(r)) {
            nextUnread += 1;
          }
          if (nextRunning === Number(r.runningCount || 0) && nextUnread === Number(r.unreadCount || 0)) {
            return r;
          }
          return {
            ...r,
            runningCount: nextRunning,
            unreadCount: nextUnread,
          };
        })
      );
    }
    scheduleDebouncedUnreadRefresh({ urgent: true });
  } else if (evType === 'rooms_changed' || evType === 'message_deleted') {
    scheduleDebouncedUnreadRefresh({ urgent: true });
  } else if (evType === 'message_created' && senderType !== 'user') {
    const hasRoom = Boolean(evRoomId && getEffectiveChannelsList(store.get()).some((r) => r.id === evRoomId));
    if (!hasRoom) {
      scheduleDebouncedUnreadRefresh({ urgent: false });
    }
  }

  // 1b. Assistant Notification Center refresh on room changes or proactive events
  if (
    evType === 'rooms_changed' ||
    evType === 'room_deleted' ||
    evType === 'notifications_updated' ||
    evType === 'notification_created' ||
    evType === 'inbox_updated' ||
    evType === 'proactive_updated' ||
    evType === 'proposal_created' ||
    evType === 'proposal_updated' ||
    evType === 'briefing_updated'
  ) {
    scheduleDebouncedNotifRefresh();
  }

  // 1c. Scheduled tasks unread results real-time red badge sync
  if (evType === 'schedules_changed') {
    if (Number.isFinite(Number(payload.unreadResultsCount))) {
      setUnreadScheduleResultsCount(Number(payload.unreadResultsCount));
    } else {
      refreshAiSummaryQuietly();
    }
    if (payload.autoArchived || payload.outcome === 'silent_ok') {
      scheduleDebouncedNotifRefresh();
      scheduleDebouncedUnreadRefresh({ urgent: true });
    }
  }

  // 2. Floating Assistant Drawer (`#aiAssistantDrawer` for ASSISTANT_ROOM_ID)
  if (adOpen && payload.roomId === ASSISTANT_ROOM_ID) {
    if ((evType === 'message_delta' || evType === 'message_handoff') && payload.messageId) {
      const target = adMessages.find((m) => m.id === payload.messageId);
      if (target && (target.status === 'queued' || target.status === 'running')) {
        if (payload.resetStream) target.content = typeof payload.content === 'string' ? payload.content : '';
        else if (typeof payload.content === 'string') target.content = payload.content;
        if (typeof payload.thinkingText === 'string') target.thinkingText = payload.thinkingText;
        if (Array.isArray(payload.traces)) target.traces = payload.traces;
        if (payload.modelHandoff && typeof payload.modelHandoff === 'object') target.modelHandoff = payload.modelHandoff;
        if (typeof payload.modelUsed === 'string' && payload.modelUsed) target.modelUsed = payload.modelUsed;
        if (typeof payload.thoughtLevel === 'string') target.thoughtLevel = payload.thoughtLevel;
        target.status = 'running';
        if (payload.at) target.updatedAt = payload.at;
        if (!adEditingSpawnCardKey && !adImeComposing && adDeltaRafId === null) {
          adDeltaRafId = requestAnimationFrame(() => {
            adDeltaRafId = null;
            if (!adOpen || adEditingSpawnCardKey || adImeComposing) return;
            renderAssistantDrawerStream({ stickIfNearBottom: true });
          });
        }
      } else if (!target && !adSending) {
        scheduleDebouncedAssistantHistoryRefresh();
      }
    } else if (
      evType === 'message_created' ||
      evType === 'message_updated' ||
      evType === 'message_deleted'
    ) {
      scheduleDebouncedAssistantHistoryRefresh();
    }
  }
}

function scheduleAgentChatSseReconnect() {
  if (agentChatSseReconnectTimer) {
    clearTimeout(agentChatSseReconnectTimer);
    agentChatSseReconnectTimer = null;
  }
  if (!store.get().authenticated) return;
  const delay = Math.min(20000, 2000 * Math.pow(2, agentChatSseRetryAttempt));
  agentChatSseRetryAttempt = Math.min(agentChatSseRetryAttempt + 1, 6);
  agentChatSseReconnectTimer = setTimeout(() => {
    agentChatSseReconnectTimer = null;
    if (store.get().authenticated) {
      startAgentChatSse();
    }
  }, delay);
}

function stopAgentChatSse() {
  if (agentChatSseReconnectTimer) {
    clearTimeout(agentChatSseReconnectTimer);
    agentChatSseReconnectTimer = null;
  }
  if (unreadRoomsDebounceTimer) {
    clearTimeout(unreadRoomsDebounceTimer);
    unreadRoomsDebounceTimer = null;
    unreadRoomsPendingUrgent = false;
  }
  sseCountedUnreadMsgIds.clear();
  if (adRefreshDebounceTimer) {
    clearTimeout(adRefreshDebounceTimer);
    adRefreshDebounceTimer = null;
  }
  if (adDeltaRafId !== null) {
    cancelAnimationFrame(adDeltaRafId);
    adDeltaRafId = null;
  }
  agentChatSseRetryAttempt = 0;
  if (agentChatSse) {
    try {
      agentChatSse.close();
    } catch {
      // ignore close error
    }
    agentChatSse = null;
  }
  setAgentChatSseConnected(false);
}

function startAgentChatSse({ force = false } = {}) {
  if (!store.get().authenticated || typeof EventSource !== 'function') return;
  if (!force && agentChatSse && agentChatSse.readyState !== EventSource.CLOSED) {
    return;
  }
  if (agentChatSseReconnectTimer) {
    clearTimeout(agentChatSseReconnectTimer);
    agentChatSseReconnectTimer = null;
  }
  if (agentChatSse) {
    try {
      agentChatSse.close();
    } catch {
      // ignore close error
    }
    agentChatSse = null;
  }

  let es = null;
  try {
    es = new EventSource('/api/agent-chat/events');
  } catch {
    setAgentChatSseConnected(false);
    scheduleAgentChatSseReconnect();
    return;
  }
  agentChatSse = es;

  es.onopen = () => {
    if (agentChatSse !== es) return;
    agentChatSseRetryAttempt = 0;
    setAgentChatSseConnected(true);
  };

  es.onerror = () => {
    if (agentChatSse !== es) return;
    if (es.readyState !== EventSource.OPEN) {
      setAgentChatSseConnected(false);
    }
    if (es.readyState === EventSource.CLOSED) {
      try {
        es.close();
      } catch {
        // ignore
      }
      agentChatSse = null;
      if (store.get().authenticated) {
        scheduleAgentChatSseReconnect();
      }
    }
  };

  es.addEventListener('ready', (ev) => {
    if (agentChatSse !== es) return;
    agentChatSseRetryAttempt = 0;
    setAgentChatSseConnected(true);
    let payload = { type: 'ready', connected: true };
    try {
      const parsed = JSON.parse(ev.data || '{}');
      if (parsed && typeof parsed === 'object') {
        payload = { type: 'ready', ...parsed };
      }
    } catch {
      // ignore malformed payload
    }
    if (store.get().authenticated) {
      if (payload?.resyncRequired === true) {
        refreshUnreadRoomsSummary({ allowHidden: true });
        scheduleDebouncedNotifRefresh();
      } else {
        refreshUnreadRoomsSummary();
        fetchAssistantNotifications({ silent: true });
      }
      if (adOpen) {
        fetchAssistantHistory({ silent: true, scrollBottom: false });
      }
    }
    window.dispatchEvent(new CustomEvent('homenet:sse-event', { detail: payload }));
  });

  for (const eventName of AGENT_CHAT_SSE_DOMAIN_EVENTS) {
    es.addEventListener(eventName, (ev) => {
      if (agentChatSse !== es) return;
      let payload = null;
      try {
        payload = JSON.parse(ev.data || '{}');
      } catch {
        return;
      }
      if (!payload || typeof payload !== 'object') return;
      if (!payload.type) payload.type = eventName;
      handleAppSseEvent(payload);
      window.dispatchEvent(new CustomEvent('homenet:sse-event', { detail: payload }));
    });
  }
}

async function refreshUnreadRoomsSummary({ allowHidden = false } = {}) {
  const cur = store.get();
  if (!cur.authenticated || (!allowHidden && document.visibilityState !== 'visible')) return;
  if (unreadRoomsFetching) {
    unreadRoomsRefetchQueued = true;
    return;
  }
  unreadRoomsFetching = true;
  const reqEpoch = unreadRoomsSyncEpoch;
  try {
    const res = await apiGet('/api/agent-chat/rooms');
    const rawList = Array.isArray(res?.rooms) ? res.rooms : Array.isArray(res) ? res : null;
    if (!rawList || !store.get().authenticated) return;
    if (reqEpoch !== unreadRoomsSyncEpoch) {
      // A newer optimistic read/SSE mutation happened while this request was in flight; re-fetch cleanly.
      unreadRoomsRefetchQueued = true;
      return;
    }
    const latestState = store.get();
    const isVisible = document.visibilityState === 'visible';
    const isChatVisible = latestState.currentView === 'agent-chat' && isVisible;
    const isDrawerVisible = adOpen && isVisible;
    const activeId = latestState.activeChannelId || ASSISTANT_ROOM_ID;
    const prevList = getEffectiveChannelsList(latestState);
    const prevById = new Map(prevList.map((r) => [r.id, r]));
    const nextList = normalizeRoomsList(
      rawList
        .filter((rm) => rm && !isSubagentRoom(rm))
        .map((rm) => {
          const prev = prevById.get(rm.id) || {};
          const rawUnread = Math.max(0, Number(rm.unreadCount || 0));
          const isReadNow =
            (isChatVisible && rm.id === activeId) ||
            (isDrawerVisible && rm.id === ASSISTANT_ROOM_ID);
          return {
            ...prev,
            ...rm,
            unreadCount: isReadNow ? 0 : rawUnread,
          };
        })
    ).filter((r) => !isSubagentRoom(r));
    const activePreserved = prevList.find(
      (r) =>
        r &&
        r.id === activeId &&
        (r.archived || r.origin === 'inbox_task' || isInboxBoundTaskRoom(r) || r.kind === 'subagent' || isSubagentRoom(r)) &&
        !isRecentlyDeletedRoom(r.id) &&
        !nextList.some((nr) => nr.id === r.id)
    );
    if (activePreserved) {
      nextList.push(activePreserved);
    }
    const roomsRunningTotal = computeRoomsRunningTotal(nextList);
    const hasUnreadSchedules = Number.isFinite(Number(res?.unreadScheduleResultsCount));
    const nextUnreadSchedules = hasUnreadSchedules
      ? Math.max(0, Number(res.unreadScheduleResultsCount))
      : unreadScheduleResultsCount;
    if (hasUnreadSchedules) {
      unreadScheduleResultsCount = nextUnreadSchedules;
    }
    const changed = hasChannelsSummaryChanged(prevList, nextList);
    store.set({
      channelsList: nextList,
      ...(latestState.aiSummary || hasUnreadSchedules
        ? {
            aiSummary: {
              ...(latestState.aiSummary || {}),
              runningCount: roomsRunningTotal,
              ...(hasUnreadSchedules ? { unreadScheduleResultsCount: nextUnreadSchedules } : {}),
            },
          }
        : {}),
      ...(latestState.agentChatSummary
        ? { agentChatSummary: { ...latestState.agentChatSummary, runningCount: roomsRunningTotal } }
        : {}),
    });
    if (changed) {
      window.dispatchEvent(
        new CustomEvent('homenet:channels-sync', {
          detail: { rooms: nextList, source: 'shell', unreadSync: true },
        })
      );
    }
  } catch {
    // ignore background poll errors
  } finally {
    unreadRoomsFetching = false;
    if (unreadRoomsRefetchQueued) {
      unreadRoomsRefetchQueued = false;
      if (store.get().authenticated && (allowHidden || document.visibilityState === 'visible')) {
        refreshUnreadRoomsSummary({ allowHidden });
      }
    }
  }
}

function stopUnreadRoomsPoll() {
  if (unreadRoomsPollTimer) {
    clearTimeout(unreadRoomsPollTimer);
    unreadRoomsPollTimer = null;
  }
  if (unreadRoomsDebounceTimer) {
    clearTimeout(unreadRoomsDebounceTimer);
    unreadRoomsDebounceTimer = null;
    unreadRoomsPendingUrgent = false;
  }
}

function scheduleUnreadRoomsPoll() {
  if (unreadRoomsPollTimer) {
    clearTimeout(unreadRoomsPollTimer);
    unreadRoomsPollTimer = null;
  }
  if (!store.get().authenticated) return;
  const delay = agentChatSseConnected ? 45000 : 10000;
  unreadRoomsPollTimer = setTimeout(async () => {
    unreadRoomsPollTimer = null;
    if (!store.get().authenticated) return;
    if (document.visibilityState === 'visible') {
      await refreshUnreadRoomsSummary();
    }
    scheduleUnreadRoomsPoll();
  }, delay);
}

function startUnreadRoomsPoll() {
  stopUnreadRoomsPoll();
  refreshUnreadRoomsSummary();
  scheduleUnreadRoomsPoll();
}

function stopOverviewPoll() {
  if (overviewPollTimer) {
    clearTimeout(overviewPollTimer);
    overviewPollTimer = null;
  }
}

function scheduleOverviewPoll() {
  stopOverviewPoll();
  if (!store.get().authenticated) return;
  overviewPollTimer = setTimeout(async () => {
    overviewPollTimer = null;
    const st = store.get();
    if (!st.authenticated) return;
    if (document.visibilityState === 'visible' && Date.now() - Number(st.overviewUpdatedAt || 0) >= 45000) {
      await refreshOverview().catch(() => {});
    }
    scheduleOverviewPoll();
  }, 60000);
}

function startOverviewPoll() {
  scheduleOverviewPoll();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && store.get().authenticated) {
    if (!isAgentChatSseConnected()) {
      agentChatSseRetryAttempt = 0;
      startAgentChatSse({ force: true });
    }
    refreshUnreadRoomsSummary();
    fetchAssistantNotifications({ silent: true });
    if (Date.now() - Number(store.get().overviewUpdatedAt || 0) >= 15000) {
      refreshOverview().catch(() => {});
    }
  }
});

window.addEventListener('homenet:theme-change', syncThemeToggleButton);

window.addEventListener('homenet:channels-sync', (e) => {
  const detail = e?.detail || {};
  if (detail.source === 'shell') return;
  const deletedRoomId = String(detail.deletedRoomId || '').trim();
  if (deletedRoomId) {
    rememberRecentlyDeletedRoom(deletedRoomId);
  }
  markUnreadRoomsLocalMutation();
  const curState = store.get();
  if (Array.isArray(detail.rooms) && detail.rooms !== curState.channelsList) {
    const syncedRooms = normalizeRoomsList(detail.rooms).filter(
      (r) => !isSubagentRoom(r) && (!deletedRoomId || r.id !== deletedRoomId)
    );
    const roomsRunningTotal = computeRoomsRunningTotal(syncedRooms);
    const nextActivePatch =
      deletedRoomId && curState.activeChannelId === deletedRoomId
        ? {
            activeChannelId:
              (detail.activeRoomId && detail.activeRoomId !== deletedRoomId
                ? detail.activeRoomId
                : syncedRooms.find((r) => isAssistantRoom(r) && !isInboxRoom(r) && !isInboxBoundTaskRoom(r))?.id) ||
              ASSISTANT_ROOM_ID,
          }
        : {};
    store.set({
      channelsList: syncedRooms,
      ...nextActivePatch,
      ...(curState.aiSummary
        ? { aiSummary: { ...curState.aiSummary, runningCount: roomsRunningTotal } }
        : {}),
    });
  } else if (shellMounted) {
    updateShellChrome(curState);
  }
  if (adOpen && Array.isArray(detail.rooms)) {
    const map = new Map(detail.rooms.map((r) => [r.id, r]));
    let touched = false;
    adMessages = adMessages.map((m) => {
      const rid = m?.spawnedChannel?.roomId;
      if (rid && map.has(rid)) {
        const rm = map.get(rid);
        if (m.spawnedChannel.name !== rm.name) {
          touched = true;
          return { ...m, spawnedChannel: { ...m.spawnedChannel, name: rm.name } };
        }
      }
      return m;
    });
    if (touched && !adEditingSpawnCardKey) {
      renderAssistantDrawerStream();
    }
  }
});

window.addEventListener('homenet:assistant-messages-updated', (e) => {
  if (e?.detail?.source === 'drawer') return;
  if (adOpen) {
    fetchAssistantHistory({ silent: true, scrollBottom: true });
  }
});

window.addEventListener('homenet:proactive-updated', (e) => {
  if (e?.detail?.source === 'topbar-notif') return;
  if (e?.detail?.source === 'inbox') {
    fetchAssistantNotifications({ silent: true }).catch(() => {});
    return;
  }
  scheduleDebouncedNotifRefresh();
});

window.addEventListener('homenet:schedules-unread', (e) => {
  const detail = e?.detail || {};
  const rawCount =
    detail.unreadResultsCount !== undefined
      ? detail.unreadResultsCount
      : detail.unreadCount !== undefined
        ? detail.unreadCount
        : detail.count;
  if (Number.isFinite(Number(rawCount))) {
    setUnreadScheduleResultsCount(Number(rawCount));
  } else {
    refreshAiSummaryQuietly();
  }
});

store.subscribe((nextState) => {
  if (nextState.authenticated && shellMounted) {
    updateShellChrome(nextState);
    if (renderedViewKey !== nextState.currentView && mountingViewKey !== nextState.currentView) {
      mountCurrentView(false);
    }
  }
});

window.addEventListener('hashchange', () => {
  if (isSettingsHash(window.location.hash)) {
    const stay = store.get().currentView || 'home';
    window.history.replaceState(null, '', `#/${stay}`);
    if (store.get().authenticated) {
      openSettings();
    } else {
      pendingOpenSettings = true;
    }
    return;
  }
  closeSettings(true);
  const target = normalizeAppViewName(window.location.hash || '');
  const cur = store.get();
  if (target === 'plugins' && cur.currentView === 'plugins') {
    try {
      const h = String(window.location.hash || '');
      const qIdx = h.indexOf('?');
      if (qIdx >= 0) {
        const sp = new URLSearchParams(h.slice(qIdx + 1));
        const pid = String(sp.get('plugin') || sp.get('pluginId') || '').trim();
        if (pid) {
          window.dispatchEvent(new CustomEvent('kuro:open-plugin-config', { detail: { pluginId: pid, tab: 'config' } }));
        }
      }
    } catch {
      // ignore hash query parse errors
    }
    return;
  }
  if (isKnownAppView(target) && cur.currentView !== target) {
    const dynBv = findBootstrapView(target);
    const spacePatch =
      dynBv && !VIEW_LOADERS[target]
        ? dynBv.zone === 'chat-sidebar'
          ? { navSpace: 'ai', appMode: 'chat', lastAiView: target, copilotOpen: false }
          : { navSpace: 'infra', appMode: 'work', lastInfraView: target, lastBusinessView: target }
        : buildSpaceStateForView(target, cur);
    store.set({ ...spacePatch, currentView: target });
  }
});

window.addEventListener('homenet:open-settings', (e) => {
  if (store.get().authenticated) {
    openSettings(e?.detail || {});
  } else {
    pendingOpenSettings = true;
  }
});

window.addEventListener('homenet:open-dsh-drawer', () => {
  if (store.get().authenticated) {
    store.navigate('agent-settings', { section: 'dsh' });
  }
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    const host = document.getElementById('cmdPaletteHost');
    if (host && host.innerHTML.trim()) closeCommandPalette();
    else openCommandPalette();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
    e.preventDefault();
    toggleAssistantDrawer();
    return;
  }
  if (e.key === 'Escape' && notifOpen) {
    e.preventDefault();
    closeTopbarNotifPopover();
    return;
  }
  if (e.key === 'Escape' && adOpen) {
    const hasOpenModal = Boolean(document.getElementById('modalHost')?.innerHTML.trim());
    const hasOpenCmd = Boolean(document.getElementById('cmdPaletteHost')?.innerHTML.trim());
    const hasOpenSysDrawer = Boolean(document.getElementById('drawerHost')?.innerHTML.trim());
    if (!hasOpenModal && !hasOpenCmd && !hasOpenSysDrawer && !adEditingSpawnCardKey) {
      closeAssistantDrawer();
    }
  }
});

let unauthHandling = false;
window.addEventListener('homenet:unauthorized', (e) => {
  const reqPath = e?.detail?.path || '';
  if (reqPath.startsWith('/api/auth/login') || reqPath.startsWith('/api/auth/setup')) return;
  if (!store.get().authenticated || unauthHandling) return;
  unauthHandling = true;
  toast('登录会话已失效，请重新验证身份', 'warn');
  stopAgentChatSse();
  stopUnreadRoomsPoll();
  stopOverviewPoll();
  stopAssistantPolling();
  resetAssistantNotifState();
  unreadScheduleResultsCount = 0;
  closeAssistantDrawer();
  closeDrawer(true);
  closeModal(true);
  closeSettings(true);
  closeCommandPalette();
  hideRichTooltip();
  shellMounted = false;
  abortCurrentMount();
  renderedViewKey = null;
  document.body.classList.remove('is-agent-chat-view', 'is-ai-space-shell');
  document.getElementById('appShell')?.classList.remove('is-agent-chat-view', 'is-ai-space-shell');
  runCleanup(currentCleanup);
  currentCleanup = null;
  store.set({ authenticated: false, user: null });
  bootstrap().finally(() => {
    unauthHandling = false;
  });
});

installUnifiedSelects();
initGlobalFeishuMdAutoEnhance();
initMotionSystem();
bootstrap();
