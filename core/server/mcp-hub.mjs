/**
 * Kuro Hub Microkernel — Automatic MCP Inheritance Hub
 *
 * Any plugin (built-in `plugins/*`, mounted `extensions/*`, or Web-created custom plugins
 * in SQLite) automatically inherits into McpHub when enabled and is instantaneously
 * revoked when disabled.
 *
 * Supports 3 MCP exposure modes:
 *   1. `in-process`        — JS tools / resources / prompts executed in-process
 *   2. `external-endpoint` — Streamable HTTP / SSE external MCP servers with SQLite tool cache
 *   3. `http-action-bridge`— Zero-code REST-to-MCP bridge compiled from declarative actions[]
 *
 * Enforces 4-way live gating:
 *   pluginEnabled && mcpEnabled && roleAuthorized && toolApprovalMode !== 'disabled'
 */

import { assertSafeOutboundTargetUrl } from '../../server/adapters/dsh.mjs';
import { redactSecrets } from '../../server/lib/secret-redaction.mjs';

export const MCP_MODES = Object.freeze([
  'in-process',
  'external-endpoint',
  'http-action-bridge',
]);
const MCP_MODE_SET = new Set(MCP_MODES);

export const VALID_APPROVAL_MODES = Object.freeze(['auto', 'confirm', 'disabled']);
const APPROVAL_MODE_SET = new Set(VALID_APPROVAL_MODES);

export const VALID_RISK_LEVELS = Object.freeze(['low', 'medium', 'high', 'critical']);
const RISK_LEVEL_SET = new Set(VALID_RISK_LEVELS);

export const DEFAULT_MAX_OUTPUT_CHARS = 16_000;
export const DEFAULT_EXTERNAL_TIMEOUT_MS = 15_000;
export const DEFAULT_CACHE_TTL_SEC = 300;
const MAX_REDIRECT_HOPS = 3;
const MCP_PROTOCOL_VERSION = '2025-03-26';

const initializedCacheDbs = new WeakSet();

function resolveSqlite(db) {
  const sqlite = db?.db ?? db;
  if (!sqlite || typeof sqlite.exec !== 'function' || typeof sqlite.prepare !== 'function') {
    return null;
  }
  return sqlite;
}

function nowIso() {
  return new Date().toISOString();
}

function makeHttpError(statusCode, message, code = '', extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  if (extra && typeof extra === 'object') err.extra = extra;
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

function sanitizeNamespace(raw, fallback = 'plugin') {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return clean || fallback;
}

function sanitizeToolSlug(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

function normalizeRiskLevel(raw) {
  const s = String(raw ?? 'low').trim().toLowerCase();
  return RISK_LEVEL_SET.has(s) ? s : 'low';
}

function normalizeApprovalMode(raw, fallback = 'auto') {
  const s = String(raw ?? '').trim().toLowerCase();
  if (APPROVAL_MODE_SET.has(s)) return s;
  return APPROVAL_MODE_SET.has(fallback) ? fallback : 'auto';
}

function normalizeRoles(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const r = String(item ?? '').trim().toLowerCase();
    if (!r || seen.has(r)) continue;
    seen.add(r);
    out.push(r);
  }
  return out;
}

function normalizeInputSchema(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return {
      type: raw.type || 'object',
      properties: raw.properties && typeof raw.properties === 'object' ? raw.properties : {},
      ...(Array.isArray(raw.required) ? { required: raw.required } : {}),
      ...(raw.additionalProperties !== undefined ? { additionalProperties: raw.additionalProperties } : {}),
    };
  }
  return { type: 'object', properties: {} };
}

function ensureToolsCacheSchema(db) {
  const sqlite = resolveSqlite(db);
  if (!sqlite || initializedCacheDbs.has(sqlite)) return;

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS plugin_mcp_tools_cache (
      plugin_id TEXT PRIMARY KEY,
      tools_json TEXT NOT NULL DEFAULT '[]',
      synced_at TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT ''
    );
  `);
  initializedCacheDbs.add(sqlite);
}

/**
 * Extract nested value using simple dot / bracket paths (e.g. `data.items[0].name`, `$.result.count`).
 */
export function extractJsonPath(data, rawPath) {
  const expr = String(rawPath ?? '').trim();
  if (!expr || expr === '$' || expr === '.') return data;
  const cleaned = expr.replace(/^\$\.?/, '');
  if (!cleaned) return data;

  const tokens = [];
  const re = /([^.[\]]+)|\[(\d+|['"][^'"]+['"])\]/g;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    if (match[1] !== undefined) {
      tokens.push(match[1]);
    } else if (match[2] !== undefined) {
      const inner = match[2];
      if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
        tokens.push(inner.slice(1, -1));
      } else {
        tokens.push(Number(inner));
      }
    }
  }

  let cur = data;
  for (const tok of tokens) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof tok === 'string' && (tok === '__proto__' || tok === 'constructor' || tok === 'prototype')) {
      return undefined;
    }
    cur = cur[tok];
  }
  return cur;
}

function redactAndTruncateText(input, { maxOutputChars = DEFAULT_MAX_OUTPUT_CHARS, secretPlaintext = '' } = {}) {
  let text = typeof input === 'string' ? input : JSON.stringify(input, null, 2);
  if (text === undefined) text = '';

  if (secretPlaintext && typeof secretPlaintext === 'string' && secretPlaintext.length >= 4) {
    if (text.includes(secretPlaintext)) {
      text = text.replaceAll(secretPlaintext, '[REDACTED:VAULT]');
    }
  }

  text = redactSecrets(text);

  const limit = Number.isFinite(Number(maxOutputChars)) && Number(maxOutputChars) > 0
    ? Math.floor(Number(maxOutputChars))
    : DEFAULT_MAX_OUTPUT_CHARS;

  let truncated = false;
  if (text.length > limit) {
    truncated = true;
    const omitted = text.length - limit;
    text = `${text.slice(0, limit)}\n...[truncated ${omitted} chars]`;
  }
  return { text, truncated };
}

function redactDeep(value, secretPlaintext = '') {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    let s = value;
    if (secretPlaintext && secretPlaintext.length >= 4 && s.includes(secretPlaintext)) {
      s = s.replaceAll(secretPlaintext, '[REDACTED:VAULT]');
    }
    return redactSecrets(s);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, secretPlaintext));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactDeep(v, secretPlaintext);
    }
    return out;
  }
  return value;
}

function buildAuthHeaders(connection = {}, secretPlaintext = '') {
  const headers = {};
  if (connection.headers && typeof connection.headers === 'object') {
    for (const [k, v] of Object.entries(connection.headers)) {
      const key = String(k || '').trim();
      if (!key || /[\r\n]/.test(key)) continue;
      let val = String(v ?? '');
      if (secretPlaintext && val.includes('{{secret}}')) {
        val = val.replaceAll('{{secret}}', secretPlaintext);
      }
      headers[key] = val;
    }
  }

  if (secretPlaintext) {
    const authType = String(connection.authType || 'bearer').trim().toLowerCase();
    const customHeader = String(connection.authHeader || '').trim();
    if (authType === 'none' || authType === 'query') {
      // handled elsewhere or disabled
    } else if (authType === 'header' && customHeader) {
      const prefix = connection.authPrefix !== undefined ? String(connection.authPrefix) : '';
      headers[customHeader] = prefix ? `${prefix}${secretPlaintext}` : secretPlaintext;
    } else if (authType === 'api-key' || authType === 'apikey') {
      const headerName = customHeader || 'X-API-Key';
      headers[headerName] = secretPlaintext;
    } else if (authType === 'basic') {
      const encoded = secretPlaintext.includes(':')
        ? Buffer.from(secretPlaintext, 'utf8').toString('base64')
        : secretPlaintext;
      headers[customHeader || 'Authorization'] = `Basic ${encoded}`;
    } else {
      // default: bearer
      const headerName = customHeader || 'Authorization';
      const prefix = connection.authPrefix !== undefined ? String(connection.authPrefix) : 'Bearer ';
      if (!headers[headerName]) {
        headers[headerName] = `${prefix}${secretPlaintext}`;
      }
    }
  }

  return headers;
}

/**
 * Perform outbound HTTP fetch with SSRF validation on initial URL and every redirect hop.
 */
async function safeFetchOutbound(rawUrl, init = {}, { allowPrivateLan = true, timeoutMs = DEFAULT_EXTERNAL_TIMEOUT_MS } = {}) {
  let currentUrl = String(rawUrl || '').trim();
  const safeTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.min(Math.floor(Number(timeoutMs)), 120_000)
    : DEFAULT_EXTERNAL_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${safeTimeout}ms`)), safeTimeout);

  try {
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      assertSafeOutboundTargetUrl(currentUrl, { allowPrivateLan });
      const response = await fetch(currentUrl, {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return response;
        if (hop === MAX_REDIRECT_HOPS) {
          throw makeHttpError(502, 'Too many redirects from upstream service', 'TOO_MANY_REDIRECTS');
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      return response;
    }
    throw makeHttpError(502, 'Upstream redirect loop', 'TOO_MANY_REDIRECTS');
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      throw makeHttpError(504, `上游请求超时 (${safeTimeout}ms)`, 'UPSTREAM_TIMEOUT');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parse JSON-RPC response from either `application/json` or `text/event-stream` (SSE).
 */
async function parseJsonRpcResponse(response) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  const rawText = await response.text();

  if (contentType.includes('text/event-stream')) {
    const messages = [];
    const lines = rawText.split(/\r?\n/);
    let dataLines = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      } else if (line.trim() === '' && dataLines.length > 0) {
        const joined = dataLines.join('\n').trim();
        dataLines = [];
        if (joined && joined !== '[DONE]') {
          const parsed = safeJsonParse(joined, null);
          if (parsed) messages.push(parsed);
        }
      }
    }
    if (dataLines.length > 0) {
      const joined = dataLines.join('\n').trim();
      const parsed = safeJsonParse(joined, null);
      if (parsed) messages.push(parsed);
    }
    // Prefer the last JSON-RPC message that contains `result` or `error`
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].result !== undefined || messages[i].error !== undefined) {
        return messages[i];
      }
    }
    return messages[messages.length - 1] || null;
  }

  if (!rawText.trim()) return null;
  return safeJsonParse(rawText, null);
}

/**
 * Resolve legacy SSE MCP server message endpoint via initial GET event stream (short timeout).
 */
async function discoverLegacySsePostUrl(sseUrl, headers, { allowPrivateLan = true, timeoutMs = 8000 } = {}) {
  assertSafeOutboundTargetUrl(sseUrl, { allowPrivateLan });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 10_000));
  try {
    const res = await fetch(sseUrl, {
      method: 'GET',
      headers: { Accept: 'text/event-stream', ...headers },
      redirect: 'manual',
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      return sseUrl;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let eventName = '';
    while (buf.length < 16_384) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (eventName === 'endpoint' && data) {
            const resolved = new URL(data, sseUrl).toString();
            assertSafeOutboundTargetUrl(resolved, { allowPrivateLan });
            controller.abort();
            return resolved;
          }
        }
      }
    }
    return sseUrl;
  } catch {
    return sseUrl;
  } finally {
    clearTimeout(timer);
  }
}

function buildActionRequestUrl(baseUrl, actionPath, args = {}, { queryParams = null, method = 'GET', bodyMode = '', authQueryParam = '', secretPlaintext = '' } = {}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) {
    throw makeHttpError(400, 'HTTP Action Bridge 缺少 baseUrl 配置', 'MISSING_BASE_URL');
  }

  const remaining = args && typeof args === 'object' ? { ...args } : {};
  let resolvedPath = String(actionPath || '/').trim() || '/';

  // Replace `{param}` and `:param` path placeholders
  resolvedPath = resolvedPath.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (_, key) => {
    const val = remaining[key];
    if (val === undefined || val === null) {
      throw makeHttpError(400, `缺少路径参数: ${key}`, 'MISSING_PATH_PARAM');
    }
    delete remaining[key];
    return encodeURIComponent(String(val));
  });
  resolvedPath = resolvedPath.replace(/:([a-zA-Z][a-zA-Z0-9_]*)/g, (_, key) => {
    if (Object.prototype.hasOwnProperty.call(remaining, key)) {
      const val = remaining[key];
      delete remaining[key];
      return encodeURIComponent(String(val));
    }
    return `:${key}`;
  });

  const isAbsoluteAction = /^https?:\/\//i.test(resolvedPath);
  const fullUrlStr = isAbsoluteAction
    ? resolvedPath
    : `${cleanBase}${resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`}`;

  const urlObj = new URL(fullUrlStr);
  const upperMethod = String(method || 'GET').toUpperCase();
  const explicitQuerySet = Array.isArray(queryParams) ? new Set(queryParams.map((k) => String(k))) : null;

  const bodyPayload = {};
  for (const [k, v] of Object.entries(remaining)) {
    if (v === undefined) continue;
    const isQueryKey =
      explicitQuerySet
        ? explicitQuerySet.has(k)
        : (upperMethod === 'GET' || upperMethod === 'HEAD' || upperMethod === 'DELETE') && bodyMode !== 'json';

    if (isQueryKey) {
      if (Array.isArray(v)) {
        for (const item of v) {
          urlObj.searchParams.append(k, String(item));
        }
      } else if (v !== null) {
        urlObj.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
    } else {
      bodyPayload[k] = v;
    }
  }

  if (authQueryParam && secretPlaintext) {
    urlObj.searchParams.set(authQueryParam, secretPlaintext);
  }

  return {
    url: urlObj.toString(),
    bodyPayload: Object.keys(bodyPayload).length > 0 ? bodyPayload : null,
  };
}

export function createMcpHub({ db = null, vault = null, capabilityBus = null } = {}) {
  const sqlite = resolveSqlite(db);
  if (sqlite) {
    ensureToolsCacheSchema(db);
  }

  /** @type {Map<string, any>} */
  const pluginEntries = new Map();

  /** @type {Map<string, any>} */
  const memoryToolsCache = new Map();

  function getSecretStore() {
    return capabilityBus?.get('secret-store') || vault || null;
  }

  function resolveSecret(secretRef) {
    const raw = String(secretRef ?? '').trim();
    if (!raw) return '';
    const store = getSecretStore();
    if (store && typeof store.resolveSecretRef === 'function') {
      return String(store.resolveSecretRef(raw) ?? '');
    }
    return raw.startsWith('vault://') ? '' : raw;
  }

  function readCachedExternalTools(pluginId) {
    if (sqlite) {
      const row = sqlite
        .prepare('SELECT tools_json, synced_at, last_error FROM plugin_mcp_tools_cache WHERE plugin_id = ? LIMIT 1')
        .get(pluginId);
      if (row) {
        const tools = safeJsonParse(row.tools_json, []);
        return {
          tools: Array.isArray(tools) ? tools : [],
          syncedAt: row.synced_at || '',
          lastError: row.last_error || '',
        };
      }
    }
    return memoryToolsCache.get(pluginId) || { tools: [], syncedAt: '', lastError: '' };
  }

  function writeCachedExternalTools(pluginId, { tools, syncedAt, lastError = '' }) {
    const cleanTools = Array.isArray(tools) ? tools : [];
    const safeErr = redactSecrets(String(lastError || '')).slice(0, 500);
    const ts = syncedAt || nowIso();

    memoryToolsCache.set(pluginId, { tools: cleanTools, syncedAt: ts, lastError: safeErr });

    if (sqlite) {
      sqlite
        .prepare(
          `INSERT INTO plugin_mcp_tools_cache (plugin_id, tools_json, synced_at, last_error)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(plugin_id) DO UPDATE SET
             tools_json = excluded.tools_json,
             synced_at = excluded.synced_at,
             last_error = excluded.last_error`
        )
        .run(pluginId, JSON.stringify(cleanTools), ts, safeErr);
    }
  }

  function compileEntryTools(entry) {
    const compiled = [];
    const ns = entry.namespace;
    const defaultApproval = entry.defaultApprovalMode || 'auto';
    const toolOverrides = entry.mcpOverrides?.tools && typeof entry.mcpOverrides.tools === 'object'
      ? entry.mcpOverrides.tools
      : {};

    function resolveToolApproval(rawName, fullName, defaultMode) {
      const override = toolOverrides[fullName] || toolOverrides[rawName];
      if (override && typeof override === 'object' && override.approvalMode) {
        return normalizeApprovalMode(override.approvalMode, defaultMode);
      }
      if (typeof override === 'string') {
        return normalizeApprovalMode(override, defaultMode);
      }
      return normalizeApprovalMode(defaultMode, defaultApproval);
    }

    if (entry.mode === 'in-process') {
      for (const tool of entry.tools || []) {
        if (!tool || typeof tool !== 'object' || !tool.name) continue;
        const name = sanitizeToolSlug(tool.name);
        if (!name) continue;
        const fullName = `${ns}__${name}`;
        compiled.push({
          name,
          fullName,
          legacyName: tool.legacyName ? String(tool.legacyName).trim() : '',
          title: String(tool.title || name),
          description: String(tool.description || ''),
          inputSchema: normalizeInputSchema(tool.inputSchema),
          riskLevel: normalizeRiskLevel(tool.riskLevel),
          approvalMode: resolveToolApproval(name, fullName, tool.approvalMode || defaultApproval),
          mode: 'in-process',
          pluginId: entry.pluginId,
          namespace: ns,
          scopeKey: entry.scopeKey,
          maxOutputChars: Number(tool.maxOutputChars || entry.maxOutputChars || DEFAULT_MAX_OUTPUT_CHARS),
          execute: typeof tool.execute === 'function' ? tool.execute : null,
        });
      }
    } else if (entry.mode === 'http-action-bridge') {
      for (const action of entry.actions || []) {
        if (!action || typeof action !== 'object' || !action.name) continue;
        const name = sanitizeToolSlug(action.name);
        if (!name) continue;
        const fullName = `${ns}__${name}`;
        compiled.push({
          name,
          fullName,
          legacyName: action.legacyName ? String(action.legacyName).trim() : '',
          title: String(action.title || name),
          description: String(
            action.description || `${String(action.method || 'GET').toUpperCase()} ${action.path || '/'}`
          ),
          inputSchema: normalizeInputSchema(action.inputSchema),
          riskLevel: normalizeRiskLevel(action.riskLevel),
          approvalMode: resolveToolApproval(name, fullName, action.approvalMode || defaultApproval),
          mode: 'http-action-bridge',
          pluginId: entry.pluginId,
          namespace: ns,
          scopeKey: entry.scopeKey,
          maxOutputChars: Number(action.maxOutputChars || entry.maxOutputChars || DEFAULT_MAX_OUTPUT_CHARS),
          actionDef: {
            method: String(action.method || 'GET').toUpperCase(),
            path: String(action.path || '/'),
            queryParams: Array.isArray(action.queryParams) ? action.queryParams : null,
            bodyMode: String(action.bodyMode || ''),
            headers: action.headers && typeof action.headers === 'object' ? action.headers : {},
            responsePath: String(action.responsePath || ''),
          },
        });
      }
    } else if (entry.mode === 'external-endpoint') {
      const cached = readCachedExternalTools(entry.pluginId);
      const sourceTools = cached.tools.length > 0 ? cached.tools : entry.tools || [];
      for (const tool of sourceTools) {
        if (!tool || typeof tool !== 'object' || !tool.name) continue;
        const rawName = String(tool.name).trim();
        const slug = sanitizeToolSlug(rawName);
        if (!slug) continue;
        const fullName = `${ns}__${slug}`;
        compiled.push({
          name: rawName,
          fullName,
          legacyName: tool.legacyName ? String(tool.legacyName).trim() : '',
          title: String(tool.title || rawName),
          description: String(tool.description || ''),
          inputSchema: normalizeInputSchema(tool.inputSchema),
          riskLevel: normalizeRiskLevel(tool.riskLevel || 'medium'),
          approvalMode: resolveToolApproval(rawName, fullName, tool.approvalMode || defaultApproval),
          mode: 'external-endpoint',
          pluginId: entry.pluginId,
          namespace: ns,
          scopeKey: entry.scopeKey,
          maxOutputChars: Number(tool.maxOutputChars || entry.maxOutputChars || DEFAULT_MAX_OUTPUT_CHARS),
        });
      }
    }

    return compiled;
  }

  function checkRoleAuthorized(entry, { roleId = '', allowedScopes = null } = {}) {
    const cleanRole = String(roleId ?? '').trim().toLowerCase();

    if (allowedScopes !== null && allowedScopes !== undefined) {
      const scopeSet = allowedScopes instanceof Set
        ? allowedScopes
        : new Set(Array.isArray(allowedScopes) ? allowedScopes.map((s) => String(s).trim().toLowerCase()) : []);
      if (scopeSet.has('*')) return true;
      if (scopeSet.has(entry.scopeKey.toLowerCase())) return true;
      if (scopeSet.has(entry.pluginId.toLowerCase())) return true;
      if (scopeSet.has(entry.namespace.toLowerCase())) return true;
      for (const legacyScope of entry.legacyScopes || []) {
        if (scopeSet.has(legacyScope.toLowerCase())) return true;
      }
      return false;
    }

    if (!cleanRole) {
      // No role restriction specified (internal/admin lookup)
      return true;
    }

    const effectiveRoles = entry.effectiveDefaultRoles || [];
    if (effectiveRoles.includes('*')) return true;
    if (effectiveRoles.includes(cleanRole)) return true;
    if (effectiveRoles.length === 0 && cleanRole === 'chief') return true;
    return false;
  }

  /**
   * Evaluate 4-way live gating:
   *   pluginEnabled && mcpEnabled && roleAuthorized && toolApprovalMode !== 'disabled'
   */
  function evaluateFourWayGate(entry, tool, { roleId = '', allowedScopes = null } = {}) {
    if (!entry) {
      return { allowed: false, reason: 'plugin_not_registered' };
    }
    if (!entry.enabled) {
      return { allowed: false, reason: 'plugin_disabled' };
    }
    if (!entry.mcpEnabled) {
      return { allowed: false, reason: 'mcp_disabled' };
    }
    if (!checkRoleAuthorized(entry, { roleId, allowedScopes })) {
      return { allowed: false, reason: 'role_unauthorized' };
    }
    if (tool && tool.approvalMode === 'disabled') {
      return { allowed: false, reason: 'tool_disabled' };
    }
    return { allowed: true, reason: '' };
  }

  /**
   * Register or update a plugin's MCP integration in McpHub.
   */
  function registerPluginMcp(pluginId, manifest = {}, state = {}) {
    const id = String(pluginId ?? manifest.id ?? '').trim().toLowerCase();
    if (!id) {
      throw makeHttpError(400, 'registerPluginMcp requires a valid pluginId');
    }

    const mcpSpec = manifest?.mcp && typeof manifest.mcp === 'object' ? manifest.mcp : null;
    if (!mcpSpec || mcpSpec.mode === 'none') {
      pluginEntries.delete(id);
      return null;
    }

    const rawMode = String(mcpSpec.mode || '').trim().toLowerCase();
    let mode = MCP_MODE_SET.has(rawMode) ? rawMode : '';
    if (!mode) {
      if (Array.isArray(mcpSpec.actions) && mcpSpec.actions.length > 0) {
        mode = 'http-action-bridge';
      } else if (mcpSpec.connection?.url && (mcpSpec.connection?.transport === 'streamable-http' || mcpSpec.connection?.transport === 'sse')) {
        mode = 'external-endpoint';
      } else if (Array.isArray(mcpSpec.tools) && mcpSpec.tools.length > 0) {
        mode = 'in-process';
      } else {
        pluginEntries.delete(id);
        return null;
      }
    }

    const mcpOverrides = state.mcpOverrides && typeof state.mcpOverrides === 'object' ? state.mcpOverrides : {};
    const runtimeConfig = state.config && typeof state.config === 'object' ? state.config : {};
    const namespace = sanitizeNamespace(mcpOverrides.namespace || mcpSpec.namespace || id, id);
    const scopeKey = `plugin:${id}`;
    const policy = mcpSpec.policy && typeof mcpSpec.policy === 'object' ? mcpSpec.policy : {};
    const manifestDefaultRoles = normalizeRoles(policy.defaultRoles ?? mcpSpec.defaultRoles ?? ['chief']);
    const overrideRoles = Array.isArray(mcpOverrides.defaultRoles) ? normalizeRoles(mcpOverrides.defaultRoles) : null;
    const effectiveDefaultRoles = overrideRoles || manifestDefaultRoles;

    const baseConnection = {
      ...(manifest.http && typeof manifest.http === 'object' ? manifest.http : {}),
      ...(mcpSpec.connection && typeof mcpSpec.connection === 'object' ? mcpSpec.connection : {}),
    };
    const connection = {
      ...baseConnection,
      transport: String(baseConnection.transport || (mode === 'external-endpoint' ? 'streamable-http' : 'http')).toLowerCase(),
      url: String(runtimeConfig.mcpUrl || runtimeConfig.endpointUrl || baseConnection.url || '').trim(),
      baseUrl: String(runtimeConfig.baseUrl || baseConnection.baseUrl || mcpSpec.baseUrl || '').trim(),
      secretRef: String(state.secretRef || runtimeConfig.secretRef || baseConnection.secretRef || mcpSpec.secretRef || '').trim(),
      authType: String(runtimeConfig.authType || baseConnection.authType || 'bearer').trim().toLowerCase(),
      authHeader: String(runtimeConfig.authHeader || baseConnection.authHeader || '').trim(),
      authPrefix: runtimeConfig.authPrefix !== undefined ? runtimeConfig.authPrefix : baseConnection.authPrefix,
      authQueryParam: String(runtimeConfig.authQueryParam || baseConnection.authQueryParam || '').trim(),
      headers: {
        ...(baseConnection.headers && typeof baseConnection.headers === 'object' ? baseConnection.headers : {}),
        ...(runtimeConfig.headers && typeof runtimeConfig.headers === 'object' ? runtimeConfig.headers : {}),
      },
      timeoutMs: Number(mcpOverrides.timeoutMs || runtimeConfig.timeoutMs || baseConnection.timeoutMs || DEFAULT_EXTERNAL_TIMEOUT_MS),
      cacheTtlSec: Number(mcpOverrides.cacheTtlSec || baseConnection.cacheTtlSec || DEFAULT_CACHE_TTL_SEC),
      allowPrivateLan: baseConnection.allowPrivateLan !== false,
    };

    const entry = {
      pluginId: id,
      name: String(manifest.name || id),
      description: String(manifest.description || ''),
      category: String(manifest.category || (state.source === 'custom' ? '自定义插件' : '插件模块')),
      tone: String(manifest.tone || 'teal'),
      source: String(state.source || manifest.source || 'builtin'),
      enabled: state.enabled !== false,
      mcpEnabled: state.mcpEnabled !== false && mcpSpec.enabled !== false,
      mode,
      namespace,
      scopeKey,
      legacyScopes: Array.isArray(policy.legacyScopes) ? policy.legacyScopes.map((s) => String(s)) : [],
      defaultRoles: manifestDefaultRoles,
      effectiveDefaultRoles,
      defaultApprovalMode: normalizeApprovalMode(
        mcpOverrides.defaultApprovalMode || policy.defaultApprovalMode || mcpSpec.defaultApprovalMode,
        'auto'
      ),
      maxOutputChars: Number(mcpOverrides.maxOutputChars || mcpSpec.maxOutputChars || DEFAULT_MAX_OUTPUT_CHARS),
      systemHint: String(mcpOverrides.systemHint ?? mcpSpec.systemHint ?? '').trim(),
      connection,
      tools: Array.isArray(mcpSpec.tools) ? mcpSpec.tools : [],
      actions: Array.isArray(mcpSpec.actions) ? mcpSpec.actions : [],
      resources: Array.isArray(mcpSpec.resources) ? mcpSpec.resources : [],
      prompts: Array.isArray(mcpSpec.prompts) ? mcpSpec.prompts : [],
      mcpOverrides,
      config: runtimeConfig,
      updatedAt: nowIso(),
    };

    pluginEntries.set(id, entry);
    return getPluginMcpSummary(id);
  }

  /**
   * Unregister a plugin from McpHub (instant revocation).
   */
  function unregisterPluginMcp(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    return pluginEntries.delete(id);
  }

  /**
   * Return dynamic BUILTIN_MODULE_PLUGINS-compatible entries for ALL enabled MCP-capable plugins.
   */
  function getPluginPolicies() {
    const policies = [];
    for (const entry of pluginEntries.values()) {
      if (!entry.enabled || !entry.mcpEnabled) continue;
      const tools = compileEntryTools(entry);
      const sourceLabel =
        entry.source === 'builtin'
          ? 'Kuro Hub 内置插件'
          : entry.source === 'extension'
            ? '外部扩展插件'
            : '自定义插件';
      policies.push({
        id: entry.pluginId,
        key: entry.pluginId,
        name: entry.name,
        kind: entry.mode === 'external-endpoint' ? 'external_mcp' : entry.source === 'builtin' ? 'builtin' : 'plugin',
        category: entry.category,
        tone: entry.tone,
        description: entry.description,
        scopeKey: entry.scopeKey,
        namespace: entry.namespace,
        mode: entry.mode,
        defaultRoles: [...entry.effectiveDefaultRoles],
        status: 'online',
        statusLabel: `${sourceLabel} · ${tools.length} 工具`,
        source: sourceLabel,
        toolCount: tools.length,
      });
    }
    policies.sort((a, b) => a.id.localeCompare(b.id));
    return policies;
  }

  /**
   * List effective MCP tools with 4-way live gating applied.
   */
  function listEffectiveTools({
    roleId = '',
    allowedScopes = null,
    pluginIdFilter = '',
    includeDisabled = false,
  } = {}) {
    const filterId = String(pluginIdFilter ?? '').trim().toLowerCase();
    const out = [];

    for (const entry of pluginEntries.values()) {
      if (filterId && entry.pluginId !== filterId) continue;
      const compiled = compileEntryTools(entry);

      for (const tool of compiled) {
        const gate = evaluateFourWayGate(entry, tool, { roleId, allowedScopes });
        if (!gate.allowed && !includeDisabled) continue;
        out.push({
          fullName: tool.fullName,
          name: tool.name,
          legacyName: tool.legacyName,
          title: tool.title,
          description: tool.description,
          pluginId: tool.pluginId,
          namespace: tool.namespace,
          scopeKey: tool.scopeKey,
          mode: tool.mode,
          riskLevel: tool.riskLevel,
          approvalMode: tool.approvalMode,
          inputSchema: tool.inputSchema,
          enabled: gate.allowed,
          gated: !gate.allowed,
          gateReason: gate.reason,
        });
      }
    }

    return out;
  }

  function findToolEntry(toolName, pluginIdHint = '') {
    const needle = String(toolName ?? '').trim();
    const hintId = String(pluginIdHint ?? '').trim().toLowerCase();
    if (!needle) return null;

    const searchEntries = hintId
      ? [pluginEntries.get(hintId)].filter(Boolean)
      : [...pluginEntries.values()];

    for (const entry of searchEntries) {
      const compiled = compileEntryTools(entry);
      for (const tool of compiled) {
        if (
          tool.fullName === needle ||
          (tool.legacyName && tool.legacyName === needle) ||
          (hintId && tool.name === needle)
        ) {
          return { entry, tool };
        }
      }
    }

    // Fallback: match by `<namespace>__<name>` prefix
    const sepIdx = needle.indexOf('__');
    if (sepIdx > 0 && !hintId) {
      const ns = needle.slice(0, sepIdx);
      for (const entry of pluginEntries.values()) {
        if (entry.namespace !== ns) continue;
        const compiled = compileEntryTools(entry);
        const match = compiled.find((t) => t.fullName === needle || t.name === needle.slice(sepIdx + 2));
        if (match) return { entry, tool: match };
      }
    }

    return null;
  }

  /**
   * Fast gate for existing `server/routes/mcp.mjs` `tools/list` & `tools/call`.
   */
  function isToolAllowed(toolName, { pluginId = '', roleId = '', allowedScopes = null } = {}) {
    const cleanPluginId = String(pluginId ?? '').trim().toLowerCase();
    const found = findToolEntry(toolName, cleanPluginId);
    if (found) {
      return evaluateFourWayGate(found.entry, found.tool, { roleId, allowedScopes }).allowed;
    }

    if (cleanPluginId) {
      const entry = pluginEntries.get(cleanPluginId);
      if (!entry) return false;
      return evaluateFourWayGate(entry, null, { roleId, allowedScopes }).allowed;
    }

    return false;
  }

  /**
   * Probe an `external-endpoint` MCP server via JSON-RPC `initialize` + `tools/list`
   * and cache discovered tools in SQLite `plugin_mcp_tools_cache`.
   */
  async function syncExternalTools(pluginId, { force = false } = {}) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const entry = pluginEntries.get(id);
    if (!entry) {
      throw makeHttpError(404, `MCP plugin "${id}" not found`, 'PLUGIN_NOT_FOUND');
    }
    if (entry.mode !== 'external-endpoint') {
      throw makeHttpError(400, `Plugin "${id}" is mode "${entry.mode}", not external-endpoint`, 'INVALID_MCP_MODE');
    }

    const cached = readCachedExternalTools(id);
    const ttlMs = Math.max(5, Number(entry.connection.cacheTtlSec || DEFAULT_CACHE_TTL_SEC)) * 1000;
    if (!force && cached.syncedAt && cached.tools.length > 0) {
      const ageMs = Date.now() - Date.parse(cached.syncedAt);
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ttlMs) {
        return {
          ok: true,
          cached: true,
          pluginId: id,
          syncedAt: cached.syncedAt,
          tools: cached.tools,
        };
      }
    }

    const endpointUrl = entry.connection.url;
    if (!endpointUrl) {
      const errMsg = 'External MCP endpoint URL 未配置';
      writeCachedExternalTools(id, { tools: cached.tools, syncedAt: cached.syncedAt || nowIso(), lastError: errMsg });
      throw makeHttpError(400, errMsg, 'MISSING_ENDPOINT_URL');
    }

    const secretPlaintext = resolveSecret(entry.connection.secretRef);
    const authHeaders = buildAuthHeaders(entry.connection, secretPlaintext);
    const baseHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...authHeaders,
    };

    const fetchOpts = {
      allowPrivateLan: entry.connection.allowPrivateLan !== false,
      timeoutMs: entry.connection.timeoutMs || DEFAULT_EXTERNAL_TIMEOUT_MS,
    };

    try {
      let postUrl = endpointUrl;
      if (entry.connection.transport === 'sse') {
        postUrl = await discoverLegacySsePostUrl(endpointUrl, authHeaders, fetchOpts);
      }

      // 1. JSON-RPC initialize
      const initRes = await safeFetchOutbound(
        postUrl,
        {
          method: 'POST',
          headers: baseHeaders,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {},
              clientInfo: { name: 'kuro-hub-mcp-hub', version: '1.0.0' },
            },
          }),
        },
        fetchOpts
      );

      if (!initRes.ok) {
        throw makeHttpError(502, `External MCP initialize failed (HTTP ${initRes.status})`, 'EXTERNAL_MCP_INIT_FAILED');
      }

      const sessionId = initRes.headers.get('mcp-session-id') || '';
      await parseJsonRpcResponse(initRes);

      const sessionHeaders = {
        ...baseHeaders,
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
      };

      // 2. Best-effort notifications/initialized
      try {
        await safeFetchOutbound(
          postUrl,
          {
            method: 'POST',
            headers: sessionHeaders,
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
          },
          { ...fetchOpts, timeoutMs: Math.min(fetchOpts.timeoutMs, 5000) }
        );
      } catch {
        // Some servers do not require or handle notifications/initialized
      }

      // 3. JSON-RPC tools/list
      const listRes = await safeFetchOutbound(
        postUrl,
        {
          method: 'POST',
          headers: sessionHeaders,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/list',
            params: {},
          }),
        },
        fetchOpts
      );

      if (!listRes.ok) {
        throw makeHttpError(502, `External MCP tools/list failed (HTTP ${listRes.status})`, 'EXTERNAL_MCP_LIST_FAILED');
      }

      const rpcBody = await parseJsonRpcResponse(listRes);
      if (rpcBody?.error) {
        throw makeHttpError(
          502,
          `External MCP tools/list error: ${rpcBody.error.message || JSON.stringify(rpcBody.error)}`,
          'EXTERNAL_MCP_RPC_ERROR'
        );
      }

      const rawTools = Array.isArray(rpcBody?.result?.tools) ? rpcBody.result.tools : [];
      const normalizedTools = rawTools
        .filter((t) => t && typeof t === 'object' && t.name)
        .map((t) => ({
          name: String(t.name).trim(),
          title: String(t.title || t.name).trim(),
          description: redactSecrets(String(t.description || '')).slice(0, 1000),
          inputSchema: normalizeInputSchema(t.inputSchema),
          riskLevel: normalizeRiskLevel(t.annotations?.destructiveHint ? 'high' : t.annotations?.readOnlyHint ? 'low' : 'medium'),
        }));

      const syncedAt = nowIso();
      writeCachedExternalTools(id, { tools: normalizedTools, syncedAt, lastError: '' });

      return {
        ok: true,
        cached: false,
        pluginId: id,
        syncedAt,
        tools: normalizedTools,
      };
    } catch (err) {
      const safeErr = redactAndTruncateText(err?.message || 'External MCP sync failed', {
        maxOutputChars: 500,
        secretPlaintext,
      }).text;
      writeCachedExternalTools(id, {
        tools: cached.tools,
        syncedAt: cached.syncedAt || '',
        lastError: safeErr,
      });
      throw makeHttpError(err?.statusCode || 502, safeErr, err?.code || 'EXTERNAL_MCP_SYNC_ERROR');
    }
  }

  /**
   * Execute an in-process, http-action-bridge, or external-endpoint MCP tool
   * with 4-way live gating, Vault secret resolution, SSRF guard, timeout,
   * output truncation, and dynamic secret redaction.
   */
  async function callTool(toolName, args = {}, callCtx = {}) {
    const startMs = Date.now();
    const pluginIdHint = String(callCtx?.pluginId ?? '').trim().toLowerCase();
    const found = findToolEntry(toolName, pluginIdHint);
    if (!found) {
      throw makeHttpError(404, `MCP tool "${toolName}" not found`, 'MCP_TOOL_NOT_FOUND');
    }

    const { entry, tool } = found;
    const gate = evaluateFourWayGate(entry, tool, {
      roleId: callCtx?.roleId || '',
      allowedScopes: callCtx?.allowedScopes ?? null,
    });
    if (!gate.allowed) {
      throw makeHttpError(403, `MCP tool "${tool.fullName}" blocked (${gate.reason})`, 'MCP_TOOL_FORBIDDEN', {
        reason: gate.reason,
        pluginId: entry.pluginId,
        toolName: tool.fullName,
      });
    }

    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    const maxOutputChars = Number(callCtx?.maxOutputChars || tool.maxOutputChars || entry.maxOutputChars || DEFAULT_MAX_OUTPUT_CHARS);

    // -------------------------------------------------------------------------
    // Mode 1: in-process
    // -------------------------------------------------------------------------
    if (tool.mode === 'in-process') {
      if (typeof tool.execute !== 'function') {
        throw makeHttpError(501, `In-process tool "${tool.fullName}" has no execute handler`, 'MCP_TOOL_NOT_IMPLEMENTED');
      }
      const secretPlaintext = resolveSecret(entry.connection.secretRef);
      const rawResult = await tool.execute(safeArgs, {
        ...callCtx,
        pluginId: entry.pluginId,
        config: entry.config,
        capabilityBus,
        vault: getSecretStore(),
        resolveSecret,
      });

      const redactedResult = redactDeep(rawResult, secretPlaintext);
      const { text, truncated } = redactAndTruncateText(redactedResult, {
        maxOutputChars,
        secretPlaintext,
      });

      return {
        ok: true,
        toolName: tool.fullName,
        pluginId: entry.pluginId,
        mode: 'in-process',
        durationMs: Date.now() - startMs,
        truncated,
        result: redactedResult,
        content: [{ type: 'text', text }],
      };
    }

    // -------------------------------------------------------------------------
    // Mode 2: http-action-bridge
    // -------------------------------------------------------------------------
    if (tool.mode === 'http-action-bridge') {
      const secretPlaintext = resolveSecret(entry.connection.secretRef);
      const authQueryParam = entry.connection.authType === 'query'
        ? (entry.connection.authQueryParam || 'api_key')
        : '';

      const { url, bodyPayload } = buildActionRequestUrl(
        entry.connection.baseUrl,
        tool.actionDef.path,
        safeArgs,
        {
          queryParams: tool.actionDef.queryParams,
          method: tool.actionDef.method,
          bodyMode: tool.actionDef.bodyMode,
          authQueryParam,
          secretPlaintext,
        }
      );

      const headers = {
        Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
        ...buildAuthHeaders(entry.connection, secretPlaintext),
        ...tool.actionDef.headers,
      };

      const fetchInit = {
        method: tool.actionDef.method,
        headers,
      };
      if (bodyPayload !== null && !['GET', 'HEAD'].includes(tool.actionDef.method)) {
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/json';
        }
        fetchInit.body = JSON.stringify(bodyPayload);
      }

      const response = await safeFetchOutbound(url, fetchInit, {
        allowPrivateLan: entry.connection.allowPrivateLan !== false,
        timeoutMs: entry.connection.timeoutMs || DEFAULT_EXTERNAL_TIMEOUT_MS,
      });

      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      const rawBody = await response.text();
      let parsedBody = rawBody;
      if (contentType.includes('application/json') || (rawBody.trim().startsWith('{') || rawBody.trim().startsWith('['))) {
        const parsed = safeJsonParse(rawBody, null);
        if (parsed !== null) {
          parsedBody = tool.actionDef.responsePath
            ? extractJsonPath(parsed, tool.actionDef.responsePath)
            : parsed;
        }
      }

      const redactedData = redactDeep(parsedBody, secretPlaintext);
      const { text, truncated } = redactAndTruncateText(redactedData, {
        maxOutputChars,
        secretPlaintext,
      });

      return {
        ok: response.ok,
        status: response.status,
        toolName: tool.fullName,
        pluginId: entry.pluginId,
        mode: 'http-action-bridge',
        durationMs: Date.now() - startMs,
        truncated,
        result: redactedData,
        content: [{ type: 'text', text }],
      };
    }

    // -------------------------------------------------------------------------
    // Mode 3: external-endpoint
    // -------------------------------------------------------------------------
    if (tool.mode === 'external-endpoint') {
      const endpointUrl = entry.connection.url;
      if (!endpointUrl) {
        throw makeHttpError(400, `External MCP plugin "${entry.pluginId}" missing URL`, 'MISSING_ENDPOINT_URL');
      }

      const secretPlaintext = resolveSecret(entry.connection.secretRef);
      const authHeaders = buildAuthHeaders(entry.connection, secretPlaintext);
      const baseHeaders = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...authHeaders,
      };
      const fetchOpts = {
        allowPrivateLan: entry.connection.allowPrivateLan !== false,
        timeoutMs: entry.connection.timeoutMs || DEFAULT_EXTERNAL_TIMEOUT_MS,
      };

      let postUrl = endpointUrl;
      if (entry.connection.transport === 'sse') {
        postUrl = await discoverLegacySsePostUrl(endpointUrl, authHeaders, fetchOpts);
      }

      // Initialize handshake (stateless/streamable-http safe)
      let sessionId = '';
      try {
        const initRes = await safeFetchOutbound(
          postUrl,
          {
            method: 'POST',
            headers: baseHeaders,
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'initialize',
              params: {
                protocolVersion: MCP_PROTOCOL_VERSION,
                capabilities: {},
                clientInfo: { name: 'kuro-hub-mcp-hub', version: '1.0.0' },
              },
            }),
          },
          fetchOpts
        );
        sessionId = initRes.headers.get('mcp-session-id') || '';
        await initRes.text();
      } catch {
        // Proceed to tools/call in case server is stateless without initialize
      }

      const callRes = await safeFetchOutbound(
        postUrl,
        {
          method: 'POST',
          headers: {
            ...baseHeaders,
            ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: tool.name,
              arguments: safeArgs,
            },
          }),
        },
        fetchOpts
      );

      if (!callRes.ok) {
        const errBody = await callRes.text();
        const safeErr = redactAndTruncateText(errBody || `HTTP ${callRes.status}`, {
          maxOutputChars: 800,
          secretPlaintext,
        }).text;
        throw makeHttpError(502, `External MCP tools/call failed: ${safeErr}`, 'EXTERNAL_MCP_CALL_FAILED');
      }

      const rpcBody = await parseJsonRpcResponse(callRes);
      if (rpcBody?.error) {
        const safeErr = redactAndTruncateText(rpcBody.error.message || JSON.stringify(rpcBody.error), {
          maxOutputChars: 800,
          secretPlaintext,
        }).text;
        throw makeHttpError(502, `External MCP error: ${safeErr}`, 'EXTERNAL_MCP_RPC_ERROR');
      }

      const rpcResult = redactDeep(rpcBody?.result ?? {}, secretPlaintext);
      const rawText = Array.isArray(rpcResult?.content)
        ? rpcResult.content.map((c) => (typeof c?.text === 'string' ? c.text : JSON.stringify(c))).join('\n')
        : rpcResult;
      const { text, truncated } = redactAndTruncateText(rawText, {
        maxOutputChars,
        secretPlaintext,
      });

      return {
        ok: !rpcResult?.isError,
        toolName: tool.fullName,
        pluginId: entry.pluginId,
        mode: 'external-endpoint',
        durationMs: Date.now() - startMs,
        truncated,
        result: rpcResult,
        content: [{ type: 'text', text }],
      };
    }

    throw makeHttpError(400, `Unsupported MCP mode: ${tool.mode}`, 'UNSUPPORTED_MCP_MODE');
  }

  /**
   * Return compact systemHint strings ONLY for enabled & role-authorized plugins
   * to prevent prompt token bloat.
   */
  function getSystemHints({ roleId = '', allowedScopes = null } = {}) {
    const hints = [];
    for (const entry of pluginEntries.values()) {
      if (!entry.systemHint) continue;
      const gate = evaluateFourWayGate(entry, null, { roleId, allowedScopes });
      if (!gate.allowed) continue;
      hints.push(`[${entry.namespace}] ${entry.systemHint}`);
    }
    return hints;
  }

  function listResources({ roleId = '', allowedScopes = null } = {}) {
    const out = [];
    for (const entry of pluginEntries.values()) {
      const gate = evaluateFourWayGate(entry, null, { roleId, allowedScopes });
      if (!gate.allowed) continue;
      for (const res of entry.resources || []) {
        if (!res || !res.uri) continue;
        out.push({
          ...res,
          pluginId: entry.pluginId,
          namespace: entry.namespace,
          scopeKey: entry.scopeKey,
        });
      }
    }
    return out;
  }

  function listPrompts({ roleId = '', allowedScopes = null } = {}) {
    const out = [];
    for (const entry of pluginEntries.values()) {
      const gate = evaluateFourWayGate(entry, null, { roleId, allowedScopes });
      if (!gate.allowed) continue;
      for (const prompt of entry.prompts || []) {
        if (!prompt || !prompt.name) continue;
        out.push({
          ...prompt,
          fullName: `${entry.namespace}__${sanitizeToolSlug(prompt.name)}`,
          pluginId: entry.pluginId,
          namespace: entry.namespace,
          scopeKey: entry.scopeKey,
        });
      }
    }
    return out;
  }

  function getCachedExternalTools(pluginId) {
    return readCachedExternalTools(String(pluginId ?? '').trim().toLowerCase());
  }

  function getPluginMcpSummary(pluginId) {
    const id = String(pluginId ?? '').trim().toLowerCase();
    const entry = pluginEntries.get(id);
    if (!entry) return null;
    const tools = compileEntryTools(entry);
    const cache = entry.mode === 'external-endpoint' ? readCachedExternalTools(id) : null;
    return {
      pluginId: entry.pluginId,
      mode: entry.mode,
      namespace: entry.namespace,
      scopeKey: entry.scopeKey,
      enabled: entry.enabled && entry.mcpEnabled,
      mcpEnabled: entry.mcpEnabled,
      defaultRoles: [...entry.effectiveDefaultRoles],
      defaultApprovalMode: entry.defaultApprovalMode,
      systemHint: entry.systemHint,
      toolCount: tools.length,
      tools: tools.map((t) => ({
        fullName: t.fullName,
        name: t.name,
        legacyName: t.legacyName,
        title: t.title,
        description: t.description,
        riskLevel: t.riskLevel,
        approvalMode: t.approvalMode,
        inputSchema: t.inputSchema,
      })),
      resourceCount: entry.resources.length,
      promptCount: entry.prompts.length,
      ...(cache ? { syncedAt: cache.syncedAt, lastError: cache.lastError } : {}),
    };
  }

  return {
    registerPluginMcp,
    unregisterPluginMcp,
    getPluginPolicies,
    listEffectiveTools,
    isToolAllowed,
    syncExternalTools,
    callTool,
    getSystemHints,
    listResources,
    listPrompts,
    getCachedExternalTools,
    getPluginMcpSummary,
  };
}
