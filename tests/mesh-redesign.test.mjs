import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const meshViewPath = path.join(repoRoot, 'public', 'js', 'views', 'mesh.js');
const meshRoutingPath = path.join(repoRoot, 'public', 'js', 'mesh-routing.js');

const meshSource = fs.readFileSync(meshViewPath, 'utf8');
const routingSource = fs.readFileSync(meshRoutingPath, 'utf8');

// Minimal browser global stubs so pure exported helpers in public/js modules can be imported in Node.
function ensureBrowserStubs() {
  const memStorage = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
      clear: () => map.clear(),
    };
  };
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
      location: { hash: '#/mesh', origin: 'http://127.0.0.1:3000', protocol: 'http:' },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
  }
  if (typeof globalThis.localStorage === 'undefined') {
    globalThis.localStorage = memStorage();
  }
  if (typeof globalThis.sessionStorage === 'undefined') {
    globalThis.sessionStorage = memStorage();
  }
  if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
      documentElement: { dataset: {}, getAttribute: () => null, setAttribute() {} },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  }
}

ensureBrowserStubs();
const meshMod = await import('../public/js/views/mesh.js');
const routingMod = await import('../public/js/mesh-routing.js');

test('1. Syntax check passes for public/js/views/mesh.js and public/js/mesh-routing.js', () => {
  execFileSync(process.execPath, ['--check', meshViewPath], { stdio: 'pipe' });
  execFileSync(process.execPath, ['--check', meshRoutingPath], { stdio: 'pipe' });
});

test('2. sortMeshNodes supports all 5 sort modes without mutating input', () => {
  const nodes = [
    {
      id: '1',
      givenName: 'zeta-nas',
      name: 'zeta',
      online: false,
      lastSeen: '2026-12-20T10:00:00Z',
      approvedRoutes: ['10.0.0.0/24', '10.1.0.0/24', '10.2.0.0/24'],
      pendingRoutes: [],
    },
    {
      id: '2',
      givenName: 'alpha-laptop',
      name: 'alpha',
      online: true,
      lastSeen: '2026-12-20T12:00:00Z',
      approvedRoutes: [],
      pendingRoutes: ['192.168.50.0/24'],
    },
    {
      id: '3',
      givenName: 'beta-router',
      name: 'beta',
      online: true,
      lastSeen: '2026-12-20T11:00:00Z',
      approvedRoutes: ['10.8.0.0/16'],
      pendingRoutes: ['10.9.0.0/16', '0.0.0.0/0'],
    },
    {
      id: '4',
      givenName: 'gamma-box',
      name: 'gamma',
      online: false,
      lastSeen: '2026-12-20T12:30:00Z',
      approvedRoutes: ['172.16.0.0/16'],
      pendingRoutes: [],
    },
  ];
  const snapshot = nodes.map((n) => n.id);

  // online_first: online nodes first (alphabetical), then offline (alphabetical)
  assert.deepEqual(
    meshMod.sortMeshNodes(nodes, 'online_first').map((n) => n.id),
    ['2', '3', '4', '1']
  );

  // pending_first: beta(2 pending) -> alpha(1 pending) -> gamma/zeta(0 pending)
  assert.deepEqual(
    meshMod.sortMeshNodes(nodes, 'pending_first').map((n) => n.id),
    ['3', '2', '4', '1']
  );

  // routes_desc: beta(3 total, 2 pending) -> zeta(3 total, 0 pending) -> alpha(1 total, 1 pending) -> gamma(1 total, 0 pending)
  assert.deepEqual(
    meshMod.sortMeshNodes(nodes, 'routes_desc').map((n) => n.id),
    ['3', '1', '2', '4']
  );

  // name_asc: alpha -> beta -> gamma -> zeta
  assert.deepEqual(
    meshMod.sortMeshNodes(nodes, 'name_asc').map((n) => n.id),
    ['2', '3', '4', '1']
  );

  // recent: gamma(12:30) -> alpha(12:00) -> beta(11:00) -> zeta(10:00)
  assert.deepEqual(
    meshMod.sortMeshNodes(nodes, 'recent').map((n) => n.id),
    ['4', '2', '3', '1']
  );

  // Original input array must not be mutated
  assert.deepEqual(
    nodes.map((n) => n.id),
    snapshot
  );
});

test('3. buildMeshMetricsSummary computes 3-pill metrics accurately', () => {
  const nowMs = Date.parse('2026-12-20T12:00:00Z');
  const summary = meshMod.buildMeshMetricsSummary(
    {
      users: [{ name: 'alice' }, { name: 'bob' }],
      nodes: [
        {
          id: '1',
          online: true,
          approvedRoutes: ['10.0.0.0/24', '0.0.0.0/0'],
          pendingRoutes: ['10.2.0.0/24'],
          hasExitNode: true,
        },
        {
          id: '2',
          online: true,
          approvedRoutes: ['192.168.1.0/24'],
          pendingRoutes: [],
        },
        {
          id: '3',
          online: false,
          approvedRoutes: [],
          pendingRoutes: ['::/0'],
        },
      ],
      preAuthKeys: [
        { id: 'k1', expired: false, used: false, reusable: false, expiration: '2026-12-21T12:00:00Z' }, // active
        { id: 'k2', expired: false, used: true, reusable: true, expiration: '2026-12-25T12:00:00Z' }, // active (reusable)
        { id: 'k3', expired: false, used: true, reusable: false, expiration: '2026-12-25T12:00:00Z' }, // inactive (used one-shot)
        { id: 'k4', expired: false, used: false, reusable: true, expiration: '2026-12-19T00:00:00Z' }, // inactive (past expiration)
        { id: 'k5', expired: true, used: false, reusable: true, expiration: '2026-12-25T12:00:00Z' }, // inactive (expired flag)
      ],
    },
    nowMs
  );

  assert.equal(summary.total, 3);
  assert.equal(summary.online, 2);
  assert.equal(summary.offline, 1);
  assert.equal(summary.approvedRoutes, 3);
  assert.equal(summary.pendingRoutes, 2);
  assert.equal(summary.pendingDeviceCount, 2);
  assert.equal(summary.activeKeys, 2);
  assert.equal(summary.exitNodes, 2);
  assert.equal(summary.usersCount, 2);
  assert.equal(summary.onlinePct, 67);
});

test('4. buildDeviceCardExtras deduplicates subnet CIDRs from IP capsules and enforces 3+N caps', () => {
  const node = {
    id: 'n1',
    ipv4: '100.64.0.10',
    ipv6: 'fd7a:115c:a1e0::10',
    ipAddresses: ['100.64.0.10', 'fd7a:115c:a1e0::10'],
    linkedVps: { name: 'hk-edge', publicIp: '203.0.113.8', domain: 'hk.example.com' },
    tags: ['tag:gateway', 'tag:prod'],
    approvedRoutes: ['10.0.0.0/24', '10.1.0.0/24', '10.2.0.0/24', '10.3.0.0/24', '0.0.0.0/0'],
    pendingRoutes: ['10.4.0.0/24', '10.0.0.0/24', '10.4.0.0/24'],
  };

  const extras = meshMod.buildDeviceCardExtras(node, { maxCapsules: 3, maxApprovedRoutes: 3 });

  // No subnet CIDR and no primary IPv4 in IP/meta capsules
  for (const cap of extras.visibleCapsules) {
    assert.notEqual(cap.kind, 'subnet');
    assert.notEqual(cap.copyValue, '100.64.0.10');
    assert.ok(!cap.value.includes('/24'), `Subnet leaked into capsule: ${cap.value}`);
  }
  // Total eligible extra capsules = public_ip + domain + ipv6 + 2 tags = 5 => 3 visible + 2 overflow
  assert.equal(extras.visibleCapsules.length, 3);
  assert.equal(extras.overflowCapsulesCount, 2);

  // Approved routes = Exit Node + 4 subnets = 5 => 3 visible + 2 overflow
  assert.equal(extras.visibleApproved.length, 3);
  assert.equal(extras.overflowApprovedCount, 2);

  // Pending routes deduped and excludes already-approved 10.0.0.0/24
  assert.deepEqual(extras.pendingRoutes, ['10.4.0.0/24']);
});

test('5. routingPanelHtml supports rules, preview, and full modes with collapsed .mr-help-toggle and no duplicate IDs', () => {
  const rulesHtml = routingMod.routingPanelHtml({ mode: 'rules' });
  const previewHtml = routingMod.routingPanelHtml({ mode: 'preview' });
  const fullHtml = routingMod.routingPanelHtml();

  assert.match(rulesHtml, /class="mr-help-toggle"/);
  assert.match(rulesHtml, /id="mr-rules"/);
  assert.match(rulesHtml, /id="mr-editor"/);
  assert.match(rulesHtml, /id="mr-conflict-host"/);
  assert.match(rulesHtml, /id="mr-dirty-badge"/);
  assert.doesNotMatch(rulesHtml, /id="mr-preview"/);

  assert.match(previewHtml, /id="mr-preview"/);
  assert.match(previewHtml, /id="mr-preview-form"/);
  assert.match(previewHtml, /id="mr-target"/);
  assert.match(previewHtml, /id="mr-preview-result"/);
  assert.doesNotMatch(previewHtml, /id="mr-rules"/);
  assert.doesNotMatch(previewHtml, /id="mr-editor"/);

  assert.match(fullHtml, /id="mr-rules"/);
  assert.match(fullHtml, /id="mr-preview"/);
  assert.match(fullHtml, /class="mr-help-toggle"/);
});

test('6. Mesh view source contracts: 3 tabs, fullscreen topology KPI hide, semantic mesh-card, sort, sidebar store', () => {
  // 3 main tabs + sessionStorage persistence
  assert.match(meshSource, /sessionStorage\.getItem\(MESH_TAB_KEY\)/);
  assert.match(meshSource, /const MESH_TAB_KEY = 'homenet\.meshActiveTab'/);
  assert.match(meshSource, /data-mesh-tab="devices"/);
  assert.match(meshSource, /data-mesh-tab="topology"/);
  assert.match(meshSource, /data-mesh-tab="keys"/);
  assert.match(meshSource, /id="mesh-tab-devices-cnt"/);
  assert.match(meshSource, /id="mesh-tab-topo-cnt"/);
  assert.match(meshSource, /id="mesh-tab-keys-cnt"/);

  // Single-row metrics strip + topology hides #mesh-kpi-host with .is-hidden & hidden
  assert.match(meshSource, /class="mesh-metrics-strip/);
  assert.match(meshSource, /mesh-metric-pill/);
  assert.match(meshSource, /kpiHost\.classList\.toggle\('is-hidden',\s*hideForTopo\)/);
  assert.match(meshSource, /kpiHost\.hidden = hideForTopo/);

  // Sidebar meshSummary contract preserved
  assert.match(meshSource, /store\.set\(\{\s*meshSummary:\s*\{/);

  // Sort selector & view persistence
  assert.match(meshSource, /const MESH_SORT_KEY = 'homenet\.meshSortMode'/);
  assert.match(meshSource, /const MESH_VIEW_KEY = 'homenet\.meshViewMode'/);
  assert.match(meshSource, /id="mesh-sort"/);
  assert.match(meshSource, /value="online_first"/);
  assert.match(meshSource, /value="pending_first"/);
  assert.match(meshSource, /value="routes_desc"/);
  assert.match(meshSource, /value="name_asc"/);
  assert.match(meshSource, /value="recent"/);
  assert.match(meshSource, /data-mesh-view="cards"/);
  assert.match(meshSource, /data-mesh-view="table"/);

  // Device card uses article.mesh-card + semantic classes + zero inline style=
  assert.match(meshSource, /<article[\s\S]*?class="mesh-card reveal-item/);
  assert.match(meshSource, /data-mesh-card="\$\{esc\(n\.id\)\}"/);
  for (const cls of [
    'mesh-card-head',
    'mesh-card-title-row',
    'mesh-card-sub',
    'mesh-card-ip-bar',
    'mesh-card-meta-row',
    'mesh-card-routes',
    'mesh-card-foot',
  ]) {
    assert.ok(meshSource.includes(cls), `Expected semantic class .${cls} in mesh.js`);
  }
  assert.doesNotMatch(meshSource, /\bstyle="/, 'mesh.js should avoid inline style= clutter');

  // Dead code removed
  assert.doesNotMatch(meshSource, /highlightDeviceCard/);

  // Device pagination matches articles & tr[data-row-id]
  assert.match(
    meshSource,
    /paginateElements\(\s*stageEl,\s*'\.bento-grid-3 > article, \.bento-grid-2 > article, tbody > tr\[data-row-id\]',\s*'mesh-devices'/
  );
});

test('7. Keys workspace & node drawer contracts: non-destructive key revoke/issue, tr[data-row-id] pagination, in-place drawer update', () => {
  // Keys workspace & module-level lastGeneratedPreAuthResult
  assert.match(meshSource, /let lastGeneratedPreAuthResult = null;/);
  assert.match(meshSource, /class="mesh-keys-workspace"/);
  assert.match(meshSource, /id="create-preauth-form"/);
  assert.match(meshSource, /id="preauth-result-panel"/);
  assert.match(meshSource, /id="mesh-keys-history-host"/);
  assert.doesNotMatch(meshSource, /openPreAuthKeyDrawer/);

  // Keys history pagination only matches tbody > tr[data-row-id] and empty placeholder row has no data-row-id
  assert.match(
    meshSource,
    /paginateElements\(historyHost,\s*'tbody > tr\[data-row-id\]',\s*'mesh-keys'/
  );
  assert.match(meshSource, /<tr><td colspan="6" class="muted mesh-keys-empty-cell">暂无历史 Pre-Auth Key 记录<\/td><\/tr>/);

  // Node drawer has 3 sub-tabs and NEVER recursively calls openNodeRouteDrawer inside itself
  assert.match(meshSource, /function openNodeRouteDrawer\(node,\s*\{\s*initialTab = 'overview'\s*\}\s*=\s*\{\}\)/);
  assert.match(meshSource, /data-node-drawer-tab="overview"/);
  assert.match(meshSource, /data-node-drawer-tab="routing"/);
  assert.match(meshSource, /data-node-drawer-tab="diagnose"/);
  assert.match(meshSource, /updateDrawerNodeInPlace/);

  const drawerFnStart = meshSource.indexOf('function openNodeRouteDrawer(');
  assert.ok(drawerFnStart > 0);
  const drawerBody = meshSource.slice(drawerFnStart + 'function openNodeRouteDrawer('.length);
  assert.doesNotMatch(drawerBody, /openNodeRouteDrawer\(/, 'Drawer must refresh in-place without calling openNodeRouteDrawer()');

  // Pending banner quick pills jump directly to routing sub-tab
  assert.match(meshSource, /openNodeRouteDrawer\(found,\s*\{\s*initialTab:\s*'routing'\s*\}\)/);
});

test('8. mesh-routing.js contracts: 409 revision lock, collapsed .mr-help-toggle, no inline styles on .mr-dns-state', () => {
  assert.match(routingSource, /revision:\s*state\.revision/);
  assert.match(routingSource, /dnsRevision:\s*state\.dns\?\.revision/);
  assert.match(routingSource, /isConflictError/);
  assert.match(routingSource, /HTTP 409/);
  assert.match(routingSource, /class="mr-help-toggle"/);
  assert.match(routingSource, /id="mr-save"/);
  assert.match(routingSource, /id="mr-add-form"/);
  assert.match(routingSource, /confirmDiscard/);
  assert.doesNotMatch(routingSource, /class="mr-dns-state[^"]*"\s+style=/);
  assert.doesNotMatch(routingSource, /\bstyle="/, 'mesh-routing.js should avoid inline style= attributes');
});
