/**
 * Media Hub — Isolated SQLite Data Store
 *
 * Operates exclusively on `pluginCtx.pluginDb` (Node 24 built-in `node:sqlite`).
 * Manages endpoint health & circuit breakers, short-TTL caches, download watch
 * notification tasks (with atomic deduplication), and poster disk cache LRU index.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MEDIA_HUB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS endpoint_health_state (
  endpoint_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'unknown',
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_ok_at TEXT NOT NULL DEFAULT '',
  last_error_at TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  last_latency_ms INTEGER NOT NULL DEFAULT 0,
  protocol_version TEXT NOT NULL DEFAULT '',
  circuit_open_until TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS short_ttl_cache (
  cache_key TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_short_cache_exp ON short_ttl_cache(expires_at);

CREATE TABLE IF NOT EXISTS download_watch_tasks (
  task_key TEXT PRIMARY KEY,
  tmdb_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  media_type TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  current_state TEXT NOT NULL DEFAULT 'queued',
  last_notified_state TEXT NOT NULL DEFAULT '',
  stalled_since TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watch_active ON download_watch_tasks(current_state, updated_at DESC);

CREATE TABLE IF NOT EXISTS poster_cache_index (
  cache_hash TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  byte_size INTEGER NOT NULL DEFAULT 0,
  etag TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL DEFAULT 0,
  last_hit_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_poster_lru ON poster_cache_index(last_hit_at ASC);

CREATE TABLE IF NOT EXISTS media_metadata_cache (
  cache_key TEXT PRIMARY KEY,
  tmdb_id TEXT NOT NULL DEFAULT '',
  media_type TEXT NOT NULL DEFAULT 'movie',
  title TEXT NOT NULL DEFAULT '',
  original_title TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  rating REAL NOT NULL DEFAULT 0,
  genres_json TEXT NOT NULL DEFAULT '[]',
  overview TEXT NOT NULL DEFAULT '',
  poster_path TEXT NOT NULL DEFAULT '',
  backdrop_path TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
`;

export const MEDIA_CHAT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS media_chat_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '新影音会话',
  last_model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  blocks_json TEXT NOT NULL DEFAULT '[]',
  tool_trace_json TEXT NOT NULL DEFAULT '[]',
  pending_confirm_json TEXT NOT NULL DEFAULT 'null',
  model_used TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_chat_msg_session ON media_chat_messages(session_id, created_at ASC);
`;

const CIRCUIT_FAILURE_THRESHOLD = 3;
const DEFAULT_CIRCUIT_MS = 30_000;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeJsonParse(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw, (key, value) => (DANGEROUS_KEYS.has(key) ? undefined : value));
  } catch {
    return fallback;
  }
}

function toEpochMs(value, fallback = Date.now()) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.getTime();
  }
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 0) return Math.trunc(asNum);
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizeEndpointRow(row) {
  if (!row) return null;
  return {
    endpointId: String(row.endpoint_id || ''),
    status: String(row.status || 'unknown'),
    consecutiveFailures: Number(row.consecutive_failures || 0),
    lastOkAt: String(row.last_ok_at || ''),
    lastErrorAt: String(row.last_error_at || ''),
    lastError: String(row.last_error || ''),
    lastLatencyMs: Number(row.last_latency_ms || 0),
    protocolVersion: String(row.protocol_version || ''),
    circuitOpenUntil: String(row.circuit_open_until || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function normalizeWatchTaskRow(row) {
  if (!row) return null;
  return {
    taskKey: String(row.task_key || ''),
    tmdbId: String(row.tmdb_id || ''),
    title: String(row.title || ''),
    mediaType: String(row.media_type || ''),
    channel: String(row.channel || ''),
    currentState: String(row.current_state || 'queued'),
    lastNotifiedState: String(row.last_notified_state || ''),
    stalledSince: String(row.stalled_since || ''),
    meta: safeJsonParse(row.meta_json, {}) || {},
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function normalizePosterCacheRow(row) {
  if (!row) return null;
  return {
    cacheHash: String(row.cache_hash || ''),
    sourceKind: String(row.source_kind || ''),
    mimeType: String(row.mime_type || ''),
    byteSize: Number(row.byte_size || 0),
    etag: String(row.etag || ''),
    fetchedAt: Number(row.fetched_at || 0),
    lastHitAt: Number(row.last_hit_at || 0),
  };
}

export function ensureMediaHubSchema(sqliteDb) {
  if (!sqliteDb) {
    throw new Error('ensureMediaHubSchema requires a valid sqliteDb instance');
  }
  sqliteDb.exec(MEDIA_HUB_SCHEMA_SQL);
  sqliteDb.exec(MEDIA_CHAT_SCHEMA_SQL);
}

// ---------------------------------------------------------------------------
// Short-TTL Cache
// ---------------------------------------------------------------------------

export function getShortCache(sqliteDb, cacheKey) {
  const key = String(cacheKey || '').trim();
  if (!sqliteDb || !key) return null;
  const row = sqliteDb
    .prepare('SELECT cache_key, payload_json, expires_at FROM short_ttl_cache WHERE cache_key = ?')
    .get(key);
  if (!row) return null;
  if (Number(row.expires_at || 0) <= Date.now()) {
    try {
      sqliteDb.prepare('DELETE FROM short_ttl_cache WHERE cache_key = ?').run(key);
    } catch {
      // ignore cleanup error
    }
    return null;
  }
  return safeJsonParse(row.payload_json, null);
}

export function setShortCache(sqliteDb, cacheKey, category, payload, ttlMs = 60_000) {
  const key = String(cacheKey || '').trim();
  if (!sqliteDb || !key) return false;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const ttl = Math.max(0, Math.floor(Number(ttlMs) || 0));
  const expiresAt = now + ttl;
  const payloadJson = JSON.stringify(payload === undefined ? null : payload);

  sqliteDb
    .prepare(
      `INSERT INTO short_ttl_cache (cache_key, category, payload_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         category = excluded.category,
         payload_json = excluded.payload_json,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`
    )
    .run(key, String(category || ''), payloadJson, nowIso, expiresAt);
  return true;
}

export function purgeExpiredCache(sqliteDb) {
  if (!sqliteDb) return 0;
  const result = sqliteDb
    .prepare('DELETE FROM short_ttl_cache WHERE expires_at <= ?')
    .run(Date.now());
  return Number(result?.changes || 0);
}

// ---------------------------------------------------------------------------
// Endpoint Health & Circuit Breaker
// ---------------------------------------------------------------------------

export function getEndpointHealth(sqliteDb, endpointId) {
  const id = String(endpointId || '').trim();
  if (!sqliteDb || !id) return null;
  const row = sqliteDb
    .prepare('SELECT * FROM endpoint_health_state WHERE endpoint_id = ?')
    .get(id);
  return normalizeEndpointRow(row);
}

export function listEndpointHealth(sqliteDb) {
  if (!sqliteDb) return [];
  const rows = sqliteDb
    .prepare('SELECT * FROM endpoint_health_state ORDER BY endpoint_id ASC')
    .all();
  return rows.map(normalizeEndpointRow);
}

export function recordEndpointSuccess(
  sqliteDb,
  endpointId,
  { latencyMs = 0, protocolVersion = '' } = {}
) {
  const id = String(endpointId || '').trim();
  if (!sqliteDb || !id) return null;
  const nowIso = new Date().toISOString();
  const safeLatency = Math.max(0, Math.round(Number(latencyMs) || 0));
  const protoVer = String(protocolVersion || '').trim().slice(0, 64);

  sqliteDb
    .prepare(
      `INSERT INTO endpoint_health_state (
         endpoint_id, status, consecutive_failures, last_ok_at,
         last_error_at, last_error, last_latency_ms, protocol_version,
         circuit_open_until, updated_at
       ) VALUES (?, 'healthy', 0, ?, '', '', ?, ?, '', ?)
       ON CONFLICT(endpoint_id) DO UPDATE SET
         status = 'healthy',
         consecutive_failures = 0,
         last_ok_at = excluded.last_ok_at,
         last_error = '',
         last_latency_ms = excluded.last_latency_ms,
         protocol_version = CASE
           WHEN excluded.protocol_version != '' THEN excluded.protocol_version
           ELSE endpoint_health_state.protocol_version
         END,
         circuit_open_until = '',
         updated_at = excluded.updated_at`
    )
    .run(id, nowIso, safeLatency, protoVer, nowIso);

  return getEndpointHealth(sqliteDb, id);
}

export function recordEndpointFailure(
  sqliteDb,
  endpointId,
  { error = '', latencyMs = 0, circuitMs = DEFAULT_CIRCUIT_MS } = {}
) {
  const id = String(endpointId || '').trim();
  if (!sqliteDb || !id) return null;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const safeLatency = Math.max(0, Math.round(Number(latencyMs) || 0));
  const safeErr = String(error || 'unknown error').slice(0, 500);
  const existing = getEndpointHealth(sqliteDb, id);
  const nextFailures = (existing?.consecutiveFailures || 0) + 1;
  const openCircuit = nextFailures >= CIRCUIT_FAILURE_THRESHOLD;
  const status = openCircuit ? 'circuit_open' : 'degraded';
  const openUntil = openCircuit
    ? new Date(now + Math.max(1000, Math.floor(Number(circuitMs) || DEFAULT_CIRCUIT_MS))).toISOString()
    : '';

  sqliteDb
    .prepare(
      `INSERT INTO endpoint_health_state (
         endpoint_id, status, consecutive_failures, last_ok_at,
         last_error_at, last_error, last_latency_ms, protocol_version,
         circuit_open_until, updated_at
       ) VALUES (?, ?, ?, '', ?, ?, ?, '', ?, ?)
       ON CONFLICT(endpoint_id) DO UPDATE SET
         status = excluded.status,
         consecutive_failures = excluded.consecutive_failures,
         last_error_at = excluded.last_error_at,
         last_error = excluded.last_error,
         last_latency_ms = excluded.last_latency_ms,
         circuit_open_until = excluded.circuit_open_until,
         updated_at = excluded.updated_at`
    )
    .run(id, status, nextFailures, nowIso, safeErr, safeLatency, openUntil, nowIso);

  return getEndpointHealth(sqliteDb, id);
}

export function isCircuitOpen(sqliteDb, endpointId) {
  const health = getEndpointHealth(sqliteDb, endpointId);
  if (!health) {
    return { open: false, until: '', lastError: '' };
  }
  if (health.circuitOpenUntil) {
    const untilMs = Date.parse(health.circuitOpenUntil);
    if (Number.isFinite(untilMs) && untilMs > Date.now()) {
      return {
        open: true,
        until: health.circuitOpenUntil,
        lastError: health.lastError,
      };
    }
  }
  return {
    open: false,
    until: '',
    lastError: health.lastError,
  };
}

// ---------------------------------------------------------------------------
// Download Watch Tasks (with atomic notification dedup)
// ---------------------------------------------------------------------------

export function upsertWatchTask(sqliteDb, task = {}) {
  const taskKey = String(task.taskKey ?? task.task_key ?? '').trim();
  if (!sqliteDb || !taskKey) {
    throw new Error('upsertWatchTask requires a valid sqliteDb and taskKey');
  }
  const nowIso = new Date().toISOString();
  const tmdbId = String(task.tmdbId ?? task.tmdb_id ?? '').trim();
  const title = String(task.title ?? '').trim();
  const mediaType = String(task.mediaType ?? task.media_type ?? '').trim();
  const channel = String(task.channel ?? '').trim();
  const currentState = String(task.currentState ?? task.current_state ?? 'queued').trim() || 'queued';
  const stalledSince = String(task.stalledSince ?? task.stalled_since ?? '').trim();
  const metaJson = JSON.stringify(
    task.meta && typeof task.meta === 'object' ? task.meta : {}
  );

  sqliteDb
    .prepare(
      `INSERT INTO download_watch_tasks (
         task_key, tmdb_id, title, media_type, channel,
         current_state, last_notified_state, stalled_since, meta_json,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
       ON CONFLICT(task_key) DO UPDATE SET
         tmdb_id = CASE WHEN excluded.tmdb_id != '' THEN excluded.tmdb_id ELSE download_watch_tasks.tmdb_id END,
         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE download_watch_tasks.title END,
         media_type = CASE WHEN excluded.media_type != '' THEN excluded.media_type ELSE download_watch_tasks.media_type END,
         channel = CASE WHEN excluded.channel != '' THEN excluded.channel ELSE download_watch_tasks.channel END,
         current_state = excluded.current_state,
         stalled_since = excluded.stalled_since,
         meta_json = excluded.meta_json,
         updated_at = excluded.updated_at`
    )
    .run(taskKey, tmdbId, title, mediaType, channel, currentState, stalledSince, metaJson, nowIso, nowIso);

  const row = sqliteDb
    .prepare('SELECT * FROM download_watch_tasks WHERE task_key = ?')
    .get(taskKey);
  return normalizeWatchTaskRow(row);
}

export function listActiveWatchTasks(sqliteDb) {
  if (!sqliteDb) return [];
  const rows = sqliteDb
    .prepare(
      `SELECT * FROM download_watch_tasks
       WHERE current_state IN ('queued', 'downloading', 'stalled')
       ORDER BY updated_at DESC`
    )
    .all();
  return rows.map(normalizeWatchTaskRow);
}

export function updateWatchTaskState(sqliteDb, taskKey, { currentState, stalledSince, meta } = {}) {
  const key = String(taskKey || '').trim();
  if (!sqliteDb || !key) return null;
  const existing = sqliteDb
    .prepare('SELECT * FROM download_watch_tasks WHERE task_key = ?')
    .get(key);
  if (!existing) return null;

  const nextState = currentState !== undefined ? String(currentState || '').trim() : existing.current_state;
  const nextStalled = stalledSince !== undefined ? String(stalledSince || '').trim() : existing.stalled_since;
  let nextMetaJson = existing.meta_json;
  if (meta !== undefined) {
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      const prevMeta = safeJsonParse(existing.meta_json, {}) || {};
      nextMetaJson = JSON.stringify({ ...prevMeta, ...meta });
    } else {
      nextMetaJson = JSON.stringify(meta ?? {});
    }
  }
  const nowIso = new Date().toISOString();

  sqliteDb
    .prepare(
      `UPDATE download_watch_tasks
       SET current_state = ?, stalled_since = ?, meta_json = ?, updated_at = ?
       WHERE task_key = ?`
    )
    .run(nextState, nextStalled, nextMetaJson, nowIso, key);

  const updated = sqliteDb
    .prepare('SELECT * FROM download_watch_tasks WHERE task_key = ?')
    .get(key);
  return normalizeWatchTaskRow(updated);
}

/**
 * Atomically mark a watch task as notified for `state`.
 * Returns `true` ONLY for the first caller that transitions `last_notified_state` to `state`,
 * guaranteeing duplicate notifications cannot be emitted even under concurrent calls.
 */
export function markWatchTaskNotified(sqliteDb, taskKey, state) {
  const key = String(taskKey || '').trim();
  const nextState = String(state || '').trim();
  if (!sqliteDb || !key || !nextState) return false;
  const nowIso = new Date().toISOString();
  const result = sqliteDb
    .prepare(
      `UPDATE download_watch_tasks
       SET last_notified_state = ?, updated_at = ?
       WHERE task_key = ? AND last_notified_state != ?`
    )
    .run(nextState, nowIso, key, nextState);
  return Number(result?.changes || 0) > 0;
}

// ---------------------------------------------------------------------------
// Poster Disk Cache Index & LRU Eviction
// ---------------------------------------------------------------------------

export function getPosterCacheMeta(sqliteDb, cacheHash) {
  const hash = String(cacheHash || '').trim().toLowerCase();
  if (!sqliteDb || !hash) return null;
  const row = sqliteDb
    .prepare('SELECT * FROM poster_cache_index WHERE cache_hash = ?')
    .get(hash);
  return normalizePosterCacheRow(row);
}

export function touchPosterCacheMeta(sqliteDb, cacheHash) {
  const hash = String(cacheHash || '').trim().toLowerCase();
  if (!sqliteDb || !hash) return false;
  const result = sqliteDb
    .prepare('UPDATE poster_cache_index SET last_hit_at = ? WHERE cache_hash = ?')
    .run(Date.now(), hash);
  return Number(result?.changes || 0) > 0;
}

export function upsertPosterCacheMeta(
  sqliteDb,
  { cacheHash, sourceKind = '', mimeType = '', byteSize = 0, etag = '', fetchedAt, lastHitAt } = {}
) {
  const hash = String(cacheHash || '').trim().toLowerCase();
  if (!sqliteDb || !hash) return null;
  const now = Date.now();
  const fetchedMs = toEpochMs(fetchedAt, now);
  const hitMs = toEpochMs(lastHitAt, now);
  const size = Math.max(0, Math.trunc(Number(byteSize) || 0));

  sqliteDb
    .prepare(
      `INSERT INTO poster_cache_index (
         cache_hash, source_kind, mime_type, byte_size, etag, fetched_at, last_hit_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_hash) DO UPDATE SET
         source_kind = excluded.source_kind,
         mime_type = excluded.mime_type,
         byte_size = excluded.byte_size,
         etag = excluded.etag,
         fetched_at = excluded.fetched_at,
         last_hit_at = excluded.last_hit_at`
    )
    .run(hash, String(sourceKind || ''), String(mimeType || ''), size, String(etag || ''), fetchedMs, hitMs);

  return getPosterCacheMeta(sqliteDb, hash);
}

function safeUnlinkPosterBin(cacheDir, cacheHash) {
  if (!cacheDir || !/^[0-9a-f]{64}$/i.test(cacheHash)) return;
  const filePath = path.join(cacheDir, `${cacheHash.toLowerCase()}.bin`);
  try {
    fs.unlinkSync(filePath);
  } catch {
    // file may already be gone
  }
}

export function evictPosterCacheLru(
  sqliteDb,
  baseDir,
  { maxBytes = 200 * 1024 * 1024, maxCount = 1500, ttlMs = 7 * 86400 * 1000 } = {}
) {
  if (!sqliteDb) {
    return { evictedCount: 0, evictedBytes: 0, remainingCount: 0, remainingBytes: 0 };
  }
  const cacheDir = baseDir ? path.join(path.resolve(String(baseDir)), 'poster-cache') : '';
  const now = Date.now();
  const safeMaxBytes = Math.max(0, Math.floor(Number(maxBytes) || 0));
  const safeMaxCount = Math.max(0, Math.floor(Number(maxCount) || 0));
  const safeTtlMs = Math.max(0, Math.floor(Number(ttlMs) || 0));

  let evictedCount = 0;
  let evictedBytes = 0;

  const delStmt = sqliteDb.prepare('DELETE FROM poster_cache_index WHERE cache_hash = ?');

  // 1. Evict TTL-expired entries first
  if (safeTtlMs > 0) {
    const expireCutoff = now - safeTtlMs;
    const expiredRows = sqliteDb
      .prepare('SELECT cache_hash, byte_size FROM poster_cache_index WHERE fetched_at <= ?')
      .all(expireCutoff);
    for (const row of expiredRows) {
      delStmt.run(row.cache_hash);
      safeUnlinkPosterBin(cacheDir, row.cache_hash);
      evictedCount += 1;
      evictedBytes += Number(row.byte_size || 0);
    }
  }

  // 2. Evict least-recently-hit entries until within maxCount & maxBytes
  const remainingRows = sqliteDb
    .prepare(
      'SELECT cache_hash, byte_size FROM poster_cache_index ORDER BY last_hit_at ASC, fetched_at ASC'
    )
    .all();

  let currentCount = remainingRows.length;
  let currentBytes = remainingRows.reduce((acc, r) => acc + Number(r.byte_size || 0), 0);

  for (const row of remainingRows) {
    if (currentCount <= safeMaxCount && currentBytes <= safeMaxBytes) break;
    delStmt.run(row.cache_hash);
    safeUnlinkPosterBin(cacheDir, row.cache_hash);
    const sz = Number(row.byte_size || 0);
    evictedCount += 1;
    evictedBytes += sz;
    currentCount -= 1;
    currentBytes -= sz;
  }

  return {
    evictedCount,
    evictedBytes,
    remainingCount: Math.max(0, currentCount),
    remainingBytes: Math.max(0, currentBytes),
  };
}

// ---------------------------------------------------------------------------
// Media Chat Sessions & Messages
// ---------------------------------------------------------------------------

function normalizeChatSessionRow(row, { includeMessageCount = false } = {}) {
  if (!row) return null;
  const base = {
    id: String(row.id || ''),
    title: String(row.title || '新影音会话'),
    lastModel: String(row.last_model || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
  if (includeMessageCount) {
    base.messageCount = Number(row.message_count || 0);
  }
  return base;
}

function normalizeChatMessageRow(row) {
  if (!row) return null;
  const parsedBlocks = safeJsonParse(row.blocks_json, []);
  const parsedToolTrace = safeJsonParse(row.tool_trace_json, []);
  const parsedPendingConfirm = safeJsonParse(row.pending_confirm_json, null);
  return {
    id: String(row.id || ''),
    sessionId: String(row.session_id || ''),
    role: String(row.role || ''),
    content: String(row.content || ''),
    blocks: Array.isArray(parsedBlocks) ? parsedBlocks : [],
    toolTrace: Array.isArray(parsedToolTrace) ? parsedToolTrace : [],
    pendingConfirm:
      parsedPendingConfirm && typeof parsedPendingConfirm === 'object'
        ? parsedPendingConfirm
        : null,
    modelUsed: String(row.model_used || ''),
    createdAt: String(row.created_at || ''),
  };
}

export function listChatSessions(sqliteDb, { limit = 30 } = {}) {
  if (!sqliteDb) return [];
  const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 30)));
  const rows = sqliteDb
    .prepare(
      `SELECT
         s.id,
         s.title,
         s.last_model,
         s.created_at,
         s.updated_at,
         COUNT(m.id) AS message_count
       FROM media_chat_sessions s
       LEFT JOIN media_chat_messages m ON m.session_id = s.id
       GROUP BY s.id
       ORDER BY s.updated_at DESC, s.created_at DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map((row) => normalizeChatSessionRow(row, { includeMessageCount: true }));
}

export function getChatSession(sqliteDb, sessionId) {
  const id = String(sessionId || '').trim();
  if (!sqliteDb || !id) return null;
  const row = sqliteDb
    .prepare('SELECT id, title, last_model, created_at, updated_at FROM media_chat_sessions WHERE id = ?')
    .get(id);
  return normalizeChatSessionRow(row);
}

export function createChatSession(sqliteDb, { id, title = '新影音会话' } = {}) {
  if (!sqliteDb) {
    throw new Error('createChatSession requires a valid sqliteDb instance');
  }
  const sessionId = String(id || '').trim() || `mcs_${crypto.randomBytes(8).toString('hex')}`;
  const cleanTitle = String(title || '').trim() || '新影音会话';
  const nowIso = new Date().toISOString();

  sqliteDb
    .prepare(
      `INSERT INTO media_chat_sessions (id, title, last_model, created_at, updated_at)
       VALUES (?, ?, '', ?, ?)`
    )
    .run(sessionId, cleanTitle, nowIso, nowIso);

  return getChatSession(sqliteDb, sessionId);
}

export function updateChatSession(sqliteDb, sessionId, { title, lastModel } = {}) {
  const id = String(sessionId || '').trim();
  if (!sqliteDb || !id) return null;
  const existing = getChatSession(sqliteDb, id);
  if (!existing) return null;

  const nextTitle =
    title !== undefined ? String(title || '').trim() || existing.title : existing.title;
  const nextLastModel =
    lastModel !== undefined ? String(lastModel || '').trim() : existing.lastModel;
  const nowIso = new Date().toISOString();

  sqliteDb
    .prepare(
      `UPDATE media_chat_sessions
       SET title = ?, last_model = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(nextTitle, nextLastModel, nowIso, id);

  return getChatSession(sqliteDb, id);
}

export function deleteChatSession(sqliteDb, sessionId) {
  const id = String(sessionId || '').trim();
  if (!sqliteDb || !id) return false;
  sqliteDb.prepare('DELETE FROM media_chat_messages WHERE session_id = ?').run(id);
  const res = sqliteDb.prepare('DELETE FROM media_chat_sessions WHERE id = ?').run(id);
  return Number(res?.changes || 0) > 0;
}

export function listChatMessages(sqliteDb, sessionId, { limit = 80 } = {}) {
  const id = String(sessionId || '').trim();
  if (!sqliteDb || !id) return [];
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 80)));
  const rows = sqliteDb
    .prepare(
      `SELECT id, session_id, role, content, blocks_json, tool_trace_json, pending_confirm_json, model_used, created_at
       FROM (
         SELECT rowid AS _rid, id, session_id, role, content, blocks_json, tool_trace_json, pending_confirm_json, model_used, created_at
         FROM media_chat_messages
         WHERE session_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?
       )
       ORDER BY created_at ASC, _rid ASC`
    )
    .all(id, safeLimit);
  return rows.map(normalizeChatMessageRow);
}

export function appendChatMessage(
  sqliteDb,
  {
    id,
    sessionId,
    role,
    content = '',
    blocks = [],
    toolTrace = [],
    pendingConfirm = null,
    modelUsed = '',
  } = {}
) {
  const sid = String(sessionId || '').trim();
  const normRole = String(role || '').trim();
  if (!sqliteDb || !sid || !normRole) {
    throw new Error('appendChatMessage requires valid sqliteDb, sessionId and role');
  }
  const msgId = String(id || '').trim() || `mcm_${crypto.randomBytes(8).toString('hex')}`;
  const cleanContent = String(content ?? '');
  const blocksJson = JSON.stringify(Array.isArray(blocks) ? blocks : []);
  const toolTraceJson = JSON.stringify(Array.isArray(toolTrace) ? toolTrace : []);
  const pendingConfirmJson = JSON.stringify(
    pendingConfirm && typeof pendingConfirm === 'object' ? pendingConfirm : null
  );
  const cleanModel = String(modelUsed || '').trim();
  const nowIso = new Date().toISOString();

  sqliteDb
    .prepare(
      `INSERT INTO media_chat_messages (
         id, session_id, role, content, blocks_json, tool_trace_json, pending_confirm_json, model_used, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(msgId, sid, normRole, cleanContent, blocksJson, toolTraceJson, pendingConfirmJson, cleanModel, nowIso);

  sqliteDb
    .prepare(
      `UPDATE media_chat_sessions
       SET updated_at = ?,
           last_model = CASE WHEN ? != '' THEN ? ELSE last_model END
       WHERE id = ?`
    )
    .run(nowIso, cleanModel, cleanModel, sid);

  const row = sqliteDb
    .prepare(
      'SELECT id, session_id, role, content, blocks_json, tool_trace_json, pending_confirm_json, model_used, created_at FROM media_chat_messages WHERE id = ?'
    )
    .get(msgId);
  return normalizeChatMessageRow(row);
}

export function clearMessagePendingConfirm(sqliteDb, messageId, resultNote = '') {
  const id = String(messageId || '').trim();
  if (!sqliteDb || !id) return null;
  const existing = sqliteDb
    .prepare(
      'SELECT id, session_id, role, content, blocks_json, tool_trace_json, pending_confirm_json, model_used, created_at FROM media_chat_messages WHERE id = ?'
    )
    .get(id);
  if (!existing) return null;

  const note = String(resultNote || '').trim();
  const nextContent = note
    ? existing.content
      ? `${existing.content}\n\n${note}`
      : note
    : String(existing.content || '');

  sqliteDb
    .prepare(
      `UPDATE media_chat_messages
       SET pending_confirm_json = 'null', content = ?
       WHERE id = ?`
    )
    .run(nextContent, id);

  const nowIso = new Date().toISOString();
  sqliteDb
    .prepare('UPDATE media_chat_sessions SET updated_at = ? WHERE id = ?')
    .run(nowIso, existing.session_id);

  const updated = sqliteDb
    .prepare(
      'SELECT id, session_id, role, content, blocks_json, tool_trace_json, pending_confirm_json, model_used, created_at FROM media_chat_messages WHERE id = ?'
    )
    .get(id);
  return normalizeChatMessageRow(updated);
}

// ---------------------------------------------------------------------------
// Persistent TMDB Media Metadata & Poster Cache (30-day TTL)
// ---------------------------------------------------------------------------

export const MEDIA_METADATA_CACHE_TTL_MS = 30 * 86400 * 1000;

function isMetadataCacheFresh(updatedAt, ttlMs = MEDIA_METADATA_CACHE_TTL_MS) {
  if (!ttlMs || ttlMs <= 0) return true;
  const ts = Date.parse(String(updatedAt || ''));
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= ttlMs;
}

function normalizeMediaMetadataRow(row) {
  if (!row) return null;
  const parsedGenres = safeJsonParse(row.genres_json, []);
  return {
    cacheKey: String(row.cache_key || ''),
    tmdbId: String(row.tmdb_id || ''),
    mediaType: String(row.media_type || 'movie') === 'tv' ? 'tv' : 'movie',
    title: String(row.title || ''),
    originalTitle: String(row.original_title || ''),
    year: String(row.year || ''),
    rating: Number(row.rating || 0),
    genres: Array.isArray(parsedGenres)
      ? parsedGenres.map((g) => String(g || '').trim()).filter(Boolean)
      : [],
    overview: String(row.overview || ''),
    posterPath: String(row.poster_path || ''),
    backdropPath: String(row.backdrop_path || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export function getMediaMetadataCache(sqliteDb, cacheKey, { ttlMs = MEDIA_METADATA_CACHE_TTL_MS } = {}) {
  const key = String(cacheKey || '').trim();
  if (!sqliteDb || !key) return null;
  const row = sqliteDb
    .prepare('SELECT * FROM media_metadata_cache WHERE cache_key = ?')
    .get(key);
  if (!row) return null;
  if (!isMetadataCacheFresh(row.updated_at, ttlMs)) return null;
  return normalizeMediaMetadataRow(row);
}

export function getMediaMetadataCacheMap(sqliteDb, keys = [], { ttlMs = MEDIA_METADATA_CACHE_TTL_MS } = {}) {
  const result = new Map();
  if (!sqliteDb || !Array.isArray(keys) || keys.length === 0) return result;
  const uniqueKeys = [...new Set(keys.map((k) => String(k || '').trim()).filter(Boolean))];
  if (uniqueKeys.length === 0) return result;

  const CHUNK_SIZE = 200;
  for (let i = 0; i < uniqueKeys.length; i += CHUNK_SIZE) {
    const chunk = uniqueKeys.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = sqliteDb
      .prepare(`SELECT * FROM media_metadata_cache WHERE cache_key IN (${placeholders})`)
      .all(...chunk);
    for (const row of rows) {
      if (!isMetadataCacheFresh(row.updated_at, ttlMs)) continue;
      const norm = normalizeMediaMetadataRow(row);
      if (norm && norm.cacheKey) {
        result.set(norm.cacheKey, norm);
      }
    }
  }
  return result;
}

export function upsertMediaMetadataCache(sqliteDb, entry = {}) {
  const cacheKey = String(entry?.cacheKey ?? entry?.cache_key ?? '').trim();
  if (!sqliteDb || !cacheKey) return null;

  const tmdbId = String(entry?.tmdbId ?? entry?.tmdb_id ?? '').trim();
  const rawType = String(entry?.mediaType ?? entry?.media_type ?? 'movie').trim().toLowerCase();
  const mediaType = rawType === 'tv' ? 'tv' : 'movie';
  const title = String(entry?.title ?? '').trim();
  const originalTitle = String(entry?.originalTitle ?? entry?.original_title ?? '').trim();
  const year = String(entry?.year ?? '').trim().slice(0, 4);
  const rawRating = Number(entry?.rating ?? 0);
  const rating = Number.isFinite(rawRating) && rawRating > 0 ? Number(rawRating.toFixed(1)) : 0;
  const genresArr = Array.isArray(entry?.genres)
    ? entry.genres.map((g) => String(g || '').trim()).filter(Boolean).slice(0, 12)
    : [];
  const genresJson = JSON.stringify(genresArr);
  const overview = String(entry?.overview ?? '').trim().slice(0, 400);
  const posterPath = String(entry?.posterPath ?? entry?.poster_path ?? '').trim();
  const backdropPath = String(entry?.backdropPath ?? entry?.backdrop_path ?? '').trim();
  const updatedAt = String(entry?.updatedAt ?? entry?.updated_at ?? '').trim() || new Date().toISOString();

  sqliteDb
    .prepare(
      `INSERT INTO media_metadata_cache (
         cache_key, tmdb_id, media_type, title, original_title, year,
         rating, genres_json, overview, poster_path, backdrop_path, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         tmdb_id = CASE WHEN excluded.tmdb_id != '' THEN excluded.tmdb_id ELSE media_metadata_cache.tmdb_id END,
         media_type = excluded.media_type,
         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE media_metadata_cache.title END,
         original_title = CASE WHEN excluded.original_title != '' THEN excluded.original_title ELSE media_metadata_cache.original_title END,
         year = CASE WHEN excluded.year != '' THEN excluded.year ELSE media_metadata_cache.year END,
         rating = CASE WHEN excluded.rating > 0 THEN excluded.rating ELSE media_metadata_cache.rating END,
         genres_json = CASE WHEN excluded.genres_json != '[]' THEN excluded.genres_json ELSE media_metadata_cache.genres_json END,
         overview = CASE WHEN excluded.overview != '' THEN excluded.overview ELSE media_metadata_cache.overview END,
         poster_path = CASE WHEN excluded.poster_path != '' THEN excluded.poster_path ELSE media_metadata_cache.poster_path END,
         backdrop_path = CASE WHEN excluded.backdrop_path != '' THEN excluded.backdrop_path ELSE media_metadata_cache.backdrop_path END,
         updated_at = excluded.updated_at`
    )
    .run(
      cacheKey,
      tmdbId,
      mediaType,
      title,
      originalTitle,
      year,
      rating,
      genresJson,
      overview,
      posterPath,
      backdropPath,
      updatedAt
    );

  return getMediaMetadataCache(sqliteDb, cacheKey, { ttlMs: 0 });
}
