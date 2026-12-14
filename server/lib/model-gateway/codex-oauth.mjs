/**
 * Native OpenAI Codex (ChatGPT OAuth) Protocol, PKCE Auth, Proxy Tunnel & Official Quota Engine.
 *
 * Pure Node.js built-ins only (zero external npm dependencies):
 *   - node:crypto (PKCE S256 verifier/challenge, session IDs)
 *   - node:http / node:https / node:tls (direct + HTTP CONNECT proxy tunneling)
 *
 * Supports:
 *   - Dual-format auth bundle parsing (~/.codex/auth.json & flat ChatGPT/LiteLLM JSON)
 *   - Safe JWT claim extraction (exp, iat, chatgpt_account_id, chatgpt_plan_type, email)
 *   - PKCE OAuth2 session store (15m TTL, max 50 entries) & callback URL/code parser
 *   - Single-flight token refresh (prevents concurrent double-refresh races)
 *   - Direct streaming & non-streaming inference against ChatGPT Codex Responses API
 *     with automatic once-only 401 refresh & retry
 *   - Official /backend-api/wham/usage quota fetcher
 */

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { assertSafeOutboundTargetUrl } from '../../adapters/dsh.mjs';

export const CODEX_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CODEX_OAUTH_AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize';
export const CODEX_OAUTH_TOKEN_URL = 'https://auth.openai.com/oauth/token';
export const CODEX_OAUTH_REDIRECT_URI = 'http://localhost:1455/auth/callback';
export const CODEX_OAUTH_SCOPE = 'openid profile email offline_access';
export const CODEX_RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses';
export const CODEX_WHAM_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

export const CODEX_QUOTA_MIN_TTL_MS = 15 * 60 * 1000; // 15 min base TTL
export const CODEX_QUOTA_COOLDOWN_MS = 60 * 1000; // 60s min manual refresh cooldown
export const CODEX_QUOTA_BACKOFF_MS = 60 * 60 * 1000; // 60 min circuit breaker on 429/403

const PKCE_SESSION_TTL_MS = 15 * 60 * 1000;
const PKCE_MAX_ENTRIES = 50;
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 45_000;
const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 30_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 180_000;
const MAX_JSON_RESPONSE_BYTES = 8 * 1024 * 1024;
const FORBIDDEN_HEADER_NAMES = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);

/** @type {Map<string, { sessionId: string, state: string, codeVerifier: string, codeChallenge: string, redirectUri: string, authorizeUrl: string, createdAt: number, expiresAtMs: number, expiresAt: string }>} */
const pkceSessions = new Map();

/** @type {Map<string, Promise<{ bundle: object, refreshed: boolean }>>} */
const singleFlightRefreshMap = new Map();

/**
 * Per-provider anti-risk-control cache & circuit-breaker state for `/backend-api/wham/usage`.
 * @type {Map<string, { card: object|null, fetchedAtMs: number, expiresAtMs: number, lastAttemptAtMs: number, backoffUntilMs: number, backoffStatus: number, backoffReason: string }>}
 */
const codexWhamQuotaGuardMap = new Map();

export function resetCodexQuotaGuardState(providerId = '') {
  const key = String(providerId || '').trim();
  if (!key) {
    codexWhamQuotaGuardMap.clear();
    return;
  }
  codexWhamQuotaGuardMap.delete(key);
}

function createCodexError(statusCode, message, { code = '', providerId = '', protocol = 'openai-codex-oauth' } = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  if (providerId) err.providerId = providerId;
  if (protocol) err.protocol = protocol;
  return err;
}

function createAbortError(reason) {
  if (reason instanceof Error) {
    if (reason.name !== 'AbortError') reason.name = 'AbortError';
    return reason;
  }
  const err = new Error(typeof reason === 'string' && reason ? reason : '请求已取消');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function isAbortError(err) {
  return Boolean(
    err &&
      (err.name === 'AbortError' ||
        err.code === 'ABORT_ERR' ||
        err.code === 'ERR_CANCELED')
  );
}

function parseJsonSafe(text, fallback = null) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function parseIntClamped(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeExtraHeaders(extraHeaders) {
  const out = {};
  if (!extraHeaders || typeof extraHeaders !== 'object' || Array.isArray(extraHeaders)) {
    return out;
  }
  for (const [rawKey, rawVal] of Object.entries(extraHeaders)) {
    const key = String(rawKey || '').trim();
    const val = String(rawVal ?? '').trim();
    if (!key || !val) continue;
    if (/[\r\n\x00]/.test(key) || /[\r\n\x00]/.test(val)) continue;
    if (!/^[a-zA-Z0-9-]+$/.test(key)) continue;
    if (FORBIDDEN_HEADER_NAMES.has(key.toLowerCase())) continue;
    out[key] = val;
  }
  return out;
}

function extractErrorMessage(json, text, fallback) {
  if (json && typeof json === 'object') {
    if (typeof json.error_description === 'string' && json.error_description.trim()) {
      return json.error_description.trim();
    }
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error === 'object') {
      const msg = json.error.message || json.error.detail || json.error.code || json.error.type;
      if (typeof msg === 'string' && msg.trim()) return msg.trim();
    }
    if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
    if (typeof json.detail === 'string' && json.detail.trim()) return json.detail.trim();
    if (json.detail && typeof json.detail === 'object' && typeof json.detail.message === 'string') {
      return json.detail.message.trim();
    }
  }
  const trimmed = String(text || '').trim();
  if (trimmed) return trimmed.slice(0, 300);
  return fallback;
}

// ============================================================================
// JWT Claim Decoder & Dual-Format Auth Bundle Parser
// ============================================================================

/**
 * Safely decode base64url JWT payload without throwing.
 * Extracts `exp`, `iat`, `https://api.openai.com/auth.chatgpt_account_id`,
 * `https://api.openai.com/auth.chatgpt_plan_type`, and `email`.
 */
export function decodeJwtPayloadSafe(token) {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length < 2 || !parts[1]) return null;

  try {
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4;
    if (pad) b64 += '='.repeat(4 - pad);
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    const payload = JSON.parse(decoded);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;

    const authClaims =
      payload['https://api.openai.com/auth'] &&
      typeof payload['https://api.openai.com/auth'] === 'object'
        ? payload['https://api.openai.com/auth']
        : {};
    const profileClaims =
      payload['https://api.openai.com/profile'] &&
      typeof payload['https://api.openai.com/profile'] === 'object'
        ? payload['https://api.openai.com/profile']
        : {};

    return {
      ...payload,
      exp: Number.isFinite(Number(payload.exp)) ? Number(payload.exp) : null,
      iat: Number.isFinite(Number(payload.iat)) ? Number(payload.iat) : null,
      chatgpt_account_id: String(
        authClaims.chatgpt_account_id || payload.chatgpt_account_id || ''
      ).trim(),
      chatgpt_plan_type: String(
        authClaims.chatgpt_plan_type || payload.chatgpt_plan_type || ''
      ).trim(),
      email: String(payload.email || profileClaims.email || '').trim(),
    };
  } catch {
    return null;
  }
}

function normalizeExpiresAtMs(rawExpiresAt, rawExpiresIn, accessClaims, idClaims) {
  if (rawExpiresAt !== undefined && rawExpiresAt !== null && rawExpiresAt !== '') {
    if (typeof rawExpiresAt === 'number' && Number.isFinite(rawExpiresAt) && rawExpiresAt > 0) {
      return rawExpiresAt < 1e12 ? Math.round(rawExpiresAt * 1000) : Math.round(rawExpiresAt);
    }
    if (typeof rawExpiresAt === 'string') {
      const asNum = Number(rawExpiresAt.trim());
      if (Number.isFinite(asNum) && asNum > 0) {
        return asNum < 1e12 ? Math.round(asNum * 1000) : Math.round(asNum);
      }
      const parsedDate = Date.parse(rawExpiresAt.trim());
      if (Number.isFinite(parsedDate) && parsedDate > 0) {
        return parsedDate;
      }
    }
  }

  if (rawExpiresIn !== undefined && rawExpiresIn !== null && rawExpiresIn !== '') {
    const secs = Number(rawExpiresIn);
    if (Number.isFinite(secs) && secs > 0) {
      return Date.now() + Math.round(secs * 1000);
    }
  }

  if (accessClaims?.exp && Number.isFinite(accessClaims.exp)) {
    return Math.round(accessClaims.exp * 1000);
  }
  if (idClaims?.exp && Number.isFinite(idClaims.exp)) {
    return Math.round(idClaims.exp * 1000);
  }
  return 0;
}

/**
 * Parse and normalize Codex / ChatGPT OAuth auth bundles in BOTH:
 *   1. Codex CLI `~/.codex/auth.json`: `{ tokens: { access_token, refresh_token, id_token, account_id }, last_refresh }`
 *   2. Flat ChatGPT/LiteLLM format: `{ access_token, refresh_token, id_token, account_id, expires_at }`
 */
export function parseCodexAuthBundle(rawInput) {
  let obj = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw createCodexError(400, 'Codex OAuth 凭据内容不能为空', {
        code: 'INVALID_CODEX_AUTH_BUNDLE',
      });
    }
    obj = parseJsonSafe(trimmed, null);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw createCodexError(400, 'Codex OAuth 凭据必须是有效的 JSON 对象', {
        code: 'INVALID_CODEX_AUTH_BUNDLE',
      });
    }
  } else if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw createCodexError(400, 'Codex OAuth 凭据格式无效，需要 JSON 字符串或对象', {
      code: 'INVALID_CODEX_AUTH_BUNDLE',
    });
  }

  const nestedTokens =
    obj.tokens && typeof obj.tokens === 'object' && !Array.isArray(obj.tokens) ? obj.tokens : null;
  const src = nestedTokens || obj;

  const accessToken = String(
    src.access_token ?? src.accessToken ?? obj.access_token ?? obj.accessToken ?? ''
  ).trim();
  const refreshToken = String(
    src.refresh_token ?? src.refreshToken ?? obj.refresh_token ?? obj.refreshToken ?? ''
  ).trim();
  const idToken = String(
    src.id_token ?? src.idToken ?? obj.id_token ?? obj.idToken ?? ''
  ).trim();

  if (!accessToken && !refreshToken) {
    throw createCodexError(
      400,
      'Codex OAuth 凭据缺少 access_token 或 refresh_token（支持 ~/.codex/auth.json 或扁平 JSON 格式）',
      { code: 'INVALID_CODEX_AUTH_BUNDLE' }
    );
  }

  const accessClaims = accessToken ? decodeJwtPayloadSafe(accessToken) : null;
  const idClaims = idToken ? decodeJwtPayloadSafe(idToken) : null;

  const accountId = String(
    src.account_id ??
      src.accountId ??
      obj.account_id ??
      obj.accountId ??
      accessClaims?.chatgpt_account_id ??
      idClaims?.chatgpt_account_id ??
      ''
  ).trim();

  const planType = String(
    src.plan_type ??
      src.planType ??
      obj.plan_type ??
      obj.planType ??
      accessClaims?.chatgpt_plan_type ??
      idClaims?.chatgpt_plan_type ??
      ''
  ).trim();

  const email = String(
    src.email ?? obj.email ?? idClaims?.email ?? accessClaims?.email ?? ''
  ).trim();

  const expiresAt = normalizeExpiresAtMs(
    src.expires_at ?? src.expiresAt ?? obj.expires_at ?? obj.expiresAt,
    src.expires_in ?? src.expiresIn ?? obj.expires_in ?? obj.expiresIn,
    accessClaims,
    idClaims
  );

  const rawUpdatedAt =
    obj.updated_at ??
    obj.updatedAt ??
    obj.last_refresh ??
    obj.lastRefresh ??
    src.updated_at ??
    src.updatedAt ??
    '';
  let updatedAt = '';
  if (typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0) {
    const ms = rawUpdatedAt < 1e12 ? rawUpdatedAt * 1000 : rawUpdatedAt;
    updatedAt = new Date(ms).toISOString();
  } else if (typeof rawUpdatedAt === 'string' && rawUpdatedAt.trim()) {
    updatedAt = rawUpdatedAt.trim();
  } else {
    updatedAt = new Date().toISOString();
  }

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    id_token: idToken,
    account_id: accountId,
    expires_at: expiresAt,
    plan_type: planType,
    email,
    updated_at: updatedAt,
  };
}

function maskAccountId(accountId = '') {
  const s = String(accountId || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '••••••';
  if (s.length <= 10) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 5)}••••${s.slice(-4)}`;
}

function maskEmail(email = '') {
  const s = String(email || '').trim();
  if (!s || !s.includes('@')) return '';
  const [local, domain] = s.split('@');
  if (!local || !domain) return '';
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}•••@${domain}`;
}

/**
 * Return safe, masked OAuth metadata (NEVER exposes raw tokens or full account_id).
 */
export function summarizeCodexAuthMeta(bundleOrRaw) {
  if (!bundleOrRaw) {
    return {
      configured: false,
      accountIdMasked: '',
      planType: '',
      emailMasked: '',
      expiresAt: null,
      isExpired: false,
      hasRefreshToken: false,
      updatedAt: '',
    };
  }

  let bundle = null;
  try {
    bundle = parseCodexAuthBundle(bundleOrRaw);
  } catch {
    return {
      configured: false,
      accountIdMasked: '',
      planType: '',
      emailMasked: '',
      expiresAt: null,
      isExpired: false,
      hasRefreshToken: false,
      updatedAt: '',
    };
  }

  const expiresAtMs = Number(bundle.expires_at || 0);
  const hasExpiry = Number.isFinite(expiresAtMs) && expiresAtMs > 0;
  return {
    configured: Boolean(bundle.access_token || bundle.refresh_token),
    accountIdMasked: maskAccountId(bundle.account_id),
    planType: bundle.plan_type || '',
    emailMasked: maskEmail(bundle.email),
    expiresAt: hasExpiry ? new Date(expiresAtMs).toISOString() : null,
    isExpired: hasExpiry ? Date.now() >= expiresAtMs : false,
    hasRefreshToken: Boolean(bundle.refresh_token),
    updatedAt: bundle.updated_at || '',
  };
}

// ============================================================================
// PKCE Session Store & Callback Parser
// ============================================================================

function prunePkceSessions(now = Date.now()) {
  for (const [key, entry] of pkceSessions.entries()) {
    if (!entry || entry.expiresAtMs <= now) {
      pkceSessions.delete(key);
    }
  }
  while (pkceSessions.size >= PKCE_MAX_ENTRIES) {
    const oldestKey = pkceSessions.keys().next().value;
    if (!oldestKey) break;
    pkceSessions.delete(oldestKey);
  }
}

export function createCodexOAuthPkceSession(opts = {}) {
  const now = Date.now();
  prunePkceSessions(now);

  const clientId = String(opts.clientId || CODEX_OAUTH_CLIENT_ID).trim();
  const authorizeBase = String(opts.authorizeUrl || CODEX_OAUTH_AUTHORIZE_URL).trim();
  const redirectUri = String(opts.redirectUri || CODEX_OAUTH_REDIRECT_URI).trim();
  const scope = String(opts.scope || CODEX_OAUTH_SCOPE).trim();
  const ttlMs = parseIntClamped(opts.ttlMs, PKCE_SESSION_TTL_MS, 5_000, 3600_000);

  const sessionId = `pkce_${crypto.randomBytes(12).toString('hex')}`;
  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(64).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  const url = new URL(authorizeBase);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', scope);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  url.searchParams.set('id_token_add_organizations', 'true');
  url.searchParams.set('codex_cli_simplified_flow', 'true');
  url.searchParams.set('originator', 'codex_cli_rs');

  const expiresAtMs = now + ttlMs;
  const expiresAt = new Date(expiresAtMs).toISOString();
  const authorizeUrl = url.toString();

  pkceSessions.set(sessionId, {
    sessionId,
    state,
    codeVerifier,
    codeChallenge,
    redirectUri,
    authorizeUrl,
    createdAt: now,
    expiresAtMs,
    expiresAt,
  });

  return {
    sessionId,
    state,
    authorizeUrl,
    redirectUri,
    expiresAt,
  };
}

export function consumeCodexOAuthPkceSession(sessionId = '', expectedState = '') {
  const now = Date.now();
  for (const [key, entry] of pkceSessions.entries()) {
    if (!entry || entry.expiresAtMs <= now) {
      pkceSessions.delete(key);
    }
  }

  const cleanSid = String(sessionId || '').trim();
  const cleanState = String(expectedState || '').trim();

  let entry = cleanSid ? pkceSessions.get(cleanSid) || null : null;
  if (!entry && cleanState) {
    for (const candidate of pkceSessions.values()) {
      if (candidate.state === cleanState) {
        entry = candidate;
        break;
      }
    }
  }

  if (!entry) {
    throw createCodexError(400, 'OAuth PKCE 会话不存在或已过期，请重新发起授权登录', {
      code: 'PKCE_SESSION_EXPIRED',
    });
  }

  if (cleanState && entry.state !== cleanState) {
    throw createCodexError(400, 'OAuth 回调 state 校验不匹配，可能已过期或来自其他授权会话', {
      code: 'PKCE_STATE_MISMATCH',
    });
  }

  pkceSessions.delete(entry.sessionId);
  return {
    sessionId: entry.sessionId,
    state: entry.state,
    codeVerifier: entry.codeVerifier,
    codeChallenge: entry.codeChallenge,
    redirectUri: entry.redirectUri,
    expiresAt: entry.expiresAt,
  };
}

/**
 * Extract OAuth authorization `code` and optional `state` from either:
 *   - Full pasted callback URL (`http://localhost:1455/auth/callback?code=...&state=...`)
 *   - Query string (`?code=...&state=...` or `code=...&state=...`)
 *   - Raw authorization code string
 */
export function extractAuthCodeAndState(callbackInput) {
  const raw = String(callbackInput || '').trim();
  if (!raw) {
    throw createCodexError(400, '请粘贴 OAuth 回调地址或授权码 (code)', {
      code: 'MISSING_AUTH_CODE',
    });
  }

  let params = null;
  if (/^https?:\/\//i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw createCodexError(400, '回调 URL 格式无效', { code: 'INVALID_CALLBACK_URL' });
    }
    params = parsed.searchParams;
    if (!params.get('code') && parsed.hash && parsed.hash.includes('code=')) {
      params = new URLSearchParams(parsed.hash.replace(/^#/, ''));
    }
  } else if (raw.includes('code=') || raw.includes('error=')) {
    const queryStr = raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : raw;
    params = new URLSearchParams(queryStr.replace(/^#/, ''));
  }

  if (params) {
    const oauthError = String(params.get('error') || '').trim();
    if (oauthError) {
      const desc = String(params.get('error_description') || '').trim();
      throw createCodexError(400, `OAuth 授权失败: ${desc || oauthError}`, {
        code: 'OAUTH_CALLBACK_ERROR',
      });
    }
    const code = String(params.get('code') || '').trim();
    const state = String(params.get('state') || '').trim();
    if (!code) {
      throw createCodexError(400, '回调地址中未找到 code 参数', {
        code: 'MISSING_AUTH_CODE',
      });
    }
    return { code, state };
  }

  // Raw authorization code string
  if (/\s/.test(raw)) {
    throw createCodexError(400, '授权码格式无效（包含空白字符），请粘贴完整回调 URL 或纯 code', {
      code: 'INVALID_AUTH_CODE',
    });
  }
  return { code: raw, state: '' };
}

// ============================================================================
// Zero-Dependency HTTP / HTTPS Proxy Tunneling Helpers
// ============================================================================

function parseOptionalProxyUrl(proxyUrl) {
  const clean = String(proxyUrl || '').trim();
  if (!clean) return null;
  const parsed = assertSafeOutboundTargetUrl(clean, { allowPrivateLan: true });
  let proxyAuthHeader = '';
  if (parsed.username || parsed.password) {
    const creds = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
    proxyAuthHeader = `Basic ${Buffer.from(creds, 'utf8').toString('base64')}`;
  }
  return {
    url: parsed,
    isHttps: parsed.protocol === 'https:',
    hostname: parsed.hostname,
    port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
    proxyAuthHeader,
  };
}

function openConnectTunnel(proxyInfo, targetHost, targetPort, { timeoutMs, signal, tlsInsecure }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError(signal.reason));
      return;
    }

    let settled = false;
    let onAbort = null;
    const cleanup = () => {
      if (signal && onAbort) {
        try {
          signal.removeEventListener('abort', onAbort);
        } catch {
          // ignore
        }
        onAbort = null;
      }
    };
    const doneResolve = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const doneReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const transport = proxyInfo.isHttps ? https : http;
    const authority = targetHost.includes(':') ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;
    const connectHeaders = { Host: authority };
    if (proxyInfo.proxyAuthHeader) {
      connectHeaders['Proxy-Authorization'] = proxyInfo.proxyAuthHeader;
    }

    const req = transport.request({
      host: proxyInfo.hostname,
      port: proxyInfo.port,
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
      agent: false,
      ...(proxyInfo.isHttps ? { rejectUnauthorized: !tlsInsecure } : {}),
    });

    req.setTimeout(timeoutMs, () => {
      const err = createCodexError(504, `代理隧道 CONNECT 超时 (>${timeoutMs}ms)`, {
        code: 'PROXY_TIMEOUT',
      });
      req.destroy(err);
      doneReject(err);
    });

    if (signal) {
      onAbort = () => {
        const err = createAbortError(signal.reason);
        req.destroy(err);
        doneReject(err);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('connect', (proxyRes, socket, head) => {
      if (Number(proxyRes.statusCode) !== 200) {
        try {
          socket.destroy();
        } catch {
          // ignore
        }
        doneReject(
          createCodexError(502, `HTTP 代理 CONNECT 隧道建立失败 (HTTP ${proxyRes.statusCode})`, {
            code: 'PROXY_CONNECT_FAILED',
          })
        );
        return;
      }
      if (head && head.length > 0) {
        socket.unshift(head);
      }
      doneResolve(socket);
    });

    req.on('error', (err) => {
      if (isAbortError(err) || err?.statusCode) {
        doneReject(err);
        return;
      }
      doneReject(
        createCodexError(502, `无法连接 HTTP 代理 (${proxyInfo.hostname}:${proxyInfo.port}): ${err?.message || 'proxy error'}`, {
          code: err?.code || 'PROXY_ERROR',
        })
      );
    });

    req.end();
  });
}

async function createOutboundRequest(
  method,
  targetUrl,
  headers,
  { proxyInfo, tlsInsecure, timeoutMs, signal },
  onResponse
) {
  const isHttps = targetUrl.protocol === 'https:';
  const targetPort = Number(targetUrl.port) || (isHttps ? 443 : 80);

  if (!proxyInfo) {
    const transport = isHttps ? https : http;
    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetPort,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method,
        headers,
        agent: false,
        ...(isHttps ? { rejectUnauthorized: !tlsInsecure } : {}),
      },
      onResponse
    );
    return { req, extraSocket: null };
  }

  // HTTP target through HTTP proxy -> standard forward proxy request
  if (!isHttps) {
    const transport = proxyInfo.isHttps ? https : http;
    const fwdHeaders = {
      ...headers,
      host: targetUrl.host,
    };
    if (proxyInfo.proxyAuthHeader) {
      fwdHeaders['Proxy-Authorization'] = proxyInfo.proxyAuthHeader;
    }
    const req = transport.request(
      {
        hostname: proxyInfo.hostname,
        port: proxyInfo.port,
        path: targetUrl.href,
        method,
        headers: fwdHeaders,
        agent: false,
        ...(proxyInfo.isHttps ? { rejectUnauthorized: !tlsInsecure } : {}),
      },
      onResponse
    );
    return { req, extraSocket: null };
  }

  // HTTPS target through HTTP CONNECT tunnel + TLS upgrade
  const rawSocket = await openConnectTunnel(proxyInfo, targetUrl.hostname, targetPort, {
    timeoutMs,
    signal,
    tlsInsecure,
  });

  const tlsSocket = tls.connect({
    socket: rawSocket,
    servername: targetUrl.hostname,
    rejectUnauthorized: !tlsInsecure,
  });

  // Use http.request on the already-TLS-upgraded socket so Node 24 honors createConnection
  // instead of https.request re-opening a direct connection to targetUrl.hostname.
  const req = http.request(
    {
      hostname: targetUrl.hostname,
      port: targetPort,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method,
      headers: {
        ...headers,
        host: targetUrl.host,
      },
      agent: false,
      createConnection: () => tlsSocket,
    },
    onResponse
  );

  return { req, extraSocket: tlsSocket };
}

/**
 * Perform a JSON/text HTTP(S) request with optional HTTP CONNECT proxy tunneling.
 */
export async function requestJsonViaProxy(
  method,
  targetUrlStr,
  {
    headers = {},
    body = undefined,
    proxyUrl = '',
    tlsInsecure = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    totalTimeoutMs = 0,
    signal = null,
    maxBytes = MAX_JSON_RESPONSE_BYTES,
  } = {}
) {
  if (signal?.aborted) {
    throw createAbortError(signal.reason);
  }

  const start = Date.now();
  const upperMethod = String(method || 'GET').toUpperCase();
  const targetUrl = assertSafeOutboundTargetUrl(targetUrlStr, { allowPrivateLan: true });
  const proxyInfo = parseOptionalProxyUrl(proxyUrl);

  const finalHeaders = { ...headers };
  let payload = null;
  if (body !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    payload = typeof body === 'string' ? body : JSON.stringify(body);
    if (!finalHeaders['content-type'] && !finalHeaders['Content-Type']) {
      finalHeaders['content-type'] = 'application/json; charset=utf-8';
    }
    finalHeaders['content-length'] = String(Buffer.byteLength(payload));
  } else {
    delete finalHeaders['content-type'];
    delete finalHeaders['Content-Type'];
    delete finalHeaders['content-length'];
    delete finalHeaders['Content-Length'];
  }

  const reqTimeout = parseIntClamped(timeoutMs, DEFAULT_TIMEOUT_MS, 500, 300_000);
  const effectiveTotalMs =
    Number.isFinite(Number(totalTimeoutMs)) && Number(totalTimeoutMs) > 0
      ? Number(totalTimeoutMs)
      : 0;

  return new Promise(async (resolve, reject) => {
    let settled = false;
    let totalTimer = null;
    let onAbort = null;
    let activeReq = null;
    let activeSocket = null;

    const cleanup = () => {
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = null;
      }
      if (signal && onAbort) {
        try {
          signal.removeEventListener('abort', onAbort);
        } catch {
          // ignore
        }
        onAbort = null;
      }
    };

    const destroyActive = (err) => {
      if (activeReq) {
        try {
          activeReq.destroy(err);
        } catch {
          // ignore
        }
      }
      if (activeSocket) {
        try {
          activeSocket.destroy(err);
        } catch {
          // ignore
        }
      }
    };

    const doneResolve = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const doneReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    try {
      const { req, extraSocket } = await createOutboundRequest(
        upperMethod,
        targetUrl,
        finalHeaders,
        { proxyInfo, tlsInsecure, timeoutMs: reqTimeout, signal },
        (res) => {
          const chunks = [];
          let totalLen = 0;
          res.on('data', (chunk) => {
            totalLen += chunk.length;
            if (totalLen > maxBytes) {
              const err = createCodexError(502, `上游响应体积超过上限 (>${maxBytes} bytes)`, {
                code: 'EMSGSIZE',
              });
              destroyActive(err);
              doneReject(err);
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            doneResolve({
              statusCode: Number(res.statusCode || 0),
              headers: res.headers || {},
              json: parseJsonSafe(text, null),
              text,
              latencyMs: Date.now() - start,
            });
          });
          res.on('error', (err) => {
            if (isAbortError(err) || err?.statusCode) {
              doneReject(err);
              return;
            }
            doneReject(
              createCodexError(502, `读取上游响应失败: ${err?.message || 'stream error'}`, {
                code: err?.code || 'ECONNRESET',
              })
            );
          });
        }
      );

      activeReq = req;
      activeSocket = extraSocket;

      if (effectiveTotalMs > 0) {
        totalTimer = setTimeout(() => {
          const err = createCodexError(504, `请求总超时 (>${effectiveTotalMs}ms)`, {
            code: 'ETIMEDOUT',
          });
          destroyActive(err);
          doneReject(err);
        }, effectiveTotalMs);
      }

      if (signal) {
        onAbort = () => {
          const err = createAbortError(signal.reason);
          destroyActive(err);
          doneReject(err);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      req.setTimeout(reqTimeout, () => {
        const err = createCodexError(504, `请求超时 (>${reqTimeout}ms)`, { code: 'ETIMEDOUT' });
        destroyActive(err);
        doneReject(err);
      });

      req.on('error', (err) => {
        if (isAbortError(err) || err?.statusCode) {
          doneReject(err);
          return;
        }
        doneReject(
          createCodexError(502, `无法连接模型服务: ${err?.message || 'network error'}`, {
            code: err?.code || 'ECONNREFUSED',
          })
        );
      });

      if (payload !== null) {
        req.write(payload);
      }
      req.end();
    } catch (err) {
      doneReject(err);
    }
  });
}

/**
 * Perform a streaming HTTP(S) request (SSE or NDJSON) with optional HTTP CONNECT proxy tunneling.
 */
export async function requestStreamViaProxy(
  targetUrlStr,
  {
    headers = {},
    body = {},
    proxyUrl = '',
    tlsInsecure = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    firstTokenTimeoutMs = DEFAULT_FIRST_TOKEN_TIMEOUT_MS,
    totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
    signal = null,
    mode = 'sse',
    onEvent = () => {},
  } = {}
) {
  if (signal?.aborted) {
    throw createAbortError(signal.reason);
  }

  const start = Date.now();
  const targetUrl = assertSafeOutboundTargetUrl(targetUrlStr, { allowPrivateLan: true });
  const proxyInfo = parseOptionalProxyUrl(proxyUrl);
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  const finalHeaders = {
    accept: mode === 'sse' ? 'text/event-stream, application/json' : 'application/x-ndjson, application/json',
    ...headers,
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
  };

  const reqTimeout = parseIntClamped(timeoutMs, DEFAULT_TIMEOUT_MS, 500, 300_000);
  const effectiveTotalMs = parseIntClamped(
    totalTimeoutMs,
    Math.max(reqTimeout, DEFAULT_TOTAL_TIMEOUT_MS),
    1000,
    600_000
  );
  const effectiveFirstTokenMs =
    firstTokenTimeoutMs === 0 || firstTokenTimeoutMs === null
      ? 0
      : parseIntClamped(firstTokenTimeoutMs, Math.min(reqTimeout, DEFAULT_FIRST_TOKEN_TIMEOUT_MS), 500, 180_000);

  return new Promise(async (resolve, reject) => {
    let settled = false;
    let firstChunkSeen = false;
    let firstTokenTimer = null;
    let totalTimer = null;
    let onAbort = null;
    let activeReq = null;
    let activeSocket = null;

    const clearFirstTokenTimer = () => {
      if (firstTokenTimer) {
        clearTimeout(firstTokenTimer);
        firstTokenTimer = null;
      }
    };

    const cleanup = () => {
      clearFirstTokenTimer();
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = null;
      }
      if (signal && onAbort) {
        try {
          signal.removeEventListener('abort', onAbort);
        } catch {
          // ignore
        }
        onAbort = null;
      }
    };

    const destroyActive = (err) => {
      if (activeReq) {
        try {
          activeReq.destroy(err);
        } catch {
          // ignore
        }
      }
      if (activeSocket) {
        try {
          activeSocket.destroy(err);
        } catch {
          // ignore
        }
      }
    };

    const doneResolve = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const doneReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    try {
      const { req, extraSocket } = await createOutboundRequest(
        'POST',
        targetUrl,
        finalHeaders,
        { proxyInfo, tlsInsecure, timeoutMs: reqTimeout, signal },
        (res) => {
          const statusCode = Number(res.statusCode || 0);
          const contentType = String(res.headers['content-type'] || '').toLowerCase();

          if (
            statusCode < 200 ||
            statusCode >= 300 ||
            (mode === 'sse' &&
              contentType.includes('application/json') &&
              !contentType.includes('event-stream'))
          ) {
            clearFirstTokenTimer();
            const chunks = [];
            let totalLen = 0;
            res.on('data', (chunk) => {
              totalLen += chunk.length;
              if (totalLen <= MAX_JSON_RESPONSE_BYTES) chunks.push(chunk);
            });
            res.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              doneResolve({
                statusCode,
                streamed: false,
                json: parseJsonSafe(text, null),
                text,
                latencyMs: Date.now() - start,
              });
            });
            res.on('error', (err) => {
              doneReject(createCodexError(502, `读取响应失败: ${err?.message || 'stream error'}`));
            });
            return;
          }

          let buffer = '';
          let currentEventName = '';
          let currentDataLines = [];

          const flushSseFrame = () => {
            if (currentDataLines.length === 0) {
              currentEventName = '';
              return;
            }
            const rawData = currentDataLines.join('\n').trim();
            const eventName = currentEventName;
            currentEventName = '';
            currentDataLines = [];
            if (!rawData) return;
            if (rawData === '[DONE]') {
              onEvent({ event: 'done', done: true, raw: rawData, data: null });
              return;
            }
            const parsed = parseJsonSafe(rawData, null);
            if (parsed !== null) {
              onEvent({ event: eventName || parsed.type || '', done: false, raw: rawData, data: parsed });
            }
          };

          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (!firstChunkSeen) {
              firstChunkSeen = true;
              clearFirstTokenTimer();
            }
            buffer += chunk;
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';

            if (mode === 'ndjson') {
              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                const parsed = parseJsonSafe(trimmed, null);
                if (parsed !== null) {
                  onEvent({ event: 'ndjson', done: Boolean(parsed.done), raw: trimmed, data: parsed });
                }
              }
            } else {
              for (const line of lines) {
                if (line === '') {
                  flushSseFrame();
                  continue;
                }
                if (line.startsWith(':')) continue;
                if (line.startsWith('event:')) {
                  currentEventName = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                  currentDataLines.push(line.slice(5).trimStart());
                }
              }
            }
          });

          res.on('end', () => {
            if (buffer.trim()) {
              if (mode === 'ndjson') {
                const parsed = parseJsonSafe(buffer.trim(), null);
                if (parsed !== null) {
                  onEvent({ event: 'ndjson', done: Boolean(parsed.done), raw: buffer.trim(), data: parsed });
                }
              } else {
                for (const line of buffer.split(/\r?\n/)) {
                  if (line.startsWith('event:')) {
                    currentEventName = line.slice(6).trim();
                  } else if (line.startsWith('data:')) {
                    currentDataLines.push(line.slice(5).trimStart());
                  }
                }
                flushSseFrame();
              }
            } else if (mode === 'sse') {
              flushSseFrame();
            }

            doneResolve({
              statusCode,
              streamed: true,
              json: null,
              text: '',
              latencyMs: Date.now() - start,
            });
          });

          res.on('aborted', () => {
            if (!settled) {
              doneReject(createCodexError(502, '上游流式响应被提前中断', { code: 'ECONNRESET' }));
            }
          });

          res.on('error', (err) => {
            if (isAbortError(err) || err?.statusCode) {
              doneReject(err);
              return;
            }
            doneReject(
              createCodexError(502, `流式读取失败: ${err?.message || 'stream error'}`, {
                code: err?.code || 'ECONNRESET',
              })
            );
          });
        }
      );

      activeReq = req;
      activeSocket = extraSocket;

      if (effectiveFirstTokenMs > 0) {
        firstTokenTimer = setTimeout(() => {
          if (!firstChunkSeen) {
            const err = createCodexError(504, `模型首字响应超时 (>${effectiveFirstTokenMs}ms)`, {
              code: 'ETIMEDOUT',
            });
            destroyActive(err);
            doneReject(err);
          }
        }, effectiveFirstTokenMs);
      }

      totalTimer = setTimeout(() => {
        const err = createCodexError(504, `流式请求总超时 (>${effectiveTotalMs}ms)`, {
          code: 'ETIMEDOUT',
        });
        destroyActive(err);
        doneReject(err);
      }, effectiveTotalMs);

      if (signal) {
        onAbort = () => {
          const err = createAbortError(signal.reason);
          destroyActive(err);
          doneReject(err);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      req.setTimeout(reqTimeout, () => {
        const err = createCodexError(504, `流式连接超时 (>${reqTimeout}ms)`, { code: 'ETIMEDOUT' });
        destroyActive(err);
        doneReject(err);
      });

      req.on('error', (err) => {
        if (isAbortError(err) || err?.statusCode) {
          doneReject(err);
          return;
        }
        doneReject(
          createCodexError(502, `无法连接模型服务: ${err?.message || 'network error'}`, {
            code: err?.code || 'ECONNREFUSED',
          })
        );
      });

      req.write(payload);
      req.end();
    } catch (err) {
      doneReject(err);
    }
  });
}

// ============================================================================
// Token Exchange & Single-Flight Auto-Refresh
// ============================================================================

export async function exchangeCodexOAuthCode({
  code,
  codeVerifier,
  redirectUri = CODEX_OAUTH_REDIRECT_URI,
  proxyUrl = '',
  tokenUrl = CODEX_OAUTH_TOKEN_URL,
  clientId = CODEX_OAUTH_CLIENT_ID,
  timeoutMs = 20_000,
  tlsInsecure = false,
  signal = null,
} = {}) {
  const cleanCode = String(code || '').trim();
  const cleanVerifier = String(codeVerifier || '').trim();
  if (!cleanCode) {
    throw createCodexError(400, '缺少 OAuth 授权码 (code)', { code: 'MISSING_AUTH_CODE' });
  }
  if (!cleanVerifier) {
    throw createCodexError(400, '缺少 PKCE code_verifier', { code: 'MISSING_CODE_VERIFIER' });
  }

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: String(clientId || CODEX_OAUTH_CLIENT_ID).trim(),
    code: cleanCode,
    code_verifier: cleanVerifier,
    redirect_uri: String(redirectUri || CODEX_OAUTH_REDIRECT_URI).trim(),
  });

  const res = await requestJsonViaProxy('POST', tokenUrl || CODEX_OAUTH_TOKEN_URL, {
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: form.toString(),
    proxyUrl,
    tlsInsecure,
    timeoutMs,
    signal,
  });

  if (res.statusCode < 200 || res.statusCode >= 300 || !res.json) {
    const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
    throw createCodexError(
      status,
      extractErrorMessage(res.json, res.text, `Codex OAuth Token 换取失败 (HTTP ${res.statusCode})`),
      { code: res.statusCode === 401 || res.statusCode === 400 ? 'OAUTH_EXCHANGE_FAILED' : `HTTP_${res.statusCode}` }
    );
  }

  return parseCodexAuthBundle({
    ...res.json,
    updated_at: new Date().toISOString(),
  });
}

export async function refreshCodexOAuthBundle(
  bundleInput,
  {
    proxyUrl = '',
    tokenUrl = CODEX_OAUTH_TOKEN_URL,
    clientId = CODEX_OAUTH_CLIENT_ID,
    timeoutMs = 20_000,
    tlsInsecure = false,
    signal = null,
  } = {}
) {
  const existing = parseCodexAuthBundle(bundleInput);
  if (!existing.refresh_token) {
    throw createCodexError(401, 'Codex OAuth 凭据缺少 refresh_token，无法自动续期，请重新授权登录', {
      code: 'NO_REFRESH_TOKEN',
    });
  }

  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: String(clientId || CODEX_OAUTH_CLIENT_ID).trim(),
    refresh_token: existing.refresh_token,
  });

  const res = await requestJsonViaProxy('POST', tokenUrl || CODEX_OAUTH_TOKEN_URL, {
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: form.toString(),
    proxyUrl,
    tlsInsecure,
    timeoutMs,
    signal,
  });

  if (res.statusCode < 200 || res.statusCode >= 300 || !res.json) {
    const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
    throw createCodexError(
      status,
      extractErrorMessage(res.json, res.text, `Codex OAuth Token 刷新失败 (HTTP ${res.statusCode})`),
      { code: res.statusCode === 401 || res.statusCode === 400 ? 'OAUTH_REFRESH_FAILED' : `HTTP_${res.statusCode}` }
    );
  }

  const merged = parseCodexAuthBundle({
    access_token: res.json.access_token || existing.access_token,
    refresh_token: res.json.refresh_token || existing.refresh_token,
    id_token: res.json.id_token || existing.id_token,
    account_id: res.json.account_id || undefined,
    plan_type: res.json.plan_type || undefined,
    email: res.json.email || undefined,
    expires_at: res.json.expires_at,
    expires_in: res.json.expires_in,
    updated_at: new Date().toISOString(),
  });

  if (!merged.account_id && existing.account_id) merged.account_id = existing.account_id;
  if (!merged.plan_type && existing.plan_type) merged.plan_type = existing.plan_type;
  if (!merged.email && existing.email) merged.email = existing.email;

  return merged;
}

/**
 * Single-flight auto-refresh helper keyed by `providerId`.
 * Automatically refreshes when `forceRefresh` is true OR `expires_at` is within 5 minutes of now.
 */
export async function ensureFreshCodexBundle({
  providerId = '',
  rawSecret,
  proxyUrl = '',
  onRefreshed = null,
  forceRefresh = false,
  tokenUrl = CODEX_OAUTH_TOKEN_URL,
  clientId = CODEX_OAUTH_CLIENT_ID,
  timeoutMs = 20_000,
  tlsInsecure = false,
  signal = null,
  refreshWindowMs = REFRESH_MARGIN_MS,
  nowMs = undefined,
} = {}) {
  const bundle = parseCodexAuthBundle(rawSecret);
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const margin = Number.isFinite(Number(refreshWindowMs)) ? Number(refreshWindowMs) : REFRESH_MARGIN_MS;
  const nearExpiry = bundle.expires_at > 0 && bundle.expires_at - now <= margin;
  const needsRefresh = Boolean(forceRefresh) || !bundle.access_token || nearExpiry;

  if (!needsRefresh) {
    return { bundle, refreshed: false };
  }

  if (!bundle.refresh_token) {
    if (!forceRefresh && bundle.access_token && (!bundle.expires_at || bundle.expires_at > now)) {
      return { bundle, refreshed: false };
    }
    throw createCodexError(401, 'Codex OAuth Token 已过期且缺少 refresh_token，请重新登录授权', {
      code: 'NO_REFRESH_TOKEN',
      providerId,
    });
  }

  const flightKey = String(providerId || bundle.account_id || 'codex_default').trim();
  const existingFlight = singleFlightRefreshMap.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const refreshPromise = (async () => {
    const newBundle = await refreshCodexOAuthBundle(bundle, {
      proxyUrl,
      tokenUrl,
      clientId,
      timeoutMs,
      tlsInsecure,
      signal,
    });
    if (typeof onRefreshed === 'function') {
      await onRefreshed(JSON.stringify(newBundle), newBundle);
    }
    return { bundle: newBundle, refreshed: true };
  })();

  singleFlightRefreshMap.set(flightKey, refreshPromise);
  try {
    return await refreshPromise;
  } finally {
    if (singleFlightRefreshMap.get(flightKey) === refreshPromise) {
      singleFlightRefreshMap.delete(flightKey);
    }
  }
}

// ============================================================================
// Endpoint Resolution & Direct Codex Responses Inference
// ============================================================================

export function resolveCodexResponsesUrl(rawBaseUrl = '') {
  const trimmed = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return CODEX_RESPONSES_URL;
  const parsed = assertSafeOutboundTargetUrl(trimmed, { allowPrivateLan: true });
  const pathname = parsed.pathname.replace(/\/+$/, '');
  if (/\/codex\/responses$/i.test(pathname) || /\/responses$/i.test(pathname)) {
    return `${parsed.origin}${pathname}`;
  }
  if (/\/codex$/i.test(pathname)) {
    return `${parsed.origin}${pathname}/responses`;
  }
  if (/\/backend-api$/i.test(pathname)) {
    return `${parsed.origin}${pathname}/codex/responses`;
  }
  return `${parsed.origin}${pathname}/backend-api/codex/responses`;
}

export function resolveCodexWhamUsageUrl(rawBaseUrl = '', explicitUsageUrl = '') {
  const explicit = String(explicitUsageUrl || '').trim();
  if (explicit) return explicit;
  const trimmed = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return CODEX_WHAM_USAGE_URL;

  const parsed = assertSafeOutboundTargetUrl(trimmed, { allowPrivateLan: true });
  const host = parsed.hostname.toLowerCase();
  if (host === 'chatgpt.com' || host.endsWith('.chatgpt.com')) {
    return CODEX_WHAM_USAGE_URL;
  }
  const pathname = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\/codex\/responses$/i, '')
    .replace(/\/responses$/i, '')
    .replace(/\/codex$/i, '');
  if (/\/backend-api$/i.test(pathname)) {
    return `${parsed.origin}${pathname}/wham/usage`;
  }
  return `${parsed.origin}${pathname}/backend-api/wham/usage`;
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? String(p.text ?? '') : ''))
      .filter(Boolean)
      .join('\n');
  }
  return String(content ?? '');
}

function normalizeToolCalls(rawToolCalls) {
  if (!Array.isArray(rawToolCalls)) return [];
  const out = [];
  for (let i = 0; i < rawToolCalls.length; i++) {
    const tc = rawToolCalls[i];
    if (!tc || typeof tc !== 'object') continue;
    const fn = tc.function && typeof tc.function === 'object' ? tc.function : {};
    const name = String(fn.name || tc.name || '').trim();
    if (!name) continue;
    let args = fn.arguments !== undefined ? fn.arguments : tc.arguments;
    if (args === undefined || args === null) args = '{}';
    else if (typeof args !== 'string') args = JSON.stringify(args);
    out.push({
      id: String(tc.id || `call_${i}_${crypto.randomBytes(3).toString('hex')}`),
      type: 'function',
      function: { name, arguments: args },
    });
  }
  return out;
}

function normalizeUsage(raw = {}) {
  const promptTokens = Math.max(0, Number(raw.promptTokens || 0) || 0);
  const completionTokens = Math.max(0, Number(raw.completionTokens || 0) || 0);
  const totalTokens = Math.max(promptTokens + completionTokens, Number(raw.totalTokens || 0) || 0);
  const cachedTokens = Math.max(0, Number(raw.cachedTokens || 0) || 0);
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cachedTokens,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    inputTokens: promptTokens,
    outputTokens: completionTokens,
  };
}

export function buildCodexResponsesPayload(req = {}) {
  const rawModel = String(req.model || '').trim();
  const cleanModel = rawModel.replace(/^(?:codex|openai-codex|openai-codex-oauth)\//i, '').trim() || rawModel;

  const instructionsParts = [];
  const inputItems = [];
  const messages = Array.isArray(req.messages) ? req.messages : [];

  for (const m of messages) {
    if (!m || typeof m !== 'object' || typeof m.role !== 'string') continue;
    const role = String(m.role).trim().toLowerCase();

    if (role === 'system' || role === 'developer') {
      const t = extractTextFromContent(m.content).trim();
      if (t) instructionsParts.push(t);
      continue;
    }

    if (role === 'tool') {
      inputItems.push({
        type: 'function_call_output',
        call_id: String(m.tool_call_id || m.toolCallId || 'call_0'),
        output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
      });
      continue;
    }

    if (role === 'assistant') {
      const text = extractTextFromContent(m.content);
      if (text) {
        inputItems.push({
          role: 'assistant',
          content: [{ type: 'output_text', text }],
        });
      }
      const calls = normalizeToolCalls(m.tool_calls || m.toolCalls);
      for (const tc of calls) {
        inputItems.push({
          type: 'function_call',
          call_id: tc.id,
          name: tc.function.name,
          arguments: tc.function.arguments || '{}',
        });
      }
      continue;
    }

    // user
    if (Array.isArray(m.content)) {
      const parts = m.content
        .map((part) => {
          if (!part || typeof part !== 'object') return null;
          if (part.type === 'text') {
            return { type: 'input_text', text: String(part.text ?? '') };
          }
          if (part.type === 'image_url' && part.image_url?.url) {
            return { type: 'input_image', image_url: String(part.image_url.url) };
          }
          return null;
        })
        .filter(Boolean);
      inputItems.push({ role: 'user', content: parts.length > 0 ? parts : [{ type: 'input_text', text: '' }] });
    } else {
      inputItems.push({
        role: 'user',
        content: [{ type: 'input_text', text: String(m.content ?? '') }],
      });
    }
  }

  const instructions = instructionsParts.join('\n\n').trim() || 'You are a helpful assistant.';

  const payload = {
    model: cleanModel,
    instructions,
    input: inputItems,
    store: false,
    stream: true,
  };

  const effort = String(req.reasoningEffort || '').trim().toLowerCase();
  if (effort && ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort)) {
    payload.reasoning = {
      effort: effort === 'minimal' ? 'low' : effort,
      summary: 'auto',
    };
  }

  if (Array.isArray(req.tools) && req.tools.length > 0) {
    const tools = req.tools
      .map((t) => {
        if (t?.type === 'function' && t.function) {
          return {
            type: 'function',
            name: t.function.name,
            description: t.function.description || '',
            parameters: t.function.parameters || { type: 'object', properties: {} },
          };
        }
        return t;
      })
      .filter(Boolean);
    if (tools.length > 0) {
      payload.tools = tools;
    }
  }

  return payload;
}

function buildCodexHeaders(bundle, provider = {}, extra = {}) {
  const headers = {
    Authorization: `Bearer ${bundle.access_token}`,
    'OpenAI-Beta': 'responses=experimental',
    originator: 'codex_cli_rs',
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (bundle.account_id) {
    headers['ChatGPT-Account-Id'] = bundle.account_id;
  }
  const extraFromProvider = sanitizeExtraHeaders(provider.extraHeaders || provider.extra_headers);
  for (const [k, v] of Object.entries(extraFromProvider)) {
    headers[k] = v;
  }
  const extraOverrides = sanitizeExtraHeaders(extra);
  for (const [k, v] of Object.entries(extraOverrides)) {
    headers[k] = v;
  }
  return headers;
}

/**
 * Streaming completion directly against ChatGPT Codex Responses API.
 * Auto-refreshes tokens before expiry and auto-retries ONCE on HTTP 401.
 */
export async function codexOAuthStreamCompletion(provider = {}, rawSecret = '', req = {}, onChunk = null) {
  const requestedModel = String(req.model || '').trim();
  if (!requestedModel) {
    throw createCodexError(400, '缺少 model 参数', { code: 'MISSING_MODEL', providerId: provider.id || '' });
  }

  const emit = (chunk) => {
    if (typeof onChunk === 'function') {
      try {
        onChunk(chunk);
      } catch {
        // isolate consumer callback errors
      }
    }
  };

  const proxyUrl = String(provider.proxyUrl || provider.proxy_url || req.proxyUrl || '').trim();
  const tlsInsecure = Boolean(provider.tlsInsecure ?? provider.tls_insecure ?? false);
  const endpoint = resolveCodexResponsesUrl(provider.baseUrl || provider.base_url || CODEX_RESPONSES_URL);
  const tokenUrl = req.tokenUrl || CODEX_OAUTH_TOKEN_URL;
  const payload = buildCodexResponsesPayload(req);

  const runAttempt = async (bundle) => {
    let content = '';
    let reasoning = '';
    let finishReason = '';
    let actualModel = payload.model || requestedModel;
    let streamError = null;
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
    const toolCallsByIdx = new Map();
    const emittedToolCallIds = new Set();

    const headers = buildCodexHeaders(bundle, provider);

    const handleEvent = ({ event, data }) => {
      if (!data || typeof data !== 'object') return;
      const evtType = String(data.type || event || '');

      if (evtType === 'response.output_text.delta' && typeof data.delta === 'string') {
        content += data.delta;
        emit({ type: 'content', delta: data.delta });
        return;
      }

      if (
        (evtType === 'response.reasoning_summary_text.delta' || evtType === 'response.reasoning.delta') &&
        typeof data.delta === 'string'
      ) {
        reasoning += data.delta;
        emit({ type: 'reasoning', delta: data.delta });
        return;
      }

      if (evtType === 'response.output_item.added' && data.item?.type === 'function_call') {
        const idx = Number.isInteger(data.output_index) ? data.output_index : toolCallsByIdx.size;
        toolCallsByIdx.set(idx, {
          id: String(data.item.call_id || data.item.id || `call_${idx}`),
          type: 'function',
          function: {
            name: String(data.item.name || ''),
            arguments: typeof data.item.arguments === 'string' ? data.item.arguments : '',
          },
        });
        return;
      }

      if (evtType === 'response.function_call_arguments.delta') {
        const idx = Number.isInteger(data.output_index) ? data.output_index : Math.max(0, toolCallsByIdx.size - 1);
        let slot = toolCallsByIdx.get(idx);
        if (!slot) {
          slot = {
            id: String(data.item_id || `call_${idx}`),
            type: 'function',
            function: { name: '', arguments: '' },
          };
          toolCallsByIdx.set(idx, slot);
        }
        if (typeof data.delta === 'string') {
          slot.function.arguments += data.delta;
        }
        return;
      }

      if (evtType === 'response.function_call_arguments.done') {
        const idx = Number.isInteger(data.output_index) ? data.output_index : Math.max(0, toolCallsByIdx.size - 1);
        const slot = toolCallsByIdx.get(idx);
        if (slot && typeof data.arguments === 'string') {
          slot.function.arguments = data.arguments;
        }
        return;
      }

      if (evtType === 'response.output_item.done' && data.item && typeof data.item === 'object') {
        const item = data.item;
        if (item.type === 'function_call') {
          const idx = Number.isInteger(data.output_index) ? data.output_index : toolCallsByIdx.size;
          const argsStr =
            typeof item.arguments === 'string'
              ? item.arguments
              : JSON.stringify(item.arguments ?? {});
          const normalized = {
            id: String(item.call_id || item.id || `call_${idx}`),
            type: 'function',
            function: {
              name: String(item.name || ''),
              arguments: argsStr || '{}',
            },
          };
          toolCallsByIdx.set(idx, normalized);
          if (!emittedToolCallIds.has(normalized.id)) {
            emittedToolCallIds.add(normalized.id);
            emit({ type: 'tool_call', toolCall: normalized });
          }
        } else if (item.type === 'message' && !content && Array.isArray(item.content)) {
          for (const part of item.content) {
            if ((part?.type === 'output_text' || part?.type === 'text') && part.text) {
              const txt = String(part.text);
              content += txt;
              emit({ type: 'content', delta: txt });
            }
          }
        } else if (item.type === 'reasoning' && !reasoning && Array.isArray(item.summary)) {
          for (const s of item.summary) {
            if (s?.text) {
              const txt = String(s.text);
              reasoning += txt;
              emit({ type: 'reasoning', delta: txt });
            }
          }
        }
        return;
      }

      if ((evtType === 'response.completed' || evtType === 'response.done') && data.response) {
        const resp = data.response;
        if (resp.model) actualModel = String(resp.model);
        const u = resp.usage || {};
        usage.promptTokens = Number(u.input_tokens ?? u.prompt_tokens ?? usage.promptTokens) || 0;
        usage.completionTokens = Number(u.output_tokens ?? u.completion_tokens ?? usage.completionTokens) || 0;
        usage.totalTokens = Number(u.total_tokens ?? usage.promptTokens + usage.completionTokens) || 0;
        usage.cachedTokens =
          Number(u.input_tokens_details?.cached_tokens ?? u.cached_tokens ?? usage.cachedTokens) || 0;
        if (resp.status === 'incomplete') finishReason = 'length';

        // Fallback extract output if server skipped delta events
        if (Array.isArray(resp.output)) {
          for (let i = 0; i < resp.output.length; i++) {
            const item = resp.output[i];
            if (!item || typeof item !== 'object') continue;
            if (item.type === 'message' && !content && Array.isArray(item.content)) {
              for (const part of item.content) {
                if ((part?.type === 'output_text' || part?.type === 'text') && part.text) {
                  const txt = String(part.text);
                  content += txt;
                  emit({ type: 'content', delta: txt });
                }
              }
            } else if (item.type === 'function_call' && toolCallsByIdx.size === 0) {
              const normalized = {
                id: String(item.call_id || item.id || `call_${i}`),
                type: 'function',
                function: {
                  name: String(item.name || ''),
                  arguments:
                    typeof item.arguments === 'string'
                      ? item.arguments
                      : JSON.stringify(item.arguments ?? {}),
                },
              };
              toolCallsByIdx.set(i, normalized);
              if (!emittedToolCallIds.has(normalized.id)) {
                emittedToolCallIds.add(normalized.id);
                emit({ type: 'tool_call', toolCall: normalized });
              }
            }
          }
        }
        return;
      }

      if (evtType === 'response.failed' || evtType === 'error') {
        const msg =
          data.response?.error?.message ||
          data.error?.message ||
          data.message ||
          'Codex Responses 流式返回错误';
        streamError = createCodexError(502, String(msg), {
          code: String(data.response?.error?.code || data.error?.code || 'CODEX_STREAM_ERROR'),
          providerId: provider.id || '',
        });
      }
    };

    const res = await requestStreamViaProxy(endpoint, {
      headers,
      body: payload,
      proxyUrl,
      tlsInsecure,
      timeoutMs: req.timeoutMs || DEFAULT_TIMEOUT_MS,
      firstTokenTimeoutMs: req.firstTokenTimeoutMs ?? DEFAULT_FIRST_TOKEN_TIMEOUT_MS,
      totalTimeoutMs: req.totalTimeoutMs || DEFAULT_TOTAL_TIMEOUT_MS,
      signal: req.signal || null,
      mode: 'sse',
      onEvent: handleEvent,
    });

    return { res, content, reasoning, finishReason, actualModel, usage, toolCallsByIdx, streamError };
  };

  let { bundle } = await ensureFreshCodexBundle({
    providerId: provider.id || '',
    rawSecret,
    proxyUrl,
    onRefreshed: req.onRefreshed,
    forceRefresh: false,
    tokenUrl,
    timeoutMs: Math.min(20_000, Number(req.timeoutMs) || 20_000),
    tlsInsecure,
    signal: req.signal || null,
  });

  let attempt = await runAttempt(bundle);

  // Auto-retry ONCE on HTTP 401 (e.g. token_expired) after forcing refresh_token renewal
  if (attempt.res.statusCode === 401 && bundle.refresh_token) {
    const refreshed = await ensureFreshCodexBundle({
      providerId: provider.id || '',
      rawSecret: bundle,
      proxyUrl,
      onRefreshed: req.onRefreshed,
      forceRefresh: true,
      tokenUrl,
      timeoutMs: Math.min(20_000, Number(req.timeoutMs) || 20_000),
      tlsInsecure,
      signal: req.signal || null,
    });
    bundle = refreshed.bundle;
    attempt = await runAttempt(bundle);
  }

  const { res } = attempt;
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
    throw createCodexError(
      status,
      extractErrorMessage(res.json, res.text, `Codex Responses 请求失败 (HTTP ${res.statusCode})`),
      {
        code: res.statusCode === 401 || res.statusCode === 403 ? 'AUTH_FAILED' : `HTTP_${res.statusCode}`,
        providerId: provider.id || '',
      }
    );
  }

  if (attempt.streamError) {
    throw attempt.streamError;
  }

  const collectedCalls = normalizeToolCalls(
    [...attempt.toolCallsByIdx.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v)
  );
  const normalizedUsage = normalizeUsage(attempt.usage);
  if (normalizedUsage.totalTokens > 0) {
    emit({ type: 'usage', usage: normalizedUsage });
  }

  return {
    content: attempt.content,
    reasoning: attempt.reasoning,
    toolCalls: collectedCalls,
    finishReason: attempt.finishReason || (collectedCalls.length > 0 ? 'tool_calls' : 'stop'),
    usage: normalizedUsage,
    model: attempt.actualModel,
    providerId: provider.id || '',
    latencyMs: res.latencyMs,
  };
}

/**
 * Non-streaming completion against ChatGPT Codex Responses API.
 * Uses the mandatory streaming Responses wire endpoint internally and collects the full response.
 */
export async function codexOAuthChatCompletion(provider = {}, rawSecret = '', req = {}) {
  return codexOAuthStreamCompletion(provider, rawSecret, req, null);
}

// ============================================================================
// Official Quota Fetcher (/backend-api/wham/usage)
// ============================================================================

function toIsoResetTime(win) {
  if (!win || typeof win !== 'object') return '';
  if (win.reset_at !== undefined && win.reset_at !== null && win.reset_at !== '') {
    if (typeof win.reset_at === 'number' && Number.isFinite(win.reset_at) && win.reset_at > 0) {
      const ms = win.reset_at < 1e12 ? win.reset_at * 1000 : win.reset_at;
      return new Date(ms).toISOString();
    }
    if (typeof win.reset_at === 'string' && win.reset_at.trim()) {
      return win.reset_at.trim();
    }
  }
  const afterSec = Number(win.reset_after_seconds);
  if (Number.isFinite(afterSec) && afterSec > 0) {
    return new Date(Date.now() + afterSec * 1000).toISOString();
  }
  return '';
}

function normalizeRateLimitWindow(label, win) {
  if (!win || typeof win !== 'object') return null;
  const usedRaw = Number(win.used_percent);
  const usedPercent = Number.isFinite(usedRaw)
    ? Math.round(Math.max(0, Math.min(100, usedRaw)) * 100) / 100
    : null;
  return {
    label,
    usedPercent,
    remainingPercent: usedPercent !== null ? Math.round(Math.max(0, 100 - usedPercent) * 100) / 100 : null,
    limitWindowSeconds: Number(win.limit_window_seconds || 0) || 0,
    resetAfterSeconds: Number(win.reset_after_seconds || 0) || 0,
    resetAt: toIsoResetTime(win),
  };
}

function computeJitteredTtlMs(baseTtlMs, jitterMsOverride) {
  const base = Number.isFinite(Number(baseTtlMs)) && Number(baseTtlMs) >= 0
    ? Number(baseTtlMs)
    : CODEX_QUOTA_MIN_TTL_MS;
  if (jitterMsOverride !== undefined && Number.isFinite(Number(jitterMsOverride))) {
    return Math.max(0, Math.round(base + Number(jitterMsOverride)));
  }
  const jitterRange = Math.round(base * 0.1);
  const offset = Math.round((Math.random() * 2 - 1) * jitterRange);
  return Math.max(1000, base + offset);
}

/**
 * Fetch official ChatGPT / Codex quota from `/backend-api/wham/usage`.
 * Enforces anti-risk-control guardrails:
 *   - 15-minute minimum cache TTL (900s ± 10% jitter)
 *   - 60-second minimum manual refresh cooldown per provider
 *   - 60-minute automatic circuit-breaker backoff on HTTP 429 or 403 (returns stale cache cleanly)
 *   - Never calls refresh_token speculatively; only refreshes within 5m of expiry or on a single 401 retry
 */
export async function fetchCodexWhamQuota(
  provider = {},
  rawSecret = '',
  {
    proxyUrl = '',
    onRefreshed = null,
    usageUrl = '',
    tokenUrl = CODEX_OAUTH_TOKEN_URL,
    timeoutMs = 10_000,
    tlsInsecure = false,
    warningThresholdPct = 80,
    signal = null,
    forceRefresh = false,
    bypassCooldown = false,
    nowMs = undefined,
    cacheTtlMs = undefined,
    jitterMs = undefined,
    cooldownMs = CODEX_QUOTA_COOLDOWN_MS,
    backoffMs = CODEX_QUOTA_BACKOFF_MS,
  } = {}
) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const effectiveCacheKey = String(provider.id || 'codex_default').trim() || 'codex_default';
  const state = codexWhamQuotaGuardMap.get(effectiveCacheKey) || null;
  const effectiveCooldownMs = Number.isFinite(Number(cooldownMs)) && Number(cooldownMs) >= 0
    ? Number(cooldownMs)
    : CODEX_QUOTA_COOLDOWN_MS;
  const effectiveBackoffMs = Number.isFinite(Number(backoffMs)) && Number(backoffMs) > 0
    ? Number(backoffMs)
    : CODEX_QUOTA_BACKOFF_MS;

  // 1) Active circuit-breaker backoff (HTTP 429 / 403) -> NEVER hit upstream until backoff expires
  if (state && !bypassCooldown && state.backoffUntilMs > now) {
    const retryAfterSec = Math.max(1, Math.ceil((state.backoffUntilMs - now) / 1000));
    const backoffUntilIso = new Date(state.backoffUntilMs).toISOString();
    const note = `官方额度接口触发防风控退避 (${state.backoffReason || 'HTTP 429/403'})，将在 ${Math.ceil(retryAfterSec / 60)} 分钟后自动恢复，当前展示缓存数据`;
    if (state.card) {
      return {
        ...state.card,
        cached: true,
        stale: true,
        backoffActive: true,
        backoffUntil: backoffUntilIso,
        antiRiskNote: note,
        details: {
          ...(state.card.details || {}),
          backoffActive: true,
          backoffUntil: backoffUntilIso,
          antiRiskNote: note,
        },
      };
    }
    return {
      providerId: provider.id || '',
      providerName: provider.name || '',
      presetId: provider.presetId || 'openai-codex-oauth',
      protocol: 'openai-codex-oauth',
      mode: 'provider-balance-api',
      adapterId: 'codex-wham-quota',
      status: 'degraded',
      error: note,
      percentUsed: null,
      remaining: null,
      used: null,
      total: 100,
      unit: '%',
      currency: '%',
      resetAt: '',
      cached: false,
      stale: true,
      backoffActive: true,
      backoffUntil: backoffUntilIso,
      antiRiskNote: note,
      details: {
        backoffActive: true,
        backoffUntil: backoffUntilIso,
        antiRiskNote: note,
      },
      fetchedAt: new Date(now).toISOString(),
    };
  }

  // 2) Normal 15-minute TTL cache hit (when not manually forcing refresh)
  if (state?.card && !forceRefresh && !bypassCooldown && now < state.expiresAtMs) {
    return {
      ...state.card,
      cached: true,
      stale: false,
      backoffActive: false,
      cacheExpiresAt: new Date(state.expiresAtMs).toISOString(),
    };
  }

  // 3) 60-second manual refresh cooldown guard
  if (
    state?.card &&
    forceRefresh &&
    !bypassCooldown &&
    effectiveCooldownMs > 0 &&
    now - state.lastAttemptAtMs < effectiveCooldownMs
  ) {
    const remainingSec = Math.max(1, Math.ceil((effectiveCooldownMs - (now - state.lastAttemptAtMs)) / 1000));
    const note = `防风控冷却中（${remainingSec}s 后可再次手动刷新），当前返回缓存额度`;
    return {
      ...state.card,
      cached: true,
      stale: false,
      cooldownActive: true,
      cooldownRemainingSec: remainingSec,
      backoffActive: false,
      antiRiskNote: note,
      details: {
        ...(state.card.details || {}),
        cooldownActive: true,
        cooldownRemainingSec: remainingSec,
        antiRiskNote: note,
      },
    };
  }

  const effectiveProxy = String(proxyUrl || provider.proxyUrl || provider.proxy_url || '').trim();
  const effectiveTlsInsecure = Boolean(tlsInsecure || provider.tlsInsecure || provider.tls_insecure);
  const targetUrl = resolveCodexWhamUsageUrl(provider.baseUrl || provider.base_url || '', usageUrl);

  let { bundle } = await ensureFreshCodexBundle({
    providerId: provider.id || '',
    rawSecret,
    proxyUrl: effectiveProxy,
    onRefreshed,
    forceRefresh: false,
    tokenUrl,
    timeoutMs,
    tlsInsecure: effectiveTlsInsecure,
    signal,
    nowMs: now,
  });

  const doFetch = async (activeBundle) => {
    const headers = {
      Authorization: `Bearer ${activeBundle.access_token}`,
      originator: 'codex_cli_rs',
      Accept: 'application/json',
    };
    if (activeBundle.account_id) {
      headers['ChatGPT-Account-Id'] = activeBundle.account_id;
    }
    return requestJsonViaProxy('GET', targetUrl, {
      headers,
      proxyUrl: effectiveProxy,
      tlsInsecure: effectiveTlsInsecure,
      timeoutMs,
      signal,
    });
  };

  let res = await doFetch(bundle);
  if (res.statusCode === 401 && bundle.refresh_token) {
    const refreshed = await ensureFreshCodexBundle({
      providerId: provider.id || '',
      rawSecret: bundle,
      proxyUrl: effectiveProxy,
      onRefreshed,
      forceRefresh: true,
      tokenUrl,
      timeoutMs,
      tlsInsecure: effectiveTlsInsecure,
      signal,
      nowMs: now,
    });
    bundle = refreshed.bundle;
    res = await doFetch(bundle);
  }

  // 4) Trigger automatic 60-minute circuit-breaker backoff on HTTP 429 or 403 (WAF / rate-limit)
  if (res.statusCode === 429 || res.statusCode === 403) {
    const backoffUntilMs = now + effectiveBackoffMs;
    const backoffUntilIso = new Date(backoffUntilMs).toISOString();
    const reason = `HTTP ${res.statusCode} ${res.statusCode === 429 ? 'Too Many Requests' : 'Forbidden / WAF'}`;
    const note = `官方额度接口触发防风控退避 (${reason})，已自动暂停探测 60 分钟并保留上次缓存数据`;
    codexWhamQuotaGuardMap.set(effectiveCacheKey, {
      card: state?.card || null,
      fetchedAtMs: state?.fetchedAtMs || 0,
      expiresAtMs: state?.expiresAtMs || 0,
      lastAttemptAtMs: now,
      backoffUntilMs,
      backoffStatus: res.statusCode,
      backoffReason: reason,
    });

    if (state?.card) {
      return {
        ...state.card,
        cached: true,
        stale: true,
        backoffActive: true,
        backoffUntil: backoffUntilIso,
        antiRiskNote: note,
        details: {
          ...(state.card.details || {}),
          backoffActive: true,
          backoffUntil: backoffUntilIso,
          antiRiskNote: note,
        },
      };
    }

    return {
      providerId: provider.id || '',
      providerName: provider.name || '',
      presetId: provider.presetId || 'openai-codex-oauth',
      protocol: 'openai-codex-oauth',
      mode: 'provider-balance-api',
      adapterId: 'codex-wham-quota',
      status: 'degraded',
      error: note,
      percentUsed: null,
      remaining: null,
      used: null,
      total: 100,
      unit: '%',
      currency: '%',
      resetAt: '',
      cached: false,
      stale: true,
      backoffActive: true,
      backoffUntil: backoffUntilIso,
      antiRiskNote: note,
      details: {
        backoffActive: true,
        backoffUntil: backoffUntilIso,
        antiRiskNote: note,
      },
      fetchedAt: new Date(now).toISOString(),
    };
  }

  if (res.statusCode < 200 || res.statusCode >= 300 || !res.json || typeof res.json !== 'object') {
    const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
    throw createCodexError(
      status,
      extractErrorMessage(res.json, res.text, `Codex 官方额度查询失败 (HTTP ${res.statusCode})`),
      {
        code: res.statusCode === 401 || res.statusCode === 403 ? 'AUTH_FAILED' : `HTTP_${res.statusCode}`,
        providerId: provider.id || '',
      }
    );
  }

  const data = res.json;
  const planType = String(data.plan_type || bundle.plan_type || '').trim();
  const rateLimit = data.rate_limit && typeof data.rate_limit === 'object' ? data.rate_limit : {};
  const primaryWin = normalizeRateLimitWindow('primary', rateLimit.primary_window);
  const secondaryWin = normalizeRateLimitWindow('secondary', rateLimit.secondary_window);
  const windows = [primaryWin, secondaryWin].filter(Boolean);

  const additionalRateLimits = Array.isArray(data.additional_rate_limits)
    ? data.additional_rate_limits
        .filter((item) => item && typeof item === 'object')
        .map((item) => {
          const rl = item.rate_limit && typeof item.rate_limit === 'object' ? item.rate_limit : {};
          return {
            limitName: String(item.limit_name || item.metered_feature || '').trim(),
            meteredFeature: String(item.metered_feature || '').trim(),
            allowed: rl.allowed !== false,
            limitReached: Boolean(rl.limit_reached),
            windows: [
              normalizeRateLimitWindow('primary', rl.primary_window),
              normalizeRateLimitWindow('secondary', rl.secondary_window),
            ].filter(Boolean),
          };
        })
    : [];

  const creditsRaw = data.credits && typeof data.credits === 'object' ? data.credits : null;
  const credits = creditsRaw
    ? {
        hasCredits: Boolean(creditsRaw.has_credits),
        unlimited: Boolean(creditsRaw.unlimited),
        balance: creditsRaw.balance !== undefined && creditsRaw.balance !== null ? Number(creditsRaw.balance) : null,
      }
    : null;

  const numericPercents = windows
    .map((w) => w.usedPercent)
    .filter((v) => typeof v === 'number' && Number.isFinite(v));
  const percentUsed =
    numericPercents.length > 0
      ? Math.round(Math.max(...numericPercents) * 100) / 100
      : null;
  const remaining =
    percentUsed !== null
      ? Math.round(Math.max(0, 100 - percentUsed) * 100) / 100
      : null;
  const resetAt = primaryWin?.resetAt || secondaryWin?.resetAt || '';

  const warnThreshold = Math.max(1, Math.min(100, Number(warningThresholdPct) || 80));
  const limitReached = Boolean(rateLimit.limit_reached) || rateLimit.allowed === false;
  let status = 'healthy';
  if (limitReached || (percentUsed !== null && percentUsed >= 100)) {
    status = 'exhausted';
  } else if (percentUsed !== null && percentUsed >= warnThreshold) {
    status = 'warning';
  }

  const effectiveTtlMs =
    cacheTtlMs !== undefined
      ? computeJitteredTtlMs(cacheTtlMs, jitterMs !== undefined ? jitterMs : 0)
      : computeJitteredTtlMs(CODEX_QUOTA_MIN_TTL_MS, jitterMs);
  const expiresAtMs = now + effectiveTtlMs;

  const card = {
    providerId: provider.id || '',
    providerName: provider.name || '',
    presetId: provider.presetId || 'openai-codex-oauth',
    protocol: 'openai-codex-oauth',
    mode: 'provider-balance-api',
    adapterId: 'codex-wham-quota',
    status,
    error: '',
    percentUsed,
    remaining,
    used: percentUsed,
    total: 100,
    unit: '%',
    currency: '%',
    resetAt,
    cached: false,
    stale: false,
    backoffActive: false,
    cacheExpiresAt: new Date(expiresAtMs).toISOString(),
    details: {
      planType,
      allowed: rateLimit.allowed !== false,
      limitReached,
      windows,
      additionalRateLimits,
      credits,
      unlimited: Boolean(credits?.unlimited),
    },
    fetchedAt: new Date(now).toISOString(),
  };

  codexWhamQuotaGuardMap.set(effectiveCacheKey, {
    card,
    fetchedAtMs: now,
    expiresAtMs,
    lastAttemptAtMs: now,
    backoffUntilMs: 0,
    backoffStatus: 0,
    backoffReason: '',
  });

  return card;
}
