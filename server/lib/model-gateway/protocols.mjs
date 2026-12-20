/**
 * Fixed 5 Wire Protocol Engine for Kuro Hub Model Gateway.
 * Supports:
 *   1. openai-chat       (/v1/chat/completions)
 *   2. openai-responses  (/v1/responses)
 *   3. anthropic-messages (/v1/messages)
 *   4. gemini-native     (/v1beta/models/{model}:generateContent | :streamGenerateContent?alt=sse)
 *   5. ollama-native     (/api/tags + /api/chat, fallback /v1/models)
 *
 * Pure Node.js built-ins only (node:http, node:https, node:crypto).
 */

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { assertSafeOutboundTargetUrl } from '../../adapters/dsh.mjs';
import { getProviderPreset, inferModelTags, isValidWireProtocol } from './presets.mjs';
import {
  codexOAuthChatCompletion,
  codexOAuthStreamCompletion,
  ensureFreshCodexBundle,
  fetchCodexWhamQuota,
  requestJsonViaProxy,
  requestStreamViaProxy,
  resolveCodexResponsesUrl,
  summarizeCodexAuthMeta,
} from './codex-oauth.mjs';

const DEFAULT_TIMEOUT_MS = 45_000;
const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 30_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 180_000;
const MAX_JSON_RESPONSE_BYTES = 8 * 1024 * 1024;
const FORBIDDEN_HEADER_NAMES = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);

const sharedHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 32 });
const sharedSecureHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 32,
  rejectUnauthorized: true,
});
const sharedInsecureHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 32,
  rejectUnauthorized: false,
});

function createProtocolError(statusCode, message, { code = '', providerId = '', protocol = '' } = {}) {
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

function extractErrorMessage(json, text, fallback) {
  if (json && typeof json === 'object') {
    if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
    if (json.error && typeof json.error === 'object') {
      const msg = json.error.message || json.error.detail || json.error.type;
      if (typeof msg === 'string' && msg.trim()) return msg.trim();
    }
    if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
    if (typeof json.detail === 'string' && json.detail.trim()) return json.detail.trim();
    if (Array.isArray(json.detail) && json.detail[0]?.msg) {
      return String(json.detail[0].msg).trim();
    }
  }
  const trimmed = String(text || '').trim();
  if (trimmed) return trimmed.slice(0, 300);
  return fallback;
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

/**
 * Normalize provider base URL cleanly for a given wire protocol.
 * Trims trailing slashes and strips duplicate /v1 segments so endpoints NEVER produce /v1/v1/...
 */
export function normalizeBaseUrl(rawUrl, protocol = 'openai-chat') {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw createProtocolError(400, 'Provider Base URL 不能为空', { code: 'INVALID_BASE_URL' });
  }
  const parsed = assertSafeOutboundTargetUrl(trimmed, { allowPrivateLan: true });
  let pathname = parsed.pathname.replace(/\/+$/, '');

  // Collapse accidental duplicate /v1/v1
  pathname = pathname.replace(/(\/v1){2,}$/i, '/v1');

  const proto = String(protocol || 'openai-chat').trim().toLowerCase();
  if (proto === 'anthropic-messages') {
    pathname = pathname.replace(/\/v1\/messages$/i, '').replace(/\/messages$/i, '');
    pathname = pathname.replace(/\/v1$/i, '');
  } else if (proto === 'gemini-native') {
    pathname = pathname.replace(/\/v1beta\/models$/i, '').replace(/\/v1beta$/i, '').replace(/\/v1$/i, '');
  } else if (proto === 'ollama-native') {
    pathname = pathname
      .replace(/\/api\/chat$/i, '')
      .replace(/\/api\/tags$/i, '')
      .replace(/\/api$/i, '')
      .replace(/\/v1\/chat\/completions$/i, '')
      .replace(/\/v1$/i, '');
  } else if (proto === 'openai-chat') {
    pathname = pathname.replace(/\/chat\/completions$/i, '');
  } else if (proto === 'openai-responses') {
    pathname = pathname.replace(/\/responses$/i, '');
  } else if (proto === 'openai-codex-oauth') {
    return `${parsed.origin}${pathname}`.replace(/\/+$/, '');
  }

  return `${parsed.origin}${pathname}`.replace(/\/+$/, '');
}

/**
 * Resolve concrete protocol endpoint URL from normalized base URL.
 */
export function resolveProtocolEndpoint(rawBaseUrl, protocol = 'openai-chat', action = 'chat', params = {}) {
  const proto = String(protocol || 'openai-chat').trim().toLowerCase();
  const base = normalizeBaseUrl(rawBaseUrl, proto);
  const stripTrailingV1 = (u) => u.replace(/\/v1$/i, '');
  const hasVersionSuffix = /\/v\d+(?:beta\d*)?$/i.test(base);

  if (proto === 'openai-chat' || proto === 'openai-responses') {
    const v1Base = hasVersionSuffix ? base : `${base}/v1`;
    if (action === 'models') return `${v1Base}/models`;
    if (action === 'litellm_model_info') return `${stripTrailingV1(base)}/model/info`;
    if (action === 'litellm_key_info') return `${stripTrailingV1(base)}/key/info`;
    if (action === 'litellm_user_info') return `${stripTrailingV1(base)}/user/info`;
    if (action === 'litellm_spend_logs') return `${stripTrailingV1(base)}/spend/logs`;
    if (action === 'newapi_self') return `${stripTrailingV1(base)}/api/user/self`;
    if (proto === 'openai-responses' && (action === 'chat' || action === 'stream')) {
      return `${v1Base}/responses`;
    }
    return `${v1Base}/chat/completions`;
  }

  if (proto === 'anthropic-messages') {
    const root = stripTrailingV1(base);
    if (action === 'models') return `${root}/v1/models`;
    return `${root}/v1/messages`;
  }

  if (proto === 'gemini-native') {
    const root = base.replace(/\/v1beta$/i, '').replace(/\/v1$/i, '');
    if (action === 'models') return `${root}/v1beta/models`;
    const cleanModel = String(params.model || '').trim().replace(/^models\//i, '');
    const encodedModel = encodeURIComponent(cleanModel);
    if (action === 'stream') {
      return `${root}/v1beta/models/${encodedModel}:streamGenerateContent?alt=sse`;
    }
    return `${root}/v1beta/models/${encodedModel}:generateContent`;
  }

  if (proto === 'ollama-native') {
    const root = base.replace(/\/api$/i, '').replace(/\/v1$/i, '');
    if (action === 'models') return `${root}/api/tags`;
    if (action === 'models_openai_fallback') return `${root}/v1/models`;
    return `${root}/api/chat`;
  }

  if (proto === 'openai-codex-oauth') {
    if (action === 'models') return '';
    return resolveCodexResponsesUrl(base);
  }

  throw createProtocolError(400, `不支持的线协议: ${protocol}`, { code: 'UNSUPPORTED_PROTOCOL' });
}

/**
 * Build wire-protocol-accurate HTTP headers.
 * Only sends x-litellm-api-key when provider.adminExtension === 'litellm-admin'.
 */
export function buildRequestHeaders(provider = {}, apiKey = '', extraOverrides = {}) {
  const proto = String(provider.protocol || 'openai-chat').trim().toLowerCase();
  const key = String(apiKey || '').trim();
  const adminExt = String(provider.adminExtension || provider.admin_extension || 'none')
    .trim()
    .toLowerCase();

  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
  };

  if (proto === 'anthropic-messages') {
    headers['anthropic-version'] = '2023-06-01';
    if (key) {
      headers['x-api-key'] = key;
    }
  } else if (proto === 'gemini-native') {
    if (key) {
      headers['x-goog-api-key'] = key;
    }
  } else if (proto === 'ollama-native') {
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }
  } else {
    // openai-chat / openai-responses
    if (key) {
      headers.Authorization = `Bearer ${key}`;
      if (adminExt === 'litellm-admin') {
        headers['x-litellm-api-key'] = key;
      }
    }
  }

  const sanitizedExtra = sanitizeExtraHeaders(provider.extraHeaders || provider.extra_headers);
  for (const [k, v] of Object.entries(sanitizedExtra)) {
    headers[k] = v;
  }

  const sanitizedOverrides = sanitizeExtraHeaders(extraOverrides);
  for (const [k, v] of Object.entries(sanitizedOverrides)) {
    headers[k] = v;
  }

  return headers;
}

/**
 * Low-level TLS-aware, SSRF-checked HTTP/HTTPS request helper.
 */
export async function rawGatewayHttpRequest(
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
  if (String(proxyUrl || '').trim()) {
    return requestJsonViaProxy(method, targetUrlStr, {
      headers,
      body,
      proxyUrl,
      tlsInsecure,
      timeoutMs,
      totalTimeoutMs,
      signal,
      maxBytes,
    });
  }
  if (signal?.aborted) {
    throw createAbortError(signal.reason);
  }

  const start = Date.now();
  const upperMethod = String(method || 'GET').toUpperCase();
  const targetUrl = assertSafeOutboundTargetUrl(targetUrlStr, { allowPrivateLan: true });
  const isHttps = targetUrl.protocol === 'https:';
  const transport = isHttps ? https : http;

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

  return new Promise((resolve, reject) => {
    let settled = false;
    let totalTimer = null;
    let onAbort = null;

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

    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: upperMethod,
        headers: finalHeaders,
        agent: isHttps
          ? tlsInsecure
            ? sharedInsecureHttpsAgent
            : sharedSecureHttpsAgent
          : sharedHttpAgent,
      },
      (res) => {
        const chunks = [];
        let totalLen = 0;
        res.on('data', (chunk) => {
          totalLen += chunk.length;
          if (totalLen > maxBytes) {
            const err = createProtocolError(502, `上游响应体积超过上限 (>${maxBytes} bytes)`, {
              code: 'EMSGSIZE',
            });
            req.destroy(err);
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
            createProtocolError(502, `读取上游响应失败: ${err?.message || 'stream error'}`, {
              code: err?.code || 'ECONNRESET',
            })
          );
        });
      }
    );

    if (effectiveTotalMs > 0) {
      totalTimer = setTimeout(() => {
        const err = createProtocolError(504, `请求总超时 (>${effectiveTotalMs}ms)`, {
          code: 'ETIMEDOUT',
        });
        req.destroy(err);
        doneReject(err);
      }, effectiveTotalMs);
    }

    if (signal) {
      onAbort = () => {
        const err = createAbortError(signal.reason);
        req.destroy(err);
        doneReject(err);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.setTimeout(reqTimeout, () => {
      const err = createProtocolError(504, `请求超时 (>${reqTimeout}ms)`, { code: 'ETIMEDOUT' });
      req.destroy(err);
      doneReject(err);
    });

    req.on('error', (err) => {
      if (isAbortError(err) || err?.statusCode) {
        doneReject(err);
        return;
      }
      doneReject(
        createProtocolError(502, `无法连接模型服务: ${err?.message || 'network error'}`, {
          code: err?.code || 'ECONNREFUSED',
        })
      );
    });

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

/**
 * Low-level streaming HTTP/HTTPS request helper supporting both SSE (`data: ...`) and NDJSON line streams.
 */
async function rawGatewayStreamRequest(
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
    mode = 'sse', // 'sse' | 'ndjson'
    onEvent = () => {},
  } = {}
) {
  if (String(proxyUrl || '').trim()) {
    return requestStreamViaProxy(targetUrlStr, {
      headers,
      body,
      proxyUrl,
      tlsInsecure,
      timeoutMs,
      firstTokenTimeoutMs,
      totalTimeoutMs,
      signal,
      mode,
      onEvent,
    });
  }
  if (signal?.aborted) {
    throw createAbortError(signal.reason);
  }

  const start = Date.now();
  const targetUrl = assertSafeOutboundTargetUrl(targetUrlStr, { allowPrivateLan: true });
  const isHttps = targetUrl.protocol === 'https:';
  const transport = isHttps ? https : http;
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

  return new Promise((resolve, reject) => {
    let settled = false;
    let firstChunkSeen = false;
    let firstTokenTimer = null;
    let totalTimer = null;
    let onAbort = null;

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

    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: 'POST',
        headers: finalHeaders,
        agent: isHttps
          ? tlsInsecure
            ? sharedInsecureHttpsAgent
            : sharedSecureHttpsAgent
          : sharedHttpAgent,
      },
      (res) => {
        const statusCode = Number(res.statusCode || 0);
        const contentType = String(res.headers['content-type'] || '').toLowerCase();

        // Non-2xx or non-streaming JSON fallback
        if (statusCode < 200 || statusCode >= 300 || (mode === 'sse' && contentType.includes('application/json') && !contentType.includes('event-stream'))) {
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
            doneReject(createProtocolError(502, `读取响应失败: ${err?.message || 'stream error'}`));
          });
          return;
        }

        let buffer = '';
        let currentEventName = '';
        let currentDataLines = [];

        const safeOnEvent = (payloadEvt) => {
          if (settled) return false;
          try {
            onEvent(payloadEvt);
            return true;
          } catch (err) {
            doneReject(err);
            try {
              req.destroy();
            } catch {
              // ignore
            }
            try {
              res.destroy();
            } catch {
              // ignore
            }
            return false;
          }
        };

        const flushSseFrame = () => {
          if (settled) return;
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
            safeOnEvent({ event: 'done', done: true, raw: rawData, data: null });
            return;
          }
          const parsed = parseJsonSafe(rawData, null);
          if (parsed !== null) {
            safeOnEvent({ event: eventName || parsed.type || '', done: false, raw: rawData, data: parsed });
          }
        };

        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (settled) return;
          if (!firstChunkSeen) {
            firstChunkSeen = true;
            clearFirstTokenTimer();
          }
          buffer += chunk;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          if (mode === 'ndjson') {
            for (const line of lines) {
              if (settled) return;
              const trimmed = line.trim();
              if (!trimmed) continue;
              const parsed = parseJsonSafe(trimmed, null);
              if (parsed !== null) {
                safeOnEvent({ event: 'ndjson', done: Boolean(parsed.done), raw: trimmed, data: parsed });
              }
            }
          } else {
            for (const line of lines) {
              if (settled) return;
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
          if (settled) return;
          if (buffer.trim()) {
            if (mode === 'ndjson') {
              const parsed = parseJsonSafe(buffer.trim(), null);
              if (parsed !== null) {
                safeOnEvent({ event: 'ndjson', done: Boolean(parsed.done), raw: buffer.trim(), data: parsed });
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
            doneReject(
              createProtocolError(502, '上游流式响应被提前中断', { code: 'ECONNRESET' })
            );
          }
        });

        res.on('error', (err) => {
          if (isAbortError(err) || err?.statusCode) {
            doneReject(err);
            return;
          }
          doneReject(
            createProtocolError(502, `流式读取失败: ${err?.message || 'stream error'}`, {
              code: err?.code || 'ECONNRESET',
            })
          );
        });
      }
    );

    if (effectiveFirstTokenMs > 0) {
      firstTokenTimer = setTimeout(() => {
        if (!firstChunkSeen) {
          const err = createProtocolError(504, `模型首字响应超时 (>${effectiveFirstTokenMs}ms)`, {
            code: 'ETIMEDOUT',
          });
          req.destroy(err);
          doneReject(err);
        }
      }, effectiveFirstTokenMs);
    }

    totalTimer = setTimeout(() => {
      const err = createProtocolError(504, `流式请求总超时 (>${effectiveTotalMs}ms)`, {
        code: 'ETIMEDOUT',
      });
      req.destroy(err);
      doneReject(err);
    }, effectiveTotalMs);

    if (signal) {
      onAbort = () => {
        const err = createAbortError(signal.reason);
        req.destroy(err);
        doneReject(err);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.setTimeout(reqTimeout, () => {
      const err = createProtocolError(504, `流式连接超时 (>${reqTimeout}ms)`, { code: 'ETIMEDOUT' });
      req.destroy(err);
      doneReject(err);
    });

    req.on('error', (err) => {
      if (isAbortError(err) || err?.statusCode) {
        doneReject(err);
        return;
      }
      doneReject(
        createProtocolError(502, `无法连接模型服务: ${err?.message || 'network error'}`, {
          code: err?.code || 'ECONNREFUSED',
        })
      );
    });

    req.write(payload);
    req.end();
  });
}

// ============================================================================
// Model Listing & Connection Testing
// ============================================================================

function normalizeDiscoveredModel(entry, source = 'synced', provider = null) {
  if (!entry || typeof entry !== 'object') return null;
  const id = String(entry.id || '').trim();
  if (!id) return null;
  const label = String(entry.label || id).trim() || id;
  const ownedBy = String(entry.ownedBy || '').trim();
  const contextWindow = Number(entry.contextWindow || 0) || 0;
  const tags = inferModelTags(id, entry.tags || [], provider ? { provider } : {});
  return {
    id,
    label,
    ownedBy,
    contextWindow,
    tags,
    source,
    raw: entry.raw !== undefined ? entry.raw : entry,
  };
}

function parseOpenAiModelsList(json, provider = null) {
  const arr = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || item.model_name || item.name || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const contextWindow = Number(
      item.context_length ||
        item.context_window ||
        item.max_context_length ||
        item.model_info?.max_input_tokens ||
        item.model_info?.max_tokens ||
        0
    );
    const tags = [];
    if (item.model_info?.supports_vision) tags.push('vision');
    if (item.model_info?.supports_function_calling) tags.push('tools');
    if (item.model_info?.supports_reasoning) tags.push('reasoning');
    out.push(
      normalizeDiscoveredModel(
        {
          id,
          label: String(item.display_name || item.name || id).trim(),
          ownedBy: String(item.owned_by || item.litellm_params?.custom_llm_provider || '').trim(),
          contextWindow,
          tags,
          raw: item,
        },
        'synced',
        provider
      )
    );
  }
  return out.filter(Boolean);
}

/**
 * List available models from a provider using its configured fixed wire protocol.
 */
export async function listModels(provider = {}, apiKey = '', opts = {}) {
  const protocol = String(provider.protocol || 'openai-chat').trim().toLowerCase();
  if (!isValidWireProtocol(protocol)) {
    throw createProtocolError(400, `不支持的线协议: ${protocol}`, { code: 'UNSUPPORTED_PROTOCOL' });
  }
  const baseUrl = normalizeBaseUrl(provider.baseUrl || provider.base_url, protocol);
  const proxyUrl = String(provider.proxyUrl || provider.proxy_url || opts.proxyUrl || '').trim();
  const tlsInsecure = Boolean(provider.tlsInsecure ?? provider.tls_insecure ?? false);
  const adminExt = String(provider.adminExtension || provider.admin_extension || 'none')
    .trim()
    .toLowerCase();
  const timeoutMs = parseIntClamped(opts.timeoutMs, 12_000, 1000, 60_000);
  const headers = buildRequestHeaders(provider, apiKey);
  const reqOpts = { headers, proxyUrl, tlsInsecure, timeoutMs, signal: opts.signal || null };

  // 0) openai-codex-oauth (ChatGPT Codex backend has no /v1/models endpoint)
  if (protocol === 'openai-codex-oauth') {
    const preset =
      getProviderPreset(provider.presetId || provider.preset_id || 'openai-codex-oauth') ||
      getProviderPreset('openai-codex-oauth');
    const seen = new Set();
    const out = [];
    for (const m of preset?.sampleModels || []) {
      const norm = normalizeDiscoveredModel(
        {
          id: m.id,
          label: m.label,
          ownedBy: 'openai-codex',
          contextWindow: m.contextWindow,
          tags: m.tags,
          raw: m,
        },
        'preset'
      );
      if (norm && !seen.has(norm.id)) {
        seen.add(norm.id);
        out.push(norm);
      }
    }
    if (Array.isArray(provider.models)) {
      for (const m of provider.models) {
        const mid = String(m?.modelId || m?.id || '').trim();
        if (!mid || seen.has(mid)) continue;
        seen.add(mid);
        const norm = normalizeDiscoveredModel(
          {
            id: mid,
            label: m.label || mid,
            ownedBy: 'openai-codex',
            contextWindow: m.contextWindow || 0,
            tags: m.tags || [],
            raw: m,
          },
          m.source || 'manual'
        );
        if (norm) out.push(norm);
      }
    }
    return out;
  }

  // 1) openai-chat / openai-responses
  if (protocol === 'openai-chat' || protocol === 'openai-responses') {
    if (adminExt === 'litellm-admin') {
      const infoUrl = resolveProtocolEndpoint(baseUrl, protocol, 'litellm_model_info');
      try {
        const infoRes = await rawGatewayHttpRequest('GET', infoUrl, reqOpts);
        if (infoRes.statusCode >= 200 && infoRes.statusCode < 300 && infoRes.json) {
          const rawList = Array.isArray(infoRes.json?.data)
            ? infoRes.json.data
            : Array.isArray(infoRes.json)
              ? infoRes.json
              : [];
          const seen = new Set();
          const models = [];
          for (const item of rawList) {
            const id = String(item?.model_name || item?.model_info?.id || item?.id || '').trim();
            if (!id || seen.has(id)) continue;
            seen.add(id);
            models.push(
              normalizeDiscoveredModel({
                id,
                label: id,
                ownedBy: String(item?.litellm_params?.custom_llm_provider || 'litellm').trim(),
                contextWindow: Number(item?.model_info?.max_input_tokens || item?.model_info?.max_tokens || 0),
                tags: [
                  ...(item?.model_info?.supports_vision ? ['vision'] : []),
                  ...(item?.model_info?.supports_function_calling ? ['tools'] : []),
                  ...(item?.model_info?.supports_reasoning ? ['reasoning'] : []),
                ],
                raw: item,
              })
            );
          }
          if (models.length > 0) return models.filter(Boolean);
        }
      } catch {
        // Fallback to standard /v1/models
      }
    }

    const modelsUrl = resolveProtocolEndpoint(baseUrl, protocol, 'models');
    const res = await rawGatewayHttpRequest('GET', modelsUrl, reqOpts);
    if (res.statusCode < 200 || res.statusCode >= 300) {
      const errCode = res.statusCode === 401 || res.statusCode === 403 ? 'AUTH_FAILED' : `HTTP_${res.statusCode}`;
      throw createProtocolError(
        res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502,
        extractErrorMessage(res.json, res.text, `拉取模型列表失败 (HTTP ${res.statusCode})`),
        { code: errCode, protocol }
      );
    }
    return parseOpenAiModelsList(res.json, provider);
  }

  // 2) ollama-native
  if (protocol === 'ollama-native') {
    const tagsUrl = resolveProtocolEndpoint(baseUrl, protocol, 'models');
    try {
      const res = await rawGatewayHttpRequest('GET', tagsUrl, reqOpts);
      if (res.statusCode >= 200 && res.statusCode < 300 && res.json && Array.isArray(res.json.models)) {
        return res.json.models
          .map((m) => {
            const id = String(m?.name || m?.model || '').trim();
            if (!id) return null;
            const paramSize = m?.details?.parameter_size ? ` (${m.details.parameter_size})` : '';
            return normalizeDiscoveredModel({
              id,
              label: `${id}${paramSize}`,
              ownedBy: String(m?.details?.family || 'ollama').trim(),
              contextWindow: Number(m?.context_length || 0),
              tags: ['free'],
              raw: m,
            });
          })
          .filter(Boolean);
      }
    } catch {
      // Try OpenAI-compatible fallback on Ollama
    }

    const fallbackUrl = resolveProtocolEndpoint(baseUrl, protocol, 'models_openai_fallback');
    const fbRes = await rawGatewayHttpRequest('GET', fallbackUrl, reqOpts);
    if (fbRes.statusCode < 200 || fbRes.statusCode >= 300) {
      throw createProtocolError(
        fbRes.statusCode >= 400 && fbRes.statusCode < 600 ? fbRes.statusCode : 502,
        extractErrorMessage(fbRes.json, fbRes.text, `Ollama 模型列表拉取失败 (HTTP ${fbRes.statusCode})`),
        { code: `HTTP_${fbRes.statusCode}`, protocol }
      );
    }
    return parseOpenAiModelsList(fbRes.json);
  }

  // 3) anthropic-messages
  if (protocol === 'anthropic-messages') {
    const modelsUrl = resolveProtocolEndpoint(baseUrl, protocol, 'models');
    const res = await rawGatewayHttpRequest('GET', modelsUrl, reqOpts);
    if (res.statusCode >= 200 && res.statusCode < 300 && res.json) {
      const arr = Array.isArray(res.json.data) ? res.json.data : Array.isArray(res.json) ? res.json : [];
      return arr
        .map((m) => {
          const id = String(m?.id || '').trim();
          if (!id) return null;
          return normalizeDiscoveredModel({
            id,
            label: String(m?.display_name || id).trim(),
            ownedBy: 'anthropic',
            contextWindow: Number(m?.context_window || 200000),
            tags: ['vision', 'tools'],
            raw: m,
          });
        })
        .filter(Boolean);
    }
    if (res.statusCode === 404 || res.statusCode === 405) {
      const preset = getProviderPreset(provider.presetId || provider.preset_id || 'anthropic') || getProviderPreset('anthropic');
      const fallbackModels = (preset?.sampleModels || []).map((m) =>
        normalizeDiscoveredModel(
          {
            id: m.id,
            label: m.label,
            ownedBy: 'anthropic',
            contextWindow: m.contextWindow,
            tags: m.tags,
            raw: m,
          },
          'preset_fallback'
        )
      );
      return fallbackModels.filter(Boolean);
    }
    const errCode = res.statusCode === 401 || res.statusCode === 403 ? 'AUTH_FAILED' : `HTTP_${res.statusCode}`;
    throw createProtocolError(
      res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502,
      extractErrorMessage(res.json, res.text, `Anthropic 模型列表拉取失败 (HTTP ${res.statusCode})`),
      { code: errCode, protocol }
    );
  }

  // 4) gemini-native
  if (protocol === 'gemini-native') {
    const modelsUrl = resolveProtocolEndpoint(baseUrl, protocol, 'models');
    const res = await rawGatewayHttpRequest('GET', modelsUrl, reqOpts);
    if (res.statusCode < 200 || res.statusCode >= 300) {
      const errCode = res.statusCode === 401 || res.statusCode === 403 ? 'AUTH_FAILED' : `HTTP_${res.statusCode}`;
      throw createProtocolError(
        res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502,
        extractErrorMessage(res.json, res.text, `Gemini 模型列表拉取失败 (HTTP ${res.statusCode})`),
        { code: errCode, protocol }
      );
    }
    const arr = Array.isArray(res.json?.models) ? res.json.models : [];
    return arr
      .filter((m) => {
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        return methods.length === 0 || methods.includes('generateContent') || methods.includes('streamGenerateContent');
      })
      .map((m) => {
        const rawName = String(m?.name || '').trim();
        const id = rawName.replace(/^models\//i, '');
        if (!id) return null;
        return normalizeDiscoveredModel({
          id,
          label: String(m?.displayName || id).trim(),
          ownedBy: 'google',
          contextWindow: Number(m?.inputTokenLimit || 0),
          tags: ['vision', 'tools'],
          raw: m,
        });
      })
      .filter(Boolean);
  }

  return [];
}

/**
 * Test connectivity and credentials against a provider.
 */
export async function testConnection(provider = {}, apiKey = '', opts = {}) {
  const start = Date.now();
  const protocol = String(provider.protocol || 'openai-chat').trim().toLowerCase();
  const adminExt = String(provider.adminExtension || provider.admin_extension || 'none')
    .trim()
    .toLowerCase();

  try {
    if (protocol === 'openai-codex-oauth') {
      const timeoutMs = parseIntClamped(opts.timeoutMs, 12_000, 1000, 30_000);
      const proxyUrl = String(provider.proxyUrl || provider.proxy_url || opts.proxyUrl || '').trim();
      const tlsInsecure = Boolean(provider.tlsInsecure ?? provider.tls_insecure ?? false);
      const { bundle } = await ensureFreshCodexBundle({
        providerId: provider.id || '',
        rawSecret: apiKey,
        proxyUrl,
        onRefreshed: opts.onRefreshed,
        forceRefresh: false,
        tokenUrl: opts.tokenUrl,
        timeoutMs,
        tlsInsecure,
        signal: opts.signal || null,
      });

      // Verify reachability against /backend-api/wham/usage (respects anti-risk guardrails)
      const quotaCard = await fetchCodexWhamQuota(provider, bundle, {
        proxyUrl,
        onRefreshed: opts.onRefreshed,
        usageUrl: opts.usageUrl,
        tokenUrl: opts.tokenUrl,
        timeoutMs,
        tlsInsecure,
        signal: opts.signal || null,
        bypassCooldown: Boolean(opts.bypassCooldown),
        nowMs: opts.nowMs,
      });

      const models = await listModels(provider, apiKey, { timeoutMs, signal: opts.signal || null });
      const latencyMs = Date.now() - start;

      return {
        ok: true,
        latencyMs,
        protocol,
        modelCount: models.length,
        sampleModels: models.slice(0, 12).map((m) => ({
          id: m.id,
          label: m.label,
          contextWindow: m.contextWindow,
          tags: m.tags,
          source: m.source || 'preset',
        })),
        detectedExtension: 'none',
        oauthMeta: summarizeCodexAuthMeta(bundle),
        quota: quotaCard,
        error: '',
        errorCode: '',
      };
    }

    const models = await listModels(provider, apiKey, {
      timeoutMs: parseIntClamped(opts.timeoutMs, 10_000, 1000, 30_000),
      signal: opts.signal || null,
    });
    const latencyMs = Date.now() - start;

    let detectedExtension = adminExt !== 'none' ? adminExt : 'none';
    if (
      detectedExtension === 'none' &&
      (protocol === 'openai-chat' || protocol === 'openai-responses') &&
      apiKey
    ) {
      // Lightweight non-blocking check if base looks like LiteLLM or returns litellm_params
      if (models.some((m) => m.raw?.litellm_params)) {
        detectedExtension = 'litellm-admin';
      }
    }

    return {
      ok: true,
      latencyMs,
      protocol,
      modelCount: models.length,
      sampleModels: models.slice(0, 12).map((m) => ({
        id: m.id,
        label: m.label,
        contextWindow: m.contextWindow,
        tags: m.tags,
        source: m.source || 'synced',
      })),
      detectedExtension,
      error: '',
      errorCode: '',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      protocol,
      modelCount: 0,
      sampleModels: [],
      detectedExtension: adminExt,
      error: err?.message || '连接测试失败',
      errorCode: String(err?.code || (err?.statusCode ? `HTTP_${err.statusCode}` : 'CONNECTION_FAILED')),
    };
  }
}

// ============================================================================
// Message / Tool Normalization & Unified Result Building
// ============================================================================

function normalizeToolCallsList(rawToolCalls) {
  if (!Array.isArray(rawToolCalls)) return [];
  const out = [];
  for (let i = 0; i < rawToolCalls.length; i++) {
    const tc = rawToolCalls[i];
    if (!tc || typeof tc !== 'object') continue;
    const fn = tc.function && typeof tc.function === 'object' ? tc.function : {};
    const name = String(fn.name || tc.name || '').trim();
    if (!name) continue;
    let args = fn.arguments !== undefined ? fn.arguments : tc.arguments;
    if (args === undefined || args === null) {
      args = '{}';
    } else if (typeof args !== 'string') {
      args = JSON.stringify(args);
    }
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
  const totalTokens = Math.max(
    promptTokens + completionTokens,
    Number(raw.totalTokens || 0) || 0
  );
  const cachedTokens = Math.max(0, Number(raw.cachedTokens || 0) || 0);
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cachedTokens,
    // Compatibility aliases for existing Hub/DSH callers
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    inputTokens: promptTokens,
    outputTokens: completionTokens,
  };
}

function buildUnifiedResult({
  content = '',
  reasoning = '',
  toolCalls = [],
  finishReason = 'stop',
  usage = {},
  model = '',
  providerId = '',
  latencyMs = 0,
}) {
  const normalizedCalls = normalizeToolCallsList(toolCalls);
  const finalReason =
    finishReason || (normalizedCalls.length > 0 ? 'tool_calls' : 'stop');
  return {
    content: String(content || ''),
    reasoning: String(reasoning || ''),
    toolCalls: normalizedCalls,
    finishReason: finalReason,
    usage: normalizeUsage(usage),
    model: String(model || ''),
    providerId: String(providerId || ''),
    latencyMs: Number(latencyMs || 0),
  };
}

function parseDataUrl(urlStr) {
  const m = String(urlStr || '').match(/^data:([^;]+);base64,(.+)$/i);
  if (!m) return null;
  return { mediaType: m[1].trim(), data: m[2].trim() };
}

function normalizeOpenAiMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m && typeof m === 'object' && typeof m.role === 'string')
    .map((m) => {
      const role = String(m.role).trim();
      if (role === 'tool') {
        const contentStr =
          typeof m.content === 'string'
            ? m.content
            : m.content === null || m.content === undefined
              ? ''
              : JSON.stringify(m.content);
        const msg = {
          role: 'tool',
          tool_call_id: String(m.tool_call_id || m.toolCallId || ''),
          content: contentStr,
        };
        if (m.name) msg.name = String(m.name);
        return msg;
      }
      if (role === 'assistant' && Array.isArray(m.tool_calls || m.toolCalls) && (m.tool_calls || m.toolCalls).length > 0) {
        return {
          role: 'assistant',
          content: typeof m.content === 'string' ? m.content : '',
          tool_calls: normalizeToolCallsList(m.tool_calls || m.toolCalls),
        };
      }
      if (Array.isArray(m.content)) {
        const parts = m.content
          .map((part) => {
            if (!part || typeof part !== 'object') return null;
            if (part.type === 'text') {
              return { type: 'text', text: String(part.text ?? '') };
            }
            if (part.type === 'image_url' && part.image_url?.url) {
              return {
                type: 'image_url',
                image_url: {
                  url: String(part.image_url.url),
                  ...(part.image_url.detail ? { detail: String(part.image_url.detail) } : {}),
                },
              };
            }
            return null;
          })
          .filter(Boolean);
        return { role, content: parts };
      }
      return {
        role,
        content: typeof m.content === 'string' ? m.content : String(m.content ?? ''),
      };
    });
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

const GEMINI_UNSUPPORTED_SCHEMA_KEYS = new Set([
  '$schema',
  '$id',
  '$defs',
  'definitions',
  'additionalProperties',
]);

/**
 * Recursively sanitize a JSON Schema for outgoing LLM tool declarations without mutating input.
 * - Strips empty string `""`, `null`, and `undefined` from any `enum` array (deleting `enum` if empty)
 *   so Gemini / Antigravity / OpenAI-compat proxies NEVER reject with `enum[M]: cannot be empty`.
 * - For `gemini-native`, also strips unsupported JSON Schema keywords (`additionalProperties`, `$schema`, etc.).
 */
export function sanitizeToolSchemaForProvider(schema, { protocol = '' } = {}) {
  const proto = String(protocol || '').trim().toLowerCase();
  const isGeminiNative = proto === 'gemini-native';
  const activeStack = new WeakSet();

  const walk = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') {
      return node;
    }
    if (activeStack.has(node)) {
      return Array.isArray(node) ? [] : {};
    }
    activeStack.add(node);
    try {
      if (Array.isArray(node)) {
        return node.map((item) => walk(item));
      }

      const out = {};
      for (const [key, val] of Object.entries(node)) {
        if (val === undefined) continue;
        if (isGeminiNative && GEMINI_UNSUPPORTED_SCHEMA_KEYS.has(key)) {
          continue;
        }
        if (key === 'enum' && Array.isArray(val)) {
          const seen = new Set();
          const cleanedEnum = [];
          for (const entry of val) {
            if (entry === '' || entry === null || entry === undefined) continue;
            const dedupeKey = `${typeof entry}:${String(entry)}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);
            cleanedEnum.push(entry);
          }
          if (cleanedEnum.length > 0) {
            out.enum = cleanedEnum;
          }
          continue;
        }
        out[key] = walk(val);
      }
      return out;
    } finally {
      activeStack.delete(node);
    }
  };

  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} };
  }
  return walk(schema);
}

function sanitizeOpenAiToolEntry(tool, protocol = 'openai-chat') {
  if (!tool || typeof tool !== 'object') return tool;
  if (tool.type === 'function' && tool.function && typeof tool.function === 'object') {
    return {
      ...tool,
      function: {
        ...tool.function,
        ...(tool.function.parameters !== undefined
          ? {
              parameters: sanitizeToolSchemaForProvider(tool.function.parameters, { protocol }),
            }
          : {}),
      },
    };
  }
  if (tool.parameters && typeof tool.parameters === 'object') {
    return {
      ...tool,
      parameters: sanitizeToolSchemaForProvider(tool.parameters, { protocol }),
    };
  }
  return { ...tool };
}

// ---- Protocol 1: OpenAI Chat Completions ----

export function buildOpenAiChatBody(req, stream) {
  const messages = normalizeOpenAiMessages(req.messages);
  const body = {
    model: String(req.model || '').trim(),
    messages,
    stream: Boolean(stream),
  };
  if (stream && req.includeUsage !== false) {
    body.stream_options = { include_usage: true };
  }
  if (Number.isFinite(Number(req.maxTokens)) && Number(req.maxTokens) > 0) {
    body.max_tokens = Math.round(Number(req.maxTokens));
  }
  const effort = String(req.reasoningEffort || '').trim().toLowerCase();
  if (effort && ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort)) {
    body.reasoning_effort = effort === 'minimal' ? 'low' : effort;
  }
  if (Number.isFinite(Number(req.temperature))) {
    body.temperature = Math.min(2, Math.max(0, Number(req.temperature)));
  }
  if (Array.isArray(req.tools) && req.tools.length > 0) {
    body.tools = req.tools.map((t) => sanitizeOpenAiToolEntry(t, 'openai-chat'));
    body.tool_choice = req.toolChoice || 'auto';
  }
  return body;
}

function parseOpenAiChatResponse(json, provider, requestedModel, latencyMs) {
  const choice = Array.isArray(json?.choices) ? json.choices[0] : null;
  const msg = choice?.message || {};
  const content = extractTextFromContent(msg.content ?? choice?.text ?? '');
  const reasoning = String(msg.reasoning_content ?? msg.reasoning ?? '');
  const toolCalls = normalizeToolCallsList(msg.tool_calls);
  const rawUsage = json?.usage || {};
  return buildUnifiedResult({
    content,
    reasoning,
    toolCalls,
    finishReason: String(choice?.finish_reason || (toolCalls.length > 0 ? 'tool_calls' : 'stop')),
    usage: {
      promptTokens: rawUsage.prompt_tokens ?? rawUsage.input_tokens ?? 0,
      completionTokens: rawUsage.completion_tokens ?? rawUsage.output_tokens ?? 0,
      totalTokens: rawUsage.total_tokens ?? 0,
      cachedTokens: rawUsage.prompt_tokens_details?.cached_tokens ?? rawUsage.prompt_cache_hit_tokens ?? 0,
    },
    model: String(json?.model || requestedModel),
    providerId: provider.id || '',
    latencyMs,
  });
}

// ---- Protocol 2: OpenAI Responses API ----

function buildOpenAiResponsesBody(req, stream) {
  const messages = normalizeOpenAiMessages(req.messages);
  const instructionsParts = [];
  const input = [];

  for (const m of messages) {
    if (m.role === 'system' || m.role === 'developer') {
      const t = extractTextFromContent(m.content).trim();
      if (t) instructionsParts.push(t);
      continue;
    }
    if (m.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: m.tool_call_id || 'call_0',
        output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
      });
      continue;
    }
    if (m.role === 'assistant') {
      const text = extractTextFromContent(m.content);
      if (text) {
        input.push({
          role: 'assistant',
          content: [{ type: 'output_text', text }],
        });
      }
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          input.push({
            type: 'function_call',
            call_id: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments || '{}',
          });
        }
      }
      continue;
    }
    // user
    if (Array.isArray(m.content)) {
      const parts = m.content
        .map((p) => {
          if (p.type === 'text') return { type: 'input_text', text: p.text };
          if (p.type === 'image_url' && p.image_url?.url) {
            return { type: 'input_image', image_url: p.image_url.url };
          }
          return null;
        })
        .filter(Boolean);
      input.push({ role: 'user', content: parts });
    } else {
      input.push({ role: 'user', content: String(m.content || '') });
    }
  }

  const body = {
    model: String(req.model || '').trim(),
    input,
    stream: Boolean(stream),
  };
  if (instructionsParts.length > 0) {
    body.instructions = instructionsParts.join('\n\n');
  }
  if (Number.isFinite(Number(req.maxTokens)) && Number(req.maxTokens) > 0) {
    body.max_output_tokens = Math.round(Number(req.maxTokens));
  }
  if (Number.isFinite(Number(req.temperature))) {
    body.temperature = Math.min(2, Math.max(0, Number(req.temperature)));
  }
  const effort = String(req.reasoningEffort || '').trim().toLowerCase();
  if (effort && ['low', 'medium', 'high', 'xhigh'].includes(effort)) {
    body.reasoning = { effort: effort === 'xhigh' ? 'high' : effort };
  }
  if (Array.isArray(req.tools) && req.tools.length > 0) {
    body.tools = req.tools
      .map((t) => {
        if (t?.type === 'function' && t.function) {
          return {
            type: 'function',
            name: t.function.name,
            description: t.function.description || '',
            parameters: sanitizeToolSchemaForProvider(
              t.function.parameters || { type: 'object', properties: {} },
              { protocol: 'openai-responses' }
            ),
          };
        }
        return sanitizeOpenAiToolEntry(t, 'openai-responses');
      })
      .filter(Boolean);
  }
  return body;
}

function parseOpenAiResponsesResult(json, provider, requestedModel, latencyMs) {
  let content = typeof json?.output_text === 'string' ? json.output_text : '';
  let reasoning = '';
  const toolCalls = [];

  if (Array.isArray(json?.output)) {
    const textParts = [];
    const reasonParts = [];
    for (const item of json.output) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'message' && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (c?.type === 'output_text' || c?.type === 'text') {
            textParts.push(String(c.text || ''));
          }
        }
      } else if (item.type === 'reasoning' && Array.isArray(item.summary)) {
        for (const s of item.summary) {
          if (s?.text) reasonParts.push(String(s.text));
        }
      } else if (item.type === 'function_call') {
        toolCalls.push({
          id: String(item.call_id || item.id || `call_${toolCalls.length}`),
          type: 'function',
          function: {
            name: String(item.name || ''),
            arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {}),
          },
        });
      }
    }
    if (!content && textParts.length > 0) content = textParts.join('');
    reasoning = reasonParts.join('\n');
  }

  const rawUsage = json?.usage || {};
  return buildUnifiedResult({
    content,
    reasoning,
    toolCalls,
    finishReason:
      toolCalls.length > 0
        ? 'tool_calls'
        : json?.status === 'incomplete'
          ? 'length'
          : 'stop',
    usage: {
      promptTokens: rawUsage.input_tokens ?? rawUsage.prompt_tokens ?? 0,
      completionTokens: rawUsage.output_tokens ?? rawUsage.completion_tokens ?? 0,
      totalTokens: rawUsage.total_tokens ?? 0,
      cachedTokens: rawUsage.input_tokens_details?.cached_tokens ?? 0,
    },
    model: String(json?.model || requestedModel),
    providerId: provider.id || '',
    latencyMs,
  });
}

// ---- Protocol 3: Anthropic Messages API ----

function buildAnthropicMessagesBody(req, stream) {
  const messages = normalizeOpenAiMessages(req.messages);
  const systemParts = [];
  const outMessages = [];

  const pushMessage = (role, blocks) => {
    if (!blocks || blocks.length === 0) return;
    const prev = outMessages[outMessages.length - 1];
    if (prev && prev.role === role) {
      if (typeof prev.content === 'string') {
        prev.content = [{ type: 'text', text: prev.content }, ...blocks];
      } else if (Array.isArray(prev.content)) {
        prev.content.push(...blocks);
      }
    } else {
      outMessages.push({ role, content: blocks });
    }
  };

  for (const m of messages) {
    if (m.role === 'system' || m.role === 'developer') {
      const t = extractTextFromContent(m.content).trim();
      if (t) systemParts.push(t);
      continue;
    }
    if (m.role === 'tool') {
      pushMessage('user', [
        {
          type: 'tool_result',
          tool_use_id: m.tool_call_id || 'toolu_0',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
        },
      ]);
      continue;
    }
    if (m.role === 'assistant') {
      const blocks = [];
      const text = extractTextFromContent(m.content);
      if (text) blocks.push({ type: 'text', text });
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.function.name,
            input: parseJsonSafe(tc.function.arguments, {}) || {},
          });
        }
      }
      pushMessage('assistant', blocks);
      continue;
    }
    // user
    const blocks = [];
    if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p.type === 'text' && p.text) {
          blocks.push({ type: 'text', text: p.text });
        } else if (p.type === 'image_url' && p.image_url?.url) {
          const dataUri = parseDataUrl(p.image_url.url);
          if (dataUri) {
            blocks.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: dataUri.mediaType,
                data: dataUri.data,
              },
            });
          } else {
            blocks.push({
              type: 'image',
              source: { type: 'url', url: p.image_url.url },
            });
          }
        }
      }
    } else if (m.content) {
      blocks.push({ type: 'text', text: String(m.content) });
    }
    pushMessage('user', blocks);
  }

  const body = {
    model: String(req.model || '').trim(),
    max_tokens: parseIntClamped(req.maxTokens, 4096, 16, 65536),
    messages: outMessages,
    stream: Boolean(stream),
  };
  if (systemParts.length > 0) {
    body.system = systemParts.join('\n\n');
  }
  if (Number.isFinite(Number(req.temperature))) {
    body.temperature = Math.min(1, Math.max(0, Number(req.temperature)));
  }
  if (Array.isArray(req.tools) && req.tools.length > 0) {
    body.tools = req.tools
      .map((t) => {
        if (t?.type === 'function' && t.function) {
          return {
            name: t.function.name,
            description: t.function.description || '',
            input_schema: sanitizeToolSchemaForProvider(
              t.function.parameters || { type: 'object', properties: {} },
              { protocol: 'anthropic-messages' }
            ),
          };
        }
        return null;
      })
      .filter(Boolean);
  }
  return body;
}

function mapAnthropicStopReason(reason) {
  if (reason === 'tool_use') return 'tool_calls';
  if (reason === 'max_tokens') return 'length';
  return 'stop';
}

function parseAnthropicMessagesResult(json, provider, requestedModel, latencyMs) {
  const contentParts = [];
  const reasoningParts = [];
  const toolCalls = [];

  for (const block of Array.isArray(json?.content) ? json.content : []) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') {
      contentParts.push(String(block.text || ''));
    } else if (block.type === 'thinking') {
      reasoningParts.push(String(block.thinking || ''));
    } else if (block.type === 'tool_use') {
      toolCalls.push({
        id: String(block.id || `toolu_${toolCalls.length}`),
        type: 'function',
        function: {
          name: String(block.name || ''),
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    }
  }

  const rawUsage = json?.usage || {};
  return buildUnifiedResult({
    content: contentParts.join(''),
    reasoning: reasoningParts.join(''),
    toolCalls,
    finishReason: mapAnthropicStopReason(json?.stop_reason),
    usage: {
      promptTokens: rawUsage.input_tokens ?? 0,
      completionTokens: rawUsage.output_tokens ?? 0,
      totalTokens: (rawUsage.input_tokens ?? 0) + (rawUsage.output_tokens ?? 0),
      cachedTokens: rawUsage.cache_read_input_tokens ?? 0,
    },
    model: String(json?.model || requestedModel),
    providerId: provider.id || '',
    latencyMs,
  });
}

// ---- Protocol 4: Google Gemini Native ----

export function buildGeminiNativeBody(req) {
  const messages = normalizeOpenAiMessages(req.messages);
  const systemParts = [];
  const contents = [];
  const toolCallIdToName = new Map();

  for (const m of messages) {
    if (m.role === 'system' || m.role === 'developer') {
      const t = extractTextFromContent(m.content).trim();
      if (t) systemParts.push({ text: t });
      continue;
    }
    if (m.role === 'assistant') {
      const parts = [];
      const text = extractTextFromContent(m.content);
      if (text) parts.push({ text });
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          toolCallIdToName.set(tc.id, tc.function.name);
          parts.push({
            functionCall: {
              name: tc.function.name,
              args: parseJsonSafe(tc.function.arguments, {}) || {},
            },
          });
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
      continue;
    }
    if (m.role === 'tool') {
      const fnName = m.name || toolCallIdToName.get(m.tool_call_id) || 'tool_result';
      const parsedOut = parseJsonSafe(m.content, null);
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: fnName,
              response: parsedOut && typeof parsedOut === 'object' ? parsedOut : { result: String(m.content ?? '') },
            },
          },
        ],
      });
      continue;
    }
    // user
    const parts = [];
    if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p.type === 'text' && p.text) {
          parts.push({ text: p.text });
        } else if (p.type === 'image_url' && p.image_url?.url) {
          const dataUri = parseDataUrl(p.image_url.url);
          if (dataUri) {
            parts.push({
              inlineData: { mimeType: dataUri.mediaType, data: dataUri.data },
            });
          } else {
            parts.push({ text: `[Image URL: ${p.image_url.url}]` });
          }
        }
      }
    } else if (m.content) {
      parts.push({ text: String(m.content) });
    }
    if (parts.length > 0) contents.push({ role: 'user', parts });
  }

  const body = { contents };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: systemParts };
  }
  const genConfig = {};
  if (Number.isFinite(Number(req.temperature))) {
    genConfig.temperature = Math.min(2, Math.max(0, Number(req.temperature)));
  }
  if (Number.isFinite(Number(req.maxTokens)) && Number(req.maxTokens) > 0) {
    genConfig.maxOutputTokens = Math.round(Number(req.maxTokens));
  }
  if (Object.keys(genConfig).length > 0) {
    body.generationConfig = genConfig;
  }
  if (Array.isArray(req.tools) && req.tools.length > 0) {
    const declarations = req.tools
      .map((t) => {
        if (t?.type === 'function' && t.function) {
          return {
            name: t.function.name,
            description: t.function.description || '',
            parameters: sanitizeToolSchemaForProvider(
              t.function.parameters || { type: 'object', properties: {} },
              { protocol: 'gemini-native' }
            ),
          };
        }
        return null;
      })
      .filter(Boolean);
    if (declarations.length > 0) {
      body.tools = [{ functionDeclarations: declarations }];
    }
  }
  return body;
}

function extractGeminiCandidateChunk(json, toolCallCounter) {
  const cand = Array.isArray(json?.candidates) ? json.candidates[0] : null;
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  let text = '';
  let reasoning = '';
  const toolCalls = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.thought === true && typeof part.text === 'string') {
      reasoning += part.text;
    } else if (typeof part.text === 'string') {
      text += part.text;
    } else if (part.functionCall && part.functionCall.name) {
      const idx = toolCallCounter.count++;
      toolCalls.push({
        id: `call_gemini_${idx}`,
        type: 'function',
        function: {
          name: String(part.functionCall.name),
          arguments: JSON.stringify(part.functionCall.args ?? {}),
        },
      });
    }
  }
  const rawFinish = String(cand?.finishReason || '').toUpperCase();
  const finishReason =
    toolCalls.length > 0
      ? 'tool_calls'
      : rawFinish === 'MAX_TOKENS'
        ? 'length'
        : rawFinish === 'STOP'
          ? 'stop'
          : '';
  const meta = json?.usageMetadata || null;
  const usage = meta
    ? {
        promptTokens: meta.promptTokenCount ?? 0,
        completionTokens: meta.candidatesTokenCount ?? 0,
        totalTokens: meta.totalTokenCount ?? 0,
        cachedTokens: meta.cachedContentTokenCount ?? 0,
      }
    : null;
  return { text, reasoning, toolCalls, finishReason, usage, model: json?.modelVersion || '' };
}

// ---- Protocol 5: Ollama Native (/api/chat) ----

function buildOllamaChatBody(req, stream) {
  const messages = normalizeOpenAiMessages(req.messages).map((m) => {
    if (Array.isArray(m.content)) {
      const texts = [];
      const images = [];
      for (const p of m.content) {
        if (p.type === 'text' && p.text) texts.push(p.text);
        if (p.type === 'image_url' && p.image_url?.url) {
          const dataUri = parseDataUrl(p.image_url.url);
          if (dataUri) images.push(dataUri.data);
        }
      }
      const out = { role: m.role, content: texts.join('\n') };
      if (images.length > 0) out.images = images;
      return out;
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      return {
        role: 'assistant',
        content: String(m.content || ''),
        tool_calls: m.tool_calls.map((tc) => ({
          function: {
            name: tc.function.name,
            arguments: parseJsonSafe(tc.function.arguments, {}) || {},
          },
        })),
      };
    }
    return { role: m.role, content: String(m.content || '') };
  });

  const body = {
    model: String(req.model || '').trim(),
    messages,
    stream: Boolean(stream),
  };
  const options = {};
  if (Number.isFinite(Number(req.temperature))) {
    options.temperature = Math.min(2, Math.max(0, Number(req.temperature)));
  }
  if (Number.isFinite(Number(req.maxTokens)) && Number(req.maxTokens) > 0) {
    options.num_predict = Math.round(Number(req.maxTokens));
  }
  if (Object.keys(options).length > 0) {
    body.options = options;
  }
  if (Array.isArray(req.tools) && req.tools.length > 0) {
    body.tools = req.tools.map((t) => sanitizeOpenAiToolEntry(t, 'ollama-native'));
  }
  return body;
}

function parseOllamaChatResult(json, provider, requestedModel, latencyMs) {
  const msg = json?.message || {};
  const toolCalls = normalizeToolCallsList(msg.tool_calls);
  const promptTokens = Number(json?.prompt_eval_count || 0) || 0;
  const completionTokens = Number(json?.eval_count || 0) || 0;
  return buildUnifiedResult({
    content: String(msg.content || ''),
    reasoning: String(msg.thinking || ''),
    toolCalls,
    finishReason:
      toolCalls.length > 0
        ? 'tool_calls'
        : String(json?.done_reason || 'stop'),
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      cachedTokens: 0,
    },
    model: String(json?.model || requestedModel),
    providerId: provider.id || '',
    latencyMs,
  });
}

// ============================================================================
// Public chatCompletion & streamCompletion APIs
// ============================================================================

/**
 * Execute a non-streaming completion across any of the 5 fixed wire protocols.
 */
export async function chatCompletion(provider = {}, apiKey = '', req = {}) {
  const protocol = String(provider.protocol || 'openai-chat').trim().toLowerCase();
  if (!isValidWireProtocol(protocol)) {
    throw createProtocolError(400, `不支持的线协议: ${protocol}`, { code: 'UNSUPPORTED_PROTOCOL' });
  }
  const requestedModel = String(req.model || '').trim();
  if (!requestedModel) {
    throw createProtocolError(400, '缺少 model 参数', { code: 'MISSING_MODEL' });
  }

  if (protocol === 'openai-codex-oauth') {
    return codexOAuthChatCompletion(provider, apiKey, req);
  }

  const baseUrl = normalizeBaseUrl(provider.baseUrl || provider.base_url, protocol);
  const endpoint = resolveProtocolEndpoint(baseUrl, protocol, 'chat', { model: requestedModel });
  const headers = buildRequestHeaders(provider, apiKey);
  const proxyUrl = String(provider.proxyUrl || provider.proxy_url || req.proxyUrl || '').trim();
  const tlsInsecure = Boolean(provider.tlsInsecure ?? provider.tls_insecure ?? false);

  let body;
  if (protocol === 'openai-chat') body = buildOpenAiChatBody(req, false);
  else if (protocol === 'openai-responses') body = buildOpenAiResponsesBody(req, false);
  else if (protocol === 'anthropic-messages') body = buildAnthropicMessagesBody(req, false);
  else if (protocol === 'gemini-native') body = buildGeminiNativeBody(req);
  else if (protocol === 'ollama-native') body = buildOllamaChatBody(req, false);

  const res = await rawGatewayHttpRequest('POST', endpoint, {
    headers,
    body,
    proxyUrl,
    tlsInsecure,
    timeoutMs: req.timeoutMs || DEFAULT_TIMEOUT_MS,
    totalTimeoutMs: req.totalTimeoutMs || DEFAULT_TOTAL_TIMEOUT_MS,
    signal: req.signal || null,
  });

  if (res.statusCode < 200 || res.statusCode >= 300) {
    const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
    throw createProtocolError(
      status,
      extractErrorMessage(res.json, res.text, `模型请求失败 (HTTP ${res.statusCode})`),
      {
        code: res.statusCode === 401 || res.statusCode === 403 ? 'AUTH_FAILED' : `HTTP_${res.statusCode}`,
        providerId: provider.id || '',
        protocol,
      }
    );
  }

  if (!res.json || typeof res.json !== 'object') {
    throw createProtocolError(502, '模型服务返回了非 JSON 响应', {
      code: 'INVALID_RESPONSE',
      providerId: provider.id || '',
      protocol,
    });
  }

  if (protocol === 'openai-chat') {
    return parseOpenAiChatResponse(res.json, provider, requestedModel, res.latencyMs);
  }
  if (protocol === 'openai-responses') {
    return parseOpenAiResponsesResult(res.json, provider, requestedModel, res.latencyMs);
  }
  if (protocol === 'anthropic-messages') {
    return parseAnthropicMessagesResult(res.json, provider, requestedModel, res.latencyMs);
  }
  if (protocol === 'gemini-native') {
    const chunk = extractGeminiCandidateChunk(res.json, { count: 0 });
    return buildUnifiedResult({
      content: chunk.text,
      reasoning: chunk.reasoning,
      toolCalls: chunk.toolCalls,
      finishReason: chunk.finishReason || 'stop',
      usage: chunk.usage || {},
      model: chunk.model || requestedModel,
      providerId: provider.id || '',
      latencyMs: res.latencyMs,
    });
  }
  return parseOllamaChatResult(res.json, provider, requestedModel, res.latencyMs);
}

/**
 * Execute a streaming completion across any of the 5 fixed wire protocols.
 * Emits chunks via `onChunk({ type: 'content'|'reasoning'|'tool_call'|'usage', delta, ... })`.
 */
export async function streamCompletion(provider = {}, apiKey = '', req = {}, onChunk = null) {
  const protocol = String(provider.protocol || 'openai-chat').trim().toLowerCase();
  if (!isValidWireProtocol(protocol)) {
    throw createProtocolError(400, `不支持的线协议: ${protocol}`, { code: 'UNSUPPORTED_PROTOCOL' });
  }
  const requestedModel = String(req.model || '').trim();
  if (!requestedModel) {
    throw createProtocolError(400, '缺少 model 参数', { code: 'MISSING_MODEL' });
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

  if (protocol === 'openai-codex-oauth') {
    return codexOAuthStreamCompletion(provider, apiKey, req, onChunk);
  }

  const baseUrl = normalizeBaseUrl(provider.baseUrl || provider.base_url, protocol);
  const endpoint = resolveProtocolEndpoint(baseUrl, protocol, 'stream', { model: requestedModel });
  const headers = buildRequestHeaders(provider, apiKey);
  const proxyUrl = String(provider.proxyUrl || provider.proxy_url || req.proxyUrl || '').trim();
  const tlsInsecure = Boolean(provider.tlsInsecure ?? provider.tls_insecure ?? false);

  let body;
  let streamMode = 'sse';
  if (protocol === 'openai-chat') body = buildOpenAiChatBody(req, true);
  else if (protocol === 'openai-responses') body = buildOpenAiResponsesBody(req, true);
  else if (protocol === 'anthropic-messages') body = buildAnthropicMessagesBody(req, true);
  else if (protocol === 'gemini-native') body = buildGeminiNativeBody(req);
  else if (protocol === 'ollama-native') {
    body = buildOllamaChatBody(req, true);
    streamMode = 'ndjson';
  }

  let content = '';
  let reasoning = '';
  let finishReason = '';
  let actualModel = requestedModel;
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
  const toolCallsByIdx = new Map();
  const toolCallsFlat = [];
  const geminiCounter = { count: 0 };

  const handleStreamEvent = ({ event, data }) => {
    if (!data || typeof data !== 'object') return;

    if (protocol === 'openai-chat') {
      if (data?.error) {
        const errMsg =
          typeof data.error === 'string'
            ? data.error
            : data.error.message || JSON.stringify(data.error);
        throw createProtocolError(502, errMsg, {
          code: String(data.error?.code || 'UPSTREAM_STREAM_ERROR'),
          providerId: provider.id || '',
          protocol,
        });
      }
      if (data.model) actualModel = String(data.model);
      const choice = Array.isArray(data.choices) ? data.choices[0] : null;
      const delta = choice?.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        emit({ type: 'content', delta: delta.content });
      }
      const rDelta = delta.reasoning_content ?? delta.reasoning;
      if (typeof rDelta === 'string' && rDelta) {
        reasoning += rDelta;
        emit({ type: 'reasoning', delta: rDelta });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number.isInteger(tc.index) ? tc.index : toolCallsByIdx.size;
          let slot = toolCallsByIdx.get(idx);
          if (!slot) {
            slot = {
              id: tc.id || `call_${idx}`,
              type: 'function',
              function: { name: '', arguments: '' },
            };
            toolCallsByIdx.set(idx, slot);
          }
          if (tc.id) slot.id = String(tc.id);
          if (tc.function?.name) slot.function.name += String(tc.function.name);
          if (tc.function?.arguments) slot.function.arguments += String(tc.function.arguments);
        }
      }
      if (choice?.finish_reason) finishReason = String(choice.finish_reason);
      if (data.usage && typeof data.usage === 'object') {
        usage.promptTokens = Number(data.usage.prompt_tokens ?? data.usage.input_tokens ?? usage.promptTokens) || 0;
        usage.completionTokens =
          Number(data.usage.completion_tokens ?? data.usage.output_tokens ?? usage.completionTokens) || 0;
        usage.totalTokens = Number(data.usage.total_tokens ?? usage.promptTokens + usage.completionTokens) || 0;
        usage.cachedTokens =
          Number(
            data.usage.prompt_tokens_details?.cached_tokens ??
              data.usage.prompt_cache_hit_tokens ??
              usage.cachedTokens
          ) || 0;
      }
      return;
    }

    if (protocol === 'openai-responses') {
      const evtType = String(data.type || event || '');
      if (evtType === 'response.output_text.delta' && typeof data.delta === 'string') {
        content += data.delta;
        emit({ type: 'content', delta: data.delta });
      } else if (
        (evtType === 'response.reasoning_summary_text.delta' || evtType === 'response.reasoning.delta') &&
        typeof data.delta === 'string'
      ) {
        reasoning += data.delta;
        emit({ type: 'reasoning', delta: data.delta });
      } else if (evtType === 'response.output_item.added' && data.item?.type === 'function_call') {
        const idx = Number.isInteger(data.output_index) ? data.output_index : toolCallsByIdx.size;
        toolCallsByIdx.set(idx, {
          id: String(data.item.call_id || data.item.id || `call_${idx}`),
          type: 'function',
          function: { name: String(data.item.name || ''), arguments: String(data.item.arguments || '') },
        });
      } else if (evtType === 'response.function_call_arguments.delta') {
        const idx = Number.isInteger(data.output_index) ? data.output_index : 0;
        const slot = toolCallsByIdx.get(idx);
        if (slot && typeof data.delta === 'string') {
          slot.function.arguments += data.delta;
        }
      } else if (evtType === 'response.function_call_arguments.done') {
        const idx = Number.isInteger(data.output_index) ? data.output_index : 0;
        const slot = toolCallsByIdx.get(idx);
        if (slot && typeof data.arguments === 'string') {
          slot.function.arguments = data.arguments;
        }
      } else if (evtType === 'response.completed' && data.response) {
        if (data.response.model) actualModel = String(data.response.model);
        const u = data.response.usage || {};
        usage.promptTokens = Number(u.input_tokens ?? usage.promptTokens) || 0;
        usage.completionTokens = Number(u.output_tokens ?? usage.completionTokens) || 0;
        usage.totalTokens = Number(u.total_tokens ?? usage.promptTokens + usage.completionTokens) || 0;
        usage.cachedTokens = Number(u.input_tokens_details?.cached_tokens ?? usage.cachedTokens) || 0;
        if (data.response.status === 'incomplete') finishReason = 'length';
      }
      return;
    }

    if (protocol === 'anthropic-messages') {
      const evtType = String(data.type || event || '');
      if (evtType === 'message_start' && data.message) {
        if (data.message.model) actualModel = String(data.message.model);
        const u = data.message.usage || {};
        usage.promptTokens = Number(u.input_tokens ?? usage.promptTokens) || 0;
        usage.cachedTokens = Number(u.cache_read_input_tokens ?? usage.cachedTokens) || 0;
      } else if (evtType === 'content_block_start' && data.content_block?.type === 'tool_use') {
        const idx = Number.isInteger(data.index) ? data.index : toolCallsByIdx.size;
        toolCallsByIdx.set(idx, {
          id: String(data.content_block.id || `toolu_${idx}`),
          type: 'function',
          function: { name: String(data.content_block.name || ''), arguments: '' },
        });
      } else if (evtType === 'content_block_delta' && data.delta) {
        if (data.delta.type === 'text_delta' && typeof data.delta.text === 'string') {
          content += data.delta.text;
          emit({ type: 'content', delta: data.delta.text });
        } else if (data.delta.type === 'thinking_delta' && typeof data.delta.thinking === 'string') {
          reasoning += data.delta.thinking;
          emit({ type: 'reasoning', delta: data.delta.thinking });
        } else if (data.delta.type === 'input_json_delta' && typeof data.delta.partial_json === 'string') {
          const idx = Number.isInteger(data.index) ? data.index : toolCallsByIdx.size - 1;
          const slot = toolCallsByIdx.get(idx);
          if (slot) slot.function.arguments += data.delta.partial_json;
        }
      } else if (evtType === 'message_delta') {
        if (data.delta?.stop_reason) finishReason = mapAnthropicStopReason(data.delta.stop_reason);
        if (data.usage?.output_tokens !== undefined) {
          usage.completionTokens = Number(data.usage.output_tokens) || 0;
          usage.totalTokens = usage.promptTokens + usage.completionTokens;
        }
      }
      return;
    }

    if (protocol === 'gemini-native') {
      const chunk = extractGeminiCandidateChunk(data, geminiCounter);
      if (chunk.model) actualModel = chunk.model;
      if (chunk.text) {
        content += chunk.text;
        emit({ type: 'content', delta: chunk.text });
      }
      if (chunk.reasoning) {
        reasoning += chunk.reasoning;
        emit({ type: 'reasoning', delta: chunk.reasoning });
      }
      if (chunk.toolCalls.length > 0) {
        toolCallsFlat.push(...chunk.toolCalls);
      }
      if (chunk.finishReason) finishReason = chunk.finishReason;
      if (chunk.usage) {
        usage.promptTokens = chunk.usage.promptTokens;
        usage.completionTokens = chunk.usage.completionTokens;
        usage.totalTokens = chunk.usage.totalTokens;
        usage.cachedTokens = chunk.usage.cachedTokens;
      }
      return;
    }

    if (protocol === 'ollama-native') {
      if (data.model) actualModel = String(data.model);
      const msg = data.message || {};
      if (typeof msg.content === 'string' && msg.content) {
        content += msg.content;
        emit({ type: 'content', delta: msg.content });
      }
      if (typeof msg.thinking === 'string' && msg.thinking) {
        reasoning += msg.thinking;
        emit({ type: 'reasoning', delta: msg.thinking });
      }
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        toolCallsFlat.push(...normalizeToolCallsList(msg.tool_calls));
      }
      if (data.done) {
        finishReason = String(data.done_reason || 'stop');
        usage.promptTokens = Number(data.prompt_eval_count || 0) || 0;
        usage.completionTokens = Number(data.eval_count || 0) || 0;
        usage.totalTokens = usage.promptTokens + usage.completionTokens;
      }
    }
  };

  let res = await rawGatewayStreamRequest(endpoint, {
    headers,
    body,
    proxyUrl,
    tlsInsecure,
    timeoutMs: req.timeoutMs || DEFAULT_TIMEOUT_MS,
    firstTokenTimeoutMs: req.firstTokenTimeoutMs ?? DEFAULT_FIRST_TOKEN_TIMEOUT_MS,
    totalTimeoutMs: req.totalTimeoutMs || DEFAULT_TOTAL_TIMEOUT_MS,
    signal: req.signal || null,
    mode: streamMode,
    onEvent: handleStreamEvent,
  });

  // Compatibility retry: some OpenAI-compatible relays reject `stream_options` with 400
  if (
    protocol === 'openai-chat' &&
    res.statusCode === 400 &&
    body.stream_options &&
    /stream_options/i.test(res.text || '')
  ) {
    const retryBody = { ...body };
    delete retryBody.stream_options;
    res = await rawGatewayStreamRequest(endpoint, {
      headers,
      body: retryBody,
      proxyUrl,
      tlsInsecure,
      timeoutMs: req.timeoutMs || DEFAULT_TIMEOUT_MS,
      firstTokenTimeoutMs: req.firstTokenTimeoutMs ?? DEFAULT_FIRST_TOKEN_TIMEOUT_MS,
      totalTimeoutMs: req.totalTimeoutMs || DEFAULT_TOTAL_TIMEOUT_MS,
      signal: req.signal || null,
      mode: streamMode,
      onEvent: handleStreamEvent,
    });
  }

  if (res.statusCode < 200 || res.statusCode >= 300) {
    const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
    throw createProtocolError(
      status,
      extractErrorMessage(res.json, res.text, `流式模型请求失败 (HTTP ${res.statusCode})`),
      {
        code: res.statusCode === 401 || res.statusCode === 403 ? 'AUTH_FAILED' : `HTTP_${res.statusCode}`,
        providerId: provider.id || '',
        protocol,
      }
    );
  }

  // Fallback if upstream returned a non-streaming JSON body despite stream=true
  if (!res.streamed && res.json) {
    let parsed;
    if (protocol === 'openai-chat') {
      parsed = parseOpenAiChatResponse(res.json, provider, requestedModel, res.latencyMs);
    } else if (protocol === 'openai-responses') {
      parsed = parseOpenAiResponsesResult(res.json, provider, requestedModel, res.latencyMs);
    } else if (protocol === 'anthropic-messages') {
      parsed = parseAnthropicMessagesResult(res.json, provider, requestedModel, res.latencyMs);
    } else if (protocol === 'gemini-native') {
      const chunk = extractGeminiCandidateChunk(res.json, { count: 0 });
      parsed = buildUnifiedResult({
        content: chunk.text,
        reasoning: chunk.reasoning,
        toolCalls: chunk.toolCalls,
        finishReason: chunk.finishReason || 'stop',
        usage: chunk.usage || {},
        model: chunk.model || requestedModel,
        providerId: provider.id || '',
        latencyMs: res.latencyMs,
      });
    } else {
      parsed = parseOllamaChatResult(res.json, provider, requestedModel, res.latencyMs);
    }
    if (parsed.reasoning) emit({ type: 'reasoning', delta: parsed.reasoning });
    if (parsed.content) emit({ type: 'content', delta: parsed.content });
    return parsed;
  }

  const collectedCalls = [
    ...[...toolCallsByIdx.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v),
    ...toolCallsFlat,
  ];

  const finalResult = buildUnifiedResult({
    content,
    reasoning,
    toolCalls: collectedCalls,
    finishReason: finishReason || (collectedCalls.length > 0 ? 'tool_calls' : 'stop'),
    usage,
    model: actualModel,
    providerId: provider.id || '',
    latencyMs: res.latencyMs,
  });

  if (finalResult.usage.totalTokens > 0) {
    emit({ type: 'usage', usage: finalResult.usage });
  }
  return finalResult;
}
