import path from 'node:path';
import { maskSecret } from '../db.mjs';
import { API_CSP, SECURITY_HEADERS, readJsonBody, sendJson } from '../http-utils.mjs';

function sanitizeCustomMcpServerEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const { authToken, ...rest } = entry;
  const rawTok = typeof authToken === 'string' ? authToken.trim() : '';
  return {
    ...rest,
    hasAuthToken: Boolean(rawTok),
    authTokenMask: rawTok ? maskSecret(rawTok) : '',
  };
}

function sanitizeSettingsForOutput(settings) {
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
      out.mcp_custom_servers = list.map(sanitizeCustomMcpServerEntry);
    }
  }
  return out;
}

export async function handleOverviewRoutes(ctx) {
  const { req, res, pathname, url, config, db, auth, headscale, openlucky, pve, user, startedAt } = ctx;
  const method = req.method;

  // Public health check (GET & HEAD)
  if ((method === 'GET' || method === 'HEAD') && (pathname === '/healthz' || pathname === '/api/health')) {
    const [meshOv, luckyOv, pveOv] = await Promise.all([
      headscale.getOverview(),
      openlucky.getOverview(),
      pve ? pve.getOverview().catch(() => ({ status: 'error' })) : Promise.resolve({ status: 'unconfigured' }),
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
      version: config.version,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      mode: config.demoMode ? 'demo' : 'live',
      setupRequired: auth.isSetupRequired(),
      integrations: {
        headscale: meshOv.status,
        openlucky: luckyOv.status,
        pve: pveOv.status,
      },
    });
  }

  // Authenticated endpoints below
  if (!user) return false;

  // GET /api/overview
  if (method === 'GET' && pathname === '/api/overview') {
    const [meshOv, luckyOv, pveOv] = await Promise.all([
      headscale.getOverview(),
      openlucky.getOverview(),
      pve
        ? pve.getOverview().catch((err) => ({
            mode: 'live',
            status: 'error',
            message: err.message,
            publicUrl: '',
            hosts: [],
            nodes: [],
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
            },
          }))
        : Promise.resolve(null),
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

    const certDays = luckyOv.certificates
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

    // Build dynamic alerts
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

    if (meshOv.summary.pendingRoutes > 0) {
      alerts.push({
        id: 'alert_mesh_pending_routes',
        severity: 'warn',
        module: 'mesh',
        title: `Headscale 有 ${meshOv.summary.pendingRoutes} 条待审批路由`,
        detail: '请在私有组网视图中审核并启用子网或出口路由',
        actionView: 'mesh',
      });
    }

    for (const cert of luckyOv.certificates) {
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

    if (pveOv) {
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
        meshTotal: meshOv.summary.total,
        meshOnline: meshOv.summary.online,
        meshApprovedRoutes: meshOv.summary.approvedRoutes,
        meshPendingRoutes: meshOv.summary.pendingRoutes,
        proxyTotal: luckyOv.summary.domainsTotal,
        proxyEnabled: new Set((luckyOv.webRules || []).filter(r => r.enabled).map(r => r.domain)).size,
        proxyDomains: luckyOv.summary.domainsTotal,
        certTotal: luckyOv.summary.certsTotal,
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
          url: meshOv.controlUrl,
          message: meshOv.message || '',
        },
        openlucky: {
          status: luckyOv.status,
          mode: luckyOv.mode,
          url: config.openlucky.url || '',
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
        meshNodes: meshOv.nodes.map((n) => ({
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
        proxyCount: luckyOv.summary.domainsTotal,
        proxyEnabled: new Set((luckyOv.webRules || []).filter(r => r.enabled).map(r => r.domain)).size,
        proxyDomains: luckyOv.summary.domainsTotal,
        certCount: luckyOv.summary.certsTotal,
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
      headscale.getOverview(),
      openlucky.getOverview(),
      pve ? pve.getOverview().catch(() => ({ status: 'error', mode: 'live', publicUrl: '', hosts: [] })) : Promise.resolve(null),
    ]);
    return sendJson(res, 200, {
      settings: sanitizeSettingsForOutput(db.getSettings()),
      integrations: {
        headscale: {
          status: meshOv.status,
          mode: meshOv.mode,
          url: config.headscale.url || meshOv.controlUrl || '',
          controlUrl: meshOv.controlUrl,
          headplanePublicUrl: meshOv.headplanePublicUrl,
        },
        openlucky: {
          status: luckyOv.status,
          mode: luckyOv.mode,
          url: config.openlucky.url || '',
          publicUrl: luckyOv.publicUrl,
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
          enabled: config.oidc.enabled,
          providerName: config.oidc.providerName,
        },
      },
      audits: db.listAudits({ limit: 30 }),
      system: {
        nodeVersion: process.version,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        dbFile: path.basename(config.dbPath),
        version: config.version,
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
    return sendJson(res, 200, { settings: sanitizeSettingsForOutput(updated) });
  }

  // GET /api/audit-logs
  if (method === 'GET' && pathname === '/api/audit-logs') {
    const limit = Number(url.searchParams.get('limit') || 50);
    const mod = url.searchParams.get('module') || '';
    return sendJson(res, 200, {
      ...db.auditPage({limit,module:mod,page:url.searchParams.get('page')||1}),
      logs: db.auditPage({limit,module:mod,page:url.searchParams.get('page')||1}).items,
    });
  }

  // GET /api/export-config (sanitized backup export)
  if (method === 'GET' && pathname === '/api/export-config') {
    const settings = sanitizeSettingsForOutput(db.getSettings());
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
      version: config.version,
      sanitized: true,
      settings,
      vpsNodes: nodes,
      subscriptions,
      pveHosts: db.listPveHosts(),
    });
  }

  return false;
}
