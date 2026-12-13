import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {
  normalizeIp,
  resolveBaseUrl,
  sendError,
  sendRedirect,
} from './http-utils.mjs';
import { redactSecrets } from './lib/secret-redaction.mjs';
import { finishSocket } from './socket-close.mjs';

const BASE_HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

const UPGRADE_HANDSHAKE_TIMEOUT_MS = 15 * 1000;
const GATEWAY_ERROR_THROTTLE_MS = 10 * 1000;
const GATEWAY_ERROR_THROTTLE_MAX_KEYS = 512;
const SENSITIVE_QUERY_KEY_RE =
  /(?:^|_|-)(?:token|key|secret|pass|password|passwd|auth|code|sig|signature|jwt|apikey|api_key|access_token|credential)$/i;

const gatewayErrorThrottle = new Map();

export function resetGatewayErrorThrottle() {
  gatewayErrorThrottle.clear();
}

function sanitizeGatewayPath(rawUrl) {
  const raw = String(rawUrl || '/').trim() || '/';
  const normalized = raw.startsWith('/') ? raw : `/${raw}`;
  try {
    const u = new URL(normalized, 'http://gateway.local');
    let mutated = false;
    for (const [k] of [...u.searchParams.entries()]) {
      if (SENSITIVE_QUERY_KEY_RE.test(k)) {
        u.searchParams.set(k, '[REDACTED]');
        mutated = true;
      }
    }
    const rebuilt = mutated ? `${u.pathname}${u.search}` : normalized;
    return redactSecrets(rebuilt).slice(0, 512);
  } catch {
    return redactSecrets(normalized).slice(0, 512);
  }
}

function sanitizeUpstreamUrl(target, fallbackRaw = '') {
  if (target && typeof target === 'object' && target.protocol && target.host) {
    const pathname = target.pathname && target.pathname !== '/' ? target.pathname : '';
    return redactSecrets(`${target.protocol}//${target.host}${pathname}`).slice(0, 256);
  }
  const str = String(fallbackRaw || '').trim();
  if (!str) return '';
  try {
    const parsed = new URL(str);
    const pathname = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    return redactSecrets(`${parsed.protocol}//${parsed.host}${pathname}`).slice(0, 256);
  } catch {
    return redactSecrets(str).slice(0, 256);
  }
}

function extractGatewayClientIp(req) {
  const xff = String(req?.headers?.['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return normalizeIp(xff || req?.socket?.remoteAddress || '');
}

function pruneGatewayThrottle(nowMs) {
  for (const [k, ts] of gatewayErrorThrottle.entries()) {
    if (nowMs - ts >= GATEWAY_ERROR_THROTTLE_MS) {
      gatewayErrorThrottle.delete(k);
    }
  }
  while (gatewayErrorThrottle.size >= GATEWAY_ERROR_THROTTLE_MAX_KEYS) {
    const oldestKey = gatewayErrorThrottle.keys().next().value;
    if (oldestKey === undefined) break;
    gatewayErrorThrottle.delete(oldestKey);
  }
}

function recordGatewayProxyError({
  db,
  req,
  host,
  route,
  target = null,
  useLanAutologin = false,
  statusCode = 502,
  kind = 'http_network',
  errorCode = '',
  errorMessage = '',
  startedAt = Date.now(),
}) {
  if (typeof db?.recordSecurityEvent !== 'function') return null;

  try {
    const nowMs = Date.now();
    const durationMs = Math.max(0, nowMs - (Number(startedAt) || nowMs));
    const safeHost = String(host || '').trim().slice(0, 255);
    const method = String(req?.method || 'GET').trim().toUpperCase().slice(0, 16) || 'GET';
    const safePath = sanitizeGatewayPath(req?.url || '/');
    const safeUpstream = sanitizeUpstreamUrl(target, route?.upstreamUrl || '');
    const cleanErrCode = String(errorCode || '').trim().slice(0, 48);
    const cleanErrMsg = redactSecrets(String(errorMessage || '')).trim().slice(0, 320);
    const code = Math.max(0, Math.round(Number(statusCode || 502)));

    const throttleKey = `${safeHost}|${kind}|${code}|${safePath}|${cleanErrCode}`;
    const lastTs = gatewayErrorThrottle.get(throttleKey);
    if (lastTs !== undefined && nowMs - lastTs < GATEWAY_ERROR_THROTTLE_MS) {
      return null;
    }
    if (gatewayErrorThrottle.size >= GATEWAY_ERROR_THROTTLE_MAX_KEYS) {
      pruneGatewayThrottle(nowMs);
    }
    gatewayErrorThrottle.set(throttleKey, nowMs);

    const bucket = Math.floor(nowMs / GATEWAY_ERROR_THROTTLE_MS);
    const pathHash = crypto
      .createHash('sha1')
      .update(`${method}:${safePath}`)
      .digest('hex')
      .slice(0, 10);
    const errTag = (cleanErrCode || 'http').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'http';
    const dedupeKey = `gateway:${kind}:${safeHost}:${code}:${errTag}:${pathHash}:${bucket}`;

    const isSevere =
      code === 502 ||
      code === 503 ||
      code === 504 ||
      kind === 'http_network' ||
      kind === 'http_stream_error' ||
      kind === 'invalid_upstream' ||
      kind === 'ws_network' ||
      kind === 'ws_invalid_upstream';
    const severity = isSevere ? 'danger' : 'warn';

    let title = `内置反代异常 (${code}) · ${safeHost}`;
    if (kind === 'invalid_upstream' || kind === 'ws_invalid_upstream') {
      title = `内置反代上游配置无效 (${code}) · ${safeHost}`;
    } else if (kind === 'ws_network' || kind === 'ws_rejected') {
      title = `内置反代 WebSocket 握手失败 (${code}) · ${safeHost}`;
    } else if (kind === 'http_network' || kind === 'http_stream_error') {
      title = `内置反代上游连接失败 (${code}) · ${safeHost}`;
    } else if (kind === 'http_upstream_5xx') {
      title = `内置反代上游返回 ${code} · ${safeHost}`;
    }

    const serviceName = String(route?.serviceName || '').trim();
    const meta = {
      kind,
      upstream: safeUpstream,
      serviceName,
      useLanAutologin: Boolean(useLanAutologin),
      errorCode: cleanErrCode,
      errorMessage: cleanErrMsg,
      durationMs,
    };

    const detailParts = [
      cleanErrMsg || `上游返回 HTTP ${code}`,
      cleanErrCode ? `code=${cleanErrCode}` : '',
      safeUpstream ? `upstream=${safeUpstream}` : '',
      serviceName ? `service=${serviceName}` : '',
      `kind=${kind}`,
      `duration=${durationMs}ms`,
    ].filter(Boolean);

    const listener = kind.startsWith('ws_')
      ? useLanAutologin
        ? 'gateway-ws-lan'
        : 'gateway-ws'
      : useLanAutologin
        ? 'gateway-lan'
        : 'gateway';

    const rec = db.recordSecurityEvent({
      dedupeKey,
      category: 'proxy_error',
      source: 'gateway',
      severity,
      host: safeHost,
      listener,
      method,
      path: safePath,
      statusCode: code,
      clientIp: extractGatewayClientIp(req),
      durationMs,
      title,
      detail: redactSecrets(detailParts.join(' · ')).slice(0, 1800),
      upstream: safeUpstream,
      meta,
    });

    // db.recordSecurityEvent currently normalizes unknown sources against a static Set;
    // preserve the exact 'gateway' source column when backed by SQLite.
    if (rec?.inserted && rec.source !== 'gateway' && typeof db?.db?.prepare === 'function') {
      try {
        db.db.prepare("UPDATE security_events SET source = 'gateway' WHERE id = ?").run(rec.id);
        rec.source = 'gateway';
      } catch {
        // ignore if custom mock db without raw sqlite handle
      }
    }

    return rec;
  } catch {
    return null;
  }
}

export function parseRequestHost(req) {
  const rawForwarded = String(req?.headers?.['x-forwarded-host'] || '')
    .split(',')[0]
    .trim();
  const rawHost = rawForwarded || String(req?.headers?.host || '').trim();
  if (!rawHost || rawHost.length > 255 || /[\x00-\x1f\x7f\s/\\@]/.test(rawHost)) {
    return '';
  }

  let hostname = rawHost;
  if (hostname.startsWith('[')) {
    const closeIdx = hostname.indexOf(']');
    if (closeIdx <= 1) return '';
    hostname = hostname.slice(1, closeIdx);
  } else {
    const colonIdx = hostname.lastIndexOf(':');
    if (colonIdx !== -1 && /^\d+$/.test(hostname.slice(colonIdx + 1))) {
      hostname = hostname.slice(0, colonIdx);
    }
  }

  return hostname.toLowerCase().replace(/\.$/, '');
}

export function isExcludedGatewayHost(host) {
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (net.isIP(host) !== 0) return true;
  return false;
}

function extractUrlHostname(rawUrl) {
  const str = String(rawUrl || '').trim();
  if (!str) return '';
  try {
    const u = new URL(str);
    return u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  } catch {
    return '';
  }
}

function collectHubOwnHosts(config, settings = {}) {
  const ownHosts = new Set();
  for (const candidate of [settings?.baseUrl, config?.publicBaseUrl, config?.baseUrl]) {
    const h = extractUrlHostname(candidate);
    if (h) ownHosts.add(h);
  }
  return ownHosts;
}

function resolveHubOrigin(req, config, settings = {}) {
  for (const candidate of [settings?.baseUrl, config?.publicBaseUrl, config?.baseUrl]) {
    const str = String(candidate || '').trim();
    if (!str) continue;
    try {
      const u = new URL(str);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return u.origin;
      }
    } catch {
      // ignore invalid candidate
    }
  }
  return resolveBaseUrl(req, config, settings).replace(/\/+$/, '');
}

function buildOriginalUrl(req, host) {
  const rawProto = String(req?.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
  const rawUrl = String(req?.url || '/');
  const safePath = rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`;
  return `${proto}://${host}${safePath}`;
}

function isBrowserNavigationRequest(req) {
  const method = String(req?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;

  const xrw = String(req?.headers?.['x-requested-with'] || '').trim().toLowerCase();
  if (xrw === 'xmlhttprequest') return false;

  const fetchMode = String(req?.headers?.['sec-fetch-mode'] || '').trim().toLowerCase();
  if (fetchMode === 'cors') return false;

  const accept = String(req?.headers?.accept || '').toLowerCase();
  if (accept.includes('application/json') && !accept.includes('text/html')) {
    return false;
  }

  return true;
}

export function stripHomeNetCookies(cookieHeader) {
  if (!cookieHeader) return '';
  const kept = [];
  for (const part of String(cookieHeader).split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    const key = (eqIdx === -1 ? trimmed : trimmed.slice(0, eqIdx)).trim();
    if (!key || /^homenet_/i.test(key)) continue;
    kept.push(trimmed);
  }
  return kept.join('; ');
}

function collectHopByHopSet(headers, { keepUpgrade = false } = {}) {
  const set = new Set(BASE_HOP_BY_HOP_HEADERS);
  const connVal = headers?.connection;
  if (connVal) {
    const raw = Array.isArray(connVal) ? connVal.join(',') : String(connVal);
    for (const token of raw.split(',')) {
      const name = token.trim().toLowerCase();
      if (name) set.add(name);
    }
  }
  if (keepUpgrade) {
    set.delete('upgrade');
    set.delete('connection');
  }
  return set;
}

function resolveUpstreamPath(target, reqUrl) {
  const raw = String(reqUrl || '/');
  const normalized = raw.startsWith('/') ? raw : `/${raw}`;
  const prefix =
    target.pathname && target.pathname !== '/'
      ? target.pathname.replace(/\/+$/, '')
      : '';
  return `${prefix}${normalized}`;
}

function buildUpstreamHeaders(req, { host, target, useLanAutologin, user, isUpgrade = false }) {
  const hopByHop = collectHopByHopSet(req.headers, { keepUpgrade: isUpgrade });
  const headers = {};

  for (const [rawKey, value] of Object.entries(req.headers || {})) {
    if (value === undefined) continue;
    const key = rawKey.toLowerCase();
    if (key === 'host' || key === 'cookie' || key === 'x-homenet-user') continue;
    if (hopByHop.has(key)) continue;
    headers[key] = value;
  }

  const cleanedCookie = stripHomeNetCookies(req.headers?.cookie);
  if (cleanedCookie) {
    headers.cookie = cleanedCookie;
  }

  headers.host = useLanAutologin ? host : target.host;

  if (isUpgrade) {
    headers.connection = req.headers?.connection || 'Upgrade';
    if (req.headers?.upgrade) {
      headers.upgrade = req.headers.upgrade;
    }
  }

  const rawProto = String(req.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  headers['x-forwarded-proto'] =
    rawProto === 'http' || rawProto === 'https'
      ? rawProto
      : req.socket?.encrypted
        ? 'https'
        : 'http';
  headers['x-forwarded-host'] = host;

  const clientIp = normalizeIp(req.socket?.remoteAddress || '');
  const existingXff = String(req.headers?.['x-forwarded-for'] || '').trim();
  if (existingXff && clientIp) {
    headers['x-forwarded-for'] = `${existingXff}, ${clientIp}`;
  } else if (existingXff || clientIp) {
    headers['x-forwarded-for'] = existingXff || clientIp;
  }

  const cleanUser = String(user?.username || '').replace(/[\r\n\x00]/g, '').trim();
  if (cleanUser) {
    headers['x-homenet-user'] = cleanUser;
  }

  return headers;
}

function filterResponseHeaders(rawHeaders) {
  const hopByHop = collectHopByHopSet(rawHeaders, { keepUpgrade: false });
  const out = {};
  for (const [rawKey, value] of Object.entries(rawHeaders || {})) {
    if (value === undefined) continue;
    const key = rawKey.toLowerCase();
    if (hopByHop.has(key)) continue;
    out[rawKey] = value;
  }
  return out;
}

function resolveGatewayTarget(req, { config, db }) {
  const host = parseRequestHost(req);
  if (isExcludedGatewayHost(host)) return null;

  const settings = typeof db?.getSettings === 'function' ? db.getSettings() : {};
  const hubOwnHosts = collectHubOwnHosts(config, settings);
  if (hubOwnHosts.has(host)) return null;

  const route = typeof db?.getGatewayRoute === 'function' ? db.getGatewayRoute(host) : null;
  if (!route || !route.enabled || route.authMode !== 'gateway') return null;

  const lanAutologinUrl = String(config?.gateway?.lanAutologinUrl || '').trim();
  const useLanAutologin = Boolean(route.useLanAutologin && lanAutologinUrl);
  const rawTargetUrl = useLanAutologin ? lanAutologinUrl : route.upstreamUrl;

  let target = null;
  try {
    const parsed = new URL(rawTargetUrl);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
      target = parsed;
    }
  } catch {
    target = null;
  }

  return { host, route, settings, useLanAutologin, target };
}

function writeUpgradeResponseHeaders(upstreamRes) {
  const lines = [`HTTP/1.1 ${upstreamRes.statusCode || 101} ${upstreamRes.statusMessage || 'Switching Protocols'}`];
  if (Array.isArray(upstreamRes.rawHeaders) && upstreamRes.rawHeaders.length >= 2) {
    for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
      const name = String(upstreamRes.rawHeaders[i] || '').replace(/[\r\n]/g, '');
      const val = String(upstreamRes.rawHeaders[i + 1] || '').replace(/[\r\n]/g, '');
      if (name) lines.push(`${name}: ${val}`);
    }
  } else {
    for (const [name, value] of Object.entries(upstreamRes.headers || {})) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          lines.push(`${name}: ${String(item).replace(/[\r\n]/g, '')}`);
        }
      } else {
        lines.push(`${name}: ${String(value).replace(/[\r\n]/g, '')}`);
      }
    }
  }
  return `${lines.join('\r\n')}\r\n\r\n`;
}

export async function handleServiceGateway(req, res, { config, db, auth }) {
  const match = resolveGatewayTarget(req, { config, db });
  if (!match) return false;

  const { host, route, settings, useLanAutologin, target } = match;
  const user = auth.authenticateRequest(req);

  if (!user) {
    if (isBrowserNavigationRequest(req)) {
      const hubOrigin = resolveHubOrigin(req, config, settings);
      const originalUrl = buildOriginalUrl(req, host);
      const redirectTo = `${hubOrigin}/?next=${encodeURIComponent(originalUrl)}`;
      sendRedirect(res, redirectTo, 302);
      return true;
    }
    sendError(res, 401, 'Authentication required');
    return true;
  }

  if (!target) {
    recordGatewayProxyError({
      db,
      req,
      host,
      route,
      target: null,
      useLanAutologin,
      statusCode: 502,
      kind: 'invalid_upstream',
      errorCode: 'INVALID_UPSTREAM',
      errorMessage: `Invalid upstream configuration for ${host}`,
      startedAt: Date.now(),
    });
    sendError(res, 502, `Invalid upstream configuration for ${host}`);
    return true;
  }

  const startedAt = Date.now();
  let clientAborted = false;
  const transport = target.protocol === 'https:' ? https : http;
  const headers = buildUpstreamHeaders(req, {
    host,
    target,
    useLanAutologin,
    user,
    isUpgrade: false,
  });

  const upstreamReq = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: resolveUpstreamPath(target, req.url),
      method: req.method,
      headers,
      rejectUnauthorized: !route.tlsInsecure,
    },
    (upstreamRes) => {
      const statusCode = upstreamRes.statusCode || 502;
      const outHeaders = filterResponseHeaders(upstreamRes.headers);

      if (statusCode >= 500) {
        recordGatewayProxyError({
          db,
          req,
          host,
          route,
          target,
          useLanAutologin,
          statusCode,
          kind: 'http_upstream_5xx',
          errorCode: `HTTP_${statusCode}`,
          errorMessage: upstreamRes.statusMessage || `Upstream HTTP ${statusCode}`,
          startedAt,
        });
      }

      if (!res.headersSent) {
        res.writeHead(statusCode, outHeaders);
      }

      if (req.method === 'HEAD' || statusCode === 204 || statusCode === 304) {
        upstreamRes.resume();
        if (!res.writableEnded) res.end();
        return;
      }

      upstreamRes.on('error', (err) => {
        if (!clientAborted) {
          recordGatewayProxyError({
            db,
            req,
            host,
            route,
            target,
            useLanAutologin,
            statusCode: statusCode >= 400 ? statusCode : 502,
            kind: 'http_stream_error',
            errorCode: err?.code || 'UPSTREAM_STREAM_ERROR',
            errorMessage: err?.message || 'Upstream response stream error',
            startedAt,
          });
        }
        if (!res.writableEnded) res.destroy();
      });
      res.on('close', () => {
        if (!res.writableEnded) {
          clientAborted = true;
          upstreamReq.destroy();
        }
      });
      upstreamRes.pipe(res);
    }
  );

  upstreamReq.on('error', (err) => {
    if (!clientAborted) {
      const isTimeout =
        err?.code === 'ETIMEDOUT' ||
        err?.code === 'ESOCKETTIMEDOUT' ||
        /timed?\s*out/i.test(String(err?.message || ''));
      recordGatewayProxyError({
        db,
        req,
        host,
        route,
        target,
        useLanAutologin,
        statusCode: isTimeout ? 504 : 502,
        kind: 'http_network',
        errorCode: err?.code || (isTimeout ? 'ETIMEDOUT' : 'UPSTREAM_ERROR'),
        errorMessage: err?.message || 'unreachable',
        startedAt,
      });
    }
    if (!res.headersSent) {
      sendError(res, 502, `Gateway upstream error (${host}): ${err?.message || 'unreachable'}`);
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });

  req.on('aborted', () => {
    clientAborted = true;
    upstreamReq.destroy();
  });

  req.on('error', () => {
    clientAborted = true;
    upstreamReq.destroy();
  });

  const hasBody =
    req.headers['content-length'] !== undefined ||
    req.headers['transfer-encoding'] !== undefined ||
    !['GET', 'HEAD'].includes(String(req.method || 'GET').toUpperCase());

  if (hasBody) {
    req.pipe(upstreamReq);
  } else {
    upstreamReq.end();
  }

  return true;
}

export function upgradeServiceGateway(req, socket, head, { config, db, auth }) {
  const match = resolveGatewayTarget(req, { config, db });
  if (!match) return false;

  const { host, route, useLanAutologin, target } = match;
  const user = auth.authenticateRequest(req);
  if (!user) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    return true;
  }

  if (!target) {
    recordGatewayProxyError({
      db,
      req,
      host,
      route,
      target: null,
      useLanAutologin,
      statusCode: 502,
      kind: 'ws_invalid_upstream',
      errorCode: 'INVALID_UPSTREAM',
      errorMessage: `Invalid WebSocket upstream configuration for ${host}`,
      startedAt: Date.now(),
    });
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    return true;
  }

  const startedAt = Date.now();
  let clientAborted = false;
  const transport = target.protocol === 'https:' ? https : http;
  const headers = buildUpstreamHeaders(req, {
    host,
    target,
    useLanAutologin,
    user,
    isUpgrade: true,
  });

  const upstreamReq = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || undefined,
    path: resolveUpstreamPath(target, req.url),
    method: req.method || 'GET',
    headers,
    rejectUnauthorized: !route.tlsInsecure,
  });

  upstreamReq.setTimeout(UPGRADE_HANDSHAKE_TIMEOUT_MS, () => {
    upstreamReq.destroy(new Error('Upstream WebSocket handshake timed out'));
  });

  upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    upstreamReq.setTimeout(0);
    upstreamSocket.setTimeout(0);
    socket.setTimeout(0);

    socket.write(writeUpgradeResponseHeaders(upstreamRes));
    if (upstreamHead && upstreamHead.length > 0) {
      socket.write(upstreamHead);
    }
    if (head && head.length > 0) {
      upstreamSocket.write(head);
    }

    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);

    upstreamSocket.on('error', () => socket.destroy());
    socket.on('error', () => upstreamSocket.destroy());
    socket.on('close', (hadError) => {
      if (hadError) upstreamSocket.destroy();
      else finishSocket(upstreamSocket);
    });
    upstreamSocket.on('close', (hadError) => {
      if (hadError) socket.destroy();
      else finishSocket(socket);
    });
  });

  upstreamReq.on('response', (upstreamRes) => {
    const code = upstreamRes.statusCode || 502;
    const msg = upstreamRes.statusMessage || 'Upgrade Rejected';
    if (code >= 400) {
      recordGatewayProxyError({
        db,
        req,
        host,
        route,
        target,
        useLanAutologin,
        statusCode: code,
        kind: 'ws_rejected',
        errorCode: `WS_HTTP_${code}`,
        errorMessage: `WebSocket upgrade rejected: HTTP ${code} ${msg}`,
        startedAt,
      });
    }
    if (!socket.destroyed && socket.writable) {
      socket.end(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`);
    }
    upstreamRes.resume();
  });

  upstreamReq.on('error', (err) => {
    if (!clientAborted) {
      const isTimeout =
        err?.code === 'ETIMEDOUT' ||
        err?.code === 'ESOCKETTIMEDOUT' ||
        /timed?\s*out/i.test(String(err?.message || ''));
      recordGatewayProxyError({
        db,
        req,
        host,
        route,
        target,
        useLanAutologin,
        statusCode: isTimeout ? 504 : 502,
        kind: 'ws_network',
        errorCode: err?.code || (isTimeout ? 'ETIMEDOUT' : 'WS_UPSTREAM_ERROR'),
        errorMessage: err?.message || 'WebSocket upstream unreachable',
        startedAt,
      });
    }
    if (!socket.destroyed && socket.writable) {
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    } else {
      socket.destroy();
    }
  });

  socket.on('error', () => {
    clientAborted = true;
    upstreamReq.destroy();
  });

  upstreamReq.end();
  return true;
}
