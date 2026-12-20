import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { generateId } from '../db.mjs';
import { assertSafeOutboundTargetUrl } from '../adapters/dsh.mjs';
import { emitAgentChatEvent } from './agent-chat-events.mjs';
import { redactSecrets, setDynamicSecretValues } from './secret-redaction.mjs';

const MASTER_KEY_SCRYPT_SALT = 'kuro-hub-vault-master-v1';
const VALID_CATEGORIES = new Set([
  'ssh',
  'api_key',
  'password',
  'token',
  'certificate',
  'database',
  'service',
  'other',
]);
const VALID_RISK_LEVELS = new Set(['low', 'medium', 'high', 'critical']);
const VALID_REQUEST_STATUSES = new Set(['pending', 'fulfilled', 'cancelled']);
const MAX_SECRET_VALUE_LENGTH = 65536;
const MAX_AUDIT_LOGS_RETAINED = 1000;

const initializedVaultDbs = new WeakSet();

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

function normalizeCategory(raw) {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_');
  if (!s) return 'other';
  return VALID_CATEGORIES.has(s) ? s : s.slice(0, 32);
}

function normalizeRiskLevel(raw) {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  return VALID_RISK_LEVELS.has(s) ? s : 'low';
}

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

export function normalizeSshAuthType(raw) {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!s) return '';
  if (s === 'password' || s === 'passwd' || s === 'pwd' || s === 'user_pass' || s === 'account') {
    return 'password';
  }
  if (s === 'private_key' || s === 'key' || s === 'ssh_key' || s === 'pem' || s === 'keypair') {
    return 'private_key';
  }
  return '';
}

export function normalizeSshPort(raw, fallback = 22) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(n) || n < 1 || n > 65535) return fallback;
  return n;
}

function parseJsonSafe(str, fallback = {}) {
  if (!str || typeof str !== 'string') return fallback;
  try {
    const parsed = JSON.parse(str);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function normalizePemPrivateKey(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!cleaned) return '';
  return `${cleaned}\n`;
}

function unpackStoredSecret(plaintext, category = '', metadataObj = null) {
  if (typeof plaintext === 'string' && plaintext.startsWith('{')) {
    try {
      const parsed = JSON.parse(plaintext);
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.__kuroVaultType === 'ssh_private_key' &&
        typeof parsed.privateKey === 'string'
      ) {
        return {
          value: parsed.privateKey,
          passphrase: typeof parsed.passphrase === 'string' ? parsed.passphrase : '',
        };
      }
    } catch {
      // Not a wrapped JSON payload; return as raw plaintext
    }
  }
  void category;
  void metadataObj;
  return {
    value: typeof plaintext === 'string' ? plaintext : String(plaintext ?? ''),
    passphrase: '',
  };
}

function parseMasterKeyMaterial(raw) {
  if (Buffer.isBuffer(raw)) {
    if (raw.length === 32) return raw;
    return crypto.scryptSync(raw, MASTER_KEY_SCRYPT_SALT, 32);
  }
  const str = String(raw ?? '').trim();
  if (!str) {
    throw new Error('Vault master key material is empty');
  }
  // 1) 64-char hex -> 32 bytes
  if (/^[0-9a-f]{64}$/i.test(str)) {
    return Buffer.from(str, 'hex');
  }
  // 2) Standard base64 decoding to exact 32 bytes
  if (/^[A-Za-z0-9+/]{43,44}=?$/.test(str)) {
    const decoded = Buffer.from(str, 'base64');
    if (decoded.length === 32) {
      const normalizedIn = str.replace(/=+$/, '');
      const normalizedOut = decoded.toString('base64').replace(/=+$/, '');
      if (normalizedIn === normalizedOut) {
        return decoded;
      }
    }
  }
  // 3) Arbitrary passphrase -> scrypt 32 bytes
  return crypto.scryptSync(str, MASTER_KEY_SCRYPT_SALT, 32);
}

/**
 * 在 db.db 上初始化密钥库所需的 3 张核心表与索引。
 */
export function ensureVaultSchema(db) {
  if (!db?.db) return;
  if (initializedVaultDbs.has(db.db)) return;

  db.db.exec(`
    CREATE TABLE IF NOT EXISTS vault_secrets (
      id TEXT PRIMARY KEY,
      key_name TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'other',
      description TEXT NOT NULL DEFAULT '',
      target_host TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '',
      ciphertext TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      masked_preview TEXT NOT NULL DEFAULT '',
      value_length INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'manual',
      created_by TEXT NOT NULL DEFAULT 'user',
      last_used_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_audit_logs (
      id TEXT PRIMARY KEY,
      secret_key TEXT NOT NULL,
      action TEXT NOT NULL,
      actor_role TEXT NOT NULL DEFAULT 'user',
      room_id TEXT NOT NULL DEFAULT '',
      risk_level TEXT NOT NULL DEFAULT 'low',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_vault_audit_created
      ON vault_audit_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS vault_secret_requests (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      batch_id TEXT NOT NULL DEFAULT '',
      step_id TEXT NOT NULL DEFAULT '',
      plan_msg_id TEXT NOT NULL DEFAULT '',
      prompt_msg_id TEXT NOT NULL DEFAULT '',
      secret_key TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'other',
      target_host TEXT NOT NULL DEFAULT '',
      extra_json TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      requested_by_role TEXT NOT NULL DEFAULT 'guardian',
      risk_level TEXT NOT NULL DEFAULT 'low',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      resolved_at TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_vault_requests_room_status
      ON vault_secret_requests(room_id, status, created_at DESC);
  `);

  try {
    const secretCols = db.db.prepare('PRAGMA table_info(vault_secrets)').all();
    if (Array.isArray(secretCols) && !secretCols.some((c) => c.name === 'metadata_json')) {
      db.db.exec("ALTER TABLE vault_secrets ADD COLUMN metadata_json TEXT NOT NULL DEFAULT ''");
    }
  } catch {
    // ignore if column already exists or pragma unsupported
  }

  try {
    const reqCols = db.db.prepare('PRAGMA table_info(vault_secret_requests)').all();
    if (Array.isArray(reqCols) && !reqCols.some((c) => c.name === 'extra_json')) {
      db.db.exec("ALTER TABLE vault_secret_requests ADD COLUMN extra_json TEXT NOT NULL DEFAULT ''");
    }
  } catch {
    // ignore if column already exists or pragma unsupported
  }

  initializedVaultDbs.add(db.db);
}

/**
 * 解析或持久化 32 字节 AES-256 主密钥：
 * - 优先读取 process.env.VAULT_MASTER_KEY 或 config?.vaultMasterKey
 * - 否则持久化到 path.join(config.dataDir || './data', '.vault.key')（0o600）
 * 绝不写入 SQLite，也绝不通过任何 API 返回。
 */
export function resolveVaultMasterKey(config = {}) {
  const envKey = String(process.env.VAULT_MASTER_KEY || '').trim();
  if (envKey) {
    return parseMasterKeyMaterial(envKey);
  }
  const cfgKey = String(config?.vaultMasterKey || '').trim();
  if (cfgKey) {
    return parseMasterKeyMaterial(cfgKey);
  }

  const dataDir = String(config?.dataDir || './data').trim() || './data';
  fs.mkdirSync(dataDir, { recursive: true });
  const keyFilePath = path.join(dataDir, '.vault.key');

  if (fs.existsSync(keyFilePath)) {
    const existing = fs.readFileSync(keyFilePath, 'utf8').trim();
    if (existing) {
      try {
        fs.chmodSync(keyFilePath, 0o600);
      } catch {
        // ignore chmod failures on filesystems that don't support POSIX modes
      }
      return parseMasterKeyMaterial(existing);
    }
  }

  const generatedHex = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyFilePath, `${generatedHex}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(keyFilePath, 0o600);
  } catch {
    // ignore chmod failures on Windows/non-POSIX filesystems
  }
  return Buffer.from(generatedHex, 'hex');
}

/**
 * 使用 AES-256-GCM 加密明文密钥（12 字节随机 IV + 16 字节 authTag）。
 */
export function encryptSecretValue(plaintext, masterKey) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw makeHttpError(400, '密钥明文不能为空');
  }
  const keyBuf = parseMasterKeyMaterial(masterKey);
  const ivBuf = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, ivBuf);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: ivBuf.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

/**
 * 使用 AES-256-GCM 解密密文并验证认证标签。
 */
export function decryptSecretValue(ciphertext, iv, authTag, masterKey) {
  const keyBuf = parseMasterKeyMaterial(masterKey);
  const ivBuf = Buffer.from(String(iv || ''), 'base64');
  const tagBuf = Buffer.from(String(authTag || ''), 'base64');
  const cipherBuf = Buffer.from(String(ciphertext || ''), 'base64');
  if (ivBuf.length !== 12 || tagBuf.length !== 16) {
    throw makeHttpError(500, '密钥密文元数据损坏，无法解密');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, ivBuf);
  decipher.setAuthTag(tagBuf);
  const decrypted = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * 生成安全的掩码预览（长度 <= 6 返回 ••••••；更长显示前 2~3 位 + •••• + 后 2~4 位，绝不暴露主体）。
 */
export function buildMaskedPreview(plaintext = '') {
  const s = String(plaintext ?? '');
  if (s.length <= 6) {
    return '••••••';
  }
  if (s.length <= 8) {
    return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  }
  if (s.length <= 11) {
    return `${s.slice(0, 2)}••••${s.slice(-3)}`;
  }
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

/**
 * 判断值是否为密钥库引用（vault://...）。
 */
export function isVaultRef(raw) {
  return typeof raw === 'string' && raw.startsWith('vault://');
}

/**
 * 规范化密钥键名：去除 vault:// 前缀、转为小写 slug（仅允许 a-z0-9_.-，最长 64 字符）。
 */
export function normalizeSecretKey(raw = '') {
  let s = String(raw ?? '').trim();
  if (/^vault:\/\//i.test(s)) {
    s = s.slice('vault://'.length);
  }
  s = s
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/_{2,}/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 64)
    .replace(/[_.-]+$/, '');
  return s;
}

function mapSecretMeta(row) {
  if (!row) return null;
  const category = row.category || 'other';
  const meta = parseJsonSafe(row.metadata_json, {});
  const explicitAuth = normalizeSshAuthType(meta.authType);
  const sshMeta =
    category === 'ssh' || explicitAuth
      ? {
          authType: explicitAuth || 'password',
          username: String(meta.username || '').trim(),
          port: normalizeSshPort(meta.port, 22),
          hasPassphrase: Boolean(meta.hasPassphrase),
        }
      : null;
  return {
    id: row.id,
    keyName: row.key_name,
    vaultRef: `vault://${row.key_name}`,
    label: row.label || '',
    category,
    description: row.description || '',
    targetHost: row.target_host || '',
    sshMeta,
    maskedPreview: row.masked_preview || '••••••',
    valueLength: Number(row.value_length || 0),
    source: row.source || 'manual',
    createdBy: row.created_by || 'user',
    lastUsedAt: row.last_used_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAuditRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    secretKey: row.secret_key,
    action: row.action,
    actorRole: row.actor_role || 'user',
    roomId: row.room_id || '',
    riskLevel: row.risk_level || 'low',
    note: row.note || '',
    createdAt: row.created_at,
  };
}

function mapSecretRequest(row) {
  if (!row) return null;
  const category = row.category || 'other';
  const extra = parseJsonSafe(row.extra_json, {});
  const authType = normalizeSshAuthType(extra.authType);
  const username = String(extra.username || '').trim();
  const hasPort = extra.port !== undefined && extra.port !== null && extra.port !== '';
  const port = hasPort ? normalizeSshPort(extra.port, 22) : category === 'ssh' ? 22 : null;
  const sshMeta =
    category === 'ssh'
      ? {
          authType: authType || '',
          username,
          port: normalizeSshPort(port, 22),
        }
      : null;
  return {
    id: row.id,
    roomId: row.room_id,
    batchId: row.batch_id || '',
    stepId: row.step_id || '',
    planMsgId: row.plan_msg_id || '',
    promptMsgId: row.prompt_msg_id || '',
    secretKey: row.secret_key,
    vaultRef: `vault://${row.secret_key}`,
    label: row.label || '',
    category,
    targetHost: row.target_host || '',
    authType,
    username,
    port,
    ...(sshMeta ? { sshMeta } : {}),
    reason: row.reason || '',
    requestedByRole: row.requested_by_role || 'guardian',
    riskLevel: row.risk_level || 'low',
    status: row.status || 'pending',
    createdAt: row.created_at,
    resolvedAt: row.resolved_at || '',
  };
}

const mapRequestRow = mapSecretRequest;

function secureWipeAndUnlink(filePath) {
  if (!filePath) return;
  try {
    if (!fs.existsSync(filePath)) return;
    const stat = fs.statSync(filePath);
    if (stat.isFile()) {
      const wipeSize = Math.max(stat.size, 64);
      const fd = fs.openSync(filePath, 'r+');
      try {
        fs.writeSync(fd, Buffer.alloc(wipeSize, 0), 0, wipeSize, 0);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.unlinkSync(filePath);
    }
  } catch {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore cleanup errors
    }
  }
}

function formatShellEnvLine(name, value) {
  const singleEscaped = String(value ?? '').replace(/'/g, "'\\''");
  return `${name}='${singleEscaped}'\n`;
}

function formatShellEnvValue(value) {
  return formatShellEnvLine('KURO_SECRET_VALUE', value);
}

function inferCategoryFromHint(keyHint = '', value = '') {
  const h = String(keyHint || '').toLowerCase();
  const v = String(value || '');
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(v) || /\b(?:ssh|pem|cert|rsa|ed25519)\b/.test(h)) {
    return h.includes('ssh') ? 'ssh' : 'certificate';
  }
  if (/(?:api[_-]?key|apikey|secret[_-]?key|access[_-]?key|openai|deepseek|anthropic|gemini)/.test(h) || /^sk-/.test(v)) {
    return 'api_key';
  }
  if (/(?:token|pat|jwt|bearer|oauth|cookie|session)/.test(h) || /^(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-|eyJ)/.test(v)) {
    return 'token';
  }
  if (/(?:db|postgres|mysql|mongo|redis|sqlite)/.test(h)) {
    return 'database';
  }
  if (/(?:pass|pwd|passwd|密码|口令|登录)/.test(h)) {
    return 'password';
  }
  return 'other';
}

const NOTE_META_HOST_KEY_RE = /^(?:host|hostname|ip|server|addr|address|target_host|url|主机|地址|服务器|域名)$/i;
const NOTE_META_USER_KEY_RE = /^(?:user|username|account|login|账号|用户名|账户)$/i;
const NOTE_KV_LINE_RE = /^(?:[-*•]\s*)?([^:=\n：]{1,64}?)\s*[:=：]\s*(.+)$/;
const NOTE_SKIP_SCHEME_RE = /^(?:https?|ftp|ssh|tcp|udp|mailto)$/i;

function extractSecretEntriesFromNote(note) {
  const title = String(note?.title || '').trim();
  const rawBody = String(note?.body || '').trim();
  if (!rawBody) return [];

  const titleSlug = normalizeSecretKey(title);
  const shortNoteSuffix = String(note?.id || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(-6)
    .toLowerCase() || crypto.randomBytes(3).toString('hex');

  // 1) Whole PEM private key block
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(rawBody)) {
    const keyName = titleSlug || `note_key_${shortNoteSuffix}`;
    return [
      {
        keyName,
        label: title || keyName,
        value: rawBody,
        category: inferCategoryFromHint(title, rawBody),
        targetHost: '',
        description: `从随手记「${title || note.id}」安全迁移`,
      },
    ];
  }

  // 2) Try line-by-line key: value extraction
  const lines = rawBody
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const kvPairs = [];
  for (const line of lines) {
    const m = line.match(NOTE_KV_LINE_RE);
    if (!m) continue;
    const rawKey = m[1].trim();
    let rawVal = m[2].trim();
    if (!rawKey || !rawVal) continue;
    if (NOTE_SKIP_SCHEME_RE.test(rawKey)) continue;
    if (
      (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2)
    ) {
      rawVal = rawVal.slice(1, -1);
    }
    if (!rawVal) continue;
    kvPairs.push({ rawKey, rawVal });
  }

  if (kvPairs.length > 0) {
    let sharedHost = '';
    const sharedNotes = [];
    const secretPairs = [];

    for (const pair of kvPairs) {
      if (NOTE_META_HOST_KEY_RE.test(pair.rawKey) && !sharedHost) {
        sharedHost = pair.rawVal.slice(0, 160);
      } else if (NOTE_META_USER_KEY_RE.test(pair.rawKey)) {
        sharedNotes.push(`${pair.rawKey}: ${pair.rawVal}`);
      } else {
        secretPairs.push(pair);
      }
    }

    if (secretPairs.length > 0) {
      const usedKeys = new Set();
      return secretPairs.map((pair, idx) => {
        const keySlug = normalizeSecretKey(pair.rawKey);
        let candidate = keySlug;
        if (!candidate) {
          candidate = titleSlug ? `${titleSlug}_${idx + 1}` : `note_${shortNoteSuffix}_${idx + 1}`;
        } else if (titleSlug && secretPairs.length === 1 && /^(?:password|passwd|pwd|secret|token|key|api_key)$/.test(candidate)) {
          candidate = normalizeSecretKey(`${titleSlug}_${candidate}`) || candidate;
        }
        candidate = candidate.slice(0, 60);
        let finalKey = candidate;
        let suffix = 2;
        while (usedKeys.has(finalKey)) {
          finalKey = `${candidate.slice(0, 58)}_${suffix++}`;
        }
        usedKeys.add(finalKey);

        const descParts = [`从随手记「${title || note.id}」安全迁移`];
        if (sharedNotes.length > 0) {
          descParts.push(sharedNotes.join(' / '));
        }

        return {
          keyName: finalKey,
          label: title && secretPairs.length === 1 ? title : `${title ? `${title} · ` : ''}${pair.rawKey}`.slice(0, 80),
          value: pair.rawVal,
          category: inferCategoryFromHint(`${title} ${pair.rawKey}`, pair.rawVal),
          targetHost: sharedHost,
          description: descParts.join('；'),
        };
      });
    }
  }

  // 3) Fallback: treat whole body as a single secret value
  const fallbackKey = titleSlug || `note_${shortNoteSuffix}`;
  return [
    {
      keyName: fallbackKey,
      label: title || fallbackKey,
      value: rawBody,
      category: inferCategoryFromHint(title, rawBody),
      targetHost: '',
      description: `从随手记「${title || note.id}」安全迁移`,
    },
  ];
}

/**
 * 创建密钥库管理器：AES-256-GCM 持久化、动态脱敏器同步、一次性租约、服务端代理请求、采集请求与随手记迁移。
 */
export function createVaultManager({ config = {}, db } = {}) {
  if (!db?.db) {
    throw new Error('createVaultManager requires a valid HubDatabase instance');
  }
  ensureVaultSchema(db);
  const masterKey = resolveVaultMasterKey(config);
  const dataDir = String(config?.dataDir || './data').trim() || './data';
  const configuredLeaseDir = String(
    config?.vault?.leaseDir || config?.vaultLeaseDir || process.env.VAULT_LEASE_DIR || ''
  ).trim();
  const leaseDir = configuredLeaseDir || path.join(dataDir, '.vault-leases');
  const configuredLeaseHostDir = String(
    config?.vault?.leaseHostDir || config?.vaultLeaseHostDir || process.env.VAULT_LEASE_HOST_DIR || ''
  ).trim();
  const leaseHostDir = configuredLeaseHostDir || leaseDir;
  const leaseGroupReadable = Boolean(
    config?.vault?.leaseGroupReadable ??
      config?.vaultLeaseGroupReadable ??
      /^(?:1|true|yes|on)$/i.test(String(process.env.VAULT_LEASE_GROUP_READABLE || '').trim())
  );

  /** @type {Map<string, { leaseId: string, keyName: string, rawFilePath: string, envFilePath: string, passphraseFilePath?: string, expiresAt: string, timer: any }>} */
  const activeLeases = new Map();

  /** @type {Set<(payload: any) => any>} */
  const resolvedListeners = new Set();

  function addAuditLog({
    secretKey = '',
    action = '',
    actorRole = 'user',
    roomId = '',
    riskLevel = 'low',
    note = '',
  }) {
    const id = generateId('vaud');
    const ts = nowIso();
    const safeNote = redactSecrets(String(note || '')).slice(0, 500);
    db.db
      .prepare(
        `INSERT INTO vault_audit_logs (
          id, secret_key, action, actor_role, room_id, risk_level, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        String(secretKey || '').slice(0, 64),
        String(action || '').slice(0, 64),
        String(actorRole || 'user').slice(0, 64),
        String(roomId || '').slice(0, 128),
        normalizeRiskLevel(riskLevel),
        safeNote,
        ts
      );

    // Keep audit log table bounded
    db.db
      .prepare(
        `DELETE FROM vault_audit_logs
         WHERE id NOT IN (
           SELECT id FROM vault_audit_logs
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?
         )`
      )
      .run(MAX_AUDIT_LOGS_RETAINED);
  }

  function destroyLease(leaseId) {
    const entry = activeLeases.get(leaseId);
    if (!entry) return false;
    activeLeases.delete(leaseId);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    secureWipeAndUnlink(entry.rawFilePath);
    secureWipeAndUnlink(entry.envFilePath);
    if (entry.passphraseFilePath) {
      secureWipeAndUnlink(entry.passphraseFilePath);
    }
    return true;
  }

  function revokeLeasesForKey(keyName) {
    for (const [leaseId, entry] of [...activeLeases.entries()]) {
      if (entry.keyName === keyName) {
        destroyLease(leaseId);
      }
    }
  }

  function syncRedactor() {
    const rows = db.db
      .prepare('SELECT category, metadata_json, ciphertext, iv, auth_tag FROM vault_secrets')
      .all();
    const plaintexts = [];
    for (const row of rows) {
      try {
        const pt = decryptSecretValue(row.ciphertext, row.iv, row.auth_tag, masterKey);
        const metaObj = parseJsonSafe(row.metadata_json, {});
        const unpacked = unpackStoredSecret(pt, row.category, metaObj);
        if (typeof unpacked.value === 'string' && unpacked.value.length >= 8) {
          plaintexts.push(unpacked.value);
          const trimmed = unpacked.value.trim();
          if (trimmed && trimmed !== unpacked.value && trimmed.length >= 8) {
            plaintexts.push(trimmed);
          }
        }
        if (typeof unpacked.passphrase === 'string' && unpacked.passphrase.length >= 8) {
          plaintexts.push(unpacked.passphrase);
        }
      } catch {
        // Skip rows encrypted with a different key rather than crashing startup
      }
    }
    const registeredCount = setDynamicSecretValues(plaintexts);
    return { total: rows.length, registeredCount };
  }

  function listSecrets({ category = '', search = '' } = {}) {
    const rows = db.db
      .prepare(
        `SELECT id, key_name, label, category, description, target_host, metadata_json,
                masked_preview, value_length, source, created_by,
                last_used_at, created_at, updated_at
         FROM vault_secrets
         ORDER BY updated_at DESC, key_name ASC`
      )
      .all();
    let list = rows.map(mapSecretMeta);
    const cat = String(category || '').trim().toLowerCase();
    if (cat && cat !== 'all') {
      list = list.filter((s) => s.category.toLowerCase() === cat);
    }
    const q = String(search || '').trim().toLowerCase();
    if (q) {
      list = list.filter(
        (s) =>
          s.keyName.toLowerCase().includes(q) ||
          s.label.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          s.targetHost.toLowerCase().includes(q) ||
          String(s.sshMeta?.username || '').toLowerCase().includes(q)
      );
    }
    return list;
  }

  function getSecretMeta(keyName) {
    const norm = normalizeSecretKey(keyName);
    if (!norm) return null;
    const row = db.db
      .prepare(
        `SELECT id, key_name, label, category, description, target_host, metadata_json,
                masked_preview, value_length, source, created_by,
                last_used_at, created_at, updated_at
         FROM vault_secrets WHERE key_name = ? LIMIT 1`
      )
      .get(norm);
    return mapSecretMeta(row);
  }

  function upsertSecret({
    keyName,
    value,
    label = '',
    category = 'other',
    description = '',
    targetHost = '',
    authType,
    username,
    port,
    password,
    privateKey,
    passphrase,
    sshMeta,
    source = 'manual',
    actorRole = 'user',
    roomId = '',
    createdBy = '',
  } = {}) {
    const normKey = normalizeSecretKey(keyName);
    if (!normKey) {
      throw makeHttpError(400, '密钥键名 keyName 不能为空且需包含有效字符（a-z, 0-9, _, ., -）');
    }

    const existing = db.db
      .prepare('SELECT id, category, metadata_json FROM vault_secrets WHERE key_name = ? LIMIT 1')
      .get(normKey);
    const existingMeta = existing ? parseJsonSafe(existing.metadata_json, {}) : {};

    const cleanLabel = String(label ?? '').trim().slice(0, 120) || normKey;
    const cleanCategory = normalizeCategory(category);
    const cleanDescription = String(description ?? '').trim().slice(0, 500);
    const cleanTargetHost = String(targetHost ?? '').trim().slice(0, 200);
    const cleanSource = String(source || 'manual').trim().slice(0, 40) || 'manual';
    const cleanCreator = String(createdBy || actorRole || 'user').trim().slice(0, 64) || 'user';

    let rawSecret = '';
    let effectivePassphrase = '';
    let plaintextToEncrypt = '';
    let metadataJson = '';

    if (cleanCategory === 'ssh') {
      const explicitAuth = normalizeSshAuthType(authType ?? sshMeta?.authType);
      let effectiveAuthType = explicitAuth;
      if (!effectiveAuthType) {
        if (
          (typeof privateKey === 'string' && privateKey.trim().length > 0) ||
          (typeof value === 'string' && PEM_PRIVATE_KEY_RE.test(value))
        ) {
          effectiveAuthType = 'private_key';
        } else if (typeof password === 'string' && password.length > 0) {
          effectiveAuthType = 'password';
        } else {
          effectiveAuthType = normalizeSshAuthType(existingMeta?.authType) || 'password';
        }
      }

      if (effectiveAuthType === 'private_key') {
        const candidateKey = privateKey !== undefined ? privateKey : value;
        rawSecret = normalizePemPrivateKey(typeof candidateKey === 'string' ? candidateKey : '');
      } else {
        const candidatePass = password !== undefined ? password : value;
        rawSecret = typeof candidatePass === 'string' ? candidatePass : '';
      }

      if (typeof rawSecret !== 'string' || rawSecret.length === 0) {
        throw makeHttpError(
          400,
          effectiveAuthType === 'private_key'
            ? 'SSH 私钥内容不能为空'
            : '密钥明文 value 不能为空'
        );
      }
      if (rawSecret.length > MAX_SECRET_VALUE_LENGTH) {
        throw makeHttpError(400, `密钥长度不能超过 ${MAX_SECRET_VALUE_LENGTH} 字符`);
      }

      if (effectiveAuthType === 'private_key' && typeof passphrase === 'string' && passphrase.length > 0) {
        if (passphrase.length > MAX_SECRET_VALUE_LENGTH) {
          throw makeHttpError(400, `私钥口令长度不能超过 ${MAX_SECRET_VALUE_LENGTH} 字符`);
        }
        effectivePassphrase = passphrase;
      }

      plaintextToEncrypt =
        effectiveAuthType === 'private_key' && effectivePassphrase
          ? JSON.stringify({
              __kuroVaultType: 'ssh_private_key',
              privateKey: rawSecret,
              passphrase: effectivePassphrase,
            })
          : rawSecret;

      const resolvedUsername = String(username ?? sshMeta?.username ?? existingMeta?.username ?? '')
        .trim()
        .slice(0, 120);
      const resolvedPort = normalizeSshPort(port ?? sshMeta?.port ?? existingMeta?.port, 22);
      metadataJson = JSON.stringify({
        authType: effectiveAuthType,
        username: resolvedUsername,
        port: resolvedPort,
        hasPassphrase: Boolean(effectivePassphrase),
      });
    } else {
      rawSecret = typeof value === 'string' ? value : '';
      if (typeof rawSecret !== 'string' || rawSecret.length === 0) {
        throw makeHttpError(400, '密钥明文 value 不能为空');
      }
      if (rawSecret.length > MAX_SECRET_VALUE_LENGTH) {
        throw makeHttpError(400, `密钥长度不能超过 ${MAX_SECRET_VALUE_LENGTH} 字符`);
      }
      plaintextToEncrypt = rawSecret;
      metadataJson = '';
    }

    const { ciphertext, iv, authTag } = encryptSecretValue(plaintextToEncrypt, masterKey);
    const maskedPreview = buildMaskedPreview(rawSecret);
    const valueLength = rawSecret.length;
    const ts = nowIso();

    if (existing) {
      db.db
        .prepare(
          `UPDATE vault_secrets
           SET label = ?, category = ?, description = ?, target_host = ?, metadata_json = ?,
               ciphertext = ?, iv = ?, auth_tag = ?, masked_preview = ?,
               value_length = ?, source = ?, updated_at = ?
           WHERE key_name = ?`
        )
        .run(
          cleanLabel,
          cleanCategory,
          cleanDescription,
          cleanTargetHost,
          metadataJson,
          ciphertext,
          iv,
          authTag,
          maskedPreview,
          valueLength,
          cleanSource,
          ts,
          normKey
        );
    } else {
      const id = generateId('vsec');
      db.db
        .prepare(
          `INSERT INTO vault_secrets (
            id, key_name, label, category, description, target_host, metadata_json,
            ciphertext, iv, auth_tag, masked_preview, value_length,
            source, created_by, last_used_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`
        )
        .run(
          id,
          normKey,
          cleanLabel,
          cleanCategory,
          cleanDescription,
          cleanTargetHost,
          metadataJson,
          ciphertext,
          iv,
          authTag,
          maskedPreview,
          valueLength,
          cleanSource,
          cleanCreator,
          ts,
          ts
        );
    }

    addAuditLog({
      secretKey: normKey,
      action: existing ? 'update' : 'create',
      actorRole: actorRole || 'user',
      roomId,
      riskLevel: 'low',
      note: `source=${cleanSource} category=${cleanCategory}`,
    });

    syncRedactor();
    return getSecretMeta(normKey);
  }

  function deleteSecret(keyName, { actorRole = 'user', roomId = '', note = '' } = {}) {
    const normKey = normalizeSecretKey(keyName);
    if (!normKey) return false;
    const res = db.db.prepare('DELETE FROM vault_secrets WHERE key_name = ?').run(normKey);
    if (!res || Number(res.changes || 0) === 0) {
      return false;
    }
    revokeLeasesForKey(normKey);
    addAuditLog({
      secretKey: normKey,
      action: 'delete',
      actorRole: actorRole || 'user',
      roomId,
      riskLevel: 'medium',
      note: note || '删除密钥条目',
    });
    syncRedactor();
    return true;
  }

  function revealSecret(keyName, { actorRole = 'user', roomId = '', note = '' } = {}) {
    const normKey = normalizeSecretKey(keyName);
    if (!normKey) {
      throw makeHttpError(400, '密钥键名无效');
    }
    const row = db.db
      .prepare('SELECT * FROM vault_secrets WHERE key_name = ? LIMIT 1')
      .get(normKey);
    if (!row) {
      throw makeHttpError(404, `密钥不存在: ${normKey}`);
    }
    const rawPlaintext = decryptSecretValue(row.ciphertext, row.iv, row.auth_tag, masterKey);
    const metaObj = parseJsonSafe(row.metadata_json, {});
    const unpacked = unpackStoredSecret(rawPlaintext, row.category, metaObj);
    const ts = nowIso();
    db.db
      .prepare('UPDATE vault_secrets SET last_used_at = ? WHERE key_name = ?')
      .run(ts, normKey);
    addAuditLog({
      secretKey: normKey,
      action: 'reveal',
      actorRole: actorRole || 'user',
      roomId,
      riskLevel: 'high',
      note: note || '管理员在密钥库页面主动查看明文',
    });
    return {
      ...mapSecretMeta({ ...row, last_used_at: ts }),
      value: unpacked.value,
      ...(unpacked.passphrase ? { passphrase: unpacked.passphrase } : {}),
    };
  }

  function issueSecretLease(
    keyName,
    { actorRole = 'agent', roomId = '', ttlSec = 60, ttlMs = undefined, note = '' } = {}
  ) {
    const normKey = normalizeSecretKey(keyName);
    if (!normKey) {
      throw makeHttpError(400, '密钥键名无效');
    }
    const row = db.db
      .prepare('SELECT * FROM vault_secrets WHERE key_name = ? LIMIT 1')
      .get(normKey);
    if (!row) {
      throw makeHttpError(404, `密钥不存在: ${normKey}`);
    }

    const rawPlaintext = decryptSecretValue(row.ciphertext, row.iv, row.auth_tag, masterKey);
    const mappedMeta = mapSecretMeta(row);
    const sshMeta = mappedMeta?.sshMeta || null;
    const unpacked = unpackStoredSecret(rawPlaintext, row.category, sshMeta);
    let leasedRawValue = unpacked.value;
    if (
      row.category === 'ssh' &&
      sshMeta?.authType === 'private_key' &&
      leasedRawValue &&
      !leasedRawValue.endsWith('\n')
    ) {
      leasedRawValue = `${leasedRawValue}\n`;
    }

    const effectiveTtlMs =
      ttlMs !== undefined && Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
        ? Math.min(300_000, Math.max(50, Math.round(Number(ttlMs))))
        : Math.min(300_000, Math.max(50, Math.round((Number(ttlSec) || 60) * 1000)));
    const effectiveTtlSec = Number((effectiveTtlMs / 1000).toFixed(3));

    const dirMode = leaseGroupReadable ? 0o2750 : 0o700;
    const fileMode = leaseGroupReadable ? 0o640 : 0o600;
    const existedBefore = fs.existsSync(leaseDir);
    fs.mkdirSync(leaseDir, { recursive: true, mode: dirMode });
    if (!leaseGroupReadable || !existedBefore) {
      try {
        fs.chmodSync(leaseDir, dirMode);
      } catch {
        // ignore on non-POSIX
      }
    }

    const leaseId = crypto.randomBytes(12).toString('hex');
    const rawFileName = `lease_${leaseId}.raw`;
    const envFileName = `lease_${leaseId}.env`;
    const rawFilePath = path.join(leaseDir, rawFileName);
    const envFilePath = path.join(leaseDir, envFileName);
    const exposedRawFilePath = path.join(leaseHostDir, rawFileName);
    const exposedEnvFilePath = path.join(leaseHostDir, envFileName);

    let passphraseFilePath = '';
    let exposedPassFilePath = '';
    if (unpacked.passphrase) {
      const passFileName = `lease_${leaseId}.pass`;
      passphraseFilePath = path.join(leaseDir, passFileName);
      exposedPassFilePath = path.join(leaseHostDir, passFileName);
    }

    const envLines = [formatShellEnvValue(leasedRawValue)];
    if (row.category === 'ssh' && sshMeta) {
      envLines.push(formatShellEnvLine('KURO_SSH_AUTH_TYPE', sshMeta.authType || 'password'));
      envLines.push(formatShellEnvLine('KURO_SSH_HOST', row.target_host || ''));
      envLines.push(formatShellEnvLine('KURO_SSH_PORT', String(normalizeSshPort(sshMeta.port, 22))));
      envLines.push(formatShellEnvLine('KURO_SSH_USER', sshMeta.username || ''));
      if (exposedPassFilePath) {
        envLines.push(formatShellEnvLine('KURO_SSH_PASSPHRASE_FILE', exposedPassFilePath));
      }
    }

    fs.writeFileSync(rawFilePath, leasedRawValue, { encoding: 'utf8', mode: fileMode });
    fs.writeFileSync(envFilePath, envLines.join(''), { encoding: 'utf8', mode: fileMode });
    if (passphraseFilePath) {
      fs.writeFileSync(passphraseFilePath, unpacked.passphrase, { encoding: 'utf8', mode: fileMode });
    }
    try {
      fs.chmodSync(rawFilePath, fileMode);
      fs.chmodSync(envFilePath, fileMode);
      if (passphraseFilePath) {
        fs.chmodSync(passphraseFilePath, fileMode);
      }
    } catch {
      // ignore on non-POSIX
    }

    const expiresAt = new Date(Date.now() + effectiveTtlMs).toISOString();
    const timer = setTimeout(() => {
      destroyLease(leaseId);
    }, effectiveTtlMs);
    timer.unref?.();

    activeLeases.set(leaseId, {
      leaseId,
      keyName: normKey,
      rawFilePath,
      envFilePath,
      ...(passphraseFilePath ? { passphraseFilePath } : {}),
      expiresAt,
      timer,
    });

    const ts = nowIso();
    db.db
      .prepare('UPDATE vault_secrets SET last_used_at = ? WHERE key_name = ?')
      .run(ts, normKey);

    addAuditLog({
      secretKey: normKey,
      action: 'issue_lease',
      actorRole: actorRole || 'agent',
      roomId,
      riskLevel: 'medium',
      note: note
        ? `${note} (lease=${leaseId}, ttl=${effectiveTtlSec}s)`
        : `签发一次性零明文租约 lease=${leaseId}, ttl=${effectiveTtlSec}s`,
    });

    let usageHint = `仅限后端命令通过 SECRET=$(cat "${exposedRawFilePath}") 或 source "${exposedEnvFilePath}" 读取并立即使用，严禁 echo/打印到聊天或日志；租约文件将在 ${effectiveTtlSec} 秒后自动覆写销毁。`;
    if (row.category === 'ssh' && sshMeta) {
      const port = normalizeSshPort(sshMeta.port, 22);
      const userPlaceholder = sshMeta.username || '<user>';
      const hostPlaceholder = row.target_host || '<host>';
      if (sshMeta.authType === 'password') {
        usageHint = `SSH 账号密码零明文租约：请执行 sshpass -f "${exposedRawFilePath}" ssh -o StrictHostKeyChecking=accept-new -p ${port} ${userPlaceholder}@${hostPlaceholder} '<cmd>'（或先 source "${exposedEnvFilePath}" 获取连接变量）；严禁使用 sshpass -p 在命令行传递明文密码，也严禁打印或回显密码到聊天/日志；租约文件将在 ${effectiveTtlSec} 秒后自动覆写销毁。`;
      } else if (sshMeta.authType === 'private_key') {
        const passHint = exposedPassFilePath
          ? `（私钥已设置保护口令，口令租约文件路径：${exposedPassFilePath}，请配合 SSH_ASKPASS 零明文读取，严禁打印口令）`
          : '';
        usageHint = `SSH 私钥零明文租约：请执行 ssh -i "${exposedRawFilePath}" -o StrictHostKeyChecking=accept-new -p ${port} ${userPlaceholder}@${hostPlaceholder} '<cmd>'${passHint}（或先 source "${exposedEnvFilePath}" 获取连接变量）；严禁打印或回显私钥内容到聊天/日志；租约文件将在 ${effectiveTtlSec} 秒后自动覆写销毁。`;
      }
    }

    return {
      leaseId,
      rawFilePath: exposedRawFilePath,
      envFilePath: exposedEnvFilePath,
      ...(exposedPassFilePath ? { passphraseFilePath: exposedPassFilePath } : {}),
      keyName: normKey,
      category: row.category || 'other',
      targetHost: row.target_host || '',
      ...(sshMeta ? { sshMeta } : {}),
      expiresAt,
      ttlSec: effectiveTtlSec,
      usageHint,
    };
  }

  function cleanupExpiredLeases() {
    let cleaned = 0;
    for (const leaseId of [...activeLeases.keys()]) {
      if (destroyLease(leaseId)) cleaned += 1;
    }
    try {
      if (fs.existsSync(leaseDir)) {
        const files = fs.readdirSync(leaseDir);
        for (const f of files) {
          if (!/^lease_[a-f0-9]+\.(?:raw|env|pass)$/i.test(f)) continue;
          secureWipeAndUnlink(path.join(leaseDir, f));
          cleaned += 1;
        }
      }
    } catch {
      // ignore dir scan errors on shutdown
    }
    return { cleaned };
  }

  async function executeBrokeredHttpRequest({
    keyName,
    url,
    method = 'GET',
    headers = {},
    body = undefined,
    injectAs = 'bearer',
    headerName = 'Authorization',
    actorRole = 'agent',
    roomId = '',
    timeoutMs = 15_000,
  } = {}) {
    const normKey = normalizeSecretKey(keyName);
    if (!normKey) {
      throw makeHttpError(400, '密钥键名无效');
    }
    // SSRF check (blocks 169.254.169.254, metadata.google.internal, link-local, etc.)
    const parsedUrl = assertSafeOutboundTargetUrl(url, { allowPrivateLan: true });

    const row = db.db
      .prepare('SELECT * FROM vault_secrets WHERE key_name = ? LIMIT 1')
      .get(normKey);
    if (!row) {
      throw makeHttpError(404, `密钥不存在: ${normKey}`);
    }

    const rawPlaintext = decryptSecretValue(row.ciphertext, row.iv, row.auth_tag, masterKey);
    const unpacked = unpackStoredSecret(rawPlaintext, row.category, parseJsonSafe(row.metadata_json, {}));
    const plaintext = unpacked.value;
    const placeholder = `{{vault:${normKey}}}`;
    let injectedViaPlaceholder = false;

    let finalUrl = String(url).trim();
    if (finalUrl.includes(placeholder)) {
      finalUrl = finalUrl.replaceAll(placeholder, encodeURIComponent(plaintext));
      injectedViaPlaceholder = true;
    }

    const finalHeaders = {};
    if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
      for (const [k, v] of Object.entries(headers)) {
        if (v === undefined || v === null) continue;
        let valStr = String(v);
        if (valStr.includes(placeholder)) {
          valStr = valStr.replaceAll(placeholder, plaintext);
          injectedViaPlaceholder = true;
        }
        finalHeaders[k] = valStr;
      }
    }

    let finalBody = body;
    if (typeof body === 'string') {
      if (body.includes(placeholder)) {
        finalBody = body.replaceAll(placeholder, plaintext);
        injectedViaPlaceholder = true;
      }
    } else if (body !== undefined && body !== null && typeof body === 'object') {
      const jsonStr = JSON.stringify(body);
      if (jsonStr.includes(placeholder)) {
        finalBody = jsonStr.replaceAll(placeholder, plaintext);
        injectedViaPlaceholder = true;
      } else {
        finalBody = jsonStr;
      }
      if (!Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        finalHeaders['Content-Type'] = 'application/json';
      }
    }

    const mode = String(injectAs || 'bearer').trim().toLowerCase();
    const targetHeader = String(headerName || 'Authorization').trim() || 'Authorization';
    if (!injectedViaPlaceholder) {
      if (mode === 'header') {
        finalHeaders[targetHeader] = plaintext;
      } else if (mode === 'basic') {
        const b64 = Buffer.from(plaintext, 'utf8').toString('base64');
        finalHeaders[targetHeader] = `Basic ${b64}`;
      } else if (mode !== 'none') {
        finalHeaders[targetHeader] = `Bearer ${plaintext}`;
      }
    }

    const upperMethod = String(method || 'GET').trim().toUpperCase();
    const ts = nowIso();
    db.db
      .prepare('UPDATE vault_secrets SET last_used_at = ? WHERE key_name = ?')
      .run(ts, normKey);

    addAuditLog({
      secretKey: normKey,
      action: 'broker_http',
      actorRole: actorRole || 'agent',
      roomId,
      riskLevel: 'medium',
      note: `${upperMethod} ${parsedUrl.origin}${parsedUrl.pathname}`,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, Math.min(60_000, Number(timeoutMs) || 15_000)));
    timer.unref?.();

    const sanitizeOutput = (text) => {
      let s = String(text ?? '');
      if (plaintext && s.includes(plaintext)) {
        s = s.replaceAll(plaintext, '[REDACTED:VAULT]');
      }
      return redactSecrets(s);
    };

    try {
      const fetchOpts = {
        method: upperMethod,
        headers: finalHeaders,
        redirect: 'manual',
        signal: controller.signal,
      };
      if (finalBody !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
        fetchOpts.body = finalBody;
      }
      const resp = await fetch(finalUrl, fetchOpts);
      const rawText = await resp.text();
      const respHeaders = {};
      resp.headers.forEach((v, k) => {
        respHeaders[k] = sanitizeOutput(v);
      });
      return {
        ok: resp.ok,
        status: resp.status,
        statusText: resp.statusText,
        headers: respHeaders,
        body: sanitizeOutput(rawText),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function createSecretRequest({
    roomId,
    batchId = '',
    stepId = '',
    planMsgId = '',
    promptMsgId = '',
    secretKey,
    label = '',
    category = 'other',
    targetHost = '',
    authType,
    username,
    port,
    sshMeta,
    reason = '',
    requestedByRole = 'guardian',
    riskLevel = 'low',
  } = {}) {
    const cleanRoomId = String(roomId || '').trim();
    if (!cleanRoomId) {
      throw makeHttpError(400, 'roomId 不能为空');
    }
    const normKey = normalizeSecretKey(secretKey);
    if (!normKey) {
      throw makeHttpError(400, 'secretKey 不能为空且需包含有效字符');
    }

    const id = generateId('vreq');
    const ts = nowIso();
    const cleanLabel = String(label || '').trim().slice(0, 120) || normKey;
    const cleanCategory = normalizeCategory(category);
    const cleanTargetHost = String(targetHost || '').trim().slice(0, 200);
    const cleanReason = String(reason || '').trim().slice(0, 500);
    const cleanRole = String(requestedByRole || 'guardian').trim().slice(0, 64) || 'guardian';
    const cleanRisk = normalizeRiskLevel(riskLevel);

    const cleanAuthType = normalizeSshAuthType(authType ?? sshMeta?.authType);
    const cleanUsername = String(username ?? sshMeta?.username ?? '').trim().slice(0, 120);
    const hasExplicitPort =
      (port !== undefined && port !== null && port !== '') ||
      (sshMeta?.port !== undefined && sshMeta?.port !== null && sshMeta?.port !== '');
    const cleanPort = hasExplicitPort
      ? normalizeSshPort(port ?? sshMeta?.port, 22)
      : cleanCategory === 'ssh'
        ? 22
        : undefined;
    const extraObj = {};
    if (cleanAuthType) extraObj.authType = cleanAuthType;
    if (cleanUsername) extraObj.username = cleanUsername;
    if (cleanPort !== undefined) extraObj.port = cleanPort;
    const extraJson = Object.keys(extraObj).length > 0 ? JSON.stringify(extraObj) : '';

    db.db
      .prepare(
        `INSERT INTO vault_secret_requests (
          id, room_id, batch_id, step_id, plan_msg_id, prompt_msg_id,
          secret_key, label, category, target_host, extra_json, reason,
          requested_by_role, risk_level, status, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, '')`
      )
      .run(
        id,
        cleanRoomId,
        String(batchId || '').trim().slice(0, 128),
        String(stepId || '').trim().slice(0, 128),
        String(planMsgId || '').trim().slice(0, 128),
        String(promptMsgId || '').trim().slice(0, 128),
        normKey,
        cleanLabel,
        cleanCategory,
        cleanTargetHost,
        extraJson,
        cleanReason,
        cleanRole,
        cleanRisk,
        ts
      );

    addAuditLog({
      secretKey: normKey,
      action: 'request_secret',
      actorRole: cleanRole,
      roomId: cleanRoomId,
      riskLevel: cleanRisk,
      note: cleanReason || `requestId=${id}`,
    });

    const created = getSecretRequest(id);
    try {
      emitAgentChatEvent('vault_request_created', {
        roomId: cleanRoomId,
        request: created,
        at: ts,
      });
    } catch {
      // non-blocking SSE notification
    }
    return created;
  }

  function decorateRequestWithMode(mapped) {
    if (!mapped) return null;
    const exists = Boolean(getSecretMeta(mapped.secretKey));
    return {
      ...mapped,
      hasExistingSecret: exists,
      mode: exists ? 'update' : 'create',
    };
  }

  function getSecretRequest(requestId) {
    const id = String(requestId || '').trim();
    if (!id) return null;
    const row = db.db
      .prepare('SELECT * FROM vault_secret_requests WHERE id = ? LIMIT 1')
      .get(id);
    return decorateRequestWithMode(mapRequestRow(row));
  }

  function listSecretRequests({ roomId = '', status = '' } = {}) {
    const where = [];
    const params = [];
    const cleanRoom = String(roomId || '').trim();
    if (cleanRoom) {
      where.push('room_id = ?');
      params.push(cleanRoom);
    }
    const cleanStatus = String(status || '').trim().toLowerCase();
    if (cleanStatus && cleanStatus !== 'all') {
      if (!VALID_REQUEST_STATUSES.has(cleanStatus)) {
        throw makeHttpError(400, `无效的 status: ${cleanStatus}`);
      }
      where.push('status = ?');
      params.push(cleanStatus);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db.db
      .prepare(
        `SELECT * FROM vault_secret_requests
         ${whereSql}
         ORDER BY created_at DESC, rowid DESC
         LIMIT 200`
      )
      .all(...params);
    return rows.map((r) => decorateRequestWithMode(mapRequestRow(r)));
  }

  function fulfillSecretRequest(
    requestId,
    {
      value,
      label,
      category,
      description,
      targetHost,
      authType,
      username,
      port,
      password,
      privateKey,
      passphrase,
      sshMeta,
      actorRole = 'user',
    } = {}
  ) {
    const reqObj = getSecretRequest(requestId);
    if (!reqObj) {
      throw makeHttpError(404, `密钥采集请求不存在: ${requestId}`);
    }
    if (reqObj.status !== 'pending') {
      throw makeHttpError(409, `该密钥采集请求已结束（当前状态: ${reqObj.status}）`);
    }
    const effectiveCategory = normalizeCategory(
      category !== undefined && String(category).trim() ? category : reqObj.category || 'other'
    );
    const hasSecretInput =
      (typeof value === 'string' && value.length > 0) ||
      (effectiveCategory === 'ssh' &&
        ((typeof password === 'string' && password.length > 0) ||
          (typeof privateKey === 'string' && privateKey.trim().length > 0)));
    if (!hasSecretInput) {
      throw makeHttpError(400, '提交的密钥内容 value 不能为空');
    }

    const effectiveTargetHost =
      targetHost !== undefined ? String(targetHost).trim().slice(0, 200) : reqObj.targetHost || '';
    const resolvedAuthType =
      authType !== undefined ? authType : sshMeta?.authType !== undefined ? sshMeta.authType : reqObj.authType;
    const resolvedUsername =
      username !== undefined ? username : sshMeta?.username !== undefined ? sshMeta.username : reqObj.username;
    const resolvedPort =
      port !== undefined ? port : sshMeta?.port !== undefined ? sshMeta.port : reqObj.port;

    const secretMeta = upsertSecret({
      keyName: reqObj.secretKey,
      value,
      label: label !== undefined && String(label).trim() ? label : reqObj.label || reqObj.secretKey,
      category: effectiveCategory,
      description: description !== undefined ? description : reqObj.reason || '',
      targetHost: effectiveTargetHost,
      authType: resolvedAuthType,
      username: resolvedUsername,
      port: resolvedPort,
      password,
      privateKey,
      passphrase,
      sshMeta,
      source: 'chat_card',
      actorRole,
      roomId: reqObj.roomId,
    });

    let updatedExtraJson = '';
    if (secretMeta?.sshMeta) {
      updatedExtraJson = JSON.stringify({
        authType: secretMeta.sshMeta.authType,
        username: secretMeta.sshMeta.username || '',
        port: normalizeSshPort(secretMeta.sshMeta.port, 22),
      });
    } else {
      const preservedExtra = {};
      if (reqObj.authType) preservedExtra.authType = reqObj.authType;
      if (reqObj.username) preservedExtra.username = reqObj.username;
      if (reqObj.port) preservedExtra.port = normalizeSshPort(reqObj.port, 22);
      updatedExtraJson = Object.keys(preservedExtra).length > 0 ? JSON.stringify(preservedExtra) : '';
    }

    const ts = nowIso();
    db.db
      .prepare(
        "UPDATE vault_secret_requests SET status = 'fulfilled', target_host = ?, extra_json = ?, resolved_at = ? WHERE id = ?"
      )
      .run(effectiveTargetHost, updatedExtraJson, ts, reqObj.id);

    addAuditLog({
      secretKey: reqObj.secretKey,
      action: 'fulfill_request',
      actorRole: actorRole || 'user',
      roomId: reqObj.roomId,
      riskLevel: reqObj.riskLevel,
      note: `requestId=${reqObj.id}`,
    });

    const updatedRequest = getSecretRequest(reqObj.id);
    return {
      request: updatedRequest,
      secretMeta,
    };
  }

  function cancelSecretRequest(requestId, { reason = '', actorRole = 'user' } = {}) {
    const reqObj = getSecretRequest(requestId);
    if (!reqObj) {
      throw makeHttpError(404, `密钥采集请求不存在: ${requestId}`);
    }
    if (reqObj.status !== 'pending') {
      throw makeHttpError(409, `该密钥采集请求已结束（当前状态: ${reqObj.status}）`);
    }

    const ts = nowIso();
    db.db
      .prepare("UPDATE vault_secret_requests SET status = 'cancelled', resolved_at = ? WHERE id = ?")
      .run(ts, reqObj.id);

    addAuditLog({
      secretKey: reqObj.secretKey,
      action: 'cancel_request',
      actorRole: actorRole || 'user',
      roomId: reqObj.roomId,
      riskLevel: 'low',
      note: reason ? `requestId=${reqObj.id} reason=${reason}` : `requestId=${reqObj.id}`,
    });

    const updatedRequest = getSecretRequest(reqObj.id);
    return {
      request: updatedRequest,
    };
  }

  function listAuditLogs({ limit = 80, secretKey = '' } = {}) {
    const safeLimit = Math.min(500, Math.max(1, Number.parseInt(String(limit ?? '80'), 10) || 80));
    const normKey = secretKey ? normalizeSecretKey(secretKey) : '';
    const rows = normKey
      ? db.db
          .prepare(
            `SELECT * FROM vault_audit_logs
             WHERE secret_key = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?`
          )
          .all(normKey, safeLimit)
      : db.db
          .prepare(
            `SELECT * FROM vault_audit_logs
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?`
          )
          .all(safeLimit);
    return rows.map(mapAuditRow);
  }

  function migratePersonalNotesToVault(noteIds = [], { actorRole = 'user' } = {}) {
    if (!Array.isArray(noteIds) || noteIds.length === 0) {
      throw makeHttpError(400, 'noteIds 必须为非空数组');
    }

    const migrated = [];
    const skipped = [];
    const seenNoteIds = new Set();

    for (const rawId of noteIds) {
      const noteId = String(rawId ?? '').trim();
      if (!noteId || seenNoteIds.has(noteId)) continue;
      seenNoteIds.add(noteId);

      const noteRow = db.db
        .prepare("SELECT id, title, body, archived_at FROM personal_notes WHERE id = ? AND deleted_at = '' LIMIT 1")
        .get(noteId);

      if (!noteRow) {
        skipped.push({ noteId, noteTitle: '', reason: '随手记不存在或已删除' });
        continue;
      }

      const noteTitle = String(noteRow.title || '').trim();
      const entries = extractSecretEntriesFromNote(noteRow);
      if (entries.length === 0) {
        skipped.push({ noteId, noteTitle, reason: '随手记正文为空，无可迁移密钥' });
        continue;
      }

      const storedForNote = [];
      let verifiedAll = true;
      let verifyFailureReason = '';

      for (const entry of entries) {
        try {
          const meta = upsertSecret({
            keyName: entry.keyName,
            value: entry.value,
            label: entry.label,
            category: entry.category,
            description: entry.description,
            targetHost: entry.targetHost,
            source: 'migrated_note',
            actorRole,
          });

          // Mandatory read-back decrypt verification (100% exact match) before deleting source note
          const storedRow = db.db
            .prepare('SELECT category, metadata_json, ciphertext, iv, auth_tag FROM vault_secrets WHERE key_name = ? LIMIT 1')
            .get(meta.keyName);
          if (!storedRow) {
            verifiedAll = false;
            verifyFailureReason = `回读校验失败：未找到已写入条目 ${meta.keyName}`;
            break;
          }
          const roundTripRaw = decryptSecretValue(
            storedRow.ciphertext,
            storedRow.iv,
            storedRow.auth_tag,
            masterKey
          );
          const roundTripUnpacked = unpackStoredSecret(
            roundTripRaw,
            storedRow.category,
            parseJsonSafe(storedRow.metadata_json, {})
          );
          const expectedStoredValue =
            meta.category === 'ssh' && meta.sshMeta?.authType === 'private_key'
              ? normalizePemPrivateKey(entry.value)
              : entry.value;
          if (roundTripUnpacked.value !== expectedStoredValue) {
            verifiedAll = false;
            verifyFailureReason = `回读解密校验不匹配：${meta.keyName}`;
            break;
          }

          storedForNote.push({
            noteId,
            noteTitle,
            secretKey: meta.keyName,
            maskedPreview: meta.maskedPreview,
            category: meta.category,
          });
        } catch (err) {
          verifiedAll = false;
          verifyFailureReason = err?.message || '加密写入或回读校验异常';
          break;
        }
      }

      if (!verifiedAll || storedForNote.length !== entries.length) {
        skipped.push({
          noteId,
          noteTitle,
          reason: verifyFailureReason || '回读校验未通过，已保留原随手记',
        });
        continue;
      }

      // Soft-delete source personal_note using the same deleted_at mechanism as personal.mjs
      if (typeof db.deletePersonalNote === 'function') {
        db.deletePersonalNote(noteId, { force: true });
      } else {
        const ts = nowIso();
        db.db
          .prepare("UPDATE personal_notes SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''")
          .run(ts, ts, noteId);
      }

      addAuditLog({
        secretKey: storedForNote.map((x) => x.secretKey).join(',').slice(0, 64),
        action: 'migrate_note',
        actorRole: actorRole || 'user',
        roomId: '',
        riskLevel: 'medium',
        note: `从随手记 ${noteId} 迁移 ${storedForNote.length} 条密钥并软删除原记录`,
      });

      migrated.push(...storedForNote);
    }

    syncRedactor();
    return { migrated, skipped };
  }

  function addEventListener(fn) {
    if (typeof fn !== 'function') return () => {};
    resolvedListeners.add(fn);
    return () => {
      resolvedListeners.delete(fn);
    };
  }

  function removeEventListener(fn) {
    resolvedListeners.delete(fn);
  }

  async function emitResolved(payload = {}) {
    try {
      emitAgentChatEvent('vault_request_resolved', {
        roomId: payload?.request?.roomId || '',
        action: payload?.action || 'resolved',
        request: payload?.request || null,
        secretMeta: payload?.secretMeta || null,
      });
    } catch {
      // non-blocking SSE
    }

    const listeners = [...resolvedListeners];
    for (const fn of listeners) {
      try {
        await fn(payload);
      } catch {
        // isolate listener errors
      }
    }
  }

  function storeSystemSecret(keyName, plaintext, meta = {}) {
    const stored = upsertSecret({
      keyName,
      value: plaintext,
      label: meta.label || keyName,
      category: meta.category || 'api_key',
      description: meta.description || '',
      targetHost: meta.targetHost || '',
      source: meta.source || 'system_config',
      actorRole: 'system',
    });
    return `vault://${stored.keyName}`;
  }

  function resolveSecretRef(rawValue) {
    if (!isVaultRef(rawValue)) {
      return String(rawValue ?? '');
    }
    const rawKey = rawValue.slice('vault://'.length);
    const normKey = normalizeSecretKey(rawKey);
    if (!normKey) return '';
    const row = db.db
      .prepare('SELECT category, metadata_json, ciphertext, iv, auth_tag FROM vault_secrets WHERE key_name = ? LIMIT 1')
      .get(normKey);
    if (!row) return '';
    try {
      const rawPt = decryptSecretValue(row.ciphertext, row.iv, row.auth_tag, masterKey);
      return unpackStoredSecret(rawPt, row.category, parseJsonSafe(row.metadata_json, {})).value;
    } catch {
      return '';
    }
  }

  function deleteSystemSecret(refOrKey) {
    return deleteSecret(refOrKey, {
      actorRole: 'system',
      note: '删除系统配置引用密钥',
    });
  }

  return {
    isVaultRef,
    storeSystemSecret,
    resolveSecretRef,
    deleteSystemSecret,
    syncRedactor,
    listSecrets,
    getSecretMeta,
    upsertSecret,
    deleteSecret,
    revealSecret,
    issueSecretLease,
    cleanupExpiredLeases,
    executeBrokeredHttpRequest,
    createSecretRequest,
    getSecretRequest,
    listSecretRequests,
    fulfillSecretRequest,
    cancelSecretRequest,
    listAuditLogs,
    migratePersonalNotesToVault,
    addEventListener,
    removeEventListener,
    onResolved: addEventListener,
    onRequestResolved: addEventListener,
    emitResolved,
  };
}
