export const ROLE_MCP_SETTING_KEY = 'role_mcp_policy';

// =============================================================================
// Layer 1: Fixed Core Hub Scopes (4 foundational infrastructure levels)
// =============================================================================

export const CORE_HUB_SCOPES = Object.freeze([
  'read',
  'write',
  'high_risk',
  'vault_lease',
]);

export const CORE_HUB_SCOPES_META = Object.freeze([
  Object.freeze({
    id: 'read',
    key: 'read',
    label: '只读',
    sub: 'read',
    tone: 'ok',
    isVault: false,
    highSensitivity: false,
    description: '全栈只读巡检（总览/门户/网关/VPS/组网/反代/PVE/日志/聊天室/定时）',
  }),
  Object.freeze({
    id: 'write',
    key: 'write',
    label: '变更',
    sub: 'write',
    tone: 'blue',
    isVault: false,
    highSensitivity: false,
    description: '常规运维变更（门户单卡编辑、VPS 探针、反代写前备份、PVE 快照、聊天室与定时调度）',
  }),
  Object.freeze({
    id: 'high_risk',
    key: 'high_risk',
    label: '高危',
    sub: 'high_risk',
    tone: 'warn',
    isVault: false,
    highSensitivity: true,
    description: '高危控制（系统设置/网关路由/删节点/WAF 切换/PVE 电源与销毁）',
  }),
  Object.freeze({
    id: 'vault_lease',
    key: 'vault_lease',
    label: '密钥租约',
    sub: 'vault_lease',
    tone: 'vault',
    isVault: true,
    highSensitivity: true,
    description: '【极高敏】密钥租约签发权限 · 默认仅安全守卫独占，严禁随意放开',
  }),
]);

// =============================================================================
// Layer 2: Declarative Built-in Business Module Plugins + Dynamic External MCPs
// =============================================================================

export const BUILTIN_MODULE_PLUGINS = Object.freeze([
  Object.freeze({
    id: 'personal_notes',
    key: 'personal_notes',
    name: '随手记',
    kind: 'builtin',
    category: '个人空间',
    tone: 'teal',
    description: '个人空间随手记查询、新建、编辑、归档与导出 Markdown 独立授权域',
    scopeKey: 'personal_notes',
    defaultRoles: Object.freeze(['chief', 'office']),
    status: 'online',
    statusLabel: '内置模块',
    source: 'Kuro Hub 内置',
  }),
  Object.freeze({
    id: 'personal_ledger',
    key: 'personal_ledger',
    name: '账本',
    kind: 'builtin',
    category: '个人空间',
    tone: 'indigo',
    description: '个人往来账读写独立授权域 · 强制受二级 PIN 锁与防爆破保护',
    scopeKey: 'personal_ledger',
    defaultRoles: Object.freeze(['chief', 'office']),
    status: 'online',
    statusLabel: '内置模块 · PIN 锁',
    source: 'Kuro Hub 内置',
  }),
]);

// Backward-compatible canonical scope list (exact historical ordering preserved)
export const ALL_HOMENET_SCOPES = Object.freeze([
  'read',
  'write',
  'high_risk',
  'personal_notes',
  'personal_ledger',
  'vault_lease',
]);

// Canonical default external MCP IDs (kept for backward compatibility & ordering,
// NO LONGER a hard ceiling blocking newly installed dynamic MCP plugins)
export const ALL_EXTERNAL_MCPS = Object.freeze([
  'fnos',
  'gitlab',
  'github',
  'gmail',
  'media-hub',
]);

export const CANONICAL_EXTERNAL_MCP_META = Object.freeze({
  fnos: Object.freeze({
    id: 'fnos',
    key: 'fnos',
    name: '飞牛 NAS（fnOS）',
    kind: 'external_mcp',
    category: '外部 MCP',
    tone: 'teal',
    description: '飞牛 NAS 文件系统、存储池、系统状态与 Docker 容器管理',
    source: '12 号机 DSH',
    defaultRoles: Object.freeze(['chief', 'guardian', 'operator']),
  }),
  gitlab: Object.freeze({
    id: 'gitlab',
    key: 'gitlab',
    name: 'GitLab',
    kind: 'external_mcp',
    category: '外部 MCP',
    tone: 'amber',
    description: 'GitLab 代码仓库、MR、Issue 与 CI/CD 流水线',
    source: '12 号机 DSH',
    defaultRoles: Object.freeze(['chief', 'guardian', 'reviewer', 'operator', 'developer']),
  }),
  github: Object.freeze({
    id: 'github',
    key: 'github',
    name: 'GitHub',
    kind: 'external_mcp',
    category: '外部 MCP',
    tone: 'indigo',
    description: 'GitHub 仓库、PR、Issue 与开源检索',
    source: '12 号机 DSH',
    defaultRoles: Object.freeze(['chief', 'guardian', 'reviewer', 'operator', 'developer', 'researcher']),
  }),
  gmail: Object.freeze({
    id: 'gmail',
    key: 'gmail',
    name: 'Gmail',
    kind: 'external_mcp',
    category: '外部 MCP',
    tone: 'rose',
    description: 'Gmail 邮件查询、阅读与草稿收发',
    source: '12 号机 DSH',
    defaultRoles: Object.freeze(['chief', 'office']),
  }),
  'media-hub': Object.freeze({
    id: 'media-hub',
    key: 'media-hub',
    name: '影音中枢（Media Hub）',
    kind: 'external_mcp',
    category: '个人空间',
    tone: 'indigo',
    description: 'MoviePilot / qBittorrent / Emby / OpenList 跨端库存盘点、海报搜片与下载调度',
    source: 'Kuro Hub 内置插件',
    defaultRoles: Object.freeze(['chief', 'operator', 'researcher']),
  }),
});

const CORE_HUB_SCOPE_SET = new Set(CORE_HUB_SCOPES);
const BUILTIN_MODULE_PLUGIN_IDS = Object.freeze(BUILTIN_MODULE_PLUGINS.map((p) => p.id));
const BUILTIN_MODULE_PLUGIN_ID_SET = new Set(BUILTIN_MODULE_PLUGIN_IDS);
const BUILTIN_PLUGIN_BY_ID = new Map(BUILTIN_MODULE_PLUGINS.map((p) => [p.id, p]));
const BUILTIN_PLUGIN_BY_SCOPE = new Map(BUILTIN_MODULE_PLUGINS.map((p) => [p.scopeKey, p]));
const CANONICAL_EXTERNAL_MCP_SET = new Set(ALL_EXTERNAL_MCPS);

const SAFE_ROLE_ID_RE = /^[a-z0-9_-]{1,32}$/;
export const SAFE_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// Core homenet MCP is governed by Layer 1; dsh-remote-mcp is an offline status placeholder card
const EXCLUDED_EXTERNAL_PLUGIN_IDS = new Set(['homenet', 'dsh-remote-mcp']);

function buildFrozenRoleEntry({ coreScopes, builtinPlugins, externalMcps }) {
  const coreSet = new Set(coreScopes);
  const builtinScopeSet = new Set(
    builtinPlugins.map((id) => BUILTIN_PLUGIN_BY_ID.get(id)?.scopeKey).filter(Boolean)
  );
  const homenetScopes = ALL_HOMENET_SCOPES.filter(
    (scope) => coreSet.has(scope) || builtinScopeSet.has(scope)
  );
  const plugins = [...builtinPlugins, ...externalMcps];
  return Object.freeze({
    coreScopes: Object.freeze([...coreScopes]),
    plugins: Object.freeze([...plugins]),
    homenetScopes: Object.freeze([...homenetScopes]),
    externalMcps: Object.freeze([...externalMcps]),
  });
}

export const DEFAULT_ROLE_MCP_POLICY = Object.freeze({
  chief: buildFrozenRoleEntry({
    coreScopes: ['read', 'write'],
    builtinPlugins: ['personal_notes', 'personal_ledger'],
    externalMcps: ['fnos', 'gitlab', 'github', 'gmail', 'media-hub'],
  }),
  guardian: buildFrozenRoleEntry({
    coreScopes: ['read', 'write', 'vault_lease'],
    builtinPlugins: [],
    externalMcps: ['fnos', 'gitlab', 'github'],
  }),
  reviewer: buildFrozenRoleEntry({
    coreScopes: ['read'],
    builtinPlugins: [],
    externalMcps: ['gitlab', 'github'],
  }),
  operator: buildFrozenRoleEntry({
    coreScopes: ['read', 'write', 'high_risk'],
    builtinPlugins: [],
    externalMcps: ['fnos', 'gitlab', 'github', 'media-hub'],
  }),
  developer: buildFrozenRoleEntry({
    coreScopes: ['read'],
    builtinPlugins: [],
    externalMcps: ['gitlab', 'github'],
  }),
  office: buildFrozenRoleEntry({
    coreScopes: ['read'],
    builtinPlugins: ['personal_notes', 'personal_ledger'],
    externalMcps: ['gmail'],
  }),
  researcher: buildFrozenRoleEntry({
    coreScopes: [],
    builtinPlugins: [],
    externalMcps: ['github', 'media-hub'],
  }),
  creator: buildFrozenRoleEntry({
    coreScopes: [],
    builtinPlugins: [],
    externalMcps: [],
  }),
});

export const BUILTIN_ROLE_IDS = Object.freeze(Object.keys(DEFAULT_ROLE_MCP_POLICY));

export function normalizeRoleId(raw) {
  if (raw === undefined || raw === null) return '';
  const clean = String(raw).trim().toLowerCase();
  if (!clean || DANGEROUS_KEYS.has(clean) || !SAFE_ROLE_ID_RE.test(clean)) {
    return '';
  }
  return clean;
}

export function normalizePluginId(raw) {
  if (raw === undefined || raw === null) return '';
  const clean = String(raw).trim().toLowerCase();
  if (
    !clean ||
    DANGEROUS_KEYS.has(clean) ||
    EXCLUDED_EXTERNAL_PLUGIN_IDS.has(clean) ||
    !SAFE_PLUGIN_ID_RE.test(clean)
  ) {
    return '';
  }
  return clean;
}

export function isValidExternalMcpId(raw) {
  const clean = normalizePluginId(raw);
  if (!clean) return false;
  if (BUILTIN_MODULE_PLUGIN_ID_SET.has(clean)) return false;
  if (CORE_HUB_SCOPE_SET.has(clean)) return false;
  return true;
}

function filterOrderedAllowedList(rawList, allowedOrder, allowedSet) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  for (const item of rawList) {
    const val = String(item ?? '').trim().toLowerCase();
    if (val && !DANGEROUS_KEYS.has(val) && allowedSet.has(val)) {
      seen.add(val);
    }
  }
  return allowedOrder.filter((item) => seen.has(item));
}

function buildAllowedExternalSet(allowedExternalMcps) {
  if (!allowedExternalMcps) return null;
  const iterable =
    allowedExternalMcps instanceof Set || Array.isArray(allowedExternalMcps)
      ? allowedExternalMcps
      : [];
  const out = new Set();
  for (const item of iterable) {
    const id = normalizePluginId(item);
    if (id && isValidExternalMcpId(id)) {
      out.add(id);
    }
  }
  return out;
}

function filterExternalMcpList(rawList, allowedExternalSet = null) {
  if (!Array.isArray(rawList)) return [];
  const canonicalSeen = new Set();
  const dynamicList = [];
  const dynamicSeen = new Set();

  for (const item of rawList) {
    const id = normalizePluginId(item);
    if (!id || !isValidExternalMcpId(id)) continue;
    if (allowedExternalSet && !allowedExternalSet.has(id)) continue;
    if (CANONICAL_EXTERNAL_MCP_SET.has(id)) {
      canonicalSeen.add(id);
    } else if (!dynamicSeen.has(id)) {
      dynamicSeen.add(id);
      dynamicList.push(id);
    }
  }

  return [...ALL_EXTERNAL_MCPS.filter((id) => canonicalSeen.has(id)), ...dynamicList];
}

function composeRoleEntry(coreScopes, builtinPlugins, externalMcps) {
  const coreSet = new Set(coreScopes);
  const builtinScopeSet = new Set(
    builtinPlugins.map((id) => BUILTIN_PLUGIN_BY_ID.get(id)?.scopeKey).filter(Boolean)
  );
  const homenetScopes = ALL_HOMENET_SCOPES.filter(
    (scope) => coreSet.has(scope) || builtinScopeSet.has(scope)
  );
  const plugins = [...builtinPlugins, ...externalMcps];
  return {
    coreScopes: [...coreScopes],
    plugins,
    homenetScopes,
    externalMcps: [...externalMcps],
  };
}

function normalizeSingleRoleEntry(entry, fallback, { allowedExternalSet = null, preferPluginFields = false } = {}) {
  const rawCore = entry.coreScopes !== undefined ? entry.coreScopes : entry.core_scopes;
  const rawPlugins =
    entry.plugins !== undefined
      ? entry.plugins
      : entry.pluginIds !== undefined
        ? entry.pluginIds
        : entry.plugin_ids;
  const rawHomenet =
    entry.homenetScopes !== undefined ? entry.homenetScopes : entry.homenet_scopes;
  const rawExternals =
    entry.externalMcps !== undefined ? entry.externalMcps : entry.external_mcps;

  const hasCore = Array.isArray(rawCore);
  const hasPlugins = Array.isArray(rawPlugins);
  const hasHomenet = Array.isArray(rawHomenet);
  const hasExternals = Array.isArray(rawExternals);

  // Layer 1: Core Hub Scopes
  let coreScopes;
  if (hasCore && (!hasHomenet || preferPluginFields)) {
    coreScopes = filterOrderedAllowedList(rawCore, CORE_HUB_SCOPES, CORE_HUB_SCOPE_SET);
  } else if (hasHomenet) {
    coreScopes = filterOrderedAllowedList(rawHomenet, CORE_HUB_SCOPES, CORE_HUB_SCOPE_SET);
  } else {
    coreScopes = [...fallback.coreScopes];
  }

  // Layer 2a: Built-in Business Module Plugins
  let builtinPlugins;
  if (hasPlugins && (!hasHomenet || preferPluginFields)) {
    builtinPlugins = filterOrderedAllowedList(
      rawPlugins,
      BUILTIN_MODULE_PLUGIN_IDS,
      BUILTIN_MODULE_PLUGIN_ID_SET
    );
  } else if (hasHomenet) {
    const seen = new Set();
    for (const item of rawHomenet) {
      const scope = String(item ?? '').trim().toLowerCase();
      const plugin = BUILTIN_PLUGIN_BY_SCOPE.get(scope);
      if (plugin) seen.add(plugin.id);
    }
    builtinPlugins = BUILTIN_MODULE_PLUGIN_IDS.filter((id) => seen.has(id));
  } else {
    builtinPlugins = fallback.plugins.filter((id) => BUILTIN_MODULE_PLUGIN_ID_SET.has(id));
  }

  // Layer 2b: Dynamic External MCP Plugins
  let externalMcps;
  if (hasPlugins && (!hasExternals || preferPluginFields)) {
    externalMcps = filterExternalMcpList(rawPlugins, allowedExternalSet);
  } else if (hasExternals) {
    externalMcps = filterExternalMcpList(rawExternals, allowedExternalSet);
  } else {
    externalMcps = filterExternalMcpList(fallback.externalMcps, allowedExternalSet);
  }

  return composeRoleEntry(coreScopes, builtinPlugins, externalMcps);
}

export function getDefaultRoleMcpPolicy() {
  const out = {};
  for (const [roleId, spec] of Object.entries(DEFAULT_ROLE_MCP_POLICY)) {
    out[roleId] = {
      coreScopes: [...spec.coreScopes],
      plugins: [...spec.plugins],
      homenetScopes: [...spec.homenetScopes],
      externalMcps: [...spec.externalMcps],
    };
  }
  return out;
}

export function normalizeRoleMcpPolicy(raw, options = {}) {
  const defaults = getDefaultRoleMcpPolicy();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }

  const allowedExternalSet = buildAllowedExternalSet(options?.allowedExternalMcps);
  const preferPluginFields = Boolean(options?.preferPluginFields);

  const rawByRole = new Map();
  for (const [rawKey, entry] of Object.entries(raw)) {
    const roleId = normalizeRoleId(rawKey);
    if (!roleId) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    rawByRole.set(roleId, entry);
  }

  const out = {};

  // First process built-in roles in deterministic order
  for (const roleId of BUILTIN_ROLE_IDS) {
    const fallback = defaults[roleId];
    const entry = rawByRole.get(roleId);
    if (!entry) {
      out[roleId] = {
        coreScopes: [...fallback.coreScopes],
        plugins: [...fallback.plugins],
        homenetScopes: [...fallback.homenetScopes],
        externalMcps: [...fallback.externalMcps],
      };
      continue;
    }

    out[roleId] = normalizeSingleRoleEntry(entry, fallback, {
      allowedExternalSet,
      preferPluginFields,
    });
  }

  // Then preserve any valid custom roles (strictly validated and filtered)
  const emptyFallback = { coreScopes: [], plugins: [], homenetScopes: [], externalMcps: [] };
  for (const [roleId, entry] of rawByRole.entries()) {
    if (Object.prototype.hasOwnProperty.call(out, roleId)) continue;
    out[roleId] = normalizeSingleRoleEntry(entry, emptyFallback, {
      allowedExternalSet,
      preferPluginFields,
    });
  }

  return out;
}

export function mergeDynamicPluginPolicies(dynamicPlugins = []) {
  const merged = BUILTIN_MODULE_PLUGINS.map((bp) => ({
    id: bp.id,
    key: bp.key,
    name: bp.name,
    kind: bp.kind,
    category: bp.category,
    tone: bp.tone,
    description: bp.description,
    scopeKey: bp.scopeKey,
    defaultRoles: [...bp.defaultRoles],
    status: bp.status,
    statusLabel: bp.statusLabel,
    source: bp.source,
    installed: true,
    isCustom: false,
    toolCount: null,
    toolsSummary: [],
    iconUrl: '',
  }));

  if (!Array.isArray(dynamicPlugins) || dynamicPlugins.length === 0) {
    return merged;
  }

  const seenIds = new Set(merged.map((item) => item.id));
  for (const dp of dynamicPlugins) {
    if (!dp || typeof dp !== 'object') continue;
    const id = normalizePluginId(dp.id ?? dp.pluginId);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const rawCount = dp.toolCount !== undefined ? Number(dp.toolCount) : null;
    const toolCount =
      rawCount !== null && Number.isFinite(rawCount) && rawCount >= 0 ? Math.trunc(rawCount) : null;
    const kind =
      dp.kind === 'external_mcp'
        ? 'external_mcp'
        : dp.kind === 'builtin'
          ? 'builtin'
          : 'plugin';
    const isCustom = Boolean(dp.isCustom || dp.source === '自定义插件' || dp.source === 'custom');

    merged.push({
      id,
      key: id,
      name: String(dp.name || id).trim(),
      kind,
      category: String(dp.category || (isCustom ? '自定义插件' : '插件模块')).trim(),
      tone: String(dp.tone || (isCustom ? 'blue' : 'teal')).trim(),
      description: String(dp.description || `动态插件 MCP (${id})`).trim(),
      scopeKey: String(dp.scopeKey || `plugin:${id}`).trim(),
      namespace: String(dp.namespace || id).trim(),
      mode: String(dp.mode || '').trim(),
      defaultRoles: Array.isArray(dp.defaultRoles)
        ? dp.defaultRoles.map((r) => normalizeRoleId(r)).filter(Boolean)
        : ['chief'],
      status: String(dp.status || 'online').trim().toLowerCase() || 'online',
      statusLabel: String(dp.statusLabel || '插件模块').trim(),
      source: String(dp.source || 'Kuro Hub 插件').trim(),
      installed: true,
      isCustom,
      toolCount,
      toolsSummary: Array.isArray(dp.toolsSummary)
        ? dp.toolsSummary.map((t) => String(t ?? '').trim()).filter(Boolean)
        : [],
      iconUrl: typeof dp.iconUrl === 'string' ? dp.iconUrl : '',
    });
  }

  return merged;
}

export function collectAllowedExternalMcpIds(
  installedServers = [],
  persistedPolicy = null,
  dynamicPlugins = []
) {
  const allowed = new Set(ALL_EXTERNAL_MCPS);

  if (Array.isArray(installedServers)) {
    for (const srv of installedServers) {
      if (!srv || typeof srv !== 'object') continue;
      const id = normalizePluginId(srv.id);
      if (id && isValidExternalMcpId(id)) {
        allowed.add(id);
      }
    }
  }

  if (Array.isArray(dynamicPlugins)) {
    for (const dp of dynamicPlugins) {
      if (!dp || typeof dp !== 'object') continue;
      const id = normalizePluginId(dp.id ?? dp.pluginId);
      if (id && isValidExternalMcpId(id)) {
        allowed.add(id);
      }
    }
  }

  if (persistedPolicy && typeof persistedPolicy === 'object' && !Array.isArray(persistedPolicy)) {
    for (const entry of Object.values(persistedPolicy)) {
      if (!entry || typeof entry !== 'object') continue;
      const list = [
        ...(Array.isArray(entry.externalMcps) ? entry.externalMcps : []),
        ...(Array.isArray(entry.plugins) ? entry.plugins : []),
      ];
      for (const rawId of list) {
        const id = normalizePluginId(rawId);
        if (id && isValidExternalMcpId(id)) {
          allowed.add(id);
        }
      }
    }
  }

  return allowed;
}

export function buildRolePluginCatalog(
  installedServers = [],
  { builtinToolCounts = {}, policy = null, dynamicPlugins = [] } = {}
) {
  const catalog = [];
  const seenIds = new Set();

  // 1. Built-in Business Module Plugins (declarative)
  for (const bp of BUILTIN_MODULE_PLUGINS) {
    const rawCount = Number(builtinToolCounts?.[bp.scopeKey]);
    const toolCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.trunc(rawCount) : null;
    catalog.push({
      id: bp.id,
      key: bp.key,
      name: bp.name,
      kind: 'builtin',
      category: bp.category,
      tone: bp.tone,
      description: bp.description,
      scopeKey: bp.scopeKey,
      defaultRoles: [...bp.defaultRoles],
      status: bp.status,
      statusLabel: bp.statusLabel,
      source: bp.source,
      installed: true,
      isCustom: false,
      toolCount,
      toolsSummary: [],
      iconUrl: '',
    });
    seenIds.add(bp.id);
  }

  // Index live installed external MCP servers (excluding homenet & offline placeholder)
  const liveById = new Map();
  const liveOrderedIds = [];
  if (Array.isArray(installedServers)) {
    for (const srv of installedServers) {
      if (!srv || typeof srv !== 'object') continue;
      const id = normalizePluginId(srv.id);
      if (!id || !isValidExternalMcpId(id) || liveById.has(id)) continue;
      liveById.set(id, srv);
      liveOrderedIds.push(id);
    }
  }

  const buildExternalEntry = (id, liveSrv) => {
    const canonical = CANONICAL_EXTERNAL_MCP_META[id] || null;
    const toolsSummary = Array.isArray(liveSrv?.toolsSummary)
      ? liveSrv.toolsSummary.map((t) => String(t ?? '').trim()).filter(Boolean)
      : [];
    const rawCount =
      liveSrv?.toolCount !== undefined
        ? Number(liveSrv.toolCount)
        : liveSrv?.toolsCount !== undefined
          ? Number(liveSrv.toolsCount)
          : toolsSummary.length > 0
            ? toolsSummary.length
            : null;
    const toolCount =
      rawCount !== null && Number.isFinite(rawCount) && rawCount >= 0 ? Math.trunc(rawCount) : null;

    const isCustom = Boolean(liveSrv?.isCustom || id.startsWith('custom-'));
    const status = liveSrv
      ? String(liveSrv.status || 'online').trim().toLowerCase() || 'online'
      : 'unconfigured';
    const statusLabel = liveSrv
      ? String(liveSrv.statusLabel || (status === 'online' ? '运行中' : '离线')).trim()
      : '待接入';

    return {
      id,
      key: id,
      name: String(liveSrv?.name || canonical?.name || id).trim(),
      kind: 'external_mcp',
      category: isCustom ? '自定义 MCP' : canonical?.category || '外部 MCP',
      tone: canonical?.tone || (isCustom ? 'blue' : 'teal'),
      description: String(
        liveSrv?.description || canonical?.description || `外部 MCP 插件 (${id})`
      ).trim(),
      scopeKey: '',
      defaultRoles: canonical ? [...canonical.defaultRoles] : [],
      status,
      statusLabel,
      source: String(
        liveSrv?.source || canonical?.source || (isCustom ? '自定义 MCP' : '外部 MCP')
      ).trim(),
      installed: Boolean(liveSrv),
      isCustom,
      toolCount,
      toolsSummary,
      iconUrl: typeof liveSrv?.iconUrl === 'string' ? liveSrv.iconUrl : '',
    };
  };

  // 2. Canonical External MCP Plugins first (deterministic ordering)
  for (const id of ALL_EXTERNAL_MCPS) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    catalog.push(buildExternalEntry(id, liveById.get(id) || null));
  }

  // 3. Dynamically discovered installed External MCP Plugins (remote DSH or custom HTTP)
  for (const id of liveOrderedIds) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    catalog.push(buildExternalEntry(id, liveById.get(id)));
  }

  // 3b. Enabled dynamic plugins inherited from PluginHost / McpHub
  if (Array.isArray(dynamicPlugins) && dynamicPlugins.length > 0) {
    const mergedDynamic = mergeDynamicPluginPolicies(dynamicPlugins);
    for (const dp of mergedDynamic) {
      if (!dp?.id || seenIds.has(dp.id)) continue;
      seenIds.add(dp.id);
      catalog.push(dp);
    }
  }

  // 4. Persisted External MCP IDs not currently online (so admins can inspect or revoke them)
  if (policy && typeof policy === 'object' && !Array.isArray(policy)) {
    for (const entry of Object.values(policy)) {
      if (!entry || typeof entry !== 'object') continue;
      const extIds = Array.isArray(entry.externalMcps) ? entry.externalMcps : [];
      for (const rawId of extIds) {
        const id = normalizePluginId(rawId);
        if (!id || !isValidExternalMcpId(id) || seenIds.has(id)) continue;
        seenIds.add(id);
        const entryObj = buildExternalEntry(id, null);
        entryObj.status = 'offline';
        entryObj.statusLabel = '离线/历史配置';
        catalog.push(entryObj);
      }
    }
  }

  return catalog;
}

export function getRoleMcpPolicyView(
  db,
  { installedServers = [], builtinToolCounts = {}, dynamicPlugins = [], policy = null } = {}
) {
  const effectivePolicy = policy || loadRoleMcpPolicy(db);
  const defaults = getDefaultRoleMcpPolicy();
  const pluginCatalog = buildRolePluginCatalog(installedServers, {
    builtinToolCounts,
    policy: effectivePolicy,
    dynamicPlugins,
  });
  const allExternalMcps = pluginCatalog
    .filter((p) => p.kind === 'external_mcp' || p.kind === 'plugin')
    .map((p) => p.id);

  return {
    ok: true,
    policy: effectivePolicy,
    defaults,
    coreScopes: CORE_HUB_SCOPES,
    coreScopesMeta: CORE_HUB_SCOPES_META,
    pluginCatalog,
    allScopes: ALL_HOMENET_SCOPES,
    allExternalMcps: allExternalMcps.length > 0 ? allExternalMcps : [...ALL_EXTERNAL_MCPS],
  };
}

export function loadRoleMcpPolicy(db, options = {}) {
  if (!db) {
    return getDefaultRoleMcpPolicy();
  }

  let raw;
  try {
    if (typeof db.getSetting === 'function') {
      raw = db.getSetting(ROLE_MCP_SETTING_KEY);
    } else if (db.db?.prepare) {
      const row = db.db
        .prepare('SELECT value_json FROM settings WHERE key = ?')
        .get(ROLE_MCP_SETTING_KEY);
      if (row && typeof row.value_json === 'string') {
        raw = JSON.parse(row.value_json);
      }
    } else if (typeof db.getSettings === 'function') {
      raw = db.getSettings()?.[ROLE_MCP_SETTING_KEY];
    }
  } catch {
    raw = undefined;
  }

  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = undefined;
    }
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return getDefaultRoleMcpPolicy();
  }

  return normalizeRoleMcpPolicy(raw, options);
}

export function saveRoleMcpPolicy(db, policy, options = {}) {
  const normalized = normalizeRoleMcpPolicy(policy, options);
  if (!db) {
    throw new Error('数据库未初始化，无法保存角色 MCP 权限策略');
  }

  if (typeof db.setSetting === 'function') {
    db.setSetting(ROLE_MCP_SETTING_KEY, normalized);
    return normalized;
  }

  if (db.db?.prepare) {
    db.db
      .prepare(
        `INSERT INTO settings (key, value_json) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
      )
      .run(ROLE_MCP_SETTING_KEY, JSON.stringify(normalized));
    return normalized;
  }

  throw new Error('数据库未初始化，无法保存角色 MCP 权限策略');
}

export function resolveEffectiveScopesForRole(db, roleId, tokenScopes) {
  const baseScopes = [];
  const seenBase = new Set();
  const iterable =
    Array.isArray(tokenScopes) || tokenScopes instanceof Set ? tokenScopes : [];

  for (const item of iterable) {
    const scope = String(item ?? '').trim().toLowerCase();
    if (!scope || seenBase.has(scope)) continue;
    seenBase.add(scope);
    baseScopes.push(scope);
  }

  const rawRoleStr = roleId === undefined || roleId === null ? '' : String(roleId).trim();
  if (!rawRoleStr) {
    return baseScopes;
  }

  const cleanRole = normalizeRoleId(rawRoleStr);
  if (!cleanRole) {
    // Non-empty invalid role ID fails closed to empty scopes
    return [];
  }

  const policy = loadRoleMcpPolicy(db);
  const rolePolicy = Object.prototype.hasOwnProperty.call(policy, cleanRole)
    ? policy[cleanRole]
    : null;
  const roleAllowedScopes = rolePolicy
    ? rolePolicy.homenetScopes
    : ['read'];
  const roleAllowedSet = new Set(roleAllowedScopes);

  return baseScopes.filter((scope) => roleAllowedSet.has(scope));
}

export function isPluginAllowedForRole(db, roleId, pluginId) {
  const cleanRole = normalizeRoleId(roleId);
  const cleanPlugin = normalizePluginId(pluginId);
  if (!cleanRole || !cleanPlugin) return false;
  const policy = loadRoleMcpPolicy(db);
  const rolePolicy = Object.prototype.hasOwnProperty.call(policy, cleanRole)
    ? policy[cleanRole]
    : null;
  if (!rolePolicy) return false;
  return Array.isArray(rolePolicy.plugins) && rolePolicy.plugins.includes(cleanPlugin);
}
