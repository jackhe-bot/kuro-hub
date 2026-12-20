import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyPassword } from '../auth.mjs';
import {
  buildClashYaml,
  buildNoticeClashYaml,
  getBlockedReason,
  parseNodeImport,
} from '../clash-builder.mjs';
import { generateId, generateToken, maskSecret } from '../db.mjs';
import {
  API_CSP,
  SECURITY_HEADERS,
  readJsonBody,
  resolveBaseUrl,
  safeDecodeURIComponent,
  sendError,
  sendJson,
  sendText,
} from '../http-utils.mjs';
import { previewTarget } from '../mesh-routing.mjs';
import { normalizeRuleGroup } from '../rule-templates.mjs';
import { validateRuleSources } from '../rule-source-validation.mjs';
import { describeSite } from '../site-access.mjs';
import { emitAgentChatEvent } from '../lib/agent-chat-events.mjs';
import {
  SESSION_TOOL_MCP_DEFS,
  executeSessionTool,
} from '../lib/session-tools.mjs';
import {
  SKILL_TOOL_MCP_DEFS,
  SKILL_WRITE_TOOL_MCP_DEFS,
  checkSelfAdminTokenCaptureGuard,
  executeSkillTool,
} from '../lib/skill-tools.mjs';
import {
  MEMORY_MCP_TOOLS,
  createMemoryToolExecutor,
} from '../lib/memory-tools.mjs';
import {
  ALL_EXTERNAL_MCPS,
  ALL_HOMENET_SCOPES,
  CORE_HUB_SCOPES,
  CORE_HUB_SCOPES_META,
  buildRolePluginCatalog,
  collectAllowedExternalMcpIds,
  getDefaultRoleMcpPolicy,
  getRoleMcpPolicyView,
  loadRoleMcpPolicy,
  normalizeRoleId,
  resolveEffectiveScopesForRole,
  saveRoleMcpPolicy,
} from '../lib/role-mcp-policy.mjs';
import {
  getUsageAccounting,
  invalidateSharedUsageSources,
  resetUsagePeriod,
} from '../usage-accounting.mjs';
import { probeNodeTcp } from '../adapters/vps-providers.mjs';
import {
  DEFAULT_ACP_MODEL,
  buildAcpTaskSpec,
  isAcpModelId,
  makeIdempotencyKey,
} from '../adapters/dsh.mjs';
import {
  deleteUnifiedSchedule,
  getScheduleRunDetail,
  listScheduleRuns,
  listUnifiedSchedules,
  runUnifiedScheduleNow,
  saveUnifiedSchedule,
  toggleUnifiedSchedule,
} from '../agent-schedules.mjs';
import {
  ASSISTANT_ROOM_ID,
  DEFAULT_ROOM_ID,
  buildProviderQuotas,
  dispatchSessionMessageFromTool,
  ensureAgentChatSchema,
  getRoomById,
  getRoomMessages,
  listSubagentsForParent,
  sendSubagentFollowUp,
  spawnOrReuseSubagent,
  stopRoomInFlightTasks,
} from './agent-chat.mjs';
import { BUILTIN_ICONS, iconUrlForSlug } from './iconhub.mjs';
import { createPersonalLockManager } from './personal.mjs';
import { EMPTY_PORTAL, portalFromRules, validatePortal } from './portal.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRIDGE_SCRIPT_PATH = path.resolve(__dirname, '../../scripts/homenet-mcp-stdio.mjs');

export const MCP_SCOPES = Object.freeze([
  'read',
  'write',
  'high_risk',
  'personal_notes',
  'personal_ledger',
  'vault_lease',
]);
const MCP_SCOPE_SET = new Set(MCP_SCOPES);
const DYNAMIC_PLUGIN_SCOPE_RE = /^plugin:[a-z0-9][a-z0-9_-]{0,63}$/;
function isValidMcpScope(scope) {
  return MCP_SCOPE_SET.has(scope) || DYNAMIC_PLUGIN_SCOPE_RE.test(scope);
}

export const SUPPORTED_MCP_VERSIONS = Object.freeze([
  '2025-03-26',
  '2024-11-05',
  '2025-06-18',
]);
const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';
const MAX_CALL_LOGS_RETAINED = 500;
const LEDGER_PIN_SECURITY_KEY = 'ledger_pin_hash';

const DANGEROUS_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;

const initializedMcpDbs = new WeakSet();
const fallbackLocksByDb = new WeakMap();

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

function getPersonalLock(ctx) {
  if (ctx?.personalLock) return ctx.personalLock;
  if (!ctx?.db) return null;
  let lock = fallbackLocksByDb.get(ctx.db);
  if (!lock) {
    lock = createPersonalLockManager(ctx.db);
    fallbackLocksByDb.set(ctx.db, lock);
  }
  return lock;
}

const SAFE_NON_SECRET_KEY_SET = new Set([
  'pinned',
  'pinconfigured',
  'tokenid',
  'tokenname',
  'tokenprefix',
  'rotatetoken',
  'clearstaticcredential',
  'clearadaptersecret',
  'clearmodelgatewaykey',
  'cleartoken',
  'clearapitoken',
  'clearauthtoken',
  'hasauthtoken',
  'authtokenmask',
  'contextbudgettokens',
  'inputtokens',
  'outputtokens',
  'totaltokens',
  'keyname',
  'key_name',
  'secretkey',
  'secret_key',
]);

function isSensitiveArgKey(key) {
  const k = String(key || '').trim();
  if (!k) return false;
  const lower = k.toLowerCase();
  if (SAFE_NON_SECRET_KEY_SET.has(lower) || lower.endsWith('tokens')) {
    return false;
  }
  return (
    lower === 'pin' ||
    lower === 'currentpin' ||
    lower === 'newpin' ||
    lower.endsWith('_pin') ||
    lower.includes('password') ||
    lower.includes('passwd') ||
    lower.includes('secret') ||
    lower.includes('apikey') ||
    lower.includes('api_key') ||
    lower.includes('credential') ||
    lower.includes('token') ||
    lower === 'cred' ||
    lower === 'bearer' ||
    lower === 'key'
  );
}

export function sanitizeArgsForAudit(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((item) => sanitizeArgsForAudit(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS_JSON_KEYS.has(k)) continue;
    if (isSensitiveArgKey(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeArgsForAudit(v, depth + 1);
    }
  }
  return out;
}

function summarizeArgsText(args) {
  try {
    const clean = sanitizeArgsForAudit(args || {});
    const str = JSON.stringify(clean);
    return str.length > 1000 ? `${str.slice(0, 1000)}…` : str;
  } catch {
    return '{}';
  }
}

// =============================================================================
// Schema & Token Management
// =============================================================================

export function ensureMcpSchema(db) {
  if (!db?.db) return;
  if (initializedMcpDbs.has(db.db)) return;

  db.db.exec(`
    CREATE TABLE IF NOT EXISTS agent_mcp_tokens (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      scopes_json TEXT NOT NULL,
      bound_role_id TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      last_used_at TEXT,
      call_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_mcp_call_logs (
      id TEXT PRIMARY KEY,
      token_id TEXT,
      token_name TEXT,
      tool_name TEXT NOT NULL,
      scope_required TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      args_summary TEXT,
      error TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_mcp_calls_created
      ON agent_mcp_call_logs(created_at DESC);
  `);

  try {
    const tokenCols = db.db.prepare('PRAGMA table_info(agent_mcp_tokens)').all();
    if (Array.isArray(tokenCols) && !tokenCols.some((c) => c.name === 'bound_role_id')) {
      db.db.exec("ALTER TABLE agent_mcp_tokens ADD COLUMN bound_role_id TEXT NOT NULL DEFAULT ''");
    }
  } catch {
    // ignore if column already exists or schema check unsupported
  }

  initializedMcpDbs.add(db.db);
}

function normalizeScopes(rawScopes) {
  if (!Array.isArray(rawScopes)) {
    throw makeHttpError(400, 'scopes 必须为权限域数组');
  }
  const unique = [];
  for (const item of rawScopes) {
    const s = String(item ?? '').trim();
    if (!s) continue;
    if (!isValidMcpScope(s)) {
      throw makeHttpError(
        400,
        `无效的权限域 "${s}"，允许值: ${MCP_SCOPES.join(', ')} 或 plugin:<id>`
      );
    }
    if (!unique.includes(s)) unique.push(s);
  }
  if (unique.length === 0) {
    throw makeHttpError(400, '至少需要勾选一个 MCP 权限域（例如 read）');
  }
  return unique;
}

function normalizeBoundRoleId(raw) {
  if (raw === undefined || raw === null) return '';
  const role = String(raw).trim();
  if (!role) return '';
  if (!SAFE_MCP_ROLE_ID_RE.test(role)) {
    throw makeHttpError(400, `无效的绑定角色 ID: ${role.slice(0, 40)}`);
  }
  return role;
}

function mapTokenRow(row) {
  if (!row) return null;
  let scopes = [];
  try {
    const parsed = JSON.parse(row.scopes_json || '[]');
    if (Array.isArray(parsed)) scopes = parsed.filter((s) => isValidMcpScope(s));
  } catch {
    scopes = [];
  }
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.token_prefix,
    scopes,
    boundRoleId: typeof row.bound_role_id === 'string' ? row.bound_role_id.trim() : '',
    enabled: Boolean(row.enabled),
    lastUsedAt: row.last_used_at || null,
    callCount: Number(row.call_count || 0),
    createdAt: row.created_at,
  };
}

export function listMcpTokens(db) {
  ensureMcpSchema(db);
  const rows = db.db
    .prepare('SELECT * FROM agent_mcp_tokens ORDER BY created_at DESC, id DESC')
    .all();
  return rows.map(mapTokenRow);
}

export function createMcpToken(db, { name, scopes = ['read'], boundRoleId = '' } = {}) {
  ensureMcpSchema(db);
  const cleanName = String(name ?? '').trim();
  if (!cleanName || cleanName.length > 64) {
    throw makeHttpError(400, '令牌名称必填且不超过 64 个字符');
  }
  const validScopes = normalizeScopes(scopes);
  const cleanBoundRoleId = normalizeBoundRoleId(boundRoleId);

  const rawHex = crypto.randomBytes(24).toString('hex'); // 48 hex chars
  const rawToken = `hm_mcp_${rawHex}`;
  const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
  // Strictly expose only first 11 chars ("hm_mcp_" + 4 hex chars) + "..."
  const tokenPrefix = `${rawToken.slice(0, 11)}...`;
  const id = generateId('mcptok');
  const ts = nowIso();

  db.db
    .prepare(`
      INSERT INTO agent_mcp_tokens (
        id, name, token_hash, token_prefix, scopes_json, bound_role_id,
        enabled, last_used_at, call_count, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, 0, ?)
    `)
    .run(id, cleanName, tokenHash, tokenPrefix, JSON.stringify(validScopes), cleanBoundRoleId, ts);

  const saved = db.db.prepare('SELECT * FROM agent_mcp_tokens WHERE id = ?').get(id);
  return {
    rawToken,
    token: mapTokenRow(saved),
  };
}

export function updateMcpToken(db, id, patch = {}) {
  ensureMcpSchema(db);
  const cleanId = String(id ?? '').trim();
  const existing = db.db.prepare('SELECT * FROM agent_mcp_tokens WHERE id = ?').get(cleanId);
  if (!existing) return null;

  const sets = [];
  const params = [];

  if (patch.name !== undefined) {
    const cleanName = String(patch.name ?? '').trim();
    if (!cleanName || cleanName.length > 64) {
      throw makeHttpError(400, '令牌名称必填且不超过 64 个字符');
    }
    sets.push('name = ?');
    params.push(cleanName);
  }
  if (patch.scopes !== undefined) {
    const validScopes = normalizeScopes(patch.scopes);
    sets.push('scopes_json = ?');
    params.push(JSON.stringify(validScopes));
  }
  if (patch.boundRoleId !== undefined || patch.bound_role_id !== undefined) {
    const rawBound = patch.boundRoleId !== undefined ? patch.boundRoleId : patch.bound_role_id;
    const cleanBoundRoleId = normalizeBoundRoleId(rawBound);
    sets.push('bound_role_id = ?');
    params.push(cleanBoundRoleId);
  }
  if (patch.enabled !== undefined) {
    sets.push('enabled = ?');
    params.push(patch.enabled ? 1 : 0);
  }

  if (sets.length > 0) {
    params.push(cleanId);
    db.db.prepare(`UPDATE agent_mcp_tokens SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  return mapTokenRow(db.db.prepare('SELECT * FROM agent_mcp_tokens WHERE id = ?').get(cleanId));
}

export function deleteMcpToken(db, id) {
  ensureMcpSchema(db);
  const cleanId = String(id ?? '').trim();
  if (!cleanId) return false;
  const res = db.db.prepare('DELETE FROM agent_mcp_tokens WHERE id = ?').run(cleanId);
  return Number(res.changes || 0) > 0;
}

function recordMcpCallLog(
  db,
  {
    tokenId = '',
    tokenName = '',
    toolName,
    scopeRequired,
    status,
    durationMs,
    argsSummary = '',
    error = '',
  }
) {
  ensureMcpSchema(db);
  const id = generateId('mcpcall');
  const ts = nowIso();
  db.db
    .prepare(`
      INSERT INTO agent_mcp_call_logs (
        id, token_id, token_name, tool_name, scope_required,
        status, duration_ms, args_summary, error, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      String(tokenId || ''),
      String(tokenName || ''),
      String(toolName || ''),
      String(scopeRequired || 'read'),
      status,
      Math.max(0, Math.round(Number(durationMs || 0))),
      String(argsSummary || ''),
      String(error || '').slice(0, 1000),
      ts
    );

  // Retain at most MAX_CALL_LOGS_RETAINED (500) recent records
  db.db
    .prepare(`
      DELETE FROM agent_mcp_call_logs
      WHERE id NOT IN (
        SELECT id FROM agent_mcp_call_logs
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
      )
    `)
    .run(MAX_CALL_LOGS_RETAINED);
}

function listRecentMcpCalls(db, limit = 100) {
  ensureMcpSchema(db);
  const safeLimit = Math.min(500, Math.max(1, Number(limit) || 100));
  const rows = db.db
    .prepare(
      'SELECT * FROM agent_mcp_call_logs ORDER BY created_at DESC, rowid DESC LIMIT ?'
    )
    .all(safeLimit);
  return rows.map((r) => ({
    id: r.id,
    tokenId: r.token_id || '',
    tokenName: r.token_name || '',
    toolName: r.tool_name,
    scopeRequired: r.scope_required,
    status: r.status,
    durationMs: Number(r.duration_ms || 0),
    argsSummary: r.args_summary || '',
    error: r.error || '',
    createdAt: r.created_at,
  }));
}

function extractRawMcpTokenFromRequest(req) {
  const xHeader = req.headers['x-mcp-token'];
  if (typeof xHeader === 'string' && xHeader.trim()) {
    return xHeader.trim();
  }
  const auth = String(req.headers.authorization || '').trim();
  if (/^Bearer\s+/i.test(auth)) {
    const candidate = auth.replace(/^Bearer\s+/i, '').trim();
    if (candidate.startsWith('hm_mcp_')) {
      return candidate;
    }
  }
  return '';
}

function verifyMcpBearerToken(db, rawToken) {
  if (!rawToken || typeof rawToken !== 'string' || !/^hm_mcp_[0-9a-f]{48}$/i.test(rawToken)) {
    return null;
  }
  ensureMcpSchema(db);
  const candidateDigest = crypto.createHash('sha256').update(rawToken, 'utf8').digest();
  const enabledRows = db.db
    .prepare('SELECT * FROM agent_mcp_tokens WHERE enabled = 1')
    .all();

  let matchedRow = null;
  for (const row of enabledRows) {
    if (typeof row.token_hash !== 'string' || row.token_hash.length !== 64) continue;
    const rowDigest = Buffer.from(row.token_hash, 'hex');
    if (rowDigest.length === candidateDigest.length && crypto.timingSafeEqual(rowDigest, candidateDigest)) {
      matchedRow = row;
    }
  }

  if (!matchedRow) return null;
  const mapped = mapTokenRow(matchedRow);
  return {
    type: 'token',
    kind: 'mcp_token',
    tokenId: mapped.id,
    tokenName: mapped.name,
    auditActor: `mcp:${mapped.name}`,
    boundRoleId: mapped.boundRoleId || '',
    scopes: new Set(mapped.scopes),
    lockActor: {
      id: `mcp_token:${mapped.id}`,
      sessionToken: `mcp_token:${mapped.id}`,
      username: `mcp:${mapped.name}`,
    },
  };
}

function buildAdminSessionPrincipal(user) {
  if (!user || user.role !== 'admin') return null;
  const adminKey = String(user.sessionToken || user.id || `admin:${user.username || 'admin'}`);
  return {
    type: 'admin_session',
    kind: 'admin_user',
    tokenId: 'admin',
    tokenName: user.username || 'admin',
    auditActor: user.username || 'admin',
    boundRoleId: '',
    scopes: new Set(MCP_SCOPES),
    lockActor: {
      id: adminKey,
      sessionToken: user.sessionToken || adminKey,
      username: user.username || 'admin',
    },
  };
}

function resolveMcpPrincipal(ctx) {
  const rawMcpToken = extractRawMcpTokenFromRequest(ctx.req);
  if (rawMcpToken) {
    return verifyMcpBearerToken(ctx.db, rawMcpToken);
  }
  // If an explicit Bearer header was sent that wasn't validated into ctx.user, reject it
  const authHeader = String(ctx.req.headers.authorization || '').trim();
  if (authHeader && !ctx.user) {
    return null;
  }
  if (ctx.user?.role === 'admin') {
    return buildAdminSessionPrincipal(ctx.user);
  }
  return null;
}

function extractRequestRoleFromRequest(ctx) {
  const rawHeader = ctx?.req?.headers?.['x-homenet-role'];
  const headerVal = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const queryVal = ctx?.url?.searchParams?.get('role');
  const headerStr = String(headerVal ?? '').trim();
  const queryStr = String(queryVal ?? '').trim();
  const raw = (headerStr || queryStr).toLowerCase();
  if (!raw) return '';
  const normalized = normalizeRoleId(raw);
  if (!normalized) {
    throw makeHttpError(400, `无效的 X-Homenet-Role 角色标识: ${raw.slice(0, 40)}`);
  }
  return normalized;
}

function applyRequestRoleToPrincipal(db, principal, requestRole = '') {
  if (!principal) return null;
  const tokenScopes = principal.scopes instanceof Set ? new Set(principal.scopes) : new Set();
  let effectiveList = [...tokenScopes];
  const boundRole = normalizeRoleId(principal.boundRoleId || '');
  const cleanRequestRole = normalizeRoleId(requestRole || '');

  if (boundRole) {
    effectiveList = resolveEffectiveScopesForRole(db, boundRole, effectiveList);
  }
  if (cleanRequestRole) {
    effectiveList = resolveEffectiveScopesForRole(db, cleanRequestRole, effectiveList);
  }

  const effectiveSet = new Set(effectiveList);
  return {
    ...principal,
    requestRole: cleanRequestRole,
    tokenScopes,
    scopes: effectiveSet,
    effectiveScopes: effectiveSet,
  };
}

function checkPrincipalHomenetRoleAccess(db, principal) {
  if (!principal) {
    return { allowed: false, reason: '未认证的 MCP 访问主体' };
  }
  if (principal.type === 'admin_session' || principal.kind === 'admin_user') {
    return { allowed: true, reason: '' };
  }
  const allowedRoles = readHomenetAllowedRoles(db);
  if (!Array.isArray(allowedRoles) || allowedRoles.length === 0) {
    return {
      allowed: false,
      reason: '权限不足：Kuro Hub 内置 MCP 当前未向任何角色开放授权（allowedRoles 为空）',
    };
  }
  const boundRoleId = String(principal.boundRoleId || '').trim();
  if (boundRoleId && !isRoleAllowedForHomenetMcp(db, boundRoleId)) {
    return {
      allowed: false,
      reason: `权限不足：当前 MCP 令牌绑定角色 "${boundRoleId}" 未在 Kuro Hub 内置 MCP 授权白名单中`,
    };
  }
  const requestRole = String(principal.requestRole || '').trim();
  if (requestRole && !isRoleAllowedForHomenetMcp(db, requestRole)) {
    return {
      allowed: false,
      reason: `权限不足：请求角色 "${requestRole}" 未在 Kuro Hub 内置 MCP 授权白名单中`,
    };
  }
  return { allowed: true, reason: '' };
}

// =============================================================================
// Helper Functions for Domain Tools
// =============================================================================

function ensurePortalTable(db) {
  db.db.exec(
    'CREATE TABLE IF NOT EXISTS portal_config (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL)'
  );
}

function readPortalConfigFromDb(db) {
  ensurePortalTable(db);
  const row = db.db.prepare('SELECT revision, body FROM portal_config WHERE id=1').get();
  return row ? { ...JSON.parse(row.body), revision: row.revision } : structuredClone(EMPTY_PORTAL);
}

function probeSingleTcp(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const start = Date.now();
    let done = false;
    const sock = net.createConnection({ host, port });
    const finish = (online) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      resolve({ online, latencyMs: online ? Math.max(1, Date.now() - start) : null });
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

async function probePortalServicesQuick(services, config) {
  if (config?.demoMode) {
    const statuses = {};
    services.forEach((svc, idx) => {
      if (svc?.id) statuses[svc.id] = { online: true, latencyMs: 8 + (idx % 5) * 4 };
    });
    return { checkedAt: nowIso(), statuses };
  }
  const statuses = {};
  await Promise.all(
    services.map(async (svc) => {
      if (!svc?.id || !svc?.href) return;
      try {
        const u = new URL(svc.href);
        const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
        statuses[svc.id] = await probeSingleTcp(u.hostname.replace(/^\[|\]$/g, ''), port);
      } catch {
        statuses[svc.id] = { online: false, latencyMs: null };
      }
    })
  );
  return { checkedAt: nowIso(), statuses };
}

function listIconHubMerged(db) {
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS iconhub_icons (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      is_override INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  const customRows = db.db.prepare('SELECT * FROM iconhub_icons ORDER BY updated_at DESC').all();
  const customByLower = new Map(customRows.map((r) => [r.slug.toLowerCase(), r]));
  const builtinLowerSet = new Set(BUILTIN_ICONS.map((b) => b.slug.toLowerCase()));

  const icons = [];
  for (const r of customRows) {
    if (builtinLowerSet.has(r.slug.toLowerCase())) continue;
    icons.push({
      slug: r.slug,
      name: r.name,
      category: r.category,
      mimeType: r.mime_type,
      sizeBytes: Number(r.size_bytes || 0),
      url: iconUrlForSlug(r.slug),
      builtin: false,
      overridden: false,
      updatedAt: r.updated_at,
    });
  }
  for (const b of BUILTIN_ICONS) {
    const ov = customByLower.get(b.slug.toLowerCase());
    icons.push({
      slug: ov ? ov.slug : b.slug,
      name: ov ? ov.name : b.name,
      category: ov ? ov.category : b.category,
      mimeType: ov ? ov.mime_type : b.file.endsWith('.svg') ? 'image/svg+xml' : 'image/png',
      url: iconUrlForSlug(ov ? ov.slug : b.slug),
      legacyUrl: `/portal-icons/${b.file}`,
      builtin: true,
      overridden: Boolean(ov),
    });
  }
  return {
    total: icons.length,
    customCount: icons.filter((i) => !i.builtin).length,
    builtinCount: icons.filter((i) => i.builtin).length,
    icons,
  };
}

function renderNotesMarkdownExport(notes) {
  const lines = [
    '# 个人随手记导出',
    '',
    `> 导出时间：${nowIso()}  |  记录数：${notes.length}`,
    '',
  ];
  for (const n of notes) {
    const heading = n.title ? n.title : n.occurredAt.slice(0, 16).replace('T', ' ');
    lines.push(`## ${heading}`);
    const meta = [`时间：${n.occurredAt}`];
    if (n.location) meta.push(`地点：${n.location}`);
    if (n.archived) meta.push(`已归档（${n.archivedAt}）`);
    lines.push(`- ${meta.join(' · ')}`);
    lines.push('');
    if (n.body) {
      lines.push(n.body);
      lines.push('');
    }
    lines.push('---');
    lines.push('');
  }
  return lines.join('\n');
}

const LEDGER_KIND_LABELS = {
  lend: '借出',
  collect: '收回',
  borrow: '借入',
  repay: '偿还',
  gift_out: '随礼',
  gift_in: '收礼',
};

function renderLedgerCsvExport(overview) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const fmtYuan = (cents) => {
    const n = Math.trunc(Number(cents || 0));
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
  };
  const grpMap = new Map((overview.groups || []).map((g) => [g.id, g.name]));
  const header = ['日期', '联系人', '类型', '自定义分类', '金额(元)', '渠道', '分组', '备注', '创建时间'];
  const rows = [header.map(esc).join(',')];
  for (const e of overview.entries || []) {
    rows.push(
      [
        e.date,
        e.person,
        LEDGER_KIND_LABELS[e.kind] || e.kind,
        e.categoryName || '',
        fmtYuan(e.amount),
        e.channel || '其他',
        e.groupId ? grpMap.get(e.groupId) || e.groupId : '',
        e.note || '',
        e.createdAt || '',
      ]
        .map(esc)
        .join(',')
    );
  }
  return `${rows.join('\n')}\n`;
}

// =============================================================================
// Full Tool Catalog Across All HomeNet Hub Domains (All Names <= 32 chars)
// =============================================================================

const READ_ONLY_SESSION_TOOLS = new Set(['hub_session_list', 'hub_session_read']);

async function invokeHubSessionTool(toolName, args, ctx, principal) {
  const db = ctx.db;
  const dsh = ctx.dsh || null;
  ensureAgentChatSchema(db);
  const copilotCtx = {
    config: ctx.config,
    db,
    pve: ctx.pve,
    openlucky: ctx.openlucky,
    waf: ctx.waf,
    headscale: ctx.headscale,
    headscaleDns: ctx.headscaleDns,
    dsh,
    scheduler: ctx.scheduler,
    personalLock: getPersonalLock(ctx),
    vault: ctx.vault || null,
    user: ctx.user || null,
    actor: principal?.auditActor || 'mcp',
  };
  return executeSessionTool({
    db,
    dsh,
    callerRoom: null,
    callerRole: { id: 'chief', name: '小黑' },
    callerScope: 'global',
    toolName,
    args: args || {},
    emitEvent: emitAgentChatEvent,
    dispatchMessage: (p) =>
      dispatchSessionMessageFromTool({
        db,
        dsh,
        copilotCtx,
        ...(p && typeof p === 'object' ? p : {}),
      }),
    stopRoom: (rid) => stopRoomInFlightTasks(db, dsh, rid),
  });
}

function buildSessionMcpTools() {
  return (Array.isArray(SESSION_TOOL_MCP_DEFS) ? SESSION_TOOL_MCP_DEFS : []).map((def) => {
    const toolName = String(def?.name || '').trim();
    const isReadOnly = READ_ONLY_SESSION_TOOLS.has(toolName);
    const scope =
      def?.scope && MCP_SCOPE_SET.has(def.scope) ? def.scope : isReadOnly ? 'read' : 'write';
    let description = String(def?.description || '');
    const inputSchema =
      def?.inputSchema && typeof def.inputSchema === 'object'
        ? structuredClone(def.inputSchema)
        : { type: 'object', properties: {} };

    if (toolName === 'hub_session_manage') {
      if (!inputSchema.properties || typeof inputSchema.properties !== 'object') {
        inputSchema.properties = {};
      }
      const actionProp = inputSchema.properties.action;
      if (actionProp && typeof actionProp === 'object') {
        if (Array.isArray(actionProp.enum)) {
          for (const extraAction of ['settle', 'unsettle']) {
            if (!actionProp.enum.includes(extraAction)) {
              actionProp.enum.push(extraAction);
            }
          }
        }
        if (
          typeof actionProp.description === 'string' &&
          !actionProp.description.includes('settle')
        ) {
          actionProp.description = `${actionProp.description}；支持 settle（收起，不归档）/ unsettle（取消收起）`;
        }
      }
      if (description && !description.includes('settle')) {
        description = `${description} 支持 settle（收起，不归档）与 unsettle（取消收起）。`;
      }
    }

    return {
      name: toolName,
      scope,
      domain: def?.domain || 'agent_chat',
      description,
      inputSchema,
      ...(def?.annotations
        ? { annotations: def.annotations }
        : isReadOnly
          ? { annotations: { readOnlyHint: true } }
          : {}),
      async handler(args, ctx, principal) {
        return invokeHubSessionTool(toolName, args, ctx, principal);
      },
    };
  });
}

function resolvePrincipalSkillRoleFilters(principal) {
  const roles = [];
  const bound = String(principal?.boundRoleId || '').trim();
  const reqRole = String(principal?.requestRole || '').trim();
  if (bound) roles.push(bound);
  if (reqRole && !roles.some((r) => r.toLowerCase() === reqRole.toLowerCase())) {
    roles.push(reqRole);
  }
  return roles;
}

function buildSkillMcpTools(defs = SKILL_TOOL_MCP_DEFS) {
  return (Array.isArray(defs) ? defs : []).map((def) => {
    const scope = def.scope || 'read';
    const isReadOnly = def.readOnly !== false && scope === 'read';
    return {
      name: def.name,
      scope,
      domain: def.domain || 'agent_chat',
      description: def.description,
      inputSchema: structuredClone(def.inputSchema),
      annotations: def.annotations
        ? structuredClone(def.annotations)
        : { readOnlyHint: isReadOnly },
      async handler(args, ctx, principal) {
        ensureAgentChatSchema(ctx.db);
        const roleIds = resolvePrincipalSkillRoleFilters(principal);
        const callerRoleId = String(principal?.requestRole || principal?.boundRoleId || '').trim();
        const effectiveScopes =
          principal?.effectiveScopes instanceof Set
            ? [...principal.effectiveScopes]
            : principal?.scopes instanceof Set
              ? [...principal.scopes]
              : [];
        const roomPermissionMode = String(
          args?.roomPermissionMode || args?.permissionMode || ''
        ).trim();
        const res = executeSkillTool(def.name, args || {}, {
          db: ctx.db,
          roleId: callerRoleId,
          roleIds,
          coreScopes: effectiveScopes,
          roomPermissionMode,
          allowSkillWrite:
            principal?.type === 'admin_session' || effectiveScopes.includes('write'),
          actor: callerRoleId || principal?.tokenName || 'mcp',
        });
        if (!res?.ok) {
          throw makeHttpError(res?.statusCode || 400, res?.error || '技能工具执行失败');
        }
        return res;
      },
    };
  });
}

function buildMemoryMcpTools() {
  return (Array.isArray(MEMORY_MCP_TOOLS) ? MEMORY_MCP_TOOLS : []).map((def) => {
    const toolName = String(def?.name || '').trim();
    const isReadOnly = toolName === 'memory_search';
    return {
      name: toolName,
      scope: isReadOnly ? 'read' : 'write',
      acceptedScopes: isReadOnly ? ['read', 'write', 'personal_notes'] : ['write', 'personal_notes'],
      domain: 'memory',
      description: String(def?.description || ''),
      inputSchema:
        def?.inputSchema && typeof def.inputSchema === 'object'
          ? structuredClone(def.inputSchema)
          : { type: 'object', properties: {} },
      ...(isReadOnly ? { annotations: { readOnlyHint: true } } : {}),
      async handler(args, ctx, principal) {
        const callerRoleId =
          String(principal?.requestRole || principal?.boundRoleId || '').trim() || 'chief';
        const executor = createMemoryToolExecutor({
          db: ctx.db,
          roleId: callerRoleId,
          roomId: String(args?.roomId || args?.room_id || '').trim(),
          roomKind: callerRoleId === 'chief' ? 'assistant' : 'dm',
        });
        const res = await executor.execute(toolName, args || {});
        if (res && res.ok === false) {
          throw makeHttpError(res.statusCode || 400, res.error || `记忆工具 ${toolName} 执行失败`);
        }
        return res;
      },
    };
  });
}

const MCP_TOOLS = [
  // -------------------- 1. READ SCOPE (18 Tools) --------------------
  {
    name: 'homenet_health',
    scope: 'read',
    domain: 'overview',
    description: '读取 HomeNet Hub 运行时间、运行模式以及 Headscale / OpenLucky / WAF / PVE / DSH 各子系统健康状态。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      const { config, headscale, openlucky, waf, pve, dsh, startedAt } = ctx;
      const [meshOv, luckyOv, pveOv, wafSt] = await Promise.all([
        headscale ? headscale.getOverview() : Promise.resolve({ status: 'unconfigured' }),
        openlucky ? openlucky.getOverview() : Promise.resolve({ status: 'unconfigured' }),
        pve ? pve.getOverview().catch(() => ({ status: 'error' })) : Promise.resolve({ status: 'unconfigured' }),
        waf ? waf.getStatus().catch(() => ({ status: 'error' })) : Promise.resolve({ status: 'unconfigured' }),
      ]);
      return {
        ok: true,
        service: 'homenet-hub',
        version: config?.version || '1.0.0',
        mode: config?.demoMode ? 'demo' : 'live',
        uptimeSec: startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0,
        integrations: {
          headscale: meshOv.status,
          openlucky: luckyOv.status,
          waf: wafSt.status,
          pve: pveOv.status,
          dsh: dsh ? dsh.getPublicConfig().mode : 'unconfigured',
        },
      };
    },
  },
  {
    name: 'overview_get',
    scope: 'read',
    domain: 'overview',
    description: '获取全局网络中枢总览：VPS 节点与订阅配额汇总、组网/反代/证书状态、流量曲线、24h 安全统计与最近审计。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      const { db, headscale, openlucky, pve } = ctx;
      const [meshOv, luckyOv, pveOv] = await Promise.all([
        headscale.getOverview(),
        openlucky.getOverview(),
        pve ? pve.getOverview().catch((err) => ({ status: 'error', message: err.message, summary: null })) : Promise.resolve(null),
      ]);
      const nodes = db.listNodes();
      const subs = db.listSubscriptions();
      const secSummary = db.getSecuritySummary24h();
      const certDays = (luckyOv.certificates || [])
        .map((c) => c.daysLeft)
        .filter((d) => typeof d === 'number');
      return {
        summary: {
          vpsTotal: nodes.length,
          vpsOnline: nodes.filter((n) => n.status === 'online').length,
          subTotal: subs.length,
          subActive: subs.filter((s) => s.status === 'active').length,
          subExhausted: subs.filter((s) => s.status === 'exhausted').length,
          meshTotal: meshOv.summary?.total || 0,
          meshOnline: meshOv.summary?.online || 0,
          meshPendingRoutes: meshOv.summary?.pendingRoutes || 0,
          proxyDomains: luckyOv.summary?.domainsTotal || 0,
          certTotal: luckyOv.summary?.certsTotal || 0,
          certMinDaysLeft: certDays.length ? Math.min(...certDays) : null,
          ...secSummary,
        },
        pveSummary: pveOv ? { status: pveOv.status, ...(pveOv.summary || {}) } : null,
        trafficSeries: db.getTrafficSeries(),
        recentAudits: db.listAudits({ limit: 20 }),
      };
    },
  },
  {
    name: 'settings_get',
    scope: 'read',
    domain: 'overview',
    description: '读取全局系统设置（已自动脱敏）与运行环境元信息。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      const { config, db, startedAt, vault } = ctx;
      const rawSettings = db.getSettings();
      if (Array.isArray(rawSettings[MCP_CUSTOM_SERVERS_KEY])) {
        const iconMap = readMcpServerIcons(db);
        const migrated = readCustomMcpServers(db, vault);
        rawSettings[MCP_CUSTOM_SERVERS_KEY] = migrated.map((s) =>
          toPublicCustomMcpServer(s, iconMap, vault)
        );
      }
      return {
        settings: rawSettings,
        system: {
          nodeVersion: process.version,
          version: config?.version || '1.0.0',
          demoMode: Boolean(config?.demoMode),
          uptimeSec: startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0,
        },
      };
    },
  },
  {
    name: 'audits_list',
    scope: 'read',
    domain: 'overview',
    description: '分页查询全局操作审计日志（支持按模块、关键字、时间窗口筛选）。',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: '页码（默认 1）' },
        limit: { type: 'integer', description: '每页条数（1..200，默认 20）' },
        module: { type: 'string', description: '按模块过滤，如 vps / sub / mesh / openlucky / pve / mcp' },
        search: { type: 'string', description: '关键字搜索' },
        hours: { type: 'number', description: '仅看最近 N 小时（0 为不限）' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      return ctx.db.auditPage({
        page: args.page ?? 1,
        limit: args.limit ?? 20,
        module: args.module || '',
        search: args.search || '',
        hours: args.hours ?? 0,
      });
    },
  },
  {
    name: 'portal_get',
    scope: 'read',
    domain: 'portal',
    description: '读取统一导航门户分组与服务卡片列表；传 probe=true 时附带各入口端口实时连通状态。',
    inputSchema: {
      type: 'object',
      properties: {
        probe: { type: 'boolean', description: '是否探测各门户服务 TCP 连通性与延迟' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const { db, openlucky, config } = ctx;
      let portal = readPortalConfigFromDb(db);
      if (portal.revision === 0 && portal.services.length === 0 && openlucky) {
        try {
          const ov = await openlucky.getOverview();
          if (ov.status !== 'error') {
            portal = portalFromRules(ov);
          }
        } catch {
          // keep empty portal fallback
        }
      }
      if (args.probe) {
        const probeResult = await probePortalServicesQuick(portal.services || [], config);
        return { ...portal, probe: probeResult };
      }
      return portal;
    },
  },
  {
    name: 'gateway_routes_list',
    scope: 'read',
    domain: 'gateway',
    description: '列出透明认证网关的所有子域名路由规则（gateway / oidc / direct）。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      const { db, config } = ctx;
      return {
        routes: db.listGatewayRoutes(),
        gatewayUpstreamUrl: config?.gateway?.upstreamUrl || '',
        cookieDomain: config?.auth?.cookieDomain || '',
        lanAutologinConfigured: Boolean(config?.gateway?.lanAutologinUrl),
      };
    },
  },
  {
    name: 'iconhub_list',
    scope: 'read',
    domain: 'iconhub',
    description: '查询 IconHub 图标库（含内置 31 枚与自定义上传图标），支持分类与关键词过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '按分类过滤' },
        search: { type: 'string', description: '按名称或 slug 模糊过滤' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const data = listIconHubMerged(ctx.db);
      let icons = data.icons;
      if (args.category) {
        const cat = String(args.category).trim().toLowerCase();
        icons = icons.filter((i) => String(i.category || '').toLowerCase() === cat);
      }
      if (args.search) {
        const q = String(args.search).trim().toLowerCase();
        icons = icons.filter(
          (i) => i.slug.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)
        );
      }
      return { ...data, filteredTotal: icons.length, icons };
    },
  },
  {
    name: 'vps_nodes_list',
    scope: 'read',
    domain: 'vps',
    description: '列出全部 VPS 节点及在线/流量配额汇总（自动隐藏密钥）；可选传 parseImportText 解析 vless/vmess/hy2/trojan 分享链接。',
    inputSchema: {
      type: 'object',
      properties: {
        parseImportText: { type: 'string', description: '可选：只读解析节点分享链接文本' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const nodes = ctx.db.listNodes();
      const online = nodes.filter((n) => n.status === 'online').length;
      const enabled = nodes.filter((n) => n.enabled).length;
      const out = {
        summary: {
          total: nodes.length,
          online,
          offline: enabled - online,
          enabled,
        },
        nodes,
      };
      if (typeof args.parseImportText === 'string' && args.parseImportText.trim()) {
        out.parsedImport = parseNodeImport(args.parseImportText);
      }
      return out;
    },
  },
  {
    name: 'subscriptions_list',
    scope: 'read',
    domain: 'sub',
    description: '列出所有 Clash/Mihomo 订阅及精确流量核算状态；指定 subscriptionId 时额外预览 Clash YAML 与活跃设备列表。',
    inputSchema: {
      type: 'object',
      properties: {
        subscriptionId: { type: 'string', description: '可选：指定订阅 ID 以附带 YAML 预览与设备列表' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const { db } = ctx;
      const subs = db.listSubscriptions().map((sub) => ({
        ...sub,
        tokenMasked: `${String(sub.token || '').slice(0, 4)}****`,
        token: undefined,
        usageAccounting: getUsageAccounting(db, sub),
      }));

      if (args.subscriptionId) {
        const sub = db.getSubscription(String(args.subscriptionId).trim());
        if (!sub) throw makeHttpError(404, `订阅不存在: ${args.subscriptionId}`);
        const settings = db.getSettings();
        const blocked = sub.status !== 'active';
        const reason = blocked ? getBlockedReason(sub) : '';
        const yaml = blocked
          ? buildNoticeClashYaml(sub, settings, reason)
          : buildClashYaml(sub, db.listNodesWithSecrets(), settings, db.listRuleTemplates());
        const devices = db.listSubscriptionDevices(sub.id);
        return {
          subscriptions: subs,
          detail: {
            subscriptionId: sub.id,
            blocked,
            reason,
            devices,
            yaml,
          },
        };
      }

      return { subscriptions: subs };
    },
  },
  {
    name: 'rules_list',
    scope: 'read',
    domain: 'sub',
    description: '获取全部 Clash 路由规则分组（rule_groups）与分流规则模板（rule_templates）。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      return {
        defaultTemplateId: ctx.db.getSettings().defaultRuleTemplate || 'standard',
        groups: ctx.db.listRuleGroups(),
        templates: ctx.db.listRuleTemplates(),
      };
    },
  },
  {
    name: 'mesh_overview',
    scope: 'read',
    domain: 'mesh',
    description: '读取 Headscale/Tailscale 私有组网节点、路由审批与域名分流策略；传 previewTarget 可预测目标 IP/域名命中的组网路由。',
    inputSchema: {
      type: 'object',
      properties: {
        previewTarget: { type: 'string', description: '可选：输入目标 IP 或域名，预测其在组网中的路由走向' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const overview = await ctx.headscale.getOverview();
      const routingRules = ctx.db.listMeshRoutingRules();
      let routePreview = null;
      if (typeof args.previewTarget === 'string' && args.previewTarget.trim()) {
        routePreview = await previewTarget(args.previewTarget.trim(), overview.nodes || []);
      }
      return {
        ...overview,
        routingRules,
        ...(routePreview ? { routePreview } : {}),
      };
    },
  },
  {
    name: 'openlucky_overview',
    scope: 'read',
    domain: 'openlucky',
    description: '获取 OpenLucky 反向代理规则、内外网配对站点、SSL 证书剩余天数、ModSecurity WAF 状态与配置快照备份列表。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      const { db, openlucky, waf } = ctx;
      const [overview, wafStatus] = await Promise.all([
        openlucky.getOverview(),
        waf ? waf.getStatus() : Promise.resolve(null),
      ]);
      const settings = db.getSettings();
      return {
        ...overview,
        sites: (overview.pairedDomains || []).map((p) =>
          describeSite([p.defaultRule, p.homeRule].filter(Boolean))
        ),
        waf: wafStatus,
        backups: openlucky.listBackups(),
        certPolicy: {
          certAutoRenewEnabled: Boolean(settings.certAutoRenewEnabled ?? true),
          certRenewBeforeDays: Number(settings.certRenewBeforeDays ?? 15),
        },
      };
    },
  },
  {
    name: 'logs_query',
    scope: 'read',
    domain: 'logs',
    description: '查询统一安全与异常事件中心（WAF 攻击拦截、反代 502/504、登录失败、节点掉线、证书告警）。',
    inputSchema: {
      type: 'object',
      properties: {
        hours: { type: 'number', description: '时间范围小时数（默认 24，传 0 查询全部）' },
        category: { type: 'string', description: 'attack | proxy_error | auth_fail | vps_offline | sub_limit | cert | system | all' },
        source: { type: 'string', description: 'waf | openlucky | auth | vps | sub | mesh | scheduler | all' },
        severity: { type: 'string', description: 'danger | warn | info | all' },
        host: { type: 'string', description: '按目标主机域名精确过滤' },
        search: { type: 'string', description: '全文搜索关键字' },
        page: { type: 'integer', description: '页码（默认 1）' },
        limit: { type: 'integer', description: '条数（默认 50，最大 500）' },
        refresh: { type: 'boolean', description: '是否先主动拉取最新外部 WAF/OpenLucky 日志' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const { db, scheduler } = ctx;
      const hours = args.hours !== undefined ? Number(args.hours) : 24;
      if (args.refresh && scheduler && typeof scheduler.ingestExternalAnomalies === 'function') {
        await scheduler
          .ingestExternalAnomalies({
            hours: hours > 0 ? Math.min(720, hours) : 720,
            force: true,
          })
          .catch(() => {});
      }
      return db.listSecurityEvents({
        hours,
        category: args.category || 'all',
        source: args.source || 'all',
        severity: args.severity || 'all',
        host: args.host || '',
        search: args.search || '',
        page: args.page ?? 1,
        limit: args.limit ?? 50,
      });
    },
  },
  {
    name: 'pve_overview',
    scope: 'read',
    domain: 'pve',
    description: '获取 Proxmox VE 宿主机集群、全部 QEMU 虚拟机与 LXC 容器运行状态、存储池水位及近期任务。',
    inputSchema: {
      type: 'object',
      properties: {
        hostId: { type: 'string', description: '可选：指定 PVE 主机 ID' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const hostId = String(args.hostId || '').trim();
      return {
        hosts: ctx.db.listPveHosts(),
        overview: await ctx.pve.getOverview({ hostId }),
      };
    },
  },
  {
    name: 'pve_guest_detail',
    scope: 'read',
    domain: 'pve',
    description: '查询单个 PVE 虚拟机/容器（qemu/lxc）的硬件配置、网卡 IP、快照列表及可选 RRD 性能监控曲线。',
    inputSchema: {
      type: 'object',
      required: ['node', 'type', 'vmid'],
      properties: {
        node: { type: 'string', description: 'PVE 节点名，如 pve 或 pve-demo' },
        type: { type: 'string', enum: ['qemu', 'lxc'], description: '实例类型 qemu 或 lxc' },
        vmid: { type: 'integer', description: 'VMID（>= 100）' },
        timeframe: { type: 'string', enum: ['hour', 'day', 'week', 'month'], description: '若传入则一并返回 RRD 性能曲线' },
        hostId: { type: 'string', description: '可选 PVE 主机 ID' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const hostId = String(args.hostId || '').trim();
      const detail = await ctx.pve.getGuestDetail(args.node, args.type, args.vmid, { hostId });
      if (args.timeframe) {
        const rrd = await ctx.pve.getGuestRrd(args.node, args.type, args.vmid, {
          timeframe: args.timeframe,
          hostId,
        });
        return { detail, rrd };
      }
      return { detail };
    },
  },
  {
    name: 'pve_node_info',
    scope: 'read',
    domain: 'pve',
    description: '查询 PVE 宿主机的物理磁盘 SMART、核心服务状态、APT 更新、外部存储挂载配置与定时备份计划。',
    inputSchema: {
      type: 'object',
      required: ['node'],
      properties: {
        node: { type: 'string', description: 'PVE 节点名' },
        hostId: { type: 'string', description: '可选 PVE 主机 ID' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const hostId = String(args.hostId || '').trim();
      const [system, storagesConfig, backupJobs] = await Promise.all([
        ctx.pve.getNodeSystem(args.node, { hostId }),
        ctx.pve.getStoragesConfig({ hostId }),
        ctx.pve.getBackupJobs({ hostId }),
      ]);
      return { system, storagesConfig, backupJobs };
    },
  },
  {
    name: 'chat_status',
    scope: 'read',
    domain: 'agent_chat',
    description: '读取 Agent 聊天室房间列表、DSH 角色阵容、LiteLLM 模型网关同步列表与三大家族额度摘要；指定 roomId 可读取最近消息。',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string', description: '可选：指定房间 ID 读取最近消息' },
        messageLimit: { type: 'integer', description: '读取消息条数（1..100，默认 20）' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const { db, dsh } = ctx;
      ensureAgentChatSchema(db);
      const rooms = db.db
        .prepare('SELECT id, name, description, default_role_id, team_mode, auto_egm_review, pinned, updated_at FROM agent_chat_rooms ORDER BY pinned DESC, updated_at DESC')
        .all();
      const [roles, catalog, gatewayModels] = await Promise.all([
        dsh ? dsh.fetchRoles({ includeRemote: true }) : Promise.resolve([]),
        dsh ? dsh.fetchModels() : Promise.resolve([]),
        dsh ? dsh.listGatewayModels() : Promise.resolve({ synced: false, models: [] }),
      ]);
      const quotas = buildProviderQuotas({
        catalog,
        roles,
        geminiQuota: dsh?._geminiQuotaState?.cache || null,
        deepseekBalance: dsh?._deepseekBalanceCache?.data || null,
      });

      let recentMessages = undefined;
      if (args.roomId) {
        const limit = Math.min(100, Math.max(1, Number(args.messageLimit) || 20));
        recentMessages = db.db
          .prepare(
            'SELECT id, room_id, sender_type, sender_name, role_id, content, status, dsh_task_id, created_at FROM agent_chat_messages WHERE room_id = ? ORDER BY created_at DESC LIMIT ?'
          )
          .all(String(args.roomId).trim(), limit)
          .reverse();
      }

      return {
        dshConfig: dsh ? dsh.getPublicConfig() : null,
        rooms,
        roles,
        modelsCatalog: catalog,
        gatewayModels,
        providerQuotas: quotas,
        ...(recentMessages !== undefined ? { recentMessages } : {}),
      };
    },
  },
  {
    name: 'schedules_list',
    scope: 'read',
    domain: 'schedules',
    description: '合并查询 DSH 原生定时计划与 HomeNet 本地增强定时任务；传 scheduleId 可一并读取历史运行记录，传 reportId 读取单次报告详情。',
    inputSchema: {
      type: 'object',
      properties: {
        includeRemote: { type: 'boolean', description: '是否同步远端 DSH desk_plans（默认 true）' },
        engine: { type: 'string', enum: ['local', 'dsh'], description: '配合 scheduleId/reportId 指定引擎' },
        scheduleId: { type: 'string', description: '可选：读取该计划的近期执行记录' },
        reportId: { type: 'string', description: '可选：读取单次执行报告详情' },
        before: { type: 'string', description: '分页游标' },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      const { db, dsh } = ctx;
      if (args.reportId) {
        return getScheduleRunDetail(
          { db, dsh },
          { engine: args.engine || 'local', reportId: args.reportId }
        );
      }
      const list = await listUnifiedSchedules({
        db,
        dsh,
        includeRemote: args.includeRemote !== false,
      });
      if (args.scheduleId) {
        const runs = await listScheduleRuns(
          { db, dsh },
          { engine: args.engine || 'local', id: args.scheduleId, before: args.before || '' }
        );
        return { ...list, runs };
      }
      return list;
    },
  },
  ...buildSkillMcpTools(),

  // -------------------- 2. WRITE SCOPE (13 Tools) --------------------
  {
    name: 'portal_upsert_item',
    scope: 'write',
    domain: 'portal',
    description: '乐观锁原子增/改/删单个导航门户分组或单个服务卡片，自动校验并递增 revision，绝不误覆盖整页其余卡片。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['service', 'group'], description: '操作对象类型（默认 service）' },
        action: { type: 'string', enum: ['upsert', 'delete'], description: 'upsert 新增/更新，或 delete 删除（默认 upsert）' },
        id: { type: 'string', description: '分组或服务卡片 ID（新增时可省略自动生成）' },
        name: { type: 'string', description: '分组或服务名称' },
        href: { type: 'string', description: '服务完整 http(s) 地址（target=service 时使用）' },
        groupId: { type: 'string', description: '所属分组 ID（省略时可使用 groupName 或落入默认分组）' },
        groupName: { type: 'string', description: '所属分组名称（若不存在则自动新建该分组）' },
        icon: { type: 'string', description: '图标路径，如 /i/emby 或 /portal-icons/icon-01.png' },
        pinned: { type: 'boolean', description: '是否置顶展示' },
        description: { type: 'string', description: '简短描述（<=120字）' },
        useBackendProxy: { type: 'boolean', description: '是否启用后端代理标记' },
        proxyDomain: { type: 'string', description: '关联网关代理域名' },
        expectedRevision: { type: 'integer', description: '可选：乐观锁期望版本号，不匹配则返回 409' },
      },
    },
    async handler(args, ctx) {
      const { db } = ctx;
      ensurePortalTable(db);
      const target = String(args.target || 'service').trim().toLowerCase();
      const action = String(args.action || 'upsert').trim().toLowerCase();
      if (target !== 'service' && target !== 'group') {
        throw makeHttpError(400, 'target 仅支持 service 或 group');
      }
      if (action !== 'upsert' && action !== 'delete') {
        throw makeHttpError(400, 'action 仅支持 upsert 或 delete');
      }

      db.db.exec('BEGIN IMMEDIATE');
      try {
        const current = readPortalConfigFromDb(db);
        if (
          args.expectedRevision !== undefined &&
          Number(args.expectedRevision) !== current.revision
        ) {
          throw makeHttpError(
            409,
            `门户 revision 冲突（期望 ${args.expectedRevision}，当前 ${current.revision}），请先调用 portal_get 刷新`
          );
        }

        const groups = current.groups.map((g) => ({ ...g }));
        const services = current.services.map((s) => ({ ...s }));
        let affectedItem = null;

        if (target === 'group') {
          if (action === 'delete') {
            const gid = String(args.id || '').trim();
            if (!gid) throw makeHttpError(400, '删除分组需要提供 id');
            if (services.some((s) => s.groupId === gid)) {
              throw makeHttpError(409, `分组 "${gid}" 下仍有服务卡片，请先移除或迁移服务`);
            }
            const idx = groups.findIndex((g) => g.id === gid);
            if (idx === -1) throw makeHttpError(404, `门户分组不存在: ${gid}`);
            affectedItem = groups.splice(idx, 1)[0];
          } else {
            const gName = String(args.name || '').trim();
            if (!gName) throw makeHttpError(400, '分组名称 name 不能为空');
            const existingIdx = args.id
              ? groups.findIndex((g) => g.id === String(args.id).trim())
              : groups.findIndex((g) => g.name === gName);
            if (existingIdx >= 0) {
              groups[existingIdx] = { ...groups[existingIdx], name: gName };
              affectedItem = groups[existingIdx];
            } else {
              const gid = args.id
                ? String(args.id).trim()
                : `g-${crypto.randomBytes(6).toString('hex')}`;
              affectedItem = { id: gid, name: gName };
              groups.push(affectedItem);
            }
          }
        } else {
          // target === 'service'
          if (action === 'delete') {
            const sid = String(args.id || '').trim();
            if (!sid) throw makeHttpError(400, '删除门户服务需要提供 id');
            const idx = services.findIndex((s) => s.id === sid);
            if (idx === -1) throw makeHttpError(404, `门户服务卡片不存在: ${sid}`);
            affectedItem = services.splice(idx, 1)[0];
          } else {
            const sid = args.id
              ? String(args.id).trim()
              : `s-${crypto.randomBytes(6).toString('hex')}`;
            const existingIdx = services.findIndex((s) => s.id === sid);
            const prev = existingIdx >= 0 ? services[existingIdx] : null;

            let resolvedGroupId = String(args.groupId ?? prev?.groupId ?? '').trim();
            if (!resolvedGroupId && args.groupName) {
              const gName = String(args.groupName).trim();
              let grp = groups.find((g) => g.name === gName);
              if (!grp) {
                grp = { id: `g-${crypto.randomBytes(6).toString('hex')}`, name: gName };
                groups.push(grp);
              }
              resolvedGroupId = grp.id;
            }
            if (!resolvedGroupId) {
              resolvedGroupId = groups[0]?.id || 'default';
            }

            const mergedService = {
              id: sid,
              name: args.name !== undefined ? String(args.name).trim() : prev?.name || '',
              href: args.href !== undefined ? String(args.href).trim() : prev?.href || '',
              groupId: resolvedGroupId,
              icon: args.icon !== undefined ? String(args.icon) : prev?.icon || '',
              pinned: args.pinned !== undefined ? Boolean(args.pinned) : Boolean(prev?.pinned),
              ...(args.description !== undefined
                ? { description: String(args.description) }
                : prev?.description
                  ? { description: prev.description }
                  : {}),
              ...(args.useBackendProxy !== undefined
                ? { useBackendProxy: Boolean(args.useBackendProxy) }
                : prev?.useBackendProxy
                  ? { useBackendProxy: true }
                  : {}),
              ...(args.proxyDomain !== undefined
                ? { proxyDomain: String(args.proxyDomain) }
                : prev?.proxyDomain
                  ? { proxyDomain: prev.proxyDomain }
                  : {}),
            };

            if (existingIdx >= 0) {
              services[existingIdx] = mergedService;
            } else {
              services.push(mergedService);
            }
            affectedItem = mergedService;
          }
        }

        const validated = validatePortal({
          revision: current.revision,
          groups,
          services,
        });
        validated.revision = current.revision + 1;

        db.db
          .prepare(
            'INSERT INTO portal_config(id, revision, body) VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, body = excluded.body'
          )
          .run(validated.revision, JSON.stringify(validated));
        db.db.exec('COMMIT');

        return {
          ok: true,
          target,
          action,
          revision: validated.revision,
          item: affectedItem,
          groupsCount: validated.groups.length,
          servicesCount: validated.services.length,
        };
      } catch (err) {
        try {
          db.db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        if (!err.statusCode) err.statusCode = 400;
        throw err;
      }
    },
  },
  {
    name: 'vps_node_manage',
    scope: 'write',
    domain: 'vps',
    description: '新增/修改 VPS 节点或触发单节点/全量节点 TCP 连通性探针。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'probe', 'probe_all'] },
        id: { type: 'string', description: 'update / probe 时必填节点 ID' },
        node: { type: 'object', description: 'create 时的节点字段对象（也可直接平铺传入）' },
        patch: { type: 'object', description: 'update 时的更新字段对象（也可直接平铺传入）' },
      },
    },
    async handler(args, ctx) {
      const { db } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'create') {
        const payload = args.node && typeof args.node === 'object' ? args.node : args;
        const created = db.createNode(payload);
        return { ok: true, node: created };
      }
      if (action === 'update') {
        const id = String(args.id || '').trim();
        if (!id) throw makeHttpError(400, 'update 需要提供节点 id');
        const { action: _a, id: _i, patch: rawPatch, ...rest } = args;
        const patch = rawPatch && typeof rawPatch === 'object' ? rawPatch : rest;
        const updated = db.updateNode(id, patch);
        if (!updated) throw makeHttpError(404, `VPS 节点不存在: ${id}`);
        return { ok: true, node: updated };
      }
      if (action === 'probe') {
        const id = String(args.id || '').trim();
        const existing = db.getNode(id);
        if (!existing) throw makeHttpError(404, `VPS 节点不存在: ${id}`);
        const host = existing.domain || existing.publicIp;
        const probe = await probeNodeTcp(host, existing.port, 3500);
        const node = db.updateNode(id, {
          status: probe.reachable ? 'online' : 'offline',
          latencyMs: probe.reachable ? probe.latencyMs : 0,
          lastProbedAt: nowIso(),
        });
        return { ok: true, reachable: probe.reachable, latencyMs: probe.latencyMs, error: probe.error, node };
      }
      if (action === 'probe_all') {
        const enabledNodes = db.listNodes().filter((n) => n.enabled);
        const results = await Promise.all(
          enabledNodes.map(async (n) => {
            const host = n.domain || n.publicIp;
            const probe = await probeNodeTcp(host, n.port, 3500);
            db.updateNode(n.id, {
              status: probe.reachable ? 'online' : 'offline',
              latencyMs: probe.reachable ? probe.latencyMs : 0,
              lastProbedAt: nowIso(),
            });
            return { id: n.id, name: n.name, reachable: probe.reachable, latencyMs: probe.latencyMs };
          })
        );
        return { ok: true, results };
      }
      throw makeHttpError(400, 'action 仅支持 create / update / probe / probe_all');
    },
  },
  {
    name: 'subscription_manage',
    scope: 'write',
    domain: 'sub',
    description: '创建或修改 Clash/Mihomo 订阅（配额、绑定节点、规则模板、并发设备数上限、启停状态）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'update'] },
        id: { type: 'string', description: 'update 时必填订阅 ID' },
        subscription: { type: 'object', description: 'create 字段对象（或平铺传入）' },
        patch: { type: 'object', description: 'update 字段对象（或平铺传入）' },
      },
    },
    async handler(args, ctx) {
      const { db } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'create') {
        const payload =
          args.subscription && typeof args.subscription === 'object' ? args.subscription : args;
        const created = db.createSubscription(payload);
        invalidateSharedUsageSources(db);
        return { ok: true, subscription: created };
      }
      if (action === 'update') {
        const id = String(args.id || '').trim();
        if (!id) throw makeHttpError(400, 'update 需要提供订阅 id');
        const { action: _a, id: _i, patch: rawPatch, ...rest } = args;
        const patch = rawPatch && typeof rawPatch === 'object' ? rawPatch : rest;
        const updated = db.updateSubscription(id, patch);
        if (!updated) throw makeHttpError(404, `订阅不存在: ${id}`);
        invalidateSharedUsageSources(db);
        return { ok: true, subscription: updated };
      }
      throw makeHttpError(400, 'action 仅支持 create 或 update');
    },
  },
  {
    name: 'rule_manage',
    scope: 'write',
    domain: 'sub',
    description: '新建或更新可复用的 Clash 规则分组（group）与分流规则模板（template）。',
    inputSchema: {
      type: 'object',
      required: ['target', 'action'],
      properties: {
        target: { type: 'string', enum: ['group', 'template'] },
        action: { type: 'string', enum: ['create', 'update'] },
        id: { type: 'string', description: 'update 时必填 ID' },
        payload: { type: 'object', description: '规则分组或模板内容' },
      },
    },
    async handler(args, ctx) {
      const { db } = ctx;
      const target = String(args.target || '').trim().toLowerCase();
      const action = String(args.action || '').trim().toLowerCase();
      const { target: _t, action: _a, id: rawId, payload: rawPayload, ...rest } = args;
      const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : rest;

      if (target === 'group') {
        if (action === 'create') {
          const val = normalizeRuleGroup(payload);
          const sources = val.kind === 'remote' ? await validateRuleSources(val.remoteSources) : [];
          return { ok: true, group: db.createRuleGroup(val, sources) };
        }
        if (action === 'update') {
          const id = String(rawId || '').trim();
          const existing = db.getRuleGroup(id);
          if (!existing) throw makeHttpError(404, `规则分组不存在: ${id}`);
          const val = normalizeRuleGroup({ ...existing, ...payload });
          const sources = val.kind === 'remote' ? await validateRuleSources(val.remoteSources) : [];
          return { ok: true, group: db.updateRuleGroup(id, val, sources) };
        }
      } else if (target === 'template') {
        if (action === 'create') {
          return { ok: true, template: db.createRuleTemplate(payload) };
        }
        if (action === 'update') {
          const id = String(rawId || '').trim();
          const updated = db.updateRuleTemplate(id, payload);
          if (!updated) throw makeHttpError(404, `规则模板不存在: ${id}`);
          return { ok: true, template: updated };
        }
      }
      throw makeHttpError(400, 'target 须为 group/template 且 action 须为 create/update');
    },
  },
  {
    name: 'mesh_node_rename',
    scope: 'write',
    domain: 'mesh',
    description: '重命名 Headscale/Tailscale 组网设备显示名称（givenName）。',
    inputSchema: {
      type: 'object',
      required: ['nodeId', 'name'],
      properties: {
        nodeId: { type: 'string', description: '组网设备节点 ID' },
        name: { type: 'string', description: '新设备名称' },
      },
    },
    async handler(args, ctx) {
      return ctx.headscale.renameNode(args.nodeId, args.name);
    },
  },
  {
    name: 'openlucky_backup',
    scope: 'write',
    domain: 'openlucky',
    description: '立即导出一份 OpenLucky 反代与证书配置的本地快照备份。',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: '备份原因标签（默认 mcp-manual）' },
      },
    },
    async handler(args, ctx) {
      const backup = await ctx.openlucky.exportBackup(args.reason || 'mcp-manual');
      return { ok: true, backupFile: backup.filename, sizeBytes: backup.sizeBytes };
    },
  },
  {
    name: 'openlucky_site_save',
    scope: 'write',
    domain: 'openlucky',
    description: '新建或编辑 OpenLucky 配对站点的公网/内网访问开关、后端地址、证书与分组（自动执行写前快照备份）。',
    inputSchema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string', description: '站点完整域名，如 nas.example.com' },
        create: { type: 'boolean', description: '是否为新建站点（默认 false）' },
        name: { type: 'string', description: '显示名称' },
        target: { type: 'string', description: '上游服务 http(s) 地址' },
        publicEnabled: { type: 'boolean', description: '是否开启公网入口 (default listener)' },
        lanEnabled: { type: 'boolean', description: '是否开启内网入口 (home listener)' },
        certificateId: { type: 'string', description: '关联证书 ID' },
        groupId: { type: 'string', description: '关联分组 ID' },
        revision: { type: 'string', description: '可选乐观锁 revision（未传时自动读取最新站点 revision）' },
      },
    },
    async handler(args, ctx) {
      const domain = String(args.domain || '').trim().toLowerCase();
      const create = Boolean(args.create);
      const payload = { ...(args.payload && typeof args.payload === 'object' ? args.payload : args) };
      if (!create && !payload.revision) {
        const ov = await ctx.openlucky.getOverview();
        const existingRules = (ov.webRules || []).filter(
          (r) => String(r.domain || '').toLowerCase() === domain
        );
        const site = describeSite(existingRules);
        if (site?.revision) payload.revision = site.revision;
      }
      return ctx.openlucky.saveSite(domain, payload, create);
    },
  },
  {
    name: 'openlucky_rule_save',
    scope: 'write',
    domain: 'openlucky',
    description: '新建或更新单条 OpenLucky Web 反代规则（内部强制先导出备份快照）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'update'] },
        id: { type: 'string', description: 'update 时必填规则 ID' },
        payload: { type: 'object', description: '规则属性（domain, listener, target, enabled 等，或平铺传入）' },
      },
    },
    async handler(args, ctx) {
      const action = String(args.action || '').trim().toLowerCase();
      const { action: _a, id: rawId, payload: rawPayload, ...rest } = args;
      const body = rawPayload && typeof rawPayload === 'object' ? rawPayload : rest;
      if (action === 'create') {
        return ctx.openlucky.createWebRule(body);
      }
      if (action === 'update') {
        return ctx.openlucky.updateWebRule(String(rawId || '').trim(), body);
      }
      throw makeHttpError(400, 'action 仅支持 create 或 update');
    },
  },
  {
    name: 'openlucky_cert_manage',
    scope: 'write',
    domain: 'openlucky',
    description: '触发单张 SSL 证书续签、执行全量即将到期证书巡检、切换单张证书自动续签开关或修改全局续签阈值策略。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['renew', 'auto_check', 'set_auto_renew', 'policy'] },
        id: { type: 'string', description: 'renew / set_auto_renew 时必填证书 ID' },
        autoRenew: { type: 'boolean', description: 'set_auto_renew 时的布尔开关' },
        beforeDays: { type: 'integer', description: 'auto_check 时的提前续签天数（3..60）' },
        force: { type: 'boolean', description: 'auto_check 是否忽略 12h 冷却强制检查' },
        certAutoRenewEnabled: { type: 'boolean', description: 'policy 时的全局自动续签开关' },
        certRenewBeforeDays: { type: 'integer', description: 'policy 时的全局提前天数（3..60）' },
      },
    },
    async handler(args, ctx) {
      const { db, openlucky } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'renew') {
        return openlucky.renewCertificate(String(args.id || '').trim());
      }
      if (action === 'auto_check') {
        const beforeDays = args.beforeDays ?? db.getSettings().certRenewBeforeDays ?? 15;
        return openlucky.runAutoRenewCheck({ beforeDays, force: Boolean(args.force) });
      }
      if (action === 'set_auto_renew') {
        if (typeof args.autoRenew !== 'boolean') {
          throw makeHttpError(400, 'set_auto_renew 需要提供布尔值 autoRenew');
        }
        return openlucky.updateCertificate(String(args.id || '').trim(), { autoRenew: args.autoRenew });
      }
      if (action === 'policy') {
        const patch = {};
        if (args.certAutoRenewEnabled !== undefined) patch.certAutoRenewEnabled = args.certAutoRenewEnabled;
        if (args.certRenewBeforeDays !== undefined) patch.certRenewBeforeDays = args.certRenewBeforeDays;
        if (Object.keys(patch).length === 0) {
          throw makeHttpError(400, '请提供 certAutoRenewEnabled 或 certRenewBeforeDays');
        }
        const updated = db.updateSettings(patch);
        return {
          ok: true,
          certPolicy: {
            certAutoRenewEnabled: Boolean(updated.certAutoRenewEnabled),
            certRenewBeforeDays: Number(updated.certRenewBeforeDays),
          },
        };
      }
      throw makeHttpError(400, 'action 仅支持 renew / auto_check / set_auto_renew / policy');
    },
  },
  {
    name: 'logs_pin',
    scope: 'write',
    domain: 'logs',
    description: '固定（置顶永久保留）或取消固定某条安全异常事件。',
    inputSchema: {
      type: 'object',
      required: ['id', 'pinned'],
      properties: {
        id: { type: 'string', description: '安全事件 ID' },
        pinned: { type: 'boolean', description: 'true 为固定永久保留，false 取消固定' },
      },
    },
    async handler(args, ctx) {
      if (typeof args.pinned !== 'boolean') {
        throw makeHttpError(400, 'pinned 必须为布尔值');
      }
      const event = ctx.db.setSecurityEventPinned(args.id, args.pinned);
      if (!event) throw makeHttpError(404, `安全事件不存在: ${args.id}`);
      return { ok: true, event };
    },
  },
  {
    name: 'pve_guest_backup_snap',
    scope: 'write',
    domain: 'pve',
    description: '对 PVE 虚拟机/容器执行非破坏性常规运维：创建快照、启动 vzdump 备份、重命名实例或克隆新实例。',
    inputSchema: {
      type: 'object',
      required: ['action', 'node', 'vmid'],
      properties: {
        action: { type: 'string', enum: ['snapshot_create', 'backup_run', 'rename', 'clone'] },
        node: { type: 'string', description: 'PVE 节点名' },
        type: { type: 'string', enum: ['qemu', 'lxc'], description: 'snapshot_create / rename / clone 时必填实例类型' },
        vmid: { type: 'integer', description: '目标 VMID' },
        snapname: { type: 'string', description: 'snapshot_create 时的快照名' },
        description: { type: 'string', description: '快照或克隆备注' },
        vmstate: { type: 'boolean', description: 'QEMU 快照是否包含内存状态' },
        storage: { type: 'string', description: 'backup_run 目标备份存储池，或 clone 目标存储池' },
        mode: { type: 'string', enum: ['snapshot', 'suspend', 'stop'], description: 'backup_run 备份模式' },
        compress: { type: 'string', enum: ['zstd', 'gzip', 'lzo', '0'], description: 'backup_run 压缩算法' },
        name: { type: 'string', description: 'rename 或 clone 的新主机名称' },
        newid: { type: 'integer', description: 'clone 可选指定新 VMID' },
        full: { type: 'boolean', description: 'clone 是否完整克隆（默认 true）' },
        hostId: { type: 'string', description: '可选 PVE 主机 ID' },
      },
    },
    async handler(args, ctx) {
      const action = String(args.action || '').trim().toLowerCase();
      const hostId = String(args.hostId || '').trim();
      if (action === 'snapshot_create') {
        return ctx.pve.createSnapshot(args.node, args.type, args.vmid, {
          snapname: args.snapname,
          description: args.description || '',
          vmstate: Boolean(args.vmstate),
          hostId,
        });
      }
      if (action === 'backup_run') {
        return ctx.pve.runBackup(args.node, {
          vmid: args.vmid,
          storage: args.storage,
          mode: args.mode,
          compress: args.compress,
          notesTemplate: args.description,
          hostId,
        });
      }
      if (action === 'rename') {
        return ctx.pve.renameGuest(args.node, args.type, args.vmid, args.name, { hostId });
      }
      if (action === 'clone') {
        return ctx.pve.cloneGuest(args.node, args.type, args.vmid, {
          newid: args.newid,
          name: args.name,
          full: args.full,
          storage: args.storage,
          description: args.description,
          hostId,
        });
      }
      throw makeHttpError(400, 'action 仅支持 snapshot_create / backup_run / rename / clone');
    },
  },
  {
    name: 'chat_dispatch',
    scope: 'write',
    domain: 'agent_chat',
    description: '向指定 Agent 聊天室房间派发消息/触发任务，或在 LiteLLM 模型网关中新增/更新/启停动态模型。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['send_room_message', 'gateway_model_add', 'gateway_model_update', 'gateway_model_block'],
          description: '默认 send_room_message',
        },
        roomId: { type: 'string', description: '目标聊天室房间 ID（默认 room-homelab-hub）' },
        roleId: { type: 'string', description: '指定接收角色 ID，如 chief / developer / operator' },
        content: { type: 'string', description: '发送的消息或任务提示词' },
        model: { type: 'string', description: '可选：覆盖使用的模型 ID' },
        effort: { type: 'string', description: '可选：思考强度 low / medium / high' },
        modelId: { type: 'string', description: '网关模型操作时的模型 ID' },
        blocked: { type: 'boolean', description: 'gateway_model_block 时是否停用' },
        payload: { type: 'object', description: '网关模型新增/更新字段（modelName, providerModel, apiBase, apiKey 等）' },
      },
    },
    async handler(args, ctx, principal) {
      const { db, dsh, chatDispatchHook } = ctx;
      const action = String(args.action || 'send_room_message').trim().toLowerCase();

      if (action === 'gateway_model_add') {
        return dsh.addGatewayModel(args.payload && typeof args.payload === 'object' ? args.payload : args);
      }
      if (action === 'gateway_model_update') {
        return dsh.updateGatewayModel(
          args.modelId || args.id,
          args.payload && typeof args.payload === 'object' ? args.payload : args
        );
      }
      if (action === 'gateway_model_block') {
        if (typeof args.blocked !== 'boolean') {
          throw makeHttpError(400, 'gateway_model_block 需要提供布尔值 blocked');
        }
        return dsh.setGatewayModelBlocked(args.modelId || args.id, args.blocked);
      }
      if (action !== 'send_room_message') {
        throw makeHttpError(400, `未知的 chat_dispatch action: ${action}`);
      }

      const boundRoleId = String(principal?.boundRoleId || '').trim();
      const requestedRoleId = String(args.roleId ?? '').trim();
      if (boundRoleId && requestedRoleId && requestedRoleId !== boundRoleId) {
        throw makeHttpError(
          403,
          `权限不足：当前 MCP 令牌仅绑定角色 "${boundRoleId}"，禁止以角色 "${requestedRoleId}" 派发消息`
        );
      }

      if (typeof chatDispatchHook === 'function') {
        const effectiveArgs = boundRoleId && !requestedRoleId
          ? { ...args, roleId: boundRoleId }
          : args;
        return chatDispatchHook(effectiveArgs);
      }

      ensureAgentChatSchema(db);
      const roomId = String(args.roomId || DEFAULT_ROOM_ID).trim();
      const roomRow = db.db.prepare('SELECT * FROM agent_chat_rooms WHERE id = ?').get(roomId);
      if (!roomRow) {
        throw makeHttpError(404, `聊天室房间不存在: ${roomId}`);
      }
      const content = String(args.content ?? '').trim();
      if (!content) {
        throw makeHttpError(400, 'content 不能为空');
      }
      const roleId = boundRoleId || String(args.roleId || roomRow.default_role_id || 'developer').trim();
      const ts = nowIso();
      const userMsgId = generateId('msg');
      const agentMsgId = generateId('msg');

      db.db
        .prepare(`
          INSERT INTO agent_chat_messages (
            id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
            content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
            dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
            usage_json, meta_json, created_at, updated_at
          ) VALUES (?, ?, 'user', 'mcp', 'MCP 调用端', ?, 1, ?, 'completed', '', 'null', 'mcp', 'MCP chat_dispatch 入房消息', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
        `)
        .run(userMsgId, roomId, roleId, content, ts, ts);

      let dshTaskId = '';
      let agentStatus = 'completed';
      let agentReply = '';
      const chosenModel = String(args.model || dsh?.getEffectiveConfig()?.defaultAcpModel || DEFAULT_ACP_MODEL).trim();

      if (dsh && dsh.isLiveReady()) {
        const spec = isAcpModelId(chosenModel)
          ? buildAcpTaskSpec({
              role: { id: roleId, name: roleId },
              userContent: content,
              acpModelId: chosenModel,
              ttl: 900,
              effort: args.effort || 'medium',
            })
          : { role: roleId, prompt: content.slice(0, 12000), ttl: 900 };
        const created = await dsh.createTask(spec, {
          idempotencyKey: makeIdempotencyKey('mcp-chat'),
        });
        dshTaskId = String(created?.id || '');
        agentStatus = 'queued';
        agentReply = `已通过 MCP 派发至角色 ${roleId}（DSH 任务 ${dshTaskId}）`;
      } else {
        agentStatus = 'completed';
        agentReply = `【${roleId} · Demo】已收到 MCP 派发指令：${content.slice(0, 200)}`;
      }

      db.db
        .prepare(`
          INSERT INTO agent_chat_messages (
            id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
            content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
            dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
            usage_json, meta_json, created_at, updated_at
          ) VALUES (?, ?, 'agent', ?, ?, ?, 1, ?, ?, ?, 'null', 'mcp', 'MCP chat_dispatch 触发执行', ?, 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
        `)
        .run(
          agentMsgId,
          roomId,
          roleId,
          roleId,
          roleId,
          agentReply,
          agentStatus,
          userMsgId,
          dshTaskId,
          JSON.stringify({ modelUsed: chosenModel }),
          ts,
          ts
        );

      emitAgentChatEvent('message_created', {
        roomId,
        messageId: agentMsgId,
        senderType: 'agent',
        roleId,
        status: agentStatus,
        at: ts,
      });
      emitAgentChatEvent('rooms_changed', { roomId, action: 'mcp_message', at: ts });

      return {
        ok: true,
        roomId,
        roleId,
        userMessageId: userMsgId,
        agentMessageId: agentMsgId,
        dshTaskId,
        status: agentStatus,
      };
    },
  },
  {
    name: 'schedule_manage',
    scope: 'write',
    domain: 'schedules',
    description: '创建/更新定时任务、启停切换或立即手动触发一次运行（同时支持 local 增强引擎与 dsh 原生引擎）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['save', 'toggle', 'run_now'] },
        engine: { type: 'string', enum: ['local', 'dsh'], description: '默认 local' },
        id: { type: 'string', description: '更新、toggle 或 run_now 时的计划 ID' },
        enabled: { type: 'boolean', description: 'save 或 toggle 时的启用状态' },
        name: { type: 'string', description: 'save 时的计划名称' },
        goal: { type: 'string', description: 'save 时的执行目标提示词' },
        scheduleType: { type: 'string', enum: ['cron', 'interval', 'daily', 'weekdays', 'weekly', 'once'] },
        freq: { type: 'string', description: 'DSH 原生频率 once | daily | weekly | weekdays' },
        kind: { type: 'string', enum: ['tasks', 'nodes', 'custom'], description: 'DSH 原生计划类型（默认 custom）' },
        cronExpr: { type: 'string', description: '5 段标准东八区 Cron，如 "*/15 * * * *"' },
        intervalMinutes: { type: 'integer', description: '间隔分钟数 1..10080' },
        time: { type: 'string', description: 'HH:MM（东八区）' },
        date: { type: 'string', description: 'once 模式的 YYYY-MM-DD' },
        weekday: { type: 'integer', description: '0..6（0=周日, 1=周一 ... 6=周六）' },
        targetType: { type: 'string', enum: ['room_message', 'dsh_role', 'dsh_team', 'dsh_acp'] },
        roomId: { type: 'string' },
        roleId: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'] },
      },
    },
    async handler(args, ctx) {
      const { db, dsh, dispatchRoomHook } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'save') {
        const payload = args.payload && typeof args.payload === 'object' ? args.payload : args;
        return saveUnifiedSchedule({ db, dsh }, payload);
      }
      if (action === 'toggle') {
        return toggleUnifiedSchedule(
          { db, dsh },
          { engine: args.engine || 'local', id: args.id, enabled: args.enabled }
        );
      }
      if (action === 'run_now') {
        return runUnifiedScheduleNow(
          { db, dsh, dispatchRoomHook },
          { engine: args.engine || 'local', id: args.id }
        );
      }
      throw makeHttpError(400, 'action 仅支持 save / toggle / run_now');
    },
  },

  // -------------------- 3. HIGH_RISK SCOPE (8 Tools) --------------------
  {
    name: 'settings_update',
    scope: 'high_risk',
    domain: 'overview',
    description: '【高危】更新 HomeNet Hub 全局系统配置项（严格按白名单校验）。',
    inputSchema: {
      type: 'object',
      properties: {
        siteName: { type: 'string' },
        baseUrl: { type: 'string' },
        profileUpdateInterval: { type: 'integer' },
        autoCircuitBreak: { type: 'boolean' },
        blockedSubBehavior: { type: 'string', enum: ['reject', 'notice'] },
        sendUserInfoHeader: { type: 'boolean' },
        probeIntervalMin: { type: 'integer' },
        deviceWindowHours: { type: 'integer' },
        customDirectDomains: { type: 'array', items: { type: 'string' } },
        defaultRuleTemplate: { type: 'string' },
        certAutoRenewEnabled: { type: 'boolean' },
        certRenewBeforeDays: { type: 'integer' },
        logRetentionDays: { type: 'integer' },
      },
    },
    annotations: { destructiveHint: true },
    async handler(args, ctx) {
      const patch = args.patch && typeof args.patch === 'object' ? args.patch : args;
      const updated = ctx.db.updateSettings(patch);
      return { ok: true, settings: updated };
    },
  },
  {
    name: 'gateway_route_manage',
    scope: 'high_risk',
    domain: 'gateway',
    description: '【高危】新增/修改或删除透明认证网关子域名反代路由（gateway / oidc / direct）。',
    inputSchema: {
      type: 'object',
      required: ['action', 'domain'],
      properties: {
        action: { type: 'string', enum: ['upsert', 'delete'] },
        domain: { type: 'string', description: '子域名，如 code.example.com' },
        serviceName: { type: 'string' },
        upstreamUrl: { type: 'string' },
        authMode: { type: 'string', enum: ['gateway', 'oidc', 'direct'] },
        tlsInsecure: { type: 'boolean' },
        useLanAutologin: { type: 'boolean' },
        icon: { type: 'string' },
        enabled: { type: 'boolean' },
      },
    },
    annotations: { destructiveHint: true },
    async handler(args, ctx) {
      const action = String(args.action || '').trim().toLowerCase();
      const domain = String(args.domain || '').trim().toLowerCase();
      if (!domain) throw makeHttpError(400, 'domain 不能为空');
      if (action === 'upsert') {
        const route = ctx.db.upsertGatewayRoute({
          domain,
          serviceName: args.serviceName,
          upstreamUrl: args.upstreamUrl,
          authMode: args.authMode,
          tlsInsecure: Boolean(args.tlsInsecure),
          useLanAutologin: Boolean(args.useLanAutologin),
          icon: args.icon,
          enabled: args.enabled === undefined ? true : Boolean(args.enabled),
        });
        return { ok: true, route };
      }
      if (action === 'delete') {
        const deleted = ctx.db.deleteGatewayRoute(domain);
        if (!deleted) throw makeHttpError(404, `网关路由不存在: ${domain}`);
        return { ok: true, deleted: true, domain };
      }
      throw makeHttpError(400, 'action 仅支持 upsert 或 delete');
    },
  },
  {
    name: 'vps_sub_admin',
    scope: 'high_risk',
    domain: 'sub',
    description: '【高危】删除 VPS 节点/订阅/规则模板分组、重置或增减订阅流量周期、轮换订阅 Token、清理并发设备记录。',
    inputSchema: {
      type: 'object',
      required: ['action', 'id'],
      properties: {
        action: {
          type: 'string',
          enum: [
            'delete_node',
            'delete_subscription',
            'delete_rule_group',
            'delete_rule_template',
            'reset_subscription',
            'consume_subscription',
            'rotate_token',
            'clear_devices',
            'remove_device',
          ],
        },
        id: { type: 'string', description: '目标节点/订阅/分组/模板 ID' },
        deviceId: { type: 'string', description: 'remove_device 时的设备 ID' },
        uploadBytes: { type: 'integer', description: 'consume_subscription 时的上行字节增量' },
        downloadBytes: { type: 'integer', description: 'consume_subscription 时的下行字节增量' },
      },
    },
    annotations: { destructiveHint: true },
    async handler(args, ctx) {
      const { db } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      const id = String(args.id || '').trim();
      if (!id) throw makeHttpError(400, 'id 不能为空');

      if (action === 'delete_node') {
        if (!db.deleteNode(id)) throw makeHttpError(404, `VPS 节点不存在: ${id}`);
        return { ok: true, deleted: true, id };
      }
      if (action === 'delete_subscription') {
        if (!db.deleteSubscription(id)) throw makeHttpError(404, `订阅不存在: ${id}`);
        return { ok: true, deleted: true, id };
      }
      if (action === 'delete_rule_group') {
        if (!db.deleteRuleGroup(id)) throw makeHttpError(404, `规则分组不存在: ${id}`);
        return { ok: true, deleted: true, id };
      }
      if (action === 'delete_rule_template') {
        if (!db.deleteRuleTemplate(id)) throw makeHttpError(404, `规则模板不存在: ${id}`);
        return { ok: true, deleted: true, id };
      }
      if (action === 'reset_subscription') {
        const sub = resetUsagePeriod(db, id);
        return { ok: true, subscription: sub };
      }
      if (action === 'consume_subscription') {
        const sub = db.getSubscription(id);
        if (!sub) throw makeHttpError(404, `订阅不存在: ${id}`);
        const up = Math.max(0, Math.round(Number(args.uploadBytes || 0)));
        const down = Math.max(0, Math.round(Number(args.downloadBytes || 0)));
        const nextUp = (sub.uploadBytes || 0) + up;
        const nextDown = (sub.downloadBytes || 0) + down;
        const exhausted =
          sub.status === 'active' &&
          db.getSettings().autoCircuitBreak !== false &&
          sub.quotaBytes > 0 &&
          nextUp + nextDown >= sub.quotaBytes;
        const updated = db.updateSubscription(id, {
          uploadBytes: nextUp,
          downloadBytes: nextDown,
          status: exhausted ? 'exhausted' : sub.status,
        });
        db.recordTrafficDelta(up, down);
        return { ok: true, subscription: updated, newlyExhausted: exhausted };
      }
      if (action === 'rotate_token') {
        const existing = db.getSubscription(id);
        if (!existing) throw makeHttpError(404, `订阅不存在: ${id}`);
        const updated = db.updateSubscription(id, {
          token: generateToken(24),
          revokedAt: nowIso(),
        });
        return { ok: true, subscription: updated };
      }
      if (action === 'clear_devices') {
        const existing = db.getSubscription(id);
        if (!existing) throw makeHttpError(404, `订阅不存在: ${id}`);
        const removed = db.clearSubscriptionDevices(id);
        return { ok: true, removed };
      }
      if (action === 'remove_device') {
        const devId = String(args.deviceId || '').trim();
        if (!devId) throw makeHttpError(400, 'remove_device 需要提供 deviceId');
        const ok = db.removeSubscriptionDevice(id, devId);
        if (!ok) throw makeHttpError(404, `设备记录不存在: ${devId}`);
        return { ok: true, removed: true, activeCount: db.countActiveSubscriptionDevices(id) };
      }
      throw makeHttpError(400, `未知的 vps_sub_admin action: ${action}`);
    },
  },
  {
    name: 'mesh_admin',
    scope: 'high_risk',
    domain: 'mesh',
    description: '【高危】审批 Headscale 节点子网/出口路由、签发或吊销 PreAuthKey、移除组网节点。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['approve_routes', 'create_preauth_key', 'expire_preauth_key', 'delete_node'] },
        nodeId: { type: 'string', description: 'approve_routes / delete_node 时必填设备 ID' },
        routes: { type: 'array', items: { type: 'string' }, description: 'approve_routes 批准的 CIDR 列表' },
        user: { type: 'string', description: 'PreAuthKey 所属 Headscale 用户名（默认 homelab）' },
        reusable: { type: 'boolean' },
        ephemeral: { type: 'boolean' },
        expirationHours: { type: 'number' },
        aclTags: { type: 'array', items: { type: 'string' } },
        keyId: { type: 'string', description: 'expire_preauth_key 时的密钥 ID' },
      },
    },
    annotations: { destructiveHint: true },
    async handler(args, ctx) {
      const { headscale } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'approve_routes') {
        const nodeId = String(args.nodeId || '').trim();
        if (!nodeId) throw makeHttpError(400, 'approve_routes 需要提供 nodeId');
        return headscale.approveRoutes(nodeId, Array.isArray(args.routes) ? args.routes : []);
      }
      if (action === 'create_preauth_key') {
        return headscale.createPreAuthKey({
          user: args.user || 'homelab',
          reusable: Boolean(args.reusable),
          ephemeral: Boolean(args.ephemeral),
          expirationHours: args.expirationHours ?? 24,
          aclTags: Array.isArray(args.aclTags) ? args.aclTags : [],
        });
      }
      if (action === 'expire_preauth_key') {
        return headscale.expirePreAuthKey({
          user: args.user || '',
          keyId: args.keyId || '',
        });
      }
      if (action === 'delete_node') {
        const nodeId = String(args.nodeId || '').trim();
        if (!nodeId) throw makeHttpError(400, 'delete_node 需要提供 nodeId');
        return headscale.deleteNode(nodeId);
      }
      throw makeHttpError(400, 'action 仅支持 approve_routes / create_preauth_key / expire_preauth_key / delete_node');
    },
  },
  {
    name: 'openlucky_waf_delete',
    scope: 'high_risk',
    domain: 'openlucky',
    description: '【高危】零停机顺序切换 OpenLucky 规则的 ModSecurity WAF 防护，或删除反代规则（自动写前备份）。',
    inputSchema: {
      type: 'object',
      required: ['action', 'id'],
      properties: {
        action: { type: 'string', enum: ['toggle_waf', 'delete_rule'] },
        id: { type: 'string', description: 'OpenLucky Web 规则 ID' },
        enableWaf: { type: 'boolean', description: 'toggle_waf 时必填 true/false' },
        fallbackTarget: { type: 'string', description: '关闭 WAF 且路由表无缓存时的真实后端地址' },
      },
    },
    annotations: { destructiveHint: true },
    async handler(args, ctx) {
      const { openlucky, waf } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      const id = String(args.id || '').trim();
      if (!id) throw makeHttpError(400, 'id 不能为空');

      if (action === 'delete_rule') {
        return openlucky.deleteWebRule(id);
      }
      if (action !== 'toggle_waf') {
        throw makeHttpError(400, 'action 仅支持 toggle_waf 或 delete_rule');
      }
      if (typeof args.enableWaf !== 'boolean') {
        throw makeHttpError(400, 'toggle_waf 需要提供布尔值 enableWaf');
      }
      if (!waf) {
        throw makeHttpError(503, 'WAF 适配器未启用');
      }

      const [overview, wafStatus] = await Promise.all([
        openlucky.getOverview(),
        waf.getStatus(),
      ]);
      const rule = (overview.webRules || []).find((r) => r.id === id);
      if (!rule) throw makeHttpError(404, `反代规则不存在: ${id}`);
      if (!waf.isValidWafDomain(rule.domain)) {
        throw makeHttpError(400, `规则域名 ${rule.domain} 格式不合法，拒绝同步至 WAF`);
      }

      const resolved = waf.resolveRealUpstream(
        rule.listener,
        rule.domain,
        rule.target,
        wafStatus?.routes || []
      );
      const fallbackTarget = String(args.fallbackTarget || '').trim().replace(/\/+$/, '');

      if (args.enableWaf) {
        let realUpstream = '';
        if (waf.isWafUpstreamTarget(rule.target)) {
          if (resolved.registered && waf.isValidUpstreamUrl(resolved.realUpstream)) {
            realUpstream = resolved.realUpstream;
          } else if (fallbackTarget && waf.isValidUpstreamUrl(fallbackTarget)) {
            realUpstream = fallbackTarget;
          } else {
            throw makeHttpError(400, '当前规则已指向 WAF 且无法确认真实后端地址，禁止形成自环');
          }
        } else {
          if (!waf.isValidUpstreamUrl(rule.target)) {
            throw makeHttpError(400, `上游地址 ${rule.target} 不合法或指向 WAF 自身`);
          }
          realUpstream = String(rule.target).trim().replace(/\/+$/, '');
        }

        const syncRes = await waf.syncRoute({
          listener: rule.listener,
          domain: rule.domain,
          upstream: realUpstream,
          enabled: true,
        });
        const updated = await openlucky.updateWebRule(id, { target: resolved.wafUpstream });
        return {
          ok: true,
          viaWaf: true,
          realUpstream,
          syncMode: syncRes.mode,
          backupFile: updated.backupFile,
          rule: updated.rule,
        };
      }

      let realUpstream = '';
      if (resolved.realUpstream && waf.isValidUpstreamUrl(resolved.realUpstream)) {
        realUpstream = resolved.realUpstream;
      } else if (fallbackTarget && waf.isValidUpstreamUrl(fallbackTarget)) {
        realUpstream = fallbackTarget;
      } else {
        throw makeHttpError(400, '未找到真实后端地址，请提供合法的 fallbackTarget');
      }

      const updated = await openlucky.updateWebRule(id, { target: realUpstream });
      const syncRes = await waf.syncRoute({
        listener: rule.listener,
        domain: rule.domain,
        upstream: realUpstream,
        enabled: false,
      });
      return {
        ok: true,
        viaWaf: false,
        realUpstream,
        syncMode: syncRes.mode,
        backupFile: updated.backupFile,
        rule: updated.rule,
      };
    },
  },
  {
    name: 'logs_cleanup',
    scope: 'high_risk',
    domain: 'logs',
    description: '【高危】预览或清理普通标准异常日志，或按保留天数裁剪过期日志（SQL 层永久保留 WAF/攻击与已固定事件）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['preview_clear', 'clear_events', 'prune_expired'] },
        filters: { type: 'object', description: 'preview_clear 时的筛选条件' },
        ids: { type: 'array', items: { type: 'string' }, description: 'clear_events 时要清理的普通异常 ID 数组' },
        reason: { type: 'string', description: '清理原因说明' },
      },
    },
    annotations: { destructiveHint: true },
    async handler(args, ctx, principal) {
      const { db } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'preview_clear') {
        return db.previewSecurityEventClear(args.filters || {});
      }
      if (action === 'clear_events') {
        return db.clearSecurityEvents(args.ids, {
          actor: principal.auditActor,
          reason: args.reason || 'MCP 清理普通异常',
        });
      }
      if (action === 'prune_expired') {
        return db.pruneExpiredLogs();
      }
      throw makeHttpError(400, 'action 仅支持 preview_clear / clear_events / prune_expired');
    },
  },
  {
    name: 'pve_power_admin',
    scope: 'high_risk',
    domain: 'pve',
    description: '【高危】PVE 虚拟机/容器电源控制、在线扩容磁盘、快照回滚/删除、销毁实例及宿主机白名单服务重启（严格强制 protectedVmids + forceProtected + confirmVmName 双重护栏）。',
    inputSchema: {
      type: 'object',
      required: ['action', 'node'],
      properties: {
        action: {
          type: 'string',
          enum: [
            'power',
            'resize_disk',
            'snapshot_rollback',
            'snapshot_delete',
            'destroy_guest',
            'restart_service',
          ],
        },
        node: { type: 'string', description: 'PVE 节点名' },
        type: { type: 'string', enum: ['qemu', 'lxc'], description: '实例类型（restart_service 除外必填）' },
        vmid: { type: 'integer', description: '目标 VMID（restart_service 除外必填）' },
        powerAction: {
          type: 'string',
          enum: ['start', 'shutdown', 'stop', 'reboot', 'reset', 'suspend', 'resume'],
          description: 'action=power 时的电源动作',
        },
        disk: { type: 'string', description: 'resize_disk 时的磁盘键，如 scsi0 / rootfs' },
        size: { type: 'string', description: 'resize_disk 正向增量，如 +10G' },
        snapname: { type: 'string', description: '快照名称' },
        service: { type: 'string', description: 'restart_service 时的核心服务白名单名（如 pveproxy / pvedaemon）' },
        forceProtected: { type: 'boolean', description: '受保护 VMID 必须显式传 true' },
        confirmVmName: { type: 'string', description: '受保护 VMID 或销毁实例时必须精确匹配的实例名称' },
        purge: { type: 'boolean', description: 'destroy_guest 是否同时清理备份与权限引用（默认 true）' },
        hostId: { type: 'string', description: '可选 PVE 主机 ID' },
      },
    },
    annotations: { destructiveHint: true },
    async handler(args, ctx) {
      const { pve } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      const hostId = String(args.hostId || '').trim();
      const forceProtected = args.forceProtected === true;
      const confirmVmName = typeof args.confirmVmName === 'string' ? args.confirmVmName : '';

      if (action === 'power') {
        return pve.powerAction(args.node, args.type, args.vmid, args.powerAction, {
          forceProtected,
          confirmVmName,
          hostId,
        });
      }
      if (action === 'resize_disk') {
        return pve.resizeGuestDisk(args.node, args.type, args.vmid, {
          disk: args.disk,
          size: args.size,
          hostId,
        });
      }
      if (action === 'snapshot_rollback') {
        return pve.rollbackSnapshot(args.node, args.type, args.vmid, args.snapname, {
          forceProtected,
          confirmVmName,
          hostId,
        });
      }
      if (action === 'snapshot_delete') {
        return pve.deleteSnapshot(args.node, args.type, args.vmid, args.snapname, { hostId });
      }
      if (action === 'destroy_guest') {
        return pve.destroyGuest(args.node, args.type, args.vmid, {
          confirmVmName,
          forceProtected,
          purge: args.purge !== false,
          hostId,
        });
      }
      if (action === 'restart_service') {
        return pve.restartNodeService(args.node, args.service, { hostId });
      }
      throw makeHttpError(
        400,
        'action 仅支持 power / resize_disk / snapshot_rollback / snapshot_delete / destroy_guest / restart_service'
      );
    },
  },
  {
    name: 'schedule_or_model_delete',
    scope: 'high_risk',
    domain: 'schedules',
    description: '【高危】永久删除定时任务（local 或 dsh 引擎）或从 LiteLLM 模型网关中删除动态模型。',
    inputSchema: {
      type: 'object',
      required: ['target', 'id'],
      properties: {
        target: { type: 'string', enum: ['schedule', 'gateway_model'] },
        engine: { type: 'string', enum: ['local', 'dsh'], description: 'target=schedule 时的引擎（默认 local）' },
        id: { type: 'string', description: '定时计划 ID 或网关模型 ID' },
      },
    },
    annotations: { destructiveHint: true },
    async handler(args, ctx) {
      const target = String(args.target || '').trim().toLowerCase();
      if (target === 'schedule') {
        return deleteUnifiedSchedule(
          { db: ctx.db, dsh: ctx.dsh },
          { engine: args.engine || 'local', id: args.id }
        );
      }
      if (target === 'gateway_model') {
        return ctx.dsh.deleteGatewayModel(args.id);
      }
      throw makeHttpError(400, 'target 仅支持 schedule 或 gateway_model');
    },
  },

  // -------------------- 4. PERSONAL_NOTES SCOPE (1 Tool) --------------------
  {
    name: 'personal_notes_manage',
    scope: 'personal_notes',
    domain: 'personal_notes',
    description: '个人空间随手记全功能管理：查询列表、新建、更新、归档、恢复、删除及导出 Markdown。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'create', 'update', 'archive', 'restore', 'delete', 'export_md'],
        },
        id: { type: 'string', description: '单条操作时的随手记 ID' },
        q: { type: 'string', description: 'list 搜索关键词' },
        status: { type: 'string', enum: ['active', 'archived', 'all'], description: 'list 状态过滤' },
        month: { type: 'string', description: 'YYYY-MM' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        limit: { type: 'integer' },
        offset: { type: 'integer' },
        title: { type: 'string' },
        body: { type: 'string' },
        location: { type: 'string' },
        occurredAt: { type: 'string' },
        images: { type: 'array', items: { type: 'string' } },
        force: { type: 'boolean', description: 'delete 未归档笔记时需显式传 true' },
      },
    },
    async handler(args, ctx) {
      const { db } = ctx;
      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'list') {
        return db.listPersonalNotes({
          q: args.q || '',
          status: args.status || 'active',
          month: args.month || '',
          date: args.date || '',
          limit: args.limit ?? 50,
          offset: args.offset ?? 0,
        });
      }
      if (action === 'create') {
        const note = db.createPersonalNote({
          title: args.title,
          body: args.body,
          location: args.location,
          occurredAt: args.occurredAt,
          images: args.images,
        });
        return { ok: true, note };
      }
      if (action === 'update') {
        const note = db.updatePersonalNote(args.id, {
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.body !== undefined ? { body: args.body } : {}),
          ...(args.location !== undefined ? { location: args.location } : {}),
          ...(args.occurredAt !== undefined ? { occurredAt: args.occurredAt } : {}),
          ...(args.images !== undefined ? { images: args.images } : {}),
        });
        if (!note) throw makeHttpError(404, `随手记不存在: ${args.id}`);
        return { ok: true, note };
      }
      if (action === 'archive') {
        const note = db.archivePersonalNote(args.id);
        if (!note) throw makeHttpError(404, `随手记不存在: ${args.id}`);
        return { ok: true, note };
      }
      if (action === 'restore') {
        const note = db.restorePersonalNote(args.id);
        if (!note) throw makeHttpError(404, `随手记不存在: ${args.id}`);
        return { ok: true, note };
      }
      if (action === 'delete') {
        const deleted = db.deletePersonalNote(args.id, { force: Boolean(args.force) });
        if (!deleted) throw makeHttpError(404, `随手记不存在: ${args.id}`);
        return { ok: true, deleted: true, id: args.id };
      }
      if (action === 'export_md') {
        const notes = db.listAllPersonalNotesForExport();
        return {
          ok: true,
          total: notes.length,
          markdown: renderNotesMarkdownExport(notes),
        };
      }
      throw makeHttpError(
        400,
        'action 仅支持 list / create / update / archive / restore / delete / export_md'
      );
    },
  },

  // -------------------- 5. PERSONAL_LEDGER SCOPE (2 Tools, PIN Protected) --------------------
  {
    name: 'personal_ledger_lock',
    scope: 'personal_ledger',
    domain: 'personal_ledger',
    description: '查询、使用二级 PIN 密码解锁或立即锁定当前会话的个人往来账访问状态（连续错误 10 次触发防爆破锁定，PIN 绝不落日志）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['status', 'unlock', 'lock'] },
        pin: { type: 'string', description: 'action=unlock 时的二级密码（明文绝不记录审计或调用日志）' },
      },
    },
    async handler(args, ctx, principal) {
      const { db } = ctx;
      const personalLock = getPersonalLock(ctx);
      const lockActor = principal.lockActor;
      const action = String(args.action || '').trim().toLowerCase();

      if (action === 'status') {
        return { ok: true, ...personalLock.getLockStatus(lockActor) };
      }
      if (action === 'lock') {
        personalLock.lockSession(lockActor);
        return { ok: true, unlocked: false, expiresAt: null };
      }
      if (action === 'unlock') {
        const existingHash = db.getPersonalSecurity(LEDGER_PIN_SECURITY_KEY);
        if (!existingHash) {
          throw makeHttpError(400, '尚未设置往来账二级密码，请先在个人空间界面设置', {
            pinConfigured: false,
          });
        }
        const rate = personalLock.checkPinRateLimit(lockActor);
        if (!rate.allowed) {
          throw makeHttpError(429, '二级密码连续错误次数过多，请 10 分钟后再试', {
            retryAfterSec: rate.retryAfterSec,
          });
        }
        const pin = typeof args.pin === 'string' ? args.pin : '';
        if (!pin || !verifyPassword(pin, existingHash)) {
          const remainingAttempts = personalLock.recordPinFailure(lockActor);
          throw makeHttpError(403, '二级密码错误', { remainingAttempts });
        }
        const unlocked = personalLock.unlockSession(lockActor);
        return {
          ok: true,
          unlocked: true,
          expiresAt: unlocked.expiresAt,
        };
      }
      throw makeHttpError(400, 'action 仅支持 status / unlock / lock');
    },
  },
  {
    name: 'personal_ledger_manage',
    scope: 'personal_ledger',
    domain: 'personal_ledger',
    description: '个人往来账管理（强制要求当前会话已通过 personal_ledger_lock 解锁二级密码）：总览筛选、增删改流水、创建借款分组、FIFO 组还款、撤销组还款及导出 CSV。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: [
            'overview',
            'create_entry',
            'update_entry',
            'delete_entry',
            'create_group',
            'pay_group',
            'revoke_payment',
            'export_csv',
          ],
        },
        id: { type: 'string', description: '流水 ID / 分组 ID / 还款记录 ID' },
        groupId: { type: 'string', description: '分组 ID' },
        paymentId: { type: 'string', description: '组还款记录 ID' },
        q: { type: 'string', description: 'overview 搜索词' },
        person: { type: 'string', description: '联系人姓名' },
        kind: { type: 'string', enum: ['lend', 'collect', 'borrow', 'repay', 'gift_out', 'gift_in'] },
        amount: { type: 'integer', description: '金额（正整数，单位：分，例如 10000 表示 100.00 元）' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        channel: { type: 'string', description: '云闪付 | 微信 | 支付宝 | 银行卡 | 现金 | 转账 | 红包 | 其他' },
        note: { type: 'string' },
        parentId: { type: 'string' },
        categoryId: { type: 'string' },
        name: { type: 'string', description: 'create_group 时的借款分组名称' },
        memberIds: { type: 'array', items: { type: 'string' }, description: 'create_group 本金成员流水 ID 数组' },
        allowOverpay: { type: 'boolean', description: 'pay_group 是否允许超额还款' },
      },
    },
    async handler(args, ctx, principal) {
      const { db } = ctx;
      const personalLock = getPersonalLock(ctx);
      const lockState = personalLock.touchUnlocked(principal.lockActor);
      if (!lockState.unlocked) {
        throw makeHttpError(423, '往来账已锁定，请先调用 personal_ledger_lock 输入二级密码解锁', {
          locked: true,
          pinConfigured: lockState.pinConfigured,
        });
      }

      const action = String(args.action || '').trim().toLowerCase();
      if (action === 'overview') {
        return db.getPersonalLedgerOverview({
          q: args.q || '',
          person: args.person || '',
          kind: args.kind || '',
          groupId: args.groupId || '',
        });
      }
      if (action === 'create_entry') {
        const entry = db.createPersonalLedgerEntry(
          args.entry && typeof args.entry === 'object' ? args.entry : args
        );
        return { ok: true, entry };
      }
      if (action === 'update_entry') {
        const { action: _a, id: rawId, patch: rawPatch, ...rest } = args;
        const patch = rawPatch && typeof rawPatch === 'object' ? rawPatch : rest;
        const entry = db.updatePersonalLedgerEntry(rawId, patch);
        if (!entry) throw makeHttpError(404, `往来流水不存在: ${rawId}`);
        return { ok: true, entry };
      }
      if (action === 'delete_entry') {
        const deleted = db.deletePersonalLedgerEntry(args.id);
        if (!deleted) throw makeHttpError(404, `往来流水不存在: ${args.id}`);
        return { ok: true, deleted: true, id: args.id };
      }
      if (action === 'create_group') {
        const group = db.createPersonalLedgerGroup(
          args.group && typeof args.group === 'object'
            ? args.group
            : {
                person: args.person,
                name: args.name,
                note: args.note || '',
                memberIds: args.memberIds || [],
              }
        );
        return { ok: true, group };
      }
      if (action === 'pay_group') {
        const gid = args.groupId || args.id;
        const res = db.payPersonalLedgerGroup(gid, {
          amount: args.amount,
          date: args.date,
          channel: args.channel,
          note: args.note,
          allowOverpay: Boolean(args.allowOverpay),
        });
        if (!res) throw makeHttpError(404, `借款分组不存在: ${gid}`);
        return { ok: true, ...res };
      }
      if (action === 'revoke_payment') {
        const pid = args.paymentId || args.id;
        const res = db.revokePersonalLedgerGroupPayment(pid);
        if (!res) throw makeHttpError(404, `组还款记录不存在: ${pid}`);
        return { ok: true, ...res };
      }
      if (action === 'export_csv') {
        const ov = db.getPersonalLedgerOverview();
        return {
          ok: true,
          entryCount: (ov.entries || []).length,
          csv: renderLedgerCsvExport(ov),
        };
      }
      throw makeHttpError(
        400,
        'action 仅支持 overview / create_entry / update_entry / delete_entry / create_group / pay_group / revoke_payment / export_csv'
      );
    },
  },
  // -------------------- 6. AGENT CHAT SESSION MANAGEMENT TOOLS --------------------
  ...buildSessionMcpTools(),
  // -------------------- 6b. AUTONOMOUS ROLE SUBAGENT TOOLS --------------------
  {
    name: 'hub_subagent_spawn_or_reuse',
    scope: 'write',
    domain: 'agent_chat',
    description:
      '在当前主会话/单聊/多人频道下派生独立子代理，或优先唤醒同角色同专长（specialtyKey）的待命缓存子代理（每个角色最多同时运行 3 个，禁止在子代理内嵌套派生）。',
    inputSchema: {
      type: 'object',
      required: ['title', 'prompt'],
      properties: {
        parentRoomId: {
          type: 'string',
          description: '父会话/频道 ID（省略时默认当前会话或主助理会话）',
        },
        ownerRoleId: {
          type: 'string',
          description: '发起并归属该子代理的角色 ID（省略时默认取当前调用角色或 targetRole）',
        },
        roleId: {
          type: 'string',
          description: '可选：子代理执行角色 ID（如 researcher / developer / operator）',
        },
        specialtyKey: {
          type: 'string',
          description: '可选：专长缓存键（如 repo-audit / log-check），用于优先复用同类待命缓存子代理',
        },
        title: {
          type: 'string',
          description: '子代理简短标题（不超过 32 个字符）',
        },
        prompt: {
          type: 'string',
          description: '交给子代理处理的完整任务指令',
        },
        model: {
          type: 'string',
          description: '可选：覆盖子代理使用的模型 ID',
        },
        forceNew: {
          type: 'boolean',
          description: '是否强制新建子代理而不复用待命缓存（默认 false）',
        },
      },
    },
    async handler(args, ctx, principal) {
      ensureAgentChatSchema(ctx.db);
      const parentRoomId = String(
        args.parentRoomId ||
          args.parent_room_id ||
          args.roomId ||
          args.room_id ||
          ctx.currentRoomId ||
          ctx.roomId ||
          ASSISTANT_ROOM_ID
      ).trim();
      const parentRoom = getRoomById(ctx.db, parentRoomId);
      if (!parentRoom) {
        throw makeHttpError(404, `父会话不存在: ${parentRoomId}`);
      }
      if (parentRoom.kind === 'subagent') {
        throw makeHttpError(400, '不支持在子代理内再嵌套派生子代理');
      }
      const ownerRoleId = String(
        args.ownerRoleId ||
          args.owner_role_id ||
          principal?.requestRole ||
          principal?.boundRoleId ||
          ''
      ).trim();
      const roleId = String(args.roleId || args.role_id || '').trim();
      const specialtyKey = String(
        args.specialtyKey || args.specialty_key || args.roleKey || args.role_key || ''
      ).trim();
      const forceNew = Boolean(args.forceNew);

      const result = await spawnOrReuseSubagent({
        db: ctx.db,
        dsh: ctx.dsh,
        ctx,
        actor: principal?.auditActor || 'mcp',
        parentRoom,
        ownerRoleId,
        roleId,
        roleKey: specialtyKey,
        title: String(args.title || ''),
        prompt: String(args.prompt || ''),
        modelOverride: String(args.model || args.modelOverride || ''),
        forceNew,
        autoReuse: !forceNew,
      });

      const sub = result.subagent;
      return {
        ok: true,
        subagentId: sub.id,
        parentRoomId: parentRoom.id,
        title: sub.name,
        ownerRoleId: sub.ownerRoleId || sub.defaultRoleId || ownerRoleId,
        specialtyKey: sub.subagentRoleKey || specialtyKey,
        state: sub.subagentState || 'running',
        reused: Boolean(result.reused),
        reuseCount: Number(sub.reuseCount || 0),
        note: result.reused
          ? `已复用待命子代理「${sub.name}」（第 ${Number(sub.reuseCount || 0)} 次复用），正在后台执行`
          : `已派生独立子代理「${sub.name}」，正在后台执行`,
      };
    },
  },
  {
    name: 'hub_subagent_send',
    scope: 'write',
    domain: 'agent_chat',
    description: '向指定待命缓存子代理追加发送后续指令，唤醒复用原上下文并异步开启新一轮执行。',
    inputSchema: {
      type: 'object',
      required: ['subagentId', 'message'],
      properties: {
        subagentId: {
          type: 'string',
          description: '目标子代理会话 ID',
        },
        message: {
          type: 'string',
          description: '发送给该子代理的追问或新任务内容',
        },
        title: {
          type: 'string',
          description: '可选：更新子代理标题',
        },
      },
    },
    async handler(args, ctx, principal) {
      ensureAgentChatSchema(ctx.db);
      const subagentId = String(args.subagentId || args.subagent_id || args.id || '').trim();
      const message = String(args.message ?? args.prompt ?? '').trim();
      if (!subagentId) {
        throw makeHttpError(400, 'subagentId 不能为空');
      }
      if (!message) {
        throw makeHttpError(400, 'message 不能为空');
      }

      const result = await sendSubagentFollowUp({
        db: ctx.db,
        dsh: ctx.dsh,
        ctx,
        actor: principal?.auditActor || 'mcp',
        subagentId,
        message,
        title: String(args.title || ''),
      });
      const sub = result.subagent;
      return {
        ok: true,
        subagentId: sub.id,
        parentRoomId: sub.parentRoomId,
        title: sub.name,
        ownerRoleId: sub.ownerRoleId || sub.defaultRoleId || '',
        state: sub.subagentState || 'running',
        reused: true,
        reuseCount: Number(sub.reuseCount || 0),
      };
    },
  },
  {
    name: 'hub_subagent_list',
    scope: 'read',
    domain: 'agent_chat',
    description: '只读列出指定父会话/频道下的子代理状态（运行中数量、待命缓存数量、归属角色与摘要）。',
    inputSchema: {
      type: 'object',
      properties: {
        parentRoomId: {
          type: 'string',
          description: '父会话/频道 ID（省略时默认当前会话或主助理会话）',
        },
        ownerRoleId: {
          type: 'string',
          description: '可选：仅列出指定归属角色的子代理',
        },
        includeArchived: {
          type: 'boolean',
          description: '是否包含已回收/归档的子代理（默认 false）',
        },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      ensureAgentChatSchema(ctx.db);
      const parentRoomId = String(
        args.parentRoomId ||
          args.parent_room_id ||
          args.roomId ||
          args.room_id ||
          ctx.currentRoomId ||
          ctx.roomId ||
          ASSISTANT_ROOM_ID
      ).trim();
      const parentRoom = getRoomById(ctx.db, parentRoomId);
      if (!parentRoom) {
        throw makeHttpError(404, `父会话不存在: ${parentRoomId}`);
      }
      const ownerRoleId = String(args.ownerRoleId || args.owner_role_id || '').trim();
      const includeArchived = Boolean(args.includeArchived);
      const list = listSubagentsForParent(ctx.db, parentRoomId, {
        includeArchived,
        ownerRoleId,
      });
      const runningCount = list.filter((s) => !s.archived && s.subagentState === 'running').length;
      const cachedCount = list.filter((s) => !s.archived && s.subagentState === 'standby').length;
      return {
        ok: true,
        parentRoomId,
        runningCount,
        cachedCount,
        subagents: list.map((s) => ({
          id: s.id,
          title: s.name,
          state: s.subagentState || '',
          ownerRoleId: s.ownerRoleId || s.defaultRoleId || '',
          roleId: s.defaultRoleId || '',
          specialtyKey: s.subagentRoleKey || '',
          source: s.subagentSource || '',
          reuseCount: Number(s.reuseCount || 0),
          summary: s.subagentSummary || '',
          archived: Boolean(s.archived),
          updatedAt: s.updatedAt || '',
        })),
      };
    },
  },
  {
    name: 'hub_subagent_read',
    scope: 'read',
    domain: 'agent_chat',
    description: '只读读取指定子代理的元数据、摘要及最近对话消息记录。',
    inputSchema: {
      type: 'object',
      required: ['subagentId'],
      properties: {
        subagentId: {
          type: 'string',
          description: '子代理会话 ID',
        },
        limit: {
          type: 'integer',
          description: '返回最近消息条数（默认 6，最多 20）',
        },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      ensureAgentChatSchema(ctx.db);
      const subagentId = String(args.subagentId || args.subagent_id || args.id || '').trim();
      if (!subagentId) {
        throw makeHttpError(400, 'subagentId 不能为空');
      }
      const subRoom = getRoomById(ctx.db, subagentId);
      if (!subRoom || subRoom.kind !== 'subagent') {
        throw makeHttpError(404, `子代理不存在: ${subagentId}`);
      }
      const rawLimit = Number(args.limit);
      const limit =
        Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(20, Math.floor(rawLimit)) : 6;
      const allMessages = getRoomMessages(ctx.db, subagentId).filter(
        (m) => m.senderType !== 'divider'
      );
      const recent = allMessages.slice(-limit).map((m) => ({
        id: m.id,
        senderType: m.senderType,
        senderName: m.senderName || m.roleId || m.senderType,
        roleId: m.roleId || '',
        status: m.status || 'completed',
        content: String(m.content || ''),
        createdAt: m.createdAt || '',
      }));
      return {
        ok: true,
        subagent: {
          id: subRoom.id,
          parentRoomId: subRoom.parentRoomId,
          title: subRoom.name,
          state: subRoom.subagentState || '',
          ownerRoleId: subRoom.ownerRoleId || subRoom.defaultRoleId || '',
          roleId: subRoom.defaultRoleId || '',
          specialtyKey: subRoom.subagentRoleKey || '',
          reuseCount: Number(subRoom.reuseCount || 0),
          summary: subRoom.subagentSummary || '',
          archived: Boolean(subRoom.archived),
          updatedAt: subRoom.updatedAt || '',
        },
        totalMessages: allMessages.length,
        messages: recent,
      };
    },
  },
  // -------------------- 7. ENCRYPTED VAULT ZERO-PLAINTEXT TOOLS --------------------
  {
    name: 'vault_list_keys',
    scope: 'read',
    domain: 'vault',
    description:
      '只读列出 Kuro Hub 加密密钥库中所有现役密钥的元数据（vault://<key_name>、label、category、target_host、sshMeta、description、masked_preview），绝不返回明文。',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: '可选：按分类过滤，如 ssh / api_key / password / token / certificate / database / service / other',
        },
        search: {
          type: 'string',
          description: '可选：按键名、标签、目标主机或说明关键字过滤',
        },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      if (!ctx.vault) {
        throw makeHttpError(503, '密钥库服务未初始化');
      }
      const secrets = ctx.vault.listSecrets({
        category: args.category || '',
        search: args.search || '',
      });
      return {
        ok: true,
        total: secrets.length,
        secrets: secrets.map((s) => ({
          vaultRef: s.vaultRef,
          keyName: s.keyName,
          key_name: s.keyName,
          label: s.label,
          category: s.category,
          targetHost: s.targetHost,
          target_host: s.targetHost,
          description: s.description,
          maskedPreview: s.maskedPreview,
          masked_preview: s.maskedPreview,
          ...(s.sshMeta ? { sshMeta: s.sshMeta } : {}),
          lastUsedAt: s.lastUsedAt,
        })),
      };
    },
  },
  {
    name: 'vault_issue_lease',
    scope: 'vault_lease',
    domain: 'vault',
    description:
      '为密钥库中已存在的 key_name 签发 60 秒一次性后端临时密钥文件路径（rawFilePath / envFilePath，SSH 凭据还会返回 sshMeta、targetHost、可选 passphraseFilePath 与零明文 SSH/sshpass 用法指引），严禁将密钥内容打印回聊天或日志；到期后后端自动零字节覆写销毁。',
    inputSchema: {
      type: 'object',
      required: ['key_name'],
      properties: {
        key_name: { type: 'string', description: '密钥键名（可带或不带 vault:// 前缀）' },
        keyName: { type: 'string', description: 'key_name 别名' },
        ttlSec: { type: 'integer', description: '租约有效期秒数（默认 60，最长 300）' },
        roomId: { type: 'string', description: '可选：发起租约的聊天室 ID' },
        note: { type: 'string', description: '可选：用途说明（记入密钥库审计日志）' },
      },
    },
    async handler(args, ctx, principal) {
      if (!ctx.vault) {
        throw makeHttpError(503, '密钥库服务未初始化');
      }
      const keyName = args.key_name !== undefined ? args.key_name : args.keyName;
      const actorRole =
        principal?.requestRole || principal?.boundRoleId || principal?.auditActor || 'agent';
      const lease = ctx.vault.issueSecretLease(keyName, {
        actorRole,
        roomId: args.roomId || args.room_id || '',
        ttlSec: args.ttlSec !== undefined ? Number(args.ttlSec) : 60,
        note: args.note || '',
      });
      return {
        ok: true,
        ...lease,
        category: lease.category || 'other',
        targetHost: lease.targetHost || '',
        ...(lease.sshMeta ? { sshMeta: lease.sshMeta } : {}),
        ...(lease.passphraseFilePath ? { passphraseFilePath: lease.passphraseFilePath } : {}),
      };
    },
  },
  {
    name: 'vault_request_secret',
    scope: 'write',
    domain: 'vault',
    description:
      '当密钥库中缺失某敏感凭据时，向聊天室发起一次性安全守卫采集卡请求（用户通过加密表单提交并直接存入密钥库，全程不经聊天明文）。当 category="ssh" 时，采集卡原生支持用户自由切换「账号密码登录」或「SSH 私钥登录」（内置主机/端口/用户名输入），可按需预填 authType、username、port。',
    inputSchema: {
      type: 'object',
      required: ['secret_key'],
      properties: {
        secret_key: { type: 'string', description: '请求的密钥键名（如 pve_root_pass、cloudflare_token）' },
        secretKey: { type: 'string', description: 'secret_key 别名' },
        roomId: { type: 'string', description: '目标聊天室 ID（默认助手主房间）' },
        room_id: { type: 'string', description: 'roomId 别名' },
        label: { type: 'string', description: '展示给用户的凭据名称' },
        category: { type: 'string', description: '分类：ssh / api_key / password / token / certificate / database / service / other（category="ssh" 卡片原生支持账号密码登录与 SSH 私钥登录二选一）' },
        target_host: { type: 'string', description: '关联主机、IP 或服务域名' },
        targetHost: { type: 'string', description: 'target_host 别名' },
        authType: {
          type: 'string',
          enum: ['password', 'private_key'],
          description: '可选（category="ssh"）：预选 SSH 登录方式，password（账号密码登录）或 private_key（SSH 私钥登录）',
        },
        auth_type: {
          type: 'string',
          enum: ['password', 'private_key'],
          description: 'authType 别名',
        },
        username: { type: 'string', description: '可选（category="ssh"）：预设 SSH 登录用户名（如 root）' },
        port: { type: 'integer', description: '可选（category="ssh"）：预设 SSH 端口号（1-65535，默认 22）' },
        reason: { type: 'string', description: '需要该密钥的原因说明' },
        risk_level: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], description: '风险等级' },
        riskLevel: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], description: 'risk_level 别名' },
        batchId: { type: 'string', description: '可选：关联工作流批次 ID' },
        stepId: { type: 'string', description: '可选：关联步骤 ID' },
        planMsgId: { type: 'string', description: '可选：关联计划消息 ID' },
        promptMsgId: { type: 'string', description: '可选：关联提示消息 ID' },
      },
    },
    async handler(args, ctx, principal) {
      if (!ctx.vault) {
        throw makeHttpError(503, '密钥库服务未初始化');
      }
      const secretKey = args.secret_key !== undefined ? args.secret_key : args.secretKey;
      const targetHost = args.targetHost !== undefined ? args.targetHost : args.target_host || '';
      const selfTokenGuard = checkSelfAdminTokenCaptureGuard({
        secretKey,
        targetHost,
        reason: args.reason || '',
        label: args.label || '',
      });
      if (selfTokenGuard.blocked) {
        throw makeHttpError(403, selfTokenGuard.error);
      }
      const roomId = String(args.roomId || args.room_id || DEFAULT_ROOM_ID).trim() || DEFAULT_ROOM_ID;
      const request = ctx.vault.createSecretRequest({
        roomId,
        batchId: args.batchId || args.batch_id || '',
        stepId: args.stepId || args.step_id || '',
        planMsgId: args.planMsgId || args.plan_msg_id || '',
        promptMsgId: args.promptMsgId || args.prompt_msg_id || '',
        secretKey,
        label: args.label || '',
        category: args.category || 'other',
        targetHost,
        authType: args.authType !== undefined ? args.authType : args.auth_type,
        username: args.username,
        port: args.port,
        reason: args.reason || '',
        requestedByRole: principal?.requestRole || principal?.boundRoleId || 'guardian',
        riskLevel: args.riskLevel !== undefined ? args.riskLevel : args.risk_level || 'low',
      });
      return {
        ok: true,
        requestId: request.id,
        status: request.status,
        request,
        message: '已向用户发送安全守卫一次性采集卡，请等待用户提交后继续',
      };
    },
  },
];

// Sanity check at module load: every tool name MUST be <= 32 chars
for (const tool of MCP_TOOLS) {
  if (tool.name.length > 32) {
    throw new Error(`MCP tool name "${tool.name}" exceeds 32 character limit`);
  }
}

const MCP_TOOLS_BY_NAME = new Map(MCP_TOOLS.map((t) => [t.name, t]));
const MEMORY_MCP_TOOL_LIST = buildMemoryMcpTools();
const MEMORY_MCP_TOOLS_BY_NAME = new Map(MEMORY_MCP_TOOL_LIST.map((t) => [t.name, t]));
const SKILL_WRITE_MCP_TOOL_LIST = buildSkillMcpTools(SKILL_WRITE_TOOL_MCP_DEFS);
const SKILL_WRITE_MCP_TOOLS_BY_NAME = new Map(SKILL_WRITE_MCP_TOOL_LIST.map((t) => [t.name, t]));

const LEGACY_TOOL_PREFIX_TO_PLUGIN = Object.freeze([
  ['personal_notes_', 'personal-notes'],
  ['personal_ledger_', 'personal-ledger'],
  ['model_gateway_', 'model-gateway'],
  ['pve_', 'pve'],
  ['vps_', 'vps-sub'],
  ['subscriptions_', 'vps-sub'],
  ['subscription_', 'vps-sub'],
  ['rules_', 'vps-sub'],
  ['rule_', 'vps-sub'],
  ['mesh_', 'mesh'],
  ['openlucky_', 'openlucky'],
  ['waf_', 'waf'],
  ['portal_', 'portal'],
  ['iconhub_', 'iconhub'],
  ['gateway_', 'gateway'],
  ['vault_', 'vault'],
  ['logs_', 'logs'],
  ['audit_', 'logs'],
  ['audits_', 'logs'],
  ['backup_', 'backup'],
]);

export function resolveToolPluginId(toolName, pluginHost = null) {
  const clean = String(toolName ?? '').trim().toLowerCase();
  if (!clean) return '';
  if (pluginHost && typeof pluginHost.resolveLegacyToolPluginId === 'function') {
    const dynamicResolved = pluginHost.resolveLegacyToolPluginId(clean);
    if (dynamicResolved) return dynamicResolved;
  }
  for (const [prefix, pluginId] of LEGACY_TOOL_PREFIX_TO_PLUGIN) {
    if (clean.startsWith(prefix)) {
      return pluginId;
    }
  }
  return '';
}

function getStaticToolPluginGate(toolName, pluginHost) {
  if (!pluginHost) return { disabled: false, reason: '', pluginId: '' };
  const pluginId = resolveToolPluginId(toolName, pluginHost);
  if (!pluginId) return { disabled: false, reason: '', pluginId: '' };
  const plugin = typeof pluginHost.getPlugin === 'function' ? pluginHost.getPlugin(pluginId) : null;
  if (!plugin) return { disabled: false, reason: '', pluginId };
  if (typeof pluginHost.isPluginEnabled === 'function' && !pluginHost.isPluginEnabled(pluginId)) {
    return { disabled: true, reason: 'plugin_disabled', pluginId };
  }
  if (plugin.mcpEnabled === false) {
    return { disabled: true, reason: 'mcp_disabled', pluginId };
  }
  return { disabled: false, reason: '', pluginId };
}

function buildDynamicMcpAccessOptions(db, principal, pluginHost) {
  const actorRole = principal?.requestRole || principal?.boundRoleId || '';
  const baseScopes = new Set(
    [...(principal?.scopes instanceof Set ? principal.scopes : [])].map((s) =>
      String(s ?? '').trim().toLowerCase()
    )
  );

  if (principal?.type === 'admin_session' && !actorRole) {
    baseScopes.add('*');
    return { roleId: '', allowedScopes: baseScopes, allowMutating: true };
  }

  if (actorRole) {
    const policy = loadRoleMcpPolicy(db);
    const rolePolicy = Object.prototype.hasOwnProperty.call(policy, actorRole)
      ? policy[actorRole]
      : null;
    for (const pid of rolePolicy?.plugins || []) {
      const cleanPid = String(pid || '').trim().toLowerCase();
      if (!cleanPid) continue;
      baseScopes.add(cleanPid);
      baseScopes.add(`plugin:${cleanPid}`);
    }
    if (baseScopes.size > 0 && typeof pluginHost?.mcpHub?.getPluginPolicies === 'function') {
      for (const pol of pluginHost.mcpHub.getPluginPolicies()) {
        if (
          Array.isArray(pol.defaultRoles) &&
          (pol.defaultRoles.includes('*') || pol.defaultRoles.includes(actorRole))
        ) {
          baseScopes.add(pol.id);
          baseScopes.add(`plugin:${pol.id}`);
        }
      }
    }
    return {
      roleId: actorRole,
      allowedScopes: baseScopes,
      allowMutating: baseScopes.has('write') || baseScopes.has('high_risk'),
    };
  }

  if (baseScopes.has('read') || baseScopes.has('write') || baseScopes.has('high_risk')) {
    baseScopes.add('*');
  }
  return {
    roleId: '',
    allowedScopes: baseScopes,
    allowMutating: baseScopes.has('write') || baseScopes.has('high_risk'),
  };
}

function collectVisibleMcpTools(ctx, principal) {
  const pluginHost = ctx?.pluginHost || null;
  const visibleTools = MCP_TOOLS.filter((t) => {
    if (!principal.scopes.has(t.scope)) return false;
    if (pluginHost && getStaticToolPluginGate(t.name, pluginHost).disabled) {
      return false;
    }
    return true;
  }).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    ...(t.annotations ? { annotations: t.annotations } : {}),
  }));

  // Expose built-in AI Memory MCP tools (memory_save / memory_search / memory_delete)
  // to principals with write or personal_notes scope so ACP/CLI roles can manage long-term memory
  // without altering read-only scope tool counts.
  const effectiveVisibleScopes =
    principal.effectiveScopes instanceof Set ? principal.effectiveScopes : principal.scopes;
  if (effectiveVisibleScopes.has('write') || effectiveVisibleScopes.has('personal_notes')) {
    const existingNames = new Set(visibleTools.map((t) => t.name));
    for (const mt of MEMORY_MCP_TOOL_LIST) {
      if (!mt.name || existingNames.has(mt.name)) continue;
      existingNames.add(mt.name);
      visibleTools.push({
        name: mt.name,
        description: mt.description,
        inputSchema: mt.inputSchema,
        ...(mt.annotations ? { annotations: mt.annotations } : {}),
      });
    }
  }

  // Expose native skill write tool (skill_upsert) only when the caller holds write scope
  if (effectiveVisibleScopes.has('write')) {
    const existingNames = new Set(visibleTools.map((t) => t.name));
    for (const st of SKILL_WRITE_MCP_TOOL_LIST) {
      if (!st.name || existingNames.has(st.name)) continue;
      existingNames.add(st.name);
      visibleTools.push({
        name: st.name,
        description: st.description,
        inputSchema: st.inputSchema,
        ...(st.annotations ? { annotations: st.annotations } : {}),
      });
    }
  }

  if (pluginHost?.mcpHub && typeof pluginHost.mcpHub.listEffectiveTools === 'function') {
    const seenNames = new Set(visibleTools.map((t) => t.name));
    const access = buildDynamicMcpAccessOptions(ctx.db, principal, pluginHost);
    const dynamicTools = pluginHost.mcpHub.listEffectiveTools({
      roleId: access.roleId,
      allowedScopes: access.allowedScopes,
    });
    for (const dt of dynamicTools) {
      if (
        !access.allowMutating &&
        dt.riskLevel &&
        dt.riskLevel !== 'low' &&
        !principal.scopes.has(dt.scopeKey) &&
        !principal.scopes.has(dt.pluginId)
      ) {
        continue;
      }
      const name = dt.fullName || dt.name;
      if (!name || seenNames.has(name)) continue;
      seenNames.add(name);
      visibleTools.push({
        name,
        description: dt.description || dt.title || name,
        inputSchema: dt.inputSchema || { type: 'object', properties: {} },
      });
    }
  }

  return visibleTools;
}

export function getMcpToolsCatalog() {
  return MCP_TOOLS.map((t) => ({
    name: t.name,
    scope: t.scope,
    domain: t.domain,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

function isMutatingToolCall(tool, args) {
  if (tool.scope === 'read') return false;
  if (tool.name === 'personal_notes_manage' && args?.action === 'list') return false;
  if (tool.name === 'personal_ledger_lock' && args?.action === 'status') return false;
  if (tool.name === 'personal_ledger_manage' && args?.action === 'overview') return false;
  if (tool.name === 'logs_cleanup' && args?.action === 'preview_clear') return false;
  return true;
}

async function executeMcpToolCall(ctx, principal, toolName, rawArgs) {
  const startMs = Date.now();
  const tool =
    MCP_TOOLS_BY_NAME.get(toolName) ||
    MEMORY_MCP_TOOLS_BY_NAME.get(toolName) ||
    SKILL_WRITE_MCP_TOOLS_BY_NAME.get(toolName);
  if (!tool) {
    return {
      unknownTool: true,
      error: `未知的 MCP 工具: ${toolName}`,
    };
  }

  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const argsSummary = summarizeArgsText(args);

  const roleAccess = checkPrincipalHomenetRoleAccess(ctx.db, principal);
  if (!roleAccess.allowed) {
    const durationMs = Date.now() - startMs;
    const denyMsg = roleAccess.reason;
    recordMcpCallLog(ctx.db, {
      tokenId: principal?.tokenId || '',
      tokenName: principal?.tokenName || '',
      toolName: tool.name,
      scopeRequired: tool.scope,
      status: 'denied',
      durationMs,
      argsSummary,
      error: denyMsg,
    });
    return {
      unknownTool: false,
      isError: true,
      durationMs,
      payload: {
        ok: false,
        denied: true,
        scopeRequired: tool.scope,
        error: denyMsg,
      },
    };
  }

  const effectiveScopes =
    principal.effectiveScopes instanceof Set ? principal.effectiveScopes : principal.scopes;

  const hasRequiredScope = Array.isArray(tool.acceptedScopes)
    ? tool.acceptedScopes.some((s) => effectiveScopes.has(s))
    : effectiveScopes.has(tool.scope);
  if (!hasRequiredScope) {
    const durationMs = Date.now() - startMs;
    const activeRole = principal.requestRole || principal.boundRoleId || '';
    const denyMsg = activeRole
      ? `角色 ${activeRole} 无权调用 ${tool.name}（缺少权限 ${tool.scope}）`
      : `权限不足：当前 MCP 令牌未勾选 "${tool.scope}" 权限域，禁止调用工具 "${tool.name}"`;
    recordMcpCallLog(ctx.db, {
      tokenId: principal.tokenId,
      tokenName: principal.tokenName,
      toolName: tool.name,
      scopeRequired: tool.scope,
      status: 'denied',
      durationMs,
      argsSummary,
      error: denyMsg,
    });
    return {
      unknownTool: false,
      isError: true,
      durationMs,
      payload: {
        ok: false,
        denied: true,
        scopeRequired: tool.scope,
        ...(activeRole ? { role: activeRole } : {}),
        error: denyMsg,
      },
    };
  }

  if (principal.kind === 'mcp_token' && principal.tokenId) {
    ctx.db.db
      .prepare(
        'UPDATE agent_mcp_tokens SET last_used_at = ?, call_count = call_count + 1 WHERE id = ?'
      )
      .run(nowIso(), principal.tokenId);
  }

  try {
    const result = await tool.handler(args, ctx, principal);
    const durationMs = Date.now() - startMs;
    const isSessionTool = tool.name.startsWith('hub_session_');
    const resultIsError = isSessionTool ? !result?.ok : false;
    const resultErrorMsg = resultIsError
      ? String(result?.error || result?.message || '会话工具执行失败')
      : '';
    recordMcpCallLog(ctx.db, {
      tokenId: principal.tokenId,
      tokenName: principal.tokenName,
      toolName: tool.name,
      scopeRequired: tool.scope,
      status: resultIsError ? 'error' : 'ok',
      durationMs,
      argsSummary,
      ...(resultIsError ? { error: resultErrorMsg } : {}),
    });

    if (isMutatingToolCall(tool, args)) {
      ctx.db.addAudit({
        actor: principal.auditActor,
        module: 'mcp',
        action: tool.name,
        target: String(
          args.id ||
            args.subagentId ||
            args.parentRoomId ||
            args.roomId ||
            args.sessionId ||
            args.domain ||
            args.node ||
            args.action ||
            tool.domain
        ),
        detail: resultIsError ? `${argsSummary} -> ERROR: ${resultErrorMsg}` : argsSummary,
        status: resultIsError ? 'error' : 'ok',
      });
    }

    return {
      unknownTool: false,
      isError: resultIsError,
      durationMs,
      payload: result,
    };
  } catch (err) {
    const durationMs = Date.now() - startMs;
    const errMsg = String(err?.message || err || '工具执行异常');
    recordMcpCallLog(ctx.db, {
      tokenId: principal.tokenId,
      tokenName: principal.tokenName,
      toolName: tool.name,
      scopeRequired: tool.scope,
      status: 'error',
      durationMs,
      argsSummary,
      error: errMsg,
    });

    if (isMutatingToolCall(tool, args)) {
      ctx.db.addAudit({
        actor: principal.auditActor,
        module: 'mcp',
        action: tool.name,
        target: String(args.id || args.domain || args.node || args.action || tool.domain),
        detail: `${argsSummary} -> ERROR: ${errMsg}`,
        status: 'error',
      });
    }

    return {
      unknownTool: false,
      isError: true,
      durationMs,
      payload: {
        ok: false,
        error: errMsg,
        ...(err?.errorCode ? { errorCode: err.errorCode } : {}),
        ...(err?.extra && typeof err.extra === 'object' ? err.extra : {}),
      },
    };
  }
}

// =============================================================================
// MCP Resources (Read-Only Capability & Live Snapshot)
// =============================================================================

const MCP_RESOURCES = [
  {
    uri: 'homenet://overview',
    name: 'HomeNet Hub 实时总览快照',
    description: '包含节点、订阅、组网、反代、安全告警摘要的实时 JSON 资源',
    mimeType: 'application/json',
  },
  {
    uri: 'homenet://Architecture-Capabilities',
    name: 'HomeNet Hub 10 大业务域架构与权限说明',
    description: 'HomeNet Hub 模块边界、MCP 五级权限域与高危护栏设计文档',
    mimeType: 'text/markdown',
  },
];

async function readMcpResource(uri, ctx, principal) {
  const roleAccess = checkPrincipalHomenetRoleAccess(ctx.db, principal);
  if (!roleAccess.allowed) {
    throw makeHttpError(403, roleAccess.reason);
  }
  if (!principal.scopes.has('read')) {
    throw makeHttpError(403, '读取资源需要 read 权限域');
  }
  if (uri === 'homenet://overview') {
    const ovTool = MCP_TOOLS_BY_NAME.get('overview_get');
    const data = await ovTool.handler({}, ctx, principal);
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(data, null, 2),
    };
  }
  if (uri === 'homenet://Architecture-Capabilities') {
    const readCount = MCP_TOOLS.filter((t) => t.scope === 'read').length;
    const writeCount = MCP_TOOLS.filter((t) => t.scope === 'write').length;
    const highRiskCount = MCP_TOOLS.filter((t) => t.scope === 'high_risk').length;
    const md = [
      '# HomeNet Hub MCP 架构与权限分级',
      '',
      `- **read**: ${readCount} 个全栈只读巡检工具（总览、门户、网关、IconHub、VPS、订阅、组网、OpenLucky/WAF、日志、PVE、聊天室/会话、定时任务）`,
      `- **write**: ${writeCount} 个常规运维操作（门户乐观锁单卡编辑、VPS 探针/维护、OpenLucky 自动备份保存、PVE 快照/备份、聊天室/会话管理与定时调度）`,
      `- **high_risk**: ${highRiskCount} 个高危控制面操作（系统设置、网关路由、流量清零/删节点、组网路由审批、WAF 零停机切换、PVE 电源/扩容/销毁——受保护 VM 强制双重确认）`,
      '- **personal_notes**: 个人随手记独立授权域',
      '- **personal_ledger**: 个人往来账独立授权域（强制二级 PIN 锁 `personal_ledger_lock`，10 次防爆破）',
      '- **vault_lease**: 加密密钥库短效租约独立授权域（`vault_issue_lease`，默认仅向安全守卫 guardian 开放）',
    ].join('\n');
    return {
      uri,
      mimeType: 'text/markdown',
      text: md,
    };
  }
  return null;
}

// =============================================================================
// JSON-RPC 2.0 Streamable HTTP Protocol Handler (/api/mcp & /api/mcp/bridge.mjs)
// =============================================================================

async function readRawJsonRpcPayload(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw makeHttpError(413, 'MCP JSON-RPC payload too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return { parseError: true };
  try {
    const parsed = JSON.parse(raw, (key, val) =>
      DANGEROUS_JSON_KEYS.has(key) ? undefined : val
    );
    return { parseError: false, payload: parsed };
  } catch {
    return { parseError: true };
  }
}

function makeJsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function makeJsonRpcError(id, code, message, data = undefined) {
  return {
    jsonrpc: '2.0',
    id: id === undefined ? null : id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

async function handleSingleJsonRpcMessage(msg, ctx, principal, sessionMeta) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return makeJsonRpcError(msg?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 Request');
  }

  const isNotification = msg.id === undefined;
  const method = msg.method;
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

  // Notifications produce no JSON-RPC response object
  if (isNotification) {
    return null;
  }

  if (method === 'initialize') {
    const clientVer = String(params.protocolVersion || '').trim();
    const negotiated = SUPPORTED_MCP_VERSIONS.includes(clientVer)
      ? clientVer
      : DEFAULT_MCP_PROTOCOL_VERSION;
    if (!sessionMeta.sessionId) {
      sessionMeta.sessionId = `mcp_${crypto.randomBytes(16).toString('hex')}`;
    }
    return makeJsonRpcResult(msg.id, {
      protocolVersion: negotiated,
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
      serverInfo: {
        name: 'homenet-hub',
        version: ctx.config?.version || '1.0.0',
      },
      instructions:
        'HomeNet Hub MCP Server：仅向当前令牌展示并放行其已授权 scopes 内的工具；往来账读写须先通过 personal_ledger_lock 解锁二级密码。',
    });
  }

  if (method === 'ping') {
    return makeJsonRpcResult(msg.id, {});
  }

  if (method === 'tools/list') {
    const roleAccess = checkPrincipalHomenetRoleAccess(ctx.db, principal);
    if (!roleAccess.allowed) {
      return makeJsonRpcResult(msg.id, { tools: [] });
    }
    const visibleTools = collectVisibleMcpTools(ctx, principal);
    return makeJsonRpcResult(msg.id, { tools: visibleTools });
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name.trim() : '';
    if (!toolName) {
      return makeJsonRpcError(msg.id, -32602, 'Invalid params: tool "name" is required');
    }
    if (
      params.arguments !== undefined &&
      (typeof params.arguments !== 'object' || params.arguments === null || Array.isArray(params.arguments))
    ) {
      return makeJsonRpcError(msg.id, -32602, 'Invalid params: "arguments" must be an object');
    }

    const toolArgs = params.arguments || {};

    // Built-in static tool, built-in memory tool, or built-in skill write tool: check plugin enablement gate first
    if (
      MCP_TOOLS_BY_NAME.has(toolName) ||
      MEMORY_MCP_TOOLS_BY_NAME.has(toolName) ||
      SKILL_WRITE_MCP_TOOLS_BY_NAME.has(toolName)
    ) {
      const pluginGate = getStaticToolPluginGate(toolName, ctx.pluginHost);
      if (pluginGate.disabled) {
        const errCode =
          pluginGate.reason === 'mcp_disabled' ? 'PLUGIN_MCP_DISABLED' : 'PLUGIN_DISABLED';
        const errMsg =
          pluginGate.reason === 'mcp_disabled'
            ? `插件 "${pluginGate.pluginId}" 已关闭 MCP 暴露，工具 "${toolName}" 不可用`
            : `插件 "${pluginGate.pluginId}" 当前已停用，工具 "${toolName}" 不可用`;
        return makeJsonRpcError(msg.id, -32002, errMsg, {
          code: errCode,
          pluginId: pluginGate.pluginId,
          toolName,
        });
      }

      const outcome = await executeMcpToolCall(ctx, principal, toolName, toolArgs);
      if (outcome.unknownTool) {
        return makeJsonRpcError(msg.id, -32602, outcome.error);
      }

      return makeJsonRpcResult(msg.id, {
        content: [
          {
            type: 'text',
            text: JSON.stringify(outcome.payload, null, 2),
          },
        ],
        isError: outcome.isError,
      });
    }

    // Dynamic plugin MCP tool inherited via PluginHost / McpHub
    if (ctx.pluginHost?.mcpHub && typeof ctx.pluginHost.mcpHub.callTool === 'function') {
      const startMs = Date.now();
      const roleAccess = checkPrincipalHomenetRoleAccess(ctx.db, principal);
      if (!roleAccess.allowed) {
        return makeJsonRpcResult(msg.id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: false, denied: true, error: roleAccess.reason }, null, 2),
            },
          ],
          isError: true,
        });
      }

      const access = buildDynamicMcpAccessOptions(ctx.db, principal, ctx.pluginHost);
      const argsSummary = summarizeArgsText(toolArgs);
      try {
        const res = await ctx.pluginHost.mcpHub.callTool(toolName, toolArgs, {
          roleId: access.roleId,
          actorRole: access.roleId,
          allowedScopes: access.allowedScopes,
          db: ctx.db,
          vault: ctx.vault,
          actor: principal.auditActor,
        });
        const durationMs = Date.now() - startMs;
        recordMcpCallLog(ctx.db, {
          tokenId: principal.tokenId,
          tokenName: principal.tokenName,
          toolName,
          scopeRequired: `plugin:${res.pluginId || 'dynamic'}`,
          status: res.ok ? 'ok' : 'error',
          durationMs,
          argsSummary,
          ...(res.ok ? {} : { error: `HTTP ${res.status || 'error'}` }),
        });
        const content =
          Array.isArray(res.content) && res.content.length > 0
            ? res.content
            : [{ type: 'text', text: JSON.stringify(res.result ?? res, null, 2) }];
        return makeJsonRpcResult(msg.id, {
          content,
          isError: !res.ok,
        });
      } catch (err) {
        const durationMs = Date.now() - startMs;
        if (err?.code === 'MCP_TOOL_NOT_FOUND') {
          return makeJsonRpcError(msg.id, -32602, `未知的 MCP 工具: ${toolName}`);
        }
        recordMcpCallLog(ctx.db, {
          tokenId: principal.tokenId,
          tokenName: principal.tokenName,
          toolName,
          scopeRequired: `plugin:${err?.extra?.pluginId || 'dynamic'}`,
          status: err?.code === 'MCP_TOOL_FORBIDDEN' ? 'denied' : 'error',
          durationMs,
          argsSummary,
          error: err?.message || '动态插件 MCP 工具调用失败',
        });
        if (err?.code === 'MCP_TOOL_FORBIDDEN') {
          const reason = err?.extra?.reason || '';
          if (reason === 'plugin_disabled' || reason === 'mcp_disabled' || reason === 'tool_disabled') {
            return makeJsonRpcError(msg.id, -32002, err.message, {
              code: reason.toUpperCase(),
              ...(err.extra || {}),
            });
          }
          return makeJsonRpcResult(msg.id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { ok: false, denied: true, error: err.message, ...(err.extra || {}) },
                  null,
                  2
                ),
              },
            ],
            isError: true,
          });
        }
        return makeJsonRpcResult(msg.id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: false, error: err?.message || '动态插件 MCP 工具执行异常' }, null, 2),
            },
          ],
          isError: true,
        });
      }
    }

    return makeJsonRpcError(msg.id, -32602, `未知的 MCP 工具: ${toolName}`);
  }

  if (method === 'resources/list') {
    const roleAccess = checkPrincipalHomenetRoleAccess(ctx.db, principal);
    const resources = roleAccess.allowed && principal.scopes.has('read') ? MCP_RESOURCES : [];
    return makeJsonRpcResult(msg.id, { resources });
  }

  if (method === 'resources/read') {
    const uri = typeof params.uri === 'string' ? params.uri.trim() : '';
    if (!uri) {
      return makeJsonRpcError(msg.id, -32602, 'Invalid params: resource "uri" is required');
    }
    try {
      const content = await readMcpResource(uri, ctx, principal);
      if (!content) {
        return makeJsonRpcError(msg.id, -32602, `Resource not found: ${uri}`);
      }
      return makeJsonRpcResult(msg.id, { contents: [content] });
    } catch (err) {
      return makeJsonRpcError(msg.id, -32001, err.message || 'Resource read denied');
    }
  }

  if (method === 'prompts/list') {
    return makeJsonRpcResult(msg.id, { prompts: [] });
  }

  return makeJsonRpcError(msg.id, -32601, `Method not found: ${method}`);
}

export async function handleMcpProtocolRoutes(ctx) {
  const { req, res, pathname, db } = ctx;
  const method = String(req.method || 'GET').toUpperCase();

  // Public read-only bridge script download for 1-line Machine 12 deployment
  if (pathname === '/api/mcp/bridge.mjs') {
    if (method !== 'GET' && method !== 'HEAD') {
      return sendError(res, 405, 'Method not allowed');
    }
    if (!fs.existsSync(BRIDGE_SCRIPT_PATH)) {
      return sendJson(res, 404, {
        ok: false,
        error: 'MCP bridge script not found on server',
      });
    }
    const source = fs.readFileSync(BRIDGE_SCRIPT_PATH, 'utf8');
    if (method === 'HEAD') {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/javascript; charset=utf-8',
        'Content-Length': Buffer.byteLength(source, 'utf8'),
        'Cache-Control': 'no-cache',
      });
      res.end();
      return true;
    }
    sendText(res, 200, source, 'text/javascript; charset=utf-8', {
      'Cache-Control': 'no-cache',
    });
    return true;
  }

  if (pathname !== '/api/mcp') {
    return false;
  }

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      ...SECURITY_HEADERS,
      Allow: 'GET, POST, DELETE, OPTIONS',
    });
    res.end();
    return true;
  }

  if (ctx.pluginHostReady && typeof ctx.pluginHostReady.then === 'function') {
    await ctx.pluginHostReady;
  }

  ensureMcpSchema(db);
  const rawPrincipal = resolveMcpPrincipal(ctx);
  if (!rawPrincipal) {
    sendError(res, 401, 'Valid MCP Bearer token (hm_mcp_...) or admin session required');
    return true;
  }

  let requestRole = '';
  try {
    requestRole = extractRequestRoleFromRequest(ctx);
  } catch (err) {
    sendError(res, Number(err?.statusCode || 400), err?.message || '无效的 X-Homenet-Role 角色标识');
    return true;
  }
  const principal = applyRequestRoleToPrincipal(db, rawPrincipal, requestRole);

  if (method === 'DELETE') {
    res.writeHead(204, SECURITY_HEADERS);
    res.end();
    return true;
  }

  if (method === 'GET') {
    const accept = String(req.headers.accept || '').toLowerCase();
    // Stateless Streamable HTTP MCP specification (2025-03-26):
    // Returning 405 when standalone GET SSE stream is requested lets @modelcontextprotocol/client cleanly skip background SSE polling without error.
    if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
      sendJson(
        res,
        405,
        {
          ok: false,
          error: 'Stateless Streamable HTTP MCP endpoint: send JSON-RPC requests via POST /api/mcp',
        },
        { Allow: 'POST, DELETE, OPTIONS' }
      );
      return true;
    }

    const roleAccess = checkPrincipalHomenetRoleAccess(db, principal);
    const visibleCount = roleAccess.allowed ? collectVisibleMcpTools(ctx, principal).length : 0;
    sendJson(res, 200, {
      ok: true,
      server: 'homenet-hub-mcp',
      protocolVersions: SUPPORTED_MCP_VERSIONS,
      scopes: [...principal.scopes],
      ...(principal.requestRole || principal.boundRoleId
        ? { role: principal.requestRole || principal.boundRoleId }
        : {}),
      toolsCount: visibleCount,
    });
    return true;
  }

  if (method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'GET, POST, DELETE, OPTIONS' });
    return true;
  }

  const incomingSid = String(req.headers['mcp-session-id'] || '').trim();
  const sessionMeta = {
    sessionId: SAFE_SESSION_ID_RE.test(incomingSid) ? incomingSid : '',
  };

  const parsedBody = await readRawJsonRpcPayload(req);
  if (parsedBody.parseError) {
    sendJson(res, 400, makeJsonRpcError(null, -32700, 'Parse error: invalid JSON payload'));
    return true;
  }

  const rpcInput = parsedBody.payload;
  const extraHeaders = () =>
    sessionMeta.sessionId ? { 'Mcp-Session-Id': sessionMeta.sessionId } : {};

  if (Array.isArray(rpcInput)) {
    if (rpcInput.length === 0) {
      sendJson(res, 400, makeJsonRpcError(null, -32600, 'Invalid Request: empty batch'));
      return true;
    }
    if (rpcInput.length > 50) {
      sendJson(res, 400, makeJsonRpcError(null, -32600, 'Batch size exceeds maximum of 50'));
      return true;
    }
    const responses = [];
    for (const item of rpcInput) {
      const out = await handleSingleJsonRpcMessage(item, ctx, principal, sessionMeta);
      if (out !== null) responses.push(out);
    }
    if (responses.length === 0) {
      res.writeHead(202, {
        ...SECURITY_HEADERS,
        'Content-Security-Policy': API_CSP,
        ...extraHeaders(),
      });
      res.end();
      return true;
    }
    sendJson(res, 200, responses, extraHeaders());
    return true;
  }

  const singleOut = await handleSingleJsonRpcMessage(rpcInput, ctx, principal, sessionMeta);
  if (singleOut === null) {
    res.writeHead(202, {
      ...SECURITY_HEADERS,
      'Content-Security-Policy': API_CSP,
      ...extraHeaders(),
    });
    res.end();
    return true;
  }
  sendJson(res, 200, singleOut, extraHeaders());
  return true;
}

// =============================================================================
// Installed MCP Servers & Role Authorization Helpers
// =============================================================================

const DSH_MCP_CONTROL_PORT = 4429;
const MCP_HOMENET_ALLOWED_ROLES_KEY = 'mcp_homenet_allowed_roles';
const MCP_SERVER_ICONS_KEY = 'mcp_server_icons';
const MCP_CUSTOM_SERVERS_KEY = 'mcp_custom_servers';
const STANDARD_DSH_ROLES = Object.freeze([
  'chief',
  'operator',
  'developer',
  'reviewer',
  'researcher',
  'office',
  'creator',
  'guardian',
]);
const SAFE_MCP_ROLE_ID_RE = /^[a-z0-9_-]{1,32}$/;
const SAFE_MCP_SERVER_ID_RE = /^[a-z0-9_-]{1,64}$/i;
const SAFE_MCP_AUTH_HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;
const BUILTIN_OR_REMOTE_MCP_IDS = new Set([
  'homenet',
  'fnos',
  'gitlab',
  'github',
  'gmail',
  'home-assets',
  'dsh-remote-mcp',
]);
const REMOTE_MCP_SERVER_PRIORITY = new Map([
  ['fnos', 0],
  ['gitlab', 1],
  ['github', 2],
  ['gmail', 3],
  ['home-assets', 4],
]);

function normalizeMcpServerId(raw) {
  const id = String(raw ?? '').trim();
  if (!id || !SAFE_MCP_SERVER_ID_RE.test(id) || DANGEROUS_JSON_KEYS.has(id)) {
    throw makeHttpError(400, '无效的 MCP 服务 ID（仅允许 1~64 位字母、数字、下划线或连字符）');
  }
  return id;
}

function normalizeMcpIconUrl(raw, { required = false } = {}) {
  if (raw === undefined || raw === null) {
    if (required) {
      throw makeHttpError(400, 'iconUrl 必须为字符串');
    }
    return '';
  }
  if (typeof raw !== 'string') {
    throw makeHttpError(400, 'iconUrl 必须为字符串');
  }
  if (raw === '') {
    return '';
  }
  if (raw.length > 512) {
    throw makeHttpError(400, 'iconUrl 长度不能超过 512 个字符');
  }
  if (/[\x00-\x1f\x7f\s]/.test(raw)) {
    throw makeHttpError(400, 'iconUrl 不能包含空白或控制字符');
  }
  if (raw.startsWith('/i/') || raw.startsWith('/avatars/') || raw.startsWith('/icons/')) {
    return raw;
  }
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw makeHttpError(400, 'iconUrl 不是合法的 HTTP/HTTPS 地址');
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      throw makeHttpError(400, 'iconUrl 必须为合法的 http:// 或 https:// 地址');
    }
    return raw;
  }
  throw makeHttpError(
    400,
    'iconUrl 必须以 /i/、/avatars/、/icons/、http:// 或 https:// 开头'
  );
}

function readMcpServerIcons(db) {
  if (!db) return {};
  let raw;
  try {
    const row = db.db
      ?.prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(MCP_SERVER_ICONS_KEY);
    if (row && typeof row.value_json === 'string') {
      raw = JSON.parse(row.value_json);
    }
  } catch {
    raw = undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    if (DANGEROUS_JSON_KEYS.has(k) || !SAFE_MCP_SERVER_ID_RE.test(k)) continue;
    if (typeof v !== 'string' || !v) continue;
    try {
      const normalized = normalizeMcpIconUrl(v, { required: true });
      if (normalized) clean[k] = normalized;
    } catch {
      // ignore invalid legacy entries
    }
  }
  return clean;
}

function writeMcpServerIcons(db, iconMap) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库未初始化，无法保存服务图标');
  }
  db.db
    .prepare(
      `INSERT INTO settings (key, value_json) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
    )
    .run(MCP_SERVER_ICONS_KEY, JSON.stringify(iconMap || {}));
}

function normalizeCustomMcpName(raw) {
  if (typeof raw !== 'string') {
    throw makeHttpError(400, 'name 必填且必须为 1~64 个字符');
  }
  const val = raw.trim();
  if (!val || val.length > 64 || /[\x00-\x1f\x7f]/.test(val)) {
    throw makeHttpError(400, 'name 必填且必须为 1~64 个字符，不能包含控制字符');
  }
  return val;
}

function normalizeCustomMcpDescription(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw makeHttpError(400, 'description 必须为字符串');
  }
  const val = raw.trim();
  if (val.length > 300) {
    throw makeHttpError(400, 'description 长度不能超过 300 个字符');
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(val)) {
    throw makeHttpError(400, 'description 不能包含控制字符');
  }
  return val;
}

function normalizeCustomMcpEndpoint(raw) {
  if (typeof raw !== 'string') {
    throw makeHttpError(400, 'endpoint 必填且必须为合法的 http:// 或 https:// URL');
  }
  const val = raw.trim();
  if (!val || val.length > 512 || /[\x00-\x1f\x7f\s]/.test(val)) {
    throw makeHttpError(400, 'endpoint 必须为合法的 http:// 或 https:// URL（不超过 512 字符）');
  }
  let parsed;
  try {
    parsed = new URL(val);
  } catch {
    throw makeHttpError(400, 'endpoint 不是合法的 URL');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw makeHttpError(400, 'endpoint 必须为 http:// 或 https:// 协议且包含有效主机名');
  }
  return val;
}

function normalizeCustomMcpAuthHeaderName(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return 'Authorization';
  }
  if (typeof raw !== 'string') {
    throw makeHttpError(400, 'authHeaderName 必须为字符串');
  }
  const val = raw.trim();
  if (!SAFE_MCP_AUTH_HEADER_RE.test(val)) {
    throw makeHttpError(400, 'authHeaderName 仅允许 1~64 位字母、数字和连字符');
  }
  return val;
}

function normalizeCustomMcpAuthToken(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw makeHttpError(400, 'authToken 必须为字符串');
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    throw makeHttpError(400, 'authToken 不能包含控制字符');
  }
  const val = raw.trim();
  if (val.length > 512) {
    throw makeHttpError(400, 'authToken 长度不能超过 512 个字符');
  }
  return val;
}

function normalizeCustomMcpToolsSummary(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  let parts;
  if (Array.isArray(raw)) {
    parts = raw;
  } else if (typeof raw === 'string') {
    parts = raw.split(/[,，\n]+/);
  } else {
    throw makeHttpError(400, 'toolsSummary 必须为字符串数组或逗号分隔字符串');
  }
  const seen = new Set();
  const out = [];
  for (const item of parts) {
    const text = String(item ?? '')
      .replace(/[\x00-\x1f\x7f]+/g, '')
      .trim()
      .slice(0, 64);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= 12) break;
  }
  return out;
}

function formatCustomMcpStatusLabel(endpoint) {
  try {
    const u = new URL(endpoint);
    const pathPart = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
    const compact = `${u.host}${pathPart}`;
    if (compact) {
      return compact.length > 48 ? `${compact.slice(0, 45)}...` : compact;
    }
  } catch {
    // fallback
  }
  return '已配置 · HTTP';
}

function customMcpAuthTokenVaultKey(serverId) {
  return `mcp_custom/${String(serverId || '').trim()}/auth_token`;
}

function storeCustomMcpAuthTokenInVault(vault, { id, name = '', endpoint = '' }, plaintext) {
  const clean = typeof plaintext === 'string' ? plaintext.trim() : '';
  if (!clean) {
    return { authToken: '', authTokenRef: '' };
  }
  if (vault && typeof vault.storeSystemSecret === 'function') {
    const ref = vault.storeSystemSecret(customMcpAuthTokenVaultKey(id), clean, {
      label: `Custom MCP (${name || id}) Auth Token`,
      category: 'token',
      description: '自定义 MCP 服务认证令牌',
      targetHost: endpoint,
      source: 'system_config',
    });
    return { authToken: '', authTokenRef: ref };
  }
  return { authToken: clean, authTokenRef: '' };
}

function readCustomMcpServers(db, vault = null) {
  if (!db) return [];
  let raw;
  try {
    const row = db.db
      ?.prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(MCP_CUSTOM_SERVERS_KEY);
    if (row && typeof row.value_json === 'string') {
      raw = JSON.parse(row.value_json);
    }
  } catch {
    raw = undefined;
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  let migratedToVault = false;
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = String(item.id || '').trim();
    if (!id || !SAFE_MCP_SERVER_ID_RE.test(id) || DANGEROUS_JSON_KEYS.has(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const headerCandidate = String(item.authHeaderName || '').trim();
    const allowedRoles = Array.isArray(item.allowedRoles)
      ? [
          ...new Set(
            item.allowedRoles
              .map((r) => String(r ?? '').trim())
              .filter((r) => r === '*' || SAFE_MCP_ROLE_ID_RE.test(r))
          ),
        ]
      : ['*'];
    const name = String(item.name || id).trim().slice(0, 64);
    const endpoint = String(item.endpoint || '').trim().slice(0, 512);
    let authToken = typeof item.authToken === 'string' ? item.authToken.slice(0, 512) : '';
    let authTokenRef = typeof item.authTokenRef === 'string' ? item.authTokenRef.trim().slice(0, 200) : '';

    if (authToken && vault && typeof vault.storeSystemSecret === 'function') {
      if (typeof vault.isVaultRef === 'function' && vault.isVaultRef(authToken)) {
        authTokenRef = authToken;
        authToken = '';
        migratedToVault = true;
      } else {
        try {
          const stored = storeCustomMcpAuthTokenInVault(vault, { id, name, endpoint }, authToken);
          authToken = stored.authToken;
          authTokenRef = stored.authTokenRef;
          migratedToVault = true;
        } catch {
          // Keep existing value if vault write fails unexpectedly
        }
      }
    }

    out.push({
      id,
      name,
      description: String(item.description || '').trim().slice(0, 300),
      endpoint,
      authHeaderName: SAFE_MCP_AUTH_HEADER_RE.test(headerCandidate)
        ? headerCandidate
        : 'Authorization',
      authToken,
      authTokenRef,
      allowedRoles: allowedRoles.includes('*') ? ['*'] : allowedRoles,
      toolsSummary: Array.isArray(item.toolsSummary)
        ? item.toolsSummary
            .map((t) => String(t ?? '').trim())
            .filter(Boolean)
            .slice(0, 12)
        : [],
      iconUrl: typeof item.iconUrl === 'string' ? item.iconUrl.trim().slice(0, 512) : '',
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
    });
  }
  if (migratedToVault) {
    try {
      writeCustomMcpServers(db, out);
    } catch {
      // Non-fatal; will retry on next read
    }
  }
  return out;
}

function writeCustomMcpServers(db, servers) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库未初始化，无法保存自定义 MCP 服务');
  }
  db.db
    .prepare(
      `INSERT INTO settings (key, value_json) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
    )
    .run(MCP_CUSTOM_SERVERS_KEY, JSON.stringify(Array.isArray(servers) ? servers : []));
}

function toPublicCustomMcpServer(server, iconMap = {}, vault = null) {
  const id = String(server?.id || '').trim();
  const endpoint = String(server?.endpoint || '').trim();
  const rawToken = typeof server?.authToken === 'string' ? server.authToken.trim() : '';
  const authTokenRef = typeof server?.authTokenRef === 'string' ? server.authTokenRef.trim() : '';
  const iconUrl = String((iconMap && iconMap[id]) || server?.iconUrl || '');
  let authTokenMask = '';
  if (rawToken) {
    authTokenMask = maskSecret(rawToken);
  } else if (authTokenRef) {
    const meta = vault && typeof vault.getSecretMeta === 'function' ? vault.getSecretMeta(authTokenRef) : null;
    authTokenMask = meta?.maskedPreview || '••••••';
  }
  return {
    id,
    name: String(server?.name || id).trim(),
    description: String(server?.description || '').trim(),
    source: '自定义 MCP',
    isCustom: true,
    status: 'online',
    statusLabel: formatCustomMcpStatusLabel(endpoint),
    editableRoles: true,
    endpoint,
    authHeaderName: String(server?.authHeaderName || 'Authorization').trim() || 'Authorization',
    hasAuthToken: Boolean(rawToken || authTokenRef),
    authTokenMask,
    allowedRoles: Array.isArray(server?.allowedRoles) ? [...server.allowedRoles] : ['*'],
    toolsSummary: Array.isArray(server?.toolsSummary) ? [...server.toolsSummary] : [],
    iconUrl,
    policyNote: '自定义 HTTP MCP 服务，受本站角色白名单管理',
    createdAt: server?.createdAt || '',
    updatedAt: server?.updatedAt || '',
  };
}

function finalizeInstalledMcpServers(db, baseServers, vault = null) {
  const iconMap = readMcpServerIcons(db);
  const customCards = readCustomMcpServers(db, vault).map((s) => toPublicCustomMcpServer(s, iconMap, vault));

  const merged = [];
  let inserted = false;
  for (const item of baseServers) {
    merged.push(item);
    if (item && item.id === 'homenet') {
      merged.push(...customCards);
      inserted = true;
    }
  }
  if (!inserted) {
    merged.push(...customCards);
  }

  return merged.map((item) => ({
    ...item,
    iconUrl: String(iconMap[item.id] || item.iconUrl || ''),
  }));
}

async function isBuiltinOrRemoteMcpServer(serverId, ctx) {
  if (BUILTIN_OR_REMOTE_MCP_IDS.has(serverId)) return true;
  if (serverId.startsWith('custom-')) return false;
  try {
    const installed = await listInstalledMcpServers(ctx);
    return installed.some((item) => item.id === serverId && !item.isCustom);
  } catch {
    return false;
  }
}

function normalizeAllowedRolesInput(raw) {
  if (!Array.isArray(raw)) {
    throw makeHttpError(400, 'allowedRoles 必须为角色 ID 数组');
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const role = String(item ?? '').trim();
    if (!role) {
      throw makeHttpError(400, 'allowedRoles 中不能包含空角色 ID');
    }
    if (role !== '*' && !SAFE_MCP_ROLE_ID_RE.test(role)) {
      throw makeHttpError(400, `非法角色 ID: ${role.slice(0, 40)}`);
    }
    if (!seen.has(role)) {
      seen.add(role);
      out.push(role);
    }
  }
  return out.includes('*') ? ['*'] : out;
}

function readHomenetAllowedRoles(db) {
  if (!db) return ['*'];
  let raw;
  try {
    const row = db.db
      ?.prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(MCP_HOMENET_ALLOWED_ROLES_KEY);
    if (row && typeof row.value_json === 'string') {
      raw = JSON.parse(row.value_json);
    }
  } catch {
    raw = undefined;
  }
  if (raw === undefined) {
    try {
      raw = db.getSettings?.()?.[MCP_HOMENET_ALLOWED_ROLES_KEY];
    } catch {
      raw = undefined;
    }
  }
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = undefined;
    }
  }
  if (!Array.isArray(raw)) {
    return ['*'];
  }
  const seen = new Set();
  const clean = [];
  for (const item of raw) {
    const role = String(item ?? '').trim();
    if (!role) continue;
    if (role !== '*' && !SAFE_MCP_ROLE_ID_RE.test(role)) continue;
    if (!seen.has(role)) {
      seen.add(role);
      clean.push(role);
    }
  }
  return clean.includes('*') ? ['*'] : clean;
}

export function isRoleAllowedForHomenetMcp(db, roleId) {
  const allowed = readHomenetAllowedRoles(db);
  if (!Array.isArray(allowed) || allowed.length === 0) {
    return false;
  }
  const cleanRole = String(roleId ?? '').trim();
  return allowed.includes('*') || (Boolean(cleanRole) && allowed.includes(cleanRole));
}

function writeHomenetAllowedRoles(db, roles) {
  if (!db?.db) {
    throw makeHttpError(500, '数据库未初始化，无法保存角色授权');
  }
  db.db
    .prepare(
      `INSERT INTO settings (key, value_json) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
    )
    .run(MCP_HOMENET_ALLOWED_ROLES_KEY, JSON.stringify(roles));
}

function buildBuiltinHomenetMcpServer(db) {
  return {
    id: 'homenet',
    name: 'Kuro Hub 内置工具',
    description: '管理家庭网络节点、反代规则、PVE 虚拟机、随手记与往来账等全站工具',
    source: 'Kuro Hub 内置',
    status: 'online',
    statusLabel: `运行中 · ${MCP_TOOLS.length} 项工具`,
    editableRoles: true,
    allowedRoles: readHomenetAllowedRoles(db),
    toolsSummary: ['家庭网络', 'PVE', '反代', '随手记', '往来账'],
    policyNote: '受当前角色与本站权限控制',
  };
}

function resolveDshMcpConnection(ctx) {
  const settings = ctx?.db?.getSettings?.() || {};
  const eff =
    typeof ctx?.dsh?.getEffectiveConfig === 'function' ? ctx.dsh.getEffectiveConfig() : null;
  const dbDshMap =
    typeof ctx?.dsh?._readDbConfigMap === 'function' ? ctx.dsh._readDbConfigMap() : {};

  const explicitUrl = String(
    dbDshMap.dsh_url || settings.dsh_url || ctx?.config?.dsh?.url || ''
  ).trim();
  const dshUrl = explicitUrl || String(eff?.url || '').trim();
  const dshToken = String(
    eff?.apiToken || settings.dsh_api_token || ctx?.config?.dsh?.apiToken || ''
  ).trim();
  const demoMode = Boolean(ctx?.config?.demoMode);
  return { dshUrl, dshToken, demoMode };
}

function requestDshMcpControlPlane({ hostname, method = 'GET', apiPath, token, body = undefined, timeoutMs = 2500 }) {
  const targetUrl = new URL(apiPath.startsWith('/') ? apiPath : `/${apiPath}`, `http://${hostname}:${DSH_MCP_CONTROL_PORT}`);
  const upperMethod = String(method || 'GET').toUpperCase();
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
    Connection: 'close',
  };

  let payload = null;
  if (body !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json; charset=utf-8';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const req = http.request(
      targetUrl,
      {
        method: upperMethod,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;
        const maxBytes = 512 * 1024;

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > maxBytes) {
            req.destroy(new Error('12 号机 MCP 控制面响应过大'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          let data = null;
          if (rawText.trim()) {
            try {
              data = JSON.parse(rawText);
            } catch {
              data = null;
            }
          }
          finish(null, {
            statusCode: Number(res.statusCode || 0),
            data,
            rawText,
          });
        });
        res.on('error', (err) => finish(err));
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`连接 12 号机 MCP 控制面超时（${timeoutMs}ms）`));
    });
    req.on('error', (err) => finish(err));

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

function normalizeRemoteMcpServer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (!id) return null;
  const allowedRaw = raw.allowedRoles ?? raw.allowed_roles;
  const parsedAllowedRoles = Array.isArray(allowedRaw)
    ? [...new Set(allowedRaw.map((r) => String(r ?? '').trim()).filter(Boolean))]
    : [];
  const allowedRoles = parsedAllowedRoles.includes('*') ? ['*'] : parsedAllowedRoles;
  const toolsRaw = raw.toolsSummary ?? raw.tools_summary;
  const toolsSummary = Array.isArray(toolsRaw)
    ? toolsRaw.map((t) => String(t ?? '').trim()).filter(Boolean)
    : [];
  const status = String(raw.status || 'online').trim() || 'online';
  const defaultNameMap = {
    fnos: '飞牛 NAS（fnOS）',
    gitlab: 'GitLab 代码托管',
    github: 'GitHub 代码托管',
    'home-assets': '家庭资产库',
    'connected-services': '已连接服务',
  };
  const editableRoles =
    typeof raw.editableRoles === 'boolean'
      ? raw.editableRoles
      : typeof raw.editable_roles === 'boolean'
        ? raw.editable_roles
        : ['fnos', 'gitlab', 'github'].includes(id);

  return {
    ...raw,
    id,
    name: String(raw.name || defaultNameMap[id] || id).trim(),
    description: String(raw.description || '').trim(),
    source: String(raw.source || '12 号机 DSH').trim(),
    status,
    statusLabel: String(raw.statusLabel ?? raw.status_label ?? (status === 'online' ? '运行中' : '离线')).trim(),
    editableRoles,
    allowedRoles,
    toolsSummary,
    policyNote: String(raw.policyNote ?? raw.policy_note ?? '').trim(),
  };
}

export async function listInstalledMcpServers(ctx) {
  const homenetServer = buildBuiltinHomenetMcpServer(ctx?.db);
  const { dshUrl, dshToken, demoMode } = resolveDshMcpConnection(ctx);

  if (demoMode) {
    const demoFnos = {
      id: 'fnos',
      name: '飞牛 NAS（fnOS）',
      description: '查询和管理飞牛 NAS 文件目录、系统状态、存储卷与媒体库服务（Demo 模拟）',
      source: '12 号机 DSH（Demo）',
      status: 'online',
      statusLabel: '运行中 · Demo 模拟',
      editableRoles: true,
      allowedRoles: [...STANDARD_DSH_ROLES],
      toolsSummary: ['系统状态', '存储卷', '文件检索', '应用服务'],
      policyNote: 'Demo 模式模拟数据；连接 12 号机后将实时同步 fnOS 角色白名单',
    };
    return finalizeInstalledMcpServers(ctx?.db, [demoFnos, homenetServer], ctx?.vault);
  }

  if (!dshUrl || !dshToken) {
    return finalizeInstalledMcpServers(
      ctx?.db,
      [
        homenetServer,
        {
          id: 'dsh-remote-mcp',
          name: '12 号机外部 MCP 服务',
          description: '尚未配置 12 号机 DSH 地址或 API Token，配置后将自动发现 fnOS 飞牛 NAS 等 12 号机 MCP 服务',
          source: '12 号机 DSH',
          status: 'offline',
          statusLabel: '未配置',
          editableRoles: false,
          allowedRoles: [],
          toolsSummary: ['fnos', 'home-assets', 'connected-services'],
          policyNote: '请先在 AI 群聊 / DSH 设置中配置 12 号机连接信息',
        },
      ],
      ctx?.vault
    );
  }

  let hostname = '';
  try {
    hostname = new URL(dshUrl).hostname;
  } catch {
    return finalizeInstalledMcpServers(
      ctx?.db,
      [
        homenetServer,
        {
          id: 'dsh-remote-mcp',
          name: '12 号机外部 MCP 服务',
          description: '12 号机 DSH 地址格式无效，无法查询远程 MCP 服务清单',
          source: '12 号机 DSH',
          status: 'offline',
          statusLabel: '地址无效',
          editableRoles: false,
          allowedRoles: [],
          toolsSummary: ['fnos', 'home-assets', 'connected-services'],
          policyNote: `当前配置地址：${dshUrl}`,
        },
      ],
      ctx?.vault
    );
  }

  try {
    const resp = await requestDshMcpControlPlane({
      hostname,
      method: 'GET',
      apiPath: '/v1/mcp/servers',
      token: dshToken,
      timeoutMs: 2500,
    });

    if (resp.statusCode >= 200 && resp.statusCode < 300 && resp.data) {
      const rawList = Array.isArray(resp.data)
        ? resp.data
        : Array.isArray(resp.data.servers)
          ? resp.data.servers
          : Array.isArray(resp.data.mcpServers)
            ? resp.data.mcpServers
            : Array.isArray(resp.data.items)
              ? resp.data.items
              : null;

      if (rawList) {
        const remoteServers = rawList
          .map((item) => normalizeRemoteMcpServer(item))
          .filter((item) => item && item.id !== 'homenet')
          .map((item, index) => ({ item, index }))
          .sort((a, b) => {
            const pa = REMOTE_MCP_SERVER_PRIORITY.has(a.item.id)
              ? REMOTE_MCP_SERVER_PRIORITY.get(a.item.id)
              : 10;
            const pb = REMOTE_MCP_SERVER_PRIORITY.has(b.item.id)
              ? REMOTE_MCP_SERVER_PRIORITY.get(b.item.id)
              : 10;
            return pa !== pb ? pa - pb : a.index - b.index;
          })
          .map((entry) => entry.item);

        return finalizeInstalledMcpServers(ctx?.db, [...remoteServers, homenetServer], ctx?.vault);
      }
    }

    const detail =
      resp.data?.error ||
      resp.data?.message ||
      (resp.statusCode ? `HTTP ${resp.statusCode}` : '响应格式无效');
    return finalizeInstalledMcpServers(
      ctx?.db,
      [
        homenetServer,
        {
          id: 'dsh-remote-mcp',
          name: '12 号机外部 MCP 服务',
          description: '暂时无法从 12 号机 MCP 控制面（端口 4429）获取 fnOS 等服务清单',
          source: `12 号机 (${hostname}:${DSH_MCP_CONTROL_PORT})`,
          status: 'offline',
          statusLabel: '暂不可达',
          editableRoles: false,
          allowedRoles: [],
          toolsSummary: ['fnos', 'home-assets', 'connected-services'],
          policyNote: `同步失败：${String(detail).slice(0, 120)}`,
        },
      ],
      ctx?.vault
    );
  } catch (err) {
    return finalizeInstalledMcpServers(
      ctx?.db,
      [
        homenetServer,
        {
          id: 'dsh-remote-mcp',
          name: '12 号机外部 MCP 服务',
          description: '暂时无法连接 12 号机 MCP 控制面（端口 4429），已降级仅显示本站内置 MCP 服务',
          source: `12 号机 (${hostname}:${DSH_MCP_CONTROL_PORT})`,
          status: 'offline',
          statusLabel: '暂不可达',
          editableRoles: false,
          allowedRoles: [],
          toolsSummary: ['fnos', 'home-assets', 'connected-services'],
          policyNote: `连接异常：${String(err?.message || '未知错误').slice(0, 120)}`,
        },
      ],
      ctx?.vault
    );
  }
}

// =============================================================================
// Connection Guides Builder & Admin Panel Routes (/api/mcp-admin/*)
// =============================================================================

export function buildMcpConnectionGuides(baseUrl) {
  const cleanBase = String(baseUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
  const mcpUrl = `${cleanBase}/api/mcp`;
  const bridgeUrl = `${cleanBase}/api/mcp/bridge.mjs`;
  const standardConfigJson = JSON.stringify(
    {
      mcpServers: {
        homenet: {
          type: 'http',
          url: mcpUrl,
          headers: { Authorization: 'Bearer <YOUR_MCP_TOKEN>' },
        },
      },
    },
    null,
    2
  );

  return {
    mcpEndpoint: mcpUrl,
    bridgeScriptUrl: bridgeUrl,
    transport: 'streamable-http',
    authHeader: 'Authorization: Bearer <YOUR_MCP_TOKEN>',
    standardConfigJson,
    guides: [
      {
        id: 'universal-http',
        title: '通用标准 MCP（Streamable HTTP）',
        format: 'json',
        snippet: standardConfigJson,
        notes: '适用于所有支持标准 Streamable HTTP 的 MCP 客户端，无需区分客户端类型。',
      },
    ],
  };
}

export async function handleMcpAdminRoutes(ctx) {
  const { req, res, pathname, config, db, user } = ctx;
  if (pathname !== '/api/mcp-admin' && !pathname.startsWith('/api/mcp-admin/')) {
    return false;
  }
  if (!user) {
    return sendError(res, 401, 'Authentication required');
  }
  if (user.role !== 'admin') {
    return sendError(res, 403, '需要管理员权限');
  }

  if (ctx.pluginHostReady && typeof ctx.pluginHostReady.then === 'function') {
    await ctx.pluginHostReady;
  }

  ensureMcpSchema(db);
  const method = String(req.method || 'GET').toUpperCase();

  // GET /api/mcp-admin/overview
  if (method === 'GET' && pathname === '/api/mcp-admin/overview') {
    const baseUrl = resolveBaseUrl(req, config, db.getSettings());
    const tokens = listMcpTokens(db);
    const recentCalls = listRecentMcpCalls(db, 100);
    const mcpServers = await listInstalledMcpServers(ctx);
    const statsRow = db.db
      .prepare(`
        SELECT
          COUNT(*) AS total_calls,
          SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok_calls,
          SUM(CASE WHEN status = 'denied' THEN 1 ELSE 0 END) AS denied_calls,
          SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS error_calls
        FROM agent_mcp_call_logs
      `)
      .get();

    return sendJson(res, 200, {
      ok: true,
      scopesAvailable: MCP_SCOPES,
      tokens,
      toolsCatalog: getMcpToolsCatalog(),
      recentCalls,
      mcpServers,
      stats: {
        tokensTotal: tokens.length,
        tokensEnabled: tokens.filter((t) => t.enabled).length,
        toolsTotal: MCP_TOOLS.length,
        recentLoggedCalls: Number(statsRow?.total_calls || 0),
        okCalls: Number(statsRow?.ok_calls || 0),
        deniedCalls: Number(statsRow?.denied_calls || 0),
        errorCalls: Number(statsRow?.error_calls || 0),
      },
      connectionGuides: buildMcpConnectionGuides(baseUrl),
    });
  }

  // GET / PUT /api/mcp-admin/role-policy
  if (pathname === '/api/mcp-admin/role-policy') {
    const computeBuiltinToolCounts = () => {
      const counts = {};
      for (const tool of MCP_TOOLS) {
        const sc = String(tool?.scope || '').trim().toLowerCase();
        if (sc) counts[sc] = (counts[sc] || 0) + 1;
      }
      return counts;
    };

    const getDynamicPlugins = () =>
      typeof ctx.pluginHost?.mcpHub?.getPluginPolicies === 'function'
        ? ctx.pluginHost.mcpHub.getPluginPolicies()
        : [];

    const buildRolePolicyPayload = (policy, installedServers) =>
      getRoleMcpPolicyView(db, {
        installedServers,
        builtinToolCounts: computeBuiltinToolCounts(),
        dynamicPlugins: getDynamicPlugins(),
        policy,
      });

    if (method === 'GET') {
      let installedServers = [];
      try {
        installedServers = await listInstalledMcpServers(ctx);
      } catch {
        installedServers = [];
      }
      const policy = loadRoleMcpPolicy(db);
      return sendJson(res, 200, buildRolePolicyPayload(policy, installedServers));
    }

    if (method === 'PUT') {
      const body = await readJsonBody(req);
      let installedServers = [];
      try {
        installedServers = await listInstalledMcpServers(ctx);
      } catch {
        installedServers = [];
      }

      if (body.reset === true) {
        const policy = saveRoleMcpPolicy(db, getDefaultRoleMcpPolicy());
        db.addAudit({
          actor: user.username,
          module: 'mcp',
          action: 'reset_role_mcp_policy',
          target: 'role_mcp_policy',
          detail: 'Reset role MCP least-privilege policy to defaults',
          status: 'ok',
        });
        return sendJson(res, 200, buildRolePolicyPayload(policy, installedServers));
      }

      if (!body.policy || typeof body.policy !== 'object' || Array.isArray(body.policy)) {
        return sendError(res, 400, 'policy 必须为角色策略对象（或传入 reset: true 恢复默认）');
      }

      const existingPolicy = loadRoleMcpPolicy(db);
      const allowedExternalMcps = collectAllowedExternalMcpIds(
        installedServers,
        existingPolicy,
        getDynamicPlugins()
      );
      const policy = saveRoleMcpPolicy(db, body.policy, {
        allowedExternalMcps,
        preferPluginFields: body.policyFormat === 'pluginized',
      });
      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'update_role_mcp_policy',
        target: 'role_mcp_policy',
        detail: `Updated role MCP policy for ${Object.keys(policy).length} roles`,
        status: 'ok',
      });
      return sendJson(res, 200, buildRolePolicyPayload(policy, installedServers));
    }

    return sendError(res, 405, 'Method not allowed');
  }

  // GET / POST /api/mcp-admin/servers
  if (pathname === '/api/mcp-admin/servers') {
    if (method === 'GET') {
      const mcpServers = await listInstalledMcpServers(ctx);
      return sendJson(res, 200, {
        ok: true,
        mcpServers,
      });
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const name = normalizeCustomMcpName(body.name);
      const endpoint = normalizeCustomMcpEndpoint(body.endpoint);
      const description = normalizeCustomMcpDescription(body.description);
      const rawRoles = body.allowedRoles !== undefined ? body.allowedRoles : body.allowed_roles;
      const allowedRoles = rawRoles !== undefined ? normalizeAllowedRolesInput(rawRoles) : ['*'];
      const rawTools = body.toolsSummary !== undefined ? body.toolsSummary : body.tools_summary;
      const toolsSummary = normalizeCustomMcpToolsSummary(rawTools);
      const iconUrl =
        body.iconUrl !== undefined ? normalizeMcpIconUrl(body.iconUrl, { required: true }) : '';
      const authHeaderName = normalizeCustomMcpAuthHeaderName(body.authHeaderName);
      const authTokenInput = normalizeCustomMcpAuthToken(body.authToken);

      const existing = readCustomMcpServers(db, ctx.vault);
      const existingIds = new Set(existing.map((item) => item.id));
      let id = `custom-${crypto.randomBytes(4).toString('hex')}`;
      while (existingIds.has(id)) {
        id = `custom-${crypto.randomBytes(4).toString('hex')}`;
      }

      const { authToken, authTokenRef } = storeCustomMcpAuthTokenInVault(
        ctx.vault,
        { id, name, endpoint },
        authTokenInput
      );

      const ts = nowIso();
      const record = {
        id,
        name,
        description,
        endpoint,
        authHeaderName,
        authToken,
        authTokenRef,
        allowedRoles,
        toolsSummary,
        iconUrl,
        createdAt: ts,
        updatedAt: ts,
      };
      existing.push(record);
      writeCustomMcpServers(db, existing);

      if (iconUrl) {
        const iconMap = readMcpServerIcons(db);
        iconMap[id] = iconUrl;
        writeMcpServerIcons(db, iconMap);
      }

      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'create_mcp_server',
        target: `${record.name} (${record.id})`,
        detail: `endpoint=${record.endpoint}, authHeader=${record.authHeaderName}, hasAuthToken=${Boolean(record.authToken || record.authTokenRef)}, allowedRoles=[${record.allowedRoles.join(',')}]`,
        status: 'ok',
      });

      const mcpServers = await listInstalledMcpServers(ctx);
      const iconMap = readMcpServerIcons(db);
      const server =
        mcpServers.find((item) => item.id === record.id) ||
        toPublicCustomMcpServer(record, iconMap, ctx.vault);
      return sendJson(res, 201, {
        ok: true,
        server,
        mcpServers,
      });
    }

    return sendError(res, 405, 'Method not allowed');
  }

  // PUT /api/mcp-admin/servers/:id/icon
  const serverIconMatch = pathname.match(/^\/api\/mcp-admin\/servers\/([^/]+)\/icon$/);
  if (serverIconMatch) {
    if (method !== 'PUT') {
      return sendError(res, 405, 'Method not allowed');
    }
    const serverId = normalizeMcpServerId(safeDecodeURIComponent(serverIconMatch[1]));
    const body = await readJsonBody(req);
    const iconUrl = normalizeMcpIconUrl(body.iconUrl, { required: true });

    const iconMap = readMcpServerIcons(db);
    if (iconUrl) {
      iconMap[serverId] = iconUrl;
    } else {
      delete iconMap[serverId];
    }
    writeMcpServerIcons(db, iconMap);

    const customServers = readCustomMcpServers(db, ctx.vault);
    const customIdx = customServers.findIndex((item) => item.id === serverId);
    if (customIdx >= 0) {
      customServers[customIdx] = {
        ...customServers[customIdx],
        iconUrl,
        updatedAt: nowIso(),
      };
      writeCustomMcpServers(db, customServers);
    }

    db.addAudit({
      actor: user.username,
      module: 'mcp',
      action: 'update_mcp_server_icon',
      target: serverId,
      detail: iconUrl ? `iconUrl=${iconUrl}` : 'iconUrl=(default)',
      status: 'ok',
    });

    const mcpServers = await listInstalledMcpServers(ctx);
    return sendJson(res, 200, {
      ok: true,
      serverId,
      iconUrl,
      mcpServers,
    });
  }

  // PUT /api/mcp-admin/servers/:id/roles
  const serverRolesMatch = pathname.match(/^\/api\/mcp-admin\/servers\/([^/]+)\/roles$/);
  if (serverRolesMatch) {
    if (method !== 'PUT') {
      return sendError(res, 405, 'Method not allowed');
    }
    const serverId = safeDecodeURIComponent(serverRolesMatch[1]).trim();
    const body = await readJsonBody(req);
    const rawRoles = body.allowedRoles !== undefined ? body.allowedRoles : body.allowed_roles;
    const cleanRoles = normalizeAllowedRolesInput(rawRoles);

    if (serverId === 'homenet') {
      writeHomenetAllowedRoles(db, cleanRoles);
      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'update_mcp_server_roles',
        target: 'homenet',
        detail: `allowedRoles=[${cleanRoles.join(',')}]`,
        status: 'ok',
      });
      const mcpServers = await listInstalledMcpServers(ctx);
      const server =
        mcpServers.find((item) => item.id === 'homenet') || buildBuiltinHomenetMcpServer(db);
      return sendJson(res, 200, {
        ok: true,
        server,
        mcpServers,
      });
    }

    if (
      serverId === 'fnos' ||
      serverId === 'gitlab' ||
      serverId === 'github' ||
      serverId === 'gmail'
    ) {
      let allowed_roles;
      if (cleanRoles.includes('*')) {
        if (serverId === 'gitlab' || serverId === 'github' || serverId === 'gmail') {
          allowed_roles = ['*'];
        } else {
          let expandedRoles = [];
          if (typeof ctx.dsh?.fetchRoles === 'function') {
            try {
              const liveRoles = await ctx.dsh.fetchRoles({ includeRemote: true });
              if (Array.isArray(liveRoles)) {
                expandedRoles = [
                  ...new Set(
                    liveRoles
                      .map((r) => String(r?.id ?? '').trim())
                      .filter((r) => r && SAFE_MCP_ROLE_ID_RE.test(r))
                  ),
                ];
              }
            } catch {
              expandedRoles = [];
            }
          }
          allowed_roles = expandedRoles.length > 0 ? expandedRoles : [...STANDARD_DSH_ROLES];
        }
      } else {
        allowed_roles = cleanRoles;
      }
      const label =
        serverId === 'fnos'
          ? 'fnOS'
          : serverId === 'gitlab'
            ? 'GitLab'
            : serverId === 'github'
              ? 'GitHub'
              : 'Gmail';
      const { dshUrl, dshToken } = resolveDshMcpConnection(ctx);
      if (!dshUrl || !dshToken) {
        return sendError(res, 400, `尚未配置 12 号机 DSH 地址或 API Token，无法更新 ${label} 角色授权`);
      }
      let hostname = '';
      try {
        hostname = new URL(dshUrl).hostname;
      } catch {
        return sendError(res, 400, `12 号机 DSH 地址格式无效，无法更新 ${label} 角色授权`);
      }

      let resp;
      try {
        resp = await requestDshMcpControlPlane({
          hostname,
          method: 'PUT',
          apiPath: `/v1/mcp/${serverId}/roles`,
          token: dshToken,
          body: { allowed_roles },
          timeoutMs: 4000,
        });
      } catch (err) {
        return sendError(
          res,
          502,
          `连接 12 号机 MCP 控制面失败，无法同步 ${label} 角色授权：${err?.message || '网络异常'}`
        );
      }

      if (resp.statusCode < 200 || resp.statusCode >= 300) {
        const detail =
          resp.data?.error ||
          resp.data?.message ||
          resp.rawText?.slice(0, 160) ||
          `HTTP ${resp.statusCode}`;
        return sendError(
          res,
          502,
          `12 号机更新 ${label} 角色授权失败（HTTP ${resp.statusCode}）：${detail}`
        );
      }

      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'update_mcp_server_roles',
        target: serverId,
        detail: `allowed_roles=[${allowed_roles.join(',')}]`,
        status: 'ok',
      });

      const mcpServers = await listInstalledMcpServers(ctx);
      const server =
        mcpServers.find((item) => item.id === serverId) ||
        normalizeRemoteMcpServer(resp.data?.server || { id: serverId, allowed_roles });
      return sendJson(res, 200, {
        ok: true,
        server,
        mcpServers,
      });
    }

    const customServers = readCustomMcpServers(db, ctx.vault);
    const customIdx = customServers.findIndex((item) => item.id === serverId);
    if (customIdx >= 0) {
      customServers[customIdx] = {
        ...customServers[customIdx],
        allowedRoles: cleanRoles,
        updatedAt: nowIso(),
      };
      writeCustomMcpServers(db, customServers);
      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'update_mcp_server_roles',
        target: `${customServers[customIdx].name} (${serverId})`,
        detail: `allowedRoles=[${cleanRoles.join(',')}]`,
        status: 'ok',
      });
      const mcpServers = await listInstalledMcpServers(ctx);
      const iconMap = readMcpServerIcons(db);
      const server =
        mcpServers.find((item) => item.id === serverId) ||
        toPublicCustomMcpServer(customServers[customIdx], iconMap, ctx.vault);
      return sendJson(res, 200, {
        ok: true,
        server,
        mcpServers,
      });
    }

    if (serverId === 'home-assets' || serverId === 'connected-services') {
      return sendError(
        res,
        400,
        `MCP 服务 "${serverId}" 为只读服务，其角色授权由 12 号机策略文件托管，不支持在此修改`
      );
    }

    return sendError(
      res,
      400,
      `MCP 服务 "${serverId}" 不支持修改角色授权（仅支持 homenet、fnos、gitlab、github 与自定义 MCP 服务）`
    );
  }

  // PUT / DELETE /api/mcp-admin/servers/:id
  const serverMatch = pathname.match(/^\/api\/mcp-admin\/servers\/([^/]+)$/);
  if (serverMatch) {
    const serverId = normalizeMcpServerId(safeDecodeURIComponent(serverMatch[1]));

    if (method === 'PUT') {
      const customServers = readCustomMcpServers(db, ctx.vault);
      const idx = customServers.findIndex((item) => item.id === serverId);
      if (idx < 0) {
        if (await isBuiltinOrRemoteMcpServer(serverId, ctx)) {
          return sendError(res, 400, `MCP 服务 "${serverId}" 为内置或 12 号机托管服务，不支持直接编辑`);
        }
        return sendError(res, 404, `自定义 MCP 服务不存在: ${serverId}`);
      }

      const body = await readJsonBody(req);
      const prev = customServers[idx];
      const name = body.name !== undefined ? normalizeCustomMcpName(body.name) : prev.name;
      const endpoint =
        body.endpoint !== undefined ? normalizeCustomMcpEndpoint(body.endpoint) : prev.endpoint;
      const description =
        body.description !== undefined
          ? normalizeCustomMcpDescription(body.description)
          : prev.description;
      const rawRoles = body.allowedRoles !== undefined ? body.allowedRoles : body.allowed_roles;
      const allowedRoles =
        rawRoles !== undefined ? normalizeAllowedRolesInput(rawRoles) : prev.allowedRoles;
      const rawTools = body.toolsSummary !== undefined ? body.toolsSummary : body.tools_summary;
      const toolsSummary =
        rawTools !== undefined ? normalizeCustomMcpToolsSummary(rawTools) : prev.toolsSummary;
      const authHeaderName =
        body.authHeaderName !== undefined
          ? normalizeCustomMcpAuthHeaderName(body.authHeaderName)
          : prev.authHeaderName || 'Authorization';

      let authToken = prev.authToken || '';
      let authTokenRef = prev.authTokenRef || '';
      if (body.clearAuthToken === true) {
        if (authTokenRef && ctx.vault && typeof ctx.vault.deleteSystemSecret === 'function') {
          try {
            ctx.vault.deleteSystemSecret(authTokenRef);
          } catch {
            // ignore vault delete errors
          }
        }
        authToken = '';
        authTokenRef = '';
      } else if (body.authToken !== undefined) {
        const nextToken = normalizeCustomMcpAuthToken(body.authToken);
        if (nextToken) {
          const stored = storeCustomMcpAuthTokenInVault(
            ctx.vault,
            { id: serverId, name, endpoint },
            nextToken
          );
          authToken = stored.authToken;
          authTokenRef = stored.authTokenRef;
        }
      }

      let iconUrl = prev.iconUrl || '';
      const hasIconPatch = body.iconUrl !== undefined;
      if (hasIconPatch) {
        iconUrl = normalizeMcpIconUrl(body.iconUrl, { required: true });
      }

      const updated = {
        ...prev,
        name,
        description,
        endpoint,
        authHeaderName,
        authToken,
        authTokenRef,
        allowedRoles,
        toolsSummary,
        iconUrl,
        updatedAt: nowIso(),
      };
      customServers[idx] = updated;
      writeCustomMcpServers(db, customServers);

      if (hasIconPatch) {
        const iconMap = readMcpServerIcons(db);
        if (iconUrl) {
          iconMap[serverId] = iconUrl;
        } else {
          delete iconMap[serverId];
        }
        writeMcpServerIcons(db, iconMap);
      }

      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'update_mcp_server',
        target: `${updated.name} (${updated.id})`,
        detail: `endpoint=${updated.endpoint}, authHeader=${updated.authHeaderName}, hasAuthToken=${Boolean(updated.authToken || updated.authTokenRef)}, allowedRoles=[${updated.allowedRoles.join(',')}]`,
        status: 'ok',
      });

      const mcpServers = await listInstalledMcpServers(ctx);
      const iconMap = readMcpServerIcons(db);
      const server =
        mcpServers.find((item) => item.id === serverId) ||
        toPublicCustomMcpServer(updated, iconMap, ctx.vault);
      return sendJson(res, 200, {
        ok: true,
        server,
        mcpServers,
      });
    }

    if (method === 'DELETE') {
      const customServers = readCustomMcpServers(db, ctx.vault);
      const idx = customServers.findIndex((item) => item.id === serverId);
      if (idx < 0) {
        if (await isBuiltinOrRemoteMcpServer(serverId, ctx)) {
          return sendError(res, 400, `MCP 服务 "${serverId}" 为内置或 12 号机托管服务，不支持删除`);
        }
        return sendError(res, 404, `自定义 MCP 服务不存在: ${serverId}`);
      }

      const [removed] = customServers.splice(idx, 1);
      writeCustomMcpServers(db, customServers);
      if (removed?.authTokenRef && ctx.vault && typeof ctx.vault.deleteSystemSecret === 'function') {
        try {
          ctx.vault.deleteSystemSecret(removed.authTokenRef);
        } catch {
          // ignore vault delete errors
        }
      }

      const iconMap = readMcpServerIcons(db);
      if (Object.prototype.hasOwnProperty.call(iconMap, serverId)) {
        delete iconMap[serverId];
        writeMcpServerIcons(db, iconMap);
      }

      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'delete_mcp_server',
        target: `${removed.name} (${removed.id})`,
        detail: `Deleted custom MCP server ${removed.endpoint}`,
        status: 'ok',
      });

      const mcpServers = await listInstalledMcpServers(ctx);
      return sendJson(res, 200, {
        ok: true,
        deletedId: serverId,
        mcpServers,
      });
    }

    return sendError(res, 405, 'Method not allowed');
  }

  // POST /api/mcp-admin/tokens
  if (method === 'POST' && pathname === '/api/mcp-admin/tokens') {
    const body = await readJsonBody(req);
    const created = createMcpToken(db, {
      name: body.name,
      scopes: body.scopes || ['read'],
      boundRoleId: body.boundRoleId ?? body.bound_role_id ?? '',
    });
    db.addAudit({
      actor: user.username,
      module: 'mcp',
      action: 'create_mcp_token',
      target: `${created.token.name} (${created.token.id})`,
      detail: `prefix=${created.token.tokenPrefix}, scopes=[${created.token.scopes.join(',')}]`,
      status: 'ok',
    });
    return sendJson(res, 201, {
      ok: true,
      rawToken: created.rawToken,
      token: created.token,
    });
  }

  // PATCH / DELETE /api/mcp-admin/tokens/:id
  const tokenMatch = pathname.match(/^\/api\/mcp-admin\/tokens\/([^/]+)$/);
  if (tokenMatch) {
    const id = safeDecodeURIComponent(tokenMatch[1]).trim();
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const updated = updateMcpToken(db, id, body);
      if (!updated) {
        return sendError(res, 404, `MCP 令牌不存在: ${id}`);
      }
      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'update_mcp_token',
        target: `${updated.name} (${updated.id})`,
        detail: `enabled=${updated.enabled}, scopes=[${updated.scopes.join(',')}]`,
        status: 'ok',
      });
      return sendJson(res, 200, { ok: true, token: updated });
    }

    if (method === 'DELETE') {
      const existing = db.db
        .prepare('SELECT id, name, token_prefix FROM agent_mcp_tokens WHERE id = ?')
        .get(id);
      const deleted = deleteMcpToken(db, id);
      if (!deleted) {
        return sendError(res, 404, `MCP 令牌不存在: ${id}`);
      }
      db.addAudit({
        actor: user.username,
        module: 'mcp',
        action: 'revoke_mcp_token',
        target: `${existing?.name || id} (${id})`,
        detail: `Revoked MCP token ${existing?.token_prefix || ''}`,
        status: 'ok',
      });
      return sendJson(res, 200, { ok: true, deleted: true, id });
    }

    return sendError(res, 405, 'Method not allowed');
  }

  // POST /api/mcp-admin/test-tool
  if (method === 'POST' && pathname === '/api/mcp-admin/test-tool') {
    const body = await readJsonBody(req);
    const toolName = String(body.toolName ?? body.name ?? '').trim();
    if (!toolName) {
      return sendError(res, 400, 'toolName 不能为空');
    }
    const toolArgs =
      body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
        ? body.arguments
        : {};

    const principal = buildAdminSessionPrincipal(ctx.user);
    if (!principal) {
      return sendError(res, 401, '需要管理员权限');
    }
    const outcome = await executeMcpToolCall(ctx, principal, toolName, toolArgs);
    if (outcome.unknownTool) {
      return sendError(res, 404, outcome.error);
    }

    return sendJson(res, 200, {
      ok: !outcome.isError,
      toolName,
      isError: outcome.isError,
      durationMs: outcome.durationMs,
      result: outcome.payload,
    });
  }

  return sendError(res, 404, `MCP admin endpoint not found: ${method} ${pathname}`);
}

export async function handleMcpRoutes(ctx) {
  if (ctx.pathname === '/api/mcp' || ctx.pathname.startsWith('/api/mcp/')) {
    return handleMcpProtocolRoutes(ctx);
  }
  if (ctx.pathname === '/api/mcp-admin' || ctx.pathname.startsWith('/api/mcp-admin/')) {
    return handleMcpAdminRoutes(ctx);
  }
  return false;
}
