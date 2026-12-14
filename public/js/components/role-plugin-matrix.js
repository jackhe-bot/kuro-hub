/**
 * Kuro Hub — Pluginized Role Permission Matrix (Dual-Zone Transposed Component)
 *
 * Layer 1 (Zone A): Fixed 4-level Core Hub Scopes (Roles × 4 Core Scopes)
 * Layer 2 (Zone B): Dynamic Plugin & Extension Catalog (Transposed: Plugins × Roles)
 *
 * Lazily injects /styles/role-plugin-matrix.css without touching index.html or app.css.
 */

import { apiGet, apiPut } from '../api.js';
import { esc, toast as defaultToast } from '../components.js';

const CSS_LINK_ID = 'kuro-role-plugin-matrix-css';
const CSS_PATH = '/styles/role-plugin-matrix.css';
const CSS_HREF = '/styles/role-plugin-matrix.css?v=20261214v2';
const AVATAR_ASSET_VER = '20261212v1';

const CANONICAL_ROLES = Object.freeze([
  { id: 'chief', name: '群管家', shortName: '群管家', shortLabel: '管', tone: 'indigo' },
  { id: 'guardian', name: '安全守卫', shortName: '安全守卫', shortLabel: '安', tone: 'rose' },
  { id: 'reviewer', name: '自动审核员', shortName: '审核员', shortLabel: '审', tone: 'teal' },
  { id: 'operator', name: '运维专员', shortName: '运维', shortLabel: '维', tone: 'green' },
  { id: 'developer', name: '开发员', shortName: '开发员', shortLabel: '发', tone: 'blue' },
  { id: 'office', name: '办公助理', shortName: '办公', shortLabel: '办', tone: 'teal' },
  { id: 'researcher', name: '调研员', shortName: '调研员', shortLabel: '研', tone: 'amber' },
  { id: 'creator', name: '创作者', shortName: '创作者', shortLabel: '创', tone: 'rose' },
]);

const DEFAULT_CORE_SCOPES_META = Object.freeze([
  {
    id: 'read',
    key: 'read',
    label: '只读',
    sub: 'read',
    tone: 'ok',
    isVault: false,
    description: '全栈只读巡检（总览/门户/网关/VPS/组网/反代/PVE/日志/聊天室/定时）',
  },
  {
    id: 'write',
    key: 'write',
    label: '变更',
    sub: 'write',
    tone: 'blue',
    isVault: false,
    description: '常规运维变更（门户单卡编辑、VPS 探针、反代写前备份、PVE 快照、聊天室与定时调度）',
  },
  {
    id: 'high_risk',
    key: 'high_risk',
    label: '高危',
    sub: 'high_risk',
    tone: 'warn',
    isVault: false,
    description: '高危控制（系统设置/网关路由/删节点/WAF 切换/PVE 电源与销毁）',
  },
  {
    id: 'vault_lease',
    key: 'vault_lease',
    label: '密钥租约',
    sub: 'vault_lease',
    tone: 'vault',
    isVault: true,
    description: '【极高敏】密钥租约签发权限 · 默认仅安全守卫独占，严禁随意放开',
  },
]);

const CORE_SCOPE_SET = new Set(['read', 'write', 'high_risk', 'vault_lease']);
const BUILTIN_SCOPE_KEYS = new Set(['personal_notes', 'personal_ledger']);
const KNOWN_AVATAR_IDS = new Set([
  'chief',
  'guardian',
  'reviewer',
  'operator',
  'developer',
  'office',
  'researcher',
  'creator',
  'archivist',
  'experimenter',
  'mediator',
  'messenger',
  'planner',
  'responder',
  'scout',
  'storyteller',
  'supervisor',
  'treasurer',
]);
const TONE_KEYS = ['indigo', 'blue', 'teal', 'green', 'amber', 'rose'];

const SVG = Object.freeze({
  shieldCheck:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
  lock:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  check:
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  refresh:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  history:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>',
  search:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
  alert:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>',
});

/**
 * Lazily inject /styles/role-plugin-matrix.css once into document.head.
 */
export function ensureRolePluginMatrixStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById(CSS_LINK_ID)) return;
  const link = document.createElement('link');
  link.id = CSS_LINK_ID;
  link.rel = 'stylesheet';
  const manifestVer = typeof window !== 'undefined' ? window.__KURO_ASSET_MANIFEST__?.assets?.[CSS_PATH] : '';
  link.href = manifestVer ? `${CSS_PATH}?v=${encodeURIComponent(manifestVer)}` : CSS_HREF;
  document.head.appendChild(link);
}

function uniqueStrings(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const val = String(item ?? '').trim().toLowerCase();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function buildBuiltinPluginScopeMap(pluginCatalog) {
  const map = new Map();
  if (Array.isArray(pluginCatalog)) {
    for (const p of pluginCatalog) {
      if (p && p.kind === 'builtin' && p.id) {
        map.set(p.id, p.scopeKey || p.id);
      }
    }
  }
  if (map.size === 0) {
    map.set('personal_notes', 'personal_notes');
    map.set('personal_ledger', 'personal_ledger');
  }
  return map;
}

function normalizeRoleEntryClient(rawEntry, builtinScopeMap) {
  const entry = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};
  const hasCore = Array.isArray(entry.coreScopes);
  const hasPlugins = Array.isArray(entry.plugins);
  const rawHomenet = Array.isArray(entry.homenetScopes) ? uniqueStrings(entry.homenetScopes) : [];
  const rawExternals = Array.isArray(entry.externalMcps) ? uniqueStrings(entry.externalMcps) : [];

  const coreScopes = hasCore
    ? uniqueStrings(entry.coreScopes).filter((s) => CORE_SCOPE_SET.has(s))
    : rawHomenet.filter((s) => CORE_SCOPE_SET.has(s));

  let plugins;
  if (hasPlugins) {
    plugins = uniqueStrings(entry.plugins);
  } else {
    const builtinIds = [];
    for (const [pid, scopeKey] of builtinScopeMap.entries()) {
      if (rawHomenet.includes(scopeKey) || rawHomenet.includes(pid)) {
        builtinIds.push(pid);
      }
    }
    plugins = uniqueStrings([...builtinIds, ...rawExternals]);
  }

  return syncRoleEntryClient({ coreScopes, plugins }, builtinScopeMap);
}

function syncRoleEntryClient({ coreScopes, plugins }, builtinScopeMap) {
  const cleanCore = uniqueStrings(coreScopes).filter((s) => CORE_SCOPE_SET.has(s));
  const cleanPlugins = uniqueStrings(plugins);
  const pluginSet = new Set(cleanPlugins);

  const builtinScopes = [];
  const externalMcps = [];
  for (const pid of cleanPlugins) {
    if (builtinScopeMap.has(pid) || BUILTIN_SCOPE_KEYS.has(pid)) {
      builtinScopes.push(builtinScopeMap.get(pid) || pid);
    } else if (!CORE_SCOPE_SET.has(pid)) {
      externalMcps.push(pid);
    }
  }

  const scopeSet = new Set([...cleanCore, ...builtinScopes]);
  const canonicalOrder = [
    'read',
    'write',
    'high_risk',
    'personal_notes',
    'personal_ledger',
    'vault_lease',
  ];
  const homenetScopes = canonicalOrder.filter((s) => scopeSet.has(s));
  for (const sc of scopeSet) {
    if (!homenetScopes.includes(sc)) homenetScopes.push(sc);
  }

  return {
    coreScopes: cleanCore,
    plugins: [...pluginSet],
    homenetScopes,
    externalMcps,
  };
}

function clonePolicyClient(rawPolicy, builtinScopeMap) {
  const out = {};
  if (!rawPolicy || typeof rawPolicy !== 'object') return out;
  for (const [roleId, entry] of Object.entries(rawPolicy)) {
    if (!entry || typeof entry !== 'object') continue;
    out[roleId] = normalizeRoleEntryClient(entry, builtinScopeMap);
  }
  return out;
}

function isPolicyDifferent(draft, base) {
  const a = draft && typeof draft === 'object' ? draft : {};
  const b = base && typeof base === 'object' ? base : {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const rid of keys) {
    const ea = a[rid] || { coreScopes: [], plugins: [] };
    const eb = b[rid] || { coreScopes: [], plugins: [] };
    const ca = uniqueStrings(ea.coreScopes).sort().join(',');
    const cb = uniqueStrings(eb.coreScopes).sort().join(',');
    if (ca !== cb) return true;
    const pa = uniqueStrings(ea.plugins).sort().join(',');
    const pb = uniqueStrings(eb.plugins).sort().join(',');
    if (pa !== pb) return true;
  }
  return false;
}

function buildFallbackPluginCatalog(data) {
  const builtin = [
    {
      id: 'personal_notes',
      key: 'personal_notes',
      name: '随手记',
      kind: 'builtin',
      category: '个人空间',
      tone: 'teal',
      description: '个人空间随手记查询、新建、编辑、归档与导出 Markdown 独立授权域',
      scopeKey: 'personal_notes',
      defaultRoles: ['chief', 'office'],
      status: 'online',
      statusLabel: '内置模块',
      source: 'Kuro Hub 内置',
      installed: true,
      toolCount: null,
    },
    {
      id: 'personal_ledger',
      key: 'personal_ledger',
      name: '账本',
      kind: 'builtin',
      category: '个人空间',
      tone: 'indigo',
      description: '个人往来账读写独立授权域 · 强制受二级 PIN 锁与防爆破保护',
      scopeKey: 'personal_ledger',
      defaultRoles: ['chief', 'office'],
      status: 'online',
      statusLabel: '内置模块 · PIN 锁',
      source: 'Kuro Hub 内置',
      installed: true,
      toolCount: null,
    },
  ];

  const exts = Array.isArray(data?.allExternalMcps) && data.allExternalMcps.length > 0
    ? data.allExternalMcps
    : ['fnos', 'gitlab', 'github', 'gmail'];

  const extEntries = exts.map((id) => ({
    id,
    key: id,
    name: id,
    kind: 'external_mcp',
    category: '外部 MCP',
    tone: 'blue',
    description: `外部 MCP 插件 (${id})`,
    scopeKey: '',
    defaultRoles: [],
    status: 'online',
    statusLabel: '外部插件',
    source: '外部 MCP',
    installed: true,
    toolCount: null,
  }));

  return [...builtin, ...extEntries];
}

/**
 * Pure helper: computes cell-level & plugin-level differences against least-privilege defaults.
 */
export function buildRolePluginMatrixDiffStats(
  draft,
  defaults,
  pluginCatalog = [],
  roleIds = [],
  coreScopeKeys = ['read', 'write', 'high_risk', 'vault_lease']
) {
  let coreDiffCount = 0;
  let pluginDiffCount = 0;
  const diffPluginIds = new Set();

  for (const rid of roleIds) {
    const cur = draft?.[rid];
    const def = defaults?.[rid];
    const curCore = new Set(Array.isArray(cur?.coreScopes) ? cur.coreScopes : []);
    const defCore = new Set(Array.isArray(def?.coreScopes) ? def.coreScopes : []);
    for (const sk of coreScopeKeys) {
      if (curCore.has(sk) !== defCore.has(sk)) {
        coreDiffCount += 1;
      }
    }

    const curPlug = new Set(Array.isArray(cur?.plugins) ? cur.plugins : []);
    const defPlug = new Set(Array.isArray(def?.plugins) ? def.plugins : []);
    for (const p of pluginCatalog) {
      if (!p?.id) continue;
      if (curPlug.has(p.id) !== defPlug.has(p.id)) {
        pluginDiffCount += 1;
        diffPluginIds.add(p.id);
      }
    }
  }

  return {
    coreDiffCount,
    pluginDiffCount,
    diffPluginIds,
    totalDiffCount: coreDiffCount + pluginDiffCount,
  };
}

function resolveTone(role) {
  if (role?.tone && TONE_KEYS.includes(role.tone)) return role.tone;
  const key = String(role?.id || role?.name || '');
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return TONE_KEYS[hash % TONE_KEYS.length];
}

function renderFallbackAvatar(role, size = '') {
  const safe = role && typeof role === 'object' ? role : { id: '', name: 'A' };
  const tone = resolveTone(safe);
  const label = String(safe.shortLabel || safe.name || safe.id || 'A').trim().slice(0, 1);
  const av = String(safe.avatar || '').trim();
  const idLower = String(safe.id || '').trim().toLowerCase();
  const src = av.startsWith('data:image/')
    ? av
    : av.startsWith('/avatars/roles/')
      ? av
      : KNOWN_AVATAR_IDS.has(idLower)
        ? `/avatars/roles/${idLower}.png?v=${AVATAR_ASSET_VER}`
        : '';
  const sizeCls = size === 'sm' ? ' is-sm' : '';
  if (src) {
    return `<span class="rpm-avatar is-tone-${esc(tone)}${sizeCls}"><img src="${esc(src)}" alt="${esc(safe.name || safe.id || 'Agent')}" loading="lazy" /><span class="rpm-avatar-fallback">${esc(label)}</span></span>`;
  }
  return `<span class="rpm-avatar is-tone-${esc(tone)}${sizeCls}">${esc(label)}</span>`;
}

function statusDotClass(status) {
  const st = String(status || '').trim().toLowerCase();
  if (['online', 'ready', 'active'].includes(st)) return 'is-online';
  if (['degraded', 'warn', 'partial'].includes(st)) return 'is-warn';
  return 'is-offline';
}

/**
 * Mount the interactive dual-zone pluginized role permission matrix into `container`.
 *
 * @param {HTMLElement} container
 * @param {Object} [opts]
 * @param {Array} [opts.roles] Live role pool objects for names/avatars
 * @param {Function} [opts.renderRoleAvatar] Optional `(role, sizeCls) => html` renderer
 * @param {Function} [opts.toast] Optional toast notifier `(msg, type)`
 * @param {Function} [opts.apiGet] Optional GET helper
 * @param {Function} [opts.apiPut] Optional PUT helper
 * @param {Function} [opts.onSaved] Callback invoked after save/reset succeeds
 * @param {Object} [opts.initialData] Optional preloaded `/api/mcp-admin/role-policy` response
 */
export function mountRolePluginMatrix(container, opts = {}) {
  if (!container) {
    throw new Error('mountRolePluginMatrix requires a valid DOM container element');
  }

  ensureRolePluginMatrixStyles();

  // Prevent duplicate listeners if remounted on the same DOM node
  if (container.__rpmController && typeof container.__rpmController.destroy === 'function') {
    container.__rpmController.destroy();
  }

  const getFn = typeof opts.apiGet === 'function' ? opts.apiGet : apiGet;
  const putFn = typeof opts.apiPut === 'function' ? opts.apiPut : apiPut;
  const notify = typeof opts.toast === 'function' ? opts.toast : defaultToast;
  const customAvatarFn = typeof opts.renderRoleAvatar === 'function' ? opts.renderRoleAvatar : null;
  const onSaved = typeof opts.onSaved === 'function' ? opts.onSaved : null;

  let destroyed = false;
  let liveRoles = Array.isArray(opts.roles) ? [...opts.roles] : [];
  let data = null;
  let draft = null;
  let defaults = null;
  let pluginCatalog = [];
  let coreScopesMeta = [...DEFAULT_CORE_SCOPES_META];
  let builtinScopeMap = buildBuiltinPluginScopeMap([]);

  let loading = false;
  let saving = false;
  let resetting = false;
  let dirty = false;
  let errorMsg = '';

  let activeFilter = 'all'; // 'all' | 'builtin' | 'external_mcp' | 'diff'
  let searchQuery = '';
  let isComposing = false;
  let shellMounted = false;

  function renderAvatar(roleObj, size = 'xs') {
    if (customAvatarFn) {
      try {
        return customAvatarFn(roleObj, size);
      } catch {
        // fallback gracefully
      }
    }
    return renderFallbackAvatar(roleObj, size === 'xs' ? 'sm' : '');
  }

  function resolveOrderedRoles() {
    const liveMap = new Map();
    for (const r of liveRoles) {
      if (r && r.id) liveMap.set(String(r.id).trim().toLowerCase(), r);
    }

    const items = CANONICAL_ROLES.map((r) => {
      const live = liveMap.get(r.id);
      return {
        id: r.id,
        name: live?.name || r.name,
        shortName: live?.shortName || r.shortName || live?.name || r.name,
        notes: live?.title || live?.description || '',
        roleObj: live || r,
      };
    });

    const seen = new Set(items.map((r) => r.id));
    const sourcePolicy = draft || data?.policy || defaults || {};
    for (const rid of Object.keys(sourcePolicy)) {
      if (seen.has(rid)) continue;
      seen.add(rid);
      const live = liveMap.get(rid);
      const dispName = live?.name || rid;
      items.push({
        id: rid,
        name: dispName,
        shortName: live?.shortName || (dispName.length > 4 ? dispName.slice(0, 4) : dispName),
        notes: live?.title || '',
        roleObj: live || { id: rid, name: dispName, shortLabel: dispName.slice(0, 1).toUpperCase() },
      });
    }
    return items;
  }

  function applyResponseData(res, { forceDraft = false } = {}) {
    data = res && typeof res === 'object' ? res : null;
    coreScopesMeta =
      Array.isArray(res?.coreScopesMeta) && res.coreScopesMeta.length > 0
        ? res.coreScopesMeta
        : [...DEFAULT_CORE_SCOPES_META];
    pluginCatalog =
      Array.isArray(res?.pluginCatalog) && res.pluginCatalog.length > 0
        ? res.pluginCatalog
        : buildFallbackPluginCatalog(res);
    builtinScopeMap = buildBuiltinPluginScopeMap(pluginCatalog);
    defaults = clonePolicyClient(res?.defaults || {}, builtinScopeMap);

    const serverPolicy = clonePolicyClient(res?.policy || res?.defaults || {}, builtinScopeMap);
    if (data) data.policy = serverPolicy;

    if (!dirty || forceDraft || !draft) {
      draft = clonePolicyClient(serverPolicy, builtinScopeMap);
      dirty = false;
    }
  }

  function getFilteredPlugins(diffPluginIds) {
    const q = searchQuery.trim().toLowerCase();
    return pluginCatalog.filter((p) => {
      if (activeFilter === 'builtin' && p.kind !== 'builtin') return false;
      if (activeFilter === 'external_mcp' && p.kind !== 'external_mcp') return false;
      if (activeFilter === 'diff' && !diffPluginIds.has(p.id)) return false;
      if (!q) return true;
      const haystack = [
        p.name,
        p.id,
        p.key,
        p.category,
        p.description,
        p.source,
        p.statusLabel,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  function renderHeaderHtml(roleItems) {
    const busy = loading || saving || resetting;
    const vaultHolders = draft
      ? roleItems
          .filter((r) => Array.isArray(draft[r.id]?.coreScopes) && draft[r.id].coreScopes.includes('vault_lease'))
          .map((r) => r.name)
      : [];
    const isVaultGuardianOnly =
      vaultHolders.length === 1 &&
      Array.isArray(draft?.guardian?.coreScopes) &&
      draft.guardian.coreScopes.includes('vault_lease');
    const vaultSummaryLabel = !draft
      ? 'vault_lease 策略加载中'
      : vaultHolders.length === 0
        ? 'vault_lease：无角色开启'
        : isVaultGuardianOnly
          ? 'vault_lease 独占：安全守卫'
          : `vault_lease 已授权：${vaultHolders.join('、')}`;

    return `
      <div class="rpm-head-left">
        <div class="rpm-title-row">
          <h3 class="rpm-title">
            <span class="rpm-ico">${SVG.shieldCheck}</span>
            <span>角色 × 插件化权限矩阵</span>
          </h3>
          <span class="rpm-pill is-indigo">双层最小权限隔离</span>
          ${dirty ? '<span class="rpm-pill is-warn">有未保存修改</span>' : ''}
        </div>
        <p class="rpm-desc">
          <strong>Zone A</strong> 管理固定 4 级核心底座权限（<code class="rpm-inline-code">vault_lease</code> 默认仅安全守卫独占）；<strong>Zone B</strong> 纵向承载内置业务模块与动态外部 MCP 插件，随时扩展不横向溢出。
        </p>
      </div>
      <div class="rpm-head-right">
        <span class="rpm-vault-pill ${isVaultGuardianOnly ? 'is-exclusive' : vaultHolders.length > 1 ? 'is-expanded' : ''}" title="密钥租约签发权限（vault_lease）当前归属角色">
          <span class="rpm-ico">${SVG.lock}</span>
          <span>${esc(vaultSummaryLabel)}</span>
        </span>
        <button type="button" class="rpm-icon-btn" data-rpm-action="refresh" title="重新拉取已安装 MCP 插件与权限策略" ${busy ? 'disabled' : ''}>
          <span class="rpm-ico">${SVG.refresh}</span>
          <span>${loading ? '同步中…' : '刷新'}</span>
        </button>
      </div>
    `;
  }

  function renderCoreTableHtml(roleItems) {
    const busy = saving || resetting;
    return `
      <div class="rpm-core-table-wrap">
        <table class="rpm-core-table" aria-label="核心底座能力分级矩阵">
          <thead>
            <tr>
              <th class="rpm-core-th-role">角色</th>
              ${coreScopesMeta
                .map(
                  (col) => `
                <th class="rpm-core-th-scope ${col.isVault ? 'is-vault-col' : ''} ${col.tone === 'warn' ? 'is-warn-col' : ''}" title="${esc(col.description || '')}">
                  <div class="rpm-col-title">
                    ${col.isVault ? `<span class="rpm-vault-ico">${SVG.lock}</span>` : ''}
                    <span>${esc(col.label || col.key)}</span>
                    ${col.isVault ? '<span class="rpm-vault-badge">高敏</span>' : ''}
                  </div>
                  <div class="rpm-col-sub">${esc(col.sub || col.key)}</div>
                </th>
              `
                )
                .join('')}
            </tr>
          </thead>
          <tbody>
            ${roleItems
              .map((item) => {
                const entry = draft?.[item.id] || { coreScopes: [] };
                const defEntry = defaults?.[item.id] || { coreScopes: [] };
                const curSet = new Set(Array.isArray(entry.coreScopes) ? entry.coreScopes : []);
                const defSet = new Set(Array.isArray(defEntry.coreScopes) ? defEntry.coreScopes : []);
                return `
                  <tr class="rpm-row ${item.id === 'guardian' ? 'is-guardian-row' : ''}">
                    <td class="rpm-role-cell" title="${esc(item.notes || `${item.name} (${item.id})`)}">
                      <div class="rpm-role-info">
                        ${renderAvatar(item.roleObj, 'xs')}
                        <div class="rpm-role-meta">
                          <span class="rpm-role-name">${esc(item.name)}</span>
                          <span class="rpm-role-id">${esc(item.id)}</span>
                        </div>
                      </div>
                    </td>
                    ${coreScopesMeta
                      .map((col) => {
                        const isOn = curSet.has(col.key);
                        const isDiff = defSet.has(col.key) !== isOn;
                        const tip = `${item.name} · ${col.label} (${col.key})：当前${isOn ? '已允许' : '未授权'}${isDiff ? '（与最小权限默认不同）' : ''} — 点击${isOn ? '关闭' : '开启'}。${col.description || ''}`;
                        return `
                          <td class="rpm-core-cell ${col.isVault ? 'is-vault-col' : ''}">
                            <button
                              type="button"
                              class="rpm-toggle ${isOn ? 'is-on' : ''} ${col.tone ? `is-tone-${esc(col.tone)}` : ''} ${isDiff ? 'is-custom' : ''}"
                              data-rpm-core-toggle="1"
                              data-rpm-role="${esc(item.id)}"
                              data-rpm-key="${esc(col.key)}"
                              aria-pressed="${isOn ? 'true' : 'false'}"
                              title="${esc(tip)}"
                              ${busy ? 'disabled' : ''}
                            >
                              ${
                                isOn
                                  ? `${col.isVault ? SVG.lock : SVG.check}<span>${col.isVault ? '租约' : '允许'}</span>`
                                  : '<span class="rpm-off-dash">—</span>'
                              }
                            </button>
                          </td>
                        `;
                      })
                      .join('')}
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderFilterPillsHtml(diffStats) {
    const totalCount = pluginCatalog.length;
    const builtinCount = pluginCatalog.filter((p) => p.kind === 'builtin').length;
    const extCount = pluginCatalog.filter((p) => p.kind === 'external_mcp').length;
    const diffCount = diffStats.diffPluginIds.size;

    const pills = [
      { id: 'all', label: '全部', count: totalCount },
      { id: 'builtin', label: '内置模块', count: builtinCount },
      { id: 'external_mcp', label: '外部 MCP', count: extCount },
      { id: 'diff', label: '已偏离默认', count: diffCount },
    ];

    return pills
      .map(
        (pill) => `
        <button
          type="button"
          class="rpm-filter-pill ${activeFilter === pill.id ? 'is-active' : ''}"
          data-rpm-filter="${esc(pill.id)}"
          aria-pressed="${activeFilter === pill.id ? 'true' : 'false'}"
        >
          <span>${esc(pill.label)}</span>
          <span class="rpm-filter-count">(${pill.count})</span>
        </button>
      `
      )
      .join('');
  }

  function renderPluginTableHtml(roleItems, diffStats) {
    const busy = saving || resetting;
    const visiblePlugins = getFilteredPlugins(diffStats.diffPluginIds);

    if (visiblePlugins.length === 0) {
      return `
        <div class="rpm-empty-filter">
          <div>未找到符合当前筛选条件的插件能力</div>
          <button type="button" class="rpm-btn is-subtle" data-rpm-action="clear-filters">清除筛选与搜索</button>
        </div>
      `;
    }

    return `
      <div class="rpm-plugin-table-wrap">
        <table class="rpm-plugin-table" aria-label="插件与扩展能力权限转置矩阵">
          <thead>
            <tr>
              <th class="rpm-th-plugin">插件 / 扩展能力（${visiblePlugins.length}）</th>
              ${roleItems
                .map(
                  (role) => `
                <th class="rpm-th-role-col ${role.id === 'guardian' ? 'is-guardian-col' : ''}" title="${esc(role.notes || `${role.name} (${role.id})`)}">
                  <div class="rpm-th-role-stack">
                    ${renderAvatar(role.roleObj, 'xs')}
                    <span class="rpm-th-role-name">${esc(role.shortName)}</span>
                  </div>
                </th>
              `
                )
                .join('')}
            </tr>
          </thead>
          <tbody>
            ${visiblePlugins
              .map((plugin) => {
                const isBuiltin = plugin.kind === 'builtin';
                const hasRowDiff = diffStats.diffPluginIds.has(plugin.id);
                const grantedCount = roleItems.reduce((acc, r) => {
                  const pList = draft?.[r.id]?.plugins;
                  return acc + (Array.isArray(pList) && pList.includes(plugin.id) ? 1 : 0);
                }, 0);
                const allGranted = roleItems.length > 0 && grantedCount === roleItems.length;
                const tone = plugin.tone || (isBuiltin ? 'teal' : 'blue');

                return `
                  <tr class="rpm-row ${hasRowDiff ? 'is-row-diff' : ''}">
                    <td class="rpm-plugin-cell" title="${esc(plugin.description || `${plugin.name} (${plugin.id})`)}">
                      <div class="rpm-plugin-top">
                        <span class="rpm-kind-badge ${isBuiltin ? 'is-builtin' : 'is-external'}">
                          ${isBuiltin ? '内置模块' : 'MCP 插件'}
                        </span>
                        <span class="rpm-plugin-name">${esc(plugin.name || plugin.id)}</span>
                        ${
                          !isBuiltin
                            ? `<span class="rpm-status-dot ${statusDotClass(plugin.status)}" title="${esc(`状态：${plugin.statusLabel || plugin.status || '未知'}`)}"></span>`
                            : ''
                        }
                      </div>
                      <div class="rpm-plugin-meta">
                        <span class="rpm-plugin-id">${esc(plugin.id)}</span>
                        ${plugin.category ? `<span class="rpm-plugin-chip">${esc(plugin.category)}</span>` : ''}
                        ${
                          Number.isFinite(plugin.toolCount) && plugin.toolCount > 0
                            ? `<span class="rpm-plugin-chip">${plugin.toolCount} 工具</span>`
                            : ''
                        }
                        <button
                          type="button"
                          class="rpm-row-batch-btn"
                          data-rpm-plugin-batch="${esc(plugin.id)}"
                          title="${esc(allGranted ? `点击清空「${plugin.name}」的全部角色授权` : `点击将「${plugin.name}」一键授权给全部角色`)}"
                          ${busy ? 'disabled' : ''}
                        >${grantedCount}/${roleItems.length}</button>
                      </div>
                      ${
                        plugin.description
                          ? `<div class="rpm-plugin-desc">${esc(plugin.description)}</div>`
                          : ''
                      }
                    </td>
                    ${roleItems
                      .map((role) => {
                        const curPlugins = draft?.[role.id]?.plugins || [];
                        const defPlugins = defaults?.[role.id]?.plugins || [];
                        const isOn = curPlugins.includes(plugin.id);
                        const isDiff = defPlugins.includes(plugin.id) !== isOn;
                        const tip = `${plugin.name} (${plugin.id}) × ${role.name}：当前${isOn ? '已允许' : '未授权'}${isDiff ? '（与最小权限默认不同）' : ''} — 点击${isOn ? '关闭' : '开启'}`;
                        return `
                          <td class="rpm-plugin-matrix-cell">
                            <button
                              type="button"
                              class="rpm-toggle ${isOn ? 'is-on' : ''} is-tone-${esc(tone)} ${isDiff ? 'is-custom' : ''}"
                              data-rpm-plugin-toggle="1"
                              data-rpm-role="${esc(role.id)}"
                              data-rpm-plugin="${esc(plugin.id)}"
                              aria-pressed="${isOn ? 'true' : 'false'}"
                              title="${esc(tip)}"
                              ${busy ? 'disabled' : ''}
                            >
                              ${isOn ? `${SVG.check}<span>允许</span>` : '<span class="rpm-off-dash">—</span>'}
                            </button>
                          </td>
                        `;
                      })
                      .join('')}
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderFooterHtml() {
    const busy = saving || resetting;
    return `
      <div class="rpm-footer-hint">
        ${
          dirty
            ? '<span class="rpm-dirty-dot" aria-hidden="true"></span><span>检测到权限矩阵有未保存变更，点击右侧「保存权限矩阵」立即生效</span>'
            : '<span>点击单元格胶囊即可切换权限 · 虚线边框与角标表示与最小权限默认不同</span>'
        }
      </div>
      <div class="rpm-footer-actions">
        <button type="button" class="rpm-btn is-subtle" data-rpm-action="reset" ${busy || !draft ? 'disabled' : ''}>
          ${SVG.history}
          <span>${resetting ? '恢复中…' : '恢复最小权限默认'}</span>
        </button>
        <button type="button" class="rpm-btn is-primary" data-rpm-action="save" ${busy || !draft ? 'disabled' : ''}>
          ${SVG.check}
          <span>${saving ? '保存中…' : '保存权限矩阵'}</span>
        </button>
      </div>
    `;
  }

  function mountShell() {
    shellMounted = true;
    container.innerHTML = `
      <section class="rpm-card" aria-label="角色与插件化权限分级矩阵">
        <div class="rpm-head" data-rpm-slot="head"></div>
        <div class="rpm-zones">
          <div class="rpm-zone rpm-zone-core">
            <div class="rpm-zone-head">
              <div class="rpm-zone-title-wrap">
                <span class="rpm-zone-tag is-core">Zone A</span>
                <span class="rpm-zone-title">核心底座能力分级</span>
                <span class="rpm-pill is-subtle">4 项固定底座</span>
              </div>
              <div class="rpm-zone-meta" data-rpm-slot="core-meta"></div>
            </div>
            <div data-rpm-slot="core-body"></div>
          </div>

          <div class="rpm-zone rpm-zone-plugins">
            <div class="rpm-zone-head">
              <div class="rpm-zone-title-wrap">
                <span class="rpm-zone-tag is-plugins">Zone B</span>
                <span class="rpm-zone-title">插件与扩展能力权限</span>
                <span class="rpm-pill is-teal">纵横转置 · 插件 × 角色</span>
              </div>
              <div class="rpm-zone-meta" data-rpm-slot="plugin-meta"></div>
            </div>
            <div class="rpm-toolbar">
              <div class="rpm-filter-group" role="group" aria-label="按插件类型筛选" data-rpm-slot="filters"></div>
              <div class="rpm-search-wrap">
                <span class="rpm-search-ico">${SVG.search}</span>
                <input
                  type="search"
                  class="rpm-search-input"
                  placeholder="搜索插件名称、ID、分类或描述…"
                  aria-label="搜索插件"
                  autocomplete="off"
                  spellcheck="false"
                />
                <button type="button" class="rpm-search-clear" data-rpm-action="clear-search" aria-label="清空搜索" hidden>×</button>
              </div>
            </div>
            <div data-rpm-slot="plugin-table"></div>
          </div>
        </div>
        <div class="rpm-footer" data-rpm-slot="footer"></div>
      </section>
    `;

    const inputEl = container.querySelector('.rpm-search-input');
    if (inputEl) {
      inputEl.value = searchQuery;
      inputEl.addEventListener('compositionstart', () => {
        isComposing = true;
      });
      inputEl.addEventListener('compositionend', (e) => {
        isComposing = false;
        searchQuery = String(e.target?.value || '');
        updateDynamicSlots({ onlyPluginZone: true });
      });
      inputEl.addEventListener('input', (e) => {
        if (isComposing || e.isComposing) return;
        searchQuery = String(e.target?.value || '');
        updateDynamicSlots({ onlyPluginZone: true });
      });
    }
  }

  function updateDynamicSlots({ onlyPluginZone = false } = {}) {
    if (destroyed) return;

    if (!draft) {
      shellMounted = false;
      const roleItems = resolveOrderedRoles();
      const bodyState =
        loading
          ? '<div class="rpm-state">正在加载角色 × 插件化权限矩阵…</div>'
          : `
            <div class="rpm-state is-error">
              <span style="display:inline-flex;align-items:center;gap:7px;">
                <span class="rpm-ico">${SVG.alert}</span>
                <span>${esc(errorMsg || '加载角色权限策略失败')}</span>
              </span>
              <button type="button" class="rpm-btn is-primary" data-rpm-action="refresh">
                ${SVG.refresh}
                <span>重试</span>
              </button>
            </div>
          `;
      container.innerHTML = `
        <section class="rpm-card" aria-label="角色与插件化权限分级矩阵">
          <div class="rpm-head">${renderHeaderHtml(roleItems)}</div>
          ${bodyState}
        </section>
      `;
      return;
    }

    if (!shellMounted) {
      mountShell();
    }

    const roleItems = resolveOrderedRoles();
    const roleIds = roleItems.map((r) => r.id);
    const coreScopeKeys = coreScopesMeta.map((c) => c.key);
    const diffStats = buildRolePluginMatrixDiffStats(
      draft,
      defaults,
      pluginCatalog,
      roleIds,
      coreScopeKeys
    );

    const prevWrap = container.querySelector('.rpm-plugin-table-wrap');
    const prevScrollLeft = prevWrap ? prevWrap.scrollLeft : 0;
    const prevScrollTop = prevWrap ? prevWrap.scrollTop : 0;

    if (!onlyPluginZone) {
      const headSlot = container.querySelector('[data-rpm-slot="head"]');
      if (headSlot) headSlot.innerHTML = renderHeaderHtml(roleItems);

      const coreMetaSlot = container.querySelector('[data-rpm-slot="core-meta"]');
      if (coreMetaSlot) {
        coreMetaSlot.innerHTML =
          diffStats.coreDiffCount > 0
            ? `<span class="rpm-pill is-warn">${diffStats.coreDiffCount} 处偏离默认</span>`
            : '<span>与最小权限默认一致</span>';
      }

      const coreBodySlot = container.querySelector('[data-rpm-slot="core-body"]');
      if (coreBodySlot) coreBodySlot.innerHTML = renderCoreTableHtml(roleItems);

      const footerSlot = container.querySelector('[data-rpm-slot="footer"]');
      if (footerSlot) footerSlot.innerHTML = renderFooterHtml();
    }

    const visibleCount = getFilteredPlugins(diffStats.diffPluginIds).length;
    const pluginMetaSlot = container.querySelector('[data-rpm-slot="plugin-meta"]');
    if (pluginMetaSlot) {
      pluginMetaSlot.innerHTML = `
        <span>显示 <strong>${visibleCount}</strong> / ${pluginCatalog.length} 项插件</span>
        ${
          diffStats.diffPluginIds.size > 0
            ? `<span class="rpm-pill is-warn">${diffStats.diffPluginIds.size} 项偏离默认</span>`
            : ''
        }
      `;
    }

    const filtersSlot = container.querySelector('[data-rpm-slot="filters"]');
    if (filtersSlot) filtersSlot.innerHTML = renderFilterPillsHtml(diffStats);

    const clearBtn = container.querySelector('[data-rpm-action="clear-search"]');
    if (clearBtn) clearBtn.hidden = !searchQuery;

    const pluginTableSlot = container.querySelector('[data-rpm-slot="plugin-table"]');
    if (pluginTableSlot) {
      pluginTableSlot.innerHTML = renderPluginTableHtml(roleItems, diffStats);
      const nextWrap = pluginTableSlot.querySelector('.rpm-plugin-table-wrap');
      if (nextWrap) {
        if (prevScrollLeft > 0) nextWrap.scrollLeft = prevScrollLeft;
        if (prevScrollTop > 0) nextWrap.scrollTop = prevScrollTop;
      }
    }
  }

  function ensureDraftRole(roleId) {
    if (!draft) draft = {};
    if (!draft[roleId]) {
      draft[roleId] = syncRoleEntryClient({ coreScopes: [], plugins: [] }, builtinScopeMap);
    }
    return draft[roleId];
  }

  function toggleCoreScope(roleId, scopeKey) {
    if (!roleId || !scopeKey || saving || resetting) return;
    const entry = ensureDraftRole(roleId);
    const set = new Set(entry.coreScopes);
    if (set.has(scopeKey)) set.delete(scopeKey);
    else set.add(scopeKey);
    draft[roleId] = syncRoleEntryClient(
      { coreScopes: [...set], plugins: entry.plugins },
      builtinScopeMap
    );
    dirty = isPolicyDifferent(draft, data?.policy || defaults || {});
    updateDynamicSlots();
  }

  function togglePlugin(roleId, pluginId) {
    if (!roleId || !pluginId || saving || resetting) return;
    const entry = ensureDraftRole(roleId);
    const set = new Set(entry.plugins);
    if (set.has(pluginId)) set.delete(pluginId);
    else set.add(pluginId);
    draft[roleId] = syncRoleEntryClient(
      { coreScopes: entry.coreScopes, plugins: [...set] },
      builtinScopeMap
    );
    dirty = isPolicyDifferent(draft, data?.policy || defaults || {});
    updateDynamicSlots();
  }

  function togglePluginBatch(pluginId) {
    if (!pluginId || saving || resetting) return;
    const roleItems = resolveOrderedRoles();
    if (roleItems.length === 0) return;
    const allOn = roleItems.every((r) => draft?.[r.id]?.plugins?.includes(pluginId));
    for (const r of roleItems) {
      const entry = ensureDraftRole(r.id);
      const set = new Set(entry.plugins);
      if (allOn) set.delete(pluginId);
      else set.add(pluginId);
      draft[r.id] = syncRoleEntryClient(
        { coreScopes: entry.coreScopes, plugins: [...set] },
        builtinScopeMap
      );
    }
    dirty = isPolicyDifferent(draft, data?.policy || defaults || {});
    updateDynamicSlots();
  }

  async function refresh({ force = false, silent = false } = {}) {
    if (destroyed || (loading && !force)) return;
    loading = true;
    if (!silent) {
      errorMsg = '';
      updateDynamicSlots();
    }
    try {
      const res = await getFn('/api/mcp-admin/role-policy');
      if (destroyed) return;
      applyResponseData(res, { forceDraft: force });
      errorMsg = '';
    } catch (err) {
      if (destroyed) return;
      errorMsg = err?.message || '加载角色插件权限矩阵失败';
      if (draft) notify(errorMsg, 'danger');
    } finally {
      loading = false;
      if (!destroyed) updateDynamicSlots();
    }
  }

  async function handleSave() {
    if (destroyed || saving || resetting || !draft) return;
    saving = true;
    updateDynamicSlots();
    try {
      const cleanPolicy = {};
      for (const [roleId, entry] of Object.entries(draft)) {
        cleanPolicy[roleId] = syncRoleEntryClient(entry, builtinScopeMap);
      }
      const res = await putFn('/api/mcp-admin/role-policy', {
        policyFormat: 'pluginized',
        policy: cleanPolicy,
      });
      if (destroyed) return;
      applyResponseData(res, { forceDraft: true });
      dirty = false;
      errorMsg = '';
      notify('已保存角色 × 插件权限矩阵，即时生效', 'ok');
      onSaved?.(res);
    } catch (err) {
      if (!destroyed) notify(err?.message || '保存角色权限矩阵失败', 'danger');
    } finally {
      saving = false;
      if (!destroyed) updateDynamicSlots();
    }
  }

  async function handleReset() {
    if (destroyed || saving || resetting) return;
    resetting = true;
    updateDynamicSlots();
    try {
      const res = await putFn('/api/mcp-admin/role-policy', { reset: true });
      if (destroyed) return;
      applyResponseData(res, { forceDraft: true });
      dirty = false;
      errorMsg = '';
      notify('已恢复最小权限默认策略', 'ok');
      onSaved?.(res);
    } catch (err) {
      if (!destroyed) notify(err?.message || '恢复默认权限矩阵失败', 'danger');
    } finally {
      resetting = false;
      if (!destroyed) updateDynamicSlots();
    }
  }

  function onClick(e) {
    const target = e.target?.closest?.('button');
    if (!target || !container.contains(target)) return;

    if (target.hasAttribute('data-rpm-core-toggle')) {
      toggleCoreScope(
        target.getAttribute('data-rpm-role') || '',
        target.getAttribute('data-rpm-key') || ''
      );
      return;
    }

    if (target.hasAttribute('data-rpm-plugin-toggle')) {
      togglePlugin(
        target.getAttribute('data-rpm-role') || '',
        target.getAttribute('data-rpm-plugin') || ''
      );
      return;
    }

    const batchPluginId = target.getAttribute('data-rpm-plugin-batch');
    if (batchPluginId) {
      togglePluginBatch(batchPluginId);
      return;
    }

    const filterId = target.getAttribute('data-rpm-filter');
    if (filterId) {
      activeFilter = filterId;
      updateDynamicSlots({ onlyPluginZone: true });
      return;
    }

    const action = target.getAttribute('data-rpm-action');
    if (action === 'save') {
      void handleSave();
    } else if (action === 'reset') {
      void handleReset();
    } else if (action === 'refresh') {
      void refresh({ force: false });
    } else if (action === 'clear-search') {
      searchQuery = '';
      const inputEl = container.querySelector('.rpm-search-input');
      if (inputEl) {
        inputEl.value = '';
        inputEl.focus();
      }
      updateDynamicSlots({ onlyPluginZone: true });
    } else if (action === 'clear-filters') {
      activeFilter = 'all';
      searchQuery = '';
      const inputEl = container.querySelector('.rpm-search-input');
      if (inputEl) inputEl.value = '';
      updateDynamicSlots({ onlyPluginZone: true });
    }
  }

  function onAvatarError(e) {
    const img = e?.target;
    if (img && img.tagName === 'IMG') {
      const av = img.closest('.rpm-avatar');
      if (av) av.classList.add('img-failed');
    }
  }

  container.addEventListener('click', onClick);
  container.addEventListener('error', onAvatarError, true);

  const controller = {
    refresh,
    setRoles(nextRoles) {
      if (Array.isArray(nextRoles)) {
        liveRoles = [...nextRoles];
        if (!destroyed && draft) updateDynamicSlots();
      }
    },
    getState() {
      return {
        loading,
        saving,
        resetting,
        dirty,
        error: errorMsg,
        policy: data?.policy || null,
        draft,
        defaults,
        pluginCatalog,
        coreScopesMeta,
      };
    },
    isDirty() {
      return dirty;
    },
    destroy() {
      destroyed = true;
      container.removeEventListener('click', onClick);
      container.removeEventListener('error', onAvatarError, true);
      if (container.__rpmController === controller) {
        delete container.__rpmController;
      }
    },
  };

  container.__rpmController = controller;

  if (opts.initialData && typeof opts.initialData === 'object') {
    applyResponseData(opts.initialData, { forceDraft: true });
    updateDynamicSlots();
  } else {
    void refresh({ force: true });
  }

  return controller;
}

/**
 * Convenience helper for template-based views:
 * - If given a DOM Element, mounts directly and returns the controller.
 * - If given an options object `{ id }`, returns a placeholder host `<div>` HTML string.
 */
export function renderRolePluginPermissionSection(containerOrOpts, maybeOpts = {}) {
  if (
    containerOrOpts &&
    typeof containerOrOpts === 'object' &&
    typeof containerOrOpts.appendChild === 'function'
  ) {
    return mountRolePluginMatrix(containerOrOpts, maybeOpts);
  }
  const id = String(containerOrOpts?.id || 'rolePluginMatrixHost').trim();
  return `<div id="${esc(id)}" class="rpm-mount-host"></div>`;
}
