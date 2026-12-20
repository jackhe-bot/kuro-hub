/**
 * HomeNet Hub — IconHub 图标工作台 (3-Column Workbench + 4-Method Add Modal)
 * Features:
 *  - Left workspace & dynamic colored-dot category rail (collapses to mobile select <=860px)
 *  - Center library with `/` quick search, density toggle, source tabs, collapsible format filter,
 *    sort dropdown, bulk organize bar (batch recategorize / batch delete), and keyboard navigation
 *  - Right slide-in inspector with Light/Checker/Dark preview stage, direct URL copy,
 *    Homepage config block, inline Homepage service binder, and collapsible metadata/file editor
 *  - 4-Method Add Icon Modal: Search Public Library (48+ curated apps + dynamic Dashboard Icons lookup),
 *    Multi-file Drag & Drop Upload, Fetch from Remote URL, and Clipboard Paste Image
 */

import { apiGet, apiPost, apiPut, apiDelete } from '../api.js';
import {
  esc,
  safeUrl,
  fmtBytes,
  toast,
  copyText,
  openModal,
  closeModal,
  confirmAction,
} from '../components.js';
import {
  normalizeDomainHost,
  isBrokenIconRef,
  extractIconSlugFromUrl,
  findBestIconMatch,
  syncGatewayRouteFields,
} from '../hub-linkage.js';

const LS_FAVORITES = 'homenet.iconhub.favorites';
const LS_RECENT = 'homenet.iconhub.recent';
const LS_DENSITY = 'homenet.iconhub.density';
const LS_STAGE_BG = 'homenet.iconhub.stageBg';
const LS_PAGE_SIZE = 'homenet.iconhub.pageSize';

export const ICONHUB_PAGE_SIZES = [24, 48, 72, 96];
export const DEFAULT_ICONHUB_PAGE_SIZE = 48;

export function computeIconPageInfo(total, page = 1, size = DEFAULT_ICONHUB_PAGE_SIZE) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const numSize = Number(size);
  const safeSize = ICONHUB_PAGE_SIZES.includes(numSize) ? numSize : DEFAULT_ICONHUB_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(safeTotal / safeSize));
  const safePage = Math.max(1, Math.min(pages, Math.floor(Number(page)) || 1));
  const offset = (safePage - 1) * safeSize;
  const from = safeTotal > 0 ? offset + 1 : 0;
  const to = Math.min(offset + safeSize, safeTotal);
  return { total: safeTotal, page: safePage, size: safeSize, pages, offset, from, to };
}

export function buildVisiblePageNumbers(cur, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const out = [1];
  const start = Math.max(2, cur - 1);
  const end = Math.min(total - 1, cur + 1);
  if (start > 2) out.push('…');
  for (let i = start; i <= end; i++) out.push(i);
  if (end < total - 1) out.push('…');
  out.push(total);
  return out;
}

export function renderIconPaginationHtml(p) {
  if (!p || p.total <= 0) return '';
  const nums = buildVisiblePageNumbers(p.page, p.pages);
  const showNav = p.pages > 1;
  return `
    <nav class="list-pagination ih-pagination" aria-label="图标库分页">
      <div class="ih-pg-summary">
        <span>共 <strong class="mono">${p.total}</strong> 个图标</span>
        <span class="ih-pg-dot" aria-hidden="true">·</span>
        <span>第 <strong class="mono">${p.from}–${p.to}</strong> 个</span>
        <span class="ih-pg-dot" aria-hidden="true">·</span>
        <span>第 <strong class="mono">${p.page}/${p.pages}</strong> 页</span>
      </div>
      <div class="list-pagination-controls ih-pg-controls">
        <span class="list-page-size-pills" role="group" aria-label="每页显示数量">
          ${ICONHUB_PAGE_SIZES.map(
            (n) =>
              `<button type="button" class="list-page-size-btn ${n === p.size ? 'active' : ''}" data-ih-page-size="${n}" aria-pressed="${n === p.size ? 'true' : 'false'}">${n}/页</button>`
          ).join('')}
        </span>
        ${
          showNav
            ? `
          <div class="list-page-btns" role="group" aria-label="页码导航">
            <button type="button" class="list-page-btn" data-ih-page="1" ${p.page === 1 ? 'disabled' : ''} aria-label="首页" title="首页">«</button>
            <button type="button" class="list-page-btn" data-ih-page="${p.page - 1}" ${p.page === 1 ? 'disabled' : ''} aria-label="上一页" title="上一页">‹</button>
            ${nums
              .map((n) =>
                n === '…'
                  ? `<span class="list-page-ellipsis" aria-hidden="true">…</span>`
                  : `<button type="button" class="list-page-btn ${n === p.page ? 'active' : ''}" data-ih-page="${n}" aria-current="${n === p.page ? 'page' : 'false'}">${n}</button>`
              )
              .join('')}
            <button type="button" class="list-page-btn" data-ih-page="${p.page + 1}" ${p.page === p.pages ? 'disabled' : ''} aria-label="下一页" title="下一页">›</button>
            <button type="button" class="list-page-btn" data-ih-page="${p.pages}" ${p.page === p.pages ? 'disabled' : ''} aria-label="末页" title="末页">»</button>
          </div>
          <form class="ih-pg-jump" id="ihPageJumpForm" aria-label="跳转页码">
            <label class="ih-pg-jump-label" for="ihPageJumpInput">跳至</label>
            <input
              type="number"
              class="ih-pg-jump-input"
              id="ihPageJumpInput"
              min="1"
              max="${p.pages}"
              value="${p.page}"
              inputmode="numeric"
              aria-label="目标页码"
            />
            <button type="submit" class="ih-pg-jump-btn">跳转</button>
          </form>
        `
            : ''
        }
      </div>
    </nav>
  `;
}

const MAX_ICON_BYTES = 1536 * 1024;
const DEFAULT_CATEGORIES = ['常用应用', '创作与工具', '设备管理', '存储与下载', '自定义图标'];
const FORMAT_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'svg', label: 'SVG' },
  { id: 'png', label: 'PNG' },
  { id: 'webp', label: 'WEBP' },
  { id: 'jpg', label: 'JPG' },
  { id: 'ico', label: 'ICO' },
];

const CATEGORY_DOT_COLORS = {
  常用应用: '#007AFF',
  创作与工具: '#5856D6',
  设备管理: '#0EA5E9',
  存储与下载: '#34C759',
  自定义图标: '#FF9500',
};
const FALLBACK_DOT_PALETTE = ['#AF52DE', '#FF2D55', '#00C7BE', '#32ADE6', '#FF6B00', '#30B0C7'];

const DASHBOARD_ICONS_BASE = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons';

/**
 * Curated 48-app Homelab & Self-Hosted catalog backed by Dashboard Icons CDN.
 */
const PUBLIC_CATALOG = [
  { slug: 'docker', iconId: 'docker', name: 'Docker', category: '设备管理', color: '#2496ED', kw: '容器 container' },
  { slug: 'portainer', iconId: 'portainer', name: 'Portainer', category: '设备管理', color: '#13BEF9', kw: '容器 管理 docker' },
  { slug: 'nginx', iconId: 'nginx', name: 'Nginx', category: '设备管理', color: '#009639', kw: '反代 网关 proxy' },
  { slug: 'caddy', iconId: 'caddy', name: 'Caddy', category: '设备管理', color: '#1F88C0', kw: '反代 https proxy' },
  { slug: 'traefik', iconId: 'traefik', name: 'Traefik', category: '设备管理', color: '#24A1C1', kw: '反代 路由 ingress' },
  { slug: 'grafana', iconId: 'grafana', name: 'Grafana', category: '设备管理', color: '#F46800', kw: '监控 仪表盘 面板' },
  { slug: 'prometheus', iconId: 'prometheus', name: 'Prometheus', category: '设备管理', color: '#E6522C', kw: '监控 指标 metrics' },
  { slug: 'home-assistant', iconId: 'home-assistant', name: 'Home Assistant', category: '常用应用', color: '#18BCF2', kw: '智能家居 ha' },
  { slug: 'jellyfin', iconId: 'jellyfin', name: 'Jellyfin', category: '常用应用', color: '#AA5CC3', kw: '影视 媒体 影院' },
  { slug: 'plex', iconId: 'plex', name: 'Plex', category: '常用应用', color: '#E5A00D', kw: '影视 媒体 影院' },
  { slug: 'sonarr', iconId: 'sonarr', name: 'Sonarr', category: '存储与下载', color: '#35C5F4', kw: '追剧 剧集 arr' },
  { slug: 'radarr', iconId: 'radarr', name: 'Radarr', category: '存储与下载', color: '#FFC230', kw: '电影 订阅 arr' },
  { slug: 'bazarr', iconId: 'bazarr', name: 'Bazarr', category: '存储与下载', color: '#7A59D9', kw: '字幕 arr' },
  { slug: 'prowlarr', iconId: 'prowlarr', name: 'Prowlarr', category: '存储与下载', color: '#E66001', kw: '索引 站点 arr' },
  { slug: 'transmission', iconId: 'transmission', name: 'Transmission', category: '存储与下载', color: '#B50D0D', kw: '下载 bt pt' },
  { slug: 'aria2', iconId: 'aria2', name: 'Aria2', category: '存储与下载', color: '#3B82F6', kw: '下载 离线' },
  { slug: 'immich', iconId: 'immich', name: 'Immich', category: '常用应用', color: '#4250AF', kw: '相册 照片 photo' },
  { slug: 'nextcloud', iconId: 'nextcloud', name: 'Nextcloud', category: '存储与下载', color: '#0082C9', kw: '网盘 云盘 同步' },
  { slug: 'owncloud', iconId: 'owncloud', name: 'OwnCloud', category: '存储与下载', color: '#041E42', kw: '网盘 云盘' },
  { slug: 'alist', iconId: 'alist', name: 'Alist', category: '存储与下载', color: '#007AFF', kw: '网盘 挂载 目录' },
  { slug: 'syncthing', iconId: 'syncthing', name: 'Syncthing', category: '存储与下载', color: '#0891D1', kw: '同步 文件 p2p' },
  { slug: 'tailscale', iconId: 'tailscale', name: 'Tailscale', category: '设备管理', color: '#242424', kw: '组网 vpn mesh' },
  { slug: 'wireguard', iconId: 'wireguard', name: 'WireGuard', category: '设备管理', color: '#88171A', kw: '组网 vpn 隧道' },
  { slug: 'pi-hole', iconId: 'pi-hole', name: 'Pi-hole', category: '设备管理', color: '#96060C', kw: 'dns 广告拦截' },
  { slug: 'cloudflare', iconId: 'cloudflare', name: 'Cloudflare', category: '设备管理', color: '#F38020', kw: 'cdn dns 隧道 tunnel' },
  { slug: 'proxmox', iconId: 'proxmox', name: 'Proxmox', category: '设备管理', color: '#E57000', kw: 'pve 虚拟机 宿主机' },
  { slug: 'truenas', iconId: 'truenas', name: 'TrueNAS', category: '存储与下载', color: '#0095D5', kw: 'nas 存储 zfs' },
  { slug: 'unraid', iconId: 'unraid', name: 'Unraid', category: '存储与下载', color: '#F15A2C', kw: 'nas 存储 阵列' },
  { slug: 'uptime-kuma', iconId: 'uptime-kuma', name: 'Uptime Kuma', category: '设备管理', color: '#5CDD8B', kw: '监控 探针 在线状态' },
  { slug: 'beszel', iconId: 'beszel', name: 'Beszel', category: '设备管理', color: '#0EA5E9', kw: '监控 探针 轻量' },
  { slug: 'watchtower', iconId: 'watchtower', name: 'Watchtower', category: '设备管理', color: '#2563EB', kw: '容器 自动更新' },
  { slug: 'memos', iconId: 'memos', name: 'Memos', category: '创作与工具', color: '#0D9488', kw: '笔记 备忘 卡片' },
  { slug: 'notion', iconId: 'notion', name: 'Notion', category: '创作与工具', color: '#1F2937', kw: '笔记 知识库 文档' },
  { slug: 'obsidian', iconId: 'obsidian', name: 'Obsidian', category: '创作与工具', color: '#7C3AED', kw: '笔记 markdown 双链' },
  { slug: 'n8n', iconId: 'n8n', name: 'n8n', category: '创作与工具', color: '#EA4B71', kw: '自动化 工作流 workflow' },
  { slug: 'openai', iconId: 'openai', name: 'OpenAI', category: '创作与工具', color: '#10A37F', kw: 'ai chatgpt 模型' },
  { slug: 'claude', iconId: 'claude', name: 'Claude', category: '创作与工具', color: '#D97757', kw: 'ai anthropic 模型' },
  { slug: 'ollama', iconId: 'ollama', name: 'Ollama', category: '创作与工具', color: '#111827', kw: 'ai 本地模型 llm' },
  { slug: 'open-webui', iconId: 'open-webui', name: 'OpenWebUI', category: '创作与工具', color: '#2563EB', kw: 'ai 对话 界面 ollama' },
  { slug: 'vscode', iconId: 'vscode', name: 'VS Code', category: '创作与工具', color: '#007ACC', kw: '开发 编辑器 ide' },
  { slug: 'jenkins', iconId: 'jenkins', name: 'Jenkins', category: '创作与工具', color: '#D24939', kw: 'ci cd 构建' },
  { slug: 'drone', iconId: 'drone', name: 'Drone', category: '创作与工具', color: '#212121', kw: 'ci cd 流水线' },
  { slug: 'forgejo', iconId: 'forgejo', name: 'Forgejo', category: '创作与工具', color: '#FB923C', kw: 'git 代码 仓库' },
  { slug: 'redis', iconId: 'redis', name: 'Redis', category: '设备管理', color: '#DC382D', kw: '缓存 数据库 cache' },
  { slug: 'postgresql', iconId: 'postgresql', name: 'PostgreSQL', category: '设备管理', color: '#4169E1', kw: '数据库 sql pg' },
  { slug: 'mysql', iconId: 'mysql', name: 'MySQL', category: '设备管理', color: '#4479A1', kw: '数据库 sql' },
  { slug: 'mongodb', iconId: 'mongodb', name: 'MongoDB', category: '设备管理', color: '#47A248', kw: '数据库 nosql' },
  { slug: 'vaultwarden', iconId: 'vaultwarden', name: 'Vaultwarden', category: '常用应用', color: '#175DDC', kw: '密码 bitwarden' },
];

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

function suggestSlug(raw) {
  return String(raw || '')
    .replace(/^https?:\/\/[^/]+\//i, '')
    .split(/[?#]/)[0]
    .split('/')
    .pop()
    .replace(/\.[^.]+$/, '')
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 60);
}

function formatMonogram(name, slug) {
  const src = String(name || slug || '?').trim();
  if (!src) return 'IC';
  const ascii = src.replace(/[^a-zA-Z0-9]/g, '');
  if (ascii.length >= 2) return ascii.slice(0, 2).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

function normalizeExt(icon) {
  const ext = String(icon?.ext || '').toLowerCase();
  if (ext === 'jpeg') return 'jpg';
  if (ext) return ext;
  const mime = String(icon?.mimeType || '').toLowerCase();
  if (mime.includes('svg')) return 'svg';
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('icon')) return 'ico';
  if (mime.includes('gif')) return 'gif';
  return 'png';
}

function dotColorForCategory(cat, index = 0) {
  if (CATEGORY_DOT_COLORS[cat]) return CATEGORY_DOT_COLORS[cat];
  let hash = index;
  for (let i = 0; i < cat.length; i++) hash = (hash * 31 + cat.charCodeAt(i)) >>> 0;
  return FALLBACK_DOT_PALETTE[hash % FALLBACK_DOT_PALETTE.length];
}

function loadFavorites() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_FAVORITES) || '[]');
    if (Array.isArray(raw)) return new Set(raw.filter((s) => typeof s === 'string' && s));
  } catch {
    // ignore
  }
  return new Set();
}

function saveFavorites(favSet) {
  try {
    localStorage.setItem(LS_FAVORITES, JSON.stringify(Array.from(favSet)));
  } catch {
    // ignore
  }
}

function loadRecent() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_RECENT) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .map((entry) => {
        if (typeof entry === 'string') return { slug: entry, ts: Date.now() };
        if (entry && typeof entry.slug === 'string') {
          return { slug: entry.slug, ts: Number(entry.ts) || Date.now() };
        }
        return null;
      })
      .filter(Boolean)
      .slice(0, 60);
  } catch {
    return [];
  }
}

function saveRecent(list) {
  try {
    localStorage.setItem(LS_RECENT, JSON.stringify(list.slice(0, 60)));
  } catch {
    // ignore
  }
}

function loadStringPref(key, allowed, fallback) {
  try {
    const v = localStorage.getItem(key);
    if (allowed.includes(v)) return v;
  } catch {
    // ignore
  }
  return fallback;
}

function saveStringPref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function loadNumberPref(key, allowed, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null || raw === '') return fallback;
    const num = Number(raw);
    if (allowed.includes(num)) return num;
  } catch {
    // ignore
  }
  return fallback;
}

function isEditableElement(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (el.isContentEditable) return true;
  return false;
}

function hasOpenOverlay() {
  const modal = document.getElementById('modalHost');
  if (modal && modal.querySelector('.modal-backdrop:not(.closing)')) return true;
  const drawer = document.getElementById('drawerHost');
  if (drawer && drawer.querySelector('.drawer-backdrop:not(.closing)')) return true;
  const palette = document.getElementById('cmdPaletteHost');
  if (palette && palette.children.length > 0) return true;
  return false;
}

function attachImgFallbacks(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('img[data-ih-img]').forEach((img) => {
    if (img.dataset.ihFallbackBound === '1') return;
    img.dataset.ihFallbackBound = '1';
    const showFallback = () => {
      img.hidden = true;
      const fb = img.parentElement?.querySelector('[data-ih-fallback]');
      if (fb) fb.hidden = false;
    };
    img.addEventListener('error', showFallback);
    if (img.complete && img.naturalWidth === 0) {
      showFallback();
    }
  });
}

/* ============================================================================
 * Shared Service References & One-Click Binding Panel (Both Embed & Builtin Modes)
 * ============================================================================ */
function buildUnifiedServiceEntries(portalData, gatewayRoutes, icons) {
  const services = Array.isArray(portalData?.services) ? portalData.services : [];
  const gwList = Array.isArray(gatewayRoutes) ? gatewayRoutes : [];
  const gwByHost = new Map();
  for (const rt of gwList) {
    const h = normalizeDomainHost(rt?.domain);
    if (h) gwByHost.set(h, rt);
  }

  const entries = [];
  const seenGwHosts = new Set();

  for (const svc of services) {
    const host = normalizeDomainHost(svc?.href);
    const gw = host ? gwByHost.get(host) || null : null;
    if (gw && host) seenGwHosts.add(host);

    const effectiveIcon = svc.icon || gw?.icon || '';
    const portalBroken = isBrokenIconRef(svc.icon, icons);
    const gwBroken = gw ? isBrokenIconRef(gw.icon, icons) : false;
    const broken = portalBroken || gwBroken;
    const brokenSlug = portalBroken
      ? extractIconSlugFromUrl(svc.icon)
      : gwBroken
        ? extractIconSlugFromUrl(gw.icon)
        : '';

    entries.push({
      key: `svc:${svc.id}`,
      name: svc.name || host || svc.id,
      href: svc.href || '',
      domain: host,
      icon: effectiveIcon,
      portalService: svc,
      gatewayRoute: gw,
      broken,
      brokenSlug,
    });
  }

  for (const rt of gwList) {
    const host = normalizeDomainHost(rt?.domain);
    if (!host || seenGwHosts.has(host)) continue;
    const broken = isBrokenIconRef(rt.icon, icons);
    entries.push({
      key: `gw:${host}`,
      name: rt.serviceName || host,
      href: `https://${host}/`,
      domain: host,
      icon: rt.icon || '',
      portalService: null,
      gatewayRoute: rt,
      broken,
      brokenSlug: broken ? extractIconSlugFromUrl(rt.icon) : '',
    });
  }

  return entries;
}

async function applyIconToServiceEntry(entry, nextIconUrl, { ctx, portalData }) {
  const cleanIcon = nextIconUrl ? safeUrl(nextIconUrl, { allowRelative: true }) : '';
  let updatedPortal = false;
  let updatedGateway = false;

  // Update Homepage service(s) if linked
  if (entry.portalService || entry.domain) {
    const latestPortal = portalData || (await apiGet('/api/portal'));
    const services = Array.isArray(latestPortal?.services) ? latestPortal.services : [];
    let touched = 0;
    const nextServices = services.map((s) => {
      const matchId = entry.portalService && s.id === entry.portalService.id;
      const matchHost = !entry.portalService && entry.domain && normalizeDomainHost(s.href) === entry.domain;
      if (matchId || matchHost) {
        touched += 1;
        return { ...s, icon: cleanIcon };
      }
      return s;
    });
    if (touched > 0) {
      const saved = await apiPut('/api/portal', {
        revision: latestPortal.revision,
        groups: latestPortal.groups,
        services: nextServices,
      });
      updatedPortal = true;
      if (saved?.services && ctx?.store) {
        ctx.store.set({ portalSummary: { total: saved.services.length } });
      }
    }
  }

  // Sync Gateway Route icon if linked
  if (entry.gatewayRoute && entry.domain) {
    await syncGatewayRouteFields(
      entry.domain,
      { icon: cleanIcon, onlyIfExists: true },
      entry.gatewayRoute
    );
    updatedGateway = true;
  }

  return { updatedPortal, updatedGateway };
}

function createServiceLinkageController({ ctx, getIcons, onAfterBind }) {
  let controllerDestroyed = false;
  let slotEl = null;
  let panelOpen = false;
  let filterMode = 'all'; // all | broken | empty
  let searchQ = '';
  let loading = false;
  let portalData = { revision: 0, groups: [], services: [] };
  let gatewayRoutes = [];
  let cachedIcons = [];

  async function refresh({ prefetchedIcons = null } = {}) {
    if (controllerDestroyed) return;
    loading = true;
    const [pRes, gRes, iRes] = await Promise.allSettled([
      apiGet('/api/portal'),
      apiGet('/api/gateway/routes'),
      prefetchedIcons !== null ? Promise.resolve({ icons: prefetchedIcons }) : apiGet('/api/iconhub/icons'),
    ]);
    if (controllerDestroyed) return;
    loading = false;

    if (pRes.status === 'fulfilled' && pRes.value) {
      portalData = pRes.value;
    }
    if (gRes.status === 'fulfilled' && Array.isArray(gRes.value?.routes)) {
      gatewayRoutes = gRes.value.routes;
    }
    if (iRes.status === 'fulfilled' && Array.isArray(iRes.value?.icons)) {
      cachedIcons = iRes.value.icons;
    } else if (typeof getIcons === 'function') {
      cachedIcons = getIcons() || [];
    }
    render();
  }

  function currentIcons() {
    const live = typeof getIcons === 'function' ? getIcons() : null;
    return Array.isArray(live) && live.length ? live : cachedIcons;
  }

  function openPickerModalForEntry(entry) {
    const icons = currentIcons();
    let q = '';

    openModal({
      title: `为「${entry.name}」绑定 IconHub 图标`,
      subtitle: entry.domain || entry.href || '',
      width: 600,
      contentHtml: `
        <div class="hp-drawer-stack">
          <input class="input" id="ihLinkPickSearch" type="text" placeholder="搜索图标名称、标识或分类…" autocomplete="off" />
          <div class="icon-picker-grid" id="ihLinkPickGrid" style="max-height:320px;"></div>
          <div class="hp-drawer-foot">
            <button type="button" class="btn btn-ghost btn-sm" id="ihLinkPickClear">清除图标</button>
            <button type="button" class="btn btn-tonal btn-sm" id="ihLinkPickCancel">取消</button>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        const searchEl = bodyEl.querySelector('#ihLinkPickSearch');
        const gridEl = bodyEl.querySelector('#ihLinkPickGrid');

        const doApply = async (nextUrl, iconName) => {
          try {
            const res = await applyIconToServiceEntry(entry, nextUrl, { ctx, portalData: null });
            close();
            const targets = [
              res.updatedPortal ? 'Homepage' : '',
              res.updatedGateway ? 'Web 代理' : '',
            ].filter(Boolean);
            toast(
              nextUrl
                ? `已将「${iconName || nextUrl}」绑定到「${entry.name}」${targets.length ? `（已同步 ${targets.join(' + ')}）` : ''}`
                : `已清除「${entry.name}」的图标`,
              'ok'
            );
            await refresh();
            if (typeof onAfterBind === 'function') await onAfterBind();
          } catch (err) {
            toast(err?.message || '绑定图标失败', 'danger');
          }
        };

        const draw = () => {
          const kw = q.trim().toLowerCase();
          const list = kw
            ? icons.filter(
                (ic) =>
                  String(ic.name || '').toLowerCase().includes(kw) ||
                  String(ic.slug || '').toLowerCase().includes(kw) ||
                  String(ic.category || '').toLowerCase().includes(kw)
              )
            : icons;
          if (!list.length) {
            gridEl.innerHTML = `<div class="muted" style="grid-column:1/-1;text-align:center;padding:24px;">未找到匹配的图标</div>`;
            return;
          }
          gridEl.innerHTML = list
            .map((ic) => {
              const src = safeUrl(ic.url, { allowRelative: true });
              if (!src) return '';
              const active = entry.icon === src || (ic.legacyUrl && entry.icon === ic.legacyUrl);
              return `
                <button type="button" class="icon-picker-btn ${active ? 'selected' : ''}" data-link-pick-url="${esc(src)}" data-link-pick-name="${esc(ic.name)}" title="${esc(ic.name)} (${esc(ic.url)})">
                  <img src="${esc(src)}" alt="${esc(ic.name)}" loading="lazy" />
                  <span>${esc(ic.name)}</span>
                </button>
              `;
            })
            .join('');

          gridEl.querySelectorAll('[data-link-pick-url]').forEach((btn) => {
            btn.addEventListener('click', () =>
              doApply(btn.getAttribute('data-link-pick-url') || '', btn.getAttribute('data-link-pick-name') || '')
            );
          });
        };

        searchEl?.addEventListener('input', () => {
          q = searchEl.value;
          draw();
        });
        bodyEl.querySelector('#ihLinkPickClear')?.addEventListener('click', () => doApply('', ''));
        bodyEl.querySelector('#ihLinkPickCancel')?.addEventListener('click', () => close());

        draw();
        searchEl?.focus();
      },
    });
  }

  function render() {
    if (controllerDestroyed || !slotEl) return;
    const icons = currentIcons();
    const entries = buildUnifiedServiceEntries(portalData, gatewayRoutes, icons);
    const brokenEntries = entries.filter((e) => e.broken);
    const emptyEntries = entries.filter((e) => !e.icon);
    const portalCount = Array.isArray(portalData?.services) ? portalData.services.length : 0;
    const gwCount = gatewayRoutes.length;

    const kw = searchQ.trim().toLowerCase();
    const visibleEntries = entries.filter((e) => {
      if (filterMode === 'broken' && !e.broken) return false;
      if (filterMode === 'empty' && e.icon) return false;
      if (!kw) return true;
      return (
        String(e.name || '').toLowerCase().includes(kw) ||
        String(e.domain || '').toLowerCase().includes(kw) ||
        String(e.href || '').toLowerCase().includes(kw) ||
        String(e.icon || '').toLowerCase().includes(kw)
      );
    });

    const brokenSummaryNames = brokenEntries
      .slice(0, 3)
      .map((e) => `${e.name} (/i/${e.brokenSlug || '?'})`)
      .join('、');

    slotEl.innerHTML = `
      <section class="ih-linkage-wrap" aria-label="服务引用与一键绑定">
        ${
          brokenEntries.length > 0
            ? `<div class="ih-broken-alert" role="alert">
                <div class="ih-broken-alert-left">
                  <span class="ih-broken-alert-badge">⚠️ 失效图标引用 ${brokenEntries.length} 处</span>
                  <span class="ih-broken-alert-text">检测到服务引用了不存在的图标：${esc(brokenSummaryNames)}${brokenEntries.length > 3 ? ` 等 ${brokenEntries.length} 项` : ''}</span>
                </div>
                <div class="ih-broken-alert-actions">
                  <button type="button" class="btn btn-primary btn-sm" id="ihBrokenFixBtn">一键修复替换</button>
                </div>
              </div>`
            : ''
        }

        <div class="ih-linkage-bar">
          <div class="ih-linkage-bar-left">
            <span class="ih-linkage-title">服务引用与一键绑定</span>
            <span class="badge badge-neutral mono">Homepage ${portalCount}</span>
            <span class="badge badge-neutral mono">Web 代理 ${gwCount}</span>
            ${
              brokenEntries.length > 0
                ? `<span class="badge badge-danger mono">失效 ${brokenEntries.length}</span>`
                : `<span class="badge badge-ok">引用正常</span>`
            }
          </div>
          <div class="ih-linkage-bar-right">
            <button type="button" class="btn btn-ghost btn-sm" id="ihLinkRefreshBtn" ${loading ? 'disabled' : ''}>↻ 刷新引用</button>
            <button type="button" class="btn btn-tonal btn-sm" id="ihLinkToggleBtn" aria-expanded="${panelOpen ? 'true' : 'false'}">
              ${panelOpen ? '收起服务列表 ▴' : '展开服务绑定 ▾'}
            </button>
          </div>
        </div>

        <div class="ih-linkage-panel" id="ihLinkPanel" ${panelOpen ? '' : 'hidden'}>
          <div class="ih-linkage-toolbar">
            <input type="text" class="input" id="ihLinkSearchInput" value="${esc(searchQ)}" placeholder="筛选服务名称、域名或图标路径…" style="flex:1;min-width:180px;height:32px;" />
            <div class="ios-segmented" role="tablist" aria-label="服务筛选">
              <button type="button" class="ios-seg-btn ${filterMode === 'all' ? 'active' : ''}" data-link-filter="all">全部 (${entries.length})</button>
              <button type="button" class="ios-seg-btn ${filterMode === 'broken' ? 'active' : ''}" data-link-filter="broken">失效引用 (${brokenEntries.length})</button>
              <button type="button" class="ios-seg-btn ${filterMode === 'empty' ? 'active' : ''}" data-link-filter="empty">未设图标 (${emptyEntries.length})</button>
            </div>
          </div>

          <div class="ih-linkage-grid">
            ${
              visibleEntries.length
                ? visibleEntries
                    .map((entry) => {
                      const safeIcon = safeUrl(entry.icon, { allowRelative: true });
                      const suggested = entry.broken || !entry.icon
                        ? findBestIconMatch(icons, { name: entry.name, domain: entry.domain })
                        : null;
                      return `
                        <div class="ih-link-svc-card ${entry.broken ? 'is-broken' : ''}">
                          <div class="ih-link-svc-thumb">
                            ${
                              safeIcon && !entry.broken
                                ? `<img src="${esc(safeIcon)}" alt="${esc(entry.name)}" data-ih-img="1" /><span class="ih-img-fallback" data-ih-fallback="1" hidden>${esc(formatMonogram(entry.name, entry.domain))}</span>`
                                : entry.broken
                                  ? `<span class="ih-img-fallback is-broken" title="失效图标：${esc(entry.icon)}">!</span>`
                                  : `<span class="ih-img-fallback">${esc(formatMonogram(entry.name, entry.domain))}</span>`
                            }
                          </div>
                          <div class="ih-link-svc-info">
                            <div class="ih-link-svc-head">
                              <span class="ih-link-svc-name" title="${esc(entry.name)}">${esc(entry.name)}</span>
                              ${entry.portalService ? `<span class="ih-mini-tag tone-ref">Homepage</span>` : ''}
                              ${entry.gatewayRoute ? `<span class="ih-mini-tag tone-custom">Web 代理</span>` : ''}
                              ${entry.broken ? `<span class="ih-mini-tag tone-danger">失效</span>` : ''}
                            </div>
                            <div class="ih-link-svc-sub mono" title="${esc(entry.href)}">
                              ${esc(entry.domain || entry.href || '—')} · ${esc(entry.icon || '未设图标')}
                            </div>
                          </div>
                          <div class="ih-link-svc-actions">
                            ${
                              suggested && suggested.url
                                ? `<button type="button" class="btn btn-tonal btn-sm" data-quick-fix-key="${esc(entry.key)}" data-quick-fix-url="${esc(suggested.url)}" data-quick-fix-name="${esc(suggested.name)}" title="一键替换为匹配图标「${esc(suggested.name)}」">推荐：${esc(suggested.name)}</button>`
                                : ''
                            }
                            <button type="button" class="btn btn-primary btn-sm" data-open-bind-key="${esc(entry.key)}">选图绑定</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')
                : `<div class="muted" style="grid-column:1/-1;text-align:center;padding:18px;font-size:12.5px;">当前筛选下暂无服务条目</div>`
            }
          </div>
        </div>
      </section>
    `;

    attachImgFallbacks(slotEl);

    const entryByKey = new Map(entries.map((e) => [e.key, e]));

    slotEl.querySelector('#ihLinkToggleBtn')?.addEventListener('click', () => {
      panelOpen = !panelOpen;
      render();
    });

    slotEl.querySelector('#ihLinkRefreshBtn')?.addEventListener('click', () => refresh());

    slotEl.querySelector('#ihBrokenFixBtn')?.addEventListener('click', () => {
      panelOpen = true;
      filterMode = 'broken';
      render();
      if (brokenEntries.length === 1) {
        openPickerModalForEntry(brokenEntries[0]);
      }
    });

    slotEl.querySelector('#ihLinkSearchInput')?.addEventListener('input', (e) => {
      searchQ = e.target.value;
      render();
      const inp = slotEl?.querySelector('#ihLinkSearchInput');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });

    slotEl.querySelectorAll('[data-link-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterMode = btn.getAttribute('data-link-filter') || 'all';
        render();
      });
    });

    slotEl.querySelectorAll('[data-open-bind-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = entryByKey.get(btn.getAttribute('data-open-bind-key'));
        if (entry) openPickerModalForEntry(entry);
      });
    });

    slotEl.querySelectorAll('[data-quick-fix-key]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const entry = entryByKey.get(btn.getAttribute('data-quick-fix-key'));
        const fixUrl = btn.getAttribute('data-quick-fix-url') || '';
        const fixName = btn.getAttribute('data-quick-fix-name') || '';
        if (!entry || !fixUrl) return;
        btn.disabled = true;
        try {
          await applyIconToServiceEntry(entry, fixUrl, { ctx, portalData: null });
          toast(`已将「${entry.name}」的图标修复为「${fixName}」`, 'ok');
          await refresh();
          if (typeof onAfterBind === 'function') await onAfterBind();
        } catch (err) {
          btn.disabled = false;
          toast(err?.message || '修复失败', 'danger');
        }
      });
    });
  }

  return {
    mount(el) {
      slotEl = el;
      render();
    },
    refresh,
    destroy() {
      controllerDestroyed = true;
      slotEl = null;
    },
  };
}

function renderOriginalEmbed(hostEl, ctx, initialRes) {
  let embedDestroyed = false;
  let refreshingSummary = false;
  let latestIcons = Array.isArray(initialRes?.icons) ? initialRes.icons : [];

  hostEl.innerHTML = `
    <div class="ih-embed-page">
      <div id="ihEmbedLinkageSlot"></div>
      <div
        class="ih-embed-shell"
        style="position:relative;width:100%;flex:1 1 auto;min-height:calc(100vh - 176px);border-radius:22px;overflow:hidden;border:1px solid var(--ios-divider, var(--border));background:var(--ios-surface, var(--bg-card));box-shadow:var(--shadow-card);"
      >
        <iframe
          id="ihOriginalFrame"
          class="ih-embed-frame"
          src="/iconhub-embed/"
          title="IconHub 图标工作台"
          style="position:absolute;inset:0;display:block;width:100%;height:100%;border:0;border-radius:22px;overflow:hidden;background:transparent;"
        ></iframe>
      </div>
    </div>
  `;

  const linkageCtrl = createServiceLinkageController({
    ctx,
    getIcons: () => latestIcons,
  });
  linkageCtrl.mount(hostEl.querySelector('#ihEmbedLinkageSlot'));
  linkageCtrl.refresh({ prefetchedIcons: latestIcons });

  const frame = hostEl.querySelector('#ihOriginalFrame');

  const getCurrentTheme = () =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';

  const syncThemeToFrame = () => {
    if (embedDestroyed || !frame?.contentWindow) return;
    try {
      frame.contentWindow.postMessage(
        { type: 'homenet-theme', theme: getCurrentTheme() },
        window.location.origin
      );
    } catch {
      // ignore postMessage errors while iframe is navigating
    }
  };

  frame?.addEventListener('load', syncThemeToFrame);

  const themeObserver = new MutationObserver(() => {
    syncThemeToFrame();
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  const onFrameMessage = async (event) => {
    if (embedDestroyed) return;
    if (event.origin !== window.location.origin) return;
    if (!event.data || event.data.type !== 'iconhub-library-updated') return;
    if (refreshingSummary) return;
    refreshingSummary = true;
    try {
      const latest = await apiGet('/api/iconhub/icons');
      if (!embedDestroyed && latest) {
        latestIcons = Array.isArray(latest.icons) ? latest.icons : [];
        ctx.store.set({ iconhubSummary: { total: latest.total || 0 } });
        linkageCtrl.refresh({ prefetchedIcons: latestIcons });
      }
    } catch {
      // ignore silent background refresh errors
    } finally {
      refreshingSummary = false;
    }
  };

  window.addEventListener('message', onFrameMessage);

  return () => {
    embedDestroyed = true;
    linkageCtrl.destroy();
    themeObserver.disconnect();
    window.removeEventListener('message', onFrameMessage);
    frame?.removeEventListener('load', syncThemeToFrame);
  };
}

export async function renderView(hostEl, ctx) {
  const initialRes = await apiGet('/api/iconhub/icons');
  ctx.store.set({ iconhubSummary: { total: initialRes?.total || 0 } });

  if (initialRes?.engine === 'iconhub-original') {
    return renderOriginalEmbed(hostEl, ctx, initialRes);
  }

  let destroyed = false;
  let cacheEpoch = Date.now();
  let activeModalCleanup = null;

  let data = { icons: [], categories: [], total: 0, customCount: 0, builtinCount: 0 };

  const linkageCtrl = createServiceLinkageController({
    ctx,
    getIcons: () => data.icons || [],
    onAfterBind: async () => {
      if (!destroyed) await loadIcons({ preserveSelection: true });
    },
  });

  // Workbench UI state
  let activeScope = 'all'; // 'all' | 'favorites' | 'recent' | 'cat:<category>'
  let sourceFilter = 'all'; // 'all' | 'builtin' | 'custom'
  let formatFilter = 'all'; // 'all' | 'svg' | 'png' | 'webp' | 'jpg' | 'ico'
  let filterPanelOpen = false;
  let searchQuery = '';
  let sortBy = 'updated'; // 'updated' | 'name' | 'recent' | 'size'
  let density = loadStringPref(LS_DENSITY, ['comfortable', 'compact'], 'comfortable');
  let stageBg = loadStringPref(LS_STAGE_BG, ['light', 'checker', 'dark'], 'checker');
  let currentPage = 1;
  let pageSize = loadNumberPref(LS_PAGE_SIZE, ICONHUB_PAGE_SIZES, DEFAULT_ICONHUB_PAGE_SIZE);
  let selectedSlug = null;
  let bulkMode = false;
  let bulkSelected = new Set();
  let bindPanelOpen = false;
  let inspectorReplaceDraft = null; // { base64, mimeType, fileName }

  let favorites = loadFavorites();
  let recentList = loadRecent();

  function fullPublicUrl(icon) {
    return `${window.location.origin}${icon.url}`;
  }

  function iconImgSrc(icon) {
    return `${icon.url}?v=${cacheEpoch}`;
  }

  function getCategoriesList() {
    const ordered = [...DEFAULT_CATEGORIES];
    const seen = new Set(ordered);
    for (const c of data.categories || []) {
      if (c && !seen.has(c)) {
        ordered.push(c);
        seen.add(c);
      }
    }
    for (const ic of data.icons || []) {
      if (ic.category && !seen.has(ic.category)) {
        ordered.push(ic.category);
        seen.add(ic.category);
      }
    }
    return ordered;
  }

  function getRecentTsMap() {
    const map = new Map();
    for (const item of recentList) {
      if (!map.has(item.slug)) map.set(item.slug, item.ts);
    }
    return map;
  }

  function recordRecent(slug) {
    if (!slug) return;
    const now = Date.now();
    recentList = [{ slug, ts: now }, ...recentList.filter((r) => r.slug !== slug)].slice(0, 60);
    saveRecent(recentList);
    updateSidebarCounts();
  }

  function toggleFavorite(slug) {
    if (!slug) return false;
    let isFav;
    if (favorites.has(slug)) {
      favorites.delete(slug);
      isFav = false;
    } else {
      favorites.add(slug);
      isFav = true;
    }
    saveFavorites(favorites);
    updateSidebarCounts();
    if (activeScope === 'favorites') {
      renderResultsAndGrid();
    } else {
      const cardBtn = hostEl.querySelector(`.ih-card-fav[data-fav-slug="${CSS.escape(slug)}"]`);
      if (cardBtn) {
        cardBtn.classList.toggle('is-fav', isFav);
        cardBtn.textContent = isFav ? '★' : '◇';
        cardBtn.title = isFav ? '取消收藏' : '加入收藏';
      }
    }
    if (selectedSlug === slug) {
      const stageFav = hostEl.querySelector('#ihStageFavBtn');
      if (stageFav) {
        stageFav.classList.toggle('is-fav', isFav);
        stageFav.textContent = isFav ? '★' : '◇';
        stageFav.title = isFav ? '取消收藏' : '加入收藏';
      }
    }
    return isFav;
  }

  function getScopedIcons() {
    const all = data.icons || [];
    if (activeScope === 'favorites') {
      return all.filter((ic) => favorites.has(ic.slug));
    }
    if (activeScope === 'recent') {
      const recentMap = getRecentTsMap();
      return all
        .filter((ic) => recentMap.has(ic.slug))
        .sort((a, b) => (recentMap.get(b.slug) || 0) - (recentMap.get(a.slug) || 0));
    }
    if (activeScope.startsWith('cat:')) {
      const cat = activeScope.slice(4);
      return all.filter((ic) => ic.category === cat);
    }
    return all;
  }

  function getFilteredSortedIcons() {
    const scoped = getScopedIcons();
    const kw = searchQuery.trim().toLowerCase();
    const recentMap = getRecentTsMap();

    const filtered = scoped.filter((ic) => {
      if (sourceFilter === 'builtin' && !ic.builtin) return false;
      if (sourceFilter === 'custom' && ic.builtin) return false;
      if (formatFilter !== 'all' && normalizeExt(ic) !== formatFilter) return false;
      if (!kw) return true;
      return (
        ic.name.toLowerCase().includes(kw) ||
        ic.slug.toLowerCase().includes(kw) ||
        ic.category.toLowerCase().includes(kw) ||
        normalizeExt(ic).includes(kw) ||
        (ic.referencedBy || []).some((r) => r.name.toLowerCase().includes(kw))
      );
    });

    const sorted = [...filtered];
    if (sortBy === 'name') {
      sorted.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    } else if (sortBy === 'recent') {
      sorted.sort((a, b) => {
        const ta = recentMap.get(a.slug) || 0;
        const tb = recentMap.get(b.slug) || 0;
        if (tb !== ta) return tb - ta;
        return a.name.localeCompare(b.name, 'zh-CN');
      });
    } else if (sortBy === 'size') {
      sorted.sort((a, b) => (Number(b.sizeBytes) || 0) - (Number(a.sizeBytes) || 0));
    } else {
      // 'updated': most recently updated custom icons first, then builtin order
      sorted.sort((a, b) => {
        const ta = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
        const tb = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
        if (tb !== ta) return tb - ta;
        if (a.builtin !== b.builtin) return a.builtin ? 1 : -1;
        return 0;
      });
    }
    return sorted;
  }

  function findIconBySlug(slug) {
    if (!slug) return null;
    return (data.icons || []).find((ic) => ic.slug === slug) || null;
  }

  function getScopeLabel() {
    if (activeScope === 'all') return '';
    if (activeScope === 'favorites') return '· 收藏';
    if (activeScope === 'recent') return '· 最近使用';
    if (activeScope.startsWith('cat:')) return `· ${activeScope.slice(4)}`;
    return '';
  }

  function updateSidebarCounts() {
    const all = data.icons || [];
    const existingSlugs = new Set(all.map((i) => i.slug));
    const favCount = Array.from(favorites).filter((s) => existingSlugs.has(s)).length;
    const recCount = recentList.filter((r) => existingSlugs.has(r.slug)).length;

    const allEl = hostEl.querySelector('[data-scope-count="all"]');
    const favEl = hostEl.querySelector('[data-scope-count="favorites"]');
    const recEl = hostEl.querySelector('[data-scope-count="recent"]');
    if (allEl) allEl.textContent = String(all.length);
    if (favEl) favEl.textContent = String(favCount);
    if (recEl) recEl.textContent = String(recCount);

    hostEl.querySelectorAll('[data-cat-count]').forEach((el) => {
      const cat = el.getAttribute('data-cat-count');
      el.textContent = String(all.filter((i) => i.category === cat).length);
    });
  }

  function selectScope(nextScope) {
    activeScope = nextScope;
    currentPage = 1;
    hostEl.querySelectorAll('.ih-nav-btn[data-scope]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-scope') === activeScope);
    });
    const mob = hostEl.querySelector('#ihMobileNav');
    if (mob && mob.value !== activeScope) {
      mob.value = activeScope;
      Array.from(mob.options).forEach((opt) => {
        if (opt.value === activeScope) opt.setAttribute('selected', '');
        else opt.removeAttribute('selected');
      });
    }
    const crumb = hostEl.querySelector('#ihScopeCrumb');
    if (crumb) crumb.textContent = getScopeLabel();
    renderResultsAndGrid();
  }

  function openInspectorFor(slug, { record = true } = {}) {
    const icon = findIconBySlug(slug);
    if (!icon) {
      closeInspector();
      return;
    }
    selectedSlug = icon.slug;
    bindPanelOpen = false;
    inspectorReplaceDraft = null;
    if (record) recordRecent(icon.slug);

    const wb = hostEl.querySelector('.ih-workbench');
    if (wb) wb.classList.add('has-inspector');

    hostEl.querySelectorAll('.ih-card').forEach((card) => {
      card.classList.toggle('is-selected', card.getAttribute('data-slug') === selectedSlug);
    });

    renderInspectorContent(icon);
  }

  function closeInspector() {
    selectedSlug = null;
    bindPanelOpen = false;
    inspectorReplaceDraft = null;
    const wb = hostEl.querySelector('.ih-workbench');
    if (wb) wb.classList.remove('has-inspector');
    hostEl.querySelectorAll('.ih-card.is-selected').forEach((c) => c.classList.remove('is-selected'));
  }

  function renderInspectorContent(icon) {
    const panel = hostEl.querySelector('#ihInspector');
    if (!panel || !icon) return;

    const isFav = favorites.has(icon.slug);
    const fullUrl = fullPublicUrl(icon);
    const hpSnippet = `icon: ${fullUrl}`;
    const extUpper = normalizeExt(icon).toUpperCase();
    const sourceText = icon.builtin ? (icon.overridden ? '内置 · 已覆盖' : '内置图标') : '自托管';
    const stageClass =
      stageBg === 'light' ? 'stage-light' : stageBg === 'dark' ? 'stage-dark' : 'stage-checker';
    const categories = getCategoriesList();
    const imgSrc = inspectorReplaceDraft ? inspectorReplaceDraft.base64 : iconImgSrc(icon);
    const refCount = icon.referencedBy?.length || 0;

    panel.innerHTML = `
      <div class="ih-inspector-top">
        <span></span>
        <button type="button" class="ih-inspector-close" id="ihInspectorClose" aria-label="关闭详情面板" title="关闭 (Esc)">×</button>
      </div>

      <div class="ih-stage ${stageClass}" id="ihPreviewStage">
        <div class="ih-stage-caption">
          <span class="ih-stage-pill">${esc(extUpper)}</span>
          <span class="ih-stage-pill is-source">${esc(icon.builtin ? '内置' : '自托管')}</span>
        </div>
        <button
          type="button"
          class="ih-stage-fav ${isFav ? 'is-fav' : ''}"
          id="ihStageFavBtn"
          aria-label="${isFav ? '取消收藏' : '加入收藏'}"
          title="${isFav ? '取消收藏' : '加入收藏'}"
        >${isFav ? '★' : '◇'}</button>
        <div class="ih-stage-img-wrap">
          <img src="${esc(imgSrc)}" alt="${esc(icon.name)}" data-ih-img="1" />
          <span class="ih-img-fallback" data-ih-fallback="1" hidden>${esc(formatMonogram(icon.name, icon.slug))}</span>
        </div>
      </div>

      <div class="ih-bg-seg" role="group" aria-label="预览背景">
        <button type="button" class="ih-bg-seg-btn ${stageBg === 'light' ? 'active' : ''}" data-stage-bg="light">浅色</button>
        <button type="button" class="ih-bg-seg-btn ${stageBg === 'checker' ? 'active' : ''}" data-stage-bg="checker">透明棋盘</button>
        <button type="button" class="ih-bg-seg-btn ${stageBg === 'dark' ? 'active' : ''}" data-stage-bg="dark">深色</button>
      </div>

      <div class="ih-detail-head">
        <div class="ih-detail-name-row">
          <div class="ih-detail-name" title="${esc(icon.name)}">${esc(icon.name)}</div>
          <span class="badge ${icon.builtin ? 'badge-neutral' : 'badge-indigo'}">${esc(sourceText)}</span>
        </div>
        <div class="ih-detail-slug">/i/${esc(icon.slug)}</div>
        <div class="ih-detail-meta">
          <span>${esc(icon.mimeType || 'image/png')}</span>
          <span>·</span>
          <span>${esc(fmtBytes(icon.sizeBytes))}</span>
          <span>·</span>
          <span>${esc(icon.category)}</span>
        </div>
        ${
          refCount > 0
            ? `<div style="margin-top:4px;font-size:11.5px;color:var(--ok-text);background:var(--ok-dim);border:1px solid var(--ok-border);border-radius:10px;padding:6px 9px;">
                已绑定 ${refCount} 个 Homepage 服务：${esc(icon.referencedBy.map((r) => r.name).join('、'))}
              </div>`
            : ''
        }
      </div>

      <div class="ih-insp-block">
        <div class="ih-insp-label">
          <span>网络地址</span>
        </div>
        <div class="ih-copy-row">
          <input type="text" class="ih-readonly-input" id="ihFullUrlInput" readonly value="${esc(fullUrl)}" aria-label="图标网络地址" />
          <button type="button" class="btn btn-tonal btn-sm" id="ihCopyUrlBtn">复制</button>
        </div>
      </div>

      <div class="ih-insp-block">
        <div class="ih-insp-label">
          <span>HOMEPAGE 配置</span>
        </div>
        <div class="ih-code-box" id="ihHpSnippet">${esc(hpSnippet)}</div>
        <div class="ih-hp-actions">
          <button type="button" class="btn btn-tonal btn-sm" id="ihCopyCfgBtn">复制配置</button>
          <button type="button" class="btn btn-primary btn-sm" id="ihBindPortalBtn">绑定到 Homepage 服务</button>
        </div>
        <div class="ih-bind-panel" id="ihBindPanel" ${bindPanelOpen ? '' : 'hidden'}></div>
      </div>

      <details class="ih-group-editor" id="ihGroupEditor">
        <summary>整理图标</summary>
        <form class="ih-editor-form" id="ihInspectorEditForm">
          <div class="ih-editor-field">
            <label for="ihInspName">名称</label>
            <input class="input" id="ihInspName" required maxlength="60" value="${esc(icon.name)}" />
          </div>
          <div class="ih-editor-field">
            <label for="ihInspCategory">分类</label>
            <input class="input" id="ihInspCategory" maxlength="32" list="ihInspCatDatalist" value="${esc(icon.category)}" />
            <datalist id="ihInspCatDatalist">
              ${categories.map((c) => `<option value="${esc(c)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="ih-editor-field">
            <label for="ihInspSlug">标识 (slug)</label>
            <input class="input mono" id="ihInspSlug" maxlength="64" value="${esc(icon.slug)}" ${icon.builtin ? 'disabled' : ''} />
            <span class="ih-editor-hint">${icon.builtin ? '内置图标标识不可更改，支持改名/分类/替换图' : '修改标识将自动同步 Homepage 服务引用'}</span>
          </div>

          <div class="ih-editor-actions">
            <input type="file" id="ihInspReplaceFile" accept="image/png,image/svg+xml,image/webp,image/jpeg,image/gif,image/x-icon,.svg,.png,.webp,.ico,.jpg,.jpeg,.gif" hidden />
            <button type="button" class="btn btn-tonal btn-sm" id="ihInspReplaceBtn">替换图片文件</button>
            <button type="submit" class="btn btn-primary btn-sm" id="ihInspSaveBtn" style="margin-left:auto;">保存信息</button>
          </div>
          <div class="ih-editor-hint" id="ihInspReplaceHint">${
            inspectorReplaceDraft
              ? `待替换文件：${esc(inspectorReplaceDraft.fileName)}`
              : '支持 PNG / SVG / WebP / JPG / GIF / ICO (≤ 1.5 MB)'
          }</div>

          ${
            !icon.builtin || icon.overridden
              ? `
            <div class="ih-editor-danger-wrap">
              <button type="button" class="btn btn-danger btn-sm" id="ihInspDeleteBtn">
                ${icon.builtin ? '恢复默认内置图标' : '删除自定义图标'}
              </button>
            </div>
          `
              : ''
          }
        </form>
      </details>
    `;

    attachImgFallbacks(panel);

    panel.querySelector('#ihInspectorClose')?.addEventListener('click', closeInspector);

    panel.querySelector('#ihStageFavBtn')?.addEventListener('click', () => {
      const next = toggleFavorite(icon.slug);
      toast(next ? `已收藏「${icon.name}」` : `已取消收藏「${icon.name}」`, 'info');
    });

    panel.querySelectorAll('[data-stage-bg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        stageBg = btn.getAttribute('data-stage-bg') || 'checker';
        saveStringPref(LS_STAGE_BG, stageBg);
        const stage = panel.querySelector('#ihPreviewStage');
        if (stage) {
          stage.classList.remove('stage-light', 'stage-dark', 'stage-checker');
          stage.classList.add(
            stageBg === 'light' ? 'stage-light' : stageBg === 'dark' ? 'stage-dark' : 'stage-checker'
          );
        }
        panel.querySelectorAll('[data-stage-bg]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-stage-bg') === stageBg);
        });
      });
    });

    panel.querySelector('#ihFullUrlInput')?.addEventListener('focus', (e) => e.target.select());

    panel.querySelector('#ihCopyUrlBtn')?.addEventListener('click', async () => {
      await copyText(fullUrl, `已复制直链：${icon.url}`);
      recordRecent(icon.slug);
    });

    panel.querySelector('#ihCopyCfgBtn')?.addEventListener('click', async () => {
      await copyText(hpSnippet, '已复制 Homepage 配置行');
      recordRecent(icon.slug);
    });

    panel.querySelector('#ihBindPortalBtn')?.addEventListener('click', async () => {
      const bindEl = panel.querySelector('#ihBindPanel');
      if (!bindEl) return;
      bindPanelOpen = !bindPanelOpen;
      bindEl.hidden = !bindPanelOpen;
      if (!bindPanelOpen) return;

      bindEl.innerHTML = `<div class="muted" style="font-size:12px;text-align:center;padding:10px;">正在读取 Homepage 与 Web 代理服务列表…</div>`;
      try {
        const [portalRes, gwRes] = await Promise.allSettled([
          apiGet('/api/portal'),
          apiGet('/api/gateway/routes'),
        ]);
        if (destroyed || selectedSlug !== icon.slug) return;
        const portal = portalRes.status === 'fulfilled' ? portalRes.value : { revision: 0, groups: [], services: [] };
        const services = Array.isArray(portal?.services) ? portal.services : [];
        const gwRoutes = gwRes.status === 'fulfilled' && Array.isArray(gwRes.value?.routes) ? gwRes.value.routes : [];
        const gwByHost = new Map(gwRoutes.map((r) => [normalizeDomainHost(r.domain), r]).filter(([h]) => Boolean(h)));

        const seenHosts = new Set(services.map((s) => normalizeDomainHost(s.href)).filter(Boolean));
        const standaloneGw = gwRoutes.filter((r) => {
          const h = normalizeDomainHost(r.domain);
          return h && !seenHosts.has(h);
        });

        if (!services.length && !standaloneGw.length) {
          bindEl.innerHTML = `<div class="muted" style="font-size:12px;text-align:center;padding:10px;">Homepage 与 Web 代理暂无可绑定服务</div>`;
          return;
        }
        bindEl.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span style="font-size:11.5px;font-weight:650;color:var(--text-secondary);">选择目标服务立即应用（同步反代图标）</span>
            <button type="button" class="btn btn-ghost btn-sm" id="ihBindCloseBtn" style="height:22px;padding:0 6px;font-size:11px;">收起</button>
          </div>
          <div class="ih-bind-list">
            ${services
              .map((s) => {
                const isBound = s.icon === icon.url || s.icon === `/i/${icon.slug}` || (icon.legacyUrl && s.icon === icon.legacyUrl);
                return `
                  <button type="button" class="ih-bind-item" data-bind-svc="${esc(s.id)}">
                    <div class="ih-bind-item-main">
                      <span class="ih-bind-thumb">
                        ${
                          s.icon
                            ? `<img src="${esc(s.icon)}" alt="" data-ih-img="1" /><span class="ih-img-fallback" data-ih-fallback="1" hidden>${esc(formatMonogram(s.name, s.id))}</span>`
                            : `<span class="ih-img-fallback">${esc(formatMonogram(s.name, s.id))}</span>`
                        }
                      </span>
                      <div style="min-width:0;">
                        <div class="ih-bind-name">${esc(s.name)}</div>
                        <div class="ih-bind-href">${esc(s.href || '')}</div>
                      </div>
                    </div>
                    <span class="badge ${isBound ? 'badge-ok' : 'badge-info'}">${isBound ? '已绑定' : '应用'}</span>
                  </button>
                `;
              })
              .join('')}
            ${standaloneGw
              .map((rt) => {
                const h = normalizeDomainHost(rt.domain);
                const isBound = rt.icon === icon.url || rt.icon === `/i/${icon.slug}` || (icon.legacyUrl && rt.icon === icon.legacyUrl);
                return `
                  <button type="button" class="ih-bind-item" data-bind-gw="${esc(h)}">
                    <div class="ih-bind-item-main">
                      <span class="ih-bind-thumb">
                        ${
                          rt.icon
                            ? `<img src="${esc(rt.icon)}" alt="" data-ih-img="1" /><span class="ih-img-fallback" data-ih-fallback="1" hidden>${esc(formatMonogram(rt.serviceName || h, h))}</span>`
                            : `<span class="ih-img-fallback">${esc(formatMonogram(rt.serviceName || h, h))}</span>`
                        }
                      </span>
                      <div style="min-width:0;">
                        <div class="ih-bind-name">${esc(rt.serviceName || h)} <span class="muted" style="font-size:10px;">(Web 代理)</span></div>
                        <div class="ih-bind-href">${esc(h)}</div>
                      </div>
                    </div>
                    <span class="badge ${isBound ? 'badge-ok' : 'badge-info'}">${isBound ? '已绑定' : '应用'}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
        `;
        attachImgFallbacks(bindEl);
        bindEl.querySelector('#ihBindCloseBtn')?.addEventListener('click', () => {
          bindPanelOpen = false;
          bindEl.hidden = true;
        });
        bindEl.querySelectorAll('[data-bind-svc]').forEach((svcBtn) => {
          svcBtn.addEventListener('click', async () => {
            const sid = svcBtn.getAttribute('data-bind-svc');
            const target = services.find((s) => s.id === sid);
            const nextServices = services.map((s) => (s.id === sid ? { ...s, icon: icon.url } : s));
            svcBtn.disabled = true;
            try {
              await apiPut('/api/portal', {
                revision: portal.revision,
                groups: portal.groups,
                services: nextServices,
              });
              const targetHost = normalizeDomainHost(target?.href);
              let syncedGw = false;
              if (targetHost && gwByHost.has(targetHost)) {
                try {
                  await syncGatewayRouteFields(
                    targetHost,
                    { icon: icon.url, onlyIfExists: true },
                    gwByHost.get(targetHost)
                  );
                  syncedGw = true;
                } catch {
                  // non-blocking
                }
              }
              recordRecent(icon.slug);
              toast(
                `已将「${icon.name}」绑定到「${target?.name || sid}」${syncedGw ? '（已同步 Web 代理）' : ''}`,
                'ok'
              );
              bindPanelOpen = false;
              await loadIcons({ preserveSelection: true });
            } catch (err) {
              svcBtn.disabled = false;
              toast(err?.message || '绑定失败', 'danger');
            }
          });
        });
        bindEl.querySelectorAll('[data-bind-gw]').forEach((gwBtn) => {
          gwBtn.addEventListener('click', async () => {
            const domain = gwBtn.getAttribute('data-bind-gw') || '';
            const rt = gwByHost.get(domain);
            if (!domain || !rt) return;
            gwBtn.disabled = true;
            try {
              await syncGatewayRouteFields(domain, { icon: icon.url, onlyIfExists: true }, rt);
              recordRecent(icon.slug);
              toast(`已将「${icon.name}」绑定到 Web 代理站点「${rt.serviceName || domain}」`, 'ok');
              bindPanelOpen = false;
              await loadIcons({ preserveSelection: true });
            } catch (err) {
              gwBtn.disabled = false;
              toast(err?.message || '绑定失败', 'danger');
            }
          });
        });
      } catch (err) {
        bindEl.innerHTML = `<div class="muted" style="font-size:12px;color:var(--danger-text);padding:8px;">加载失败：${esc(err?.message || '')}</div>`;
      }
    });

    const replaceInput = panel.querySelector('#ihInspReplaceFile');
    panel.querySelector('#ihInspReplaceBtn')?.addEventListener('click', () => replaceInput?.click());
    replaceInput?.addEventListener('change', async () => {
      const file = replaceInput.files?.[0];
      if (!file) return;
      if (file.size > MAX_ICON_BYTES) {
        toast('图标文件超过 1.5 MB 上限', 'warn');
        return;
      }
      try {
        const b64 = await readFileAsDataUrl(file);
        inspectorReplaceDraft = { base64: b64, mimeType: file.type || '', fileName: file.name };
        const stageWrap = panel.querySelector('.ih-stage-img-wrap');
        if (stageWrap) {
          stageWrap.innerHTML = `<img src="${esc(b64)}" alt="${esc(icon.name)}" data-ih-img="1" /><span class="ih-img-fallback" data-ih-fallback="1" hidden>${esc(formatMonogram(icon.name, icon.slug))}</span>`;
          attachImgFallbacks(stageWrap);
        }
        const hint = panel.querySelector('#ihInspReplaceHint');
        if (hint) hint.textContent = `待替换文件：${file.name} (${fmtBytes(file.size)})`;
      } catch (err) {
        toast(err?.message || '文件读取失败', 'danger');
      }
    });

    panel.querySelector('#ihInspectorEditForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = panel.querySelector('#ihInspSaveBtn');
      const nextName = panel.querySelector('#ihInspName').value.trim();
      const nextCat = panel.querySelector('#ihInspCategory').value.trim() || '自定义图标';
      if (!nextName) {
        toast('图标名称不能为空', 'warn');
        return;
      }
      const payload = {
        name: nextName,
        category: nextCat,
        updatePortalRefs: true,
      };
      if (!icon.builtin) {
        const nextSlugVal = panel.querySelector('#ihInspSlug').value.trim();
        if (nextSlugVal && nextSlugVal !== icon.slug) {
          payload.newSlug = nextSlugVal;
        }
      }
      if (inspectorReplaceDraft) {
        payload.dataBase64 = inspectorReplaceDraft.base64;
        payload.mimeType = inspectorReplaceDraft.mimeType;
      }

      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
      }
      try {
        const updated = await apiPut(`/api/iconhub/icons/${encodeURIComponent(icon.slug)}`, payload);
        if (updated.slug && updated.slug !== icon.slug) {
          if (favorites.has(icon.slug)) {
            favorites.delete(icon.slug);
            favorites.add(updated.slug);
            saveFavorites(favorites);
          }
          recentList = recentList.map((r) => (r.slug === icon.slug ? { ...r, slug: updated.slug } : r));
          saveRecent(recentList);
          selectedSlug = updated.slug;
        }
        inspectorReplaceDraft = null;
        cacheEpoch = Date.now();
        toast(
          updated.portalUpdated
            ? `已保存图标，并同步 ${updated.portalUpdated} 项 Homepage 引用`
            : '已保存图标信息',
          'ok'
        );
        await loadIcons({ preserveSelection: true });
      } catch (err) {
        toast(err?.message || '保存失败', 'danger');
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = '保存信息';
        }
      }
    });

    panel.querySelector('#ihInspDeleteBtn')?.addEventListener('click', async () => {
      const isReset = Boolean(icon.builtin && icon.overridden);
      const yes = await confirmAction({
        title: isReset ? '恢复默认内置图标' : '删除自定义图标',
        message: isReset
          ? `确定移除对「${icon.name}」的自定义覆盖并恢复为内置默认图标吗？`
          : `确定永久删除自定义图标「${icon.name}」（/i/${icon.slug}）吗？`,
        confirmLabel: isReset ? '确认恢复' : '确认删除',
        danger: true,
      });
      if (!yes) return;
      try {
        await apiDelete(`/api/iconhub/icons/${encodeURIComponent(icon.slug)}`);
        if (!isReset) {
          favorites.delete(icon.slug);
          saveFavorites(favorites);
          bulkSelected.delete(icon.slug);
          selectedSlug = null;
        }
        cacheEpoch = Date.now();
        toast(isReset ? '已恢复默认内置图标' : `已删除图标「${icon.name}」`, 'ok');
        await loadIcons({ preserveSelection: isReset });
      } catch (err) {
        toast(err?.message || '删除失败', 'danger');
      }
    });
  }

  function syncBulkBar(visibleList) {
    const bulkBar = hostEl.querySelector('#ihBulkBar');
    if (!bulkBar) return;
    bulkBar.hidden = !bulkMode;
    if (!bulkMode) return;

    const visibleSlugs = visibleList.map((i) => i.slug);
    const checkedVisibleCount = visibleSlugs.filter((s) => bulkSelected.has(s)).length;

    const selectAllCb = bulkBar.querySelector('#ihBulkSelectAll');
    if (selectAllCb) {
      selectAllCb.checked = visibleSlugs.length > 0 && checkedVisibleCount === visibleSlugs.length;
      selectAllCb.indeterminate = checkedVisibleCount > 0 && checkedVisibleCount < visibleSlugs.length;
    }

    const countEl = bulkBar.querySelector('#ihBulkSelectedCount');
    if (countEl) {
      countEl.textContent = `已选 ${bulkSelected.size} 项`;
    }

    const customSelected = Array.from(bulkSelected)
      .map((s) => findIconBySlug(s))
      .filter((ic) => ic && !ic.builtin);

    const catBtn = bulkBar.querySelector('#ihBulkApplyCatBtn');
    const delBtn = bulkBar.querySelector('#ihBulkDeleteBtn');
    if (catBtn) catBtn.disabled = customSelected.length === 0;
    if (delBtn) delBtn.disabled = customSelected.length === 0;
  }

  function updateSourceTabCounts() {
    const scoped = getScopedIcons();
    const builtinCount = scoped.filter((i) => i.builtin).length;
    const customCount = scoped.filter((i) => !i.builtin).length;

    const allC = hostEl.querySelector('[data-src-count="all"]');
    const bC = hostEl.querySelector('[data-src-count="builtin"]');
    const cC = hostEl.querySelector('[data-src-count="custom"]');
    if (allC) allC.textContent = String(scoped.length);
    if (bC) bC.textContent = String(builtinCount);
    if (cC) cC.textContent = String(customCount);
  }

  function scrollGridToTop() {
    const anchor = hostEl.querySelector('.ih-meta-row') || hostEl.querySelector('#ihGridHost');
    if (anchor && typeof anchor.scrollIntoView === 'function') {
      anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function renderPaginationBar(pageState) {
    const pagerHost = hostEl.querySelector('#ihPaginationHost');
    if (!pagerHost) return;
    if (!pageState || pageState.total <= 0) {
      pagerHost.innerHTML = '';
      pagerHost.hidden = true;
      return;
    }
    pagerHost.hidden = false;
    pagerHost.innerHTML = renderIconPaginationHtml(pageState);

    const goToPage = (targetPage) => {
      const clamped = Math.max(1, Math.min(pageState.pages, Math.floor(Number(targetPage)) || 1));
      if (clamped === currentPage) return;
      currentPage = clamped;
      renderResultsAndGrid();
      scrollGridToTop();
    };

    pagerHost.querySelectorAll('[data-ih-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const target = Number(btn.getAttribute('data-ih-page'));
        if (Number.isFinite(target)) goToPage(target);
      });
    });

    pagerHost.querySelectorAll('[data-ih-page-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSize = Number(btn.getAttribute('data-ih-page-size'));
        if (!ICONHUB_PAGE_SIZES.includes(nextSize) || nextSize === pageSize) return;
        pageSize = nextSize;
        currentPage = 1;
        saveStringPref(LS_PAGE_SIZE, String(pageSize));
        renderResultsAndGrid();
        scrollGridToTop();
      });
    });

    pagerHost.querySelector('#ihPageJumpForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = pagerHost.querySelector('#ihPageJumpInput');
      const target = Number(input?.value);
      if (Number.isFinite(target)) goToPage(target);
    });
  }

  function renderResultsAndGrid() {
    const gridEl = hostEl.querySelector('#ihGridHost');
    if (!gridEl) return;

    updateSourceTabCounts();
    const list = getFilteredSortedIcons();
    const pageState = computeIconPageInfo(list.length, currentPage, pageSize);
    currentPage = pageState.page;
    const pageItems = list.slice(pageState.offset, pageState.offset + pageState.size);

    const countEl = hostEl.querySelector('#ihResultCount');
    if (countEl) {
      const hasExtraFilter = sourceFilter !== 'all' || formatFilter !== 'all' || Boolean(searchQuery.trim());
      countEl.innerHTML = `共 <strong>${list.length}</strong> 个图标${
        list.length > 0 ? ` · 第 <strong>${pageState.page}/${pageState.pages}</strong> 页` : ''
      }${
        hasExtraFilter ? `<span class="badge badge-info" style="font-size:10.5px;padding:1px 7px;">已筛选</span>` : ''
      }`;
    }

    const clearSearchBtn = hostEl.querySelector('#ihSearchClearBtn');
    if (clearSearchBtn) clearSearchBtn.hidden = !searchQuery;

    const filterDot = hostEl.querySelector('#ihFilterActiveDot');
    if (filterDot) filterDot.hidden = formatFilter === 'all';

    gridEl.classList.toggle('is-compact', density === 'compact');
    gridEl.classList.toggle('is-bulk', bulkMode);

    if (!list.length) {
      gridEl.innerHTML = `
        <div class="ih-empty-card">
          <div class="empty-state">
            <div class="empty-state-title">${
              activeScope === 'favorites'
                ? '还没有收藏的图标'
                : activeScope === 'recent'
                  ? '暂无最近使用记录'
                  : '未找到匹配的图标'
            }</div>
            <div class="empty-state-desc">${
              activeScope === 'favorites'
                ? '点击图标卡片右上角的 ◇ 即可将常用图标加入收藏'
                : activeScope === 'recent'
                  ? '点击查看、复制直链或绑定服务后会自动出现在这里'
                  : '尝试调整关键词或筛选条件，或点击右上角「+ 添加图标」入库新图标'
            }</div>
            ${
              searchQuery || formatFilter !== 'all' || sourceFilter !== 'all'
                ? `<div style="margin-top:12px;"><button type="button" class="btn btn-tonal btn-sm" id="ihEmptyResetBtn">清除筛选条件</button></div>`
                : ''
            }
          </div>
        </div>
      `;
      gridEl.querySelector('#ihEmptyResetBtn')?.addEventListener('click', clearAllFilters);
      renderPaginationBar(pageState);
      syncBulkBar([]);
      return;
    }

    gridEl.innerHTML = pageItems
      .map((ic) => {
        const isSelected = selectedSlug === ic.slug;
        const isFav = favorites.has(ic.slug);
        const isChecked = bulkSelected.has(ic.slug);
        const extUpper = normalizeExt(ic).toUpperCase();
        const refCount = ic.referencedBy?.length || 0;

        return `
          <article
            class="ih-card ${isSelected ? 'is-selected' : ''} ${bulkMode && isChecked ? 'is-bulk-checked' : ''}"
            data-slug="${esc(ic.slug)}"
            tabindex="0"
            role="button"
            aria-pressed="${isSelected ? 'true' : 'false'}"
          >
            <label class="ih-card-check" title="勾选此图标">
              <input type="checkbox" data-bulk-cb="${esc(ic.slug)}" ${isChecked ? 'checked' : ''} aria-label="选择 ${esc(ic.name)}" />
            </label>
            <button
              type="button"
              class="ih-card-fav ${isFav ? 'is-fav' : ''}"
              data-fav-slug="${esc(ic.slug)}"
              aria-label="${isFav ? '取消收藏' : '加入收藏'}"
              title="${isFav ? '取消收藏' : '加入收藏'}"
            >${isFav ? '★' : '◇'}</button>
            <div class="ih-card-thumb">
              <img src="${esc(iconImgSrc(ic))}" alt="${esc(ic.name)}" loading="lazy" data-ih-img="1" />
              <span class="ih-img-fallback" data-ih-fallback="1" hidden>${esc(formatMonogram(ic.name, ic.slug))}</span>
            </div>
            <div class="ih-card-name" title="${esc(ic.name)}">${esc(ic.name)}</div>
            <div class="ih-card-slug" title="/i/${esc(ic.slug)}">/i/${esc(ic.slug)}</div>
            <div class="ih-card-badges">
              <span class="ih-mini-tag">${esc(extUpper)}</span>
              ${
                refCount > 0
                  ? `<span class="ih-mini-tag tone-ref">已绑 ${refCount}</span>`
                  : !ic.builtin
                    ? `<span class="ih-mini-tag tone-custom">自定义</span>`
                    : ''
              }
            </div>
          </article>
        `;
      })
      .join('');

    attachImgFallbacks(gridEl);

    // Card favorite button
    gridEl.querySelectorAll('.ih-card-fav').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const slug = btn.getAttribute('data-fav-slug');
        const ic = findIconBySlug(slug);
        const next = toggleFavorite(slug);
        if (ic) toast(next ? `已收藏「${ic.name}」` : `已取消收藏「${ic.name}」`, 'info');
      });
    });

    // Bulk checkbox clicks
    gridEl.querySelectorAll('.ih-card-check').forEach((lbl) => {
      lbl.addEventListener('click', (e) => e.stopPropagation());
    });
    gridEl.querySelectorAll('[data-bulk-cb]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const slug = cb.getAttribute('data-bulk-cb');
        if (cb.checked) bulkSelected.add(slug);
        else bulkSelected.delete(slug);
        const card = cb.closest('.ih-card');
        if (card) card.classList.toggle('is-bulk-checked', cb.checked);
        syncBulkBar(pageItems);
      });
    });

    // Card click / Enter / Space
    gridEl.querySelectorAll('.ih-card').forEach((card) => {
      const activate = () => {
        const slug = card.getAttribute('data-slug');
        if (!slug) return;
        if (bulkMode) {
          const cb = card.querySelector('[data-bulk-cb]');
          if (bulkSelected.has(slug)) bulkSelected.delete(slug);
          else bulkSelected.add(slug);
          const checked = bulkSelected.has(slug);
          if (cb) cb.checked = checked;
          card.classList.toggle('is-bulk-checked', checked);
          syncBulkBar(pageItems);
        } else {
          openInspectorFor(slug, { record: true });
        }
      };

      card.addEventListener('click', activate);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });

    renderPaginationBar(pageState);
    syncBulkBar(pageItems);
  }

  function clearAllFilters() {
    sourceFilter = 'all';
    formatFilter = 'all';
    searchQuery = '';
    currentPage = 1;
    const searchInput = hostEl.querySelector('#ihSearchInput');
    if (searchInput) searchInput.value = '';
    hostEl.querySelectorAll('.ih-source-tab').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-source') === 'all');
    });
    hostEl.querySelectorAll('.ih-fmt-pill').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-format') === 'all');
    });
    renderResultsAndGrid();
  }

  /* ==========================================================================
   * 4-Method "添加图标" Modal
   * ========================================================================== */
  function openAddIconModal() {
    if (typeof activeModalCleanup === 'function') {
      activeModalCleanup();
      activeModalCleanup = null;
    }

    let method = 'search'; // 'search' | 'upload' | 'url' | 'paste'
    let pubFormat = 'svg'; // 'svg' | 'png'
    let pubQuery = '';
    let selectedPublic = null; // { slug, name, category, sourceUrl }
    let uploadQueue = []; // [{ id, file, name, slug, size, mimeType, dataBase64 }]
    let pasteImage = null; // { dataBase64, mimeType, size }
    let manualSlugEdited = false;
    let manualNameEdited = false;
    let queueSeq = 0;

    const categories = getCategoriesList();
    const existingSlugSet = new Set((data.icons || []).map((i) => i.slug.toLowerCase()));

    openModal({
      title: '添加图标',
      width: 680,
      contentHtml: `
        <form class="ih-add-modal" id="ihAddModalForm">
          <div class="ih-method-tabs" role="tablist" aria-label="添加图标方式">
            <button type="button" class="ih-method-tab active" role="tab" aria-selected="true" data-add-tab="search">搜索公共库</button>
            <button type="button" class="ih-method-tab" role="tab" aria-selected="false" data-add-tab="upload">上传文件</button>
            <button type="button" class="ih-method-tab" role="tab" aria-selected="false" data-add-tab="url">从网址获取</button>
            <button type="button" class="ih-method-tab" role="tab" aria-selected="false" data-add-tab="paste">粘贴图片</button>
          </div>

          <!-- Method 1: Search Public Library -->
          <div class="ih-method-pane" data-add-pane="search">
            <div class="ih-pub-bar">
              <input
                type="text"
                class="input"
                id="ihPubSearchInput"
                placeholder="搜索常用自托管应用（如 Docker、Grafana、Immich）或输入任意 Dashboard Icons slug…"
                autocomplete="off"
              />
              <div class="ih-pub-fmt-seg" role="group" aria-label="公共库图标格式">
                <button type="button" class="ih-pub-fmt-btn active" data-pub-fmt="svg">SVG</button>
                <button type="button" class="ih-pub-fmt-btn" data-pub-fmt="png">PNG</button>
              </div>
            </div>
            <div class="ih-catalog-grid" id="ihCatalogGrid"></div>
            <div class="ih-pub-selected-bar" id="ihPubSelectedBar" hidden>
              <span style="flex-shrink:0;font-weight:650;">已选源地址</span>
              <code id="ihPubSelectedUrl"></code>
            </div>
          </div>

          <!-- Method 2: Upload Multiple Files -->
          <div class="ih-method-pane" data-add-pane="upload" hidden>
            <div class="ih-dropzone" id="ihModalDropzone">
              <input
                type="file"
                id="ihModalFileInput"
                multiple
                accept="image/png,image/svg+xml,image/webp,image/jpeg,image/gif,image/x-icon,.svg,.png,.webp,.ico,.jpg,.jpeg,.gif"
                hidden
              />
              <div class="ih-dropzone-title">点击选择或拖拽一个或多个图标文件到此区域</div>
              <div class="ih-dropzone-sub">支持 PNG / SVG / WebP / JPG / GIF / ICO，单文件上限 1.5 MB（支持批量入库）</div>
            </div>
            <div class="ih-file-queue" id="ihFileQueue" hidden></div>
          </div>

          <!-- Method 3: Fetch from URL -->
          <div class="ih-method-pane" data-add-pane="url" hidden>
            <div class="field">
              <label for="ihModalRemoteUrl">远程图片网址 (http/https) *</label>
              <input
                class="input mono"
                id="ihModalRemoteUrl"
                type="url"
                placeholder="https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/grafana.svg"
              />
            </div>
          </div>

          <!-- Method 4: Paste Clipboard Image -->
          <div class="ih-method-pane" data-add-pane="paste" hidden>
            <div class="ih-paste-zone" id="ihPasteZone" tabindex="0" role="region" aria-label="粘贴图片区域">
              <div id="ihPasteContent" style="display:flex;flex-direction:column;align-items:center;gap:6px;">
                <div class="ih-dropzone-title">点击此处并按 <kbd style="padding:2px 6px;border-radius:5px;border:1px solid var(--border-strong);font-family:var(--font-mono);font-size:11px;">Ctrl / ⌘ + V</kbd> 粘贴剪贴板图片</div>
                <div class="ih-dropzone-sub">支持从浏览器、截图工具或设计稿直接复制图片粘贴入库</div>
              </div>
            </div>
          </div>

          <!-- Shared Property Strip -->
          <div class="ih-prop-strip" id="ihPropStrip">
            <div class="field">
              <label for="ihModalName">图标名称 *</label>
              <input class="input" id="ihModalName" maxlength="60" placeholder="例如：Grafana" />
            </div>
            <div class="field">
              <label for="ihModalSlug">直链标识 (slug) *</label>
              <input class="input mono" id="ihModalSlug" maxlength="64" placeholder="例如：grafana" />
              <span class="field-hint">访问路径：<code id="ihModalSlugPreview">/i/…</code></span>
            </div>
            <div class="field">
              <label for="ihModalCategory">分类</label>
              <input class="input" id="ihModalCategory" maxlength="32" list="ihModalCatList" value="自定义图标" placeholder="自定义图标" />
              <datalist id="ihModalCatList">
                ${categories.map((c) => `<option value="${esc(c)}"></option>`).join('')}
              </datalist>
            </div>
          </div>

          <div class="ih-modal-foot">
            <span class="ih-modal-foot-note" id="ihModalFootNote">从公共库选择图标后自动填充直链属性</span>
            <div class="ih-modal-foot-btns">
              <button type="button" class="btn btn-tonal" id="ihModalCancelBtn">取消</button>
              <button type="submit" class="btn btn-primary" id="ihModalSubmitBtn">入库并生成直链</button>
            </div>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        const nameInput = bodyEl.querySelector('#ihModalName');
        const slugInput = bodyEl.querySelector('#ihModalSlug');
        const catInput = bodyEl.querySelector('#ihModalCategory');
        const slugPreview = bodyEl.querySelector('#ihModalSlugPreview');
        const submitBtn = bodyEl.querySelector('#ihModalSubmitBtn');
        const footNote = bodyEl.querySelector('#ihModalFootNote');
        const pubSearchInput = bodyEl.querySelector('#ihPubSearchInput');
        const catalogGrid = bodyEl.querySelector('#ihCatalogGrid');
        const pubSelectedBar = bodyEl.querySelector('#ihPubSelectedBar');
        const pubSelectedUrl = bodyEl.querySelector('#ihPubSelectedUrl');
        const dropzone = bodyEl.querySelector('#ihModalDropzone');
        const fileInput = bodyEl.querySelector('#ihModalFileInput');
        const queueEl = bodyEl.querySelector('#ihFileQueue');
        const remoteUrlInput = bodyEl.querySelector('#ihModalRemoteUrl');
        const pasteZone = bodyEl.querySelector('#ihPasteZone');
        const pasteContent = bodyEl.querySelector('#ihPasteContent');

        const syncSlugPreview = () => {
          const v = slugInput.value.trim();
          slugPreview.textContent = v ? `/i/${v}` : '/i/…';
        };

        const syncSubmitState = () => {
          const multiUpload = method === 'upload' && uploadQueue.length > 1;
          nameInput.disabled = multiUpload;
          slugInput.disabled = multiUpload;
          if (multiUpload) {
            submitBtn.textContent = `批量入库 (${uploadQueue.length})`;
            footNote.textContent = `已队列 ${uploadQueue.length} 个文件，将统一归入「${catInput.value.trim() || '自定义图标'}」`;
          } else if (method === 'search') {
            submitBtn.textContent = '下载并入库';
            footNote.textContent = selectedPublic
              ? `已选「${selectedPublic.name}」，点击下载并自托管`
              : '点击下方任意图标或输入自定义 Dashboard Icons slug';
          } else if (method === 'url') {
            submitBtn.textContent = '下载并入库';
            footNote.textContent = '支持任意公开 http(s) SVG / PNG / WebP / JPG / ICO 链接';
          } else if (method === 'paste') {
            submitBtn.textContent = '入库并生成直链';
            footNote.textContent = pasteImage
              ? `已捕获剪贴板图片 (${fmtBytes(pasteImage.size)})`
              : '按 Ctrl/⌘ + V 粘贴图片后填写名称与标识';
          } else {
            submitBtn.textContent = '入库并生成直链';
            footNote.textContent = uploadQueue.length === 1
              ? `已选文件：${uploadQueue[0].file.name}`
              : '可一次选择多个图标文件进行批量上传';
          }
        };

        slugInput.addEventListener('input', () => {
          manualSlugEdited = true;
          syncSlugPreview();
        });
        nameInput.addEventListener('input', () => {
          manualNameEdited = true;
        });
        catInput.addEventListener('input', syncSubmitState);

        // Method tab switcher
        bodyEl.querySelectorAll('[data-add-tab]').forEach((tabBtn) => {
          tabBtn.addEventListener('click', () => {
            method = tabBtn.getAttribute('data-add-tab');
            bodyEl.querySelectorAll('[data-add-tab]').forEach((b) => {
              const active = b.getAttribute('data-add-tab') === method;
              b.classList.toggle('active', active);
              b.setAttribute('aria-selected', active ? 'true' : 'false');
            });
            bodyEl.querySelectorAll('[data-add-pane]').forEach((pane) => {
              pane.hidden = pane.getAttribute('data-add-pane') !== method;
            });
            if (method === 'paste') {
              setTimeout(() => pasteZone?.focus(), 30);
            }
            syncSubmitState();
          });
        });

        /* --- Method 1: Search Public Library --- */
        function buildCatalogSourceUrl(iconId, fmt) {
          return `${DASHBOARD_ICONS_BASE}/${fmt}/${encodeURIComponent(iconId)}.${fmt}`;
        }

        function renderCatalog() {
          const q = pubQuery.trim().toLowerCase();
          const matched = PUBLIC_CATALOG.filter((item) => {
            if (!q) return true;
            return (
              item.name.toLowerCase().includes(q) ||
              item.slug.toLowerCase().includes(q) ||
              item.category.toLowerCase().includes(q) ||
              item.kw.toLowerCase().includes(q)
            );
          });

          const customCards = [];
          const cleanSlug = q
            .replace(/[^a-z0-9._-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 50);

          if (cleanSlug && !matched.some((m) => m.slug === cleanSlug || m.iconId === cleanSlug)) {
            customCards.push(
              {
                slug: cleanSlug,
                iconId: cleanSlug,
                name: cleanSlug,
                category: '自定义图标',
                color: '#007AFF',
                fmtOverride: 'svg',
                customLookup: true,
              },
              {
                slug: cleanSlug,
                iconId: cleanSlug,
                name: cleanSlug,
                category: '自定义图标',
                color: '#5856D6',
                fmtOverride: 'png',
                customLookup: true,
              }
            );
          }

          const items = [...matched, ...customCards];

          catalogGrid.innerHTML = items
            .map((item) => {
              const fmt = item.fmtOverride || pubFormat;
              const srcUrl = buildCatalogSourceUrl(item.iconId, fmt);
              const isSelected = selectedPublic?.sourceUrl === srcUrl;
              const localHit = (data.icons || []).find((i) => i.slug.toLowerCase() === item.slug.toLowerCase());
              const subText = item.customLookup
                ? `Dashboard · ${fmt.toUpperCase()}`
                : existingSlugSet.has(item.slug.toLowerCase())
                  ? `${item.slug} · 已存在`
                  : item.slug;

              return `
                <button
                  type="button"
                  class="ih-catalog-card ${isSelected ? 'selected' : ''} ${item.customLookup ? 'is-custom-lookup' : ''}"
                  data-pub-slug="${esc(item.slug)}"
                  data-pub-name="${esc(item.name)}"
                  data-pub-cat="${esc(item.category)}"
                  data-pub-url="${esc(srcUrl)}"
                >
                  <span class="ih-cat-thumb">
                    ${
                      localHit
                        ? `<img src="${esc(iconImgSrc(localHit))}" alt="${esc(item.name)}" loading="lazy" data-ih-img="1" />
                           <span class="ih-cat-monogram" data-ih-fallback="1" style="background:${esc(item.color)};" hidden>${esc(formatMonogram(item.name, item.slug))}</span>`
                        : `<span class="ih-cat-monogram" style="background:${esc(item.color)};">${esc(formatMonogram(item.name, item.slug))}</span>`
                    }
                  </span>
                  <span class="ih-cat-name" title="${esc(item.name)}">${esc(item.name)}</span>
                  <span class="ih-cat-slug" title="${esc(subText)}">${esc(subText)}</span>
                </button>
              `;
            })
            .join('');

          attachImgFallbacks(catalogGrid);

          catalogGrid.querySelectorAll('.ih-catalog-card').forEach((card) => {
            card.addEventListener('click', () => {
              const cSlug = card.getAttribute('data-pub-slug');
              const cName = card.getAttribute('data-pub-name');
              const cCat = card.getAttribute('data-pub-cat') || '自定义图标';
              const cUrl = card.getAttribute('data-pub-url');
              selectedPublic = { slug: cSlug, name: cName, category: cCat, sourceUrl: cUrl };

              // Suggest unique slug if already taken
              let suggested = cSlug;
              if (existingSlugSet.has(suggested.toLowerCase())) {
                suggested = `${cSlug}-custom`;
              }
              nameInput.value = cName;
              slugInput.value = suggested;
              catInput.value = cCat;
              manualSlugEdited = false;
              manualNameEdited = false;
              syncSlugPreview();

              pubSelectedBar.hidden = false;
              pubSelectedUrl.textContent = cUrl;

              catalogGrid.querySelectorAll('.ih-catalog-card').forEach((c) => {
                c.classList.toggle('selected', c.getAttribute('data-pub-url') === cUrl);
              });
              syncSubmitState();
            });
          });
        }

        pubSearchInput?.addEventListener('input', (e) => {
          pubQuery = e.target.value;
          renderCatalog();
        });
        pubSearchInput?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const firstCard = catalogGrid.querySelector('.ih-catalog-card');
            if (firstCard) firstCard.click();
          }
        });

        bodyEl.querySelectorAll('[data-pub-fmt]').forEach((btn) => {
          btn.addEventListener('click', () => {
            pubFormat = btn.getAttribute('data-pub-fmt') || 'svg';
            bodyEl.querySelectorAll('[data-pub-fmt]').forEach((b) => {
              b.classList.toggle('active', b.getAttribute('data-pub-fmt') === pubFormat);
            });
            if (selectedPublic) {
              const nextUrl = buildCatalogSourceUrl(selectedPublic.slug, pubFormat);
              selectedPublic = { ...selectedPublic, sourceUrl: nextUrl };
              pubSelectedUrl.textContent = nextUrl;
            }
            renderCatalog();
          });
        });

        renderCatalog();

        /* --- Method 2: Multi-file Upload Queue --- */
        function renderFileQueue() {
          if (!uploadQueue.length) {
            queueEl.hidden = true;
            queueEl.innerHTML = '';
            syncSubmitState();
            return;
          }
          queueEl.hidden = false;
          queueEl.innerHTML = uploadQueue
            .map(
              (item) => `
              <div class="ih-queue-item" data-qid="${item.id}">
                <span class="ih-queue-thumb">
                  <img src="${esc(item.dataBase64)}" alt="${esc(item.name)}" />
                </span>
                <div class="ih-queue-info">
                  <div class="ih-queue-name" title="${esc(item.file.name)}">${esc(item.file.name)}</div>
                  <div class="ih-queue-meta">${esc(item.mimeType || 'image')} · ${esc(fmtBytes(item.size))}</div>
                </div>
                ${
                  uploadQueue.length > 1
                    ? `<input type="text" class="ih-queue-slug" data-qslug="${item.id}" value="${esc(item.slug)}" maxlength="64" aria-label="图标 slug" title="直链标识 (slug)" />`
                    : ''
                }
                <button type="button" class="ih-queue-remove" data-qremove="${item.id}" aria-label="移除文件" title="移除">×</button>
              </div>
            `
            )
            .join('');

          queueEl.querySelectorAll('[data-qslug]').forEach((inp) => {
            inp.addEventListener('input', () => {
              const id = Number(inp.getAttribute('data-qslug'));
              const found = uploadQueue.find((q) => q.id === id);
              if (found) found.slug = inp.value.trim();
            });
          });

          queueEl.querySelectorAll('[data-qremove]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const id = Number(btn.getAttribute('data-qremove'));
              uploadQueue = uploadQueue.filter((q) => q.id !== id);
              if (uploadQueue.length === 1) {
                slugInput.value = uploadQueue[0].slug;
                nameInput.value = uploadQueue[0].name;
                syncSlugPreview();
              }
              renderFileQueue();
            });
          });

          syncSubmitState();
        }

        async function enqueueFiles(fileList) {
          const files = Array.from(fileList || []);
          if (!files.length) return;
          for (const file of files) {
            if (file.size > MAX_ICON_BYTES) {
              toast(`已跳过「${file.name}」：超过 1.5 MB 上限`, 'warn');
              continue;
            }
            try {
              const b64 = await readFileAsDataUrl(file);
              const baseSlug = suggestSlug(file.name) || `icon-${Date.now().toString(36)}`;
              uploadQueue.push({
                id: ++queueSeq,
                file,
                name: baseSlug,
                slug: baseSlug,
                size: file.size,
                mimeType: file.type || '',
                dataBase64: b64,
              });
            } catch {
              toast(`读取文件「${file.name}」失败`, 'warn');
            }
          }
          if (uploadQueue.length === 1) {
            if (!manualSlugEdited || !slugInput.value.trim()) {
              slugInput.value = uploadQueue[0].slug;
              syncSlugPreview();
            }
            if (!manualNameEdited || !nameInput.value.trim()) {
              nameInput.value = uploadQueue[0].name;
            }
          }
          renderFileQueue();
        }

        dropzone?.addEventListener('click', () => fileInput?.click());
        fileInput?.addEventListener('change', () => {
          enqueueFiles(fileInput.files);
          fileInput.value = '';
        });
        dropzone?.addEventListener('dragover', (e) => {
          e.preventDefault();
          dropzone.classList.add('dragover');
        });
        dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
        dropzone?.addEventListener('drop', (e) => {
          e.preventDefault();
          dropzone.classList.remove('dragover');
          enqueueFiles(e.dataTransfer?.files);
        });

        /* --- Method 3: Fetch from Remote URL --- */
        remoteUrlInput?.addEventListener('input', () => {
          const raw = remoteUrlInput.value.trim();
          const suggested = suggestSlug(raw);
          if (suggested) {
            if (!manualSlugEdited || !slugInput.value.trim()) {
              slugInput.value = suggested;
              syncSlugPreview();
            }
            if (!manualNameEdited || !nameInput.value.trim()) {
              nameInput.value = suggested;
            }
          }
        });

        /* --- Method 4: Paste Image --- */
        function renderPastePreview() {
          if (!pasteImage) {
            pasteZone.classList.remove('has-image');
            pasteContent.innerHTML = `
              <div class="ih-dropzone-title">点击此处并按 <kbd style="padding:2px 6px;border-radius:5px;border:1px solid var(--border-strong);font-family:var(--font-mono);font-size:11px;">Ctrl / ⌘ + V</kbd> 粘贴剪贴板图片</div>
              <div class="ih-dropzone-sub">支持从浏览器、截图工具或设计稿直接复制图片粘贴入库</div>
            `;
            syncSubmitState();
            return;
          }
          pasteZone.classList.add('has-image');
          pasteContent.innerHTML = `
            <div class="ih-paste-preview">
              <img src="${esc(pasteImage.dataBase64)}" alt="已粘贴图片预览" />
            </div>
            <div style="font-size:12.5px;font-weight:650;color:var(--text-primary);">${esc(pasteImage.mimeType)} · ${esc(fmtBytes(pasteImage.size))}</div>
            <button type="button" class="btn btn-ghost btn-sm" id="ihClearPasteBtn">清除并重新粘贴</button>
          `;
          pasteContent.querySelector('#ihClearPasteBtn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            pasteImage = null;
            renderPastePreview();
            pasteZone.focus();
          });
          syncSubmitState();
        }

        const onWindowPaste = async (e) => {
          if (!bodyEl.isConnected || destroyed) {
            cleanupModalListeners();
            return;
          }
          if (method !== 'paste') return;
          const items = Array.from(e.clipboardData?.items || []);
          const imgItem = items.find((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'));
          if (!imgItem) {
            if (document.activeElement === pasteZone) {
              toast('剪贴板中未检测到图片内容', 'warn');
            }
            return;
          }
          e.preventDefault();
          const blob = imgItem.getAsFile();
          if (!blob) return;
          if (blob.size > MAX_ICON_BYTES) {
            toast('剪贴板图片超过 1.5 MB 上限', 'warn');
            return;
          }
          try {
            const b64 = await readFileAsDataUrl(blob);
            pasteImage = {
              dataBase64: b64,
              mimeType: blob.type || 'image/png',
              size: blob.size,
            };
            const stamp = `paste-${Date.now().toString(36).slice(-5)}`;
            if (!slugInput.value.trim()) {
              slugInput.value = stamp;
              syncSlugPreview();
            }
            if (!nameInput.value.trim()) {
              nameInput.value = stamp;
            }
            renderPastePreview();
            toast('已捕获剪贴板图片', 'ok');
          } catch {
            toast('读取剪贴板图片失败', 'danger');
          }
        };

        const cleanupModalListeners = () => {
          window.removeEventListener('paste', onWindowPaste);
          if (activeModalCleanup === cleanupModalListeners) activeModalCleanup = null;
        };

        window.addEventListener('paste', onWindowPaste);
        activeModalCleanup = cleanupModalListeners;

        bodyEl.querySelector('#ihModalCancelBtn')?.addEventListener('click', () => {
          cleanupModalListeners();
          close();
        });

        /* --- Submit Handler --- */
        bodyEl.querySelector('#ihAddModalForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const category = catInput.value.trim() || '自定义图标';

          // Multi-file batch upload
          if (method === 'upload' && uploadQueue.length > 1) {
            submitBtn.disabled = true;
            let okCount = 0;
            let failCount = 0;
            let lastSlug = null;

            for (let i = 0; i < uploadQueue.length; i++) {
              const item = uploadQueue[i];
              submitBtn.textContent = `正在入库 (${i + 1}/${uploadQueue.length})…`;
              try {
                const created = await apiPost('/api/iconhub/icons', {
                  slug: item.slug || suggestSlug(item.file.name),
                  name: item.name || item.slug,
                  category,
                  dataBase64: item.dataBase64,
                  mimeType: item.mimeType,
                });
                okCount++;
                lastSlug = created.slug;
              } catch {
                failCount++;
              }
            }

            cleanupModalListeners();
            close();
            cacheEpoch = Date.now();
            toast(
              failCount > 0
                ? `批量入库完成：成功 ${okCount} 个，失败 ${failCount} 个（可能标识冲突或格式不符）`
                : `已成功批量入库 ${okCount} 个图标`,
              failCount > 0 ? 'warn' : 'ok'
            );
            if (lastSlug) selectedSlug = lastSlug;
            await loadIcons({ preserveSelection: Boolean(lastSlug), locateSelected: Boolean(lastSlug) });
            return;
          }

          // Single icon creation across all 4 methods
          const slug = slugInput.value.trim();
          const name = nameInput.value.trim() || slug;
          if (!slug) {
            toast('请填写直链标识 (slug)', 'warn');
            slugInput.focus();
            return;
          }

          const payload = { slug, name, category };
          if (method === 'search') {
            if (!selectedPublic?.sourceUrl) {
              toast('请先从公共库选择一个图标', 'warn');
              return;
            }
            payload.sourceUrl = selectedPublic.sourceUrl;
          } else if (method === 'upload') {
            if (!uploadQueue.length) {
              toast('请先选择要上传的图标文件', 'warn');
              return;
            }
            payload.dataBase64 = uploadQueue[0].dataBase64;
            payload.mimeType = uploadQueue[0].mimeType;
          } else if (method === 'url') {
            const urlVal = remoteUrlInput.value.trim();
            if (!urlVal) {
              toast('请输入远程图标 URL', 'warn');
              remoteUrlInput.focus();
              return;
            }
            payload.sourceUrl = urlVal;
          } else if (method === 'paste') {
            if (!pasteImage?.dataBase64) {
              toast('请先按 Ctrl/⌘ + V 粘贴剪贴板图片', 'warn');
              pasteZone.focus();
              return;
            }
            payload.dataBase64 = pasteImage.dataBase64;
            payload.mimeType = pasteImage.mimeType;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = '正在处理…';
          try {
            const created = await apiPost('/api/iconhub/icons', payload);
            cleanupModalListeners();
            close();
            cacheEpoch = Date.now();
            recordRecent(created.slug);
            selectedSlug = created.slug;
            toast(`图标「${created.name}」已入库，直链 ${created.url}`, 'ok');
            await loadIcons({ preserveSelection: true, locateSelected: true });
          } catch (err) {
            toast(err?.message || '图标入库失败', 'danger');
            submitBtn.disabled = false;
            syncSubmitState();
          }
        });

        syncSubmitState();
      },
    });
  }

  /* ==========================================================================
   * Full Workbench Shell Render
   * ========================================================================== */
  function renderShell() {
    if (destroyed) return;

    const all = data.icons || [];
    const existingSlugs = new Set(all.map((i) => i.slug));
    const favCount = Array.from(favorites).filter((s) => existingSlugs.has(s)).length;
    const recCount = recentList.filter((r) => existingSlugs.has(r.slug)).length;
    const categories = getCategoriesList();
    const totalBytes = all.reduce((acc, ic) => acc + (Number(ic.sizeBytes) || 0), 0);
    const totalCount = Math.max(1, data.total || all.length);
    const builtinPct = Math.round(((data.builtinCount || 0) / totalCount) * 100);
    const customPct = Math.max(0, 100 - builtinPct);
    const selectedIcon = findIconBySlug(selectedSlug);
    if (!selectedIcon) selectedSlug = null;

    hostEl.innerHTML = `
      <div class="ih-builtin-page">
      <div id="ihBuiltinLinkageSlot"></div>
      <div class="ih-workbench ${selectedIcon ? 'has-inspector' : ''}">
        <!-- Left Sidebar -->
        <aside class="ih-sidebar" aria-label="图标工作区导航">
          <div class="ih-side-section">
            <div class="ih-side-eyebrow">工作区</div>
            <button type="button" class="ih-nav-btn ${activeScope === 'all' ? 'active' : ''}" data-scope="all">
              <span class="ih-nav-glyph" aria-hidden="true">⌘</span>
              <span class="ih-nav-label">全部图标</span>
              <span class="ih-nav-count" data-scope-count="all">${all.length}</span>
            </button>
            <button type="button" class="ih-nav-btn ${activeScope === 'favorites' ? 'active' : ''}" data-scope="favorites">
              <span class="ih-nav-glyph" aria-hidden="true">◇</span>
              <span class="ih-nav-label">收藏</span>
              <span class="ih-nav-count" data-scope-count="favorites">${favCount}</span>
            </button>
            <button type="button" class="ih-nav-btn ${activeScope === 'recent' ? 'active' : ''}" data-scope="recent">
              <span class="ih-nav-glyph" aria-hidden="true">↗</span>
              <span class="ih-nav-label">最近使用</span>
              <span class="ih-nav-count" data-scope-count="recent">${recCount}</span>
            </button>
          </div>

          <div class="ih-side-section">
            <div class="ih-side-eyebrow">分类</div>
            ${categories
              .map((cat, idx) => {
                const scopeKey = `cat:${cat}`;
                const cnt = all.filter((i) => i.category === cat).length;
                const dotColor = dotColorForCategory(cat, idx);
                return `
                  <button type="button" class="ih-nav-btn ${activeScope === scopeKey ? 'active' : ''}" data-scope="${esc(scopeKey)}">
                    <span class="ih-cat-dot" style="background:${esc(dotColor)};color:${esc(dotColor)};" aria-hidden="true"></span>
                    <span class="ih-nav-label" title="${esc(cat)}">${esc(cat)}</span>
                    <span class="ih-nav-count" data-cat-count="${esc(cat)}">${cnt}</span>
                  </button>
                `;
              })
              .join('')}
          </div>

          <div class="ih-storage-card">
            <div class="ih-storage-head">
              <span>存储占用</span>
              <span class="ih-storage-size">${esc(fmtBytes(totalBytes))}</span>
            </div>
            <div class="ih-storage-bar" role="progressbar" aria-valuenow="${builtinPct}" aria-valuemin="0" aria-valuemax="100">
              <div class="ih-storage-bar-builtin" style="width:${builtinPct}%;"></div>
              <div class="ih-storage-bar-custom" style="width:${customPct}%;"></div>
            </div>
            <div class="ih-storage-foot">内置 ${data.builtinCount || 0} · 自托管 ${data.customCount || 0}</div>
          </div>
        </aside>

        <!-- Center Main Library -->
        <section class="ih-main" aria-label="图标库主区域">
          <!-- Mobile Sidebar Collapse Select -->
          <div class="ih-mobile-nav-wrap">
            <select class="ih-mobile-nav" id="ihMobileNav" data-searchable="false" aria-label="切换工作区或分类">
              <optgroup label="工作区">
                <option value="all" ${activeScope === 'all' ? 'selected' : ''}>⌘ 全部图标 (${all.length})</option>
                <option value="favorites" ${activeScope === 'favorites' ? 'selected' : ''}>◇ 收藏 (${favCount})</option>
                <option value="recent" ${activeScope === 'recent' ? 'selected' : ''}>↗ 最近使用 (${recCount})</option>
              </optgroup>
              <optgroup label="分类">
                ${categories
                  .map((cat) => {
                    const scopeKey = `cat:${cat}`;
                    const cnt = all.filter((i) => i.category === cat).length;
                    return `<option value="${esc(scopeKey)}" ${activeScope === scopeKey ? 'selected' : ''}>● ${esc(cat)} (${cnt})</option>`;
                  })
                  .join('')}
              </optgroup>
            </select>
          </div>

          <!-- Top Bar -->
          <div class="ih-topbar">
            <div class="ih-search-wrap">
              <svg class="ih-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
              <input
                type="text"
                class="ih-search-input"
                id="ihSearchInput"
                placeholder="搜索图标、标识或分类…"
                value="${esc(searchQuery)}"
                autocomplete="off"
                aria-label="搜索图标"
              />
              <button type="button" class="ih-search-clear" id="ihSearchClearBtn" aria-label="清空搜索" ${searchQuery ? '' : 'hidden'}>×</button>
              <kbd class="ih-kbd" aria-hidden="true">/</kbd>
            </div>
            <div class="ih-topbar-actions">
              <button
                type="button"
                class="ih-density-btn ${density === 'compact' ? 'active' : ''}"
                id="ihDensityBtn"
                aria-label="切换网格密度"
                title="${density === 'compact' ? '当前：紧凑网格（点击切换舒适网格）' : '当前：舒适网格（点击切换紧凑网格）'}"
              >▦</button>
              <button type="button" class="btn btn-primary btn-sm" id="ihAddIconBtn" style="height:36px;padding:0 14px;">+ 添加图标</button>
            </div>
          </div>

          <!-- Header Status Row -->
          <div class="ih-header-row">
            <div class="ih-header-titles">
              <div class="ih-heading-line">
                <h2 class="ih-heading">图标库</h2>
                <span class="ih-scope-crumb" id="ihScopeCrumb">${esc(getScopeLabel())}</span>
              </div>
            </div>
            <div class="ih-header-stats">
              <span class="ih-stat-item">图标总数 <strong>${data.total || 0}</strong></span>
              <span class="ih-stat-sep" aria-hidden="true"></span>
              <span class="ih-stat-item">自定义入库 <strong>${data.customCount || 0}</strong></span>
            </div>
          </div>

          <!-- Source Tabs + Filter Toggle -->
          <div class="ih-toolbar">
            <div class="ih-source-tabs" role="tablist" aria-label="图标来源筛选">
              <button type="button" class="ih-source-tab ${sourceFilter === 'all' ? 'active' : ''}" data-source="all">
                <span>全部来源</span>
                <span class="ih-tab-count" data-src-count="all">${all.length}</span>
              </button>
              <button type="button" class="ih-source-tab ${sourceFilter === 'builtin' ? 'active' : ''}" data-source="builtin">
                <span>内置图标</span>
                <span class="ih-tab-count" data-src-count="builtin">${data.builtinCount || 0}</span>
              </button>
              <button type="button" class="ih-source-tab ${sourceFilter === 'custom' ? 'active' : ''}" data-source="custom">
                <span>自定义上传</span>
                <span class="ih-tab-count" data-src-count="custom">${data.customCount || 0}</span>
              </button>
            </div>

            <button
              type="button"
              class="ih-filter-toggle ${filterPanelOpen || formatFilter !== 'all' ? 'active' : ''}"
              id="ihFilterToggleBtn"
              aria-expanded="${filterPanelOpen ? 'true' : 'false'}"
            >
              <span aria-hidden="true">≡</span>
              <span>筛选</span>
              <span class="ih-filter-dot" id="ihFilterActiveDot" ${formatFilter === 'all' ? 'hidden' : ''}></span>
            </button>
          </div>

          <!-- Collapsible Filter Panel -->
          <div class="ih-filter-panel" id="ihFilterPanel" ${filterPanelOpen ? '' : 'hidden'}>
            <div class="ih-filter-group">
              <span class="ih-filter-label">格式</span>
              <div class="ih-fmt-pills" role="group" aria-label="格式筛选">
                ${FORMAT_FILTERS.map(
                  (f) => `
                  <button
                    type="button"
                    class="ih-fmt-pill ${formatFilter === f.id ? 'active' : ''}"
                    data-format="${f.id}"
                  >${f.label}</button>
                `
                ).join('')}
              </div>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="ihClearFilterBtn">清除筛选</button>
          </div>

          <!-- Results Meta Row -->
          <div class="ih-meta-row">
            <div class="ih-result-count" id="ihResultCount">共 <strong>0</strong> 个图标</div>
            <div class="ih-meta-controls">
              <button
                type="button"
                class="ih-bulk-toggle ${bulkMode ? 'active' : ''}"
                id="ihBulkToggleBtn"
                aria-pressed="${bulkMode ? 'true' : 'false'}"
              >${bulkMode ? '完成整理' : '批量整理'}</button>
              <select class="ih-sort-select" id="ihSortSelect" data-searchable="false" aria-label="图标排序方式">
                <option value="updated" ${sortBy === 'updated' ? 'selected' : ''}>最近更新 ↓</option>
                <option value="name" ${sortBy === 'name' ? 'selected' : ''}>名称 A–Z</option>
                <option value="recent" ${sortBy === 'recent' ? 'selected' : ''}>最近使用 ↓</option>
                <option value="size" ${sortBy === 'size' ? 'selected' : ''}>文件大小 ↓</option>
              </select>
            </div>
          </div>

          <!-- Collapsible Bulk Organize Bar -->
          <div class="ih-bulk-bar" id="ihBulkBar" ${bulkMode ? '' : 'hidden'}>
            <div class="ih-bulk-left">
              <label class="ih-bulk-check-label">
                <input type="checkbox" id="ihBulkSelectAll" />
                <span>全选当前页</span>
              </label>
              <span class="ih-bulk-selected-pill" id="ihBulkSelectedCount">已选 ${bulkSelected.size} 项</span>
            </div>
            <div class="ih-bulk-actions">
              <input
                type="text"
                class="ih-bulk-cat-input"
                id="ihBulkCatInput"
                list="ihBulkCatDatalist"
                placeholder="目标分类…"
                value="自定义图标"
                aria-label="目标分类"
              />
              <datalist id="ihBulkCatDatalist">
                ${categories.map((c) => `<option value="${esc(c)}"></option>`).join('')}
              </datalist>
              <button type="button" class="btn btn-tonal btn-sm" id="ihBulkApplyCatBtn">批量改分类</button>
              <button type="button" class="btn btn-danger btn-sm" id="ihBulkDeleteBtn">批量删除</button>
            </div>
          </div>

          <!-- Icon Grid -->
          <div class="ih-grid ${density === 'compact' ? 'is-compact' : ''} ${bulkMode ? 'is-bulk' : ''}" id="ihGridHost"></div>
          <!-- Pagination Bar -->
          <div class="ih-pagination-host" id="ihPaginationHost" hidden></div>
        </section>

        <!-- Responsive Inspector Scrim & Right Inspector -->
        <div class="ih-inspector-scrim" id="ihInspectorScrim"></div>
        <aside class="ih-inspector" id="ihInspector" aria-label="图标详情面板"></aside>
      </div>
      </div>
    `;

    linkageCtrl.mount(hostEl.querySelector('#ihBuiltinLinkageSlot'));

    // Bind sidebar scope buttons
    hostEl.querySelectorAll('.ih-nav-btn[data-scope]').forEach((btn) => {
      btn.addEventListener('click', () => selectScope(btn.getAttribute('data-scope') || 'all'));
    });

    // Bind mobile nav select
    hostEl.querySelector('#ihMobileNav')?.addEventListener('change', (e) => {
      selectScope(e.target.value || 'all');
    });

    // Bind search input
    const searchInput = hostEl.querySelector('#ihSearchInput');
    searchInput?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      currentPage = 1;
      renderResultsAndGrid();
    });
    hostEl.querySelector('#ihSearchClearBtn')?.addEventListener('click', () => {
      searchQuery = '';
      currentPage = 1;
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      renderResultsAndGrid();
    });

    // Bind density toggle
    const densityBtn = hostEl.querySelector('#ihDensityBtn');
    densityBtn?.addEventListener('click', () => {
      density = density === 'compact' ? 'comfortable' : 'compact';
      saveStringPref(LS_DENSITY, density);
      densityBtn.classList.toggle('active', density === 'compact');
      densityBtn.title =
        density === 'compact'
          ? '当前：紧凑网格（点击切换舒适网格）'
          : '当前：舒适网格（点击切换紧凑网格）';
      hostEl.querySelector('#ihGridHost')?.classList.toggle('is-compact', density === 'compact');
    });

    // Bind + 添加图标 button
    hostEl.querySelector('#ihAddIconBtn')?.addEventListener('click', openAddIconModal);

    // Bind source filter tabs
    hostEl.querySelectorAll('.ih-source-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        sourceFilter = tab.getAttribute('data-source') || 'all';
        currentPage = 1;
        hostEl.querySelectorAll('.ih-source-tab').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-source') === sourceFilter);
        });
        renderResultsAndGrid();
      });
    });

    // Bind filter toggle & format pills
    const filterToggleBtn = hostEl.querySelector('#ihFilterToggleBtn');
    const filterPanel = hostEl.querySelector('#ihFilterPanel');
    filterToggleBtn?.addEventListener('click', () => {
      filterPanelOpen = !filterPanelOpen;
      if (filterPanel) filterPanel.hidden = !filterPanelOpen;
      filterToggleBtn.classList.toggle('active', filterPanelOpen || formatFilter !== 'all');
      filterToggleBtn.setAttribute('aria-expanded', filterPanelOpen ? 'true' : 'false');
    });

    hostEl.querySelectorAll('.ih-fmt-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        formatFilter = pill.getAttribute('data-format') || 'all';
        currentPage = 1;
        hostEl.querySelectorAll('.ih-fmt-pill').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-format') === formatFilter);
        });
        if (filterToggleBtn) {
          filterToggleBtn.classList.toggle('active', filterPanelOpen || formatFilter !== 'all');
        }
        renderResultsAndGrid();
      });
    });

    hostEl.querySelector('#ihClearFilterBtn')?.addEventListener('click', clearAllFilters);

    // Bind sort select
    hostEl.querySelector('#ihSortSelect')?.addEventListener('change', (e) => {
      sortBy = e.target.value || 'updated';
      currentPage = 1;
      renderResultsAndGrid();
    });

    // Bind bulk mode toggle
    const bulkToggleBtn = hostEl.querySelector('#ihBulkToggleBtn');
    bulkToggleBtn?.addEventListener('click', () => {
      bulkMode = !bulkMode;
      if (!bulkMode) bulkSelected.clear();
      bulkToggleBtn.classList.toggle('active', bulkMode);
      bulkToggleBtn.setAttribute('aria-pressed', bulkMode ? 'true' : 'false');
      bulkToggleBtn.textContent = bulkMode ? '完成整理' : '批量整理';
      renderResultsAndGrid();
    });

    // Bind bulk select-all (current page)
    hostEl.querySelector('#ihBulkSelectAll')?.addEventListener('change', (e) => {
      const fullList = getFilteredSortedIcons();
      const pageState = computeIconPageInfo(fullList.length, currentPage, pageSize);
      const visible = fullList.slice(pageState.offset, pageState.offset + pageState.size);
      if (e.target.checked) {
        visible.forEach((ic) => bulkSelected.add(ic.slug));
      } else {
        visible.forEach((ic) => bulkSelected.delete(ic.slug));
      }
      renderResultsAndGrid();
    });

    // Bind bulk recategorize (custom icons via PUT /api/iconhub/icons/:slug)
    hostEl.querySelector('#ihBulkApplyCatBtn')?.addEventListener('click', async () => {
      const targetCategory = hostEl.querySelector('#ihBulkCatInput')?.value.trim();
      if (!targetCategory) {
        toast('请输入或选择目标分类', 'warn');
        return;
      }
      const picked = Array.from(bulkSelected)
        .map((s) => findIconBySlug(s))
        .filter(Boolean);
      const customTargets = picked.filter((ic) => !ic.builtin);
      const skippedBuiltin = picked.length - customTargets.length;
      if (!customTargets.length) {
        toast('请选择至少一个自定义图标进行批量改分类', 'warn');
        return;
      }

      const btn = hostEl.querySelector('#ihBulkApplyCatBtn');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '更新中…';
      }
      let ok = 0;
      let fail = 0;
      for (const ic of customTargets) {
        try {
          await apiPut(`/api/iconhub/icons/${encodeURIComponent(ic.slug)}`, {
            name: ic.name,
            category: targetCategory,
            updatePortalRefs: true,
          });
          ok++;
        } catch {
          fail++;
        }
      }
      bulkSelected.clear();
      toast(
        `已将 ${ok} 个自定义图标移动至「${targetCategory}」${
          skippedBuiltin > 0 ? `（跳过 ${skippedBuiltin} 个内置图标）` : ''
        }${fail > 0 ? `，失败 ${fail} 个` : ''}`,
        fail > 0 ? 'warn' : 'ok'
      );
      await loadIcons({ preserveSelection: true });
    });

    // Bind bulk delete (custom icons only, with confirmation)
    hostEl.querySelector('#ihBulkDeleteBtn')?.addEventListener('click', async () => {
      const picked = Array.from(bulkSelected)
        .map((s) => findIconBySlug(s))
        .filter(Boolean);
      const customTargets = picked.filter((ic) => !ic.builtin);
      const skippedBuiltin = picked.length - customTargets.length;
      if (!customTargets.length) {
        toast('内置图标不可批量删除，请勾选自定义图标', 'warn');
        return;
      }

      const yes = await confirmAction({
        title: `批量删除 ${customTargets.length} 个自定义图标`,
        message: `确定永久删除已选中的 ${customTargets.length} 个自定义图标吗？${
          skippedBuiltin > 0 ? `（已自动忽略 ${skippedBuiltin} 个内置图标）` : ''
        }此操作不可撤销。`,
        confirmLabel: '确认批量删除',
        danger: true,
      });
      if (!yes) return;

      let ok = 0;
      let fail = 0;
      for (const ic of customTargets) {
        try {
          await apiDelete(`/api/iconhub/icons/${encodeURIComponent(ic.slug)}`);
          favorites.delete(ic.slug);
          bulkSelected.delete(ic.slug);
          if (selectedSlug === ic.slug) selectedSlug = null;
          ok++;
        } catch {
          fail++;
        }
      }
      saveFavorites(favorites);
      cacheEpoch = Date.now();
      toast(
        fail > 0 ? `批量删除完成：成功 ${ok} 个，失败 ${fail} 个` : `已批量删除 ${ok} 个自定义图标`,
        fail > 0 ? 'warn' : 'ok'
      );
      await loadIcons({ preserveSelection: Boolean(selectedSlug) });
    });

    // Responsive inspector scrim click
    hostEl.querySelector('#ihInspectorScrim')?.addEventListener('click', closeInspector);

    renderResultsAndGrid();
    if (selectedIcon) {
      renderInspectorContent(selectedIcon);
    }
  }

  async function loadIcons({ preserveSelection = false, locateSelected = false, prefetched = null } = {}) {
    const res = prefetched !== null ? prefetched : await apiGet('/api/iconhub/icons');
    if (destroyed) return;
    data = res || { icons: [], categories: [], total: 0, customCount: 0, builtinCount: 0 };
    ctx.store.set({ iconhubSummary: { total: data.total || 0 } });
    if (!preserveSelection) {
      selectedSlug = null;
    } else if (selectedSlug && !findIconBySlug(selectedSlug)) {
      selectedSlug = null;
    }
    if (locateSelected && selectedSlug) {
      const fullList = getFilteredSortedIcons();
      const idx = fullList.findIndex((ic) => ic.slug === selectedSlug);
      if (idx >= 0) {
        currentPage = Math.floor(idx / pageSize) + 1;
      }
    }
    renderShell();
    linkageCtrl.refresh({ prefetchedIcons: data.icons || [] });
  }

  /* ==========================================================================
   * Global Keyboard Shortcuts: `/`, `Escape`, `ArrowLeft` / `ArrowRight`
   * ========================================================================== */
  const onGlobalKeydown = (e) => {
    if (destroyed || hasOpenOverlay()) return;

    // `/` focuses search when not typing in an input
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (isEditableElement(document.activeElement)) return;
      const searchInput = hostEl.querySelector('#ihSearchInput');
      if (searchInput) {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      return;
    }

    // `Escape` closes inspector
    if (e.key === 'Escape' && selectedSlug) {
      if (document.activeElement === hostEl.querySelector('#ihSearchInput') && searchQuery) {
        return;
      }
      e.preventDefault();
      closeInspector();
      return;
    }

    // `ArrowLeft` / `ArrowRight` navigates icons when grid/card focused or inspector open
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (isEditableElement(document.activeElement)) return;
      const gridEl = hostEl.querySelector('#ihGridHost');
      const inGrid = Boolean(gridEl && gridEl.contains(document.activeElement));
      if (!inGrid && !selectedSlug) return;

      const list = getFilteredSortedIcons();
      if (!list.length) return;

      const focusedCardSlug = document.activeElement?.closest?.('.ih-card')?.getAttribute('data-slug');
      const anchorSlug = focusedCardSlug || selectedSlug;
      let idx = list.findIndex((ic) => ic.slug === anchorSlug);
      if (idx === -1) {
        idx = e.key === 'ArrowRight' ? 0 : list.length - 1;
      } else {
        idx = e.key === 'ArrowRight' ? Math.min(list.length - 1, idx + 1) : Math.max(0, idx - 1);
      }

      const nextIcon = list[idx];
      if (!nextIcon) return;
      e.preventDefault();
      const targetPage = Math.floor(idx / pageSize) + 1;
      if (targetPage !== currentPage) {
        currentPage = targetPage;
        renderResultsAndGrid();
      }
      if (!bulkMode) {
        openInspectorFor(nextIcon.slug, { record: false });
      }
      const nextCard = gridEl?.querySelector(`.ih-card[data-slug="${CSS.escape(nextIcon.slug)}"]`);
      if (nextCard) {
        nextCard.focus({ preventScroll: false });
        nextCard.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  };

  window.addEventListener('keydown', onGlobalKeydown);

  await loadIcons({ prefetched: initialRes });

  return () => {
    destroyed = true;
    linkageCtrl.destroy();
    window.removeEventListener('keydown', onGlobalKeydown);
    if (typeof activeModalCleanup === 'function') {
      activeModalCleanup();
      activeModalCleanup = null;
    }
    closeModal(true);
  };
}
