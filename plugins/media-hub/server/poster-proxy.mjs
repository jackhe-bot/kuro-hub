/**
 * Media Hub — Same-Origin Signed Poster Proxy & Disk LRU Cache
 *
 * Prevents open-proxy SSRF, leaks zero upstream credentials to browsers,
 * bypasses Douban hotlink Referer blocks, enforces strict MIME & size limits,
 * and gracefully falls back to an inline SVG placeholder on upstream outage.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { assertSafeOutboundTargetUrl } from '../../../server/adapters/dsh.mjs';
import { SECURITY_HEADERS, sendJson } from '../../../server/http-utils.mjs';
import { fetchWithTimeout, normalizeBaseUrl } from './adapters/http-client.mjs';
import {
  evictPosterCacheLru,
  getPosterCacheMeta,
  touchPosterCacheMeta,
  upsertPosterCacheMeta,
} from './store.mjs';

export const PLACEHOLDER_POSTER_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 450" width="300" height="450" role="img" aria-label="Media Poster Placeholder">',
  '  <defs>',
  '    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
  '      <stop offset="0%" stop-color="#161b26"/>',
  '      <stop offset="55%" stop-color="#1f2738"/>',
  '      <stop offset="100%" stop-color="#10141d"/>',
  '    </linearGradient>',
  '    <linearGradient id="glass" x1="0" y1="0" x2="0" y2="1">',
  '      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.14"/>',
  '      <stop offset="100%" stop-color="#ffffff" stop-opacity="0.03"/>',
  '    </linearGradient>',
  '    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">',
  '      <stop offset="0%" stop-color="#60a5fa" stop-opacity="0.65"/>',
  '      <stop offset="100%" stop-color="#a78bfa" stop-opacity="0.45"/>',
  '    </linearGradient>',
  '  </defs>',
  '  <rect width="300" height="450" rx="16" fill="url(#bg)"/>',
  '  <rect x="18" y="18" width="264" height="414" rx="14" fill="url(#glass)" stroke="#ffffff" stroke-opacity="0.10" stroke-width="1.2"/>',
  '  <g fill="#ffffff" fill-opacity="0.10">',
  '    <rect x="30" y="34" width="12" height="18" rx="3"/>',
  '    <rect x="30" y="66" width="12" height="18" rx="3"/>',
  '    <rect x="30" y="98" width="12" height="18" rx="3"/>',
  '    <rect x="30" y="334" width="12" height="18" rx="3"/>',
  '    <rect x="30" y="366" width="12" height="18" rx="3"/>',
  '    <rect x="30" y="398" width="12" height="18" rx="3"/>',
  '    <rect x="258" y="34" width="12" height="18" rx="3"/>',
  '    <rect x="258" y="66" width="12" height="18" rx="3"/>',
  '    <rect x="258" y="98" width="12" height="18" rx="3"/>',
  '    <rect x="258" y="334" width="12" height="18" rx="3"/>',
  '    <rect x="258" y="366" width="12" height="18" rx="3"/>',
  '    <rect x="258" y="398" width="12" height="18" rx="3"/>',
  '  </g>',
  '  <circle cx="150" cy="202" r="44" fill="url(#accent)" fill-opacity="0.24" stroke="#93c5fd" stroke-opacity="0.45" stroke-width="1.5"/>',
  '  <polygon points="139,183 171,202 139,221" fill="#e2e8f0" fill-opacity="0.88"/>',
  '  <rect x="92" y="274" width="116" height="8" rx="4" fill="#cbd5e1" fill-opacity="0.22"/>',
  '  <rect x="114" y="294" width="72" height="6" rx="3" fill="#94a3b8" fill-opacity="0.16"/>',
  '</svg>',
].join('\n');

const VALID_SOURCE_KINDS = new Set(['tmdb', 'douban', 'emby', 'mp', 'web']);

const TARGET_VALIDATORS = Object.freeze({
  tmdb: /^(w\d+|original)\/[A-Za-z0-9._-]+$/,
  douban: /^img([1-9])\.doubanio\.com\/[A-Za-z0-9/_.-]+$/,
  emby: /^[A-Za-z0-9_-]{1,64}$/,
  mp: /^\/[A-Za-z0-9/_.-]+$/,
});

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);

const MAX_POSTER_BYTES = 4 * 1024 * 1024;
const POSTER_CACHE_TTL_MS = 7 * 86400 * 1000;
const POSTER_UPSTREAM_TIMEOUT_MS = 5000;
const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const HMAC_KEY_CACHE = new Map();
let processFallbackKey = null;

function getProcessFallbackKey() {
  if (!processFallbackKey) {
    processFallbackKey = crypto.randomBytes(32);
  }
  return processFallbackKey;
}

/**
 * Read or lazily generate a 32-byte HMAC signing key stored in `<baseDir>/.poster-hmac.key` (0o600).
 * Falls back to a process-scoped ephemeral key when `baseDir` is empty.
 */
export function getOrCreatePosterHmacKey(baseDir) {
  const dirStr = String(baseDir || '').trim();
  if (!dirStr) {
    return getProcessFallbackKey();
  }
  const resolvedDir = path.resolve(dirStr);
  const cached = HMAC_KEY_CACHE.get(resolvedDir);
  if (cached && Buffer.isBuffer(cached) && cached.length === 32) {
    return cached;
  }

  fs.mkdirSync(resolvedDir, { recursive: true });
  const keyFile = path.join(resolvedDir, '.poster-hmac.key');

  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      try {
        fs.chmodSync(keyFile, 0o600);
      } catch {
        // Windows / non-POSIX filesystems ignore chmod
      }
      const buf = Buffer.from(raw, 'hex');
      HMAC_KEY_CACHE.set(resolvedDir, buf);
      return buf;
    }
  }

  const hex = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyFile, `${hex}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(keyFile, 0o600);
  } catch {
    // ignore on Windows
  }
  const buf = Buffer.from(hex, 'hex');
  HMAC_KEY_CACHE.set(resolvedDir, buf);
  return buf;
}

function validateWebImageUrl(rawUrl) {
  const tgt = String(rawUrl || '').trim();
  if (!tgt || tgt.length > 1024) {
    return { ok: false, reason: 'invalid_web_url_length' };
  }
  if (/[\r\n\0\\\s]/.test(tgt)) {
    return { ok: false, reason: 'unsafe_target' };
  }
  let parsed;
  try {
    parsed = new URL(tgt);
  } catch {
    return { ok: false, reason: 'invalid_web_url' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'https_required' };
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    return { ok: false, reason: 'unsafe_web_url' };
  }
  try {
    assertSafeOutboundTargetUrl(parsed.toString(), { allowPrivateLan: false });
  } catch {
    return { ok: false, reason: 'ssrf_blocked' };
  }
  return { ok: true, sourceKind: 'web', target: parsed.toString() };
}

function validateStructuredSource(sourceKind, target) {
  const kind = String(sourceKind || '').trim();
  const tgt = String(target || '').trim();
  if (!VALID_SOURCE_KINDS.has(kind)) {
    return { ok: false, reason: 'invalid_source_kind' };
  }
  if (!tgt) {
    return { ok: false, reason: 'empty_target' };
  }
  if (kind === 'web') {
    return validateWebImageUrl(tgt);
  }
  if (/[\r\n\0\\]/.test(tgt) || tgt.includes('..') || tgt.includes('://')) {
    return { ok: false, reason: 'unsafe_target' };
  }
  const validator = TARGET_VALIDATORS[kind];
  if (!validator || !validator.test(tgt)) {
    return { ok: false, reason: 'invalid_target_format' };
  }
  return { ok: true, sourceKind: kind, target: tgt };
}

function computePosterHmac(keyBuf, srcB64, expStr) {
  return crypto.createHmac('sha256', keyBuf).update(`${srcB64}.${expStr}`).digest();
}

/**
 * Build a same-origin HMAC-signed poster proxy URL.
 */
export function signPosterUrl({ baseDir = '', sourceKind, target, ttlSec = 86400 } = {}) {
  const check = validateStructuredSource(sourceKind, target);
  if (!check.ok) {
    throw new Error(`Invalid poster source (${check.reason}): ${String(sourceKind || '')}`);
  }
  const keyBuf = getOrCreatePosterHmacKey(baseDir);
  const srcB64 = Buffer.from(`${check.sourceKind}:${check.target}`, 'utf8').toString('base64url');
  const ttl = Math.max(1, Math.floor(Number(ttlSec) || 86400));
  const exp = String(Math.floor(Date.now() / 1000) + ttl);
  const sig = computePosterHmac(keyBuf, srcB64, exp).toString('hex');
  return `/api/media-hub/poster?src=${encodeURIComponent(srcB64)}&exp=${exp}&sig=${sig}`;
}

/**
 * Safely sign a public HTTPS web image URL for same-origin proxy delivery.
 * Returns `''` if the URL is invalid, non-HTTPS, has credentials, or points to a private/loopback host.
 */
export function signWebImageUrl({ baseDir = '', imageUrl = '', ttlSec = 86400 } = {}) {
  const check = validateWebImageUrl(imageUrl);
  if (!check.ok) {
    return '';
  }
  try {
    return signPosterUrl({
      baseDir,
      sourceKind: 'web',
      target: check.target,
      ttlSec,
    });
  } catch {
    return '';
  }
}

/**
 * Verify poster proxy query parameters using constant-time HMAC comparison,
 * expiry check, and strict structured-source validation.
 */
export function verifyPosterToken({
  baseDir = '',
  src,
  exp,
  sig,
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  const srcStr = String(src || '').trim();
  const expStr = String(exp || '').trim();
  const sigStr = String(sig || '').trim().toLowerCase();

  if (!srcStr || !expStr || !sigStr) {
    return { ok: false, reason: 'missing_params' };
  }
  if (!/^[A-Za-z0-9_-]{4,1536}$/.test(srcStr)) {
    return { ok: false, reason: 'invalid_src_encoding' };
  }
  if (!/^\d{1,12}$/.test(expStr)) {
    return { ok: false, reason: 'invalid_exp' };
  }
  if (!/^[0-9a-f]{64}$/.test(sigStr)) {
    return { ok: false, reason: 'invalid_sig_format' };
  }

  const keyBuf = getOrCreatePosterHmacKey(baseDir);
  const expectedBuf = computePosterHmac(keyBuf, srcStr, expStr);
  const providedBuf = Buffer.from(sigStr, 'hex');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const expNum = Number(expStr);
  if (!Number.isFinite(expNum) || expNum < Number(nowSec)) {
    return { ok: false, reason: 'expired' };
  }

  let decoded = '';
  try {
    decoded = Buffer.from(srcStr, 'base64url').toString('utf8');
  } catch {
    return { ok: false, reason: 'decode_failed' };
  }

  if (/[\r\n\0\\]/.test(decoded)) {
    return { ok: false, reason: 'unsafe_payload' };
  }

  const colonIdx = decoded.indexOf(':');
  if (colonIdx <= 0) {
    return { ok: false, reason: 'missing_source_prefix' };
  }

  const sourceKind = decoded.slice(0, colonIdx);
  const target = decoded.slice(colonIdx + 1);
  if (sourceKind !== 'web' && (decoded.includes('..') || decoded.includes('://'))) {
    return { ok: false, reason: 'unsafe_payload' };
  }
  return validateStructuredSource(sourceKind, target);
}

function matchesIfNoneMatch(ifNoneMatchHeader, etag) {
  if (!ifNoneMatchHeader || !etag) return false;
  const raw = String(ifNoneMatchHeader).trim();
  if (!raw) return false;
  if (raw === '*') return true;
  const cleanTarget = etag.replace(/^W\//i, '');
  for (const part of raw.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token === '*') return true;
    if (token === etag || token.replace(/^W\//i, '') === cleanTarget) {
      return true;
    }
  }
  return false;
}

function sendPlaceholderSvg(res, reason = 'upstream_unavailable') {
  const buf = Buffer.from(PLACEHOLDER_POSTER_SVG, 'utf8');
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'",
    'X-Media-Hub-Poster-Fallback': String(reason || 'fallback'),
  });
  res.end(buf);
}

function resolveServiceBaseUrl(config, service) {
  if (!config || typeof config !== 'object') return '';
  if (service === 'emby') {
    return normalizeBaseUrl(
      config.emby?.baseUrl ||
        config.emby?.url ||
        config.endpoints?.emby?.baseUrl ||
        config.endpoints?.emby?.url ||
        config.embyUrl ||
        ''
    );
  }
  if (service === 'mp') {
    return normalizeBaseUrl(
      config.moviepilot?.baseUrl ||
        config.moviepilot?.url ||
        config.mp?.baseUrl ||
        config.mp?.url ||
        config.endpoints?.moviepilot?.baseUrl ||
        config.endpoints?.moviepilot?.url ||
        config.moviepilotUrl ||
        ''
    );
  }
  return '';
}

async function resolveServiceToken(config, service, resolveSecret) {
  const cfg = config && typeof config === 'object' ? config : {};
  const candidates =
    service === 'emby'
      ? [
          cfg.emby?.apiKeyRef,
          cfg.emby?.secretRef,
          cfg.emby?.tokenRef,
          cfg.endpoints?.emby?.secretRef,
          cfg.endpoints?.emby?.apiKeyRef,
          cfg.emby?.apiKey,
          cfg.embyApiKey,
          'vault://media_emby_api_key',
          'media_emby_api_key',
          'vault://emby_api',
          'emby_api',
        ]
      : [
          cfg.moviepilot?.apiKeyRef,
          cfg.moviepilot?.secretRef,
          cfg.moviepilot?.tokenRef,
          cfg.mp?.apiKeyRef,
          cfg.mp?.secretRef,
          cfg.endpoints?.moviepilot?.secretRef,
          cfg.moviepilot?.apiKey,
          cfg.mp?.apiKey,
          cfg.moviepilotApiKey,
          'vault://media_mp_token',
          'media_mp_token',
          'vault://moviepilot_api',
          'moviepilot_api',
          'mp_api',
        ];

  for (const raw of candidates) {
    const val = String(raw || '').trim();
    if (!val) continue;
    if (typeof resolveSecret === 'function') {
      if (
        val.startsWith('vault://') ||
        val === 'media_emby_api_key' ||
        val === 'media_mp_token' ||
        val === 'emby_api' ||
        val === 'moviepilot_api' ||
        val === 'mp_api'
      ) {
        const resolved = await resolveSecret(val);
        if (resolved) return String(resolved).trim();
        continue;
      }
      // If candidate looks like a vault key ref field (not a raw token), try resolveSecret first
      if (val === cfg.emby?.apiKeyRef || val === cfg.emby?.secretRef || val === cfg.moviepilot?.apiKeyRef || val === cfg.moviepilot?.secretRef) {
        const resolved = await resolveSecret(val);
        if (resolved) return String(resolved).trim();
        continue;
      }
    }
    if (!val.startsWith('vault://')) {
      return val;
    }
  }
  return '';
}

function buildUpstreamSpec({ sourceKind, target, config, token }) {
  if (sourceKind === 'tmdb') {
    return {
      ok: true,
      url: `https://image.tmdb.org/t/p/${target}`,
      allowPrivateLan: false,
      headers: {
        'User-Agent': DESKTOP_USER_AGENT,
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8',
      },
      authHeaderNames: [],
    };
  }
  if (sourceKind === 'douban') {
    return {
      ok: true,
      url: `https://${target}`,
      allowPrivateLan: false,
      headers: {
        Referer: 'https://movie.douban.com/',
        'User-Agent': DESKTOP_USER_AGENT,
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8',
      },
      authHeaderNames: [],
    };
  }
  if (sourceKind === 'emby') {
    const base = resolveServiceBaseUrl(config, 'emby');
    if (!base) return { ok: false, reason: 'emby_unconfigured' };
    const headers = {
      'User-Agent': DESKTOP_USER_AGENT,
      Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8',
    };
    if (token) {
      headers['X-Emby-Token'] = token;
    }
    return {
      ok: true,
      url: `${base}/Items/${target}/Images/Primary?maxWidth=480&quality=85`,
      allowPrivateLan: true,
      headers,
      authHeaderNames: ['X-Emby-Token'],
    };
  }
  if (sourceKind === 'mp') {
    const base = resolveServiceBaseUrl(config, 'mp');
    if (!base) return { ok: false, reason: 'mp_unconfigured' };
    const headers = {
      'User-Agent': DESKTOP_USER_AGENT,
      Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8',
    };
    if (token) {
      headers['X-API-KEY'] = token;
    }
    return {
      ok: true,
      url: `${base}${target}`,
      allowPrivateLan: true,
      headers,
      authHeaderNames: ['X-API-KEY'],
    };
  }
  if (sourceKind === 'web') {
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      return { ok: false, reason: 'invalid_web_url' };
    }
    const host = parsed.hostname.toLowerCase();
    const referer = host.endsWith('doubanio.com')
      ? 'https://movie.douban.com/'
      : host.endsWith('hdslb.com')
        ? 'https://www.bilibili.com/'
        : `${parsed.origin}/`;
    return {
      ok: true,
      url: parsed.toString(),
      allowPrivateLan: false,
      headers: {
        Referer: referer,
        'User-Agent': DESKTOP_USER_AGENT,
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8',
      },
      authHeaderNames: [],
    };
  }
  return { ok: false, reason: 'unsupported_source' };
}

function isRedirectStatus(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Handle GET /api/media-hub/poster?src=...&exp=...&sig=...
 */
export async function handlePosterProxyRequest({
  req,
  res,
  url,
  pluginCtx = {},
  config = {},
  resolveSecret,
  fetchImpl = globalThis.fetch,
} = {}) {
  let urlObj;
  if (url instanceof URL) {
    urlObj = url;
  } else {
    try {
      urlObj = new URL(String(url || req?.url || '/'), 'http://127.0.0.1');
    } catch {
      sendJson(res, 403, { ok: false, error: '无效的海报代理请求', reason: 'malformed_url' });
      return;
    }
  }

  const baseDir = String(pluginCtx?.storage?.baseDir || '').trim();
  const sqliteDb = pluginCtx?.pluginDb || null;

  const src = urlObj.searchParams.get('src') || '';
  const exp = urlObj.searchParams.get('exp') || '';
  const sig = urlObj.searchParams.get('sig') || '';

  const verified = verifyPosterToken({ baseDir, src, exp, sig });
  if (!verified.ok) {
    sendJson(res, 403, {
      ok: false,
      error: '海报签名校验失败或已过期',
      reason: verified.reason,
    });
    return;
  }

  const { sourceKind, target } = verified;
  const cacheHash = crypto
    .createHash('sha256')
    .update(`${sourceKind}:${target}`)
    .digest('hex');

  const cacheDir = baseDir ? path.join(path.resolve(baseDir), 'poster-cache') : '';
  const cacheFilePath = cacheDir ? path.join(cacheDir, `${cacheHash}.bin`) : '';

  // 1. Check local disk cache first
  if (cacheFilePath && fs.existsSync(cacheFilePath)) {
    try {
      const stat = fs.statSync(cacheFilePath);
      const meta = sqliteDb ? getPosterCacheMeta(sqliteDb, cacheHash) : null;
      const fetchedAt = meta?.fetchedAt || Math.trunc(stat.mtimeMs);
      const isFresh = stat.isFile() && stat.size > 0 && Date.now() - fetchedAt < POSTER_CACHE_TTL_MS;

      if (isFresh) {
        const mimeType =
          meta?.mimeType && ALLOWED_IMAGE_MIMES.has(meta.mimeType)
            ? meta.mimeType
            : 'image/jpeg';
        const etag = meta?.etag || `"${cacheHash.slice(0, 16)}"`;
        if (sqliteDb) {
          touchPosterCacheMeta(sqliteDb, cacheHash);
        }

        const ifNoneMatch = req?.headers?.['if-none-match'];
        if (matchesIfNoneMatch(ifNoneMatch, etag)) {
          res.writeHead(304, {
            ...SECURITY_HEADERS,
            ETag: etag,
            'Cache-Control': 'private, max-age=86400',
            'Content-Security-Policy': "default-src 'none'",
          });
          res.end();
          return;
        }

        const cachedBuf = fs.readFileSync(cacheFilePath);
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': mimeType,
          'Content-Length': cachedBuf.length,
          ETag: etag,
          'Cache-Control': 'private, max-age=86400',
          'Content-Security-Policy': "default-src 'none'",
          'X-Media-Hub-Poster-Cache': 'HIT',
        });
        res.end(cachedBuf);
        return;
      }
    } catch {
      // Cache read failure falls through to upstream fetch
    }
  }

  // 2. Build upstream target & server-side credentials
  let token = '';
  if (sourceKind === 'emby' || sourceKind === 'mp') {
    try {
      token = await resolveServiceToken(config, sourceKind, resolveSecret);
    } catch {
      token = '';
    }
  }

  const spec = buildUpstreamSpec({ sourceKind, target, config, token });
  if (!spec.ok) {
    sendPlaceholderSvg(res, spec.reason);
    return;
  }

  // 3. Fetch upstream with manual redirects (max 1 hop, strict SSRF re-validation)
  let currentUrl = spec.url;
  let currentHeaders = { ...spec.headers };
  let upstreamRes = null;

  try {
    await Promise.resolve(
      assertSafeOutboundTargetUrl(currentUrl, { allowPrivateLan: spec.allowPrivateLan })
    );

    for (let hop = 0; hop <= 1; hop += 1) {
      upstreamRes = await fetchWithTimeout(currentUrl, {
        method: 'GET',
        headers: currentHeaders,
        timeoutMs: POSTER_UPSTREAM_TIMEOUT_MS,
        allowPrivateLan: spec.allowPrivateLan,
        redirect: 'manual',
        maxBytes: MAX_POSTER_BYTES,
        fetchImpl,
      });

      if (!isRedirectStatus(upstreamRes.status)) {
        break;
      }

      if (hop >= 1) {
        sendPlaceholderSvg(res, 'too_many_redirects');
        return;
      }

      const location = upstreamRes.headers.get('location');
      if (!location) {
        sendPlaceholderSvg(res, 'empty_redirect');
        return;
      }

      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        sendPlaceholderSvg(res, 'invalid_redirect');
        return;
      }

      // Re-enforce SSRF policy on redirect target (public sources NEVER allowed to reach private LAN)
      assertSafeOutboundTargetUrl(nextUrl.toString(), {
        allowPrivateLan: spec.allowPrivateLan,
      });

      // Strip upstream credentials if redirect crosses origin
      const prevOrigin = new URL(currentUrl).origin;
      if (nextUrl.origin !== prevOrigin && spec.authHeaderNames.length > 0) {
        const stripped = { ...currentHeaders };
        for (const hName of spec.authHeaderNames) {
          delete stripped[hName];
        }
        currentHeaders = stripped;
      }

      currentUrl = nextUrl.toString();
    }
  } catch (err) {
    if (err?.code === 'SSRF_BLOCKED') {
      sendJson(res, 403, {
        ok: false,
        error: '上游重定向命中受限网段，已拦截',
        code: 'SSRF_BLOCKED',
      });
      return;
    }
    sendPlaceholderSvg(res, err?.code || 'upstream_error');
    return;
  }

  if (!upstreamRes || !upstreamRes.ok) {
    sendPlaceholderSvg(res, `upstream_status_${upstreamRes?.status || 0}`);
    return;
  }

  // 4. Strict MIME allowlist & size check
  const rawCt = String(upstreamRes.headers.get('content-type') || '');
  const baseMime = rawCt.split(';')[0].trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(baseMime)) {
    sendPlaceholderSvg(res, 'disallowed_mime');
    return;
  }

  const imgBuf = upstreamRes.buffer;
  if (!Buffer.isBuffer(imgBuf) || imgBuf.length === 0 || imgBuf.length > MAX_POSTER_BYTES) {
    sendPlaceholderSvg(res, 'invalid_image_size');
    return;
  }

  const etag = `"${crypto.createHash('sha256').update(imgBuf).digest('hex').slice(0, 16)}"`;

  // 5. Persist to local disk cache & LRU index
  if (cacheDir && cacheFilePath) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const tmpPath = `${cacheFilePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, imgBuf);
      fs.renameSync(tmpPath, cacheFilePath);
      if (sqliteDb) {
        const now = Date.now();
        upsertPosterCacheMeta(sqliteDb, {
          cacheHash,
          sourceKind,
          mimeType: baseMime,
          byteSize: imgBuf.length,
          etag,
          fetchedAt: now,
          lastHitAt: now,
        });
        evictPosterCacheLru(sqliteDb, baseDir);
      }
    } catch {
      // Cache write failure should not prevent serving the image
    }
  }

  const ifNoneMatch = req?.headers?.['if-none-match'];
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    res.writeHead(304, {
      ...SECURITY_HEADERS,
      ETag: etag,
      'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'",
    });
    res.end();
    return;
  }

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': baseMime,
    'Content-Length': imgBuf.length,
    ETag: etag,
    'Cache-Control': 'private, max-age=86400',
    'Content-Security-Policy': "default-src 'none'",
    'X-Media-Hub-Poster-Cache': 'MISS',
  });
  res.end(imgBuf);
}
