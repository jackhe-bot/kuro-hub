import { formatBytesHuman, getBlockedReason } from '../clash-builder.mjs';
import { maskSecret } from '../db.mjs';
import { isRoleAllowedForHomenetMcp } from '../routes/mcp.mjs';
import { getUsageAccounting } from '../usage-accounting.mjs';

const HUB_READ_TOOL_LABELS = Object.freeze({
  hub_subscriptions_list: '查询 Kuro Hub 订阅状态',
  hub_vps_nodes_list: '查询 VPS 节点状态',
  hub_system_overview: '查询 Kuro Hub 系统总览',
});

const HUB_READ_TOOL_SPECS = Object.freeze([
  {
    name: 'hub_subscriptions_list',
    description:
      '查询 Kuro Hub 管理的 Clash/Mihomo 代理订阅列表与实时状态（返回脱敏 tokenMasked、已用/配额/剩余流量与占比、到期时间与剩余天数、活跃设备数/上限、绑定 VPS 节点在线情况与流量统计口径；绝不返回原始 token、uuid、订阅链接或 YAML）。',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: '可选：按订阅名称、邮箱或 ID 关键词过滤（不区分大小写）。',
        },
        includeDevices: {
          type: 'boolean',
          description: '可选：是否附带脱敏后的设备拉取列表（不含设备指纹），默认 false。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'hub_vps_nodes_list',
    description:
      '查询 Kuro Hub 管理的 VPS 代理节点实时状态（返回节点名称、区域、服务商、协议、启用与在线状态、延迟、月配额与已用流量、续费日期、最近探测时间与备注；严格脱敏，绝不返回静态凭据或管理面板密钥）。',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: '可选：按节点名称、区域或服务商关键词过滤（不区分大小写）。',
        },
        onlyEnabled: {
          type: 'boolean',
          description: '可选：是否仅返回已启用的节点，默认 false。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'hub_system_overview',
    description:
      '查询 Kuro Hub 家庭网络中枢的紧凑只读系统总览（包含 Clash/Mihomo 订阅统计、VPS 节点在线状态，以及可用时的 PVE、Headscale Mesh、OpenLucky 反代/SSL、WAF 与近 24h 安全异常摘要）。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
]);

export const HUB_READ_TOOL_OPENAI_DEFS = Object.freeze(
  HUB_READ_TOOL_SPECS.map((spec) => ({
    type: 'function',
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
    },
  }))
);

const HUB_READ_TOOL_NAME_SET = new Set(HUB_READ_TOOL_SPECS.map((s) => s.name));

export function isHubReadToolName(name) {
  return HUB_READ_TOOL_NAME_SET.has(String(name || '').trim());
}

export function getHubReadToolLabel(name) {
  const clean = String(name || '').trim();
  return HUB_READ_TOOL_LABELS[clean] || '查询 Kuro Hub 数据';
}

export function buildHubReadToolManifestPrompt() {
  return [
    '[Kuro Hub 本机直连只读工具] 你已配备 3 个进程内高速只读工具，可直接查询本系统真实数据，无需转交 DSH 12，更不要为此输出 [[NEED_DSH_TOOLS]]：',
    '- `hub_subscriptions_list`：用户询问“我的订阅 / 订阅情况 / 流量 / 到期 / 设备数 / Clash / Mihomo 订阅”时直接调用。',
    '- `hub_vps_nodes_list`：用户询问“VPS 节点 / 代理节点 / 节点在线状态 / 延迟 / 节点流量”时直接调用。',
    '- `hub_system_overview`：用户询问“Kuro Hub 整体状态 / 系统总览 / 家庭网络现状”时直接调用；严禁编造数字，严禁暴露原始订阅 token/uuid/密钥。',
  ].join('\n');
}

function withReadTimeout(promise, ms = 1800) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms);
      if (typeof timer.unref === 'function') timer.unref();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function safeUsageAccountingSummary(db, sub, boundNodeCount, nowMs) {
  try {
    if (db && typeof db.listNodesWithSecrets === 'function' && db.db) {
      const acc = getUsageAccounting(db, sub, nowMs);
      if (acc && typeof acc === 'object') {
        return {
          mode: String(acc.mode || 'unavailable'),
          scope: String(acc.scope || 'server-credential'),
          measuredNodes: Number(acc.measuredNodes || 0),
          totalNodes: Number(acc.totalNodes ?? boundNodeCount),
          periodStartedAt: acc.periodStartedAt || null,
        };
      }
    }
  } catch {
    // Fallback gracefully on minimal/mock DBs without usage accounting tables
  }
  return {
    mode: 'unavailable',
    scope: 'server-credential',
    measuredNodes: 0,
    totalNodes: boundNodeCount,
    periodStartedAt: null,
  };
}

function sanitizeDeviceRecord(device) {
  return {
    deviceName: String(device?.deviceName || ''),
    clientApp: String(device?.clientApp || ''),
    ip: String(device?.ip || ''),
    lastSeenAt: device?.lastSeenAt || null,
    active: Boolean(device?.active),
    pullCount: Math.max(0, Number(device?.pullCount || 0)),
    revoked: Boolean(device?.revoked),
  };
}

export function collectSanitizedSubscriptionsData(
  db,
  { name = '', includeDevices = false, nowMs = Date.now() } = {}
) {
  const allNodes = typeof db?.listNodes === 'function' ? db.listNodes() || [] : [];
  const enabledNodes = allNodes.filter((n) => n && n.enabled !== false);
  const onlineNodeCount = allNodes.filter((n) => n && n.status === 'online').length;
  const allSubs = typeof db?.listSubscriptions === 'function' ? db.listSubscriptions() || [] : [];

  let settings = {};
  try {
    settings = typeof db?.getSettings === 'function' ? db.getSettings() || {} : {};
  } catch {
    settings = {};
  }
  const deviceWindowHours = Number.isFinite(Number(settings.deviceWindowHours))
    ? Number(settings.deviceWindowHours)
    : 24;

  const filterNeedle = String(name || '').trim().toLowerCase();
  const filteredSubs = filterNeedle
    ? allSubs.filter((s) => {
        const hay = `${s?.name || ''} ${s?.email || ''} ${s?.id || ''}`.toLowerCase();
        return hay.includes(filterNeedle);
      })
    : allSubs;

  let totalUsedBytes = 0;
  let totalQuotaBytes = 0;
  let activeCount = 0;
  let expiredOrBlockedCount = 0;

  const subscriptions = filteredSubs.map((sub) => {
    const rawStatus = String(sub.status || 'active').trim() || 'active';
    const expireAt = sub.expireAt || null;
    const expireMs = expireAt ? Date.parse(expireAt) : Number.NaN;
    const hasValidExpire = Number.isFinite(expireMs);
    const isExpiredByTime = hasValidExpire && expireMs <= nowMs;
    const effectiveStatus = rawStatus === 'active' && isExpiredByTime ? 'expired' : rawStatus;
    const isExpired = effectiveStatus === 'expired' || isExpiredByTime;
    const blockedReason =
      effectiveStatus !== 'active'
        ? getBlockedReason({ ...sub, status: effectiveStatus })
        : '';

    const uploadBytes = Math.max(0, Number(sub.uploadBytes || 0));
    const downloadBytes = Math.max(0, Number(sub.downloadBytes || 0));
    const usedBytes = uploadBytes + downloadBytes;
    const quotaBytes = Math.max(0, Number(sub.quotaBytes || 0));
    const remainingBytes = quotaBytes > 0 ? Math.max(0, quotaBytes - usedBytes) : 0;
    const usedPct =
      quotaBytes > 0 ? Math.round((usedBytes / quotaBytes) * 1000) / 10 : 0;
    const usedHuman = formatBytesHuman(usedBytes);
    const quotaHuman = quotaBytes > 0 ? formatBytesHuman(quotaBytes) : '不限';
    const remainingHuman = quotaBytes > 0 ? formatBytesHuman(remainingBytes) : '不限';

    const daysRemaining = hasValidExpire
      ? isExpiredByTime
        ? 0
        : Math.ceil((expireMs - nowMs) / (24 * 3600 * 1000))
      : null;

    const boundIds = Array.isArray(sub.nodeIds) ? sub.nodeIds : [];
    const boundNodes =
      boundIds.length === 0
        ? enabledNodes
        : enabledNodes.filter((n) => boundIds.includes(n.id));
    const boundNodeCount = boundNodes.length;
    const onlineBoundNodeCount = boundNodes.filter((n) => n.status === 'online').length;
    const boundNodeNames = boundNodes.map((n) => String(n.name || n.id));

    const usageAccounting = safeUsageAccountingSummary(db, sub, boundNodeCount, nowMs);

    totalUsedBytes += usedBytes;
    totalQuotaBytes += quotaBytes;
    if (effectiveStatus === 'active') {
      activeCount += 1;
    } else {
      expiredOrBlockedCount += 1;
    }

    const item = {
      id: String(sub.id || ''),
      name: String(sub.name || ''),
      email: String(sub.email || ''),
      status: rawStatus,
      effectiveStatus,
      blockedReason,
      tokenMasked: maskSecret(sub.token),
      uploadBytes,
      downloadBytes,
      usedBytes,
      quotaBytes,
      remainingBytes,
      usedPct,
      usedHuman,
      quotaHuman,
      remainingHuman,
      usageAccounting,
      expireAt,
      isExpired,
      daysRemaining,
      activeDeviceCount: Math.max(0, Number(sub.activeDeviceCount || 0)),
      maxDevices: Math.max(0, Number(sub.maxDevices || 0)),
      pullCount: Math.max(0, Number(sub.pullCount || 0)),
      lastPullAt: sub.lastPullAt || null,
      ruleTemplate: String(sub.ruleTemplate || 'standard'),
      notes: String(sub.notes || ''),
      boundNodeCount,
      onlineBoundNodeCount,
      boundNodeNames,
    };

    if (includeDevices === true) {
      let devices = [];
      try {
        if (typeof db?.listSubscriptionDevices === 'function') {
          const rawDevices = db.listSubscriptionDevices(sub.id) || [];
          devices = rawDevices.slice(0, 50).map(sanitizeDeviceRecord);
        }
      } catch {
        devices = [];
      }
      item.devices = devices;
    }

    return item;
  });

  const summary = {
    totalSubscriptions: subscriptions.length,
    activeCount,
    expiredOrBlockedCount,
    totalUsedHuman: formatBytesHuman(totalUsedBytes),
    totalQuotaHuman: totalQuotaBytes > 0 ? formatBytesHuman(totalQuotaBytes) : '不限',
    deviceWindowHours,
    enabledNodeCount: enabledNodes.length,
    onlineNodeCount,
  };

  return { subscriptions, summary };
}

export function collectSanitizedVpsNodesData(db, { name = '', onlyEnabled = false } = {}) {
  const allNodes = typeof db?.listNodes === 'function' ? db.listNodes() || [] : [];
  const filterNeedle = String(name || '').trim().toLowerCase();

  const filtered = allNodes.filter((n) => {
    if (!n) return false;
    if (onlyEnabled && n.enabled === false) return false;
    if (filterNeedle) {
      const hay = `${n.name || ''} ${n.region || ''} ${n.provider || ''} ${n.id || ''}`.toLowerCase();
      if (!hay.includes(filterNeedle)) return false;
    }
    return true;
  });

  let totalUsedBytes = 0;
  let totalQuotaGb = 0;
  const latencies = [];

  const nodes = filtered.map((n) => {
    const uploadBytes = Math.max(0, Number(n.uploadBytes || 0));
    const downloadBytes = Math.max(0, Number(n.downloadBytes || 0));
    const usedBytes = uploadBytes + downloadBytes;
    const latencyMs = Math.max(0, Number(n.latencyMs || 0));
    const monthlyQuotaGb = Math.max(0, Number(n.monthlyQuotaGb || 0));

    totalUsedBytes += usedBytes;
    totalQuotaGb += monthlyQuotaGb;
    if (latencyMs > 0) latencies.push(latencyMs);

    return {
      id: String(n.id || ''),
      name: String(n.name || ''),
      region: String(n.region || ''),
      provider: String(n.provider || ''),
      protocol: String(n.protocol || 'vless'),
      enabled: Boolean(n.enabled),
      status: String(n.status || 'unknown'),
      latencyMs,
      monthlyQuotaGb,
      uploadBytes,
      downloadBytes,
      usedHuman: formatBytesHuman(usedBytes),
      renewalDate: String(n.renewalDate || ''),
      lastProbedAt: String(n.lastProbedAt || ''),
      notes: String(n.notes || ''),
    };
  });

  const enabledNodes = nodes.filter((n) => n.enabled).length;
  const onlineNodes = nodes.filter((n) => n.status === 'online').length;
  const offlineNodes = nodes.filter((n) => n.status === 'offline').length;
  const avgLatencyMs = latencies.length
    ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
    : 0;

  return {
    nodes,
    summary: {
      totalNodes: nodes.length,
      enabledNodes,
      onlineNodes,
      offlineNodes,
      avgLatencyMs,
      totalUsedHuman: formatBytesHuman(totalUsedBytes),
      totalQuotaGb,
    },
  };
}

export function buildVpsSubSnapshotData(db, { nowMs = Date.now() } = {}) {
  const { subscriptions, summary: subSummary } = collectSanitizedSubscriptionsData(db, {
    includeDevices: false,
    nowMs,
  });
  const { nodes, summary: nodeSummary } = collectSanitizedVpsNodesData(db);

  const nodeText = nodes
    .slice(0, 6)
    .map((n) => `${n.name}(${n.status}, ${n.latencyMs || 0}ms)`)
    .join('、');

  const subText = subscriptions
    .slice(0, 5)
    .map((s) => {
      const expText = s.expireAt
        ? s.isExpired
          ? `已过期(${String(s.expireAt).slice(0, 10)})`
          : `到期${String(s.expireAt).slice(0, 10)}剩${s.daysRemaining}天`
        : '长期有效';
      const devLimit = s.maxDevices > 0 ? `${s.activeDeviceCount}/${s.maxDevices}台` : `${s.activeDeviceCount}台/不限`;
      const trafficText =
        s.quotaBytes > 0
          ? `${s.usedHuman}/${s.quotaHuman}(${s.usedPct}%,剩${s.remainingHuman})`
          : `已用${s.usedHuman}/不限`;
      return `${s.name}[${s.effectiveStatus},${s.tokenMasked || '****'},流量${trafficText},${expText},设备${devLimit},节点${s.onlineBoundNodeCount}/${s.boundNodeCount}在线]`;
    })
    .join('；');

  const rawSummary = `VPS 节点在线 ${nodeSummary.onlineNodes}/${nodeSummary.totalNodes} 台${nodeText ? ` [${nodeText}]` : ''}；Clash/Mihomo 订阅活跃 ${subSummary.activeCount}/${subSummary.totalSubscriptions} 个（总流量 ${subSummary.totalUsedHuman}/${subSummary.totalQuotaHuman}）${subText ? `：${subText}` : ''}`;
  const summaryText = rawSummary.length > 950 ? `${rawSummary.slice(0, 946)}…` : rawSummary;

  const panelCard = {
    view: 'vps-sub',
    title: 'VPS 节点与订阅规则',
    badge: `节点在线 ${nodeSummary.onlineNodes}/${nodeSummary.totalNodes}`,
    tone:
      (nodeSummary.totalNodes > 0 && nodeSummary.onlineNodes < nodeSummary.totalNodes) ||
      subSummary.expiredOrBlockedCount > 0
        ? 'warn'
        : 'ok',
    kpis: [
      {
        label: '在线节点',
        value: `${nodeSummary.onlineNodes}/${nodeSummary.totalNodes}`,
        sub: 'VPS 连通性',
        tone:
          nodeSummary.totalNodes > 0 && nodeSummary.onlineNodes === nodeSummary.totalNodes
            ? 'ok'
            : 'warn',
      },
      {
        label: '活跃订阅',
        value: `${subSummary.activeCount}/${subSummary.totalSubscriptions}`,
        sub: 'Clash / Mihomo',
        tone: subSummary.expiredOrBlockedCount > 0 ? 'warn' : 'indigo',
      },
      {
        label: '订阅总流量',
        value: subSummary.totalUsedHuman,
        sub: `配额 ${subSummary.totalQuotaHuman}`,
        tone: 'blue',
      },
    ],
    items: nodes.slice(0, 5).map((n) => ({
      name: n.name,
      meta: n.region || n.provider || 'VPS 节点',
      status: `${n.status === 'online' ? '在线' : n.status} · ${n.latencyMs || 0}ms`,
      tone: n.status === 'online' ? 'ok' : 'danger',
    })),
    foot: '实时采集 · 点击右上角直达面板',
    actionLabel: '打开订阅与规则 ↗',
    actionView: 'vps-sub',
  };

  return {
    nodes,
    subscriptions,
    nodeSummary,
    subSummary,
    summaryText,
    panelCard,
  };
}

async function collectSystemOverviewData(db, copilotCtx = null, nowMs = Date.now()) {
  const overview = {};
  const summaryParts = [];

  try {
    const { summary } = collectSanitizedSubscriptionsData(db, { includeDevices: false, nowMs });
    overview.subscriptions = {
      total: summary.totalSubscriptions,
      active: summary.activeCount,
      expiredOrBlocked: summary.expiredOrBlockedCount,
      totalUsedHuman: summary.totalUsedHuman,
      totalQuotaHuman: summary.totalQuotaHuman,
      deviceWindowHours: summary.deviceWindowHours,
    };
    summaryParts.push(
      `订阅活跃 ${summary.activeCount}/${summary.totalSubscriptions}（${summary.totalUsedHuman}/${summary.totalQuotaHuman}）`
    );
  } catch {
    overview.subscriptions = null;
  }

  try {
    const { summary } = collectSanitizedVpsNodesData(db);
    overview.vpsNodes = {
      total: summary.totalNodes,
      enabled: summary.enabledNodes,
      online: summary.onlineNodes,
      offline: summary.offlineNodes,
      avgLatencyMs: summary.avgLatencyMs,
      totalUsedHuman: summary.totalUsedHuman,
    };
    summaryParts.push(`VPS 节点在线 ${summary.onlineNodes}/${summary.totalNodes}`);
  } catch {
    overview.vpsNodes = null;
  }

  try {
    if (typeof db?.getSecuritySummary24h === 'function') {
      const sec = db.getSecuritySummary24h(nowMs);
      if (sec && typeof sec === 'object') {
        overview.securityLogs = {
          anomalyHits24h: Number(sec.anomalyHits24h || 0),
          attackHits24h: Number(sec.attackHits24h || 0),
          proxyErrors24h: Number(sec.proxyErrors24h || 0),
          infraAuthErrors24h: Number(sec.infraAuthErrors24h || 0),
          permanentTotal: Number(sec.permanentTotal || 0),
        };
        summaryParts.push(`24h 安全异常 ${overview.securityLogs.anomalyHits24h} 条`);
      }
    }
  } catch {
    // Optional security log summary
  }

  const asyncTasks = [];
  if (typeof copilotCtx?.pve?.getOverview === 'function') {
    asyncTasks.push({
      key: 'pve',
      promise: withReadTimeout(copilotCtx.pve.getOverview(), 1800),
    });
  }
  if (typeof copilotCtx?.headscale?.getOverview === 'function') {
    asyncTasks.push({
      key: 'headscale',
      promise: withReadTimeout(copilotCtx.headscale.getOverview(), 1800),
    });
  }
  if (typeof copilotCtx?.openlucky?.getOverview === 'function') {
    asyncTasks.push({
      key: 'openlucky',
      promise: withReadTimeout(copilotCtx.openlucky.getOverview(), 1800),
    });
  }
  if (typeof copilotCtx?.waf?.getStatus === 'function') {
    asyncTasks.push({
      key: 'waf',
      promise: withReadTimeout(copilotCtx.waf.getStatus(), 1800),
    });
  }

  if (asyncTasks.length > 0) {
    const settled = await Promise.allSettled(asyncTasks.map((t) => t.promise));
    for (let i = 0; i < asyncTasks.length; i++) {
      const { key } = asyncTasks[i];
      const res = settled[i];
      if (res.status !== 'fulfilled' || !res.value || typeof res.value !== 'object') {
        continue;
      }
      const val = res.value;
      try {
        if (key === 'pve') {
          const s = val.summary || {};
          const nodes = Array.isArray(val.nodes) ? val.nodes : [];
          overview.pve = {
            status: String(val.status || 'unknown'),
            nodesOnline: Number(s.nodesOnline ?? nodes.filter((n) => n?.online).length),
            nodesTotal: Number(s.nodesTotal ?? nodes.length),
            vmsRunning: Number(s.vmsRunning ?? 0),
            vmsTotal: Number(s.vmsTotal ?? 0),
            lxcRunning: Number(s.lxcRunning ?? 0),
            lxcTotal: Number(s.lxcTotal ?? 0),
          };
          summaryParts.push(
            `PVE 节点 ${overview.pve.nodesOnline}/${overview.pve.nodesTotal}，VM ${overview.pve.vmsRunning}/${overview.pve.vmsTotal}`
          );
        } else if (key === 'headscale') {
          const s = val.summary || {};
          overview.headscale = {
            online: Number(s.online ?? 0),
            total: Number(s.total ?? 0),
            approvedRoutes: Number(s.approvedRoutes ?? 0),
            pendingRoutes: Number(s.pendingRoutes ?? 0),
          };
          summaryParts.push(`Mesh 在线 ${overview.headscale.online}/${overview.headscale.total}`);
        } else if (key === 'openlucky') {
          const s = val.summary || {};
          const certs = Array.isArray(val.certificates) ? val.certificates : [];
          const expiringSoonCerts = certs.filter(
            (c) => typeof c?.daysLeft === 'number' && c.daysLeft <= 30
          ).length;
          overview.openlucky = {
            domainsTotal: Number(s.domainsTotal ?? (Array.isArray(val.pairedDomains) ? val.pairedDomains.length : 0)),
            rulesEnabled: Number(s.rulesEnabled ?? 0),
            rulesTotal: Number(s.rulesTotal ?? 0),
            certsTotal: Number(s.certsTotal ?? certs.length),
            expiringSoonCerts,
          };
          summaryParts.push(`反代站点 ${overview.openlucky.domainsTotal}，证书 ${overview.openlucky.certsTotal}`);
        } else if (key === 'waf') {
          overview.waf = {
            status: String(val.status || 'unconfigured'),
            wafMode: String(val.wafMode || val.status || 'unconfigured'),
            protectedCount: Number(val.protectedCount ?? 0),
          };
          summaryParts.push(`WAF 保护 ${overview.waf.protectedCount} 站`);
        }
      } catch {
        // Ignore single module formatting failure
      }
    }
  }

  return {
    data: overview,
    summary: summaryParts.length > 0 ? summaryParts.join('；') : 'Kuro Hub 控制平面在线',
  };
}

export async function executeHubReadTool(
  name,
  args = {},
  { db = null, copilotCtx = null, roleId = 'chief', nowMs = Date.now() } = {}
) {
  const cleanName = String(name || '').trim();
  if (!isHubReadToolName(cleanName)) {
    return { ok: false, error: `不支持的 Kuro Hub 只读工具：${cleanName || '(empty)'}` };
  }

  if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args))) {
    return { ok: false, error: '工具参数格式错误：期望 JSON 对象' };
  }
  const safeArgs = args && typeof args === 'object' ? args : {};

  const resolvedDb = db || copilotCtx?.db || null;
  if (!resolvedDb) {
    return { ok: false, error: 'Kuro Hub 数据库当前不可用，无法读取内部数据' };
  }

  const cleanRoleId = String(roleId || 'chief').trim() || 'chief';
  if (typeof isRoleAllowedForHomenetMcp === 'function' && !isRoleAllowedForHomenetMcp(resolvedDb, cleanRoleId)) {
    return {
      ok: false,
      error: `权限不足：当前角色 (${cleanRoleId}) 未被授权读取 Kuro Hub 内部数据。`,
    };
  }

  try {
    if (cleanName === 'hub_subscriptions_list') {
      if (safeArgs.name !== undefined && typeof safeArgs.name !== 'string') {
        return { ok: false, error: '参数 name 必须为字符串' };
      }
      if (safeArgs.includeDevices !== undefined && typeof safeArgs.includeDevices !== 'boolean') {
        return { ok: false, error: '参数 includeDevices 必须为布尔值' };
      }
      const data = collectSanitizedSubscriptionsData(resolvedDb, {
        name: safeArgs.name || '',
        includeDevices: safeArgs.includeDevices === true,
        nowMs,
      });
      const s = data.summary;
      const summary = `共 ${s.totalSubscriptions} 个订阅（活跃 ${s.activeCount} / 过期或受限 ${s.expiredOrBlockedCount}），总流量 ${s.totalUsedHuman} / ${s.totalQuotaHuman}，在线节点 ${s.onlineNodeCount}/${s.enabledNodeCount}`;
      return { ok: true, summary, data };
    }

    if (cleanName === 'hub_vps_nodes_list') {
      if (safeArgs.name !== undefined && typeof safeArgs.name !== 'string') {
        return { ok: false, error: '参数 name 必须为字符串' };
      }
      if (safeArgs.onlyEnabled !== undefined && typeof safeArgs.onlyEnabled !== 'boolean') {
        return { ok: false, error: '参数 onlyEnabled 必须为布尔值' };
      }
      const data = collectSanitizedVpsNodesData(resolvedDb, {
        name: safeArgs.name || '',
        onlyEnabled: safeArgs.onlyEnabled === true,
      });
      const s = data.summary;
      const summary = `共 ${s.totalNodes} 台 VPS 节点（启用 ${s.enabledNodes} / 在线 ${s.onlineNodes} / 离线 ${s.offlineNodes}），平均延迟 ${s.avgLatencyMs}ms，累计已用 ${s.totalUsedHuman}`;
      return { ok: true, summary, data };
    }

    if (cleanName === 'hub_system_overview') {
      const { data, summary } = await collectSystemOverviewData(resolvedDb, copilotCtx, nowMs);
      return { ok: true, summary, data };
    }

    return { ok: false, error: `未实现的工具：${cleanName}` };
  } catch (err) {
    return {
      ok: false,
      error: `读取 Kuro Hub 数据失败：${String(err?.message || err || 'unknown error').slice(0, 160)}`,
    };
  }
}
