import { probeNodeTcp } from './adapters/vps-providers.mjs';
import { isIgnorableAccessLogAnomaly } from './access-log-classification.mjs';
import { ensureScheduleSchema, tickLocalSchedules } from './agent-schedules.mjs';
import { createUnifiedScheduler } from '../core/server/unified-scheduler.mjs';

const CERT_AUTO_RENEW_INTERVAL_MS = 6 * 3600 * 1000;
const ANOMALY_INGEST_INTERVAL_MS = 5 * 60 * 1000;
const ANOMALY_INGEST_THROTTLE_MS = 30 * 1000;
const AGENT_SCHEDULE_TICK_INTERVAL_MS = 15 * 1000;
const MODEL_CATALOG_SYNC_INTERVAL_MS = 10 * 60 * 1000;

export class HubScheduler {
  constructor(config, db, deps = {}) {
    this.config = config;
    this.db = db;
    this.openlucky = deps.openlucky || null;
    this.waf = deps.waf || null;
    this.pve = deps.pve || null;
    this.dsh = deps.dsh || null;
    this.modelGateway = deps.modelGateway || null;
    this.pluginHost = deps.pluginHost || null;
    this.dispatchRoomHook = typeof deps.dispatchRoomHook === 'function' ? deps.dispatchRoomHook : null;
    this._scheduler = deps.scheduler || createUnifiedScheduler();
    this._lastIngestAt = 0;
    this._inflightIngest = null;
    this._inflightModelSync = null;
  }

  isPluginEnabled(pluginId) {
    if (!this.pluginHost || typeof this.pluginHost.isPluginEnabled !== 'function') return true;
    try {
      return this.pluginHost.isPluginEnabled(pluginId);
    } catch {
      return true;
    }
  }

  setDispatchRoomHook(fn) {
    this.dispatchRoomHook = typeof fn === 'function' ? fn : null;
  }

  start() {
    if (!this.config.enableScheduler) return;

    // Ensure repeated start() calls cleanly reset previous interval registrations
    this._scheduler.stopAll();

    // Startup housekeeping: prune expired standard logs & initial anomaly ingest
    try {
      this.db.pruneExpiredLogs();
    } catch {
      // ignore startup prune error
    }
    this.ingestExternalAnomalies({ hours: 720 }).catch(() => {});

    // 1. Every 60s: enforce subscription expiration, quota circuit break, monthly VPS traffic reset, session & log pruning
    this._scheduler.register({
      id: 'hub:maintenance',
      group: 'hub-scheduler',
      intervalMs: 60 * 1000,
      handler: () => this.runMaintenanceTick(),
      unref: true,
    });

    // 2. Periodic TCP probe for enabled VPS nodes (if probeIntervalMin > 0)
    const intervalMin = Number(this.db.getSettings().probeIntervalMin ?? this.config.probeIntervalMin);
    if (intervalMin > 0 && !this.config.demoMode) {
      this._scheduler.register({
        id: 'hub:vps-probe',
        group: 'hub-scheduler',
        intervalMs: intervalMin * 60 * 1000,
        handler: () => this.runProbeTick(),
        unref: true,
      });
    }

    // 3. Every 6h: SSL certificate auto-renew guard patrol (active only when certAutoRenewEnabled === true)
    if (this.openlucky) {
      this._scheduler.register({
        id: 'hub:cert-auto-renew',
        group: 'hub-scheduler',
        intervalMs: CERT_AUTO_RENEW_INTERVAL_MS,
        handler: () => this.runCertAutoRenewTick(),
        unref: true,
      });
    }

    // 4. Every 5m: ingest WAF & OpenLucky external anomalies into security_events
    this._scheduler.register({
      id: 'hub:anomaly-ingest',
      group: 'hub-scheduler',
      intervalMs: ANOMALY_INGEST_INTERVAL_MS,
      handler: () => this.ingestExternalAnomalies({ hours: 24 }),
      unref: true,
    });

    // 5. Every 15s: tick local Agent Chatroom / DSH schedules
    try {
      ensureScheduleSchema(this.db);
    } catch {
      // ignore startup schema check
    }
    this._scheduler.register({
      id: 'hub:agent-schedules',
      group: 'hub-scheduler',
      intervalMs: AGENT_SCHEDULE_TICK_INTERVAL_MS,
      handler: () => this.runAgentSchedulesTick(),
      unref: true,
    });

    // 6. Startup + Every 10m: refresh Model Gateway provider catalogs & DSH plan models/quotas
    if (!this.config.demoMode && (this.modelGateway || this.dsh)) {
      this.runModelCatalogSyncTick().catch(() => {});
      this._scheduler.register({
        id: 'hub:model-catalog-sync',
        group: 'hub-scheduler',
        intervalMs: MODEL_CATALOG_SYNC_INTERVAL_MS,
        handler: () => this.runModelCatalogSyncTick(),
        unref: true,
      });
    }
  }

  async runModelCatalogSyncTick() {
    if (this._inflightModelSync) return this._inflightModelSync;
    const mgEnabled = this.isPluginEnabled('model-gateway');
    const agentEnabled = this.isPluginEnabled('agent-chat');
    if (!mgEnabled && !agentEnabled) {
      return { skipped: true, reason: 'plugins_disabled', providersSynced: 0, providersFailed: 0, dshModelsRefreshed: false, dshQuotaRefreshed: false };
    }
    this._inflightModelSync = (async () => {
      const summary = { providersSynced: 0, providersFailed: 0, dshModelsRefreshed: false, dshQuotaRefreshed: false };
      try {
        if (mgEnabled && this.modelGateway && typeof this.modelGateway.listProviders === 'function' && typeof this.modelGateway.syncProviderModels === 'function') {
          const providers = this.modelGateway.listProviders({ includeDisabled: false, includeModels: false }) || [];
          for (const p of providers) {
            if (!p?.id || !p.enabled) continue;
            try {
              await this.modelGateway.syncProviderModels(p.id, { timeoutMs: 12000 });
              summary.providersSynced += 1;
            } catch {
              summary.providersFailed += 1;
            }
          }
          if (typeof this.modelGateway.invalidateQuotaCache === 'function') {
            this.modelGateway.invalidateQuotaCache();
          }
        }
        if (agentEnabled && this.dsh && typeof this.dsh.isLiveReady === 'function' && this.dsh.isLiveReady()) {
          if (typeof this.dsh.fetchModels === 'function') {
            await this.dsh.fetchModels({ forceRefresh: true }).then(() => {
              summary.dshModelsRefreshed = true;
            }).catch(() => {});
          }
          if (typeof this.dsh.fetchHost12QuotaSummary === 'function') {
            await this.dsh.fetchHost12QuotaSummary({ force: false }).then(() => {
              summary.dshQuotaRefreshed = true;
            }).catch(() => {});
          }
        }
      } finally {
        this._inflightModelSync = null;
      }
      return summary;
    })();
    return this._inflightModelSync;
  }

  async runAgentSchedulesTick(nowMs = Date.now()) {
    if (!this.isPluginEnabled('agent-chat')) {
      return { ok: true, skipped: true, reason: 'plugin_disabled' };
    }
    return tickLocalSchedules({
      db: this.db,
      dsh: this.dsh,
      dispatchRoomHook: this.dispatchRoomHook,
      nowMs,
    });
  }

  stop() {
    this._scheduler.stopAll();
  }

  getSchedulerSnapshot() {
    return this._scheduler.getSnapshot();
  }

  async ingestExternalAnomalies({ hours = 24, force = false } = {}) {
    if (!this.isPluginEnabled('logs')) {
      return { ok: true, skipped: true, reason: 'logs_plugin_disabled', ingestedWaf: 0, ingestedOpenlucky: 0 };
    }
    const wafEnabled = this.isPluginEnabled('waf');
    const olEnabled = this.isPluginEnabled('openlucky');
    if (!wafEnabled && !olEnabled) {
      return { ok: true, skipped: true, reason: 'source_plugins_disabled', ingestedWaf: 0, ingestedOpenlucky: 0 };
    }
    const now = Date.now();
    if (!force && this._lastIngestAt > 0 && now - this._lastIngestAt < ANOMALY_INGEST_THROTTLE_MS) {
      return { ok: true, skipped: true, ingestedWaf: 0, ingestedOpenlucky: 0 };
    }
    if (this._inflightIngest) {
      return this._inflightIngest;
    }

    const syncHours = Math.min(720, Math.max(1, Math.round(Number(hours) || 24)));

    this._inflightIngest = (async () => {
      let ingestedWaf = 0;
      let ingestedOpenlucky = 0;

      const [wafRes, olRes] = await Promise.allSettled([
        wafEnabled && this.waf && typeof this.waf.getRecentLogs === 'function'
          ? this.waf.getRecentLogs(syncHours)
          : Promise.resolve([]),
        olEnabled && this.openlucky && typeof this.openlucky.getAccessLogs === 'function'
          ? this.openlucky.getAccessLogs({ hours: syncHours, limit: 150 })
          : Promise.resolve([]),
      ]);

      if (wafRes.status === 'fulfilled' && Array.isArray(wafRes.value)) {
        for (const item of wafRes.value) {
          const saved = this.db.recordSecurityEvent({
            ...item,
            category: 'attack',
            source: 'waf',
            severity: 'danger',
            retentionTier: 'permanent',
          });
          if (saved.inserted) ingestedWaf += 1;
        }
      }

      if (olRes.status === 'fulfilled' && Array.isArray(olRes.value)) {
        for (const item of olRes.value) {
          const statusCode = Number(item.statusCode || 0);
          const upstreamTarget = item.upstream || item.target || '';
          let viaWaf = Boolean(item.viaWaf);
          if (!viaWaf && this.waf) {
            if (upstreamTarget && this.waf.isWafUpstreamTarget(upstreamTarget)) {
              viaWaf = true;
            } else if (item.host) {
              const resolved = this.waf.resolveRealUpstream(
                item.listener || 'default',
                item.host,
                upstreamTarget
              );
              if (resolved.viaWaf) viaWaf = true;
            }
          }

          if (isIgnorableAccessLogAnomaly({ ...item, viaWaf })) continue;

          const isWafAttack = statusCode === 403 && viaWaf;
          const saved = this.db.recordSecurityEvent({
            dedupeKey: item.dedupeKey,
            createdAt: item.createdAt,
            category: isWafAttack ? 'attack' : 'proxy_error',
            source: isWafAttack ? 'waf' : 'openlucky',
            severity: isWafAttack || statusCode >= 500 ? 'danger' : 'warn',
            host: item.host || '',
            listener: item.listener || 'default',
            method: item.method || 'GET',
            path: item.path || '/',
            statusCode,
            clientIp: item.clientIp || '',
            durationMs: item.durationMs || 0,
            title: isWafAttack
              ? item.title || `WAF 拦截异常请求 (HTTP 403) · ${item.host || ''}`
              : item.title || `反代请求异常 (HTTP ${statusCode || 'ERR'})`,
            detail: item.detail || item.error || '',
            retentionTier: isWafAttack ? 'permanent' : 'standard',
          });
          if (saved.inserted) ingestedOpenlucky += 1;
        }
      }

      this._lastIngestAt = Date.now();
      return { ok: true, skipped: false, ingestedWaf, ingestedOpenlucky };
    })();

    try {
      return await this._inflightIngest;
    } finally {
      this._inflightIngest = null;
    }
  }

  runMaintenanceTick(now = new Date()) {
    this.db.pruneExpiredSessions();
    if (this.isPluginEnabled('logs')) {
      this.db.pruneExpiredLogs(now.getTime());
    }
    if (!this.isPluginEnabled('vps-sub')) {
      return;
    }
    const settings = this.db.getSettings();

    // Subscription expiration & quota enforcement
    const subs = this.db.listSubscriptions();
    for (const sub of subs) {
      if (sub.status === 'active') {
        if (sub.expireAt && Date.parse(sub.expireAt) <= now.getTime()) {
          this.db.updateSubscription(sub.id, { status: 'expired' });
          this.db.addAudit({
            actor: 'scheduler',
            module: 'sub',
            action: 'auto_expire',
            target: sub.id,
            detail: `Subscription "${sub.name}" expired`,
            status: 'ok',
          });
          continue;
        }
        const used = (sub.uploadBytes || 0) + (sub.downloadBytes || 0);
        if (settings.autoCircuitBreak && sub.quotaBytes > 0 && used >= sub.quotaBytes) {
          this.db.updateSubscription(sub.id, { status: 'exhausted' });
          this.db.addAudit({
            actor: 'scheduler',
            module: 'sub',
            action: 'auto_circuit_break',
            target: sub.id,
            detail: `Subscription "${sub.name}" exceeded quota and was paused`,
            status: 'ok',
          });
        }
      }
    }

    // Monthly VPS node traffic reset by resetDay (idempotent per YYYY-MM)
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const currentDay = now.getDate();
    const nodes = this.db.listNodesWithSecrets();
    for (const node of nodes) {
      const resetDay = Math.min(28, Math.max(1, Number(node.resetDay || 1)));
      if (currentDay >= resetDay && node.lastResetMonth !== currentMonth) {
        if ((node.uploadBytes || 0) > 0 || (node.downloadBytes || 0) > 0) {
          this.db.updateNode(node.id, {
            uploadBytes: 0,
            downloadBytes: 0,
            lastResetMonth: currentMonth,
          });
          this.db.addAudit({
            actor: 'scheduler',
            module: 'vps',
            action: 'monthly_traffic_reset',
            target: node.id,
            detail: `Reset monthly traffic for "${node.name}" (resetDay=${resetDay}, month=${currentMonth})`,
            status: 'ok',
          });
        } else {
          this.db.updateNode(node.id, { lastResetMonth: currentMonth });
        }
      }
    }
  }

  async runProbeTick() {
    if (!this.isPluginEnabled('vps-sub')) return;
    const nodes = this.db.listNodes().filter((n) => n.enabled);
    await Promise.all(
      nodes.map(async (node) => {
        const host = node.domain || node.publicIp;
        if (!host) return;
        const result = await probeNodeTcp(host, node.port, 3500);
        this.db.updateNode(node.id, {
          status: result.reachable ? 'online' : 'offline',
          latencyMs: result.reachable ? result.latencyMs : 0,
          lastProbedAt: new Date().toISOString(),
        });
        if (!result.reachable) {
          this.db.recordSecurityEvent({
            category: 'vps_offline',
            source: 'vps',
            severity: 'danger',
            host: host || node.name,
            listener: node.network || 'tcp',
            method: 'PROBE',
            path: `${node.protocol || 'tcp'}://${host}:${node.port}`,
            statusCode: 0,
            clientIp: node.publicIp || '',
            durationMs: result.latencyMs || 0,
            title: `定时探针检测到 VPS 节点离线: ${node.name}`,
            detail: `后台巡检探测 ${host}:${node.port} 失败 (${result.error || 'timeout'})`,
            retentionTier: 'standard',
          });
        }
      })
    );
  }

  async runCertAutoRenewTick() {
    if (!this.openlucky || !this.isPluginEnabled('openlucky')) return null;
    const settings = this.db.getSettings();
    if (settings.certAutoRenewEnabled !== true) {
      return { ok: true, skipped: true, reason: 'policy_disabled', renewed: [], failed: [] };
    }

    const beforeDays = Number(settings.certRenewBeforeDays ?? 15);
    const result = await this.openlucky.runAutoRenewCheck({ beforeDays, force: false });
    if (result.renewed.length > 0 || result.failed.length > 0) {
      const renewedNames = result.renewed.map((c) => c.id).join(', ');
      const failedNames = result.failed.map((c) => `${c.id}(${c.error})`).join(', ');
      this.db.addAudit({
        actor: 'scheduler',
        module: 'openlucky',
        action: 'cert_auto_renew',
        target: renewedNames || failedNames || 'certificates',
        detail: `Scheduled patrol (beforeDays=${result.beforeDays}): renewed=${result.renewed.length}${renewedNames ? ` [${renewedNames}]` : ''}, failed=${result.failed.length}${failedNames ? ` [${failedNames}]` : ''}`,
        status: result.failed.length > 0 && result.renewed.length === 0 ? 'error' : 'ok',
      });
      for (const failItem of result.failed) {
        this.db.recordSecurityEvent({
          category: 'cert',
          source: 'scheduler',
          severity: 'danger',
          host: failItem.name || failItem.id || 'certificate',
          method: 'RENEW',
          path: `/certificates/${failItem.id || ''}`,
          statusCode: 0,
          title: `SSL 证书自动续签失败: ${failItem.name || failItem.id}`,
          detail: `剩余 ${failItem.daysLeft ?? '?'} 天，续签报错: ${failItem.error || 'unknown error'}`,
          retentionTier: 'standard',
        });
      }
    }
    return result;
  }
}
