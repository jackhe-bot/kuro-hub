/**
 * Media Hub — Shared HTTP Client, URL Normalization & Secret Redaction
 *
 * Zero external dependencies. Reuses Kuro Hub's SSRF guard (`assertSafeOutboundTargetUrl`)
 * and secret redaction utilities (`redactSecrets`).
 */

import { assertSafeOutboundTargetUrl } from '../../../../server/adapters/dsh.mjs';
import { redactSecrets } from '../../../../server/lib/secret-redaction.mjs';

const MEDIA_QUERY_SECRET_RE =
  /([?&](?:api_key|apikey|token|access_token|auth_token|passkey|password|pwd|secret|sid|key)=)([^&\s#'"`]+)/gi;

const MEDIA_HEADER_SECRET_RE =
  /((?:X-Emby-Token|X-API-KEY|X-MediaBrowser-Token|X-Subscription-Token|Authorization|Cookie|Set-Cookie)\s*[:=]\s*)([^\r\n;]+)/gi;

const SID_COOKIE_RE = /(\bSID=)([^;\s,'"`]+)/gi;

/**
 * Normalize an HTTP(S) base URL: trims whitespace, validates protocol & host,
 * removes trailing slashes. Returns `''` on invalid input.
 */
export function normalizeBaseUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s || /[\x00-\x1f\x7f\s]/.test(s)) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname) return '';
    parsed.hash = '';
    const pathname = parsed.pathname.replace(/\/+$/, '');
    const search = parsed.search || '';
    return `${parsed.origin}${pathname}${search}`;
  } catch {
    return '';
  }
}

/**
 * Redact common tokens, API keys, passwords, passkeys, cookies and Authorization headers.
 */
export function redactSecretText(str) {
  if (str === null || str === undefined) return '';
  let text = redactSecrets(String(str));
  if (!text) return '';
  text = text.replace(MEDIA_QUERY_SECRET_RE, '$1[REDACTED]');
  text = text.replace(MEDIA_HEADER_SECRET_RE, '$1[REDACTED]');
  text = text.replace(SID_COOKIE_RE, '$1[REDACTED]');
  return text;
}

function toNormalizedHeaders(rawHeaders) {
  if (rawHeaders instanceof Headers) return rawHeaders;
  const h = new Headers();
  if (rawHeaders && typeof rawHeaders === 'object') {
    if (typeof rawHeaders.forEach === 'function') {
      rawHeaders.forEach((value, key) => {
        if (value !== undefined && value !== null) h.append(String(key), String(value));
      });
    } else {
      for (const [key, value] of Object.entries(rawHeaders)) {
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
          for (const item of value) h.append(String(key), String(item));
        } else {
          h.set(String(key), String(value));
        }
      }
    }
  }
  return h;
}

async function readResponseBufferLimited(res, maxBytes) {
  const limit = Math.max(1024, Math.floor(Number(maxBytes) || 2 * 1024 * 1024));
  const contentLenHeader =
    typeof res?.headers?.get === 'function'
      ? res.headers.get('content-length')
      : res?.headers?.['content-length'];
  const declaredLen = Number(contentLenHeader);
  if (Number.isFinite(declaredLen) && declaredLen > limit) {
    try {
      await res?.body?.cancel?.();
    } catch {
      // ignore cancel errors
    }
    const err = new Error(`响应体超过最大限制（${limit} 字节）`);
    err.code = 'RESPONSE_TOO_LARGE';
    err.statusCode = 413;
    throw err;
  }

  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        total += buf.length;
        if (total > limit) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          const err = new Error(`响应体超过最大限制（${limit} 字节）`);
          err.code = 'RESPONSE_TOO_LARGE';
          err.statusCode = 413;
          throw err;
        }
        chunks.push(buf);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
    return Buffer.concat(chunks, total);
  }

  let buf = Buffer.alloc(0);
  if (typeof res?.arrayBuffer === 'function') {
    const ab = await res.arrayBuffer();
    buf = Buffer.from(ab);
  } else if (typeof res?.text === 'function') {
    const txt = await res.text();
    buf = Buffer.from(String(txt ?? ''), 'utf8');
  } else if (typeof res?.json === 'function') {
    const obj = await res.json();
    buf = Buffer.from(JSON.stringify(obj), 'utf8');
  }

  if (buf.length > limit) {
    const err = new Error(`响应体超过最大限制（${limit} 字节）`);
    err.code = 'RESPONSE_TOO_LARGE';
    err.statusCode = 413;
    throw err;
  }
  return buf;
}

/**
 * SSRF-guarded, timeout-enforced, size-capped HTTP fetch wrapper.
 */
export async function fetchWithTimeout(
  rawUrl,
  {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 3500,
    allowPrivateLan = true,
    redirect = 'follow',
    maxBytes = 2 * 1024 * 1024,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  const parsedUrl = assertSafeOutboundTargetUrl(rawUrl, { allowPrivateLan });
  const targetUrl = parsedUrl.toString();

  if (typeof fetchImpl !== 'function') {
    const err = new Error('当前运行环境缺少可用的 fetch 实现');
    err.code = 'FETCH_UNAVAILABLE';
    throw err;
  }

  const effectiveTimeout = Math.max(100, Math.floor(Number(timeoutMs) || 3500));
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, effectiveTimeout);

  const startedAt = Date.now();
  try {
    const init = {
      method: String(method || 'GET').toUpperCase(),
      headers,
      redirect,
      signal: controller.signal,
    };
    if (body !== undefined && init.method !== 'GET' && init.method !== 'HEAD') {
      init.body = body;
    }

    const res = await fetchImpl(targetUrl, init);
    const normHeaders = toNormalizedHeaders(res?.headers);
    const status = Number(res?.status || 0);
    const ok = typeof res?.ok === 'boolean' ? res.ok : status >= 200 && status < 300;
    const finalUrl = String(res?.url || targetUrl);

    // Do not try to read body for 204/304 or manual 3xx redirects
    const isManualRedirect =
      redirect === 'manual' && status >= 300 && status < 400;
    const skipBody = status === 204 || status === 304 || init.method === 'HEAD' || isManualRedirect;

    let buffer = Buffer.alloc(0);
    if (!skipBody) {
      buffer = await readResponseBufferLimited(res, maxBytes);
    } else {
      try {
        await res?.body?.cancel?.();
      } catch {
        // ignore
      }
    }

    const contentType = String(normHeaders.get('content-type') || '').toLowerCase();
    const isBinaryImage =
      contentType.startsWith('image/') && !contentType.includes('svg');
    const text = isBinaryImage ? '' : buffer.toString('utf8');

    let json = null;
    if (!isBinaryImage && text.trim()) {
      const trimmed = text.trim();
      if (
        contentType.includes('json') ||
        trimmed.startsWith('{') ||
        trimmed.startsWith('[')
      ) {
        try {
          json = JSON.parse(trimmed);
        } catch {
          json = null;
        }
      }
    }

    return {
      ok,
      status,
      headers: normHeaders,
      rawHeaders: res?.headers || normHeaders,
      text,
      json,
      buffer,
      elapsedMs: Date.now() - startedAt,
      finalUrl,
    };
  } catch (err) {
    if (timedOut || err?.name === 'AbortError') {
      const timeoutErr = new Error(`请求超时（>${effectiveTimeout}ms）`);
      timeoutErr.code = 'ETIMEDOUT';
      timeoutErr.statusCode = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
