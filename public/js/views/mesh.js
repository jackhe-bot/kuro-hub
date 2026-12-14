import {paginateElements} from '../pagination.js';
import { routingPanelHtml, mountRoutingPanel } from '../mesh-routing.js';
import { apiGet, apiPost, apiDelete } from '../api.js';
import { store } from '../state.js';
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
  copyText,
  badgeHtml,
  emptyStateHtml,
  skeletonCardsHtml,
  ringGaugeSvg,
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
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" width="13" height="13" style="animation:hnhSpin 0.8s linear infinite;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>',
  grid:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="14" height="14"><rect x="3" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8"/></svg>',
  list:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="14" height="14"><line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
  route:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg>',
  key:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>',
  mesh:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M10.8 7.2L6.2 16.8M13.2 7.2l4.6 9.6M7.5 19h9"/></svg>',
  router:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 17h.01M10 17h.01M16 17h2"/><path d="M8 13V8M16 13V6"/><path d="M5.5 7.5a3.5 3.5 0 0 1 5 0M13 5a4.2 4.2 0 0 1 6 0"/></svg>',
  laptop:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>',
  desktop:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  phone:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
  container:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  linux:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="19" height="19"><rect x="3" y="4" width="18" height="16" rx="2"/><polyline points="7 9 11 12 7 15"/><line x1="13" y1="15" x2="17" y2="15"/></svg>',
};

function isExitRoute(cidr) {
  return cidr === '0.0.0.0/0' || cidr === '::/0';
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

function getAllNodeRoutes(node) {
  const set = new Set([
    ...(Array.isArray(node?.availableRoutes) ? node.availableRoutes : []),
    ...(Array.isArray(node?.approvedRoutes) ? node.approvedRoutes : []),
    ...(Array.isArray(node?.pendingRoutes) ? node.pendingRoutes : []),
  ]);
  return Array.from(set);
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

const MESH_TAB_KEY = 'homenet.meshActiveTab';
let lastMeshTab = (() => {
  try {
    return sessionStorage.getItem(MESH_TAB_KEY) === 'topology' ? 'topology' : 'devices';
  } catch {
    return 'devices';
  }
})();

export async function renderView(containerEl, ctx = {}) {
  const pageMemory={};
  let destroyed = false;
  let shellMounted = false;
  let segCleanup = null;
  let searchTimer = null;
  let isComposing = false;
  let highlightTimer = null;

  const state = {
    data: null,
    search: '',
    filter: 'all', // all | online | offline | routes | pending | exit
    activeTab: lastMeshTab, // devices | topology
    viewMode: localStorage.getItem('homenet.meshViewMode') === 'table' ? 'table' : 'card',
    highlightedNodeId: null,
    approvingKeys: new Set(),
    loading: true,
    error: null,
    didInitialAnimate: false,
  };

  containerEl.innerHTML = `${skeletonCardsHtml(4, 'kpi')}${skeletonCardsHtml(6, 'card')}`;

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
      if (state.data?.status !== 'error') {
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
      renderAll();
      if (silent && typeof ctx?.refreshOverview === 'function') {
        ctx.refreshOverview().catch(() => {});
      }
    } catch (err) {
      if (destroyed) return;
      state.loading = false;
      state.error = err?.message || '获取 Headscale 状态失败';
      shellMounted = false;
      renderError();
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

  function getSummary() {
    const d = state.data || {};
    const nodes = Array.isArray(d.nodes) ? d.nodes : [];
    const preAuthKeys = Array.isArray(d.preAuthKeys) ? d.preAuthKeys : [];
    const base = d.summary || {};
    const online = base.online ?? nodes.filter((n) => n.online).length;
    const total = base.total ?? nodes.length;
    const approvedRoutes = base.approvedRoutes ?? nodes.reduce((a, n) => a + (n.approvedRoutes?.length || 0), 0);
    const pendingRoutes = base.pendingRoutes ?? nodes.reduce((a, n) => a + (n.pendingRoutes?.length || 0), 0);
    const activeKeys =
      base.activeKeys ?? preAuthKeys.filter((k) => !k.expired && (!k.used || k.reusable)).length;
    const pendingDeviceCount = nodes.filter((n) => (n.pendingRoutes?.length || 0) > 0).length;
    const exitCount = nodes.filter((n) => n.hasExitNode || getAllNodeRoutes(n).some(isExitRoute)).length;
    return {
      total,
      online,
      offline: base.offline ?? Math.max(0, total - online),
      approvedRoutes,
      pendingRoutes,
      activeKeys,
      pendingDeviceCount,
      exitCount,
      usersCount: Array.isArray(d.users) ? d.users.length : 0,
    };
  }

  function filteredNodes() {
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
    const q = state.search.trim().toLowerCase();
    return nodes.filter((n) => {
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
  }

  function mountShell() {
    const isTopo = state.activeTab === 'topology';
    containerEl.innerHTML = `
      <section class="bento-card" id="mesh-header-host"></section>

      <section class="bento-grid-4" id="mesh-kpi-host"></section>

      <div id="mesh-tab-panel-devices" class="mesh-tab-panel" role="tabpanel" aria-label="设备列表" ${isTopo ? 'hidden' : ''}>
        <div id="mesh-pending-banner"></div>

        <section class="bento-card" style="padding:14px 18px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div class="toolbar-group" style="flex:1;min-width:240px;">
              <div class="search-box">
                ${ICONS.search}
                <input id="mesh-search" type="search" autocomplete="off" placeholder="搜索自定义名、设备名、用户、虚拟/公网 IP、域名或子网…" value="${esc(state.search)}" />
              </div>
              <div class="filter-pills">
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
            </div>
            <div class="seg-control" id="mesh-view-seg">
              <button type="button" class="${state.viewMode === 'card' ? 'active' : ''}" data-mesh-view="card" style="display:inline-flex;align-items:center;gap:5px;">
                ${ICONS.grid} <span>卡片</span>
              </button>
              <button type="button" class="${state.viewMode === 'table' ? 'active' : ''}" data-mesh-view="table" style="display:inline-flex;align-items:center;gap:5px;">
                ${ICONS.list} <span>紧凑列表</span>
              </button>
            </div>
          </div>
        </section>

        <div id="mesh-stage"></div>
      </div>

      <div id="mesh-tab-panel-topology" class="mesh-tab-panel" role="tabpanel" aria-label="拓扑画布" ${isTopo ? '' : 'hidden'}>
        <section class="bento-card" id="mesh-topo-card">
          <div class="section-head" style="margin-bottom:14px;" id="mesh-topo-head">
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
    `;

    shellMounted = true;
    bindShellEvents();
    rebindSegments(containerEl);
  }

  function setActiveTab(nextTab, { animate = true } = {}) {
    const normalized = nextTab === 'topology' ? 'topology' : 'devices';
    if (state.activeTab === normalized) return;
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
    if (devicesPanel) devicesPanel.hidden = normalized !== 'devices';
    if (topoPanel) topoPanel.hidden = normalized !== 'topology';

    const activePanel = normalized === 'topology' ? topoPanel : devicesPanel;
    if (animate && activePanel) {
      activePanel.classList.remove('is-panel-swap');
      void activePanel.offsetWidth;
      activePanel.classList.add('is-panel-swap');
      activePanel.addEventListener(
        'animationend',
        () => activePanel.classList.remove('is-panel-swap'),
        { once: true }
      );
    }

    if (normalized === 'topology') {
      const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];
      mountTopology(nodes);
    } else {
      rebindSegments(containerEl);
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
      renderStage();
    });
    searchEl?.addEventListener('input', (e) => {
      state.search = e.target.value;
      if (isComposing) return;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (!destroyed) renderStage();
      }, 140);
    });

    containerEl.querySelectorAll('[data-mesh-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setFilter(btn.getAttribute('data-mesh-filter') || 'all');
      });
    });

    containerEl.querySelectorAll('[data-mesh-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mesh-view') || 'card';
        if (mode === state.viewMode) return;
        state.viewMode = mode;
        localStorage.setItem('homenet.meshViewMode', mode);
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
    const isTopo = state.activeTab === 'topology';

    host.innerHTML = `
      <div class="section-head" style="margin-bottom:0;">
        <div class="section-head-left" style="gap:7px;">
          <div class="section-title" style="font-size:17px;">
            <span>Tailscale / Headscale 私有组网</span>
            ${modeBadge(d.mode, d.status)}
          </div>
          <div class="section-sub" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>Control URL</span>
            ${
              d.controlUrl
                ? `<button type="button" class="chip mono" id="btn-copy-ctrl-top" style="height:26px;padding:0 10px;font-size:11.5px;" title="点击复制 Control URL">
                    ${ICONS.copy}
                    <span>${esc(d.controlUrl)}</span>
                  </button>`
                : '<span class="mono muted">未配置</span>'
            }
          </div>
        </div>
        <div class="section-actions" style="flex-wrap:wrap;">
          <div class="ios-segmented mesh-main-tabs" role="tablist" aria-label="Mesh 视图切换">
            <button
              type="button"
              role="tab"
              class="ios-seg-btn ${isTopo ? '' : 'active'}"
              aria-selected="${String(!isTopo)}"
              data-mesh-tab="devices"
            >
              ${ICONS.list}
              <span>设备列表</span>
              <span class="mesh-tab-cnt mono" id="mesh-tab-devices-cnt">${s.total}</span>
            </button>
            <button
              type="button"
              role="tab"
              class="ios-seg-btn ${isTopo ? 'active' : ''}"
              aria-selected="${String(isTopo)}"
              data-mesh-tab="topology"
            >
              ${ICONS.mesh}
              <span>拓扑画布</span>
              <span class="mesh-tab-cnt mono" id="mesh-tab-topo-cnt">${s.online}/${s.total} 在线</span>
            </button>
          </div>
          <button type="button" class="btn btn-primary" id="btn-open-preauth">+ 生成接入密钥（添加设备）</button>
          <button type="button" class="btn btn-tonal" id="btn-refresh-mesh">↻ 刷新状态</button>
        </div>
      </div>
    `;

    host.querySelectorAll('[data-mesh-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setActiveTab(btn.getAttribute('data-mesh-tab') || 'devices', { animate: true });
      });
    });
    host.querySelector('#btn-open-preauth')?.addEventListener('click', openPreAuthKeyDrawer);
    host.querySelector('#btn-refresh-mesh')?.addEventListener('click', () => fetchOverview(false));
    host.querySelector('#btn-copy-ctrl-top')?.addEventListener('click', () => {
      if (d.controlUrl) copyText(d.controlUrl, 'Control URL 已复制');
    });
  }

  function renderKpis() {
    const host = containerEl.querySelector('#mesh-kpi-host');
    if (!host) return;
    const s = getSummary();
    const onlinePct = s.total > 0 ? Math.round((s.online / s.total) * 100) : 0;

    host.innerHTML = `
      <div class="bento-card bento-kpi reveal-item">
        <div class="bento-kpi-top">
          <span class="kpi-label">在线设备比</span>
          <span class="pulse-dot ${s.online > 0 ? 'ok ping' : 'muted'}"></span>
        </div>
        <div class="bento-kpi-mid">
          <div>
            <div class="kpi-value">
              <span data-countup="${s.online}">${s.online}</span>
              <span class="kpi-unit">/ ${s.total} 对等端</span>
            </div>
            <div class="muted" style="font-size:11.5px;margin-top:4px;">离线设备 <strong class="mono">${s.offline}</strong></div>
          </div>
          ${ringGaugeSvg(onlinePct, { size: 60, stroke: 6, tone: onlinePct > 0 ? 'ok' : 'neutral', label: `${onlinePct}%` })}
        </div>
      </div>

      <div class="bento-card bento-kpi reveal-item">
        <div class="bento-kpi-top">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="icon-tile sm ${s.pendingRoutes > 0 ? 'tone-warn' : 'tone-ok'}">${ICONS.route}</div>
            <span class="kpi-label">已审批 / 待审批路由</span>
          </div>
          ${s.pendingRoutes > 0 ? badgeHtml(`${s.pendingRoutes} 待审`, 'warn') : badgeHtml('已清空', 'ok')}
        </div>
        <div class="kpi-value">
          <span class="text-ok" data-countup="${s.approvedRoutes}">${s.approvedRoutes}</span>
          <span class="kpi-unit">已批 · ${s.pendingRoutes} 待审</span>
        </div>
        <div class="bento-kpi-foot">
          <span></span>
          <span class="mono ${s.pendingRoutes > 0 ? 'text-warn' : 'text-ok'}">${s.pendingRoutes > 0 ? '需关注' : '正常'}</span>
        </div>
      </div>

      <div class="bento-card bento-kpi reveal-item">
        <div class="bento-kpi-top">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="icon-tile sm tone-blue">${ICONS.key}</div>
            <span class="kpi-label">活跃密钥</span>
          </div>
          ${badgeHtml(`${s.usersCount} 用户`, 'neutral')}
        </div>
        <div class="kpi-value">
          <span data-countup="${s.activeKeys}">${s.activeKeys}</span>
          <span class="kpi-unit">枚密钥</span>
        </div>
      </div>

      <div class="bento-card bento-kpi reveal-item">
        <div class="bento-kpi-top">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="icon-tile sm tone-indigo">${ICONS.mesh}</div>
            <span class="kpi-label">节点总数</span>
          </div>
          ${s.exitCount > 0 ? badgeHtml(`${s.exitCount} 出口`, 'indigo') : ''}
        </div>
        <div class="kpi-value">
          <span data-countup="${s.total}">${s.total}</span>
          <span class="kpi-unit">台设备</span>
        </div>
        <div class="bento-kpi-foot">
          <span></span>
          <span class="mono">${s.online} 在线</span>
        </div>
      </div>
    `;
  }

  function renderPendingBanner() {
    const bannerEl = containerEl.querySelector('#mesh-pending-banner');
    if (!bannerEl) return;
    const s = getSummary();
    if (s.pendingRoutes <= 0) {
      bannerEl.innerHTML = '';
      bannerEl.style.display = 'none';
      return;
    }
    bannerEl.style.display = '';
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
      <div
        class="inline-approve-bar"
        role="region"
        aria-label="待审批子网路由提醒"
        style="padding:16px 20px;border-radius:20px;flex-direction:column;align-items:stretch;gap:12px;border:1px solid var(--warn-border);box-shadow:var(--shadow-card);"
      >
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1;">
            <div class="icon-tile sm tone-warn" style="flex-shrink:0;">${ICONS.route}</div>
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-weight:700;font-size:14px;color:var(--text-primary);">
                <span>有 <span class="mono text-warn">${s.pendingRoutes}</span> 条待审批子网 / 出口路由</span>
                ${badgeHtml(`涉及 ${s.pendingDeviceCount} 台设备`, 'warn')}
              </div>
            </div>
          </div>
          <button type="button" class="btn ${isFilteringPending ? 'btn-tonal' : 'btn-primary'} btn-sm" id="btn-banner-filter-pending">
            ${isFilteringPending ? '显示全部设备' : `一键筛出待审批设备 (${s.pendingDeviceCount})`}
          </button>
        </div>

        ${
          previewItems.length
            ? `<div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                ${previewItems
                  .map(
                    (item) => `
                      <button
                        type="button"
                        class="mesh-ip-pill is-subnet-pending mono"
                        data-banner-open-node="${esc(item.nodeId)}"
                        title="点击打开「${esc(item.nodeName)}」路由诊断抽屉"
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
    `;

    bannerEl.querySelector('#btn-banner-filter-pending')?.addEventListener('click', () => {
      setFilter(isFilteringPending ? 'all' : 'pending');
      containerEl.querySelector('#mesh-stage')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    bannerEl.querySelectorAll('[data-banner-open-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-banner-open-node');
        const found = nodes.find((n) => String(n.id) === String(id));
        if (found) openNodeRouteDrawer(found);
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

    const counts = {
      all: nodes.length,
      online: s.online,
      offline: s.offline,
      routes: nodes.filter((n) => getAllNodeRoutes(n).length > 0).length,
      pending: s.pendingDeviceCount,
      exit: s.exitCount,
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
        desc: '点击「+ 生成接入密钥（添加设备）」接入首台设备后，此处将呈现动态 Mesh 拓扑。',
      });
      return;
    }

    const onSelect = (node) => {
      const id = String(typeof node === 'string' ? node : node?.id ?? '');
      const found = nodes.find((n) => String(n.id) === id);
      if (!found) return;
      openNodeRouteDrawer(found);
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

  function highlightDeviceCard(id, cardEl) {
    clearTimeout(highlightTimer);
    containerEl.querySelectorAll('.mesh-card-highlight').forEach((el) => el.classList.remove('mesh-card-highlight'));
    state.highlightedNodeId = id;
    cardEl.classList.add('mesh-card-highlight');
    cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    highlightTimer = setTimeout(() => {
      cardEl.classList.remove('mesh-card-highlight');
      if (state.highlightedNodeId === id) state.highlightedNodeId = null;
    }, 2400);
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
    const approved = Array.isArray(n.approvedRoutes) ? n.approvedRoutes : [];
    const pending = Array.isArray(n.pendingRoutes) ? n.pendingRoutes : [];
    const tags = Array.isArray(n.tags) ? n.tags : [];
    const allIps = getNodeAllIps(n);
    const hasExit = Boolean(n.hasExitNode || getAllNodeRoutes(n).some(isExitRoute));
    const exitApproved = Boolean(n.exitNodeApproved || approved.some(isExitRoute));
    const nonExitApproved = approved.filter((r) => !isExitRoute(r));
    const visual = detectDeviceVisual(n);
    const displayName = n.givenName || n.name || 'unnamed';
    const rawHostname = n.name || displayName;
    const linkedVps = n.linkedVps || null;
    const isApprovingAll = state.approvingKeys.has(`${n.id}::__all__`);
    const isHighlighted = String(state.highlightedNodeId || '') === String(n.id);

    const extraVirtualIps = allIps.filter(
      (item) =>
        (item.type === 'tailscale_v6' || (item.type === 'tailscale_v4' && item.value !== n.ipv4)) &&
        item.value
    );
    const subnetIps = allIps.filter((item) => item.type === 'subnet' && item.value);

    const capsulesHtml = [
      ...extraVirtualIps.map((item) => {
        const tag = item.type === 'tailscale_v6' ? 'IPv6' : 'IPv4';
        const shortVal = item.value.length > 24 ? `${item.value.slice(0, 22)}…` : item.value;
        return `<button type="button" class="mesh-ip-pill mono" data-copy-ip="${esc(item.value)}" title="点击复制 ${esc(item.label)}: ${esc(item.value)}"><span class="mesh-ip-pill-tag">${tag}</span><span class="truncate">${esc(shortVal)}</span></button>`;
      }),
      linkedVps?.publicIp
        ? `<button type="button" class="mesh-ip-pill is-public mono" data-copy-ip="${esc(linkedVps.publicIp)}" title="点击复制关联 VPS (${esc(linkedVps.name)}) 公网 IP"><span class="mesh-ip-pill-tag">公网</span><span>${esc(linkedVps.publicIp)}</span></button>`
        : '',
      linkedVps?.domain
        ? `<button type="button" class="mesh-ip-pill is-domain mono" data-copy-ip="${esc(linkedVps.domain)}" title="点击复制关联 VPS 域名">${esc(linkedVps.domain)}</button>`
        : '',
      ...subnetIps.map(
        (item) =>
          `<button type="button" class="mesh-ip-pill ${item.approved ? 'is-subnet-ok' : 'is-subnet-pending'} mono" data-copy-ip="${esc(item.value)}" title="点击复制子网网段（${item.approved ? '已审批' : '待审批'}）"><span class="mesh-ip-pill-tag">子网</span><span>${esc(item.value)}</span></button>`
      ),
      ...tags.map((t) => `<span class="badge badge-neutral" style="font-size:10.5px;">${esc(t)}</span>`),
    ]
      .filter(Boolean)
      .join('');

    const pendingBarsHtml = pending
      .map((cidr) => {
        const keyTag = `${n.id}::${cidr}`;
        const busy = isApprovingAll || state.approvingKeys.has(keyTag);
        const label = isExitRoute(cidr) ? `Exit Node (${cidr})` : cidr;
        return `
          <div class="inline-approve-bar" style="padding:9px 12px;border-radius:13px;">
            <span class="mono" style="font-size:12px;font-weight:600;color:var(--warn-text);word-break:break-all;" title="待审批路由 ${esc(cidr)}">⏳ ${esc(label)}</span>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-inline-approve-node="${esc(n.id)}"
              data-inline-approve-cidr="${esc(cidr)}"
              ${busy ? 'disabled' : ''}
            >
              ${busy ? `${ICONS.spinner} 批准中` : '✓ 批准路由'}
            </button>
          </div>
        `;
      })
      .join('');

    return `
      <article
        class="bento-card reveal-item ${isHighlighted ? 'mesh-card-highlight' : ''}"
        data-mesh-card="${esc(n.id)}"
        style="display:flex;flex-direction:column;gap:14px;${!n.online ? 'opacity:0.8;' : ''}${pending.length ? 'border-color:var(--warn-border);' : ''}"
      >
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
          <div style="display:flex;align-items:flex-start;gap:11px;min-width:0;flex:1;">
            <div class="icon-tile os-brand-tile tone-${visual.tone} is-os-${esc(visual.id)}" title="${esc(visual.role)}">${visual.icon}</div>
            <div style="min-width:0;flex:1;">
              <div class="mesh-name-row">
                <strong class="mesh-given-name truncate" title="自定义名称: ${esc(displayName)}">${esc(displayName)}</strong>
                <button
                  type="button"
                  class="mesh-rename-btn"
                  data-rename-node="${esc(n.id)}"
                  title="重命名设备（修改显示名 givenName）"
                  aria-label="重命名设备 ${esc(displayName)}"
                >
                  ${ICONS.edit} <span>重命名</span>
                </button>
              </div>
              <div class="mesh-hostname-line" title="设备原始主机名 (hostname): ${esc(rawHostname)}">
                <span class="mesh-hostname-label">设备名:</span>
                <code class="mesh-hostname-val truncate">${esc(rawHostname)}</code>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px;">
                ${badgeHtml(n.user || 'default', 'accent')}
                ${linkedVps ? badgeHtml(`VPS · ${linkedVps.region || linkedVps.name}`, 'indigo') : ''}
                <span class="muted" style="font-size:11.5px;">${n.lastSeen ? esc(fmtRelative(n.lastSeen)) : '未知活跃'}</span>
              </div>
            </div>
          </div>

          <span class="badge ${n.online ? 'badge-ok' : 'badge-neutral'}" style="flex-shrink:0;">
            <span class="pulse-dot ${n.online ? 'ok ping' : 'muted'}"></span>
            <span>${n.online ? '在线' : '离线'}</span>
          </span>
        </div>

        <div
          class="tonal-panel"
          ${n.ipv4 ? `data-copy-slot="${esc(n.ipv4)}" role="button" tabindex="0" title="点击整块复制 Tailscale IPv4"` : ''}
          style="display:flex;flex-direction:column;gap:8px;${n.ipv4 ? 'cursor:pointer;' : ''}"
        >
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
            <div style="min-width:0;">
              <div class="muted" style="font-size:10.5px;letter-spacing:0.04em;font-weight:600;">TAILSCALE IPV4</div>
              <div class="mono" style="font-size:17px;font-weight:700;letter-spacing:-0.02em;color:var(--text-primary);margin-top:2px;">
                ${esc(n.ipv4 || '—')}
              </div>
            </div>
            ${
              n.ipv4
                ? `<span data-copy-feedback class="badge badge-neutral" style="display:inline-flex;align-items:center;gap:4px;">
                    ${ICONS.copy} <span>复制</span>
                  </span>`
                : ''
            }
          </div>

          ${capsulesHtml ? `<div class="mesh-ip-capsules">${capsulesHtml}</div>` : ''}
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;">
          ${
            nonExitApproved.length || exitApproved
              ? `<div class="chip-row">
                  ${nonExitApproved.map((r) => `<span class="badge badge-ok mono">✓ ${esc(r)}</span>`).join('')}
                  ${hasExit && exitApproved ? badgeHtml('Exit Node ✓', 'ok') : ''}
                </div>`
              : ''
          }

          ${
            pending.length
              ? `<div style="display:flex;flex-direction:column;gap:7px;">
                  ${
                    pending.length > 1
                      ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                          <span class="text-warn" style="font-size:11.5px;font-weight:700;">待审批路由 (${pending.length})</span>
                          <button type="button" class="btn btn-tonal btn-sm" data-inline-approve-all="${esc(n.id)}" ${isApprovingAll ? 'disabled' : ''}>
                            ${isApprovingAll ? `${ICONS.spinner} 批准中` : '✓ 全部批准'}
                          </button>
                        </div>`
                      : ''
                  }
                  ${pendingBarsHtml}
                </div>`
              : !nonExitApproved.length && !exitApproved
                ? '<div class="muted" style="font-size:12px;">直连终端节点 · 暂无子网路由宣告</div>'
                : ''
          }
        </div>

        <div style="margin-top:auto;padding-top:12px;border-top:1px solid var(--border-subtle);display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <button type="button" class="btn btn-tonal btn-sm" data-route-node="${esc(n.id)}">
            IP 清单与路由${pending.length ? ` (${pending.length})` : ''}
          </button>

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
        const approved = Array.isArray(n.approvedRoutes) ? n.approvedRoutes : [];
        const pending = Array.isArray(n.pendingRoutes) ? n.pendingRoutes : [];
        const hasExit = Boolean(n.hasExitNode || getAllNodeRoutes(n).some(isExitRoute));
        const exitApproved = Boolean(n.exitNodeApproved || approved.some(isExitRoute));
        const nonExitApproved = approved.filter((r) => !isExitRoute(r));
        const isApprovingAll = state.approvingKeys.has(`${n.id}::__all__`);
        const displayName = n.givenName || n.name || 'unnamed';
        const rawHostname = n.name || displayName;
        const linkedVps = n.linkedVps || null;
        const visual = detectDeviceVisual(n);

        return `
          <tr class="reveal-item" data-mesh-card="${esc(n.id)}">
            <td>
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <div class="icon-tile sm os-brand-tile tone-${visual.tone} is-os-${esc(visual.id)}" title="${esc(visual.role)}">${visual.iconSm}</div>
                <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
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
                  <div class="mesh-hostname-line" style="margin-top:0;">
                    <span class="mesh-hostname-label">设备名:</span>
                    <code class="mesh-hostname-val">${esc(rawHostname)}</code>
                  </div>
                </div>
              </div>
            </td>
            <td>${badgeHtml(n.user || 'default', 'accent')}</td>
            <td>
              <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;">
                <button type="button" class="chip mono" data-copy-ip="${esc(n.ipv4 || '')}" style="height:26px;padding:0 10px;font-size:11.5px;">${esc(n.ipv4 || '—')}</button>
                ${
                  linkedVps?.publicIp
                    ? `<button type="button" class="mesh-ip-pill is-public mono" data-copy-ip="${esc(linkedVps.publicIp)}" title="点击复制关联公网 IP"><span class="mesh-ip-pill-tag">公网</span><span>${esc(linkedVps.publicIp)}</span></button>`
                    : ''
                }
              </div>
            </td>
            <td>
              <div>${n.online ? badgeHtml('在线', 'ok') : badgeHtml('离线', 'neutral')}</div>
              <div class="muted" style="font-size:11px;margin-top:2px;">${n.lastSeen ? esc(fmtRelative(n.lastSeen)) : '—'}</div>
            </td>
            <td>
              <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
                ${nonExitApproved.map((r) => `<span class="badge badge-ok mono">✓ ${esc(r)}</span>`).join('')}
                ${hasExit && exitApproved ? badgeHtml('Exit Node ✓', 'ok') : ''}
                ${pending
                  .map(
                    (cidr) =>
                      `<button type="button" class="btn btn-primary btn-sm" data-inline-approve-node="${esc(n.id)}" data-inline-approve-cidr="${esc(cidr)}" ${isApprovingAll ? 'disabled' : ''}>✓ 批准 ${esc(cidr)}</button>`
                  )
                  .join('')}
                ${!nonExitApproved.length && !pending.length && !hasExit ? '<span class="muted" style="font-size:12px;">直连节点</span>' : ''}
              </div>
            </td>
            <td>
              <div class="table-actions">
                <button type="button" class="btn btn-tonal btn-sm" data-route-node="${esc(n.id)}">IP 与路由</button>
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
      <section class="bento-card" style="padding:0;overflow:visible;">
        <div class="table-wrap" style="overflow-x:auto;overflow-y:visible;">
          <table class="data-table">
            <thead>
              <tr>
                <th>设备名称</th>
                <th>所属用户</th>
                <th>Tailscale IP</th>
                <th>状态</th>
                <th>子网与出口路由</th>
                <th style="text-align:right;">操作</th>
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
            desc: '点击「+ 生成接入密钥（添加设备）」即可签发 Pre-Auth Key 并获取 6 平台即复制接入命令。',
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
      stageEl.querySelector('#btn-empty-preauth')?.addEventListener('click', openPreAuthKeyDrawer);
      return;
    }

    stageEl.innerHTML =
      state.viewMode === 'table'
        ? renderDeviceTable(list)
        : `<div class="bento-grid-3">${list.map(renderDeviceCard).join('')}</div>`;

    paginateElements(stageEl, '.bento-grid-3 > article, .bento-grid-2 > article, tbody > tr', 'mesh-devices', pageMemory, 'Mesh 设备分页');
    bindStageEvents(stageEl);
    bindPopoverMenus(stageEl);

    if (state.didInitialAnimate) {
      stageEl.querySelectorAll('.reveal-item').forEach((el) => el.classList.add('revealed'));
    }
  }

  function bindStageEvents(stageEl) {
    const nodes = Array.isArray(state.data?.nodes) ? state.data.nodes : [];

    // Whole IPv4 slot one-click copy with transient ✓ feedback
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
          fb.className = 'badge badge-ok';
          fb.innerHTML = `${ICONS.check} <span>已复制</span>`;
          fb._resetTimer = setTimeout(() => {
            fb.className = 'badge badge-neutral';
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

    // In-card 1-step direct route approval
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
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-route-node');
        const node = nodes.find((n) => String(n.id) === String(id));
        if (node) openNodeRouteDrawer(node);
      });
    });

    stageEl.querySelectorAll('[data-rename-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-rename-node');
        const node = nodes.find((n) => String(n.id) === String(id));
        if (node) openRenameModal(node);
      });
    });

    stageEl.querySelectorAll('[data-delete-node]').forEach((btn) => {
      btn.addEventListener('click', async () => {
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

  function renderAll() {
    if (destroyed) return;
    if (!shellMounted) mountShell();
    renderHeader();
    renderKpis();
    syncFilterCounts();
    renderPendingBanner();
    renderStage();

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

  function openRenameModal(node, { reopenDrawer = false } = {}) {
    const initialName = node.givenName || node.name || '';
    const initialCheck = validateHeadscaleDnsName(initialName);

    const contentHtml = `
      <form id="mesh-rename-form" style="display:flex;flex-direction:column;gap:14px;">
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
            <button type="button" class="btn btn-ghost btn-sm" id="btn-apply-dns-suggest" style="display:none;height:22px;padding:0 8px;font-size:11px;"></button>
          </div>
          <span class="hint">修改仅更新 Headscale 显示名称与 MagicDNS 主机名，不会改动设备本地原始主机名（${esc(node.name || '—')}）。</span>
        </div>
        <div class="modal-foot" style="margin:6px -20px -18px;">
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
              suggestBtn.style.display = '';
              suggestBtn.textContent = `转为 ${check.suggested}`;
              suggestBtn.dataset.suggested = check.suggested;
            } else {
              suggestBtn.style.display = 'none';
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
            if (reopenDrawer) {
              const updated = (state.data?.nodes || []).find((x) => String(x.id) === String(node.id));
              if (updated) openNodeRouteDrawer(updated);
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

  function openNodeRouteDrawer(node) {
    const allRoutes = getAllNodeRoutes(node);
    const allIps = getNodeAllIps(node);
    const approvedSet = new Set(Array.isArray(node.approvedRoutes) ? node.approvedRoutes : []);
    const pendingSet = new Set(Array.isArray(node.pendingRoutes) ? node.pendingRoutes : []);
    const displayName = node.givenName || node.name || 'unnamed';
    const rawHostname = node.name || displayName;
    const visual = detectDeviceVisual(node);
    const linkedVps = node.linkedVps || null;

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
                      ? `<button type="button" class="mesh-ip-pill is-domain mono" data-copy-ip="${esc(item.meta)}" title="点击复制关联域名 ${esc(item.meta)}" style="height:22px;padding:0 8px;font-size:10.5px;">${esc(item.meta)}</button>`
                      : ''
                  }
                </div>
                <button
                  type="button"
                  class="btn btn-tonal btn-sm"
                  data-copy-ip="${esc(item.value)}"
                  style="height:26px;padding:0 9px;font-size:11px;flex-shrink:0;display:inline-flex;align-items:center;gap:4px;"
                >
                  ${ICONS.copy} <span>复制</span>
                </button>
              </div>
            `
          )
          .join('')
      : '<div class="mesh-ip-list-row"><span class="muted" style="font-size:12px;">暂无已分配的 IP 或子网网段</span></div>';

    const routesListHtml = allRoutes.length
      ? allRoutes
          .map((cidr) => {
            const checked = approvedSet.has(cidr);
            const isExit = isExitRoute(cidr);
            const isPending = pendingSet.has(cidr) && !checked;
            return `
              <label class="field-inline" style="cursor:pointer;border-color:${isPending ? 'var(--warn-border)' : 'var(--border)'};">
                <span style="display:flex;align-items:center;gap:10px;">
                  <input type="checkbox" name="routes" value="${esc(cidr)}" ${checked ? 'checked' : ''} style="width:auto;" />
                  <span>
                    <strong class="mono">${esc(cidr)}</strong>
                    ${
                      isExit
                        ? `<span class="badge badge-accent" style="margin-left:6px;">出口节点 (Exit Node)</span>`
                        : `<span class="muted" style="margin-left:6px;font-size:11.5px;">局域网子网路由</span>`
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

    const contentHtml = `
      <div style="display:flex;flex-direction:column;gap:16px;">
        <div class="mesh-drawer-hero">
          <div style="display:flex;align-items:flex-start;gap:12px;min-width:0;flex:1;">
            <div class="icon-tile os-brand-tile tone-${visual.tone} is-os-${esc(visual.id)}" title="${esc(visual.role)}">${visual.icon}</div>
            <div style="min-width:0;flex:1;">
              <div class="mesh-name-row">
                <strong class="mesh-given-name truncate" style="font-size:16.5px;">${esc(displayName)}</strong>
                <button
                  type="button"
                  class="mesh-rename-btn"
                  id="btn-drawer-quick-rename"
                  title="一键修改设备自定义名称"
                >
                  ${ICONS.edit} <span>重命名</span>
                </button>
              </div>
              <div class="mesh-hostname-line" style="margin-top:4px;">
                <span class="mesh-hostname-label">设备名:</span>
                <code class="mesh-hostname-val">${esc(rawHostname)}</code>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-copy-ip="${esc(rawHostname)}"
                  style="height:20px;padding:0 6px;font-size:10.5px;"
                  title="复制原始设备主机名"
                >复制</button>
              </div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            ${badgeHtml(node.user || 'default', 'accent')}
            ${node.online ? badgeHtml('在线', 'ok') : badgeHtml('离线', 'neutral')}
          </div>
        </div>

        ${routingPanelHtml()}

        <section class="mesh-inset-group">
          <div class="mesh-inset-header">
            <span class="mesh-inset-title">设备身份信息</span>
            <span class="hn-hash-group">
              <span class="muted" style="font-size:11px;">Headscale ID</span>
              <span class="hn-hash-label is-id is-sm"><span class="hn-hash-mark">#</span>${esc(node.id)}</span>
            </span>
          </div>
          <div class="mesh-inset-card">
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">自定义名称 (givenName)</span>
              <span class="mesh-inset-val">
                <strong class="mono">${esc(displayName)}</strong>
              </span>
            </div>
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">原始设备主机名 (hostname)</span>
              <span class="mesh-inset-val">
                <code class="mono">${esc(rawHostname)}</code>
                <button type="button" class="btn btn-ghost btn-sm" data-copy-ip="${esc(rawHostname)}" style="height:24px;padding:0 8px;font-size:11px;">复制</button>
              </span>
            </div>
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">系统平台</span>
              <span class="mesh-inset-val" style="display:inline-flex;align-items:center;gap:6px;">
                ${renderOsIconSvg(visual, { size: 16 })}
                <span>${esc(visual.role)}</span>
                ${node.os ? `<span class="muted mono" style="font-size:11px;">(${esc(node.os)})</span>` : ''}
              </span>
            </div>
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">所属用户与活跃时间</span>
              <span class="mesh-inset-val">
                ${badgeHtml(node.user || 'default', 'accent')}
                <span class="muted" style="font-size:11.5px;">${node.lastSeen ? esc(fmtDate(node.lastSeen)) : '—'}</span>
              </span>
            </div>
            <div class="mesh-inset-row">
              <span class="mesh-inset-key">注册方式与密钥到期</span>
              <span class="mesh-inset-val" style="flex-wrap:wrap;">
                <span title="${esc(node.registerMethod || '')}">${esc(formatRegisterMethod(node.registerMethod))}</span>
                <span class="muted" style="font-size:11.5px;">· 到期 ${node.expiry ? esc(fmtDate(node.expiry)) : '无限制'}</span>
              </span>
            </div>
            ${
              linkedVps
                ? `<div class="mesh-inset-row">
                    <span class="mesh-inset-key">关联 VPS 资产</span>
                    <span class="mesh-inset-val" style="flex-wrap:wrap;">
                      <strong>${esc(linkedVps.name)}</strong>
                      ${linkedVps.region ? badgeHtml(linkedVps.region, 'indigo') : ''}
                      ${linkedVps.latencyMs > 0 ? `<span class="badge badge-ok mono">${esc(String(linkedVps.latencyMs))} ms</span>` : ''}
                    </span>
                  </div>`
                : ''
            }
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

        <details class="mr-advanced" ${pendingSet.size ? 'open' : ''}>
          <summary style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>高级：原始子网与出口节点审批</span>
            ${pendingSet.size ? badgeHtml(`${pendingSet.size} 条待审批`, 'warn') : allRoutes.length ? badgeHtml(`${approvedSet.size}/${allRoutes.length} 已批`, 'ok') : ''}
          </summary>
        <form id="mesh-routes-form" style="display:flex;flex-direction:column;gap:12px;margin-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <strong style="font-size:13.5px;">子网路由与出口节点审批（支持放行或取消撤销）</strong>
            ${
              allRoutes.length
                ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-route-all">全选</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-route-subnet-only">仅保留子网</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-route-none">全部取消</button>
                  </div>`
                : ''
            }
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            ${routesListHtml}
          </div>

          <div class="mr-save-row">
            ${allRoutes.length ? '<button type="submit" class="btn btn-primary" id="btn-save-routes">保存路由审批</button>' : ''}
          </div>
        </form>
        </details>
          <div class="drawer-foot" style="margin:8px -20px -18px;justify-content:flex-end;">
            <button type="button" class="btn btn-tonal" id="btn-close-route-drawer">关闭</button>
          </div>
      </div>
    `;

    openDrawer({
      title: `设备与分流规则 · ${displayName}`,
      subtitle: `设备名 ${rawHostname} · ${node.ipv4 || '—'} · 用户 ${node.user || 'default'}`,
      width: 760,
      contentHtml,
      onMount(drawerEl) {
        mountRoutingPanel(drawerEl, node, async () => {
          await fetchOverview(true);
          const refreshed = state.data?.nodes?.find((item) => item.id === node.id);
          if (refreshed && drawerEl.isConnected) openNodeRouteDrawer(refreshed);
        });
        const triggerRename = () => {
          closeDrawer(true);
          openRenameModal(node, { reopenDrawer: true });
        };

        drawerEl.querySelector('#btn-close-route-drawer')?.addEventListener('click', () => closeDrawer(false));
        drawerEl.querySelector('#btn-drawer-quick-rename')?.addEventListener('click', triggerRename);

        drawerEl.querySelectorAll('[data-copy-ip]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const val = btn.getAttribute('data-copy-ip');
            if (val) copyText(val, `已复制 ${val}`);
          });
        });

        const form = drawerEl.querySelector('#mesh-routes-form');
        drawerEl.querySelector('#btn-route-all')?.addEventListener('click', () => {
          form.querySelectorAll('input[name="routes"]').forEach((c) => (c.checked = true));
        });
        drawerEl.querySelector('#btn-route-subnet-only')?.addEventListener('click', () => {
          form.querySelectorAll('input[name="routes"]').forEach((c) => {
            c.checked = !isExitRoute(c.value);
          });
        });
        drawerEl.querySelector('#btn-route-none')?.addEventListener('click', () => {
          form.querySelectorAll('input[name="routes"]').forEach((c) => (c.checked = false));
        });

        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const routes = Array.from(form.querySelectorAll('input[name="routes"]:checked')).map((c) => c.value);
          const btn = drawerEl.querySelector('#btn-save-routes');
          if (btn) {
            btn.disabled = true;
            btn.textContent = '保存中…';
          }
          try {
            await apiPost(`/api/mesh/nodes/${encodeURIComponent(node.id)}/approve-routes`, { routes });
            toast(`已更新「${node.givenName || node.name}」的审批路由（共 ${routes.length} 条）`, 'ok');
            closeDrawer(false);
            await fetchOverview(true);
          } catch (err) {
            toast(err?.message || '保存路由审批失败', 'danger');
            if (btn) {
              btn.disabled = false;
              btn.textContent = '保存路由审批';
            }
          }
        });
      },
    });
  }

  function openPreAuthKeyDrawer() {
    const d = state.data || {};
    const users = Array.isArray(d.users) ? d.users : [];
    const existingKeys = Array.isArray(d.preAuthKeys) ? d.preAuthKeys : [];
    const defaultUser = users[0]?.name || 'default';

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
                  <div style="display:flex;gap:4px;flex-wrap:wrap;">
                    ${k.reusable ? badgeHtml('可复用', 'accent') : badgeHtml('一次性', 'neutral')}
                    ${k.ephemeral ? badgeHtml('临时', 'warn') : ''}
                    ${(Array.isArray(k.aclTags) ? k.aclTags : []).map((t) => `<span class="badge badge-neutral">${esc(t)}</span>`).join('')}
                  </div>
                </td>
                <td>${statusHtml}</td>
                <td class="muted mono" style="font-size:11px;">${k.expiration ? esc(fmtDate(k.expiration)) : '—'}</td>
                <td>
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
      : '<tr><td colspan="6" class="muted" style="text-align:center;padding:18px;">暂无历史 Pre-Auth Key 记录</td></tr>';

    const contentHtml = `
      <div style="display:flex;flex-direction:column;gap:18px;">
        <form id="create-preauth-form" class="tonal-panel" style="display:flex;flex-direction:column;gap:14px;">
          <div style="font-weight:700;font-size:13.5px;">签发新的 Pre-Auth Key</div>
          <div class="form-grid">
            <div class="field">
              <label>所属 Headscale 用户 *</label>
              ${
                users.length
                  ? `<select name="user">
                      ${users.map((u) => `<option value="${esc(u.name)}">${esc(u.displayName ? `${u.displayName} (${u.name})` : u.name)}</option>`).join('')}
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
              <div class="seg-control" style="align-self:flex-start;">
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
                <div class="muted" style="font-size:11px;">允许接入多台设备</div>
              </div>
              <label class="switch">
                <input name="reusable" type="checkbox" />
                <span class="switch-thumb"></span>
              </label>
            </div>

            <div class="field-inline">
              <div>
                <div>临时节点 (Ephemeral)</div>
                <div class="muted" style="font-size:11px;">离线后自动清理</div>
              </div>
              <label class="switch">
                <input name="ephemeral" type="checkbox" />
                <span class="switch-thumb"></span>
              </label>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;">
            <button type="submit" class="btn btn-primary" id="btn-gen-preauth">🔑 立即生成接入密钥与 6 平台命令</button>
          </div>
        </form>

        <div id="preauth-result-panel" style="display:none;"></div>

        <div>
          <div style="font-weight:700;font-size:13px;margin-bottom:8px;">历史 Pre-Auth Key 清单（脱敏）</div>
          <div class="table-wrap" style="border:1px solid var(--border);border-radius:16px;overflow:hidden;">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="padding-left:14px;">Key ID</th>
                  <th>用户</th>
                  <th>属性 / Tags</th>
                  <th>状态</th>
                  <th>到期时间</th>
                  <th style="padding-right:14px;">操作</th>
                </tr>
              </thead>
              <tbody>${keysRowsHtml}</tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    openDrawer({
      title: '添加设备 · 生成 Headscale Pre-Auth Key',
      width: 680,
      contentHtml,
      onMount(drawerEl) {
        const keysHost=drawerEl.querySelector('table.data-table')?.parentElement;
        if(keysHost)paginateElements(keysHost,'tbody > tr','keys',pageMemory,'接入密钥分页');
        const form = drawerEl.querySelector('#create-preauth-form');
        const expInput = form.querySelector('[name="expirationHours"]');
        const resultPanel = drawerEl.querySelector('#preauth-result-panel');

        bindSegmentedIndicators(drawerEl);

        drawerEl.querySelectorAll('[data-exp-hours]').forEach((btn) => {
          btn.addEventListener('click', () => {
            expInput.value = btn.getAttribute('data-exp-hours');
            drawerEl.querySelectorAll('[data-exp-hours]').forEach((b) => b.classList.toggle('active', b === btn));
            bindSegmentedIndicators(drawerEl);
          });
        });

        drawerEl.querySelectorAll('[data-expire-key-id]').forEach((btn) => {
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
            try {
              await apiPost('/api/mesh/preauthkeys/expire', { user, keyId });
              toast('已吊销该 Pre-Auth Key', 'ok');
              await fetchOverview(true);
              closeDrawer(true);
              openPreAuthKeyDrawer();
            } catch (err) {
              toast(err?.message || '吊销密钥失败', 'danger');
            }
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

          const btn = drawerEl.querySelector('#btn-gen-preauth');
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
            const ctrlUrl = res?.controlUrl || d.controlUrl || 'https://headscale.example.com';
            const commands = { ...buildFallbackCommands(ctrlUrl, createdKey), ...(res?.commands || {}) };

            renderGeneratedKeyPanel(resultPanel, createdKey, ctrlUrl, commands, res?.preAuthKey);
            toast('Pre-Auth Key 已生成，请及时复制保存', 'ok');
            await fetchOverview(true);
          } catch (err) {
            toast(err?.message || '生成 Pre-Auth Key 失败', 'danger');
          } finally {
            if (btn) {
              btn.disabled = false;
              btn.textContent = '🔑 立即生成接入密钥与 6 平台命令';
            }
          }
        });
      },
    });
  }

  function renderGeneratedKeyPanel(panelEl, key, controlUrl, commands, meta = {}) {
    const tabs = [
      ['linux', 'Linux'],
      ['macos', 'macOS'],
      ['windows', 'Windows PowerShell'],
      ['docker', 'Docker'],
      ['subnetRouter', '子网路由器'],
      ['exitNode', '出口节点'],
    ];
    let activeCmdTab = 'linux';

    function draw() {
      const cmdText = commands[activeCmdTab] || '';
      let qrSvg = '';
      try {
        qrSvg = renderQrSvg(cmdText || controlUrl, 148);
      } catch {
        qrSvg = '<div class="muted" style="font-size:11px;padding:10px;">二维码不可用</div>';
      }

      panelEl.style.display = '';
      panelEl.innerHTML = `
        <div class="bento-card" style="padding:16px 18px;border-color:var(--ok-border);background:var(--ok-dim);display:flex;flex-direction:column;gap:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong class="text-ok" style="font-size:13.5px;">✓ 接入密钥已签发（仅本次展示原文）</strong>
            ${meta?.expiration ? `<span class="muted mono" style="font-size:11px;">有效期至 ${esc(fmtDate(meta.expiration))}</span>` : ''}
          </div>

          <div style="display:flex;gap:8px;align-items:center;padding:10px 12px;border-radius:14px;background:var(--bg-card);border:1px solid var(--border-strong);">
            <code class="mono" style="flex:1;word-break:break-all;font-size:12.5px;font-weight:700;color:var(--accent-text);">${esc(key || '(未返回明文密钥)')}</code>
            <button type="button" class="btn btn-primary btn-sm" id="btn-copy-raw-key">复制密钥</button>
          </div>
          <div class="text-warn" style="font-size:11.5px;">
            ⚠ 安全提示：关闭此抽屉后系统不再提供此密钥原文查询，请立即复制并在目标设备上执行接入。
          </div>

          <div style="overflow-x:auto;padding-bottom:2px;">
            <div class="seg-control">
              ${tabs
                .map(
                  ([id, label]) =>
                    `<button type="button" class="${activeCmdTab === id ? 'active' : ''}" data-cmd-tab="${id}">${esc(label)}</button>`
                )
                .join('')}
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:start;">
            <div style="flex:1 1 280px;min-width:0;">
              <pre class="code-block" style="white-space:pre-wrap;word-break:break-all;">${esc(cmdText)}</pre>
              <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-sm" id="btn-copy-cmd">复制当前平台命令</button>
                <button type="button" class="btn btn-tonal btn-sm" id="btn-copy-ctrl-url">复制 Control URL</button>
              </div>
            </div>
            <div style="text-align:center;">
              <div class="qr-frame">${qrSvg}</div>
              <div class="muted" style="font-size:10.5px;margin-top:5px;">扫码接入</div>
            </div>
          </div>
        </div>
      `;

      bindSegmentedIndicators(panelEl);

      panelEl.querySelector('#btn-copy-raw-key')?.addEventListener('click', () => copyText(key, 'Pre-Auth Key 已复制'));
      panelEl.querySelector('#btn-copy-cmd')?.addEventListener('click', () => copyText(cmdText, '接入命令已复制'));
      panelEl.querySelector('#btn-copy-ctrl-url')?.addEventListener('click', () => copyText(controlUrl, 'Control URL 已复制'));
      panelEl.querySelectorAll('[data-cmd-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeCmdTab = btn.getAttribute('data-cmd-tab') || 'linux';
          draw();
        });
      });
    }

    draw();
  }

  await fetchOverview(false);

  return () => {
    destroyed = true;
    clearTimeout(searchTimer);
    clearTimeout(highlightTimer);
    if (typeof segCleanup === 'function') segCleanup();
    window.removeEventListener('homenet:theme-change', onThemeChange);
  };
}
