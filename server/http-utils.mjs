import fs from 'node:fs';
import path from 'node:path';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://fonts.loli.net https://s1.hdslb.com/bfs/static/jinkela/long/font/",
  "font-src 'self' https://fonts.gstatic.com https://gstatic.loli.net https://s1.hdslb.com/bfs/static/jinkela/long/font/ data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self' ws: wss:",
  "frame-src 'self' https://player.bilibili.com https://www.youtube-nocookie.com https://www.youtube.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

const SAFE_HOST_RE = /^[a-z0-9.\-:\[\]]+$/i;
const DANGEROUS_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(String(value ?? ''));
  } catch {
    const err = new Error('Malformed URI encoding');
    err.statusCode = 400;
    throw err;
  }
}

export function isValidHttpUrl(rawUrl, { allowEmpty = true } = {}) {
  const str = String(rawUrl ?? '').trim();
  if (!str) return allowEmpty;
  if (/[\x00-\x1f\x7f\s]/.test(str)) return false;
  try {
    const u = new URL(str);
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key || DANGEROUS_JSON_KEYS.has(key)) continue;
    const rawVal = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(String(value ?? ''))}`];
  parts.push(`Path=${options.path || '/'}`);
  const domain = typeof options.domain === 'string' ? options.domain.trim() : '';
  if (domain && !/[\x00-\x1f\x7f;\s]/.test(domain)) {
    parts.push(`Domain=${domain}`);
  }
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  }
  if (options.httpOnly !== false) {
    parts.push('HttpOnly');
  }
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function appendSetCookie(res, cookieStr) {
  const items = Array.isArray(cookieStr) ? cookieStr.filter(Boolean) : [cookieStr].filter(Boolean);
  if (items.length === 0) return;
  const prev = res.getHeader('Set-Cookie');
  if (!prev) {
    res.setHeader('Set-Cookie', items.length === 1 ? items[0] : items);
  } else if (Array.isArray(prev)) {
    res.setHeader('Set-Cookie', [...prev, ...items]);
  } else {
    res.setHeader('Set-Cookie', [prev, ...items]);
  }
}

export function normalizeIp(addr) {
  if (!addr) return '';
  const str = String(addr).trim();
  if (str.startsWith('::ffff:')) {
    return str.slice(7);
  }
  return str;
}

export function isTrustedProxyIp(directIp, trustedProxyIps = []) {
  if (!directIp || !Array.isArray(trustedProxyIps) || trustedProxyIps.length === 0) {
    return false;
  }
  const normDirect = normalizeIp(directIp);
  return trustedProxyIps.some((ip) => normalizeIp(ip) === normDirect);
}

export function getClientIp(req, trustedProxyIps = []) {
  const directIp = normalizeIp(req.socket?.remoteAddress || '');
  if (isTrustedProxyIp(directIp, trustedProxyIps)) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const candidate = normalizeIp(xff.split(',')[0]);
      if (candidate && !/[\x00-\x1f\x7f\s]/.test(candidate)) {
        return candidate.slice(0, 64);
      }
    }
    const xri = req.headers['x-real-ip'];
    if (typeof xri === 'string' && xri.trim()) {
      const candidate = normalizeIp(xri);
      if (candidate && !/[\x00-\x1f\x7f\s]/.test(candidate)) {
        return candidate.slice(0, 64);
      }
    }
  }
  return directIp || '127.0.0.1';
}

export function isSecureRequest(req, baseUrl = '') {
  if (req.socket?.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (baseUrl && baseUrl.toLowerCase().startsWith('https://')) return true;
  return false;
}

function sanitizeHostHeader(rawHost) {
  const first = String(rawHost || '').split(',')[0].trim();
  if (!first || first.length > 255 || !SAFE_HOST_RE.test(first)) return '';
  return first;
}

export function resolveBaseUrl(req, config, settings = {}) {
  const fromSettings = String(settings.baseUrl || '').trim().replace(/\/+$/, '');
  if (fromSettings && isValidHttpUrl(fromSettings, { allowEmpty: false })) return fromSettings;
  if (config.baseUrl && isValidHttpUrl(config.baseUrl, { allowEmpty: false })) return config.baseUrl;

  const directIp = normalizeIp(req.socket?.remoteAddress || '');
  const trusted = isTrustedProxyIp(directIp, config.trustedProxy?.ips || []);

  const rawProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto =
    rawProto === 'https' || rawProto === 'http'
      ? rawProto
      : req.socket?.encrypted
        ? 'https'
        : 'http';

  const forwardedHost = trusted ? sanitizeHostHeader(req.headers['x-forwarded-host']) : '';
  const reqHost = sanitizeHostHeader(req.headers.host);
  const host = forwardedHost || reqHost || `127.0.0.1:${config.port}`;
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function extractOrigin(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (str.toLowerCase() === 'null') return 'null';
  try {
    const u = new URL(str);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'invalid';
    return u.origin.toLowerCase();
  } catch {
    return 'invalid';
  }
}

/**
 * CSRF Origin / Referer same-origin validation for mutating HTTP requests.
 * - Non-browser callers with neither Origin nor Referer are allowed.
 * - Callers authenticating with explicit X-Admin-Token / Authorization: Bearer (not cookie-only) are allowed.
 * - Any browser request presenting Origin (including "null") or Referer MUST match an allowed same-origin.
 */
export function verifyCsrfOrigin(req, config, settings = {}) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }

  // Non-cookie explicit token auth bypasses browser CSRF risk
  const hasExplicitToken = Boolean(
    (typeof req.headers['x-admin-token'] === 'string' && req.headers['x-admin-token'].trim()) ||
      String(req.headers.authorization || '').startsWith('Bearer ')
  );
  const hasCookie = Boolean(req.headers.cookie);
  if (hasExplicitToken && !hasCookie) {
    return { ok: true };
  }

  const rawOrigin = req.headers.origin;
  const rawReferer = req.headers.referer;
  if (!rawOrigin && !rawReferer) {
    return { ok: true };
  }

  const sourceOrigin = rawOrigin ? extractOrigin(rawOrigin) : extractOrigin(rawReferer);
  if (!sourceOrigin || sourceOrigin === 'null' || sourceOrigin === 'invalid') {
    return { ok: false, reason: 'Invalid or null request origin' };
  }

  const allowedOrigins = new Set();
  const reqHost = sanitizeHostHeader(req.headers.host);
  if (reqHost) {
    allowedOrigins.add(`http://${reqHost}`.toLowerCase());
    allowedOrigins.add(`https://${reqHost}`.toLowerCase());
  }

  const directIp = normalizeIp(req.socket?.remoteAddress || '');
  if (isTrustedProxyIp(directIp, config.trustedProxy?.ips || [])) {
    const fwdHost = sanitizeHostHeader(req.headers['x-forwarded-host']);
    if (fwdHost) {
      allowedOrigins.add(`http://${fwdHost}`.toLowerCase());
      allowedOrigins.add(`https://${fwdHost}`.toLowerCase());
    }
  }

  for (const configured of [config.baseUrl, settings?.baseUrl]) {
    const norm = extractOrigin(configured);
    if (norm && norm !== 'null' && norm !== 'invalid') {
      allowedOrigins.add(norm);
    }
  }

  if (!allowedOrigins.has(sourceOrigin)) {
    return { ok: false, reason: `Cross-origin request blocked (${sourceOrigin})` };
  }
  return { ok: true };
}

export async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    const err = new Error('Request body too large');
    err.statusCode = 413;
    throw err;
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Request body too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw, (key, value) => {
      if (DANGEROUS_JSON_KEYS.has(key)) return undefined;
      return value;
    });
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    const err = new Error('Invalid JSON payload');
    err.statusCode = 400;
    throw err;
  }
}

export function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': API_CSP,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function sendText(res, statusCode, body, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  const isHtml = String(contentType || '').toLowerCase().includes('text/html');
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': isHtml ? HTML_CSP : API_CSP,
    'Content-Type': contentType,
    ...extraHeaders,
  });
  res.end(body);
}

export function sendError(res, statusCode, message, extra = {}) {
  sendJson(res, statusCode, { ok: false, error: message, ...extra });
}

export function sendRedirect(res, location, statusCode = 302) {
  const safeLocation = String(location || '/').replace(/[\r\n\x00]/g, '');
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    Location: safeLocation,
    'Cache-Control': 'no-store',
  });
  res.end();
}

function matchesIfNoneMatch(ifNoneMatchHeader, etag) {
  if (!ifNoneMatchHeader || !etag) return false;
  const raw = String(ifNoneMatchHeader).trim();
  if (!raw) return false;
  if (raw === '*') return true;
  const targetOpaque = etag.replace(/^W\//i, '');
  for (const part of raw.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token === '*') return true;
    // RFC 9110 weak comparison for If-None-Match
    if (token === etag || token.replace(/^W\//i, '') === targetOpaque) {
      return true;
    }
  }
  return false;
}

export function serveStaticFile(res, publicDir, requestRelPath, req = res?.req) {
  const raw = String(requestRelPath || '');
  if (raw.includes('\0') || raw.includes('\\')) {
    sendError(res, 403, 'Forbidden path');
    return true;
  }

  const cleanRel = raw.replace(/^\/+/, '');
  const segments = cleanRel.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '..' || seg === '.' || seg.startsWith('.')) {
      sendError(res, 403, 'Forbidden path');
      return true;
    }
  }

  const resolvedRoot = path.resolve(publicDir);
  const target = path.resolve(resolvedRoot, cleanRel);

  // Strict directory traversal protection
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) {
    sendError(res, 403, 'Forbidden path');
    return true;
  }

  if (!fs.existsSync(target)) {
    return false;
  }

  // Symlink escape protection
  let realRoot;
  let realTarget;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
    realTarget = fs.realpathSync(target);
  } catch {
    return false;
  }
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    sendError(res, 403, 'Forbidden path');
    return true;
  }

  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    return false;
  }

  const ext = path.extname(realTarget).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const mtimeMs = Math.trunc(stat.mtimeMs);
  const etag = `W/"${stat.size.toString(16)}-${mtimeMs.toString(16)}"`;
  const lastModified = stat.mtime.toUTCString();
  // Entry HTML must never stay stale in browser cache; versioned CSS/JS revalidate immediately.
  const cacheControl =
    ext === '.html'
      ? 'no-store, no-cache, must-revalidate'
      : ['.js', '.mjs', '.css'].includes(ext)
        ? 'no-cache'
        : 'public, max-age=3600';

  const method = String(req?.method || 'GET').toUpperCase();
  const reqHeaders = req?.headers && typeof req.headers === 'object' ? req.headers : null;
  if (reqHeaders && (method === 'GET' || method === 'HEAD')) {
    const ifNoneMatch = reqHeaders['if-none-match'];
    const ifModifiedSince = reqHeaders['if-modified-since'];
    let isFresh = false;
    if (ifNoneMatch) {
      isFresh = matchesIfNoneMatch(ifNoneMatch, etag);
    } else if (ifModifiedSince) {
      const imsMs = Date.parse(String(ifModifiedSince));
      if (Number.isFinite(imsMs) && Math.floor(mtimeMs / 1000) * 1000 <= imsMs) {
        isFresh = true;
      }
    }
    if (isFresh) {
      const notModifiedHeaders = {
        ...SECURITY_HEADERS,
        ETag: etag,
        'Last-Modified': lastModified,
        'Cache-Control': cacheControl,
        ...(ext === '.html' ? { Pragma: 'no-cache', 'Content-Security-Policy': HTML_CSP } : {}),
      };
      res.writeHead(304, notModifiedHeaders);
      res.end();
      return true;
    }
  }

  const data = fs.readFileSync(realTarget);
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': data.length,
    ETag: etag,
    'Last-Modified': lastModified,
    'Cache-Control': cacheControl,
    ...(ext === '.html' ? { Pragma: 'no-cache' } : {}),
  };
  if (ext === '.html') {
    headers['Content-Security-Policy'] = HTML_CSP;
  }
  res.writeHead(200, headers);
  res.end(method === 'HEAD' ? undefined : data);
  return true;
}
