import path from 'node:path';
import { maskSecret } from '../db.mjs';
import { API_CSP, SECURITY_HEADERS, readJsonBody, sendJson } from '../http-utils.mjs';

const PLUGIN_HEALTH_CACHE_TTL_MS = 30_000;
const pluginHealthCacheByScope = new WeakMap();

function sanitizeCustomMcpServerEntry(entry, vault = null) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const { authToken, authTokenRef, ...rest } = entry;
  const rawTok = typeof authToken === 'string' ? authToken.trim() : '';
  const ref = typeof authTokenRef === 'string' ? authTokenRef.trim() : '';
  let authTokenMask = '';
  if (rawTok) {
    authTokenMask = maskSecret(rawTok);
  } else if (ref) {
    const meta = vault && typeof vault.getSecretMeta === 'function' ? vault.getSecretMeta(ref) : null;
    authTokenMask = meta?.maskedPreview || '••••••';
  }
  return {
    ...rest,
    hasAuthToken: Boolean(rawTok || ref),
    authTokenMask,
  };
}

function sanitizeSettingsForOutput(settings, vault = null) {
  if (!settings || typeof settings !== 'object') return settings;
  const out = { ...settings };
  if (Object.prototype.hasOwnProperty.call(out, 'mcp_custom_servers')) {
    let list = out.mcp_custom_servers;
    if (typeof list === 'string') {
      try {
        list = JSON.parse(list);
      } catch {
        list = [];
      }
    }
    if (Array.isArray(list)) {
      out.mcp_custom_servers = list.map((item) => sanitizeCustomMcpServerEntry(item, vault));
    }
  }
  return out;
}

function emptyHeadscaleOverview(status = 'unconfigured', message = '') {
  return {
    status,
    mode: status === 'unconfigured' ? 'unconfigured' : 'live',
    configured: status !== 'unconfigured',
    message,
    controlUrl: '',
    headplanePublicUrl: '',
    users: [],
    nodes: [],
    routes: [],
    preAuthKeys: [],
    summary: {
      totalNodes: 0,
      onlineNodes: 0,
      total: 0,
      online: 0,
      offline: 0,
      approvedRoutes: 0,
      pendingRoutes: 0,
      activeKeys: 0,
    },
  };
}

function emptyOpenLuckyOverview(status = 'unconfigured', message = '') {
  return {
    status,
    mode: status === 'unconfigured' ? 'unconfigured' : 'live',
    configured: status !== 'unconfigured',
    message,
    publicUrl: '',
    groups: [],
    webRules: [],
    rules: [],
    pairedDomains: [],
    certificates: [],
    ddns: [],
    backups: [],
    alerts: [],
    summary: {
      totalRules: 0,
      enabledRules: 0,
      totalCerts: 0,
      expiringCerts: 0,
      expiredCerts: 0,
      rulesTotal: 0,
      rulesEnabled: 0,
      domainsTotal: 0,
      certsTotal: 0,
      certsExpiringSoon: 0,
      ddnsTotal: 0,
    },
  };
}

function emptyPveOverview(status = 'unconfigured', message = '') {
  return {
    mode: status === 'unconfigured' ? 'unconfigured' : 'live',
    status,
    configured: status !== 'unconfigured',
    message,
    publicUrl: '',
    hosts: [],
    nodes: [],
    vms: [],
    storages: [],
    tasks: [],
    summary: {
      nodesTotal: 0,
      nodesOnline: 0,
      vmsTotal: 0,
      vmsRunning: 0,
      lxcTotal: 0,
      lxcRunning: 0,
      cpuPct: 0,
      memUsedBytes: 0,
      memTotalBytes: 0,
      memPct: 0,
      storageTotal: 0,
      storageOffline: 0,
      tasksFailed: 0,
      totalHosts: 0,
      onlineHosts: 0,
      totalVms: 0,
      runningVms: 0,
      totalCpus: 0,
      usedMem: 0,
      totalMem: 0,
    },
  };
}

async function safeGetHeadscaleOverview(headscale) {
  if (!headscale || typeof headscale.getOverview !== 'function') {
    return emptyHeadscaleOverview('unconfigured');
  }
  try {
    const ov = await headscale.getOverview();
    if (!ov || typeof ov !== 'object') return emptyHeadscaleOverview('unconfigured');
    const summary = ov.summary && typeof ov.summary === 'object' ? ov.summary : {};
    return {
      ...emptyHeadscaleOverview(ov.status || 'unconfigured', ov.message || ''),
      ...ov,
      nodes: Array.isArray(ov.nodes) ? ov.nodes : [],
      users: Array.isArray(ov.users) ? ov.users : [],
      preAuthKeys: Array.isArray(ov.preAuthKeys) ? ov.preAuthKeys : [],
      summary: {
        ...emptyHeadscaleOverview().summary,
        ...summary,
      },
    };
  } catch (err) {
    return emptyHeadscaleOverview('error', err?.message || 'Headscale overview failed');
  }
}

async function safeGetOpenLuckyOverview(openlucky) {
  if (!openlucky || typeof openlucky.getOverview !== 'function') {
    return emptyOpenLuckyOverview('unconfigured');
  }
  try {
    const ov = await openlucky.getOverview();
    if (!ov || typeof ov !== 'object') return emptyOpenLuckyOverview('unconfigured');
    const summary = ov.summary && typeof ov.summary === 'object' ? ov.summary : {};
    return {
      ...emptyOpenLuckyOverview(ov.status || 'unconfigured', ov.message || ''),
      ...ov,
      groups: Array.isArray(ov.groups) ? ov.groups : [],
      webRules: Array.isArray(ov.webRules) ? ov.webRules : [],
      pairedDomains: Array.isArray(ov.pairedDomains) ? ov.pairedDomains : [],
      certificates: Array.isArray(ov.certificates) ? ov.certificates : [],
      ddns: Array.isArray(ov.ddns) ? ov.ddns : [],
      summary: {
        ...emptyOpenLuckyOverview().summary,
        ...summary,
      },
    };
  } catch (err) {
    return emptyOpenLuckyOverview('error', err?.message || 'OpenLucky overview failed');
  }
}

async function safeGetPveOverview(pve, { returnNullWhenMissing = false } = {}) {
  if (!pve || typeof pve.getOverview !== 'function') {
    return returnNullWhenMissing ? null : emptyPveOverview('unconfigured');
  }
  try {
    const ov = await pve.getOverview();
    if (!ov || typeof ov !== 'object') {
      return returnNullWhenMissing ? null : emptyPveOverview('unconfigured');
    }
    const summary = ov.summary && typeof ov.summary === 'object' ? ov.summary : {};
    return {
      ...emptyPveOverview(ov.status || 'unconfigured', ov.message || ''),
      ...ov,
      hosts: Array.isArray(ov.hosts) ? ov.hosts : [],
      nodes: Array.isArray(ov.nodes) ? ov.nodes : [],
      vms: Array.isArray(ov.vms) ? ov.vms : [],
      storages: Array.isArray(ov.storages) ? ov.storages : [],
      tasks: Array.isArray(ov.tasks) ? ov.tasks : [],
      summary: {
        ...emptyPveOverview().summary,
        ...summary,
      },
    };
  } catch (err) {
    return emptyPveOverview('error', err?.message || 'PVE overview failed');
  }
}

async function safeGetWafHealth(waf) {
  if (!waf || typeof waf.getStatus !== 'function') {
    return { status: 'unconfigured', mode: 'unconfigured', configured: false, message: '' };
  }
  try {
    const st = await waf.getStatus();
    const status = String(st?.status || 'unconfigured');
    return {
      status,
      mode: String(st?.mode || (status === 'unconfigured' ? 'unconfigured' : 'live')),
      configured: status !== 'unconfigured',
      message: String(st?.message || ''),
    };
  } catch (err) {
    return {
      status: 'error',
      mode: 'live',
      configured: true,
      message: err?.message || 'WAF health check failed',
    };
  }
}

function safeGetDshHealth(dsh, config) {
  if (!dsh) {
    return { status: 'unconfigured', mode: 'unconfigured', configured: false, message: '' };
  }
  try {
    if (config?.demoMode) {
      return { status: 'demo', mode: 'demo', configured: true, message: '' };
    }
    const pub = typeof dsh.getPublicConfig === 'function' ? dsh.getPublicConfig() : null;
    const ready = typeof dsh.isLiveReady === 'function' ? Boolean(dsh.isLiveReady()) : Boolean(pub?.url && pub?.hasToken);
    if (!ready) {
      return { status: 'unconfigured', mode: 'unconfigured', configured: false, message: '' };
    }
    return { status: 'configured', mode: 'live', configured: true, message: '' };
  } catch (err) {
    return {
      status: 'error',
      mode: 'live',
      configured: false,
      message: err?.message || 'DSH status check failed',
    };
  }
}

async function safeGetModelGatewayHealth(modelGateway, dsh, config) {
  if (modelGateway) {
    try {
      if (typeof modelGateway.getHealth === 'function') {
        const res = await modelGateway.getHealth();
        if (res && typeof res === 'object') {
          return {
            status: String(res.status || (res.ok ? 'connected' : 'unconfigured')),
            mode: String(res.mode || 'live'),
            configured: res.configured !== undefined ? Boolean(res.configured) : res.status !== 'unconfigured',
            message: String(res.message || ''),
          };
        }
      }
      if (typeof modelGateway.getStatus === 'function') {
        const res = await modelGateway.getStatus();
        if (res && typeof res === 'object') {
          return {
            status: String(res.status || (res.ok ? 'connected' : 'unconfigured')),
            mode: String(res.mode || 'live'),
            configured: res.configured !== undefined ? Boolean(res.configured) : res.status !== 'unconfigured',
            message: String(res.message || ''),
          };
        }
      }
      if (typeof modelGateway.listProviders === 'function') {
        const list = await modelGateway.listProviders();
        const enabledCount = Array.isArray(list) ? list.filter((p) => p?.enabled !== false).length : 0;
        return {
          status: enabledCount > 0 ? 'configured' : 'unconfigured',
          mode: enabledCount > 0 ? 'live' : 'unconfigured',
          configured: enabledCount > 0,
          providersCount: enabledCount,
          message: '',
        };
      }
    } catch (err) {
      return {
        status: 'error',
        mode: 'live',
        configured: false,
        message: err?.message || 'Model Gateway health check failed',
      };
    }
  }

  try {
    if (config?.demoMode) {
      return { status: 'demo', mode: 'demo', configured: true, message: '' };
    }
    const ready =
      dsh && typeof dsh.isModelGatewayChatReady === 'function'
        ? Boolean(dsh.isModelGatewayChatReady())
        : Boolean(config?.dsh?.modelGatewayUrl && config?.dsh?.modelGatewayKey);
    if (!ready) {
      return { status: 'unconfigured', mode: 'unconfigured', configured: false, message: '' };
    }
    return { status: 'configured', mode: 'live', configured: true, message: '' };
  } catch (err) {
    return {
      status: 'error',
      mode: 'live',
      configured: false,
      message: err?.message || 'Model Gateway status check failed',
    };
  }
}

async function safeGetCliUpdaterHealth(cliUpdater) {
  if (!cliUpdater || typeof cliUpdater.getStatus !== 'function') {
    return { status: 'unconfigured', mode: 'unconfigured', configured: false, message: '' };
  }
  try {
    const st = await cliUpdater.getStatus();
    if (!st || st.status === 'unconfigured' || st.configured === false || !st.agentUrl) {
      return { status: 'unconfigured', mode: 'unconfigured', configured: false, message: '' };
    }
    return {
      status: st.daemonOnline ? 'connected' : 'offline',
      mode: 'live',
      configured: true,
      message: String(st.daemonError || ''),
    };
  } catch (err) {
    return {
      status: 'error',
      mode: 'live',
      configured: false,
      message: err?.message || 'CLI updater status check failed',
    };
  }
}

function checkCoreDbLiveness(db) {
  try {
    const row = db?.db?.prepare('SELECT 1 AS ok').get();
    return { ok: Boolean(row && Number(row.ok) === 1), error: '' };
  } catch (err) {
    return { ok: false, error: err?.message || 'SQLite liveness check failed' };
  }
}

export async function handleOverviewRoutes(ctx) {
  const {
    req,
    res,
    pathname,
    url,
    config,
    db,
    auth,
    headscale,
    openlucky,
    pve,
    waf,
    dsh,
    modelGateway,
    cliUpdater,
    vault,
    user,
    startedAt,
  } = ctx;
  const method = req.method;

  // Ultra-fast public liveness probe (GET & HEAD /livez) — zero external adapter calls
  if ((method === 'GET' || method === 'HEAD') && pathname === '/livez') {
    const liveness = checkCoreDbLiveness(db);
    const statusCode = liveness.ok ? 200 : 503;
    if (method === 'HEAD') {
      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...SECURITY_HEADERS,
        'Content-Security-Policy': API_CSP,
      });
      res.end();
      return;
    }
    return sendJson(res, statusCode, {
      ok: liveness.ok,
      status: liveness.ok ? 'alive' : 'unhealthy',
      service: 'homenet-hub',
      version: config?.version || '1.0.0',
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      db: liveness.ok ? 'ok' : 'error',
      ...(liveness.error ? { error: liveness.error } : {}),
    });
  }

  // Public health check (GET & HEAD)
  if ((method === 'GET' || method === 'HEAD') && (pathname === '/healthz' || pathname === '/api/health')) {
    const [meshOv, luckyOv, pveOv] = await Promise.all([
      safeGetHeadscaleOverview(headscale),
      safeGetOpenLuckyOverview(openlucky),
      safeGetPveOverview(pve),
    ]);
    if (method === 'HEAD') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...SECURITY_HEADERS,
        'Content-Security-Policy': API_CSP,
      });
      res.end();
      return;
    }
    return sendJson(res, 200, {
      ok: true,
      service: 'homenet-hub',
      version: config?.version || '1.0.0',
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      mode: config?.demoMode ? 'demo' : 'live',
      setupRequired: auth ? auth.isSetupRequired() : false,
      integrations: {
        headscale: meshOv.status,
        openlucky: luckyOv.status,
        pve: pveOv.status,
      },
    });
  }

  // Authenticated endpoints below
  if (!user) return false;

  // GET /api/health/plugins — isolated, 30s cached plugin health snapshot (?refresh=1 bypasses cache)
  if (method === 'GET' && pathname === '/api/health/plugins') {
    const forceRefresh = url?.searchParams?.get('refresh') === '1';
    const cacheScope = db || config || null;
    const now = Date.now();

    if (!forceRefresh && cacheScope) {
      const cached = pluginHealthCacheByScope.get(cacheScope);
      if (cached && now - cached.cachedAtMs < PLUGIN_HEALTH_CACHE_TTL_MS) {
        return sendJson(res, 200, {
          ...cached.payload,
          cached: true,
        });
      }
    }

    const coreCheck = checkCoreDbLiveness(db);
    const [meshOv, luckyOv, pveOv, wafHealth, mgHealth, cliHealth] = await Promise.all([
      safeGetHeadscaleOverview(headscale),
      safeGetOpenLuckyOverview(openlucky),
      safeGetPveOverview(pve),
      safeGetWafHealth(waf),
      safeGetModelGatewayHealth(modelGateway, dsh, config),
      safeGetCliUpdaterHealth(cliUpdater),
    ]);
    const dshHealth = safeGetDshHealth(dsh, config);

    const payload = {
      ok: coreCheck.ok,
      checkedAt: new Date(now).toISOString(),
      ttlSec: Math.round(PLUGIN_HEALTH_CACHE_TTL_MS / 1000),
      cached: false,
      plugins: {
        core: {
          status: coreCheck.ok ? 'ok' : 'error',
          db: coreCheck.ok ? 'ok' : 'error',
          version: config?.version || '1.0.0',
          uptimeSec: Math.floor((now - startedAt) / 1000),
          ...(coreCheck.error ? { message: coreCheck.error } : {}),
        },
        modelGateway: mgHealth,
        pve: {
          status: pveOv.status,
          mode: pveOv.mode,
          configured: pveOv.status !== 'unconfigured',
          hostsTotal: Array.isArray(pveOv.hosts) ? pveOv.hosts.length : 0,
          message: pveOv.message || '',
        },
        headscale: {
          status: meshOv.status,
          mode: meshOv.mode,
          configured: meshOv.status !== 'unconfigured',
          message: meshOv.message || '',
        },
        openlucky: {
          status: luckyOv.status,
          mode: luckyOv.mode,
          configured: luckyOv.status !== 'unconfigured',
          message: luckyOv.message || '',
        },
        waf: wafHealth,
        dsh: dshHealth,
        cliUpdater: cliHealth,
      },
    };

    if (cacheScope) {
      pluginHealthCacheByScope.set(cacheScope, { cachedAtMs: now, payload });
    }

    return sendJson(res, 200, payload);
  }

  // GET /api/overview
  if (method === 'GET' && pathname === '/api/overview') {
    const [meshOv, luckyOv, pveOv] = await Promise.all([
      safeGetHeadscaleOverview(headscale),
      safeGetOpenLuckyOverview(openlucky),
      safeGetPveOverview(pve, { returnNullWhenMissing: true }),
    ]);
    const nodes = db.listNodes();
    const subs = db.listSubscriptions();
    const trafficSeries = db.getTrafficSeries();
    const recentAudits = db.listAudits({ limit: 20 });
    const settings = db.getSettings();

    const vpsOnline = nodes.filter((n) => n.status === 'online').length;
    const vpsTrafficUsedBytes = nodes.reduce(
      (sum, n) => sum + (n.uploadBytes || 0) + (n.downloadBytes || 0),
      0
    );
    const vpsTrafficQuotaBytes = nodes.reduce(
      (sum, n) => sum + Math.round((n.monthlyQuotaGb || 0) * 1024 ** 3),
      0
    );
    const latencySamples = nodes.filter((n) => n.latencyMs > 0).map((n) => n.latencyMs);
    const vpsAvgLatencyMs = latencySamples.length
      ? Math.round(latencySamples.reduce((a, b) => a + b, 0) / latencySamples.length)
      : 0;

    const subActive = subs.filter((s) => s.status === 'active').length;
    const subExhausted = subs.filter((s) => s.status === 'exhausted').length;
    const subUsedBytes = subs.reduce(
      (sum, s) => sum + (s.uploadBytes || 0) + (s.downloadBytes || 0),
      0
    );
    const subQuotaBytes = subs.reduce((sum, s) => sum + (s.quotaBytes || 0), 0);

    const certDays = (Array.isArray(luckyOv.certificates) ? luckyOv.certificates : [])
      .map((c) => c.daysLeft)
      .filter((d) => typeof d === 'number');
    const certMinDaysLeft = certDays.length > 0 ? Math.min(...certDays) : null;

    const groupNameMap = new Map(
      (Array.isArray(luckyOv.groups) ? luckyOv.groups : []).map((g) => [String(g.id), g.name || String(g.id)])
    );
    const groupCountMap = new Map();
    for (const pair of Array.isArray(luckyOv.pairedDomains) ? luckyOv.pairedDomains : []) {
      const gid = String(pair.groupId || 'default');
      const gname = groupNameMap.get(gid) || pair.groupName || '默认分组';
      const cur = groupCountMap.get(gid) || { id: gid, name: gname, count: 0 };
      cur.count += 1;
      groupCountMap.set(gid, cur);
    }
    const proxyGroups = Array.from(groupCountMap.values())
      .filter((g) => g.count > 0)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 6);

    const subActiveDevices = subs.reduce((acc, s) => acc + (s.activeDeviceCount || 0), 0);
    const secSummary = db.getSecuritySummary24h();

    // Build dynamic alerts (skip unconfigured adapters — never emit fake alerts)
    const alerts = [];
    for (const node of nodes) {
      const quotaBytes = (node.monthlyQuotaGb || 0) * 1024 ** 3;
      const usedBytes = (node.uploadBytes || 0) + (node.downloadBytes || 0);
      const usedPct = quotaBytes > 0 ? Math.round((usedBytes / quotaBytes) * 100) : 0;
      if (node.enabled && node.status === 'offline') {
        alerts.push({
          id: `alert_vps_offline_${node.id}`,
          severity: 'danger',
          module: 'vps',
          title: `VPS 节点离线: ${node.name}`,
          detail: `${node.domain || node.publicIp} TCP 探测不可达`,
          actionView: 'vps-sub',
        });
      }
      if (quotaBytes > 0 && usedPct >= (node.warnThresholdPct || 80)) {
        alerts.push({
          id: `alert_vps_quota_${node.id}`,
          severity: usedPct >= 95 ? 'danger' : 'warn',
          module: 'vps',
          title: `VPS 流量告警: ${node.name} (${usedPct}%)`,
          detail: `已超过 ${node.warnThresholdPct}% 月度配额阈值`,
          actionView: 'vps-sub',
        });
      }
    }

    for (const sub of subs) {
      if (sub.status === 'exhausted') {
        alerts.push({
          id: `alert_sub_exhausted_${sub.id}`,
          severity: 'danger',
          module: 'sub',
          title: `订阅已超额熔断: ${sub.name}`,
          detail: '订阅拉取已被自动阻断，可按需扩容或重置流量',
          actionView: 'vps-sub',
        });
      }
    }

    if (meshOv.status !== 'unconfigured' && (meshOv.summary?.pendingRoutes || 0) > 0) {
      alerts.push({
        id: 'alert_mesh_pending_routes',
        severity: 'warn',
        module: 'mesh',
        title: `Headscale 有 ${meshOv.summary.pendingRoutes} 条待审批路由`,
        detail: '请在私有组网视图中审核并启用子网或出口路由',
        actionView: 'mesh',
      });
    }

    if (luckyOv.status !== 'unconfigured') {
      for (const cert of Array.isArray(luckyOv.certificates) ? luckyOv.certificates : []) {
        if (cert.daysLeft !== null && cert.daysLeft <= 14) {
          alerts.push({
            id: `alert_cert_exp_${cert.id}`,
            severity: cert.daysLeft <= 5 ? 'danger' : 'warn',
            module: 'openlucky',
            title: `SSL 证书即将到期: ${cert.name}`,
            detail: `剩余 ${cert.daysLeft} 天，建议及时触发续签`,
            actionView: 'openlucky',
          });
        }
      }
    }

    if (pveOv && pveOv.status !== 'unconfigured') {
      for (const pNode of Array.isArray(pveOv.nodes) ? pveOv.nodes : []) {
        if (pNode.online && Number(pNode.memPct || 0) >= 90) {
          alerts.push({
            id: `alert_pve_mem_${pNode.hostId}_${pNode.node}`,
            severity: Number(pNode.memPct) >= 95 ? 'danger' : 'warn',
            module: 'pve',
            title: `PVE 节点内存高水位: ${pNode.node} (${pNode.memPct}%)`,
            detail: `宿主机 ${pNode.hostName || pNode.hostId} 内存使用率达到 ${pNode.memPct}%，建议检查虚拟机内存占用`,
            actionView: 'pve',
          });
        }
      }

      for (const st of Array.isArray(pveOv.storages) ? pveOv.storages : []) {
        if (st.enabled && !st.online) {
          alerts.push({
            id: `alert_pve_storage_${st.hostId}_${st.node}_${st.storage}`,
            severity: 'danger',
            module: 'pve',
            title: `PVE 存储池离线: ${st.storage} (${st.node})`,
            detail: `存储池 ${st.storage} (${st.type || 'storage'}) 处于离线状态，可能影响备份或实例调度`,
            actionView: 'pve',
          });
        }
      }

      const failedTasks = (Array.isArray(pveOv.tasks) ? pveOv.tasks : [])
        .filter((t) => t.ok === false)
        .slice(0, 5);
      for (const task of failedTasks) {
        alerts.push({
          id: `alert_pve_task_${task.upid || `${task.hostId}_${task.node}_${task.starttime}`}`,
          severity: 'warn',
          module: 'pve',
          title: `PVE 近期任务失败: ${task.type}${task.id ? ` #${task.id}` : ''}`,
          detail: `${task.node} · ${task.status || 'TASK ERROR'}`,
          actionView: 'pve',
        });
      }
    }

    const pveSummary = pveOv
      ? {
          mode: pveOv.mode,
          status: pveOv.status,
          publicUrl: pveOv.publicUrl || '',
          hostsTotal: Array.isArray(pveOv.hosts) ? pveOv.hosts.length : 0,
          ...(pveOv.summary || {}),
        }
      : null;

    return sendJson(res, 200, {
      summary: {
        vpsTotal: nodes.length,
        vpsOnline,
        vpsTrafficUsedBytes,
        vpsTrafficQuotaBytes,
        vpsAvgLatencyMs,
        subTotal: subs.length,
        subActive,
        subExhausted,
        subUsedBytes,
        subQuotaBytes,
        meshTotal: meshOv.summary?.total || 0,
        meshOnline: meshOv.summary?.online || 0,
        meshApprovedRoutes: meshOv.summary?.approvedRoutes || 0,
        meshPendingRoutes: meshOv.summary?.pendingRoutes || 0,
        proxyTotal: luckyOv.summary?.domainsTotal || 0,
        proxyEnabled: new Set((luckyOv.webRules || []).filter((r) => r.enabled).map((r) => r.domain)).size,
        proxyDomains: luckyOv.summary?.domainsTotal || 0,
        certTotal: luckyOv.summary?.certsTotal || 0,
        certMinDaysLeft,
        anomalyHits24h: secSummary.anomalyHits24h,
        attackHits24h: secSummary.attackHits24h,
        proxyErrors24h: secSummary.proxyErrors24h,
        infraAuthErrors24h: secSummary.infraAuthErrors24h,
        permanentAttackTotal: secSummary.permanentAttackTotal,
      },
      pveSummary,
      integrations: {
        headscale: {
          status: meshOv.status,
          mode: meshOv.mode,
          url: meshOv.controlUrl || '',
          message: meshOv.message || '',
        },
        openlucky: {
          status: luckyOv.status,
          mode: luckyOv.mode,
          url: config?.openlucky?.url || '',
          publicUrl: settings.openluckyPublicUrl || luckyOv.publicUrl || '',
          message: luckyOv.message || '',
        },
        ...(pveOv
          ? {
              pve: {
                status: pveOv.status,
                mode: pveOv.mode,
                publicUrl: pveOv.publicUrl || '',
                hostsTotal: Array.isArray(pveOv.hosts) ? pveOv.hosts.length : 0,
                message: pveOv.message || '',
              },
            }
          : {}),
      },
      topology: {
        vpsNodes: nodes.map((n) => {
          const quotaBytes = (n.monthlyQuotaGb || 0) * 1024 ** 3;
          const used = (n.uploadBytes || 0) + (n.downloadBytes || 0);
          return {
            id: n.id,
            name: n.name,
            region: n.region,
            domain: n.domain || n.publicIp,
            latencyMs: n.latencyMs,
            status: n.status,
            usedPct: quotaBytes > 0 ? Math.min(100, Math.round((used / quotaBytes) * 100)) : 0,
            protocol: n.protocol,
            port: n.port,
            tailscaleIp: n.tailscaleIp || '',
            monthlyQuotaGb: n.monthlyQuotaGb || 0,
          };
        }),
        meshNodes: (Array.isArray(meshOv.nodes) ? meshOv.nodes : []).map((n) => ({
          id: n.id,
          name: n.givenName || n.name,
          ip: n.ipv4,
          online: n.online,
          routes: n.approvedRoutes,
          pendingRoutes: n.pendingRoutes || [],
          hasExitNode: Boolean(n.hasExitNode),
          exitNodeApproved: Boolean(n.exitNodeApproved),
          user: n.user || '',
          tags: n.tags || [],
        })),
        proxyCount: luckyOv.summary?.domainsTotal || 0,
        proxyEnabled: new Set((luckyOv.webRules || []).filter((r) => r.enabled).map((r) => r.domain)).size,
        proxyDomains: luckyOv.summary?.domainsTotal || 0,
        certCount: luckyOv.summary?.certsTotal || 0,
        certMinDaysLeft,
        proxyGroups,
        subTotal: subs.length,
        subActive,
        subActiveDevices,
        controlUrl: meshOv.controlUrl || '',
      },
      trafficSeries,
      alerts,
      recentAudits,
    });
  }

  // GET /api/settings
  if (method === 'GET' && pathname === '/api/settings') {
    const [meshOv, luckyOv, pveOv] = await Promise.all([
      safeGetHeadscaleOverview(headscale),
      safeGetOpenLuckyOverview(openlucky),
      safeGetPveOverview(pve, { returnNullWhenMissing: true }),
    ]);
    return sendJson(res, 200, {
      settings: sanitizeSettingsForOutput(db.getSettings(), vault),
      integrations: {
        headscale: {
          status: meshOv.status,
          mode: meshOv.mode,
          url: config?.headscale?.url || meshOv.controlUrl || '',
          controlUrl: meshOv.controlUrl || '',
          headplanePublicUrl: meshOv.headplanePublicUrl || '',
        },
        openlucky: {
          status: luckyOv.status,
          mode: luckyOv.mode,
          url: config?.openlucky?.url || '',
          publicUrl: luckyOv.publicUrl || '',
        },
        ...(pveOv
          ? {
              pve: {
                status: pveOv.status,
                mode: pveOv.mode,
                publicUrl: pveOv.publicUrl || '',
                hostsTotal: Array.isArray(pveOv.hosts) ? pveOv.hosts.length : 0,
              },
            }
          : {}),
        oidc: {
          enabled: Boolean(config?.oidc?.enabled),
          providerName: config?.oidc?.providerName || 'SSO',
        },
      },
      audits: db.listAudits({ limit: 30 }),
      system: {
        nodeVersion: process.version,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        dbFile: config?.dbPath ? path.basename(config.dbPath) : '',
        version: config?.version || '1.0.0',
      },
    });
  }

  // PATCH /api/settings
  if (method === 'PATCH' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    if (body.deviceWindowHours !== undefined) {
      const n = Number(body.deviceWindowHours);
      if (!Number.isFinite(n) || n < 0 || n > 720) {
        return sendJson(res, 400, {
          ok: false,
          error: 'deviceWindowHours must be between 0 and 720',
        });
      }
      body.deviceWindowHours = Math.round(n);
    }
    if (body.logRetentionDays !== undefined) {
      const n =
        typeof body.logRetentionDays === 'boolean' ||
        body.logRetentionDays === null ||
        body.logRetentionDays === ''
          ? Number.NaN
          : Number(body.logRetentionDays);
      if (!Number.isFinite(n) || n < 1 || n > 30) {
        return sendJson(res, 400, {
          ok: false,
          error: 'logRetentionDays must be between 1 and 30',
        });
      }
      body.logRetentionDays = Math.round(n);
    }
    const updated = db.updateSettings(body);
    db.addAudit({
      actor: user.username,
      module: 'settings',
      action: 'update_settings',
      target: 'global',
      detail: `Updated keys: ${Object.keys(body).join(', ')}`,
      status: 'ok',
    });
    return sendJson(res, 200, { settings: sanitizeSettingsForOutput(updated, vault) });
  }

  // GET /api/audit-logs
  if (method === 'GET' && pathname === '/api/audit-logs') {
    const limit = Number(url.searchParams.get('limit') || 50);
    const mod = url.searchParams.get('module') || '';
    const page = url.searchParams.get('page') || 1;
    const result = db.auditPage({ limit, module: mod, page });
    return sendJson(res, 200, {
      ...result,
      logs: result.items,
    });
  }

  // GET /api/export-config (sanitized backup export)
  if (method === 'GET' && pathname === '/api/export-config') {
    const settings = sanitizeSettingsForOutput(db.getSettings(), vault);
    const nodes = db.listNodes();
    const subscriptions = db.listSubscriptions().map((sub) => ({
      ...sub,
      token: maskSecret(sub.token),
      uuid: maskSecret(sub.uuid),
    }));
    db.addAudit({
      actor: user.username,
      module: 'settings',
      action: 'export_config',
      target: 'homenet-hub',
      detail: 'Exported sanitized configuration bundle',
      status: 'ok',
    });
    return sendJson(res, 200, {
      exportedAt: new Date().toISOString(),
      service: 'homenet-hub',
      version: config?.version || '1.0.0',
      sanitized: true,
      settings,
      vpsNodes: nodes,
      subscriptions,
      pveHosts: db.listPveHosts(),
    });
  }

  return false;
}
