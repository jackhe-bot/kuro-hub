import { paginateElements } from '../pagination.js';
import { routingPanelHtml, mountRoutingPanel } from '../mesh-routing.js';
import { apiGet, apiPost, apiDelete } from '../api.js';
import { store } from '../state.js';
import {
  esc,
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
  bindSegmentedIndicators,
  bindPopoverMenus,
} from '../components.js';
import { renderMeshTopology, animateCountUps, staggerReveal } from '../effects.js';
import { renderQrSvg } from '../qrcode.js';
import { detectSystemOsMeta, renderOsIconSvg } from '../os-icons.js';

const ICONS = {
  search:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7.5"/><line x1="20" y1="20" x2="16.4" y2="16.4"/></svg>',
  more:
    '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="13" height="13"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  edit:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="12" height="12"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" width="13" height="13"><polyline points="20 6 9 17 4 12"/></svg>',
  spinner:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" width="13" height="13" class="mesh-spin"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>',
  grid:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="14" height="14"><rect x="3" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8"/></svg>',
  list:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="14" height="14"><line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
  route:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="16" height="16"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg>',
  key:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="14" height="14"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>',
  mesh:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="14" height="14"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M10.8 7.2L6.2 16.8M13.2 7.2l4.6 9.6M7.5 19h9"/></svg>',
};

const MESH_TAB_KEY = 'homenet.meshActiveTab';
const MESH_SORT_KEY = 'homenet.meshSortMode';
const MESH_VIEW_KEY = 'homenet.meshViewMode';
const VALID_TABS = new Set(['devices', 'topology', 'keys']);
const VALID_SORTS = new Set(['online_first', 'pending_first', 'routes_desc', 'name_asc', 'recent']);

let lastMeshTab = (() => {
  try {
    const saved = sessionStorage.getItem(MESH_TAB_KEY);
    return VALID_TABS.has(saved) ? saved : 'devices';
  } catch {
    return 'devices';
  }
})();

// Module-level retention for the most recently generated plaintext Pre-Auth Key
// until explicitly dismissed by the user or leaving the Mesh view.
let lastGeneratedPreAuthResult = null;

function readSavedSortMode() {
  try {
    const saved = localStorage.getItem(MESH_SORT_KEY);
    return VALID_SORTS.has(saved) ? saved : 'online_first';
  } catch {
    return 'online_first';
  }
}

function readSavedViewMode() {
  try {
    const saved = localStorage.getItem(MESH_VIEW_KEY);
    return saved === 'table' ? 'table' : 'cards';
  } catch {
    return 'cards';
  }
}

function isExitRoute(cidr) {
  return cidr === '0.0.0.0/0' || cidr === '::/0';
}

function isPreAuthKeyActive(k, nowMs = Date.now()) {
  if (!k) return false;
  const expired = Boolean(k.expired) || (k.expiration ? Date.parse(k.expiration) < nowMs : false);
  const usedOneShot = Boolean(k.used) && !k.reusable;
  return !expired && !usedOneShot;
}

function formatRegisterMethod(method) {
  const raw = String(method || '').trim();
  const map = {
    REGISTER_METHOD_AUTH_KEY: 'Pre-Auth Key 密钥',
    REGISTER_METHOD_OIDC: 'OIDC 单点登录',
    REGISTER_METHOD_CLI: 'Headscale CLI 注册',
    REGISTER_METHOD_UNSPECIFIED: '默认注册',
  };
  return map[raw] || raw || 'Pre-Auth Key 密钥';
}

function validateHeadscaleDnsName(raw) {
  const value = String(raw || '').trim();
  if (!value) {
    return { valid: false, reason: '请输入设备名称（1~63 个字符）', suggested: '' };
  }
  const suggested = value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
  if (value.length > 63) {
    return { valid: false, reason: '名称长度不能超过 63 个字符（RFC 1123 DNS 标签上限）', suggested };
  }
  if (!/^[a-z0-9-]+$/.test(value)) {
    return { valid: false, reason: '仅允许小写字母 a-z、数字 0-9 和连字符 -', suggested };
  }
  if (value.startsWith('-') || value.endsWith('-')) {
    return { valid: false, reason: '不能以连字符 - 开头或结尾', suggested };
  }
  return { valid: true, reason: '符合 Headscale MagicDNS 命名规范 [a-z0-9-]', suggested: value };
}

function getAllNodeRoutes(node) {
  const set = new Set([
    ...(Array.isArray(node?.availableRoutes) ? node.availableRoutes : []),
    ...(Array.isArray(node?.approvedRoutes) ? node.approvedRoutes : []),
    ...(Array.isArray(node?.pendingRoutes) ? node.pendingRoutes : []),
  ]);
  return Array.from(set);
}

function getNodeAllIps(node) {
  if (Array.isArray(node?.allIps) && node.allIps.length > 0) {
    return node.allIps;
  }
  const out = [];
  const rawIps = Array.from(
    new Set(
      [
        ...(Array.isArray(node?.ipAddresses) ? node.ipAddresses : []),
        node?.ipv4,
        node?.ipv6,
      ]
        .map((ip) => String(ip || '').trim())
        .filter(Boolean)
    )
  );
  let v4Idx = 0;
  let v6Idx = 0;
  for (const ip of rawIps) {
    if (ip.includes(':')) {
      v6Idx += 1;
      out.push({ type: 'tailscale_v6', label: v6Idx === 1 ? 'Tailscale IPv6' : `额外虚拟 IPv6 #${v6Idx}`, value: ip });
    } else {
      v4Idx += 1;
      out.push({ type: 'tailscale_v4', label: v4Idx === 1 ? 'Tailscale IPv4' : `额外虚拟 IPv4 #${v4Idx}`, value: ip });
    }
  }
  if (node?.linkedVps?.publicIp) {
    out.push({
      type: 'public_ip',
      label: '关联公网 IP',
      value: node.linkedVps.publicIp,
      ...(node.linkedVps.domain ? { meta: node.linkedVps.domain } : {}),
    });
  }
  const approvedSet = new Set(Array.isArray(node?.approvedRoutes) ? node.approvedRoutes : []);
  const subnets = getAllNodeRoutes(node).filter((r) => !isExitRoute(r));
  for (const cidr of subnets) {
    out.push({ type: 'subnet', label: '子网网段', value: cidr, approved: approvedSet.has(cidr) });
  }
  return out;
}

function parseTimestamp(val) {
  if (!val) return 0;
  const ts = typeof val === 'number' ? val : Date.parse(String(val));
  return Number.isFinite(ts) ? ts : 0;
}

function nodeSortLabel(node) {
  return String(node?.givenName || node?.name || node?.id || '').trim();
}

export function sortMeshNodes(nodes, sortMode = 'online_first') {
  const list = Array.isArray(nodes) ? [...nodes] : [];
  const mode = VALID_SORTS.has(sortMode) ? sortMode : 'online_first';
  const compareName = (a, b) =>
    nodeSortLabel(a).localeCompare(nodeSortLabel(b), 'zh-CN', { numeric: true, sensitivity: 'base' }) ||
    String(a?.id || '').localeCompare(String(b?.id || ''));

  return list.sort((a, b) => {
    const aOnline = a?.online ? 1 : 0;
    const bOnline = b?.online ? 1 : 0;
    const aPending = Array.isArray(a?.pendingRoutes) ? a.pendingRoutes.length : 0;
    const bPending = Array.isArray(b?.pendingRoutes) ? b.pendingRoutes.length : 0;
    const aRoutes = getAllNodeRoutes(a).length;
    const bRoutes = getAllNodeRoutes(b).length;
    const aRecent = parseTimestamp(a?.lastSeen);
    const bRecent = parseTimestamp(b?.lastSeen);

    if (mode === 'pending_first') {
      return bPending - aPending || bOnline - aOnline || compareName(a, b);
    }
    if (mode === 'routes_desc') {
      return bRoutes - aRoutes || bPending - aPending || bOnline - aOnline || compareName(a, b);
    }
    if (mode === 'name_asc') {
      return compareName(a, b);
    }
    if (mode === 'recent') {
      return bRecent - aRecent || bOnline - aOnline || compareName(a, b);
    }
    // default: online_first
    return bOnline - aOnline || compareName(a, b);
  });
}

export function buildMeshMetricsSummary(data, nowMs = Date.now()) {
  const d = data || {};
  const nodes = Array.isArray(d.nodes) ? d.nodes : [];
  const preAuthKeys = Array.isArray(d.preAuthKeys) ? d.preAuthKeys : [];
  const base = d.summary || {};

  const total = base.total ?? nodes.length;
  const online = base.online ?? nodes.filter((n) => n?.online).length;
  const offline = base.offline ?? Math.max(0, total - online);
  const approvedRoutes =
    base.approvedRoutes ?? nodes.reduce((acc, n) => acc + (Array.isArray(n?.approvedRoutes) ? n.approvedRoutes.length : 0), 0);
  const pendingRoutes =
    base.pendingRoutes ?? nodes.reduce((acc, n) => acc + (Array.isArray(n?.pendingRoutes) ? n.pendingRoutes.length : 0), 0);
  const activeKeys = base.activeKeys ?? preAuthKeys.filter((k) => isPreAuthKeyActive(k, nowMs)).length;
  const pendingDeviceCount = nodes.filter((n) => (Array.isArray(n?.pendingRoutes) ? n.pendingRoutes.length : 0) > 0).length;
  const exitNodes = nodes.filter((n) => Boolean(n?.hasExitNode) || getAllNodeRoutes(n).some(isExitRoute)).length;
  const usersCount = Array.isArray(d.users) ? d.users.length : 0;

  return {
    total,
    online,
    offline,
    approvedRoutes,
    pendingRoutes,
    activeKeys,
    pendingDeviceCount,
    exitNodes,
    exitCount: exitNodes,
    usersCount,
    onlinePct: total > 0 ? Math.round((online / total) * 100) : 0,
  };
}

/**
 * Pure helper computing deduplicated device-card metadata & routes:
 * - Subnet CIDRs NEVER appear in IP/meta capsules (strictly single-source in route section).
 * - Extra meta capsules capped at `maxCapsules` (default 3) with `+N` overflow.
 * - Approved route chips capped at `maxApprovedRoutes` (default 3) with `+N` overflow.
 */
export function buildDeviceCardExtras(node, { maxCapsules = 3, maxApprovedRoutes = 3 } = {}) {
  const approved = Array.from(new Set(Array.isArray(node?.approvedRoutes) ? node.approvedRoutes : []));
  const approvedSet = new Set(approved);
  const pending = Array.from(new Set(Array.isArray(node?.pendingRoutes) ? node.pendingRoutes : [])).filter(
    (cidr) => !approvedSet.has(cidr)
  );
  const tags = Array.from(new Set(Array.isArray(node?.tags) ? node.tags.filter(Boolean) : []));
  const allIps = getNodeAllIps(node);
  const linkedVps = node?.linkedVps || null;

  const extraCapsules = [];
  if (linkedVps?.publicIp) {
    extraCapsules.push({
      kind: 'public_ip',
      tag: '公网',
      value: linkedVps.publicIp,
      copyValue: linkedVps.publicIp,
      title: `点击复制关联 VPS (${linkedVps.name || 'VPS'}) 公网 IP`,
    });
  }
  if (linkedVps?.domain) {
    extraCapsules.push({
      kind: 'domain',
      tag: '',
      value: linkedVps.domain,
      copyValue: linkedVps.domain,
      title: `点击复制关联 VPS 域名: ${linkedVps.domain}`,
    });
  }
  for (const item of allIps) {
    if (!item?.value) continue;
    // Strictly exclude subnet CIDRs and primary IPv4 from IP capsules (deduplication rule)
    if (item.type === 'subnet') continue;
    if (item.type === 'public_ip') continue;
    if (item.type === 'tailscale_v4' && item.value === node?.ipv4) continue;
    if (item.type === 'tailscale_v6' || item.type === 'tailscale_v4') {
      extraCapsules.push({
        kind: item.type,
        tag: item.type === 'tailscale_v6' ? 'IPv6' : 'IPv4',
        value: item.value.length > 22 ? `${item.value.slice(0, 20)}…` : item.value,
        copyValue: item.value,
        title: `点击复制 ${item.label || item.type}: ${item.value}`,
      });
    }
  }
  for (const tag of tags) {
    extraCapsules.push({
      kind: 'tag',
      tag: '',
      value: tag,
      copyValue: '',
      title: `ACL Tag: ${tag}`,
    });
  }

  const hasExit = Boolean(node?.hasExitNode || getAllNodeRoutes(node).some(isExitRoute));
  const exitApproved = Boolean(node?.exitNodeApproved || approved.some(isExitRoute));
  const nonExitApproved = approved.filter((r) => !isExitRoute(r));

  const approvedChips = [
    ...(hasExit && exitApproved ? [{ kind: 'exit', cidr: '0.0.0.0/0', label: 'Exit Node ✓' }] : []),
    ...nonExitApproved.map((cidr) => ({ kind: 'subnet', cidr, label: `✓ ${cidr}` })),
  ];

  return {
    visibleCapsules: extraCapsules.slice(0, maxCapsules),
    overflowCapsulesCount: Math.max(0, extraCapsules.length - maxCapsules),
    visibleApproved: approvedChips.slice(0, maxApprovedRoutes),
    overflowApprovedCount: Math.max(0, approvedChips.length - maxApprovedRoutes),
    pendingRoutes: pending,
    hasExit,
    exitApproved,
  };
}

function detectDeviceVisual(node) {
  const hasRoutes = getAllNodeRoutes(node).length > 0;
  const meta = detectSystemOsMeta({
    os: node?.os || '',
    name: node?.name || '',
    givenName: node?.givenName || '',
    tags: Array.isArray(node?.tags) ? node.tags : [],
    hasRoutes,
  });
  return {
    id: meta.id,
    icon: renderOsIconSvg(meta, { size: 22 }),
    iconSm: renderOsIconSvg(meta, { size: 17 }),
    tone: meta.tone,
    color: meta.color,
    role: meta.label,
    shortLabel: meta.shortLabel,
  };
}

function modeBadge(mode, status) {
  if (status === 'error') return badgeHtml('连接异常', 'danger');
  if (mode === 'demo' || status === 'demo') return badgeHtml('DEMO 演示模式', 'warn');
  return badgeHtml('LIVE 实时直连', 'ok');
}

function buildFallbackCommands(controlUrl, key) {
  const url = controlUrl || 'https://headscale.example.com';
  const k = key || '<PRE_AUTH_KEY>';
  return {
    linux: `curl -fsSL https://tailscale.com/install.sh | sh\nsudo tailscale up --login-server=${url} --authkey=${k}`,
    macos: `brew install --cask tailscale\ntailscale up --login-server=${url} --authkey=${k}`,
    windows: `winget install Tailscale.Tailscale\ntailscale up --login-server=${url} --authkey=${k}`,
    docker: `docker run -d --name tailscale \\\n  --restart=unless-stopped \\\n  --network=host --cap-add=NET_ADMIN --cap-add=SYS_MODULE \\\n  -v /var/lib/tailscale:/var/lib/tailscale \\\n  -e TS_AUTHKEY=${k} \\\n  -e TS_EXTRA_ARGS="--login-server=${url}" \\\n  tailscale/tailscale:latest`,
    subnetRouter: `# 开启内核 IP 转发后宣告局域网网段\nsudo tailscale up --login-server=${url} --authkey=${k} --advertise-routes=10.0.0.0/24`,
    exitNode: `# 作为出口节点加入（加入后在节点路由审批中勾选 0.0.0.0/0 与 ::/0）\nsudo tailscale up --login-server=${url} --authkey=${k} --advertise-exit-node`,
  };
}

export async function renderView(containerEl, ctx = {}) {
  const pageMemory = {};
  let destroyed = false;
  let shellMounted = false;
  let keysFormMounted = false;
  let segCleanup = null;
  let searchTimer = null;
  let isComposing = false;
  let activeDrawerCleanup = null;

  const state = {
    data: null,
    search: '',
    filter: 'all', // all | online | offline | routes | pending | exit
    activeTab: lastMeshTab, // devices | topology | keys
    sortMode: readSavedSortMode(), // online_first | pending_first | routes_desc | name_asc | recent
    viewMode: readSavedViewMode(), // cards | table
    approvingKeys: new Set(),
    loading: true,
    error: null,
    didInitialAnimate: false,
  };

  containerEl.innerHTML = `${skeletonCardsHtml(3, 'kpi')}${skeletonCardsHtml(6, 'card')}`;

  const onThemeChange = () => {
    if (destroyed || !shellMounted || state.activeTab !== 'topology') return;
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    mountTopology(nodes);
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

  function getSummary() {
    return buildMeshMetricsSummary(state.data);
  }

  function syncSidebarSummary() {
    if (state.data?.status === 'error') return;
    const liveSum = getSummary();
    store.set({
      meshSummary: {
        total: liveSum.total,
        online: liveSum.online,
        offline: liveSum.offline,
        approvedRoutes: liveSum.approvedRoutes,
        pendingRoutes: liveSum.pendingRoutes,
      },
    });
  }

  function syncKpiStripVisibility() {
    const kpiHost = containerEl.querySelector('#mesh-kpi-host');
    if (!kpiHost) return;
    const hideForTopo = state.activeTab === 'topology';
    kpiHost.classList.toggle('is-hidden', hideForTopo);
    kpiHost.hidden = hideForTopo;
  }

  async function fetchOverview(silent = false) {
    if (!silent) {
      state.loading = true;
      state.error = null;
    }
    try {
      const res = await apiGet('/api/mesh/overview');
      if (destroyed) return;
      state.data = res || {
        mode: 'demo',
        status: 'demo',
        controlUrl: '',
        headplanePublicUrl: '',
        users: [],
        nodes: [],
        preAuthKeys: [],
        summary: { total: 0, online: 0, offline: 0, approvedRoutes: 0, pendingRoutes: 0, activeKeys: 0 },
      };
      state.loading = false;
      syncSidebarSummary();
      renderAll();
      if (silent && typeof ctx?.refreshOverview === 'function') {
        ctx.refreshOverview().catch(() => {});
      }
    } catch (err) {
      if (destroyed) return;
      state.loading = false;
      state.error = err?.message || '获取 Headscale 状态失败';
      shellMounted = false;
      keysFormMounted = false;
      renderError();
    }
  }

  // Targeted refresh for Key issue / revoke mutations: updates history table + metrics + header counts
  // without touching #create-preauth-form or #preauth-result-panel.
  async function refreshKeysAfterMutation() {
    try {
      const res = await apiGet('/api/mesh/overview');
      if (destroyed) return;
      if (res) {
        state.data = res;
        syncSidebarSummary();
        renderHeader();
        renderKpis();
        syncFilterCounts();
        renderKeysHistory();
        renderPendingBanner();
        renderStage();
        rebindSegments(containerEl);
      }
      if (typeof ctx?.refreshOverview === 'function') {
        ctx.refreshOverview().catch(() => {});
      }
    } catch {
      // Keep current workspace visible if background refresh fails
    }
  }

  function renderError() {
    containerEl.innerHTML = `
      <section class="bento-card">
        ${emptyStateHtml({
          title: 'Tailscale / Headscale 数据加载失败',
          desc: state.error,
          actionHtml: '<button type="button" class="btn btn-primary" id="btn-retry-mesh">重试连接</button>',
        })}
      </section>
    `;
    containerEl.querySelector('#btn-retry-mesh')?.addEventListener('click', () => fetchOverview(false));
  }

  function filteredNodes() {
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    const q = state.search.trim().toLowerCase();
    const matched = nodes.filter((n) => {
      const approved = Array.isArray(n.approvedRoutes) ? n.approvedRoutes : [];
      const pending = Array.isArray(n.pendingRoutes) ? n.pendingRoutes : [];
      const allRoutes = getAllNodeRoutes(n);

      if (state.filter === 'online' && !n.online) return false;
      if (state.filter === 'offline' && n.online) return false;
      if (state.filter === 'routes' && allRoutes.length === 0) return false;
      if (state.filter === 'pending' && pending.length === 0) return false;
      if (state.filter === 'exit' && !n.hasExitNode && !allRoutes.some(isExitRoute)) return false;

      if (!q) return true;
      const hay = [
        n.givenName,
        n.name,
        n.user,
        n.ipv4,
        n.ipv6,
        ...(Array.isArray(n.ipAddresses) ? n.ipAddresses : []),
        n.linkedVps?.name,
        n.linkedVps?.region,
        n.linkedVps?.publicIp,
        n.linkedVps?.domain,
        ...(Array.isArray(n.tags) ? n.tags : []),
        ...approved,
        ...pending,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
    return sortMeshNodes(matched, state.sortMode);
  }

  function mountShell() {
    const isDevices = state.activeTab === 'devices';
    const isTopo = state.activeTab === 'topology';
    const isKeys = state.activeTab === 'keys';

    containerEl.innerHTML = `
      <section class="bento-card mesh-header-bar" id="mesh-header-host"></section>

      <section class="mesh-metrics-strip ${isTopo ? 'is-hidden' : ''}" id="mesh-kpi-host" aria-label="Mesh 核心指标" ${isTopo ? 'hidden' : ''}></section>

      <div id="mesh-tab-panel-devices" class="mesh-tab-panel" role="tabpanel" aria-label="设备列表" ${isDevices ? '' : 'hidden'}>
        <div id="mesh-pending-banner"></div>

        <section class="bento-card mesh-filter-bar">
          <div class="mesh-search-wrap">
            ${ICONS.search}
            <input id="mesh-search" type="search" autocomplete="off" placeholder="搜索设备名、用户、虚拟/公网 IP、域名或子网…" value="${esc(state.search)}" />
          </div>

          <div class="mesh-filter-pills">
            ${[
              ['all', '全部'],
              ['online', '在线'],
              ['offline', '离线'],
              ['routes', '含路由'],
              ['pending', '待审批'],
              ['exit', '出口节点'],
            ]
              .map(
                ([val, label]) =>
                  `<button type="button" class="pill ${state.filter === val ? 'active' : ''}" data-mesh-filter="${val}">${esc(label)} <span class="count" data-mf-cnt="${val}">0</span></button>`
              )
              .join('')}
          </div>

          <div class="mesh-filter-controls">
            <select id="mesh-sort" aria-label="设备排序方式">
              <option value="online_first" ${state.sortMode === 'online_first' ? 'selected' : ''}>在线优先</option>
              <option value="pending_first" ${state.sortMode === 'pending_first' ? 'selected' : ''}>待审批优先</option>
              <option value="routes_desc" ${state.sortMode === 'routes_desc' ? 'selected' : ''}>路由数最多</option>
              <option value="name_asc" ${state.sortMode === 'name_asc' ? 'selected' : ''}>名称 A–Z</option>
              <option value="recent" ${state.sortMode === 'recent' ? 'selected' : ''}>最近活跃</option>
            </select>
            <div class="seg-control" id="mesh-view-seg">
              <button type="button" class="${state.viewMode === 'cards' ? 'active' : ''}" data-mesh-view="cards">
                ${ICONS.grid} <span>卡片</span>
              </button>
              <button type="button" class="${state.viewMode === 'table' ? 'active' : ''}" data-mesh-view="table">
                ${ICONS.list} <span>列表</span>
              </button>
            </div>
          </div>
        </section>

        <div id="mesh-stage"></div>
      </div>

      <div id="mesh-tab-panel-topology" class="mesh-tab-panel" role="tabpanel" aria-label="拓扑画布" ${isTopo ? '' : 'hidden'}>
        <section class="bento-card mesh-topo-card" id="mesh-topo-card">
          <div class="section-head mesh-topo-head" id="mesh-topo-head">
            <div class="section-head-left">
              <div class="section-title">
                <span>交互式 Mesh 拓扑画布</span>
                <span class="badge badge-accent" id="mesh-topo-count">0/0 在线</span>
              </div>
            </div>
          </div>
          <div id="mesh-topology-wrap">
            <div id="mesh-topology-stage"></div>
          </div>
        </section>
      </div>

      <div id="mesh-tab-panel-keys" class="mesh-tab-panel" role="tabpanel" aria-label="密钥管理" ${isKeys ? '' : 'hidden'}>
        <div class="mesh-keys-workspace">
          <div class="mesh-keys-grid">
            <div id="mesh-keys-form-host"></div>
            <div id="preauth-result-panel" class="mesh-keys-result-card" hidden></div>
          </div>
          <section class="mesh-keys-history-card">
            <div class="mesh-keys-history-head">
              <div>
                <h3 class="mesh-keys-card-title">历史 Pre-Auth Key 清单（脱敏）</h3>
                <div class="muted mesh-keys-history-sub">吊销密钥不影响已加入网络的设备，也不会关闭刚签发的明文命令面板。</div>
              </div>
              <span class="badge badge-neutral mono" id="mesh-keys-total-badge">0 条记录</span>
            </div>
            <div id="mesh-keys-history-host"></div>
          </section>
        </div>
      </div>
    `;

    shellMounted = true;
    keysFormMounted = false;
    bindShellEvents();
    rebindSegments(containerEl);
  }

  function setActiveTab(nextTab, { animate = true, focusCreateKeyForm = false } = {}) {
    const normalized = VALID_TABS.has(nextTab) ? nextTab : 'devices';
    const changed = state.activeTab !== normalized;
    state.activeTab = normalized;
    lastMeshTab = normalized;
    try {
      sessionStorage.setItem(MESH_TAB_KEY, normalized);
    } catch {
      // ignore storage quota errors
    }

    containerEl.querySelectorAll('[data-mesh-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-mesh-tab') === normalized;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    const devicesPanel = containerEl.querySelector('#mesh-tab-panel-devices');
    const topoPanel = containerEl.querySelector('#mesh-tab-panel-topology');
    const keysPanel = containerEl.querySelector('#mesh-tab-panel-keys');
    if (devicesPanel) devicesPanel.hidden = normalized !== 'devices';
    if (topoPanel) topoPanel.hidden = normalized !== 'topology';
    if (keysPanel) keysPanel.hidden = normalized !== 'keys';

    syncKpiStripVisibility();

    const activePanel = normalized === 'topology' ? topoPanel : normalized === 'keys' ? keysPanel : devicesPanel;
    if (changed && animate && activePanel) {
      activePanel.classList.remove('is-panel-swap');
      void activePanel.offsetWidth;
      activePanel.classList.add('is-panel-swap');
      activePanel.addEventListener('animationend', () => activePanel.classList.remove('is-panel-swap'), { once: true });
    }

    if (normalized === 'topology') {
      const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
      mountTopology(nodes);
    } else {
      if (normalized === 'keys') {
        renderKeysWorkspace();
      }
      rebindSegments(containerEl);
    }

    if (focusCreateKeyForm && normalized === 'keys') {
      requestAnimationFrame(() => {
        const formEl = containerEl.querySelector('#create-preauth-form');
        if (formEl) {
          formEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          const focusTarget = formEl.querySelector('select[name="user"], input[name="user"], input[name="aclTags"]');
          focusTarget?.focus?.();
        }
      });
    }
  }

  function bindShellEvents() {
    // Zero-IME-break debounced search
    const searchEl = containerEl.querySelector('#mesh-search');
    searchEl?.addEventListener('compositionstart', () => {
      isComposing = true;
    });
    searchEl?.addEventListener('compositionend', (e) => {
      isComposing = false;
      state.search = e.target.value;
      clearTimeout(searchTimer);
      if (pageMemory['mesh-devices']) pageMemory['mesh-devices'].page = 1;
      renderStage();
    });
    searchEl?.addEventListener('input', (e) => {
      state.search = e.target.value;
      if (isComposing) return;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (!destroyed) {
          if (pageMemory['mesh-devices']) pageMemory['mesh-devices'].page = 1;
          renderStage();
        }
      }, 140);
    });

    containerEl.querySelectorAll('[data-mesh-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setFilter(btn.getAttribute('data-mesh-filter') || 'all');
      });
    });

    const sortEl = containerEl.querySelector('#mesh-sort');
    sortEl?.addEventListener('change', (e) => {
      const nextSort = VALID_SORTS.has(e.target.value) ? e.target.value : 'online_first';
      state.sortMode = nextSort;
      try {
        localStorage.setItem(MESH_SORT_KEY, nextSort);
      } catch {
        // ignore storage errors
      }
      if (pageMemory['mesh-devices']) pageMemory['mesh-devices'].page = 1;
      renderStage();
    });

    containerEl.querySelectorAll('[data-mesh-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.getAttribute('data-mesh-view') || 'cards';
        const mode = raw === 'table' ? 'table' : 'cards';
        if (mode === state.viewMode) return;
        state.viewMode = mode;
        try {
          localStorage.setItem(MESH_VIEW_KEY, mode);
        } catch {
          // ignore storage errors
        }
        containerEl.querySelectorAll('[data-mesh-view]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-mesh-view') === mode);
        });
        rebindSegments(containerEl);
        renderStage();
      });
    });
  }

  function setFilter(nextFilter) {
    state.filter = nextFilter || 'all';
    if (pageMemory['mesh-devices']) pageMemory['mesh-devices'].page = 1;
    containerEl.querySelectorAll('[data-mesh-filter]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-mesh-filter') === state.filter);
    });
    renderPendingBanner();
    renderStage();
  }

  function renderHeader() {
    const host = containerEl.querySelector('#mesh-header-host');
    if (!host) return;
    const d = state.data || {};
    const s = getSummary();
    const isDevices = state.activeTab === 'devices';
    const isTopo = state.activeTab === 'topology';
    const isKeys = state.activeTab === 'keys';

    host.innerHTML = `
      <div class="mesh-header-left">
        <div class="mesh-header-title-row">
          <h2 class="mesh-header-title">Tailscale / Headscale 私有组网</h2>
          ${modeBadge(d.mode, d.status)}
        </div>
        <div class="mesh-header-ctrl">
          ${
            d.controlUrl
              ? `<button type="button" class="mesh-ctrl-chip" id="btn-copy-ctrl-top" title="点击复制 Control URL: ${esc(d.controlUrl)}">
                  ${ICONS.copy}
                  <span>${esc(d.controlUrl)}</span>
                </button>`
              : '<span class="mono muted">Control URL 未配置</span>'
          }
        </div>
      </div>

      <div class="mesh-header-center">
        <div class="ios-segmented mesh-main-tabs" role="tablist" aria-label="Mesh 工作区切换">
          <button
            type="button"
            role="tab"
            class="ios-seg-btn mesh-main-tab ${isDevices ? 'active' : ''}"
            aria-selected="${String(isDevices)}"
            data-mesh-tab="devices"
          >
            ${ICONS.list}
            <span>设备列表</span>
            <span class="mesh-tab-cnt mono" id="mesh-tab-devices-cnt">${s.total}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="ios-seg-btn mesh-main-tab ${isTopo ? 'active' : ''}"
            aria-selected="${String(isTopo)}"
            data-mesh-tab="topology"
          >
            ${ICONS.mesh}
            <span>拓扑画布</span>
            <span class="mesh-tab-cnt mono" id="mesh-tab-topo-cnt">${s.online}/${s.total} 在线</span>
          </button>
          <button
            type="button"
            role="tab"
            class="ios-seg-btn mesh-main-tab ${isKeys ? 'active' : ''}"
            aria-selected="${String(isKeys)}"
            data-mesh-tab="keys"
          >
            ${ICONS.key}
            <span>密钥管理</span>
            <span class="mesh-tab-cnt mono" id="mesh-tab-keys-cnt">${s.activeKeys}</span>
          </button>
        </div>
      </div>

      <div class="mesh-header-actions">
        <button type="button" class="btn btn-primary btn-sm" id="btn-open-preauth">+ 生成密钥</button>
        <button type="button" class="btn btn-tonal btn-sm" id="btn-refresh-mesh">↻ 刷新</button>
      </div>
    `;

    host.querySelectorAll('[data-mesh-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setActiveTab(btn.getAttribute('data-mesh-tab') || 'devices', { animate: true });
      });
    });
    host.querySelector('#btn-open-preauth')?.addEventListener('click', () => {
      setActiveTab('keys', { animate: true, focusCreateKeyForm: true });
    });
    host.querySelector('#btn-refresh-mesh')?.addEventListener('click', () => fetchOverview(false));
    host.querySelector('#btn-copy-ctrl-top')?.addEventListener('click', () => {
      if (d.controlUrl) copyText(d.controlUrl, 'Control URL 已复制');
    });
  }

  function renderKpis() {
    const host = containerEl.querySelector('#mesh-kpi-host');
    if (!host) return;
    const s = getSummary();
    syncKpiStripVisibility();

    host.innerHTML = `
      <div class="mesh-metric-pill reveal-item ${s.online > 0 ? 'is-ok' : ''}">
        <div class="mesh-metric-pill-main">
          <span class="mesh-metric-label">在线设备</span>
          <strong class="mesh-metric-val"><span data-countup="${s.online}">${s.online}</span> / ${s.total}</strong>
        </div>
        <div class="mesh-metric-pill-meta">
          <span class="pulse-dot ${s.online > 0 ? 'ok ping' : 'muted'}"></span>
          <span class="mesh-metric-sub">离线 ${s.offline}</span>
        </div>
      </div>

      <button
        type="button"
        class="mesh-metric-pill reveal-item ${s.pendingRoutes > 0 ? 'is-warn' : ''}"
        id="mesh-metric-routes"
        title="${s.pendingRoutes > 0 ? '点击切回设备列表并筛出待审批路由' : '点击查看含路由的设备'}"
      >
        <div class="mesh-metric-pill-main">
          <span class="mesh-metric-label">路由状态</span>
          <strong class="mesh-metric-val">${s.approvedRoutes} 已批 · ${s.pendingRoutes} 待审</strong>
        </div>
        <div class="mesh-metric-pill-meta">
          ${s.pendingRoutes > 0 ? badgeHtml(`${s.pendingRoutes} 待审`, 'warn') : badgeHtml('正常', 'ok')}
          <span class="mesh-metric-sub">
            ${s.pendingRoutes > 0 ? `涉及 ${s.pendingDeviceCount} 台 · 点击筛出` : '无待审批条目'}
          </span>
        </div>
      </button>

      <button
        type="button"
        class="mesh-metric-pill reveal-item"
        id="mesh-metric-keys"
        title="点击进入密钥管理工作台"
      >
        <div class="mesh-metric-pill-main">
          <span class="mesh-metric-label">密钥与出口</span>
          <strong class="mesh-metric-val">${s.activeKeys} 活跃密钥</strong>
        </div>
        <div class="mesh-metric-pill-meta">
          ${s.exitNodes > 0 ? badgeHtml(`${s.exitNodes} 出口`, 'indigo') : badgeHtml(`${s.usersCount} 用户`, 'neutral')}
          <span class="mesh-metric-sub">${s.exitNodes} 出口节点 · ${s.usersCount} 用户</span>
        </div>
      </button>
    `;

    host.querySelector('#mesh-metric-routes')?.addEventListener('click', () => {
      setActiveTab('devices', { animate: true });
      setFilter(s.pendingRoutes > 0 ? 'pending' : 'routes');
      containerEl.querySelector('#mesh-stage')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    host.querySelector('#mesh-metric-keys')?.addEventListener('click', () => {
      setActiveTab('keys', { animate: true });
    });
  }

  function renderPendingBanner() {
    const bannerEl = containerEl.querySelector('#mesh-pending-banner');
    if (!bannerEl) return;
    const s = getSummary();
    if (s.pendingRoutes <= 0) {
      bannerEl.innerHTML = '';
      bannerEl.hidden = true;
      return;
    }
    bannerEl.hidden = false;
    const isFilteringPending = state.filter === 'pending';
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    const pendingItems = [];
    for (const n of nodes) {
      const pList = Array.isArray(n.pendingRoutes) ? n.pendingRoutes : [];
      for (const cidr of pList) {
        pendingItems.push({
          nodeId: n.id,
          nodeName: n.givenName || n.name || 'unnamed',
          cidr,
        });
      }
    }
    const previewItems = pendingItems.slice(0, 4);
    const overflowCount = Math.max(0, pendingItems.length - previewItems.length);

    bannerEl.innerHTML = `
      <div class="mesh-pending-banner" role="region" aria-label="待审批子网路由提醒">
        <div class="mesh-pending-banner-main">
          <span>⏳ 有 <strong class="mono text-warn">${s.pendingRoutes}</strong> 条待审批路由</span>
          ${badgeHtml(`涉及 ${s.pendingDeviceCount} 台设备`, 'warn')}
          ${
            previewItems.length
              ? `<div class="mesh-pending-banner-pills">
                  ${previewItems
                    .map(
                      (item) => `
                        <button
                          type="button"
                          class="mesh-ip-pill is-subnet-pending mono"
                          data-banner-open-node="${esc(item.nodeId)}"
                          title="打开「${esc(item.nodeName)}」分流与路由审批"
                        >
                          <span class="mesh-ip-pill-tag">${esc(item.nodeName)}</span>
                          <span>${esc(isExitRoute(item.cidr) ? `Exit (${item.cidr})` : item.cidr)}</span>
                        </button>
                      `
                    )
                    .join('')}
                  ${overflowCount > 0 ? `<span class="badge badge-warn mono">+${overflowCount} 条</span>` : ''}
                </div>`
              : ''
          }
        </div>
        <div class="mesh-pending-banner-actions">
          <button type="button" class="btn ${isFilteringPending ? 'btn-tonal' : 'btn-primary'} btn-sm" id="btn-banner-filter-pending">
            ${isFilteringPending ? '显示全部设备' : `筛出待审批 (${s.pendingDeviceCount})`}
          </button>
        </div>
      </div>
    `;

    bannerEl.querySelector('#btn-banner-filter-pending')?.addEventListener('click', () => {
      setFilter(isFilteringPending ? 'all' : 'pending');
      containerEl.querySelector('#mesh-stage')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    bannerEl.querySelectorAll('[data-banner-open-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-banner-open-node');
        const found = nodes.find((n) => String(n.id) === String(id));
        if (found) openNodeRouteDrawer(found, { initialTab: 'routing' });
      });
    });
  }

  function syncFilterCounts() {
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    const s = getSummary();
    const topoCnt = containerEl.querySelector('#mesh-topo-count');
    if (topoCnt) topoCnt.textContent = `${s.online}/${s.total} 在线`;
    const tabDevCnt = containerEl.querySelector('#mesh-tab-devices-cnt');
    if (tabDevCnt) tabDevCnt.textContent = String(s.total);
    const tabTopoCnt = containerEl.querySelector('#mesh-tab-topo-cnt');
    if (tabTopoCnt) tabTopoCnt.textContent = `${s.online}/${s.total} 在线`;
    const tabKeysCnt = containerEl.querySelector('#mesh-tab-keys-cnt');
    if (tabKeysCnt) tabKeysCnt.textContent = String(s.activeKeys);

    const counts = {
      all: nodes.length,
      online: s.online,
      offline: s.offline,
      routes: nodes.filter((n) => getAllNodeRoutes(n).length > 0).length,
      pending: s.pendingDeviceCount,
      exit: s.exitNodes,
    };
    Object.entries(counts).forEach(([k, v]) => {
      const el = containerEl.querySelector(`[data-mf-cnt="${k}"]`);
      if (el) el.textContent = String(v);
    });
  }

  function mountTopology(nodes) {
    if (state.activeTab !== 'topology') return;
    const stage = containerEl.querySelector('#mesh-topology-stage');
    if (!stage) return;
    if (!nodes.length) {
      stage.innerHTML = emptyStateHtml({
        title: '暂无组网设备节点',
        desc: '切换到「密钥管理」签发接入密钥并接入首台设备后，此处将呈现动态 Mesh 拓扑。',
        actionHtml: '<button type="button" class="btn btn-primary btn-sm" id="btn-topo-go-keys">+ 前往生成密钥</button>',
      });
      stage.querySelector('#btn-topo-go-keys')?.addEventListener('click', () => {
        setActiveTab('keys', { animate: true, focusCreateKeyForm: true });
      });
      return;
    }

    const onSelect = (node) => {
      const id = String(typeof node === 'string' ? node : node?.id ?? '');
      const found = nodes.find((n) => String(n.id) === id);
      if (!found) return;
      openNodeRouteDrawer(found, { initialTab: 'overview' });
    };

    try {
      renderMeshTopology(stage, nodes, {
        onSelectNode: onSelect,
        controlUrl: state.data?.controlUrl || '',
      });
    } catch (err) {
      stage.innerHTML = emptyStateHtml({
        title: '拓扑画布渲染异常',
        desc: err?.message || '',
      });
    }
  }

  async function handleInlineApprove(nodeId, cidrsToApprove, keyTag) {
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    const node = nodes.find((n) => String(n.id) === String(nodeId));
    if (!node) return;
    if (state.approvingKeys.has(keyTag)) return;

    const currentApproved = Array.isArray(node.approvedRoutes) ? node.approvedRoutes : [];
    const merged = Array.from(new Set([...currentApproved, ...cidrsToApprove]));

    state.approvingKeys.add(keyTag);
    renderStage();
    try {
      await apiPost(`/api/mesh/nodes/${encodeURIComponent(node.id)}/approve-routes`, { routes: merged });
      toast(
        cidrsToApprove.length > 1
          ? `已一键批准「${node.givenName || node.name}」的 ${cidrsToApprove.length} 条待审批路由`
          : `已批准路由 ${cidrsToApprove[0]}`,
        'ok'
      );
      await fetchOverview(true);
    } catch (err) {
      toast(err?.message || '批准路由失败', 'danger');
    } finally {
      state.approvingKeys.delete(keyTag);
      if (!destroyed) renderStage();
    }
  }

  function renderDeviceCard(n) {
    const extras = buildDeviceCardExtras(n, { maxCapsules: 3, maxApprovedRoutes: 3 });
    const pending = extras.pendingRoutes;
    const visual = detectDeviceVisual(n);
    const displayName = n.givenName || n.name || 'unnamed';
    const rawHostname = n.name || displayName;
    const linkedVps = n.linkedVps || null;
    const isApprovingAll = state.approvingKeys.has(`${n.id}::__all__`);

    const metaCapsulesHtml = [
      ...extras.visibleCapsules.map((cap) => {
        if (cap.kind === 'tag') {
          return `<span class="badge badge-neutral" title="${esc(cap.title)}">${esc(cap.value)}</span>`;
        }
        const cls =
          cap.kind === 'public_ip'
            ? 'mesh-ip-pill is-public mono'
            : cap.kind === 'domain'
              ? 'mesh-ip-pill is-domain mono'
              : 'mesh-ip-pill mono';
        return `<button type="button" class="${cls}" data-copy-ip="${esc(cap.copyValue)}" title="${esc(cap.title)}">${
          cap.tag ? `<span class="mesh-ip-pill-tag">${esc(cap.tag)}</span>` : ''
        }<span class="truncate">${esc(cap.value)}</span></button>`;
      }),
      extras.overflowCapsulesCount > 0
        ? `<button type="button" class="mesh-ip-pill mono" data-route-node="${esc(n.id)}" data-route-node-tab="overview" title="查看全部 IP 与标签">+${extras.overflowCapsulesCount}</button>`
        : '',
    ]
      .filter(Boolean)
      .join('');

    const pendingBarsHtml = pending
      .map((cidr) => {
        const keyTag = `${n.id}::${cidr}`;
        const busy = isApprovingAll || state.approvingKeys.has(keyTag);
        const label = isExitRoute(cidr) ? `Exit (${cidr})` : cidr;
        return `
          <div class="inline-approve-bar mesh-card-pending-row">
            <span class="mono mesh-card-pending-cidr" title="待审批路由 ${esc(cidr)}">⏳ ${esc(label)}</span>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-inline-approve-node="${esc(n.id)}"
              data-inline-approve-cidr="${esc(cidr)}"
              ${busy ? 'disabled' : ''}
            >
              ${busy ? `${ICONS.spinner} 批准中` : '✓ 批准'}
            </button>
          </div>
        `;
      })
      .join('');

    return `
      <article
        class="mesh-card reveal-item ${!n.online ? 'is-offline' : ''} ${pending.length ? 'is-pending' : ''}"
        data-mesh-card="${esc(n.id)}"
      >
        <div class="mesh-card-head">
          <div class="mesh-card-head-left">
            <div class="icon-tile os-brand-tile tone-${visual.tone} is-os-${esc(visual.id)}" title="${esc(visual.role)}">${visual.icon}</div>
            <div class="mesh-card-identity">
              <div class="mesh-card-title-row mesh-name-row">
                <strong class="mesh-given-name truncate" title="自定义名称: ${esc(displayName)}">${esc(displayName)}</strong>
                <button
                  type="button"
                  class="mesh-rename-btn icon-only"
                  data-rename-node="${esc(n.id)}"
                  title="重命名设备"
                  aria-label="重命名设备 ${esc(displayName)}"
                >${ICONS.edit}</button>
              </div>
              <div class="mesh-card-sub">
                <code class="mesh-hostname-val truncate" title="原始设备名: ${esc(rawHostname)}">${esc(rawHostname)}</code>
                ${badgeHtml(n.user || 'default', 'accent')}
                ${linkedVps ? badgeHtml(`VPS · ${linkedVps.region || linkedVps.name}`, 'indigo') : ''}
                <span class="muted mesh-card-seen">${n.lastSeen ? esc(fmtRelative(n.lastSeen)) : '未知活跃'}</span>
              </div>
            </div>
          </div>

          <span class="badge ${n.online ? 'badge-ok' : 'badge-neutral'} mesh-card-status">
            <span class="pulse-dot ${n.online ? 'ok ping' : 'muted'}"></span>
            <span>${n.online ? '在线' : '离线'}</span>
          </span>
        </div>

        <div
          class="mesh-card-ip-bar ${n.ipv4 ? '' : 'is-empty'}"
          ${n.ipv4 ? `data-copy-slot="${esc(n.ipv4)}" role="button" tabindex="0" title="点击复制 Tailscale IPv4"` : ''}
        >
          <span class="mesh-card-ip-val">${esc(n.ipv4 || '未分配 IPv4')}</span>
          ${
            n.ipv4
              ? `<span data-copy-feedback class="mesh-card-ip-copy">
                  ${ICONS.copy} <span>复制 IPv4</span>
                </span>`
              : ''
          }
        </div>

        ${metaCapsulesHtml ? `<div class="mesh-card-meta-row">${metaCapsulesHtml}</div>` : ''}

        <div class="mesh-card-routes">
          ${
            extras.visibleApproved.length
              ? `<div class="chip-row">
                  ${extras.visibleApproved
                    .map((item) => `<span class="badge badge-ok mono">${esc(item.label)}</span>`)
                    .join('')}
                  ${
                    extras.overflowApprovedCount > 0
                      ? `<button type="button" class="badge badge-neutral mono mesh-route-more" data-route-node="${esc(n.id)}" data-route-node-tab="routing" title="查看全部路由">+${extras.overflowApprovedCount}</button>`
                      : ''
                  }
                </div>`
              : ''
          }

          ${
            pending.length
              ? `<div class="mesh-card-pending-list">
                  ${
                    pending.length > 1
                      ? `<div class="mesh-card-pending-head">
                          <span class="text-warn">待审批路由 (${pending.length})</span>
                          <button type="button" class="btn btn-tonal btn-sm" data-inline-approve-all="${esc(n.id)}" ${isApprovingAll ? 'disabled' : ''}>
                            ${isApprovingAll ? `${ICONS.spinner} 批准中` : '✓ 全部批准'}
                          </button>
                        </div>`
                      : ''
                  }
                  ${pendingBarsHtml}
                </div>`
              : !extras.visibleApproved.length
                ? '<div class="muted mesh-card-routes-empty">直连终端节点 · 暂无子网路由宣告</div>'
                : ''
          }
        </div>

        <div class="mesh-card-foot">
          <div class="mesh-card-foot-actions">
            <button type="button" class="btn btn-tonal btn-sm" data-route-node="${esc(n.id)}" data-route-node-tab="overview">
              详情与分流
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-route-node="${esc(n.id)}" data-route-node-tab="routing">
              路由${pending.length ? ` (${pending.length})` : ''}
            </button>
          </div>

          <div class="popover-wrap">
            <button type="button" class="btn btn-ghost btn-sm btn-icon" data-popover-trigger title="更多操作" aria-label="更多操作">
              ${ICONS.more}
            </button>
            <div class="popover-menu" role="menu">
              <button type="button" class="popover-item" data-rename-node="${esc(n.id)}">重命名设备</button>
              ${n.ipv4 ? `<button type="button" class="popover-item" data-copy-ip="${esc(n.ipv4)}">复制 Tailscale IPv4</button>` : ''}
              ${n.ipv6 ? `<button type="button" class="popover-item" data-copy-ip="${esc(n.ipv6)}">复制 Tailscale IPv6</button>` : ''}
              ${linkedVps?.publicIp ? `<button type="button" class="popover-item" data-copy-ip="${esc(linkedVps.publicIp)}">复制关联公网 IP</button>` : ''}
              ${n.ipv4 || n.ipv6 || linkedVps?.publicIp ? '<div class="popover-sep"></div>' : ''}
              <button type="button" class="popover-item danger" data-delete-node="${esc(n.id)}">移除设备</button>
            </div>
          </div>
        </div>
      </article>
    `;
  }

  function renderDeviceTable(list) {
    const rowsHtml = list
      .map((n) => {
        const extras = buildDeviceCardExtras(n, { maxCapsules: 2, maxApprovedRoutes: 3 });
        const pending = extras.pendingRoutes;
        const isApprovingAll = state.approvingKeys.has(`${n.id}::__all__`);
        const displayName = n.givenName || n.name || 'unnamed';
        const rawHostname = n.name || displayName;
        const linkedVps = n.linkedVps || null;
        const visual = detectDeviceVisual(n);

        return `
          <tr class="reveal-item" data-row-id="${esc(n.id)}" data-mesh-card="${esc(n.id)}">
            <td>
              <div class="mesh-tbl-device">
                <div class="icon-tile sm os-brand-tile tone-${visual.tone} is-os-${esc(visual.id)}" title="${esc(visual.role)}">${visual.iconSm}</div>
                <div class="mesh-tbl-device-info">
                  <div class="mesh-tbl-name-row">
                    <span class="pulse-dot ${n.online ? 'ok ping' : 'muted'}"></span>
                    <strong>${esc(displayName)}</strong>
                    <button
                      type="button"
                      class="mesh-rename-btn icon-only"
                      data-rename-node="${esc(n.id)}"
                      title="重命名设备"
                      aria-label="重命名设备 ${esc(displayName)}"
                    >${ICONS.edit}</button>
                  </div>
                  <code class="mesh-hostname-val">${esc(rawHostname)}</code>
                </div>
              </div>
            </td>
            <td>${badgeHtml(n.user || 'default', 'accent')}</td>
            <td>
              <div class="mesh-tbl-ip-cell">
                <button type="button" class="chip mono" data-copy-ip="${esc(n.ipv4 || '')}">${esc(n.ipv4 || '—')}</button>
                ${
                  linkedVps?.publicIp
                    ? `<button type="button" class="mesh-ip-pill is-public mono" data-copy-ip="${esc(linkedVps.publicIp)}" title="点击复制关联公网 IP"><span class="mesh-ip-pill-tag">公网</span><span>${esc(linkedVps.publicIp)}</span></button>`
                    : ''
                }
              </div>
            </td>
            <td>
              <div>${n.online ? badgeHtml('在线', 'ok') : badgeHtml('离线', 'neutral')}</div>
              <div class="muted mesh-tbl-seen">${n.lastSeen ? esc(fmtRelative(n.lastSeen)) : '—'}</div>
            </td>
            <td>
              <div class="mesh-tbl-routes-cell">
                ${extras.visibleApproved.map((item) => `<span class="badge badge-ok mono">${esc(item.label)}</span>`).join('')}
                ${extras.overflowApprovedCount > 0 ? `<span class="badge badge-neutral mono">+${extras.overflowApprovedCount}</span>` : ''}
                ${pending
                  .map(
                    (cidr) =>
                      `<button type="button" class="btn btn-primary btn-sm" data-inline-approve-node="${esc(n.id)}" data-inline-approve-cidr="${esc(cidr)}" ${isApprovingAll ? 'disabled' : ''}>✓ 批准 ${esc(cidr)}</button>`
                  )
                  .join('')}
                ${!extras.visibleApproved.length && !pending.length ? '<span class="muted">直连节点</span>' : ''}
              </div>
            </td>
            <td>
              <div class="table-actions">
                <button type="button" class="btn btn-tonal btn-sm" data-route-node="${esc(n.id)}" data-route-node-tab="overview">详情</button>
                <button type="button" class="btn btn-ghost btn-sm" data-route-node="${esc(n.id)}" data-route-node-tab="routing">路由${pending.length ? ` (${pending.length})` : ''}</button>
                <div class="popover-wrap">
                  <button type="button" class="btn btn-ghost btn-sm btn-icon" data-popover-trigger aria-label="更多操作">
                    ${ICONS.more}
                  </button>
                  <div class="popover-menu" role="menu">
                    <button type="button" class="popover-item" data-rename-node="${esc(n.id)}">重命名设备</button>
                    ${n.ipv6 ? `<button type="button" class="popover-item" data-copy-ip="${esc(n.ipv6)}">复制 IPv6</button>` : ''}
                    ${linkedVps?.publicIp ? `<button type="button" class="popover-item" data-copy-ip="${esc(linkedVps.publicIp)}">复制公网 IP</button>` : ''}
                    ${n.ipv6 || linkedVps?.publicIp ? '<div class="popover-sep"></div>' : ''}
                    <button type="button" class="popover-item danger" data-delete-node="${esc(n.id)}">移除设备</button>
                  </div>
                </div>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    return `
      <section class="bento-card mesh-table-card">
        <div class="table-wrap mesh-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>设备名称</th>
                <th>所属用户</th>
                <th>Tailscale IP</th>
                <th>状态</th>
                <th>子网与出口路由</th>
                <th class="mesh-col-right">操作</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </section>
    `;
  }

  function renderStage() {
    const stageEl = containerEl.querySelector('#mesh-stage');
    if (!stageEl) return;
    const list = filteredNodes();

    if (!list.length) {
      stageEl.innerHTML = `
        <section class="bento-card">
          ${emptyStateHtml({
            title: '没有匹配的组网设备',
            desc: '切换到「密钥管理」签发 Pre-Auth Key，即可获取 6 平台一键接入命令。',
            actionHtml:
              state.filter !== 'all' || state.search
                ? '<button type="button" class="btn btn-tonal btn-sm" id="btn-reset-mesh-filter">重置筛选条件</button>'
                : '<button type="button" class="btn btn-primary btn-sm" id="btn-empty-preauth">+ 生成接入密钥</button>',
          })}
        </section>
      `;
      stageEl.querySelector('#btn-reset-mesh-filter')?.addEventListener('click', () => {
        state.search = '';
        const input = containerEl.querySelector('#mesh-search');
        if (input) input.value = '';
        setFilter('all');
      });
      stageEl.querySelector('#btn-empty-preauth')?.addEventListener('click', () => {
        setActiveTab('keys', { animate: true, focusCreateKeyForm: true });
      });
      return;
    }

    stageEl.innerHTML =
      state.viewMode === 'table'
        ? renderDeviceTable(list)
        : `<div class="bento-grid-3 mesh-cards-grid">${list.map(renderDeviceCard).join('')}</div>`;

    paginateElements(
      stageEl,
      '.bento-grid-3 > article, .bento-grid-2 > article, tbody > tr[data-row-id]',
      'mesh-devices',
      pageMemory,
      'Mesh 设备分页'
    );
    bindStageEvents(stageEl);
    bindPopoverMenus(stageEl);

    if (state.didInitialAnimate) {
      stageEl.querySelectorAll('.reveal-item').forEach((el) => el.classList.add('revealed'));
    }
  }

  function bindStageEvents(stageEl) {
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];

    stageEl.querySelectorAll('[data-copy-slot]').forEach((slot) => {
      const triggerCopy = async () => {
        const val = slot.getAttribute('data-copy-slot');
        if (!val) return;
        const ok = await copyText(val, `已复制 ${val}`);
        if (!ok) return;
        const fb = slot.querySelector('[data-copy-feedback]');
        if (fb) {
          if (fb._resetTimer) clearTimeout(fb._resetTimer);
          const origHtml = fb.dataset.origHtml || fb.innerHTML;
          fb.dataset.origHtml = origHtml;
          fb.className = 'mesh-card-ip-copy text-ok';
          fb.innerHTML = `${ICONS.check} <span>已复制</span>`;
          fb._resetTimer = setTimeout(() => {
            fb.className = 'mesh-card-ip-copy';
            fb.innerHTML = origHtml;
          }, 1500);
        }
      };
      slot.addEventListener('click', (e) => {
        if (e.target.closest('[data-copy-ip]')) return;
        triggerCopy();
      });
      slot.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          triggerCopy();
        }
      });
    });

    stageEl.querySelectorAll('[data-copy-ip]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const text = el.getAttribute('data-copy-ip');
        if (text) copyText(text, `已复制 ${text}`);
      });
    });

    stageEl.querySelectorAll('[data-inline-approve-node]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nodeId = btn.getAttribute('data-inline-approve-node');
        const cidr = btn.getAttribute('data-inline-approve-cidr');
        if (nodeId && cidr) {
          handleInlineApprove(nodeId, [cidr], `${nodeId}::${cidr}`);
        }
      });
    });

    stageEl.querySelectorAll('[data-inline-approve-all]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nodeId = btn.getAttribute('data-inline-approve-all');
        const node = nodes.find((n) => String(n.id) === String(nodeId));
        if (node && Array.isArray(node.pendingRoutes) && node.pendingRoutes.length) {
          handleInlineApprove(nodeId, node.pendingRoutes, `${nodeId}::__all__`);
        }
      });
    });

    stageEl.querySelectorAll('[data-route-node]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-route-node');
        const initialTab = btn.getAttribute('data-route-node-tab') || 'overview';
        const node = nodes.find((n) => String(n.id) === String(id));
        if (node) openNodeRouteDrawer(node, { initialTab });
      });
    });

    stageEl.querySelectorAll('[data-rename-node]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-rename-node');
        const node = nodes.find((n) => String(n.id) === String(id));
        if (node) openRenameModal(node);
      });
    });

    stageEl.querySelectorAll('[data-delete-node]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-delete-node');
        const node = nodes.find((n) => String(n.id) === String(id));
        if (!node) return;
        const ok = await confirmAction({
          title: `从 Headscale 移除设备「${node.givenName || node.name}」？`,
          message: `移除后该设备（${node.ipv4 || node.name}）将立即失去 Mesh 私有网络访问权限，需重新认证才能加入。`,
          confirmLabel: '确认移除',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiDelete(`/api/mesh/nodes/${encodeURIComponent(node.id)}`);
          toast(`已移除设备「${node.givenName || node.name}」`, 'ok');
          await fetchOverview(true);
        } catch (err) {
          toast(err?.message || '移除设备失败', 'danger');
        }
      });
    });
  }

  /* ============================================================================
   * Tab 3: First-Class Pre-Auth Keys Workspace
   * ============================================================================ */
  function renderKeysForm() {
    const formHost = containerEl.querySelector('#mesh-keys-form-host');
    if (!formHost) return;
    const d = state.data || {};
    const users = Array.isArray(d.users) ? d.users : [];
    const defaultUser = users[0]?.name || 'default';

    // Non-destructive update when already mounted: only sync user options if needed.
    if (keysFormMounted && formHost.querySelector('#create-preauth-form')) {
      const selectEl = formHost.querySelector('select[name="user"]');
      if (selectEl && users.length) {
        const currentVal = selectEl.value;
        selectEl.innerHTML = users
          .map(
            (u) =>
              `<option value="${esc(u.name)}" ${u.name === currentVal ? 'selected' : ''}>${esc(
                u.displayName ? `${u.displayName} (${u.name})` : u.name
              )}</option>`
          )
          .join('');
      }
      return;
    }

    formHost.innerHTML = `
      <form id="create-preauth-form" class="mesh-keys-issue-card">
        <div class="mesh-keys-card-head">
          <div>
            <h3 class="mesh-keys-card-title">签发新的 Pre-Auth Key</h3>
            <div class="muted mesh-keys-form-sub">签发后将展示一次性明文密钥、6 平台即复制接入命令与扫码二维码。</div>
          </div>
        </div>

        <div class="form-grid">
          <div class="field">
            <label>所属 Headscale 用户 *</label>
            ${
              users.length
                ? `<select name="user">
                    ${users
                      .map(
                        (u) =>
                          `<option value="${esc(u.name)}">${esc(u.displayName ? `${u.displayName} (${u.name})` : u.name)}</option>`
                      )
                      .join('')}
                  </select>`
                : `<input name="user" required value="${esc(defaultUser)}" placeholder="default" />`
            }
          </div>

          <div class="field">
            <label>ACL Tags（可选，逗号分隔）</label>
            <input name="aclTags" class="mono" placeholder="tag:server, tag:subnet" />
          </div>

          <div class="field field-full">
            <label>密钥有效期</label>
            <div class="seg-control mesh-exp-seg">
              <button type="button" data-exp-hours="1">1 小时</button>
              <button type="button" class="active" data-exp-hours="24">24 小时</button>
              <button type="button" data-exp-hours="168">7 天</button>
              <button type="button" data-exp-hours="720">30 天</button>
            </div>
            <input type="hidden" name="expirationHours" value="24" />
          </div>

          <div class="field-inline">
            <div>
              <div>可复用 (Reusable)</div>
              <div class="muted mesh-field-hint">允许接入多台设备</div>
            </div>
            <label class="switch">
              <input name="reusable" type="checkbox" />
              <span class="switch-thumb"></span>
            </label>
          </div>

          <div class="field-inline">
            <div>
              <div>临时节点 (Ephemeral)</div>
              <div class="muted mesh-field-hint">离线后自动清理</div>
            </div>
            <label class="switch">
              <input name="ephemeral" type="checkbox" />
              <span class="switch-thumb"></span>
            </label>
          </div>
        </div>

        <div class="mesh-keys-form-foot">
          <button type="submit" class="btn btn-primary" id="btn-gen-preauth">🔑 立即生成接入密钥与 6 平台命令</button>
        </div>
      </form>
    `;

    keysFormMounted = true;
    const form = formHost.querySelector('#create-preauth-form');
    const expInput = form.querySelector('[name="expirationHours"]');

    form.querySelectorAll('[data-exp-hours]').forEach((btn) => {
      btn.addEventListener('click', () => {
        expInput.value = btn.getAttribute('data-exp-hours');
        form.querySelectorAll('[data-exp-hours]').forEach((b) => b.classList.toggle('active', b === btn));
        bindSegmentedIndicators(form);
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const user = String(fd.get('user') || '').trim();
      const expirationHours = Number(fd.get('expirationHours') || 24);
      const reusable = form.querySelector('[name="reusable"]').checked;
      const ephemeral = form.querySelector('[name="ephemeral"]').checked;
      const aclTags = String(fd.get('aclTags') || '')
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const btn = form.querySelector('#btn-gen-preauth');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '正在签发密钥…';
      }
      try {
        const res = await apiPost('/api/mesh/preauthkeys', {
          user,
          reusable,
          ephemeral,
          expirationHours,
          aclTags,
        });
        const createdKey = res?.preAuthKey?.key || '';
        const ctrlUrl = res?.controlUrl || state.data?.controlUrl || 'https://headscale.example.com';
        const commands = { ...buildFallbackCommands(ctrlUrl, createdKey), ...(res?.commands || {}) };

        lastGeneratedPreAuthResult = {
          key: createdKey,
          controlUrl: ctrlUrl,
          commands,
          meta: res?.preAuthKey || {},
          activeCmdTab: 'linux',
        };

        renderGeneratedKeyPanel();
        toast('Pre-Auth Key 已生成，请及时复制保存', 'ok');
        // Refresh history list & metrics in background without clearing #preauth-result-panel
        await refreshKeysAfterMutation();
      } catch (err) {
        toast(err?.message || '生成 Pre-Auth Key 失败', 'danger');
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '🔑 立即生成接入密钥与 6 平台命令';
        }
      }
    });

    bindSegmentedIndicators(form);
  }

  function renderGeneratedKeyPanel() {
    const panelEl = containerEl.querySelector('#preauth-result-panel');
    if (!panelEl) return;

    if (!lastGeneratedPreAuthResult) {
      panelEl.classList.remove('is-issued');
      panelEl.hidden = true;
      panelEl.innerHTML = '';
      return;
    }

    const tabs = [
      ['linux', 'Linux'],
      ['macos', 'macOS'],
      ['windows', 'Windows PowerShell'],
      ['docker', 'Docker'],
      ['subnetRouter', '子网路由器'],
      ['exitNode', '出口节点'],
    ];
    const { key, controlUrl, commands, meta } = lastGeneratedPreAuthResult;
    const activeCmdTab = lastGeneratedPreAuthResult.activeCmdTab || 'linux';
    const cmdText = commands[activeCmdTab] || '';

    let qrSvg = '';
    try {
      qrSvg = renderQrSvg(cmdText || controlUrl, 148);
    } catch {
      qrSvg = '<div class="muted mesh-qr-fallback">二维码不可用</div>';
    }

    panelEl.classList.add('is-issued');
    panelEl.hidden = false;
    panelEl.innerHTML = `
      <div class="mesh-keys-card-head">
        <div>
          <h3 class="mesh-keys-card-title text-ok">✓ 接入密钥已签发（仅本次展示原文）</h3>
          ${meta?.expiration ? `<span class="muted mono">有效期至 ${esc(fmtDate(meta.expiration))}</span>` : ''}
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-dismiss-preauth-result" title="已保存完毕，收起此明文面板">收起明文</button>
      </div>

      <div class="mesh-keys-raw-box">
        <code class="mesh-keys-raw-code">${esc(key || '(未返回明文密钥)')}</code>
        <button type="button" class="btn btn-primary btn-sm" id="btn-copy-raw-key">复制密钥</button>
      </div>

      <div class="text-warn mesh-preauth-warn">
        ⚠ 安全提示：离开组网页面或点击“收起明文”后系统不再提供原文查询；吊销其他历史密钥不会影响此面板展示。
      </div>

      <div class="mesh-keys-cmd-tabs">
        <div class="seg-control">
          ${tabs
            .map(
              ([id, label]) =>
                `<button type="button" class="${activeCmdTab === id ? 'active' : ''}" data-cmd-tab="${id}">${esc(label)}</button>`
            )
            .join('')}
        </div>
      </div>

      <div class="mesh-keys-cmd-body">
        <div class="mesh-keys-cmd-code-col">
          <pre class="code-block">${esc(cmdText)}</pre>
          <div class="mesh-keys-cmd-actions">
            <button type="button" class="btn btn-primary btn-sm" id="btn-copy-cmd">复制当前平台命令</button>
            <button type="button" class="btn btn-tonal btn-sm" id="btn-copy-ctrl-url">复制 Control URL</button>
          </div>
        </div>
        <div class="mesh-keys-qr-col">
          <div class="qr-frame">${qrSvg}</div>
          <div class="muted">扫码接入</div>
        </div>
      </div>
    `;

    bindSegmentedIndicators(panelEl);

    panelEl.querySelector('#btn-dismiss-preauth-result')?.addEventListener('click', () => {
      lastGeneratedPreAuthResult = null;
      renderGeneratedKeyPanel();
    });
    panelEl.querySelector('#btn-copy-raw-key')?.addEventListener('click', () => copyText(key, 'Pre-Auth Key 已复制'));
    panelEl.querySelector('#btn-copy-cmd')?.addEventListener('click', () => copyText(cmdText, '接入命令已复制'));
    panelEl.querySelector('#btn-copy-ctrl-url')?.addEventListener('click', () => copyText(controlUrl, 'Control URL 已复制'));
    panelEl.querySelectorAll('[data-cmd-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!lastGeneratedPreAuthResult) return;
        lastGeneratedPreAuthResult.activeCmdTab = btn.getAttribute('data-cmd-tab') || 'linux';
        renderGeneratedKeyPanel();
      });
    });
  }

  function renderKeysHistory() {
    const historyHost = containerEl.querySelector('#mesh-keys-history-host');
    if (!historyHost) return;
    const d = state.data || {};
    const users = Array.isArray(d.users) ? d.users : [];
    const existingKeys = Array.isArray(d.preAuthKeys) ? d.preAuthKeys : [];
    const defaultUser = users[0]?.name || 'default';

    const totalBadge = containerEl.querySelector('#mesh-keys-total-badge');
    if (totalBadge) totalBadge.textContent = `${existingKeys.length} 条记录`;

    const keysRowsHtml = existingKeys.length
      ? existingKeys
          .map((k) => {
            const isExpired = Boolean(k.expired) || (k.expiration && Date.parse(k.expiration) < Date.now());
            const isUsedOneShot = Boolean(k.used) && !k.reusable;
            const active = !isExpired && !isUsedOneShot;
            const statusHtml = isExpired
              ? badgeHtml('已过期', 'neutral')
              : isUsedOneShot
                ? badgeHtml('已使用', 'neutral')
                : badgeHtml('有效', 'ok');
            return `
              <tr data-row-id="${esc(String(k.id || ''))}">
                <td><span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(String(k.id || '').slice(0, 12))}</span></td>
                <td>${esc(k.user || '—')}</td>
                <td>
                  <div class="mesh-key-tags-cell">
                    ${k.reusable ? badgeHtml('可复用', 'accent') : badgeHtml('一次性', 'neutral')}
                    ${k.ephemeral ? badgeHtml('临时', 'warn') : ''}
                    ${(Array.isArray(k.aclTags) ? k.aclTags : []).map((t) => `<span class="badge badge-neutral">${esc(t)}</span>`).join('')}
                  </div>
                </td>
                <td>${statusHtml}</td>
                <td class="muted mono mesh-key-exp-cell">${k.expiration ? esc(fmtDate(k.expiration)) : '—'}</td>
                <td class="mesh-col-right">
                  ${
                    active
                      ? `<button type="button" class="btn btn-danger btn-sm" data-expire-key-id="${esc(k.id)}" data-expire-key-user="${esc(k.user || defaultUser)}">吊销</button>`
                      : '<span class="muted">—</span>'
                  }
                </td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="6" class="muted mesh-keys-empty-cell">暂无历史 Pre-Auth Key 记录</td></tr>';

    historyHost.innerHTML = `
      <div class="table-wrap mesh-keys-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Key ID</th>
              <th>用户</th>
              <th>属性 / Tags</th>
              <th>状态</th>
              <th>到期时间</th>
              <th class="mesh-col-right">操作</th>
            </tr>
          </thead>
          <tbody>${keysRowsHtml}</tbody>
        </table>
      </div>
    `;

    // Pagination mounts directly on #mesh-keys-history-host (outside .table-wrap overflow)
    // and only selects real data rows carrying data-row-id.
    paginateElements(historyHost, 'tbody > tr[data-row-id]', 'mesh-keys', pageMemory, '接入密钥分页');

    historyHost.querySelectorAll('[data-expire-key-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const keyId = btn.getAttribute('data-expire-key-id');
        const user = btn.getAttribute('data-expire-key-user');
        const ok = await confirmAction({
          title: '提前吊销该 Pre-Auth Key？',
          message: '吊销后新设备将无法再使用此密钥加入网络（已加入的设备不受影响）。',
          confirmLabel: '确认吊销',
          danger: true,
        });
        if (!ok) return;
        btn.disabled = true;
        btn.textContent = '吊销中…';
        try {
          await apiPost('/api/mesh/preauthkeys/expire', { user, keyId });
          toast('已吊销该 Pre-Auth Key', 'ok');
          // Local refresh only: preserves #preauth-result-panel plaintext key intact!
          await refreshKeysAfterMutation();
        } catch (err) {
          toast(err?.message || '吊销密钥失败', 'danger');
          btn.disabled = false;
          btn.textContent = '吊销';
        }
      });
    });
  }

  function renderKeysWorkspace() {
    renderKeysForm();
    // Preserve active result panel if already rendered; re-hydrate if retained in module state.
    const panelEl = containerEl.querySelector('#preauth-result-panel');
    if (lastGeneratedPreAuthResult && panelEl && panelEl.hidden) {
      renderGeneratedKeyPanel();
    } else if (!lastGeneratedPreAuthResult && panelEl && !panelEl.hidden) {
      renderGeneratedKeyPanel();
    }
    renderKeysHistory();
  }

  function renderAll() {
    if (destroyed) return;
    if (!shellMounted) mountShell();
    renderHeader();
    renderKpis();
    syncFilterCounts();
    renderPendingBanner();
    renderStage();
    renderKeysWorkspace();

    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    mountTopology(nodes);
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

  function openRenameModal(node, { onRenamed } = {}) {
    const initialName = node.givenName || node.name || '';
    const initialCheck = validateHeadscaleDnsName(initialName);

    const contentHtml = `
      <form id="mesh-rename-form" class="mesh-rename-form">
        <div class="mesh-inset-card">
          <div class="mesh-inset-row">
            <span class="mesh-inset-key">原始设备主机名</span>
            <span class="mesh-inset-val"><code class="mono">${esc(node.name || '—')}</code></span>
          </div>
          <div class="mesh-inset-row">
            <span class="mesh-inset-key">Tailscale IPv4</span>
            <span class="mesh-inset-val"><code class="mono">${esc(node.ipv4 || '—')}</code></span>
          </div>
          ${
            node.linkedVps?.publicIp
              ? `<div class="mesh-inset-row">
                  <span class="mesh-inset-key">关联 VPS 公网 IP</span>
                  <span class="mesh-inset-val"><code class="mono">${esc(node.linkedVps.publicIp)}</code></span>
                </div>`
              : ''
          }
        </div>
        <div class="field">
          <label>新自定义名称 (givenName) *</label>
          <input id="mesh-rename-input" name="name" required class="mono" autocomplete="off" spellcheck="false" value="${esc(initialName)}" placeholder="例如：home-gateway" />
          <div id="mesh-rename-rule-box" class="mesh-rename-rule-hint ${initialCheck.valid ? 'is-valid' : 'is-invalid'}">
            <span id="mesh-rename-rule-msg">${initialCheck.valid ? '✓' : '⚠'} ${esc(initialCheck.reason)}</span>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-apply-dns-suggest" hidden></button>
          </div>
          <span class="hint">修改仅更新 Headscale 显示名称与 MagicDNS 主机名，不会改动设备本地原始主机名（${esc(node.name || '—')}）。</span>
        </div>
        <div class="modal-foot mesh-rename-foot">
          <button type="button" class="btn btn-tonal" id="btn-cancel-rename">取消</button>
          <button type="submit" class="btn btn-primary" id="btn-submit-rename" ${initialCheck.valid ? '' : 'disabled'}>保存新名称</button>
        </div>
      </form>
    `;

    openModal({
      title: `重命名设备 · ${node.givenName || node.name}`,
      width: 460,
      contentHtml,
      onMount(modalEl) {
        const form = modalEl.querySelector('#mesh-rename-form');
        const input = modalEl.querySelector('#mesh-rename-input');
        const ruleBox = modalEl.querySelector('#mesh-rename-rule-box');
        const ruleMsg = modalEl.querySelector('#mesh-rename-rule-msg');
        const suggestBtn = modalEl.querySelector('#btn-apply-dns-suggest');
        const submitBtn = modalEl.querySelector('#btn-submit-rename');

        const syncRule = () => {
          const check = validateHeadscaleDnsName(input?.value || '');
          if (ruleBox) {
            ruleBox.classList.toggle('is-valid', check.valid);
            ruleBox.classList.toggle('is-invalid', !check.valid);
          }
          if (ruleMsg) {
            ruleMsg.textContent = `${check.valid ? '✓' : '⚠'} ${check.reason}`;
          }
          if (suggestBtn) {
            if (!check.valid && check.suggested && check.suggested !== String(input?.value || '').trim()) {
              suggestBtn.hidden = false;
              suggestBtn.textContent = `转为 ${check.suggested}`;
              suggestBtn.dataset.suggested = check.suggested;
            } else {
              suggestBtn.hidden = true;
            }
          }
          if (submitBtn) submitBtn.disabled = !check.valid;
          return check;
        };

        input?.addEventListener('input', syncRule);
        suggestBtn?.addEventListener('click', () => {
          if (input && suggestBtn.dataset.suggested) {
            input.value = suggestBtn.dataset.suggested;
            syncRule();
            input.focus();
          }
        });

        modalEl.querySelector('#btn-cancel-rename')?.addEventListener('click', () => closeModal(false));

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const newName = String(new FormData(form).get('name') || '').trim();
          const check = validateHeadscaleDnsName(newName);
          if (!check.valid) {
            toast(check.reason, 'warn');
            return;
          }
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = '提交中…';
          }
          try {
            await apiPost(`/api/mesh/nodes/${encodeURIComponent(node.id)}/rename`, { name: newName });
            toast(`设备已更名为「${newName}」`, 'ok');
            closeModal(false);
            await fetchOverview(true);
            if (typeof onRenamed === 'function') {
              const updated = (state.data?.nodes || []).find((x) => String(x.id) === String(node.id));
              if (updated) onRenamed(updated);
            }
          } catch (err) {
            toast(err?.message || '修改设备名称失败', 'danger');
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = '保存新名称';
            }
          }
        });

        syncRule();
        input?.focus();
        input?.select();
      },
    });
  }

  function renderIpTypeBadge(item) {
    if (item.type === 'tailscale_v4') return badgeHtml(item.label || 'Tailscale IPv4', 'accent');
    if (item.type === 'tailscale_v6') return badgeHtml(item.label || 'Tailscale IPv6', 'indigo');
    if (item.type === 'public_ip') return badgeHtml(item.label || '关联公网 IP', 'ok');
    if (item.type === 'subnet') {
      return `${badgeHtml(item.label || '子网网段', 'neutral')} ${item.approved ? badgeHtml('已审批', 'ok') : badgeHtml('待审批', 'warn')}`;
    }
    return badgeHtml(item.label || 'IP', 'neutral');
  }

  /* ============================================================================
   * Node Detail Drawer (3 Sub-Tabs + In-Place Refresh, Zero Drawer Reopen)
   * ============================================================================ */
  function openNodeRouteDrawer(node, { initialTab = 'overview' } = {}) {
    if (typeof activeDrawerCleanup === 'function') {
      activeDrawerCleanup();
      activeDrawerCleanup = null;
    }

    let currentNode = node;
    let activeSubTab = ['overview', 'routing', 'diagnose'].includes(initialTab) ? initialTab : 'overview';
    let routingController = null;
    let closingConfirmed = false;

    const buildHeroHtml = (n) => {
      const displayName = n.givenName || n.name || 'unnamed';
      const rawHostname = n.name || displayName;
      const visual = detectDeviceVisual(n);
      return `
        <div class="mesh-drawer-hero">
          <div class="mesh-drawer-hero-left">
            <div class="icon-tile os-brand-tile tone-${visual.tone} is-os-${esc(visual.id)}" title="${esc(visual.role)}">${visual.icon}</div>
            <div class="mesh-drawer-hero-id">
              <div class="mesh-name-row">
                <strong class="mesh-given-name truncate">${esc(displayName)}</strong>
                <button
                  type="button"
                  class="mesh-rename-btn"
                  id="btn-drawer-quick-rename"
                  title="修改设备自定义名称"
                >
                  ${ICONS.edit} <span>重命名</span>
                </button>
              </div>
              <div class="mesh-hostname-line">
                <span class="mesh-hostname-label">设备名:</span>
                <code class="mesh-hostname-val">${esc(rawHostname)}</code>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm mesh-copy-inline"
                  data-copy-ip="${esc(rawHostname)}"
                  title="复制原始设备主机名"
                >复制</button>
              </div>
            </div>
          </div>
          <div class="mesh-drawer-hero-badges">
            ${badgeHtml(n.user || 'default', 'accent')}
            ${n.online ? badgeHtml('在线', 'ok') : badgeHtml('离线', 'neutral')}
          </div>
        </div>
      `;
    };

    const buildOverviewHtml = (n) => {
      const allIps = getNodeAllIps(n);
      const tags = Array.isArray(n.tags) ? n.tags.filter(Boolean) : [];
      const visual = detectDeviceVisual(n);
      const linkedVps = n.linkedVps || null;

      const ipRowsHtml = allIps.length
        ? allIps
            .map(
              (item) => `
                <div class="mesh-ip-list-row">
                  <div class="mesh-ip-list-left">
                    ${renderIpTypeBadge(item)}
                    <span class="mesh-ip-list-val">${esc(item.value)}</span>
                    ${
                      item.meta
                        ? `<button type="button" class="mesh-ip-pill is-domain mono" data-copy-ip="${esc(item.meta)}" title="点击复制关联域名 ${esc(item.meta)}">${esc(item.meta)}</button>`
                        : ''
                    }
                  </div>
                  <button
                    type="button"
                    class="btn btn-tonal btn-sm mesh-copy-row-btn"
                    data-copy-ip="${esc(item.value)}"
                  >
                    ${ICONS.copy} <span>复制</span>
                  </button>
                </div>
              `
            )
            .join('')
        : '<div class="mesh-ip-list-row"><span class="muted">暂无已分配的 IP 或子网网段</span></div>';

      return `
        <section class="mesh-inset-group">
          <div class="mesh-inset-header">
            <span class="mesh-inset-title">补充身份与平台信息</span>
            <span class="hn-hash-group">
              <span class="muted">Headscale ID</span>
              <span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(n.id)}</span>
            </span>
          </div>
          <div class="mesh-inset-card">
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">系统平台</span>
              <span class="mesh-inset-val">
                ${renderOsIconSvg(visual, { size: 16 })}
                <span>${esc(visual.role)}</span>
                ${n.os ? `<span class="muted mono">(${esc(n.os)})</span>` : ''}
              </span>
            </div>
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">最近活跃时间</span>
              <span class="mesh-inset-val">
                <span>${n.lastSeen ? esc(fmtDate(n.lastSeen)) : '—'}</span>
                ${n.lastSeen ? `<span class="muted">(${esc(fmtRelative(n.lastSeen))})</span>` : ''}
              </span>
            </div>
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">注册方式与密钥到期</span>
              <span class="mesh-inset-val">
                <span title="${esc(n.registerMethod || '')}">${esc(formatRegisterMethod(n.registerMethod))}</span>
                <span class="muted">· 到期 ${n.expiry ? esc(fmtDate(n.expiry)) : '无限制'}</span>
              </span>
            </div>
            ${
              linkedVps
                ? `<div class="mesh-inset-row">
                    <span class="mesh-inset-key">关联 VPS 资产</span>
                    <span class="mesh-inset-val">
                      <strong>${esc(linkedVps.name)}</strong>
                      ${linkedVps.region ? badgeHtml(linkedVps.region, 'indigo') : ''}
                      ${linkedVps.latencyMs > 0 ? `<span class="badge badge-ok mono">${esc(String(linkedVps.latencyMs))} ms</span>` : ''}
                    </span>
                  </div>`
                : ''
            }
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">ACL Tags</span>
              <span class="mesh-inset-val">
                ${
                  tags.length
                    ? tags.map((t) => `<span class="badge badge-neutral">${esc(t)}</span>`).join('')
                    : '<span class="muted">未配置 ACL Tags</span>'
                }
              </span>
            </div>
          </div>
        </section>

        <section class="mesh-inset-group">
          <div class="mesh-inset-header">
            <span class="mesh-inset-title">全部 IP 与网段清单</span>
            <span class="badge badge-neutral mono">${allIps.length} 条记录</span>
          </div>
          <div class="mesh-inset-card">
            ${ipRowsHtml}
          </div>
        </section>
      `;
    };

    const buildAdvancedRoutesHtml = (n) => {
      const allRoutes = getAllNodeRoutes(n);
      const approvedSet = new Set(Array.isArray(n.approvedRoutes) ? n.approvedRoutes : []);
      const pendingSet = new Set(Array.isArray(n.pendingRoutes) ? n.pendingRoutes : []);

      const routesListHtml = allRoutes.length
        ? allRoutes
            .map((cidr) => {
              const checked = approvedSet.has(cidr);
              const isExit = isExitRoute(cidr);
              const isPending = pendingSet.has(cidr) && !checked;
              return `
                <label class="field-inline mesh-adv-route-row ${isPending ? 'is-pending' : ''}">
                  <span class="mesh-adv-route-left">
                    <input type="checkbox" name="routes" value="${esc(cidr)}" ${checked ? 'checked' : ''} />
                    <span>
                      <strong class="mono">${esc(cidr)}</strong>
                      ${
                        isExit
                          ? '<span class="badge badge-accent">出口节点 (Exit Node)</span>'
                          : '<span class="muted">局域网子网路由</span>'
                      }
                    </span>
                  </span>
                  <span>${checked ? badgeHtml('已审批', 'ok') : badgeHtml('待审批', 'warn')}</span>
                </label>
              `;
            })
            .join('')
        : emptyStateHtml({
            title: '该设备尚未宣告任何子网或出口路由',
            desc: '如需将其作为子网路由器或出口节点，请在设备上运行 --advertise-routes 或 --advertise-exit-node 后刷新。',
          });

      return `
        <details class="mr-advanced" ${pendingSet.size ? 'open' : ''}>
          <summary class="mesh-adv-summary">
            <span>高级：原始子网与出口节点审批</span>
            ${
              pendingSet.size
                ? badgeHtml(`${pendingSet.size} 条待审批`, 'warn')
                : allRoutes.length
                  ? badgeHtml(`${approvedSet.size}/${allRoutes.length} 已批`, 'ok')
                  : ''
            }
          </summary>
          <form id="mesh-routes-form" class="mesh-adv-form">
            <div class="mesh-adv-head">
              <strong>子网路由与出口节点审批（支持放行或取消撤销）</strong>
              ${
                allRoutes.length
                  ? `<div class="mesh-adv-quick-btns">
                      <button type="button" class="btn btn-ghost btn-sm" id="btn-route-all">全选</button>
                      <button type="button" class="btn btn-ghost btn-sm" id="btn-route-subnet-only">仅保留子网</button>
                      <button type="button" class="btn btn-ghost btn-sm" id="btn-route-none">全部取消</button>
                    </div>`
                  : ''
              }
            </div>
            <div class="mesh-adv-list">
              ${routesListHtml}
            </div>
            <div class="mr-save-row">
              ${allRoutes.length ? '<button type="submit" class="btn btn-primary" id="btn-save-routes">保存路由审批</button>' : ''}
            </div>
          </form>
        </details>
      `;
    };

    const initialDisplayName = currentNode.givenName || currentNode.name || 'unnamed';
    const initialRawHostname = currentNode.name || initialDisplayName;
    const initialPendingCount = Array.isArray(currentNode.pendingRoutes) ? currentNode.pendingRoutes.length : 0;
    const initialIpCount = getNodeAllIps(currentNode).length;

    const contentHtml = `
      <div class="mesh-drawer-stack">
        <div id="mesh-drawer-hero-host">${buildHeroHtml(currentNode)}</div>

        <div class="mesh-drawer-tabs" role="tablist" aria-label="节点详情分页">
          <button
            type="button"
            role="tab"
            class="mesh-drawer-tab ${activeSubTab === 'overview' ? 'active' : ''}"
            aria-selected="${String(activeSubTab === 'overview')}"
            data-node-drawer-tab="overview"
          >
            <span>概览与 IP</span>
            <span class="mesh-tab-cnt mono" id="mesh-drawer-tab-ip-cnt">${initialIpCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="mesh-drawer-tab ${activeSubTab === 'routing' ? 'active' : ''}"
            aria-selected="${String(activeSubTab === 'routing')}"
            data-node-drawer-tab="routing"
          >
            <span>分流与路由</span>
            <span class="mesh-tab-cnt mono ${initialPendingCount > 0 ? 'is-warn' : ''}" id="mesh-drawer-tab-route-cnt">
              ${initialPendingCount > 0 ? `${initialPendingCount} 待审` : getAllNodeRoutes(currentNode).length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            class="mesh-drawer-tab ${activeSubTab === 'diagnose' ? 'active' : ''}"
            aria-selected="${String(activeSubTab === 'diagnose')}"
            data-node-drawer-tab="diagnose"
          >
            <span>选路诊断</span>
          </button>
        </div>

        <div id="mesh-drawer-panel-overview" class="mesh-drawer-panel" role="tabpanel" ${activeSubTab === 'overview' ? '' : 'hidden'}>
          <div id="mesh-drawer-overview-host">${buildOverviewHtml(currentNode)}</div>
        </div>

        <div id="mesh-drawer-panel-routing" class="mesh-drawer-panel" role="tabpanel" ${activeSubTab === 'routing' ? '' : 'hidden'}>
          <div id="mesh-drawer-routing-rules-host">${routingPanelHtml({ mode: 'rules' })}</div>
          <div id="mesh-drawer-advanced-host">${buildAdvancedRoutesHtml(currentNode)}</div>
        </div>

        <div id="mesh-drawer-panel-diagnose" class="mesh-drawer-panel" role="tabpanel" ${activeSubTab === 'diagnose' ? '' : 'hidden'}>
          <div id="mesh-drawer-diagnose-host">${routingPanelHtml({ mode: 'preview' })}</div>
        </div>

        <div class="drawer-foot mesh-drawer-foot">
          <button type="button" class="btn btn-tonal" id="btn-close-route-drawer">关闭</button>
        </div>
      </div>
    `;

    openDrawer({
      title: `设备详情 · ${initialDisplayName}`,
      subtitle: `设备名 ${initialRawHostname} · ${currentNode.ipv4 || '—'} · 用户 ${currentNode.user || 'default'}`,
      width: 760,
      contentHtml,
      onMount(drawerEl) {
        const bindCopyButtons = (root) => {
          root.querySelectorAll('[data-copy-ip]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const val = btn.getAttribute('data-copy-ip');
              if (val) copyText(val, `已复制 ${val}`);
            });
          });
        };

        const bindHeroEvents = () => {
          const heroHost = drawerEl.querySelector('#mesh-drawer-hero-host');
          if (!heroHost) return;
          bindCopyButtons(heroHost);
          heroHost.querySelector('#btn-drawer-quick-rename')?.addEventListener('click', () => {
            openRenameModal(currentNode, {
              onRenamed: (updatedNode) => {
                if (drawerEl.isConnected) updateDrawerNodeInPlace(updatedNode);
              },
            });
          });
        };

        const bindAdvancedFormEvents = () => {
          const advHost = drawerEl.querySelector('#mesh-drawer-advanced-host');
          if (!advHost) return;
          const form = advHost.querySelector('#mesh-routes-form');
          if (!form) return;

          advHost.querySelector('#btn-route-all')?.addEventListener('click', () => {
            form.querySelectorAll('input[name="routes"]').forEach((c) => (c.checked = true));
          });
          advHost.querySelector('#btn-route-subnet-only')?.addEventListener('click', () => {
            form.querySelectorAll('input[name="routes"]').forEach((c) => {
              c.checked = !isExitRoute(c.value);
            });
          });
          advHost.querySelector('#btn-route-none')?.addEventListener('click', () => {
            form.querySelectorAll('input[name="routes"]').forEach((c) => (c.checked = false));
          });

          form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const routes = Array.from(form.querySelectorAll('input[name="routes"]:checked')).map((c) => c.value);
            const btn = advHost.querySelector('#btn-save-routes');
            if (btn) {
              btn.disabled = true;
              btn.textContent = '保存中…';
            }
            try {
              await apiPost(`/api/mesh/nodes/${encodeURIComponent(currentNode.id)}/approve-routes`, { routes });
              toast(`已更新「${currentNode.givenName || currentNode.name}」的审批路由（共 ${routes.length} 条）`, 'ok');
              await fetchOverview(true);
              const refreshed = (state.data?.nodes || []).find((item) => String(item.id) === String(currentNode.id));
              if (refreshed && drawerEl.isConnected) {
                updateDrawerNodeInPlace(refreshed);
                // Keep split-routing editor's revision & approval statuses synchronized in place
                await routingController?.reload?.({ notifySuccess: false });
              }
            } catch (err) {
              toast(err?.message || '保存路由审批失败', 'danger');
              if (btn) {
                btn.disabled = false;
                btn.textContent = '保存路由审批';
              }
            }
          });
        };

        // In-place update for drawer Hero, Overview, Advanced Routes, title & tab counts (NEVER reopens drawer!)
        const updateDrawerNodeInPlace = (nextNode) => {
          if (!nextNode || !drawerEl.isConnected) return;
          currentNode = nextNode;

          const nextDisplayName = currentNode.givenName || currentNode.name || 'unnamed';
          const nextRawHostname = currentNode.name || nextDisplayName;
          const nextPendingCount = Array.isArray(currentNode.pendingRoutes) ? currentNode.pendingRoutes.length : 0;
          const nextIpCount = getNodeAllIps(currentNode).length;

          const drawerRoot = drawerEl.closest('.drawer');
          const titleEl = drawerRoot?.querySelector('.drawer-title');
          const subEl = drawerRoot?.querySelector('.drawer-sub');
          if (titleEl) titleEl.textContent = `设备详情 · ${nextDisplayName}`;
          if (subEl) {
            subEl.textContent = `设备名 ${nextRawHostname} · ${currentNode.ipv4 || '—'} · 用户 ${currentNode.user || 'default'}`;
          }

          const heroHost = drawerEl.querySelector('#mesh-drawer-hero-host');
          if (heroHost) {
            heroHost.innerHTML = buildHeroHtml(currentNode);
            bindHeroEvents();
          }

          const overviewHost = drawerEl.querySelector('#mesh-drawer-overview-host');
          if (overviewHost) {
            overviewHost.innerHTML = buildOverviewHtml(currentNode);
            bindCopyButtons(overviewHost);
          }

          const advHost = drawerEl.querySelector('#mesh-drawer-advanced-host');
          if (advHost) {
            const wasOpen = Boolean(advHost.querySelector('details.mr-advanced')?.open);
            advHost.innerHTML = buildAdvancedRoutesHtml(currentNode);
            const detailsEl = advHost.querySelector('details.mr-advanced');
            if (detailsEl && wasOpen) detailsEl.open = true;
            bindAdvancedFormEvents();
          }

          const ipCntEl = drawerEl.querySelector('#mesh-drawer-tab-ip-cnt');
          if (ipCntEl) ipCntEl.textContent = String(nextIpCount);
          const routeCntEl = drawerEl.querySelector('#mesh-drawer-tab-route-cnt');
          if (routeCntEl) {
            routeCntEl.textContent =
              nextPendingCount > 0 ? `${nextPendingCount} 待审` : String(getAllNodeRoutes(currentNode).length);
            routeCntEl.classList.toggle('is-warn', nextPendingCount > 0);
          }
        };

        const switchDrawerTab = (nextSubTab) => {
          const normalized = ['overview', 'routing', 'diagnose'].includes(nextSubTab) ? nextSubTab : 'overview';
          activeSubTab = normalized;
          drawerEl.querySelectorAll('[data-node-drawer-tab]').forEach((btn) => {
            const active = btn.getAttribute('data-node-drawer-tab') === normalized;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', String(active));
          });
          const overviewPanel = drawerEl.querySelector('#mesh-drawer-panel-overview');
          const routingPanel = drawerEl.querySelector('#mesh-drawer-panel-routing');
          const diagnosePanel = drawerEl.querySelector('#mesh-drawer-panel-diagnose');
          if (overviewPanel) overviewPanel.hidden = normalized !== 'overview';
          if (routingPanel) routingPanel.hidden = normalized !== 'routing';
          if (diagnosePanel) diagnosePanel.hidden = normalized !== 'diagnose';
          bindSegmentedIndicators(drawerEl);
        };

        drawerEl.querySelectorAll('[data-node-drawer-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            switchDrawerTab(btn.getAttribute('data-node-drawer-tab') || 'overview');
          });
        });

        const requestCloseDrawer = async () => {
          if (closingConfirmed) {
            closeDrawer(false);
            return;
          }
          if (routingController?.isDirty?.()) {
            const ok = await routingController.confirmDiscard('关闭抽屉');
            if (!ok) return;
          }
          closingConfirmed = true;
          cleanupGuard();
          closeDrawer(false);
        };

        const backdrop = document.getElementById('activeDrawerBackdrop');
        const topCloseBtn = document.getElementById('activeDrawerClose');

        const onCaptureCloseBtn = (e) => {
          if (!drawerEl.isConnected) return cleanupGuard();
          if (routingController?.isDirty?.() && !closingConfirmed) {
            e.preventDefault();
            e.stopImmediatePropagation();
            requestCloseDrawer();
          } else {
            cleanupGuard();
          }
        };

        const onCaptureBackdrop = (e) => {
          if (!drawerEl.isConnected) return cleanupGuard();
          if (e.target !== backdrop) return;
          if (routingController?.isDirty?.() && !closingConfirmed) {
            e.preventDefault();
            e.stopImmediatePropagation();
            requestCloseDrawer();
          } else {
            cleanupGuard();
          }
        };

        const onCaptureEsc = (e) => {
          if (!drawerEl.isConnected) return cleanupGuard();
          if (e.key !== 'Escape' || e.defaultPrevented) return;
          if (document.querySelector('#modalHost .modal-backdrop:not(.closing)')) return;
          if (routingController?.isDirty?.() && !closingConfirmed) {
            e.preventDefault();
            e.stopImmediatePropagation();
            requestCloseDrawer();
          } else {
            cleanupGuard();
          }
        };

        const cleanupGuard = () => {
          topCloseBtn?.removeEventListener('click', onCaptureCloseBtn, true);
          backdrop?.removeEventListener('click', onCaptureBackdrop, true);
          window.removeEventListener('keydown', onCaptureEsc, true);
          if (activeDrawerCleanup === cleanupGuard) activeDrawerCleanup = null;
        };

        activeDrawerCleanup = cleanupGuard;
        topCloseBtn?.addEventListener('click', onCaptureCloseBtn, true);
        backdrop?.addEventListener('click', onCaptureBackdrop, true);
        window.addEventListener('keydown', onCaptureEsc, true);

        drawerEl.querySelector('#btn-close-route-drawer')?.addEventListener('click', requestCloseDrawer);

        bindHeroEvents();
        bindCopyButtons(drawerEl.querySelector('#mesh-drawer-overview-host'));
        bindAdvancedFormEvents();
        bindSegmentedIndicators(drawerEl);

        // Mount rules editor inside "分流与路由" tab (in-place update on save!)
        const rulesHost = drawerEl.querySelector('#mesh-drawer-routing-rules-host');
        if (rulesHost) {
          mountRoutingPanel(
            rulesHost,
            currentNode,
            async () => {
              await fetchOverview(true);
              const refreshed = (state.data?.nodes || []).find((item) => String(item.id) === String(currentNode.id));
              if (refreshed && drawerEl.isConnected) {
                updateDrawerNodeInPlace(refreshed);
              }
            },
            { mode: 'rules' }
          ).then((ctrl) => {
            routingController = ctrl;
          });
        }

        // Mount routing preview diagnostics inside "选路诊断" tab
        const diagnoseHost = drawerEl.querySelector('#mesh-drawer-diagnose-host');
        if (diagnoseHost) {
          mountRoutingPanel(diagnoseHost, currentNode, null, { mode: 'preview' });
        }
      },
    });
  }

  await fetchOverview(false);

  return () => {
    destroyed = true;
    lastGeneratedPreAuthResult = null;
    clearTimeout(searchTimer);
    if (typeof activeDrawerCleanup === 'function') {
      activeDrawerCleanup();
      activeDrawerCleanup = null;
    }
    if (typeof segCleanup === 'function') segCleanup();
    window.removeEventListener('homenet:theme-change', onThemeChange);
  };
}
