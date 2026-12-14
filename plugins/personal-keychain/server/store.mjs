/**
 * Personal Keychain — Isolated SQLite Data Store, PIN Session Manager & Audit Logger.
 *
 * Operates exclusively on `pluginCtx.pluginDb` (`<DATA_DIR>/plugins/personal-keychain/personal-keychain.sqlite`)
 * with AES-256-GCM encryption backed by `<storage.baseDir>/.keychain.key`.
 */

import crypto from 'node:crypto';
import {
  decryptJson,
  encryptJson,
  extractDomain,
  generateId,
  hashPin,
  maskUsername,
  sha256Hex,
  validatePinFormat,
  verifyPinHash,
} from './crypto.mjs';

export const PINNED_MAX = 6;
export const PIN_MAX_FAILED_ATTEMPTS = 10;
export const PIN_LOCKOUT_MS = 15 * 60 * 1000;
export const DEFAULT_AUTO_LOCK_MINUTES = 15;
export const MAX_AUDIT_LOGS_RETAINED = 2000;

export const KEYCHAIN_CATEGORIES = Object.freeze([
  { id: 'login', label: '网站登录' },
  { id: 'ssh', label: '服务器 SSH' },
  { id: 'api_token', label: 'API 与 Token' },
  { id: 'license_recovery', label: '软件许可与恢复码' },
  { id: 'other', label: '其他' },
]);

export const VALID_CATEGORY_SET = new Set(KEYCHAIN_CATEGORIES.map((c) => c.id));
export const VALID_ICON_TYPE_SET = new Set(['auto', 'iconhub', 'url', 'emoji']);

export function normalizeIconType(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (VALID_ICON_TYPE_SET.has(s)) return s;
  return 'auto';
}

export function normalizeIconValue(iconType, rawValue) {
  const type = normalizeIconType(iconType);
  if (type === 'auto') return '';
  const val = String(rawValue ?? '').trim();
  if (!val) return '';
  if (type === 'emoji') {
    return val.slice(0, 16);
  }
  if (/[\x00-\x1f\x7f]/.test(val)) return '';
  if (type === 'iconhub') {
    if (val.startsWith('/') && !val.startsWith('//') && !val.includes('\\')) {
      return val.slice(0, 512);
    }
    if (/^https?:\/\//i.test(val)) {
      return val.slice(0, 1024);
    }
    return '';
  }
  if (type === 'url') {
    if (/^https?:\/\//i.test(val)) {
      return val.slice(0, 1024);
    }
    if (val.startsWith('/') && !val.startsWith('//') && !val.includes('\\')) {
      return val.slice(0, 512);
    }
    return '';
  }
  return '';
}

export const KEYCHAIN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS keychain_pin_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pin_hash TEXT NOT NULL DEFAULT '',
  pin_salt TEXT NOT NULL DEFAULT '',
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT NOT NULL DEFAULT '',
  auto_lock_minutes INTEGER NOT NULL DEFAULT 15,
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS keychain_pin_sessions (
  session_key TEXT PRIMARY KEY,
  actor TEXT NOT NULL DEFAULT 'admin',
  unlocked_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS keychain_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'login',
  site_url TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT '',
  username_preview TEXT NOT NULL DEFAULT '',
  secret_blob_enc TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  pin_order INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_keychain_items_category ON keychain_items(category, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_keychain_items_pinned ON keychain_items(pinned, pin_order ASC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_keychain_items_domain ON keychain_items(domain);

CREATE TABLE IF NOT EXISTS keychain_proposals (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL DEFAULT 'create',
  target_item_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'login',
  site_url TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT '',
  username_preview TEXT NOT NULL DEFAULT '',
  secret_blob_enc TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL DEFAULT '',
  requested_by_role TEXT NOT NULL DEFAULT 'chief',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  resolved_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_keychain_proposals_status ON keychain_proposals(status, created_at DESC);

CREATE TABLE IF NOT EXISTS keychain_leases (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_keychain_leases_item ON keychain_leases(item_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS keychain_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL DEFAULT '',
  item_title TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'admin',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_keychain_audit_item ON keychain_audit_logs(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_keychain_audit_created ON keychain_audit_logs(created_at DESC);
`;

function nowIso() {
  return new Date().toISOString();
}

function makeHttpError(statusCode, message, extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function normalizeCategory(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (VALID_CATEGORY_SET.has(s)) return s;
  return 'other';
}

export function normalizeTags(raw) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,，;；]/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const clean = String(item ?? '').trim().slice(0, 40);
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

export function normalizeCustomFields(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue;
    const label = String(f.label ?? '').trim().slice(0, 100);
    if (!label) continue;
    out.push({
      label,
      value: String(f.value ?? '').slice(0, 8192),
      sensitive: Boolean(f.sensitive),
    });
    if (out.length >= 30) break;
  }
  return out;
}

export function normalizeAutoLockMinutes(raw, fallback = DEFAULT_AUTO_LOCK_MINUTES) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(240, Math.max(1, Math.round(n)));
}

export const KEYCHAIN_SYNC_SOURCES_SQL = `
CREATE TABLE IF NOT EXISTS keychain_sync_sources (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  server_url TEXT NOT NULL DEFAULT '',
  auth_mode TEXT NOT NULL DEFAULT 'api_key',
  email TEXT NOT NULL DEFAULT '',
  tls_insecure INTEGER NOT NULL DEFAULT 0,
  auto_sync_enabled INTEGER NOT NULL DEFAULT 0,
  sync_interval_minutes INTEGER NOT NULL DEFAULT 360,
  credentials_enc TEXT NOT NULL DEFAULT '',
  last_sync_at TEXT NOT NULL DEFAULT '',
  last_sync_status TEXT NOT NULL DEFAULT '',
  last_sync_error TEXT NOT NULL DEFAULT '',
  last_sync_summary_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT ''
);
`;

export function ensureSyncSchema(pluginDb) {
  pluginDb.exec(KEYCHAIN_SYNC_SOURCES_SQL);
  const cols = new Set(
    pluginDb
      .prepare('PRAGMA table_info(keychain_items)')
      .all()
      .map((c) => String(c.name || '').toLowerCase())
  );
  if (!cols.has('external_source')) {
    pluginDb.exec("ALTER TABLE keychain_items ADD COLUMN external_source TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.has('external_id')) {
    pluginDb.exec("ALTER TABLE keychain_items ADD COLUMN external_id TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.has('icon_type')) {
    pluginDb.exec("ALTER TABLE keychain_items ADD COLUMN icon_type TEXT NOT NULL DEFAULT 'auto'");
  }
  if (!cols.has('icon_value')) {
    pluginDb.exec("ALTER TABLE keychain_items ADD COLUMN icon_value TEXT NOT NULL DEFAULT ''");
  }
  pluginDb.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_keychain_items_external_unique
    ON keychain_items(external_source, external_id)
    WHERE external_source != '' AND external_id != '';
  `);
}

export function ensureKeychainSchema(pluginDb) {
  pluginDb.exec(KEYCHAIN_SCHEMA_SQL);
  ensureSyncSchema(pluginDb);
}

/**
 * Derive an opaque per-session unlock key from the authenticated HTTP request context.
 */
export function deriveSessionIdentity(ctx) {
  const u = ctx?.user && typeof ctx.user === 'object' ? ctx.user : {};
  const a = ctx?.auth && typeof ctx.auth === 'object' ? ctx.auth : {};
  const rawKey =
    a.sessionId ||
    a.tokenHash ||
    u.sessionToken ||
    u.id ||
    a.username ||
    u.username ||
    'admin';
  const actor = String(u.username || a.username || u.id || 'admin').trim().slice(0, 64) || 'admin';
  return {
    sessionKey: sha256Hex(`personal-keychain-session:${String(rawKey)}`),
    actor,
  };
}

// ---------------------------------------------------------------------------
// Audit Logging (ZERO plaintext ever written!)
// ---------------------------------------------------------------------------

export function writeAuditLog(pluginDb, { itemId = '', itemTitle = '', action, actor = 'admin', detail = '' } = {}) {
  const ts = nowIso();
  pluginDb
    .prepare(
      `INSERT INTO keychain_audit_logs (item_id, item_title, action, actor, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      String(itemId || '').slice(0, 80),
      String(itemTitle || '').slice(0, 160),
      String(action || 'unknown').slice(0, 64),
      String(actor || 'admin').slice(0, 64),
      String(detail || '').slice(0, 400),
      ts
    );

  // Best-effort retention cap
  try {
    pluginDb
      .prepare(
        `DELETE FROM keychain_audit_logs
         WHERE id NOT IN (SELECT id FROM keychain_audit_logs ORDER BY id DESC LIMIT ?)`
      )
      .run(MAX_AUDIT_LOGS_RETAINED);
  } catch {
    // non-fatal
  }
}

export function listAuditLogs(pluginDb, { itemId = '', limit = 60 } = {}) {
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 60)));
  const cleanItemId = String(itemId || '').trim();
  const rows = cleanItemId
    ? pluginDb
        .prepare(
          `SELECT id, item_id, item_title, action, actor, detail, created_at
           FROM keychain_audit_logs
           WHERE item_id = ?
           ORDER BY id DESC
           LIMIT ?`
        )
        .all(cleanItemId, safeLimit)
    : pluginDb
        .prepare(
          `SELECT id, item_id, item_title, action, actor, detail, created_at
           FROM keychain_audit_logs
           ORDER BY id DESC
           LIMIT ?`
        )
        .all(safeLimit);

  return rows.map((r) => ({
    id: Number(r.id),
    itemId: r.item_id || '',
    itemTitle: r.item_title || '',
    action: r.action,
    actor: r.actor || 'admin',
    detail: r.detail || '',
    createdAt: r.created_at,
  }));
}

// ---------------------------------------------------------------------------
// Independent Secondary PIN Lock & Session State
// ---------------------------------------------------------------------------

function readPinStateRow(pluginDb) {
  return pluginDb.prepare('SELECT * FROM keychain_pin_state WHERE id = 1 LIMIT 1').get() || null;
}

function pruneExpiredSessions(pluginDb, nowStr = nowIso()) {
  pluginDb.prepare('DELETE FROM keychain_pin_sessions WHERE expires_at <= ?').run(nowStr);
}

function upsertUnlockedSession(pluginDb, sessionKey, actor, autoLockMinutes) {
  const now = Date.now();
  const nowStr = new Date(now).toISOString();
  const expiresAt = new Date(now + autoLockMinutes * 60 * 1000).toISOString();
  pluginDb
    .prepare(
      `INSERT INTO keychain_pin_sessions (session_key, actor, unlocked_at, expires_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_key) DO UPDATE SET
         actor = excluded.actor,
         unlocked_at = excluded.unlocked_at,
         expires_at = excluded.expires_at,
         last_seen_at = excluded.last_seen_at`
    )
    .run(sessionKey, actor, nowStr, expiresAt, nowStr);
  return expiresAt;
}

export function getLockStatus(pluginDb, sessionKey, { touchSession = false } = {}) {
  const now = Date.now();
  const nowStr = new Date(now).toISOString();
  pruneExpiredSessions(pluginDb, nowStr);

  const state = readPinStateRow(pluginDb);
  const pinConfigured = Boolean(state && state.pin_hash && state.pin_salt);
  const autoLockMinutes = normalizeAutoLockMinutes(state?.auto_lock_minutes, DEFAULT_AUTO_LOCK_MINUTES);

  let lockedUntil = null;
  let failedAttempts = Number(state?.failed_attempts || 0);
  if (state?.locked_until) {
    const lockMs = Date.parse(state.locked_until);
    if (Number.isFinite(lockMs) && lockMs > now) {
      lockedUntil = state.locked_until;
    } else {
      // Lockout window elapsed: clear stale lockout
      failedAttempts = 0;
      pluginDb
        .prepare("UPDATE keychain_pin_state SET failed_attempts = 0, locked_until = '' WHERE id = 1")
        .run();
    }
  }

  const remainingAttempts = lockedUntil
    ? 0
    : Math.max(0, PIN_MAX_FAILED_ATTEMPTS - failedAttempts);

  let unlocked = false;
  let expiresAt = null;
  if (pinConfigured && sessionKey) {
    const sess = pluginDb
      .prepare('SELECT session_key, expires_at FROM keychain_pin_sessions WHERE session_key = ? AND expires_at > ? LIMIT 1')
      .get(sessionKey, nowStr);
    if (sess) {
      unlocked = true;
      expiresAt = sess.expires_at;
      if (touchSession) {
        const nextExp = new Date(now + autoLockMinutes * 60 * 1000).toISOString();
        pluginDb
          .prepare('UPDATE keychain_pin_sessions SET expires_at = ?, last_seen_at = ? WHERE session_key = ?')
          .run(nextExp, nowStr, sessionKey);
        expiresAt = nextExp;
      }
    }
  }

  return {
    ok: true,
    pinConfigured,
    unlocked,
    expiresAt,
    autoLockMinutes,
    lockedUntil,
    remainingAttempts,
  };
}

export function setupPin(pluginDb, sessionKey, actor, { pin, confirmPin, autoLockMinutes } = {}) {
  const existing = readPinStateRow(pluginDb);
  if (existing && existing.pin_hash && existing.pin_salt) {
    throw makeHttpError(409, '钥匙串二级密码已设置，如需更改请使用修改密码功能');
  }
  if (!validatePinFormat(pin)) {
    throw makeHttpError(400, '二级密码长度须为 4 至 64 位，且不能包含控制字符');
  }
  if (confirmPin !== undefined && confirmPin !== pin) {
    throw makeHttpError(400, '两次输入的二级密码不一致');
  }

  const mins = normalizeAutoLockMinutes(autoLockMinutes, DEFAULT_AUTO_LOCK_MINUTES);
  const { salt, hash } = hashPin(pin);
  const ts = nowIso();

  pluginDb
    .prepare(
      `INSERT INTO keychain_pin_state (id, pin_hash, pin_salt, failed_attempts, locked_until, auto_lock_minutes, updated_at)
       VALUES (1, ?, ?, 0, '', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         pin_hash = excluded.pin_hash,
         pin_salt = excluded.pin_salt,
         failed_attempts = 0,
         locked_until = '',
         auto_lock_minutes = excluded.auto_lock_minutes,
         updated_at = excluded.updated_at`
    )
    .run(hash, salt, mins, ts);

  upsertUnlockedSession(pluginDb, sessionKey, actor, mins);
  writeAuditLog(pluginDb, {
    action: 'pin_setup',
    actor,
    detail: `设置个人钥匙串独立二级密码（自动锁定 ${mins} 分钟）`,
  });

  return getLockStatus(pluginDb, sessionKey);
}

function assertNotLockedOut(pluginDb, state) {
  const now = Date.now();
  if (state?.locked_until) {
    const lockMs = Date.parse(state.locked_until);
    if (Number.isFinite(lockMs) && lockMs > now) {
      const waitMin = Math.max(1, Math.ceil((lockMs - now) / 60000));
      throw makeHttpError(429, `二级密码连续错误次数过多，已锁定，请 ${waitMin} 分钟后再试`, {
        remainingAttempts: 0,
        lockedUntil: state.locked_until,
      });
    }
    pluginDb
      .prepare("UPDATE keychain_pin_state SET failed_attempts = 0, locked_until = '' WHERE id = 1")
      .run();
    return 0;
  }
  return Number(state?.failed_attempts || 0);
}

function recordPinFailure(pluginDb, actor, prevFailed, actionLabel = 'pin_unlock_failed') {
  const nextFailed = prevFailed + 1;
  const ts = nowIso();
  if (nextFailed >= PIN_MAX_FAILED_ATTEMPTS) {
    const lockedUntil = new Date(Date.now() + PIN_LOCKOUT_MS).toISOString();
    pluginDb
      .prepare('UPDATE keychain_pin_state SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = 1')
      .run(nextFailed, lockedUntil, ts);
    writeAuditLog(pluginDb, {
      action: 'pin_lockout',
      actor,
      detail: `二级密码连续错误 ${nextFailed} 次，触发 15 分钟锁定`,
    });
    throw makeHttpError(429, '二级密码错误次数过多，钥匙串已临时锁定 15 分钟', {
      remainingAttempts: 0,
      lockedUntil,
    });
  }

  pluginDb
    .prepare('UPDATE keychain_pin_state SET failed_attempts = ?, updated_at = ? WHERE id = 1')
    .run(nextFailed, ts);
  const remainingAttempts = PIN_MAX_FAILED_ATTEMPTS - nextFailed;
  writeAuditLog(pluginDb, {
    action: actionLabel,
    actor,
    detail: `二级密码验证失败（剩余 ${remainingAttempts} 次机会）`,
  });
  throw makeHttpError(401, `二级密码错误，还可尝试 ${remainingAttempts} 次`, {
    remainingAttempts,
    lockedUntil: null,
  });
}

export function unlockPin(pluginDb, sessionKey, actor, { pin } = {}) {
  const state = readPinStateRow(pluginDb);
  if (!state || !state.pin_hash || !state.pin_salt) {
    throw makeHttpError(400, '尚未设置钥匙串二级密码，请先初始化设置');
  }
  const prevFailed = assertNotLockedOut(pluginDb, state);

  if (typeof pin !== 'string' || !pin) {
    throw makeHttpError(400, '请输入二级密码');
  }

  const matched = verifyPinHash(pin, state.pin_salt, state.pin_hash);
  if (!matched) {
    recordPinFailure(pluginDb, actor, prevFailed, 'pin_unlock_failed');
  }

  const mins = normalizeAutoLockMinutes(state.auto_lock_minutes, DEFAULT_AUTO_LOCK_MINUTES);
  pluginDb
    .prepare("UPDATE keychain_pin_state SET failed_attempts = 0, locked_until = '', updated_at = ? WHERE id = 1")
    .run(nowIso());
  upsertUnlockedSession(pluginDb, sessionKey, actor, mins);

  writeAuditLog(pluginDb, {
    action: 'pin_unlock',
    actor,
    detail: `解锁个人钥匙串（有效 ${mins} 分钟）`,
  });

  return getLockStatus(pluginDb, sessionKey);
}

export function lockSession(pluginDb, sessionKey, actor) {
  pluginDb.prepare('DELETE FROM keychain_pin_sessions WHERE session_key = ?').run(sessionKey);
  writeAuditLog(pluginDb, {
    action: 'pin_lock',
    actor,
    detail: '手动锁定个人钥匙串',
  });
  return { ok: true, unlocked: false };
}

export function changePin(pluginDb, sessionKey, actor, { currentPin, newPin, confirmPin, autoLockMinutes } = {}) {
  const state = readPinStateRow(pluginDb);
  if (!state || !state.pin_hash || !state.pin_salt) {
    throw makeHttpError(400, '尚未设置钥匙串二级密码，请先初始化设置');
  }
  const prevFailed = assertNotLockedOut(pluginDb, state);

  if (typeof currentPin !== 'string' || !currentPin) {
    throw makeHttpError(400, '请输入当前二级密码');
  }
  if (!verifyPinHash(currentPin, state.pin_salt, state.pin_hash)) {
    recordPinFailure(pluginDb, actor, prevFailed, 'pin_change_failed');
  }

  const wantsNewPin = typeof newPin === 'string' && newPin.length > 0;
  let nextSalt = state.pin_salt;
  let nextHash = state.pin_hash;
  if (wantsNewPin) {
    if (!validatePinFormat(newPin)) {
      throw makeHttpError(400, '新二级密码长度须为 4 至 64 位，且不能包含控制字符');
    }
    if (confirmPin !== undefined && confirmPin !== newPin) {
      throw makeHttpError(400, '两次输入的新二级密码不一致');
    }
    const hashed = hashPin(newPin);
    nextSalt = hashed.salt;
    nextHash = hashed.hash;
  }

  const nextMins =
    autoLockMinutes !== undefined
      ? normalizeAutoLockMinutes(autoLockMinutes, DEFAULT_AUTO_LOCK_MINUTES)
      : normalizeAutoLockMinutes(state.auto_lock_minutes, DEFAULT_AUTO_LOCK_MINUTES);

  pluginDb
    .prepare(
      `UPDATE keychain_pin_state
       SET pin_hash = ?, pin_salt = ?, failed_attempts = 0, locked_until = '', auto_lock_minutes = ?, updated_at = ?
       WHERE id = 1`
    )
    .run(nextHash, nextSalt, nextMins, nowIso());

  // Invalidate other sessions when PIN changes
  if (wantsNewPin) {
    pluginDb.prepare('DELETE FROM keychain_pin_sessions WHERE session_key != ?').run(sessionKey);
  }
  upsertUnlockedSession(pluginDb, sessionKey, actor, nextMins);

  writeAuditLog(pluginDb, {
    action: 'pin_change',
    actor,
    detail: wantsNewPin
      ? `修改二级密码并更新自动锁定为 ${nextMins} 分钟`
      : `更新自动锁定时间为 ${nextMins} 分钟`,
  });

  return getLockStatus(pluginDb, sessionKey);
}

// ---------------------------------------------------------------------------
// Item Mapping (ZERO plaintext in metadata responses!)
// ---------------------------------------------------------------------------

function inspectPayloadFlags(masterKey, secretBlobEnc) {
  try {
    const payload = decryptJson(masterKey, secretBlobEnc);
    const customFields = Array.isArray(payload?.customFields) ? payload.customFields : [];
    return {
      hasSecret: Boolean(payload?.secret),
      hasSecondarySecret: Boolean(payload?.secondarySecret),
      hasNotes: Boolean(payload?.notes),
      customFieldNames: customFields.map((f) => String(f?.label || '').trim()).filter(Boolean),
      customFieldsMeta: customFields
        .filter((f) => f && String(f.label || '').trim())
        .map((f) => ({ label: String(f.label).trim(), sensitive: Boolean(f.sensitive) })),
    };
  } catch {
    return {
      hasSecret: false,
      hasSecondarySecret: false,
      hasNotes: false,
      customFieldNames: [],
      customFieldsMeta: [],
    };
  }
}

export function mapItemMeta(row, masterKey = null) {
  if (!row) return null;
  const flags = masterKey ? inspectPayloadFlags(masterKey, row.secret_blob_enc) : { hasSecret: true, hasSecondarySecret: false };
  const tags = safeJsonParse(row.tags_json, []);
  return {
    id: row.id,
    title: row.title,
    category: row.category || 'other',
    siteUrl: row.site_url || '',
    domain: row.domain || '',
    usernamePreview: row.username_preview || '',
    hasSecret: flags.hasSecret,
    hasSecondarySecret: flags.hasSecondarySecret,
    tags: Array.isArray(tags) ? tags : [],
    pinned: Boolean(row.pinned),
    pinOrder: Number(row.pin_order || 0),
    source: row.source || 'manual',
    externalSource: row.external_source || '',
    externalId: row.external_id || '',
    iconType: normalizeIconType(row.icon_type || 'auto'),
    iconValue: String(row.icon_value || ''),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at || '',
  };
}

function countPinnedItems(pluginDb, excludeItemId = '') {
  const row = excludeItemId
    ? pluginDb.prepare('SELECT COUNT(*) AS cnt FROM keychain_items WHERE pinned = 1 AND id != ?').get(excludeItemId)
    : pluginDb.prepare('SELECT COUNT(*) AS cnt FROM keychain_items WHERE pinned = 1').get();
  return Number(row?.cnt || 0);
}

function nextPinOrder(pluginDb) {
  const row = pluginDb.prepare('SELECT COALESCE(MAX(pin_order), 0) AS mx FROM keychain_items WHERE pinned = 1').get();
  return Number(row?.mx || 0) + 1;
}

// ---------------------------------------------------------------------------
// Summary, Anti-Peep Search, CRUD & Reveal
// ---------------------------------------------------------------------------

export function getSummary(pluginDb, masterKey) {
  const totalRow = pluginDb.prepare('SELECT COUNT(*) AS cnt FROM keychain_items').get();
  const totalCount = Number(totalRow?.cnt || 0);

  const pendingRow = pluginDb
    .prepare("SELECT COUNT(*) AS cnt FROM keychain_proposals WHERE status = 'pending'")
    .get();
  const pendingProposalCount = Number(pendingRow?.cnt || 0);

  const catRows = pluginDb
    .prepare('SELECT category, COUNT(*) AS cnt FROM keychain_items GROUP BY category')
    .all();
  const countMap = new Map(catRows.map((r) => [String(r.category || 'other'), Number(r.cnt || 0)]));

  const categories = KEYCHAIN_CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    count: countMap.get(c.id) || 0,
  }));

  const pinnedRows = pluginDb
    .prepare(
      `SELECT * FROM keychain_items
       WHERE pinned = 1
       ORDER BY pin_order ASC, updated_at DESC
       LIMIT ?`
    )
    .all(PINNED_MAX);

  const bitwardenSync = getSyncSourceSummaryLite(pluginDb, 'bitwarden');

  return {
    ok: true,
    totalCount,
    pinnedMax: PINNED_MAX,
    pendingProposalCount,
    categories,
    pinnedItems: pinnedRows.map((r) => mapItemMeta(r, masterKey)),
    bitwardenSync,
  };
}

export function searchItems(
  pluginDb,
  masterKey,
  { q = '', category = '', tag = '', pinnedOnly = false, limit = 40, allowUnfiltered = false } = {}
) {
  const cleanQ = String(q ?? '').trim().toLowerCase();
  const cleanCat = String(category ?? '').trim().toLowerCase();
  const cleanTag = String(tag ?? '').trim().toLowerCase();
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(Number(limit) || 40)));

  if (!allowUnfiltered && !pinnedOnly && !cleanQ && !cleanCat && !cleanTag) {
    return {
      ok: true,
      items: [],
      totalMatched: 0,
      antiPeepGuarded: true,
    };
  }

  let rows = pluginDb
    .prepare('SELECT * FROM keychain_items ORDER BY pinned DESC, pin_order ASC, updated_at DESC')
    .all();

  if (pinnedOnly) {
    rows = rows.filter((r) => Number(r.pinned) === 1);
  }
  if (cleanCat && cleanCat !== 'all') {
    rows = rows.filter((r) => String(r.category || '').toLowerCase() === cleanCat);
  }
  if (cleanTag) {
    rows = rows.filter((r) => {
      const tags = safeJsonParse(r.tags_json, []);
      return Array.isArray(tags) && tags.some((t) => String(t).toLowerCase() === cleanTag);
    });
  }
  if (cleanQ) {
    rows = rows.filter((r) => {
      const tags = safeJsonParse(r.tags_json, []);
      const hay = [
        r.title,
        r.domain,
        r.site_url,
        r.username_preview,
        ...(Array.isArray(tags) ? tags : []),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(cleanQ);
    });
  }

  const totalMatched = rows.length;
  const items = rows.slice(0, safeLimit).map((r) => mapItemMeta(r, masterKey));
  return {
    ok: true,
    items,
    totalMatched,
  };
}

export function getItemDetail(pluginDb, masterKey, itemId) {
  const id = String(itemId || '').trim();
  const row = pluginDb.prepare('SELECT * FROM keychain_items WHERE id = ? LIMIT 1').get(id);
  if (!row) return null;
  const flags = inspectPayloadFlags(masterKey, row.secret_blob_enc);
  const meta = mapItemMeta(row, masterKey);
  return {
    ...meta,
    hasSecret: flags.hasSecret,
    hasSecondarySecret: flags.hasSecondarySecret,
    hasNotes: flags.hasNotes,
    customFieldNames: flags.customFieldNames,
    customFieldsMeta: flags.customFieldsMeta,
  };
}

export function createItem(pluginDb, masterKey, input = {}, { actor = 'admin', source = 'manual' } = {}) {
  const title = String(input.title ?? '').trim().slice(0, 160);
  if (!title) {
    throw makeHttpError(400, '条目标题不能为空');
  }

  const pinned = Boolean(input.pinned);
  if (pinned && countPinnedItems(pluginDb) >= PINNED_MAX) {
    throw makeHttpError(400, `首页固定常用最多 ${PINNED_MAX} 条，请先取消其他固定条目后再添加`);
  }

  const category = normalizeCategory(input.category || 'login');
  const siteUrl = String(input.siteUrl ?? '').trim().slice(0, 1024);
  const domain = extractDomain(siteUrl);
  const username = String(input.username ?? '').trim().slice(0, 512);
  const secret = String(input.secret ?? '');
  const secondarySecret = String(input.secondarySecret ?? '');
  const notes = String(input.notes ?? '').slice(0, 32000);
  const customFields = normalizeCustomFields(input.customFields);
  const tags = normalizeTags(input.tags);
  const iconType = normalizeIconType(input.iconType ?? 'auto');
  const iconValue = normalizeIconValue(iconType, input.iconValue ?? '');
  const externalSource = String(input.externalSource ?? '').trim().slice(0, 40);
  const externalId = String(input.externalId ?? '').trim().slice(0, 160);

  const secretBlobEnc = encryptJson(masterKey, {
    username,
    secret,
    secondarySecret,
    notes,
    customFields,
  });

  const id = generateId('kc');
  const ts = nowIso();
  const pinOrder = pinned ? nextPinOrder(pluginDb) : 0;

  pluginDb
    .prepare(
      `INSERT INTO keychain_items (
         id, title, category, site_url, domain, username_preview,
         secret_blob_enc, tags_json, pinned, pin_order, source,
         external_source, external_id, icon_type, icon_value,
         created_at, updated_at, last_used_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`
    )
    .run(
      id,
      title,
      category,
      siteUrl,
      domain,
      maskUsername(username),
      secretBlobEnc,
      JSON.stringify(tags),
      pinned ? 1 : 0,
      pinOrder,
      String(source || 'manual').slice(0, 40),
      externalSource,
      externalId,
      iconType,
      iconValue,
      ts,
      ts
    );

  writeAuditLog(pluginDb, {
    itemId: id,
    itemTitle: title,
    action: 'create',
    actor,
    detail: `新增条目（分类：${category}，来源：${source}）`,
  });

  return getItemDetail(pluginDb, masterKey, id);
}

export function updateItem(pluginDb, masterKey, itemId, input = {}, { actor = 'admin' } = {}) {
  const id = String(itemId || '').trim();
  const existing = pluginDb.prepare('SELECT * FROM keychain_items WHERE id = ? LIMIT 1').get(id);
  if (!existing) return null;

  const currentPayload = decryptJson(masterKey, existing.secret_blob_enc);

  const title = input.title !== undefined ? String(input.title).trim().slice(0, 160) : existing.title;
  if (!title) {
    throw makeHttpError(400, '条目标题不能为空');
  }

  const nextPinned = input.pinned !== undefined ? Boolean(input.pinned) : Boolean(existing.pinned);
  if (nextPinned && !existing.pinned && countPinnedItems(pluginDb, id) >= PINNED_MAX) {
    throw makeHttpError(400, `首页固定常用最多 ${PINNED_MAX} 条，请先取消其他固定条目`);
  }

  const category = input.category !== undefined ? normalizeCategory(input.category) : existing.category;
  const siteUrl = input.siteUrl !== undefined ? String(input.siteUrl).trim().slice(0, 1024) : existing.site_url;
  const domain = extractDomain(siteUrl);
  const tags = input.tags !== undefined ? normalizeTags(input.tags) : safeJsonParse(existing.tags_json, []);
  const nextIconType =
    input.iconType !== undefined
      ? normalizeIconType(input.iconType)
      : normalizeIconType(existing.icon_type || 'auto');
  const nextIconValue =
    input.iconType !== undefined || input.iconValue !== undefined
      ? normalizeIconValue(
          nextIconType,
          input.iconValue !== undefined ? input.iconValue : existing.icon_value || ''
        )
      : String(existing.icon_value || '');

  const username =
    input.username !== undefined ? String(input.username).trim().slice(0, 512) : String(currentPayload.username || '');

  // Preserve existing secret when omitted or when keepSecret=true and blank
  const secret =
    input.secret === undefined || (input.keepSecret === true && String(input.secret) === '')
      ? String(currentPayload.secret || '')
      : String(input.secret);

  const secondarySecret =
    input.secondarySecret === undefined ||
    (input.keepSecondarySecret === true && String(input.secondarySecret) === '')
      ? String(currentPayload.secondarySecret || '')
      : String(input.secondarySecret);

  const notes =
    input.notes !== undefined ? String(input.notes).slice(0, 32000) : String(currentPayload.notes || '');

  const customFields =
    input.customFields !== undefined
      ? normalizeCustomFields(input.customFields)
      : Array.isArray(currentPayload.customFields)
        ? currentPayload.customFields
        : [];

  const secretBlobEnc = encryptJson(masterKey, {
    username,
    secret,
    secondarySecret,
    notes,
    customFields,
  });

  const pinOrder = nextPinned ? (existing.pinned ? Number(existing.pin_order || 1) : nextPinOrder(pluginDb)) : 0;
  const ts = nowIso();

  pluginDb
    .prepare(
      `UPDATE keychain_items
       SET title = ?, category = ?, site_url = ?, domain = ?, username_preview = ?,
           secret_blob_enc = ?, tags_json = ?, pinned = ?, pin_order = ?,
           icon_type = ?, icon_value = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      title,
      category,
      siteUrl,
      domain,
      maskUsername(username),
      secretBlobEnc,
      JSON.stringify(tags),
      nextPinned ? 1 : 0,
      pinOrder,
      nextIconType,
      nextIconValue,
      ts,
      id
    );

  writeAuditLog(pluginDb, {
    itemId: id,
    itemTitle: title,
    action: 'update',
    actor,
    detail: `更新条目（分类：${category}）`,
  });

  return getItemDetail(pluginDb, masterKey, id);
}

export function deleteItem(pluginDb, itemId, { actor = 'admin' } = {}) {
  const id = String(itemId || '').trim();
  const existing = pluginDb.prepare('SELECT id, title FROM keychain_items WHERE id = ? LIMIT 1').get(id);
  if (!existing) return false;
  pluginDb.prepare('DELETE FROM keychain_items WHERE id = ?').run(id);
  pluginDb.prepare('DELETE FROM keychain_leases WHERE item_id = ?').run(id);
  writeAuditLog(pluginDb, {
    itemId: id,
    itemTitle: existing.title,
    action: 'delete',
    actor,
    detail: '删除钥匙串条目',
  });
  return true;
}

export function setItemPinned(pluginDb, masterKey, itemId, pinned, { actor = 'admin' } = {}) {
  const id = String(itemId || '').trim();
  const existing = pluginDb.prepare('SELECT * FROM keychain_items WHERE id = ? LIMIT 1').get(id);
  if (!existing) return null;

  const targetPinned = Boolean(pinned);
  if (targetPinned && !existing.pinned && countPinnedItems(pluginDb, id) >= PINNED_MAX) {
    throw makeHttpError(400, `首页固定常用最多 ${PINNED_MAX} 条，请先取消其他固定条目`);
  }

  const pinOrder = targetPinned ? (existing.pinned ? Number(existing.pin_order || 1) : nextPinOrder(pluginDb)) : 0;
  pluginDb
    .prepare('UPDATE keychain_items SET pinned = ?, pin_order = ?, updated_at = ? WHERE id = ?')
    .run(targetPinned ? 1 : 0, pinOrder, nowIso(), id);

  writeAuditLog(pluginDb, {
    itemId: id,
    itemTitle: existing.title,
    action: targetPinned ? 'pin' : 'unpin',
    actor,
    detail: targetPinned ? '固定至首页常用区' : '从首页常用区取消固定',
  });

  return getItemDetail(pluginDb, masterKey, id);
}

export function revealItem(pluginDb, masterKey, itemId, { field = 'all', reason = 'view', actor = 'admin' } = {}) {
  const id = String(itemId || '').trim();
  const existing = pluginDb.prepare('SELECT * FROM keychain_items WHERE id = ? LIMIT 1').get(id);
  if (!existing) return null;

  const payload = decryptJson(masterKey, existing.secret_blob_enc);
  const ts = nowIso();
  pluginDb.prepare('UPDATE keychain_items SET last_used_at = ? WHERE id = ?').run(ts, id);

  const normalizedReason = String(reason || 'view').trim().toLowerCase() === 'copy' ? 'copy' : 'reveal';
  const normalizedField = ['all', 'username', 'secret', 'secondarySecret', 'notes', 'customFields'].includes(
    String(field || 'all')
  )
    ? String(field || 'all')
    : 'all';

  writeAuditLog(pluginDb, {
    itemId: id,
    itemTitle: existing.title,
    action: normalizedReason,
    actor,
    detail: `${normalizedReason === 'copy' ? '复制' : '查看'}字段：${normalizedField}`,
  });

  const fullData = {
    username: String(payload.username || ''),
    secret: String(payload.secret || ''),
    secondarySecret: String(payload.secondarySecret || ''),
    notes: String(payload.notes || ''),
    customFields: Array.isArray(payload.customFields) ? payload.customFields : [],
  };

  const data =
    normalizedField === 'all'
      ? fullData
      : {
          [normalizedField]: fullData[normalizedField],
        };

  return {
    ok: true,
    ttlSec: 15,
    field: normalizedField,
    data,
  };
}

/**
 * Internal-only helper for zero-plaintext server-side broker (NEVER exposed to HTTP/MCP responses).
 */
export function getItemRawForBroker(pluginDb, masterKey, itemId) {
  const id = String(itemId || '').trim();
  const row = pluginDb.prepare('SELECT * FROM keychain_items WHERE id = ? LIMIT 1').get(id);
  if (!row) return null;
  const payload = decryptJson(masterKey, row.secret_blob_enc);
  return {
    row,
    payload: {
      username: String(payload.username || ''),
      secret: String(payload.secret || ''),
      secondarySecret: String(payload.secondarySecret || ''),
      notes: String(payload.notes || ''),
      customFields: Array.isArray(payload.customFields) ? payload.customFields : [],
    },
  };
}

export function touchItemLastUsed(pluginDb, itemId) {
  pluginDb.prepare('UPDATE keychain_items SET last_used_at = ? WHERE id = ?').run(nowIso(), String(itemId || ''));
}

// ---------------------------------------------------------------------------
// Agent Proposals (Zero-Plaintext Staging Until User Approves in Keychain UI)
// ---------------------------------------------------------------------------

function mapProposalRow(row) {
  if (!row) return null;
  const tags = safeJsonParse(row.tags_json, []);
  return {
    id: row.id,
    action: row.action || 'create',
    targetItemId: row.target_item_id || '',
    title: row.title,
    category: row.category || 'login',
    siteUrl: row.site_url || '',
    domain: row.domain || '',
    usernamePreview: row.username_preview || '',
    tags: Array.isArray(tags) ? tags : [],
    reason: row.reason || '',
    requestedByRole: row.requested_by_role || 'chief',
    status: row.status || 'pending',
    createdAt: row.created_at,
    resolvedAt: row.resolved_at || '',
  };
}

export function createProposal(pluginDb, masterKey, input = {}, { requestedByRole = 'chief' } = {}) {
  const title = String(input.title ?? '').trim().slice(0, 160);
  if (!title) {
    throw makeHttpError(400, '提案标题不能为空');
  }
  const action = String(input.action || 'create').trim().toLowerCase() === 'update' ? 'update' : 'create';
  const targetItemId = String(input.targetItemId || '').trim();
  if (action === 'update' && !targetItemId) {
    throw makeHttpError(400, '更新提案必须指定 targetItemId');
  }

  const category = normalizeCategory(input.category || 'login');
  const siteUrl = String(input.siteUrl ?? '').trim().slice(0, 1024);
  const domain = extractDomain(siteUrl);
  const username = String(input.username ?? '').trim().slice(0, 512);
  const secret = String(input.secret ?? '');
  const secondarySecret = String(input.secondarySecret ?? '');
  const notes = String(input.notes ?? '').slice(0, 32000);
  const customFields = normalizeCustomFields(input.customFields);
  const tags = normalizeTags(input.tags);
  const reason = String(input.reason ?? '').trim().slice(0, 400);
  const role = String(requestedByRole || 'chief').trim().slice(0, 40) || 'chief';

  const secretBlobEnc = encryptJson(masterKey, {
    username,
    secret,
    secondarySecret,
    notes,
    customFields,
  });

  const id = generateId('kcp');
  const ts = nowIso();

  pluginDb
    .prepare(
      `INSERT INTO keychain_proposals (
         id, action, target_item_id, title, category, site_url, domain,
         username_preview, secret_blob_enc, tags_json, reason,
         requested_by_role, status, created_at, resolved_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, '')`
    )
    .run(
      id,
      action,
      targetItemId,
      title,
      category,
      siteUrl,
      domain,
      maskUsername(username),
      secretBlobEnc,
      JSON.stringify(tags),
      reason,
      role,
      ts
    );

  writeAuditLog(pluginDb, {
    itemId: targetItemId || id,
    itemTitle: title,
    action: 'mcp_propose_save',
    actor: `agent:${role}`,
    detail: `提交${action === 'update' ? '更新' : '新增'}提案（等待用户在钥匙串页面确认）`,
  });

  const row = pluginDb.prepare('SELECT * FROM keychain_proposals WHERE id = ? LIMIT 1').get(id);
  return mapProposalRow(row);
}

export function listProposals(pluginDb, { status = 'pending' } = {}) {
  const cleanStatus = String(status || 'pending').trim().toLowerCase();
  const rows =
    cleanStatus === 'all'
      ? pluginDb.prepare('SELECT * FROM keychain_proposals ORDER BY created_at DESC LIMIT 100').all()
      : pluginDb
          .prepare('SELECT * FROM keychain_proposals WHERE status = ? ORDER BY created_at DESC LIMIT 100')
          .all(cleanStatus);
  return rows.map(mapProposalRow);
}

export function approveProposal(pluginDb, masterKey, proposalId, { actor = 'admin' } = {}) {
  const id = String(proposalId || '').trim();
  const prop = pluginDb.prepare('SELECT * FROM keychain_proposals WHERE id = ? LIMIT 1').get(id);
  if (!prop) return null;
  if (prop.status !== 'pending') {
    throw makeHttpError(409, `该提案状态为 ${prop.status}，无法重复确认`);
  }

  const payload = decryptJson(masterKey, prop.secret_blob_enc);
  const tags = safeJsonParse(prop.tags_json, []);
  let item = null;

  if (prop.action === 'update' && prop.target_item_id) {
    item = updateItem(
      pluginDb,
      masterKey,
      prop.target_item_id,
      {
        title: prop.title,
        category: prop.category,
        siteUrl: prop.site_url,
        tags,
        username: payload.username !== '' ? payload.username : undefined,
        secret: payload.secret !== '' ? payload.secret : undefined,
        secondarySecret: payload.secondarySecret !== '' ? payload.secondarySecret : undefined,
        notes: payload.notes !== '' ? payload.notes : undefined,
        customFields: Array.isArray(payload.customFields) && payload.customFields.length > 0 ? payload.customFields : undefined,
      },
      { actor }
    );
    if (!item) {
      throw makeHttpError(404, '提案指向的原条目已不存在');
    }
  } else {
    item = createItem(
      pluginDb,
      masterKey,
      {
        title: prop.title,
        category: prop.category,
        siteUrl: prop.site_url,
        tags,
        username: payload.username || '',
        secret: payload.secret || '',
        secondarySecret: payload.secondarySecret || '',
        notes: payload.notes || '',
        customFields: payload.customFields || [],
      },
      { actor, source: `proposal:${prop.requested_by_role || 'agent'}` }
    );
  }

  const ts = nowIso();
  pluginDb
    .prepare("UPDATE keychain_proposals SET status = 'approved', secret_blob_enc = '', resolved_at = ? WHERE id = ?")
    .run(ts, id);

  writeAuditLog(pluginDb, {
    itemId: item.id,
    itemTitle: item.title,
    action: 'proposal_approve',
    actor,
    detail: `批准来自 ${prop.requested_by_role} 的提案 ${id}`,
  });

  const updatedProp = pluginDb.prepare('SELECT * FROM keychain_proposals WHERE id = ? LIMIT 1').get(id);
  return {
    proposal: mapProposalRow(updatedProp),
    item,
  };
}

export function rejectProposal(pluginDb, proposalId, { actor = 'admin' } = {}) {
  const id = String(proposalId || '').trim();
  const prop = pluginDb.prepare('SELECT * FROM keychain_proposals WHERE id = ? LIMIT 1').get(id);
  if (!prop) return null;
  if (prop.status !== 'pending') {
    throw makeHttpError(409, `该提案状态为 ${prop.status}，无法拒绝`);
  }

  const ts = nowIso();
  pluginDb
    .prepare("UPDATE keychain_proposals SET status = 'rejected', secret_blob_enc = '', resolved_at = ? WHERE id = ?")
    .run(ts, id);

  writeAuditLog(pluginDb, {
    itemId: prop.target_item_id || id,
    itemTitle: prop.title,
    action: 'proposal_reject',
    actor,
    detail: `拒绝来自 ${prop.requested_by_role} 的提案 ${id} 并清除暂存密文`,
  });

  const updatedProp = pluginDb.prepare('SELECT * FROM keychain_proposals WHERE id = ? LIMIT 1').get(id);
  return mapProposalRow(updatedProp);
}

// ---------------------------------------------------------------------------
// Short-Lived Single-Use Leases (Guardian-only MCP)
// ---------------------------------------------------------------------------

export function createItemLease(pluginDb, { itemId, itemTitle, roleId, purpose = '', ttlSec = 60 } = {}) {
  const clampedTtl = Math.min(120, Math.max(10, Math.trunc(Number(ttlSec) || 60)));
  const leaseId = generateId('kcl');
  const leaseToken = `kclt_${crypto.randomBytes(24).toString('base64url')}`;
  const tokenHash = sha256Hex(leaseToken);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + clampedTtl * 1000).toISOString();

  pluginDb
    .prepare(
      `INSERT INTO keychain_leases (id, item_id, role_id, purpose, token_hash, expires_at, consumed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', ?)`
    )
    .run(
      leaseId,
      String(itemId),
      String(roleId || 'guardian'),
      String(purpose || '').slice(0, 300),
      tokenHash,
      expiresAt,
      createdAt
    );

  writeAuditLog(pluginDb, {
    itemId,
    itemTitle,
    action: 'mcp_lease_issue',
    actor: `agent:${roleId || 'guardian'}`,
    detail: `签发一次性临时租约（${clampedTtl}s，用途：${String(purpose || '').slice(0, 120)}）`,
  });

  return {
    leaseId,
    leaseToken,
    itemId,
    itemTitle,
    roleId: String(roleId || 'guardian'),
    purpose: String(purpose || '').slice(0, 300),
    ttlSec: clampedTtl,
    expiresAt,
    singleUse: true,
  };
}

// ---------------------------------------------------------------------------
// External Sync Sources (Bitwarden / Vaultwarden) & Idempotent Upsert
// ---------------------------------------------------------------------------

function maskClientId(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length <= 6) return `${s[0] || ''}•••`;
  const dotIdx = s.indexOf('.');
  if (dotIdx > 0 && dotIdx < s.length - 5) {
    const prefix = s.slice(0, dotIdx + 1);
    const rest = s.slice(dotIdx + 1);
    return `${prefix}${rest.slice(0, 3)}•••${rest.slice(-3)}`;
  }
  return `${s.slice(0, 4)}•••${s.slice(-3)}`;
}

function normalizeSyncIntervalMinutes(raw, fallback = 360) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(10080, Math.max(15, Math.round(n)));
}

function normalizeSyncServerUrl(raw) {
  const s = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!s) return '';
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw makeHttpError(400, 'Bitwarden 服务器地址格式无效，请输入 http:// 或 https:// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeHttpError(400, 'Bitwarden 服务器地址仅支持 http:// 或 https:// 协议');
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

function readSyncSourceRow(pluginDb, id = 'bitwarden') {
  try {
    return pluginDb.prepare('SELECT * FROM keychain_sync_sources WHERE id = ? LIMIT 1').get(String(id || 'bitwarden')) || null;
  } catch {
    return null;
  }
}

export function getSyncSourceSummaryLite(pluginDb, id = 'bitwarden') {
  const row = readSyncSourceRow(pluginDb, id);
  if (!row || !row.server_url) {
    return {
      configured: false,
      enabled: false,
      autoSyncEnabled: false,
      syncIntervalMinutes: 360,
      serverHost: '',
      lastSyncAt: '',
      lastSyncStatus: '',
      lastSyncError: '',
      lastSyncSummary: null,
    };
  }
  const parsedSummary = safeJsonParse(row.last_sync_summary_json, null);
  return {
    configured: true,
    enabled: Boolean(row.enabled),
    autoSyncEnabled: Boolean(row.auto_sync_enabled),
    syncIntervalMinutes: normalizeSyncIntervalMinutes(row.sync_interval_minutes, 360),
    serverHost: extractDomain(row.server_url),
    lastSyncAt: row.last_sync_at || '',
    lastSyncStatus: row.last_sync_status || '',
    lastSyncError: row.last_sync_error || '',
    lastSyncSummary: parsedSummary && typeof parsedSummary === 'object' && Object.keys(parsedSummary).length > 0 ? parsedSummary : null,
  };
}

/**
 * Return safe Bitwarden sync configuration (NEVER exposes plaintext credentials!).
 */
export function getSyncSourceConfig(pluginDb, masterKey, id = 'bitwarden') {
  const row = readSyncSourceRow(pluginDb, id);
  if (!row) {
    return {
      id: String(id || 'bitwarden'),
      configured: false,
      enabled: false,
      serverUrl: '',
      authMode: 'api_key',
      email: '',
      tlsInsecure: false,
      autoSyncEnabled: false,
      syncIntervalMinutes: 360,
      hasMasterPassword: false,
      hasApiKey: false,
      clientIdMasked: '',
      lastSyncAt: '',
      lastSyncStatus: '',
      lastSyncError: '',
      lastSyncSummary: null,
      updatedAt: '',
    };
  }

  let creds = {};
  if (row.credentials_enc && masterKey) {
    try {
      creds = decryptJson(masterKey, row.credentials_enc) || {};
    } catch {
      creds = {};
    }
  }
  const parsedSummary = safeJsonParse(row.last_sync_summary_json, null);

  return {
    id: row.id,
    configured: Boolean(row.server_url),
    enabled: Boolean(row.enabled),
    serverUrl: row.server_url || '',
    authMode: row.auth_mode === 'password' ? 'password' : 'api_key',
    email: row.email || '',
    tlsInsecure: Boolean(row.tls_insecure),
    autoSyncEnabled: Boolean(row.auto_sync_enabled),
    syncIntervalMinutes: normalizeSyncIntervalMinutes(row.sync_interval_minutes, 360),
    hasMasterPassword: Boolean(creds.masterPassword),
    hasApiKey: Boolean(creds.clientId && creds.clientSecret),
    clientIdMasked: maskClientId(creds.clientId),
    lastSyncAt: row.last_sync_at || '',
    lastSyncStatus: row.last_sync_status || '',
    lastSyncError: row.last_sync_error || '',
    lastSyncSummary: parsedSummary && typeof parsedSummary === 'object' && Object.keys(parsedSummary).length > 0 ? parsedSummary : null,
    updatedAt: row.updated_at || '',
  };
}

/**
 * Server-internal ONLY helper returning decrypted credentials for executing Bitwarden sync/test.
 */
export function getSyncSourceCredentialsInternal(pluginDb, masterKey, id = 'bitwarden') {
  const row = readSyncSourceRow(pluginDb, id);
  if (!row) {
    return { row: null, credentials: { masterPassword: '', clientId: '', clientSecret: '' } };
  }
  let creds = {};
  if (row.credentials_enc && masterKey) {
    try {
      creds = decryptJson(masterKey, row.credentials_enc) || {};
    } catch {
      creds = {};
    }
  }
  return {
    row,
    credentials: {
      masterPassword: String(creds.masterPassword || ''),
      clientId: String(creds.clientId || ''),
      clientSecret: String(creds.clientSecret || ''),
    },
  };
}

export function saveSyncSourceConfig(pluginDb, masterKey, input = {}, { id = 'bitwarden', actor = 'admin' } = {}) {
  const cleanId = String(id || 'bitwarden').trim() || 'bitwarden';
  const existing = getSyncSourceCredentialsInternal(pluginDb, masterKey, cleanId);
  const existingRow = existing.row;
  const prevCreds = existing.credentials;

  const serverUrl =
    input.serverUrl !== undefined
      ? normalizeSyncServerUrl(input.serverUrl)
      : String(existingRow?.server_url || '');
  if (!serverUrl) {
    throw makeHttpError(400, '请填写 Bitwarden / Vaultwarden 服务器地址');
  }

  const rawAuthMode =
    input.authMode !== undefined
      ? String(input.authMode || 'api_key').trim().toLowerCase()
      : String(existingRow?.auth_mode || 'api_key');
  const authMode = rawAuthMode === 'password' ? 'password' : 'api_key';

  const email =
    input.email !== undefined
      ? String(input.email ?? '').trim().slice(0, 320)
      : String(existingRow?.email || '');

  const enabled =
    input.enabled !== undefined ? Boolean(input.enabled) : existingRow ? Boolean(existingRow.enabled) : true;
  const tlsInsecure =
    input.tlsInsecure !== undefined
      ? Boolean(input.tlsInsecure)
      : Boolean(existingRow?.tls_insecure);
  const autoSyncEnabled =
    input.autoSyncEnabled !== undefined
      ? Boolean(input.autoSyncEnabled)
      : Boolean(existingRow?.auto_sync_enabled);
  const syncIntervalMinutes = normalizeSyncIntervalMinutes(
    input.syncIntervalMinutes !== undefined ? input.syncIntervalMinutes : existingRow?.sync_interval_minutes,
    360
  );

  // Merge encrypted credentials: blank/omitted fields preserve existing encrypted secrets
  const nextCreds = {
    masterPassword:
      typeof input.masterPassword === 'string' && input.masterPassword.length > 0
        ? input.masterPassword
        : prevCreds.masterPassword,
    clientId:
      typeof input.clientId === 'string' && input.clientId.trim().length > 0
        ? input.clientId.trim()
        : prevCreds.clientId,
    clientSecret:
      typeof input.clientSecret === 'string' && input.clientSecret.trim().length > 0
        ? input.clientSecret.trim()
        : prevCreds.clientSecret,
  };

  const credentialsEnc = encryptJson(masterKey, nextCreds);
  const ts = nowIso();

  pluginDb
    .prepare(
      `INSERT INTO keychain_sync_sources (
         id, enabled, server_url, auth_mode, email, tls_insecure,
         auto_sync_enabled, sync_interval_minutes, credentials_enc,
         last_sync_at, last_sync_status, last_sync_error, last_sync_summary_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         server_url = excluded.server_url,
         auth_mode = excluded.auth_mode,
         email = excluded.email,
         tls_insecure = excluded.tls_insecure,
         auto_sync_enabled = excluded.auto_sync_enabled,
         sync_interval_minutes = excluded.sync_interval_minutes,
         credentials_enc = excluded.credentials_enc,
         updated_at = excluded.updated_at`
    )
    .run(
      cleanId,
      enabled ? 1 : 0,
      serverUrl,
      authMode,
      email,
      tlsInsecure ? 1 : 0,
      autoSyncEnabled ? 1 : 0,
      syncIntervalMinutes,
      credentialsEnc,
      existingRow?.last_sync_at || '',
      existingRow?.last_sync_status || '',
      existingRow?.last_sync_error || '',
      existingRow?.last_sync_summary_json || '{}',
      ts
    );

  writeAuditLog(pluginDb, {
    action: 'bitwarden_config',
    actor,
    detail: `更新 Bitwarden 同步配置（地址：${extractDomain(serverUrl) || serverUrl}，模式：${authMode}，自动同步：${autoSyncEnabled ? `${syncIntervalMinutes}m` : '关闭'}）`,
  });

  return getSyncSourceConfig(pluginDb, masterKey, cleanId);
}

export function recordSyncSourceResult(
  pluginDb,
  { id = 'bitwarden', status = 'ok', error = '', summary = null, syncedAt = nowIso() } = {}
) {
  const cleanId = String(id || 'bitwarden').trim() || 'bitwarden';
  const existing = readSyncSourceRow(pluginDb, cleanId);
  if (!existing) return false;
  const ts = syncedAt || nowIso();
  const summaryJson =
    summary && typeof summary === 'object' ? JSON.stringify(summary) : existing.last_sync_summary_json || '{}';

  pluginDb
    .prepare(
      `UPDATE keychain_sync_sources
       SET last_sync_at = ?, last_sync_status = ?, last_sync_error = ?, last_sync_summary_json = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      ts,
      String(status || 'ok').slice(0, 32),
      String(error || '').slice(0, 400),
      summaryJson,
      ts,
      cleanId
    );
  return true;
}

export function deleteSyncSourceConfig(pluginDb, { id = 'bitwarden', actor = 'admin' } = {}) {
  const cleanId = String(id || 'bitwarden').trim() || 'bitwarden';
  const existing = readSyncSourceRow(pluginDb, cleanId);
  if (!existing) return false;
  pluginDb.prepare('DELETE FROM keychain_sync_sources WHERE id = ?').run(cleanId);
  writeAuditLog(pluginDb, {
    action: 'bitwarden_disconnect',
    actor,
    detail: '清除 Bitwarden 同步配置与加密凭据（已同步条目保留在本地钥匙串）',
  });
  return true;
}

/**
 * Idempotent upsert of externally synced items by `(external_source, external_id)`.
 * Strictly preserves user's local `pinned`, `pin_order`, and manually configured `icon_type` / `icon_value`!
 */
export function upsertSyncedItems(
  pluginDb,
  masterKey,
  items = [],
  { externalSource = 'bitwarden', actor = 'admin', removeMissing = false } = {}
) {
  const srcName = String(externalSource || 'bitwarden').trim().slice(0, 40) || 'bitwarden';
  const itemSourceTag = `${srcName}_sync`;
  const list = Array.isArray(items) ? items : [];
  const ts = nowIso();

  let createdCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let skippedCount = 0;
  let removedCount = 0;

  const seenExternalIds = new Set();
  const findStmt = pluginDb.prepare(
    'SELECT * FROM keychain_items WHERE external_source = ? AND external_id = ? LIMIT 1'
  );
  const insertStmt = pluginDb.prepare(
    `INSERT INTO keychain_items (
       id, title, category, site_url, domain, username_preview,
       secret_blob_enc, tags_json, pinned, pin_order, source,
       external_source, external_id, icon_type, icon_value,
       created_at, updated_at, last_used_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, 'auto', '', ?, ?, '')`
  );
  const updateStmt = pluginDb.prepare(
    `UPDATE keychain_items
     SET title = ?, category = ?, site_url = ?, domain = ?, username_preview = ?,
         secret_blob_enc = ?, tags_json = ?, updated_at = ?
     WHERE id = ?`
  );

  pluginDb.exec('BEGIN IMMEDIATE');
  try {
    for (const raw of list) {
      const externalId = String(raw?.externalId ?? '').trim().slice(0, 160);
      if (!externalId) {
        skippedCount += 1;
        continue;
      }
      seenExternalIds.add(externalId);

      const title = String(raw?.title ?? '').trim().slice(0, 160) || '未命名同步条目';
      const category = normalizeCategory(raw?.category || 'login');
      const siteUrl = String(raw?.siteUrl ?? '').trim().slice(0, 1024);
      const domain = extractDomain(siteUrl);
      const username = String(raw?.username ?? '').trim().slice(0, 512);
      const secret = String(raw?.secret ?? '');
      const secondarySecret = String(raw?.secondarySecret ?? '');
      const notes = String(raw?.notes ?? '').slice(0, 32000);
      const customFields = normalizeCustomFields(raw?.customFields);
      const tags = normalizeTags(raw?.tags);
      const usernamePreview = maskUsername(username);
      const tagsJson = JSON.stringify(tags);

      const payloadObj = {
        username,
        secret,
        secondarySecret,
        notes,
        customFields,
      };

      const existing = findStmt.get(srcName, externalId);
      if (existing) {
        let samePayload = false;
        try {
          const prevPayload = decryptJson(masterKey, existing.secret_blob_enc);
          samePayload =
            existing.title === title &&
            existing.category === category &&
            existing.site_url === siteUrl &&
            existing.domain === domain &&
            existing.username_preview === usernamePreview &&
            existing.tags_json === tagsJson &&
            String(prevPayload?.username || '') === username &&
            String(prevPayload?.secret || '') === secret &&
            String(prevPayload?.secondarySecret || '') === secondarySecret &&
            String(prevPayload?.notes || '') === notes &&
            JSON.stringify(Array.isArray(prevPayload?.customFields) ? prevPayload.customFields : []) ===
              JSON.stringify(customFields);
        } catch {
          samePayload = false;
        }

        if (samePayload) {
          unchangedCount += 1;
        } else {
          // NOTE: Intentionally does NOT touch `pinned`, `pin_order`, `icon_type`, `icon_value`!
          const secretBlobEnc = encryptJson(masterKey, payloadObj);
          updateStmt.run(
            title,
            category,
            siteUrl,
            domain,
            usernamePreview,
            secretBlobEnc,
            tagsJson,
            ts,
            existing.id
          );
          updatedCount += 1;
        }
      } else {
        const id = generateId('kc');
        const secretBlobEnc = encryptJson(masterKey, payloadObj);
        insertStmt.run(
          id,
          title,
          category,
          siteUrl,
          domain,
          usernamePreview,
          secretBlobEnc,
          tagsJson,
          itemSourceTag,
          srcName,
          externalId,
          ts,
          ts
        );
        createdCount += 1;
      }
    }

    if (removeMissing) {
      const existingAll = pluginDb
        .prepare('SELECT id, external_id FROM keychain_items WHERE external_source = ?')
        .all(srcName);
      const delItemStmt = pluginDb.prepare('DELETE FROM keychain_items WHERE id = ?');
      const delLeaseStmt = pluginDb.prepare('DELETE FROM keychain_leases WHERE item_id = ?');
      for (const row of existingAll) {
        if (!seenExternalIds.has(String(row.external_id || ''))) {
          delItemStmt.run(row.id);
          delLeaseStmt.run(row.id);
          removedCount += 1;
        }
      }
    }

    pluginDb.exec('COMMIT');
  } catch (err) {
    try {
      pluginDb.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }

  return {
    createdCount,
    updatedCount,
    unchangedCount,
    skippedCount,
    removedCount,
    totalSynced: createdCount + updatedCount + unchangedCount,
    syncedAt: ts,
    actor,
  };
}
