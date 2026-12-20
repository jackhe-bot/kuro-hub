/**
 * Media Hub (影音中枢) — 45s Asynchronous Download Watcher & Proactive Inbox Notifier.
 *
 * Strictly aligned with `store.mjs` (`download_watch_tasks` columns: `current_state`,
 * `last_notified_state`, `stalled_since`, `meta_json`) and `adapters/qbittorrent.mjs`.
 */

import {
  ensureMediaHubSchema,
  evictPosterCacheLru,
  isCircuitOpen,
  listActiveWatchTasks,
  markWatchTaskNotified,
  purgeExpiredCache,
  recordEndpointFailure,
  recordEndpointSuccess,
  updateWatchTaskState,
  upsertWatchTask,
} from './store.mjs';
import {
  classifyStorageMedium,
  createDefaultMediaDeps,
  extractQualitySpecsFromText,
  formatBytes,
  getPluginDbSafe,
  readMediaHubConfig,
  resolveAllMediaSecrets,
  sanitizeMediaPath,
} from './mcp-tools.mjs';

export const DEFAULT_STALLED_THRESHOLD_MS = 45 * 60 * 1000;
const EMBY_QUICK_CHECK_TIMEOUT_MS = 2500;

const COMPLETED_QB_STATES = new Set([
  'uploading',
  'stalledup',
  'pausedup',
  'stoppedup',
  'queuedup',
  'forcedup',
  'checkingup',
]);

const ERROR_QB_STATES = new Set(['error', 'missingfiles']);

const MP_TAG_PATTERNS = [
  'moviepilot',
  'mp',
  'media-hub',
  'movie',
  'movies',
  'tv',
  'anime',
  '电影',
  '剧集',
  '电视剧',
  '动漫',
  '纪录片',
];

function resolveNowMs(deps = {}) {
  if (typeof deps.now === 'function') {
    const v = Number(deps.now());
    if (Number.isFinite(v) && v > 0) return v;
  }
  if (Number.isFinite(Number(deps.nowMs)) && Number(deps.nowMs) > 0) {
    return Number(deps.nowMs);
  }
  return Date.now();
}

function normalizeTitle(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s._\-\[\]()【】（）:：/\\]+/g, '')
    .trim();
}

function isMpTaggedOrCategorized(torrent = {}) {
  const cat = String(torrent.category || '').trim().toLowerCase();
  const tags = String(torrent.tags || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const token of [cat, ...tags]) {
    if (!token) continue;
    if (MP_TAG_PATTERNS.some((pat) => token === pat || token.includes(pat))) {
      return true;
    }
  }
  return false;
}

function isTorrentCompleted(torrent = {}) {
  const progress = Number(torrent.progress);
  if (Number.isFinite(progress) && progress >= 0.9999) return true;
  const st = String(torrent.state || '').trim().toLowerCase();
  return COMPLETED_QB_STATES.has(st);
}

function isTorrentError(torrent = {}) {
  const st = String(torrent.state || '').trim().toLowerCase();
  return ERROR_QB_STATES.has(st);
}

function isTorrentStalledZeroSpeed(torrent = {}) {
  if (isTorrentCompleted(torrent) || isTorrentError(torrent)) return false;
  const st = String(torrent.state || '').trim().toLowerCase();
  const speed = Number(torrent.dlspeed ?? 0);
  return st === 'stalleddl' && (!Number.isFinite(speed) || speed <= 0);
}

function scrubSafe(text, secrets, deps) {
  let out = String(text ?? '');
  try {
    if (typeof deps.redactSecretText === 'function') {
      out = deps.redactSecretText(out);
    }
  } catch {
    // fallback scrub
  }
  for (const s of secrets) {
    if (s && s.length >= 4 && out.includes(s)) {
      out = out.replaceAll(s, '[REDACTED]');
    }
  }
  return out.slice(0, 240);
}

async function quickCheckEmbyReady({ cfg, secrets, title, tmdbId, baseDir, deps }) {
  if (!cfg.embyUrl || !secrets.media_emby_api_key) {
    return { checked: false, ready: false, itemId: '' };
  }
  let timer = null;
  try {
    const res = await Promise.race([
      deps.searchEmbyItems({
        baseUrl: cfg.embyUrl,
        apiKey: secrets.media_emby_api_key,
        query: title,
        tmdbId: tmdbId || undefined,
        limit: 3,
        baseDir,
        fetchImpl: deps.fetchImpl,
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('emby_timeout')), EMBY_QUICK_CHECK_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    const list = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : [];
    const hit = list[0] || null;
    return {
      checked: true,
      ready: Boolean(hit),
      itemId: hit ? String(hit.id || hit.Id || '') : '',
    };
  } catch {
    return { checked: false, ready: false, itemId: '' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function safeEmitEvent(pluginCtx, event) {
  if (typeof pluginCtx?.emitProactiveEvent !== 'function') return false;
  try {
    await pluginCtx.emitProactiveEvent(event);
    return true;
  } catch {
    return false;
  }
}

export async function runMediaDownloadWatcher(pluginCtx, rawDeps = {}) {
  const deps = createDefaultMediaDeps(rawDeps);
  const nowMs = resolveNowMs(deps);
  const nowIso = new Date(nowMs).toISOString();
  const stalledThresholdMs = Math.max(
    1000,
    Number(deps.stalledThresholdMs) || DEFAULT_STALLED_THRESHOLD_MS
  );

  const summary = {
    ok: true,
    skipped: false,
    reason: '',
    checkedTasks: 0,
    adoptedTorrents: 0,
    completedCount: 0,
    stalledCount: 0,
    errorCount: 0,
    emittedEvents: [],
    errors: [],
  };

  const db = getPluginDbSafe(pluginCtx);
  if (!db) {
    return { ...summary, skipped: true, reason: 'plugin_db_unavailable' };
  }

  try {
    ensureMediaHubSchema(db);
  } catch {
    return { ...summary, skipped: true, reason: 'schema_init_failed' };
  }

  // Housekeeping: purge expired short_ttl_cache & evict poster cache LRU
  try {
    purgeExpiredCache(db);
  } catch {
    // non-fatal
  }
  const baseDir = String(pluginCtx?.storage?.baseDir || '').trim();
  try {
    if (baseDir) {
      evictPosterCacheLru(db, baseDir);
    }
  } catch {
    // non-fatal
  }

  const cfg = readMediaHubConfig(pluginCtx);
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const secretList = Object.values(secrets).filter(Boolean);

  if (!cfg.qbUrl) {
    return { ...summary, skipped: true, reason: 'qb_unconfigured' };
  }

  try {
    const circuit = isCircuitOpen(db, 'qbittorrent');
    if (circuit?.open) {
      return { ...summary, skipped: true, reason: 'qb_circuit_open' };
    }
  } catch {
    // ignore circuit read error
  }

  // 1. Fetch current qBittorrent torrents (password is optional for LAN subnet whitelist)
  let torrents = [];
  const qbStarted = Date.now();
  try {
    const qbClient = deps.createQbClient({
      baseUrl: cfg.qbUrl,
      username: cfg.qbUsername || 'admin',
      password: secrets.media_qb_password || '',
      fetchImpl: deps.fetchImpl,
    });
    const rawRes = await qbClient.listTorrents({ filter: 'all', limit: 200 });
    if (rawRes && rawRes.ok === false) {
      throw new Error(rawRes.error || 'qBittorrent 拉取种子列表失败');
    }
    torrents = Array.isArray(rawRes)
      ? rawRes
      : Array.isArray(rawRes?.items)
        ? rawRes.items
        : Array.isArray(rawRes?.torrents)
          ? rawRes.torrents
          : [];
    try {
      recordEndpointSuccess(db, 'qbittorrent', { latencyMs: Date.now() - qbStarted });
    } catch {
      // ignore
    }
  } catch (err) {
    const safeErr = scrubSafe(err?.message || String(err), secretList, deps);
    try {
      recordEndpointFailure(db, 'qbittorrent', { error: safeErr, latencyMs: Date.now() - qbStarted });
    } catch {
      // ignore
    }
    return {
      ...summary,
      ok: false,
      reason: 'qb_fetch_failed',
      errors: [safeErr],
    };
  }

  // Index torrents by lowercase hash & normalized title
  const byHash = new Map();
  const byNormTitle = new Map();
  for (const t of torrents) {
    const h = String(t?.hash || '').trim().toLowerCase();
    if (h) byHash.set(h, t);
    const nt = normalizeTitle(t?.name);
    if (nt && !byNormTitle.has(nt)) byNormTitle.set(nt, t);
  }

  // 2. Read existing active watch tasks
  let activeTasks = [];
  try {
    activeTasks = listActiveWatchTasks(db) || [];
  } catch (err) {
    summary.errors.push(scrubSafe(err?.message || String(err), secretList, deps));
    return summary;
  }

  const trackedHashes = new Set();
  const trackedKeys = new Set();
  for (const task of activeTasks) {
    const k = String(task?.taskKey || '').trim().toLowerCase();
    const h = String(task?.meta?.torrentHash || '').trim().toLowerCase();
    if (k) trackedKeys.add(k);
    if (h) trackedHashes.add(h);
  }

  // 3. Auto-adopt ALL active/downloading/queued torrents (and MP-tagged error torrents) not yet tracked.
  //    Already-completed torrents with NO existing watch task are NEVER adopted so historical completions never spam!
  const allExistingKeys = new Set([...trackedKeys, ...trackedHashes]);
  try {
    const existingRows = db
      .prepare('SELECT task_key, meta_json FROM download_watch_tasks')
      .all();
    for (const r of existingRows) {
      const k = String(r?.task_key || '').trim().toLowerCase();
      if (k) allExistingKeys.add(k);
      try {
        const m = JSON.parse(String(r?.meta_json || '{}'));
        const th = String(m?.torrentHash || m?.infohash || '').trim().toLowerCase();
        if (th) allExistingKeys.add(th);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  for (const t of torrents) {
    const h = String(t?.hash || '').trim().toLowerCase();
    if (!h || allExistingKeys.has(h)) continue;
    if (isTorrentCompleted(t)) continue;
    const isErr = isTorrentError(t);
    const mpTagged = isMpTaggedOrCategorized(t);
    if (isErr && !mpTagged) continue;
    try {
      const safeName = scrubSafe(t.name || h, secretList, deps).slice(0, 120);
      const cleanSavePath = sanitizeMediaPath(t.savePath || t.save_path || '');
      upsertWatchTask(db, {
        taskKey: h,
        title: safeName,
        channel: mpTagged ? 'moviepilot' : 'qb_auto',
        currentState: 'downloading',
        meta: {
          source: mpTagged ? 'moviepilot' : 'qb_auto',
          infohash: h,
          torrentHash: h,
          progress: Number(t.progress) || 0,
          ...(cleanSavePath ? { savePath: cleanSavePath } : {}),
        },
      });
      allExistingKeys.add(h);
      trackedHashes.add(h);
      trackedKeys.add(h);
      summary.adoptedTorrents += 1;
    } catch {
      // ignore individual adoption failure
    }
  }

  if (summary.adoptedTorrents > 0) {
    try {
      activeTasks = listActiveWatchTasks(db) || activeTasks;
    } catch {
      // keep existing
    }
  }

  // 4. Reconcile every active task
  for (const task of activeTasks) {
    try {
      const taskKey = String(task?.taskKey || '').trim();
      if (!taskKey) continue;
      const title = scrubSafe(task?.title || taskKey, secretList, deps).slice(0, 120);
      const tmdbId = String(task?.tmdbId || '').trim();
      const savedHash = String(task?.meta?.torrentHash || '').trim().toLowerCase();

      let torrent = (savedHash && byHash.get(savedHash)) || byHash.get(taskKey.toLowerCase()) || null;
      if (!torrent) {
        const nt = normalizeTitle(title);
        if (nt) {
          torrent = byNormTitle.get(nt) || null;
          if (!torrent) {
            for (const candidate of torrents) {
              const candNt = normalizeTitle(candidate?.name);
              if (candNt && (candNt.includes(nt) || nt.includes(candNt))) {
                torrent = candidate;
                break;
              }
            }
          }
        }
      }

      if (!torrent) continue;
      summary.checkedTasks += 1;

      const hash = String(torrent.hash || savedHash || '').trim().toLowerCase();
      const progress = Math.min(1, Math.max(0, Number(torrent.progress) || 0));
      const sizeStr = formatBytes(torrent.size || 0);

      // Case A: Completed
      if (isTorrentCompleted(torrent)) {
        const embyCheck = await quickCheckEmbyReady({ cfg, secrets, title, tmdbId, baseDir, deps });
        const cleanSavePath = sanitizeMediaPath(torrent.savePath || torrent.save_path || task?.meta?.savePath || '');
        const storage = classifyStorageMedium({ savePath: cleanSavePath, path: cleanSavePath });
        const specs = extractQualitySpecsFromText(`${torrent.name || ''} ${title}`);
        const specsLabel = specs.length > 0 ? specs.slice(0, 3).join(' · ') : '';

        updateWatchTaskState(db, taskKey, {
          currentState: embyCheck.ready ? 'library_ready' : 'completed',
          stalledSince: '',
          meta: {
            torrentHash: hash,
            infohash: hash,
            progress: 1,
            embyReady: embyCheck.ready,
            embyItemId: embyCheck.itemId,
            storageMedium: storage.medium,
            specs,
            ...(cleanSavePath ? { savePath: cleanSavePath } : {}),
            lastError: '',
          },
        });
        summary.completedCount += 1;

        const alreadyNotifiedDone =
          task?.lastNotifiedState === 'completed' || task?.lastNotifiedState === 'library_ready';
        const firstNotify = !alreadyNotifiedDone && markWatchTaskNotified(db, taskKey, 'completed');
        if (firstNotify) {
          const detailTags = [sizeStr, specsLabel, storage.medium].filter(Boolean).join(' · ');
          const event = {
            id: `media_done_${(hash || taskKey).slice(0, 24)}`,
            pluginId: 'media-hub',
            sourceId: 'media-hub',
            label: '影音中枢 · 下载完成',
            triggerMode: 'event',
            dedupeKey: `media_hub:done:${hash || taskKey}`,
            actionView: 'media-hub',
            title: embyCheck.ready ? `影片已下载并入库：${title}` : `影片下载完成：${title}`,
            summary: embyCheck.ready
              ? `「${title}」（${detailTags}）已完成下载并在 Emby 媒体库就绪，现在即可前往观影。`
              : `「${title}」（${detailTags}）已完成下载，正等待 MoviePilot/Emby 刮削整理入库。`,
            score: 82,
            defaultAutonomy: 'notify',
            payload: {
              eventType: 'completed',
              taskKey,
              torrentHash: hash,
              title,
              tmdbId,
              size: sizeStr,
              specs,
              storageMedium: storage.medium,
              embyReady: embyCheck.ready,
              embyItemId: embyCheck.itemId,
              actionView: 'media-hub',
            },
            receivedAt: nowIso,
          };
          if (await safeEmitEvent(pluginCtx, event)) {
            summary.emittedEvents.push({ taskKey, type: 'completed', embyReady: embyCheck.ready });
          }
        }
        continue;
      }

      // Case B: Error / missingFiles
      if (isTorrentError(torrent)) {
        const errState = String(torrent.state || 'error');
        updateWatchTaskState(db, taskKey, {
          currentState: 'error',
          meta: {
            torrentHash: hash,
            progress,
            lastError: `qBittorrent 状态异常: ${errState}`,
          },
        });
        summary.errorCount += 1;

        const firstNotify = markWatchTaskNotified(db, taskKey, 'error');
        if (firstNotify) {
          const event = {
            id: `media_err_${taskKey.slice(0, 24)}`,
            pluginId: 'media-hub',
            sourceId: 'media-hub',
            label: '影音中枢 · 下载异常',
            triggerMode: 'event',
            dedupeKey: `media-hub:error:${taskKey}`,
            title: `影视下载异常：${title}`,
            summary: `「${title}」在 qBittorrent 中触发 ${errState}（当前进度 ${Math.round(progress * 100)}%），建议检查磁盘空间、挂载目录或暂停后重新寻源。`,
            score: 90,
            defaultAutonomy: 'notify',
            payload: {
              eventType: 'error',
              taskKey,
              torrentHash: hash,
              title,
              qbState: errState,
              progress,
            },
            receivedAt: nowIso,
          };
          if (await safeEmitEvent(pluginCtx, event)) {
            summary.emittedEvents.push({ taskKey, type: 'error', qbState: errState });
          }
        }
        continue;
      }

      // Case C: Stalled (stalledDL with dlspeed === 0 continuously >= 45 min)
      if (isTorrentStalledZeroSpeed(torrent)) {
        const prevStalledSince = String(task?.stalledSince || '').trim();
        const stalledSince = prevStalledSince || nowIso;
        const stalledSinceMs = Date.parse(stalledSince);
        const elapsedMs = Number.isFinite(stalledSinceMs) ? Math.max(0, nowMs - stalledSinceMs) : 0;

        if (elapsedMs >= stalledThresholdMs) {
          const stalledMinutes = Math.round(elapsedMs / 60_000);
          updateWatchTaskState(db, taskKey, {
            currentState: 'stalled',
            stalledSince,
            meta: {
              torrentHash: hash,
              progress,
              lastError: `连续 ${stalledMinutes} 分钟无下载速度 (stalledDL)`,
            },
          });
          summary.stalledCount += 1;

          const firstNotify = markWatchTaskNotified(db, taskKey, 'stalled');
          if (firstNotify) {
            const event = {
              id: `media_stalled_${taskKey.slice(0, 24)}`,
              pluginId: 'media-hub',
              sourceId: 'media-hub',
              label: '影音中枢 · 死种预警',
              triggerMode: 'event',
              dedupeKey: `media-hub:stalled:${taskKey}`,
              title: `疑似死种预警：${title}`,
              summary: `「${title}」已连续 ${stalledMinutes} 分钟处于 0 速停滞状态（进度 ${Math.round(progress * 100)}%），可点击暂停并通过 MoviePilot 重新寻源。`,
              score: 85,
              defaultAutonomy: 'notify',
              payload: {
                eventType: 'stalled',
                taskKey,
                torrentHash: hash,
                title,
                stalledMinutes,
                progress,
              },
              receivedAt: nowIso,
            };
            if (await safeEmitEvent(pluginCtx, event)) {
              summary.emittedEvents.push({ taskKey, type: 'stalled', stalledMinutes });
            }
          }
        } else {
          // Record stalledSince on first observation, wait until 45 min threshold
          updateWatchTaskState(db, taskKey, {
            currentState: 'downloading',
            stalledSince,
            meta: {
              torrentHash: hash,
              progress,
            },
          });
        }
        continue;
      }

      // Case D: Normal active progress — clear any previous stalledSince
      updateWatchTaskState(db, taskKey, {
        currentState: 'downloading',
        stalledSince: '',
        meta: {
          torrentHash: hash,
          progress,
          lastError: '',
        },
      });
    } catch (taskErr) {
      summary.errors.push(scrubSafe(taskErr?.message || String(taskErr), secretList, deps));
    }
  }

  return summary;
}
