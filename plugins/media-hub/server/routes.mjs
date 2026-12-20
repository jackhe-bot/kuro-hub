/**
 * Media Hub (影音中枢) — HTTP REST API Route Handler (`/api/media-hub/*`).
 *
 * Security Invariants:
 *   - All routes require an authenticated Kuro Hub session (`ctx.user || ctx.auth`).
 *   - `GET /api/media-hub/overview` and `POST /api/media-hub/vault-secret` NEVER return plaintext secrets.
 *   - `PUT /api/media-hub/config` strictly whitelists non-sensitive fields and validates URLs via `normalizeBaseUrl`.
 *   - `POST /api/media-hub/vault-secret` strictly whitelists only the 6 Media Hub Vault keys.
 */

import { readJsonBody, safeDecodeURIComponent, sendError, sendJson } from '../../../server/http-utils.mjs';
import {
  createChatSession,
  deleteChatSession,
  ensureMediaHubSchema,
  getChatSession,
  listActiveWatchTasks,
  listChatMessages,
  listChatSessions,
  recordEndpointFailure,
  recordEndpointSuccess,
  updateChatSession,
} from './store.mjs';
import {
  executeConfirmedMediaAction,
  runMediaChatTurn,
} from './chat-engine.mjs';
import { handlePosterProxyRequest } from './poster-proxy.mjs';
import {
  bytesPerSecToMbps,
  createDefaultMediaDeps,
  formatBytes,
  formatSpeed,
  getPluginDbSafe,
  getVaultBindingStatus,
  makeHttpError,
  MEDIA_HUB_DEFAULT_CONFIG,
  normalizeEndpointId,
  readMediaHubConfig,
  resolveAllMediaSecrets,
  resolveMediaSecret,
  runEndpointsHealth,
  runInventoryCheck,
  VAULT_SECRET_KEY_SET,
  VAULT_SECRET_META,
  WEB_SEARCH_PROVIDERS,
} from './mcp-tools.mjs';

const ROUTE_PREFIX = '/api/media-hub';
const ALLOWED_URL_CONFIG_KEYS = new Set([
  'mpUrl',
  'qbUrl',
  'embyUrl',
  'openlistUrl',
  'searxngUrl',
  'webSearchCustomUrl',
]);
const ALLOWED_CONFIG_KEYS = new Set(Object.keys(MEDIA_HUB_DEFAULT_CONFIG));
const ALLOWED_QB_CONTROL_ACTIONS = new Set(['pause', 'resume', 'delete', 'toggle_alt_speed']);
const OVERVIEW_SOURCE_TIMEOUT_MS = 3500;

function extractList(res, keys = ['items', 'results', 'data', 'list', 'torrents', 'subscriptions']) {
  if (Array.isArray(res)) return res;
  if (!res || typeof res !== 'object') return [];
  for (const k of keys) {
    if (Array.isArray(res[k])) return res[k];
  }
  return [];
}

function scrubError(err, secrets, deps) {
  let msg = String(err?.message || err || '请求失败');
  try {
    if (typeof deps.redactSecretText === 'function') {
      msg = deps.redactSecretText(msg);
    }
  } catch {
    // fallback scrub below
  }
  for (const s of secrets) {
    if (s && s.length >= 4 && msg.includes(s)) {
      msg = msg.replaceAll(s, '[REDACTED]');
    }
  }
  return msg.slice(0, 260);
}

function withQuickTimeout(fn, timeoutMs = OVERVIEW_SOURCE_TIMEOUT_MS) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`请求超时 (${timeoutMs}ms)`);
      err.code = 'ENDPOINT_TIMEOUT';
      reject(err);
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([
    Promise.resolve().then(() => fn()),
    timeoutPromise,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function resolveVaultStore(ctx, pluginCtx) {
  return pluginCtx?.vault || ctx?.vault || pluginCtx?.hostServices?.vault || null;
}

async function persistMediaHubConfig(ctx, pluginCtx, nextConfig) {
  if (ctx?.pluginHost && typeof ctx.pluginHost.updatePluginConfig === 'function') {
    await ctx.pluginHost.updatePluginConfig('media-hub', { config: nextConfig });
    return;
  }
  if (typeof pluginCtx?.setConfig === 'function') {
    await pluginCtx.setConfig(nextConfig);
    return;
  }
  if (typeof pluginCtx?.storage?.setKv === 'function') {
    pluginCtx.storage.setKv('plugin_config', nextConfig);
    return;
  }
  if (pluginCtx && typeof pluginCtx === 'object') {
    pluginCtx.config = { ...(pluginCtx.config || {}), ...nextConfig };
  }
}

function summarizeQbTorrents(torrents = [], transferInfo = null) {
  let downloadingCount = 0;
  let seedingCount = 0;
  let stalledCount = 0;
  let pausedCount = 0;
  let errorCount = 0;
  let totalDlSpeed = 0;
  let totalUpSpeed = 0;

  for (const t of torrents) {
    const st = String(t?.state || '').toLowerCase();
    const dl = Number(t?.dlspeed || 0);
    const up = Number(t?.upspeed || 0);
    if (Number.isFinite(dl) && dl > 0) totalDlSpeed += dl;
    if (Number.isFinite(up) && up > 0) totalUpSpeed += up;

    if (st === 'error' || st === 'missingfiles') {
      errorCount += 1;
    } else if (st === 'stalleddl') {
      stalledCount += 1;
      downloadingCount += 1;
    } else if (st.includes('paused') || st.includes('stopped')) {
      pausedCount += 1;
    } else if (st.includes('dl') || st === 'metadl' || st === 'allocating' || st === 'checkingdl') {
      downloadingCount += 1;
    } else if (st.includes('up')) {
      seedingCount += 1;
    }
  }

  const dlSpeed = Number(transferInfo?.dlSpeed ?? transferInfo?.dl_info_speed ?? totalDlSpeed) || 0;
  const upSpeed = Number(transferInfo?.upSpeed ?? transferInfo?.up_info_speed ?? totalUpSpeed) || 0;
  const altSpeedEnabled = Boolean(
    transferInfo?.altSpeedEnabled ??
      transferInfo?.raw?.use_alt_speed_limits ??
      (Number(transferInfo?.dlLimit) > 0 && Number(transferInfo?.dlLimit) < 10_000_000)
  );
  const freeDiskBytes = Number(transferInfo?.raw?.free_space_on_disk ?? 0);
  const freeDiskGb = freeDiskBytes > 0 ? Number((freeDiskBytes / (1024 ** 3)).toFixed(1)) : 0;

  return {
    totalCount: torrents.length,
    activeCount: downloadingCount,
    downloadingCount,
    seedingCount,
    stalledCount,
    pausedCount,
    errorCount,
    dlSpeed,
    upSpeed,
    dlSpeedMbps: bytesPerSecToMbps(dlSpeed),
    upSpeedMbps: bytesPerSecToMbps(upSpeed),
    dlSpeedLabel: formatSpeed(dlSpeed),
    upSpeedLabel: formatSpeed(upSpeed),
    freeDiskGb,
    altSpeedEnabled,
  };
}

function flattenInventoryItems(result) {
  const items = [];
  const matches = result?.matches || {};
  for (const it of matches.emby || []) {
    items.push({
      id: it.id,
      title: it.title || it.name,
      mediaType: it.mediaType || '',
      year: it.year || '',
      tmdbId: it.tmdbId || '',
      source: 'emby',
      bestQuality: Array.isArray(it.specs) && it.specs[0] ? it.specs[0] : '',
      specs: it.specs || [],
      sizeGb: it.sizeGb || 0,
      posterUrl: it.posterUrl || '',
    });
  }
  for (const s of matches.mpSubscriptions || []) {
    items.push({
      id: `mp_sub_${s.id}`,
      title: s.name,
      year: s.year || '',
      tmdbId: s.tmdbId || '',
      source: 'mp',
      statusLabel: `已订阅 (${s.state || 'active'})`,
      specs: s.season !== null && s.season !== undefined ? [`S${s.season}`] : [],
    });
  }
  for (const t of matches.qbQueue || []) {
    items.push({
      id: `qb_${t.hash}`,
      title: t.name,
      source: 'qb',
      statusLabel: `${t.state || 'downloading'} · ${t.progressPct}%`,
      specs: [t.dlspeed],
    });
  }
  for (const f of matches.openlist || []) {
    items.push({
      id: `ol_${f.path || f.name}`,
      title: f.name,
      path: f.path || '',
      source: 'openlist',
      sizeGb: f.sizeGb || 0,
      specs: f.specs || [],
    });
  }
  return items;
}

export async function handleMediaHubRoutes(ctx, explicitPluginCtx = null, rawDeps = {}) {
  const { req, res, pathname, url } = ctx || {};
  const pluginCtx = explicitPluginCtx || ctx?.pluginCtx || {};
  if (!pathname || (pathname !== ROUTE_PREFIX && !pathname.startsWith(`${ROUTE_PREFIX}/`))) {
    return false;
  }

  if (!ctx?.user && !ctx?.auth) {
    sendError(res, 401, 'Authentication required');
    return true;
  }

  const deps = createDefaultMediaDeps(rawDeps);
  const db = getPluginDbSafe(pluginCtx);
  if (db) {
    try {
      ensureMediaHubSchema(db);
    } catch {
      // handled per-route if needed
    }
  }

  const method = String(req?.method || 'GET').toUpperCase();
  const subPath = pathname.slice(ROUTE_PREFIX.length) || '/';
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const secretList = Object.values(secrets).filter(Boolean);
  const baseDir = String(pluginCtx?.storage?.baseDir || '').trim();

  try {
    // -------------------------------------------------------------------------
    // 1. GET /api/media-hub/poster — Signed local-cached poster image proxy
    // -------------------------------------------------------------------------
    if (subPath === '/poster') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      const handler = deps.handlePosterProxyRequest || handlePosterProxyRequest;
      await handler({
        req,
        res,
        url,
        pluginCtx,
        config: {
          ...cfg,
          moviepilotUrl: cfg.mpUrl,
          embyApiKey: secrets.media_emby_api_key,
          moviepilotApiKey: secrets.media_mp_token,
        },
        resolveSecret: (ref) => resolveMediaSecret(pluginCtx, ref),
        fetchImpl: deps.fetchImpl,
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 2. GET /api/media-hub/badge — Active downloads + error/stalled count
    // -------------------------------------------------------------------------
    if (subPath === '/badge') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      let activeDownloads = 0;
      let stalledCount = 0;
      let errorCount = 0;

      if (db) {
        try {
          const tasks = listActiveWatchTasks(db) || [];
          for (const t of tasks) {
            const st = String(t?.currentState || '').toLowerCase();
            if (st === 'error') errorCount += 1;
            else if (st === 'stalled') stalledCount += 1;
            else if (st === 'downloading' || st === 'queued') activeDownloads += 1;
          }
        } catch {
          // ignore
        }
      }

      const cfg = readMediaHubConfig(pluginCtx);
      if (cfg.qbUrl && secrets.media_qb_password) {
        try {
          const qb = deps.createQbClient({
            baseUrl: cfg.qbUrl,
            username: cfg.qbUsername || 'admin',
            password: secrets.media_qb_password,
            fetchImpl: deps.fetchImpl,
          });
          const raw = await withQuickTimeout(() => qb.listTorrents({ filter: 'all', limit: 100 }), 2000);
          if (raw?.ok !== false) {
            const stats = summarizeQbTorrents(extractList(raw));
            activeDownloads = Math.max(activeDownloads, stats.downloadingCount);
            stalledCount = Math.max(stalledCount, stats.stalledCount);
            errorCount = Math.max(errorCount, stats.errorCount);
          }
        } catch {
          // fallback cleanly to DB watch task counts
        }
      }

      const issueCount = stalledCount + errorCount;
      const count = activeDownloads + issueCount;
      sendJson(res, 200, {
        ok: true,
        count,
        activeDownloads,
        stalledCount,
        errorCount,
        issueCount,
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 3. GET /api/media-hub/overview — Config/Vault status, health, qB/MP/Emby snapshot
    // -------------------------------------------------------------------------
    if (subPath === '/overview') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const sp = url?.searchParams || new URLSearchParams();
      const probeLive = sp.get('probe') === '1' || sp.get('probe') === 'true';
      const cfg = readMediaHubConfig(pluginCtx);
      const { bindings: vaultBindings, list: vaultBindingList } = getVaultBindingStatus(pluginCtx);
      const configuredAny = Boolean(
        cfg.mpUrl || cfg.qbUrl || cfg.embyUrl || cfg.openlistUrl || vaultBindings.tmdb_api
      );

      const [healthRes, qbRes, mpSubsRes, embyRes] = await Promise.allSettled([
        runEndpointsHealth(pluginCtx, { probeLive }, deps),
        cfg.qbUrl && secrets.media_qb_password
          ? withQuickTimeout(async () => {
              const qb = deps.createQbClient({
                baseUrl: cfg.qbUrl,
                username: cfg.qbUsername || 'admin',
                password: secrets.media_qb_password,
                fetchImpl: deps.fetchImpl,
              });
              const [torrentsRaw, transferRaw] = await Promise.allSettled([
                qb.listTorrents({ filter: 'all', limit: 100 }),
                qb.getTransferInfo(),
              ]);
              const torrents =
                torrentsRaw.status === 'fulfilled' && torrentsRaw.value?.ok !== false
                  ? extractList(torrentsRaw.value)
                  : [];
              const transferInfo =
                transferRaw.status === 'fulfilled' && transferRaw.value?.ok !== false
                  ? transferRaw.value
                  : null;
              return { torrents, transferInfo };
            })
          : Promise.resolve(null),
        cfg.mpUrl && secrets.media_mp_token
          ? withQuickTimeout(() =>
              deps.listMpSubscriptions({
                baseUrl: cfg.mpUrl,
                tokenOrCreds: secrets.media_mp_token,
                fetchImpl: deps.fetchImpl,
              })
            )
          : Promise.resolve(null),
        cfg.embyUrl && secrets.media_emby_api_key
          ? withQuickTimeout(() =>
              deps.listEmbyRecent({
                baseUrl: cfg.embyUrl,
                apiKey: secrets.media_emby_api_key,
                limit: 12,
                baseDir,
                fetchImpl: deps.fetchImpl,
              })
            )
          : Promise.resolve(null),
      ]);

      const endpoints = healthRes.status === 'fulfilled' ? healthRes.value.endpoints : [];

      let qbSummary = {
        configured: Boolean(cfg.qbUrl && secrets.media_qb_password),
        online: false,
        ...summarizeQbTorrents([]),
      };
      if (qbRes.status === 'fulfilled' && qbRes.value) {
        qbSummary = {
          configured: true,
          online: true,
          ...summarizeQbTorrents(qbRes.value.torrents, qbRes.value.transferInfo),
        };
      } else if (qbRes.status === 'rejected') {
        qbSummary.error = scrubError(qbRes.reason, secretList, deps);
      }

      const subscriptions =
        mpSubsRes.status === 'fulfilled' && mpSubsRes.value && mpSubsRes.value.ok !== false
          ? extractList(mpSubsRes.value).slice(0, 40)
          : [];

      const recentLibrary =
        embyRes.status === 'fulfilled' && embyRes.value && embyRes.value.ok !== false
          ? extractList(embyRes.value).slice(0, 12)
          : [];

      const watchTasks = db ? listActiveWatchTasks(db) || [] : [];

      sendJson(res, 200, {
        ok: true,
        configuredAny,
        config: cfg,
        vaultBindings,
        vaultBindingList,
        endpoints,
        health: endpoints,
        qbSummary,
        subscriptions,
        mpSubscriptions: subscriptions,
        recentLibrary,
        embyRecent: recentLibrary,
        watchTasks,
        fetchedAt: new Date().toISOString(),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 4. GET /api/media-hub/inventory — On-demand full-house inventory search
    // -------------------------------------------------------------------------
    if (subPath === '/inventory') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const sp = url?.searchParams || new URLSearchParams();
      const q = String(sp.get('q') || sp.get('query') || '').trim();
      const tmdbId = String(sp.get('tmdbId') || '').trim();
      const includeOpenList = sp.get('includeOpenList') !== '0' && sp.get('includeOpenList') !== 'false';
      const bypassCache = sp.get('bypassCache') === '1' || sp.get('bypassCache') === 'true';

      const result = await runInventoryCheck(
        pluginCtx,
        { query: q, tmdbId, includeOpenList, bypassCache },
        deps
      );
      sendJson(res, 200, {
        ...result,
        items: flattenInventoryItems(result),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 5. GET /api/media-hub/qb/queue — Live qBittorrent queue & transfer stats
    // -------------------------------------------------------------------------
    if (subPath === '/qb/queue') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      if (!cfg.qbUrl || !secrets.media_qb_password) {
        sendJson(res, 200, {
          ok: true,
          configured: false,
          summary: summarizeQbTorrents([]),
          items: [],
          torrents: [],
          mpUrl: cfg.mpUrl,
          qbUrl: cfg.qbUrl,
        });
        return true;
      }

      const sp = url?.searchParams || new URLSearchParams();
      const filter = String(sp.get('filter') || 'all').trim().toLowerCase();
      const limit = Math.min(200, Math.max(1, Number(sp.get('limit') || 60)));

      const qb = deps.createQbClient({
        baseUrl: cfg.qbUrl,
        username: cfg.qbUsername || 'admin',
        password: secrets.media_qb_password,
        fetchImpl: deps.fetchImpl,
      });

      const started = Date.now();
      try {
        const [torrentsRaw, transferRaw] = await Promise.allSettled([
          qb.listTorrents({ filter: 'all', limit: 200 }),
          qb.getTransferInfo(),
        ]);
        if (torrentsRaw.status === 'rejected') {
          throw torrentsRaw.reason;
        }
        if (torrentsRaw.value?.ok === false) {
          throw makeHttpError(torrentsRaw.value.status || 502, torrentsRaw.value.error || '读取 qB 队列失败');
        }

        const all = extractList(torrentsRaw.value);
        const transferInfo =
          transferRaw.status === 'fulfilled' && transferRaw.value?.ok !== false
            ? transferRaw.value
            : null;
        const summary = summarizeQbTorrents(all, transferInfo);

        const filtered = all.filter((t) => {
          const st = String(t?.state || '').toLowerCase();
          if (filter === 'all' || !filter) return true;
          if (filter === 'downloading' || filter === 'active') {
            return st.includes('dl') && !st.includes('paused') && !st.includes('stopped');
          }
          if (filter === 'seeding') return st.includes('up');
          if (filter === 'stalled') return st === 'stalleddl';
          if (filter === 'paused') return st.includes('paused') || st.includes('stopped');
          if (filter === 'error') return st === 'error' || st === 'missingfiles';
          return true;
        });

        const items = filtered.slice(0, limit).map((t) => {
          const fullHash = String(t.hash || '');
          const sizeBytes = Number(t.size || 0);
          return {
            hash: fullHash,
            fullHash,
            hash8: fullHash.slice(0, 8),
            name: String(t.name || '').slice(0, 160),
            state: String(t.state || ''),
            progress: Math.min(1, Math.max(0, Number(t.progress) || 0)),
            progressPct: Math.round(Math.min(1, Math.max(0, Number(t.progress) || 0)) * 100),
            size: sizeBytes,
            sizeGb: sizeBytes > 0 ? Number((sizeBytes / (1024 ** 3)).toFixed(2)) : 0,
            sizeLabel: formatBytes(sizeBytes),
            dlspeed: Number(t.dlspeed || 0),
            dlSpeedMbps: bytesPerSecToMbps(t.dlspeed || 0),
            dlspeedLabel: formatSpeed(t.dlspeed || 0),
            upspeed: Number(t.upspeed || 0),
            upSpeedMbps: bytesPerSecToMbps(t.upspeed || 0),
            upspeedLabel: formatSpeed(t.upspeed || 0),
            eta: Number(t.eta ?? -1),
            ratio: Number(t.ratio || 0),
            category: String(t.category || ''),
            tags: String(t.tags || ''),
            stalled: Boolean(t.stalled),
            addedOn: Number(t.addedOn ?? t.added_on ?? 0),
          };
        });

        if (db) {
          try {
            recordEndpointSuccess(db, 'qbittorrent', { latencyMs: Date.now() - started });
          } catch {
            // ignore
          }
        }

        sendJson(res, 200, {
          ok: true,
          configured: true,
          filter,
          summary,
          items,
          torrents: items,
          mpUrl: cfg.mpUrl,
          qbUrl: cfg.qbUrl,
        });
        return true;
      } catch (err) {
        if (db) {
          try {
            recordEndpointFailure(db, 'qbittorrent', {
              error: scrubError(err, secretList, deps),
              latencyMs: Date.now() - started,
            });
          } catch {
            // ignore
          }
        }
        throw makeHttpError(err?.statusCode || 502, `获取 qBittorrent 队列失败: ${scrubError(err, secretList, deps)}`);
      }
    }

    // -------------------------------------------------------------------------
    // 6. POST /api/media-hub/qb/control — pause / resume / delete / toggle_alt_speed
    // -------------------------------------------------------------------------
    if (subPath === '/qb/control') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').trim().toLowerCase();
      if (!ALLOWED_QB_CONTROL_ACTIONS.has(action)) {
        sendError(res, 400, `无效的 action: ${action}（允许：pause / resume / delete / toggle_alt_speed）`);
        return true;
      }

      const cfg = readMediaHubConfig(pluginCtx);
      if (!cfg.qbUrl || !secrets.media_qb_password) {
        sendError(res, 400, 'qBittorrent 尚未配置完整');
        return true;
      }

      const qb = deps.createQbClient({
        baseUrl: cfg.qbUrl,
        username: cfg.qbUsername || 'admin',
        password: secrets.media_qb_password,
        fetchImpl: deps.fetchImpl,
      });

      if (action === 'toggle_alt_speed') {
        const r = await qb.toggleAltSpeed();
        if (r && r.ok === false) {
          throw makeHttpError(r.status || 502, scrubError(r.error || '切换限速失败', secretList, deps));
        }
        sendJson(res, 200, { ok: true, action, altSpeedEnabled: r?.altSpeedEnabled });
        return true;
      }

      const rawHashes = Array.isArray(body.hashes)
        ? body.hashes
        : body.hash
          ? [body.hash]
          : [];
      const hashes = [...new Set(rawHashes.map((h) => String(h || '').trim()).filter(Boolean))];
      if (hashes.length === 0) {
        sendError(res, 400, `${action} 操作必须提供至少一个种子 hash`);
        return true;
      }

      let r;
      if (action === 'pause') {
        r = await qb.pauseTorrents(hashes);
      } else if (action === 'resume') {
        r = await qb.resumeTorrents(hashes);
      } else if (action === 'delete') {
        r = await qb.deleteTorrents(hashes, Boolean(body.deleteFiles));
      }
      if (r && r.ok === false) {
        throw makeHttpError(r.status || 502, scrubError(r.error || '队列控制失败', secretList, deps));
      }

      sendJson(res, 200, {
        ok: true,
        action,
        count: hashes.length,
        hashes,
        ...(action === 'delete' ? { deleteFiles: Boolean(body.deleteFiles) } : {}),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 7. POST /api/media-hub/mp/subscribe/delete — Cancel MP subscription
    // -------------------------------------------------------------------------
    if (subPath === '/mp/subscribe/delete') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const subscribeId = String(body.subscribeId ?? body.subscriptionId ?? body.id ?? '').trim();
      if (!subscribeId) {
        sendError(res, 400, '缺少 subscriptionId / id 参数');
        return true;
      }
      const cfg = readMediaHubConfig(pluginCtx);
      if (!cfg.mpUrl || !secrets.media_mp_token) {
        sendError(res, 400, 'MoviePilot 尚未配置完整');
        return true;
      }

      const delRes = await deps.deleteMpSubscription({
        baseUrl: cfg.mpUrl,
        tokenOrCreds: secrets.media_mp_token,
        subscribeId,
        fetchImpl: deps.fetchImpl,
      });
      if (delRes && delRes.ok === false) {
        throw makeHttpError(delRes.status || 502, scrubError(delRes.error || '取消订阅失败', secretList, deps));
      }

      sendJson(res, 200, { ok: true, deleted: true, subscriptionId: subscribeId });
      return true;
    }

    // -------------------------------------------------------------------------
    // 8. PUT /api/media-hub/config — Update non-sensitive plugin config
    // -------------------------------------------------------------------------
    if (subPath === '/config') {
      if (method !== 'PUT') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const current = readMediaHubConfig(pluginCtx);
      const nextConfig = { ...current };

      for (const [k, v] of Object.entries(body || {})) {
        if (!ALLOWED_CONFIG_KEYS.has(k)) continue;
        const valStr = String(v ?? '').trim();
        if (ALLOWED_URL_CONFIG_KEYS.has(k)) {
          if (!valStr) {
            nextConfig[k] = '';
          } else {
            const norm = deps.normalizeBaseUrl(valStr);
            if (!norm) {
              sendError(res, 400, `配置项 ${k} 的 URL 无效（必须为合法 http:// 或 https:// 地址）`);
              return true;
            }
            nextConfig[k] = norm;
          }
        } else if (k === 'webSearchProvider') {
          const prov = valStr.toLowerCase() || 'auto';
          if (!WEB_SEARCH_PROVIDERS.includes(prov)) {
            sendError(
              res,
              400,
              `无效的 webSearchProvider: ${prov}（允许：${WEB_SEARCH_PROVIDERS.join(', ')}）`
            );
            return true;
          }
          nextConfig.webSearchProvider = prov;
        } else if (k === 'qbUsername') {
          nextConfig.qbUsername = valStr || 'admin';
        }
      }

      await persistMediaHubConfig(ctx, pluginCtx, nextConfig);
      sendJson(res, 200, { ok: true, config: nextConfig });
      return true;
    }

    // -------------------------------------------------------------------------
    // 9. POST /api/media-hub/config/test — Live probe single or all 6 endpoints
    // -------------------------------------------------------------------------
    if (subPath === '/config/test') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const rawEp = String(body?.endpointId || body?.endpoint || '').trim().toLowerCase();
      let endpoints;
      if (rawEp && rawEp !== 'all') {
        const canonical = normalizeEndpointId(rawEp);
        if (!canonical) {
          sendError(res, 400, `未知的端点标识: ${rawEp}`);
          return true;
        }
        endpoints = [canonical];
      }
      const result = await runEndpointsHealth(
        pluginCtx,
        { probeLive: true, endpoints },
        deps
      );
      sendJson(res, 200, {
        ...result,
        ...(endpoints && endpoints.length === 1 ? { endpoint: result.endpoints[0] || null } : {}),
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 10. POST /api/media-hub/vault-secret — Strictly whitelisted 6-key Vault write
    // -------------------------------------------------------------------------
    if (subPath === '/vault-secret') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const key = String(body?.secretKey || body?.key || '').trim().replace(/^vault:\/\//i, '');
      if (!VAULT_SECRET_KEY_SET.has(key)) {
        sendError(
          res,
          400,
          `不允许写入未在白名单内的 Vault 键名：${key || '(空)'}（仅允许：${[...VAULT_SECRET_KEY_SET].join(', ')}）`
        );
        return true;
      }

      const vaultStore = resolveVaultStore(ctx, pluginCtx);
      if (!vaultStore) {
        sendError(res, 503, '宿主密钥库（Vault）服务当前不可用');
        return true;
      }

      const meta = VAULT_SECRET_META[key];
      const clear = Boolean(body?.clear);
      const plaintext = typeof body?.value === 'string' ? body.value.trim() : '';

      if (clear) {
        if (typeof vaultStore.deleteSystemSecret === 'function') {
          vaultStore.deleteSystemSecret(key);
        } else if (typeof vaultStore.deleteSecret === 'function') {
          vaultStore.deleteSecret(key);
        } else {
          sendError(res, 501, '当前密钥库不支持删除密钥');
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          key,
          vaultRef: `vault://${key}`,
          bound: false,
          cleared: true,
        });
        return true;
      }

      if (!plaintext) {
        sendError(res, 400, '密钥值不能为空（若需清除请传入 clear: true）');
        return true;
      }

      if (typeof vaultStore.storeSystemSecret === 'function') {
        vaultStore.storeSystemSecret(key, plaintext, {
          label: body?.label || meta.label,
          category: meta.category,
          description: meta.description,
          source: 'plugin_media_hub',
        });
      } else if (typeof vaultStore.upsertSecret === 'function') {
        vaultStore.upsertSecret({
          keyName: key,
          value: plaintext,
          label: body?.label || meta.label,
          category: meta.category,
          description: meta.description,
          source: 'plugin_media_hub',
        });
      } else {
        sendError(res, 501, '当前密钥库不支持写入密钥');
        return true;
      }

      // NEVER echo plaintext back!
      sendJson(res, 200, {
        ok: true,
        key,
        vaultRef: `vault://${key}`,
        bound: true,
      });
      return true;
    }

    // -------------------------------------------------------------------------
    // 11. GET / POST /api/media-hub/chat/sessions — List / Create chat sessions
    // -------------------------------------------------------------------------
    if (subPath === '/chat/sessions') {
      if (!db) {
        sendError(res, 503, '影音中枢数据库当前不可用');
        return true;
      }
      if (method === 'GET') {
        let sessions = listChatSessions(db) || [];
        if (sessions.length === 0) {
          const created = createChatSession(db, { title: '默认影音会话' });
          sessions = created ? [created] : listChatSessions(db) || [];
        }
        sendJson(res, 200, { ok: true, sessions });
        return true;
      }
      if (method === 'POST') {
        let body = {};
        try {
          body = (await readJsonBody(req)) || {};
        } catch {
          body = {};
        }
        const title = String(body?.title || '').trim().slice(0, 80) || '新影音会话';
        const session = createChatSession(db, { title });
        sendJson(res, 201, { ok: true, session });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // 12. GET /api/media-hub/chat/sessions/:id/messages — Fetch session messages
    // -------------------------------------------------------------------------
    const sessionMessagesMatch = subPath.match(/^\/chat\/sessions\/([^/]+)\/messages$/);
    if (sessionMessagesMatch) {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      if (!db) {
        sendError(res, 503, '影音中枢数据库当前不可用');
        return true;
      }
      const sessionId = safeDecodeURIComponent(sessionMessagesMatch[1]).trim();
      const session = getChatSession(db, sessionId);
      if (!session) {
        sendError(res, 404, `会话不存在: ${sessionId}`);
        return true;
      }
      const rawMessages = listChatMessages(db, sessionId) || [];
      const messages = rawMessages.map((m) => {
        const blocks = Array.isArray(m?.blocks)
          ? m.blocks
          : Array.isArray(m?.uiBlocks)
            ? m.uiBlocks
            : [];
        return {
          ...m,
          blocks,
          uiBlocks: blocks,
          toolTrace: Array.isArray(m?.toolTrace) ? m.toolTrace : [],
          pendingConfirm: m?.pendingConfirm ?? null,
        };
      });
      sendJson(res, 200, { ok: true, session, messages });
      return true;
    }

    // -------------------------------------------------------------------------
    // 13. DELETE / PATCH /api/media-hub/chat/sessions/:id — Delete / Rename session
    // -------------------------------------------------------------------------
    const sessionItemMatch = subPath.match(/^\/chat\/sessions\/([^/]+)$/);
    if (sessionItemMatch) {
      if (!db) {
        sendError(res, 503, '影音中枢数据库当前不可用');
        return true;
      }
      const sessionId = safeDecodeURIComponent(sessionItemMatch[1]).trim();
      if (method === 'DELETE') {
        const existing = getChatSession(db, sessionId);
        if (!existing) {
          sendError(res, 404, `会话不存在: ${sessionId}`);
          return true;
        }
        const deleted = deleteChatSession(db, sessionId);
        sendJson(res, 200, { ok: true, deleted: Boolean(deleted), id: sessionId });
        return true;
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const title = String(body?.title || '').trim().slice(0, 80);
        if (!title) {
          sendError(res, 400, '会话标题不能为空');
          return true;
        }
        const updated = updateChatSession(db, sessionId, { title });
        if (!updated) {
          sendError(res, 404, `会话不存在: ${sessionId}`);
          return true;
        }
        sendJson(res, 200, { ok: true, session: updated });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -------------------------------------------------------------------------
    // 14. POST /api/media-hub/chat/send — SSE / Sync dedicated media AI chat turn
    // -------------------------------------------------------------------------
    if (subPath === '/chat/send') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const message = String(body?.message || body?.content || '').trim();
      if (!message) {
        sendError(res, 400, '消息内容不能为空');
        return true;
      }
      const sessionId = String(body?.sessionId || '').trim();
      const acceptHeader = String(req?.headers?.accept || '').toLowerCase();
      const wantsSse =
        body?.stream === false
          ? false
          : acceptHeader.includes('text/event-stream') || body?.stream !== false;

      if (!wantsSse) {
        const turnResult = await runMediaChatTurn({
          sessionId,
          message,
          pluginCtx,
          ctx,
          deps,
          stream: false,
        });
        sendJson(res, 200, {
          ok: true,
          session: turnResult.session,
          userMessage: turnResult.userMessage,
          assistantMessage: turnResult.assistantMessage,
        });
        return true;
      }

      // Standard SSE streaming response
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const writeSse = (eventName, payload) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
        } catch {
          // client disconnected
        }
      };

      const ac = new AbortController();
      const onClose = () => {
        if (res.writableEnded) return;
        try {
          ac.abort();
        } catch {
          // ignore
        }
      };
      res?.on?.('close', onClose);

      try {
        await runMediaChatTurn({
          sessionId,
          message,
          pluginCtx,
          ctx,
          deps,
          stream: true,
          signal: ac.signal,
          onEvent: (eventName, payload) => writeSse(eventName, payload),
        });
      } catch (err) {
        if (!ac.signal.aborted) {
          writeSse('error', {
            ok: false,
            error: scrubError(err, secretList, deps),
            ...(err?.code ? { code: err.code } : {}),
          });
        }
      } finally {
        res?.off?.('close', onClose);
        if (!res.writableEnded) {
          res.end();
        }
      }
      return true;
    }

    // -------------------------------------------------------------------------
    // 15. POST /api/media-hub/chat/confirm — Approve / Reject pending write action
    // -------------------------------------------------------------------------
    if (subPath === '/chat/confirm') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const sessionId = String(body?.sessionId || '').trim();
      const messageId = String(body?.messageId || '').trim();
      const decision = String(body?.decision || 'approve').trim().toLowerCase();

      const confirmRes = await executeConfirmedMediaAction({
        sessionId,
        messageId,
        decision,
        pluginCtx,
        deps,
      });

      sendJson(res, 200, {
        ok: confirmRes.ok !== false,
        decision: confirmRes.decision,
        ...(confirmRes.cancelled ? { cancelled: true } : {}),
        ...(confirmRes.error ? { error: confirmRes.error } : {}),
        result: confirmRes.result,
        receiptMessage: confirmRes.receiptMessage,
      });
      return true;
    }

    sendError(res, 404, `Media Hub endpoint not found: ${method} ${pathname}`);
    return true;
  } catch (err) {
    const status = Number(err?.statusCode) || 500;
    const message = scrubError(err, secretList, deps);
    sendJson(res, status, {
      ok: false,
      error: message,
      ...(err?.code ? { code: err.code } : {}),
    });
    return true;
  }
}
