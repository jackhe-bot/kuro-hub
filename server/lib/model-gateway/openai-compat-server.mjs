/**
 * Zero-dependency OpenAI-Compatible Outbound Gateway Server for Kuro Hub.
 *
 * Exposes Kuro Hub's internal `modelGateway` to external LAN/host callers
 * (DSH, Hermes, IDEs, scripts, etc.) via standard OpenAI-compatible endpoints:
 *   - GET  /health/liveliness   (LiteLLM drop-in health probe: 200 "I'm alive!")
 *   - GET  /health              (JSON health status)
 *   - GET  /v1/models           (and /models alias)
 *   - POST /v1/chat/completions (streaming SSE & non-streaming JSON)
 *   - POST /v1/responses        (streaming SSE & non-streaming JSON)
 *
 * Pure Node.js built-ins only (`node:http`, `node:https`, `node:fs`, `node:crypto`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024; // 10 MB

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-API-Key',
};

const SSE_HEADERS = {
  ...CORS_HEADERS,
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
};

function makeGatewayError(statusCode, message, { type = '', code = '' } = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (type) err.errorType = type;
  if (code) err.code = code;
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

function classifyError(err) {
  const rawStatus = Number(err?.statusCode || err?.status || 0);
  const statusCode =
    rawStatus >= 400 && rawStatus <= 599
      ? rawStatus
      : isAbortError(err)
        ? 499
        : 500;

  let type = typeof err?.errorType === 'string' && err.errorType ? err.errorType : '';
  let defaultCode = 'internal_error';

  if (statusCode === 400) {
    type = type || 'invalid_request_error';
    defaultCode = 'invalid_request';
  } else if (statusCode === 401) {
    type = type || 'authentication_error';
    defaultCode = 'invalid_api_key';
  } else if (statusCode === 403) {
    type = type || 'permission_error';
    defaultCode = 'forbidden';
  } else if (statusCode === 404) {
    type = type || 'not_found_error';
    defaultCode = 'not_found';
  } else if (statusCode === 405) {
    type = type || 'invalid_request_error';
    defaultCode = 'method_not_allowed';
  } else if (statusCode === 413) {
    type = type || 'invalid_request_error';
    defaultCode = 'payload_too_large';
  } else if (statusCode === 429) {
    type = type || 'rate_limit_error';
    defaultCode = 'rate_limit_exceeded';
  } else if (statusCode === 502) {
    type = type || 'api_error';
    defaultCode = 'bad_gateway';
  } else if (statusCode === 503) {
    type = type || 'service_unavailable_error';
    defaultCode = 'service_unavailable';
  } else if (statusCode === 504) {
    type = type || 'timeout_error';
    defaultCode = 'gateway_timeout';
  } else {
    type = type || 'server_error';
    defaultCode = 'internal_error';
  }

  const code =
    typeof err?.code === 'string' && err.code.trim()
      ? err.code.trim().toLowerCase()
      : defaultCode;

  const message =
    typeof err?.message === 'string' && err.message.trim()
      ? err.message.trim()
      : 'Internal gateway error';

  return { statusCode, type, code, message };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, statusCode, text, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = String(text ?? '');
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendOpenAiError(res, err, extraHeaders = {}) {
  const { statusCode, type, code, message } = classifyError(err);
  sendJson(
    res,
    statusCode,
    {
      error: {
        message,
        type,
        code,
      },
    },
    extraHeaders
  );
}

function constantTimeEqual(a, b) {
  const strA = String(a ?? '');
  const strB = String(b ?? '');
  // Hash both inputs to fixed 32-byte digests so timingSafeEqual never leaks length or throws RangeError.
  const digestA = crypto.createHash('sha256').update(strA, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(strB, 'utf8').digest();
  const digestMatch = crypto.timingSafeEqual(digestA, digestB);
  const bufA = Buffer.from(strA, 'utf8');
  const bufB = Buffer.from(strB, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return digestMatch && crypto.timingSafeEqual(bufA, bufB);
}

function extractRequestApiKey(req) {
  const authHeader = req.headers?.authorization;
  const rawAuth = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (typeof rawAuth === 'string') {
    const match = rawAuth.trim().match(/^Bearer\s+(.+)$/i);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }
  const xApiKey = req.headers?.['x-api-key'];
  const rawKey = Array.isArray(xApiKey) ? xApiKey[0] : xApiKey;
  if (typeof rawKey === 'string' && rawKey.trim()) {
    return rawKey.trim();
  }
  return '';
}

function resolveConfiguredApiKeys(getApiKeys) {
  let raw = [];
  if (typeof getApiKeys === 'function') {
    raw = getApiKeys();
  } else if (Array.isArray(getApiKeys)) {
    raw = getApiKeys;
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((k) => (typeof k === 'string' ? k.trim() : ''))
    .filter(Boolean);
}

function verifyApiKey(req, getApiKeys, allowUnauthenticated) {
  if (allowUnauthenticated) return true;
  const configuredKeys = resolveConfiguredApiKeys(getApiKeys);
  const providedKey = extractRequestApiKey(req);
  if (!providedKey || configuredKeys.length === 0) return false;
  let matched = false;
  for (const key of configuredKeys) {
    if (constantTimeEqual(providedKey, key)) {
      matched = true;
    }
  }
  return matched;
}

function readJsonBody(req, maxBytes = MAX_REQUEST_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const finishOk = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        finishError(
          makeGatewayError(
            413,
            `Request body exceeds maximum allowed size (${maxBytes} bytes)`,
            { type: 'invalid_request_error', code: 'payload_too_large' }
          )
        );
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('error', (err) => {
      finishError(
        makeGatewayError(400, `Failed to read request body: ${err?.message || 'stream error'}`, {
          type: 'invalid_request_error',
          code: 'invalid_request_body',
        })
      );
    });

    req.on('aborted', () => {
      finishError(
        makeGatewayError(400, 'Client aborted request while uploading body', {
          type: 'invalid_request_error',
          code: 'request_aborted',
        })
      );
    });

    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        finishOk({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finishError(
            makeGatewayError(400, 'Request body must be a JSON object', {
              type: 'invalid_request_error',
              code: 'invalid_request_body',
            })
          );
          return;
        }
        finishOk(parsed);
      } catch {
        finishError(
          makeGatewayError(400, 'Invalid JSON request body', {
            type: 'invalid_request_error',
            code: 'invalid_json',
          })
        );
      }
    });
  });
}

function attachClientDisconnectAbort(req, res) {
  const controller = new AbortController();
  const onDisconnect = () => {
    if (!controller.signal.aborted) {
      controller.abort(new Error('Client disconnected'));
    }
  };
  const onResClose = () => {
    if (!res.writableEnded) {
      onDisconnect();
    }
  };
  const onReqClose = () => {
    if (!req.complete) {
      onDisconnect();
    }
  };

  req.on('aborted', onDisconnect);
  req.on('close', onReqClose);
  res.on('close', onResClose);

  const cleanup = () => {
    req.off('aborted', onDisconnect);
    req.off('close', onReqClose);
    res.off('close', onResClose);
  };

  return { signal: controller.signal, cleanup };
}

function normalizeUsageFields(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const promptTokens = Math.max(
    0,
    Number(src.promptTokens ?? src.prompt_tokens ?? src.inputTokens ?? src.input_tokens ?? 0) || 0
  );
  const completionTokens = Math.max(
    0,
    Number(
      src.completionTokens ?? src.completion_tokens ?? src.outputTokens ?? src.output_tokens ?? 0
    ) || 0
  );
  const cachedTokens = Math.max(
    0,
    Number(
      src.cachedTokens ??
        src.cached_tokens ??
        src.prompt_tokens_details?.cached_tokens ??
        src.input_tokens_details?.cached_tokens ??
        0
    ) || 0
  );
  const rawTotal = Number(src.totalTokens ?? src.total_tokens ?? 0) || 0;
  const totalTokens = Math.max(promptTokens + completionTokens, rawTotal);
  return { promptTokens, completionTokens, totalTokens, cachedTokens };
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
    if (args === undefined || args === null) {
      args = '{}';
    } else if (typeof args !== 'string') {
      args = JSON.stringify(args);
    }
    out.push({
      id: String(tc.id || tc.call_id || `call_${i}_${crypto.randomBytes(3).toString('hex')}`),
      type: 'function',
      function: {
        name,
        arguments: args,
      },
    });
  }
  return out;
}

function normalizeResponsesTools(rawTools) {
  if (!Array.isArray(rawTools) || rawTools.length === 0) return undefined;
  const out = [];
  for (const tool of rawTools) {
    if (!tool || typeof tool !== 'object') continue;
    if (tool.type === 'function' && tool.function && typeof tool.function === 'object') {
      out.push(tool);
      continue;
    }
    if (tool.type === 'function' && typeof tool.name === 'string' && tool.name.trim()) {
      out.push({
        type: 'function',
        function: {
          name: tool.name.trim(),
          ...(tool.description ? { description: String(tool.description) } : {}),
          ...(tool.parameters ? { parameters: tool.parameters } : {}),
          ...(tool.strict !== undefined ? { strict: Boolean(tool.strict) } : {}),
        },
      });
      continue;
    }
    out.push(tool);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeResponsesContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) {
    return content === null || content === undefined ? '' : String(content);
  }

  const normalizedParts = [];
  let hasNonText = false;

  for (const part of content) {
    if (typeof part === 'string') {
      normalizedParts.push({ type: 'text', text: part });
      continue;
    }
    if (!part || typeof part !== 'object') continue;
    if (
      (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text') &&
      part.text !== undefined
    ) {
      normalizedParts.push({ type: 'text', text: String(part.text) });
      continue;
    }
    if (part.type === 'input_image' && part.image_url) {
      hasNonText = true;
      const url =
        typeof part.image_url === 'string'
          ? part.image_url
          : String(part.image_url.url || '');
      if (url) {
        normalizedParts.push({
          type: 'image_url',
          image_url: {
            url,
            ...(part.detail ? { detail: String(part.detail) } : {}),
          },
        });
      }
      continue;
    }
    if (part.type === 'image_url' && part.image_url) {
      hasNonText = true;
      const url =
        typeof part.image_url === 'string'
          ? part.image_url
          : String(part.image_url.url || '');
      if (url) {
        normalizedParts.push({
          type: 'image_url',
          image_url: {
            url,
            ...(part.image_url.detail ? { detail: String(part.image_url.detail) } : {}),
          },
        });
      }
    }
  }

  if (!hasNonText) {
    return normalizedParts.map((p) => p.text).join('\n');
  }
  return normalizedParts;
}

function normalizeResponsesInputToMessages(instructions, input) {
  const messages = [];

  if (typeof instructions === 'string' && instructions.trim()) {
    messages.push({ role: 'system', content: instructions.trim() });
  }

  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
    return messages;
  }

  if (!Array.isArray(input)) {
    throw makeGatewayError(400, '`input` must be a string or an array of input items', {
      type: 'invalid_request_error',
      code: 'invalid_input',
    });
  }

  for (const item of input) {
    if (typeof item === 'string') {
      messages.push({ role: 'user', content: item });
      continue;
    }
    if (!item || typeof item !== 'object') continue;

    if (item.type === 'function_call_output') {
      messages.push({
        role: 'tool',
        tool_call_id: String(item.call_id || item.id || ''),
        content:
          typeof item.output === 'string'
            ? item.output
            : JSON.stringify(item.output ?? ''),
      });
      continue;
    }

    if (item.type === 'function_call') {
      messages.push({
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: String(item.call_id || item.id || `call_${crypto.randomBytes(4).toString('hex')}`),
            type: 'function',
            function: {
              name: String(item.name || ''),
              arguments:
                typeof item.arguments === 'string'
                  ? item.arguments
                  : JSON.stringify(item.arguments ?? {}),
            },
          },
        ],
      });
      continue;
    }

    const role = String(item.role || (item.type === 'message' ? 'user' : '')).trim();
    if (!role) continue;

    if (role === 'tool') {
      messages.push({
        role: 'tool',
        tool_call_id: String(item.tool_call_id || item.call_id || ''),
        content: normalizeResponsesContent(item.content ?? item.output ?? ''),
      });
      continue;
    }

    messages.push({
      role,
      content: normalizeResponsesContent(item.content ?? ''),
    });
  }

  return messages;
}

function writeSseData(res, payload) {
  if (res.writableEnded || res.destroyed) return false;
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  res.write(`data: ${serialized}\n\n`);
  return true;
}

function writeSseEvent(res, eventName, payload) {
  if (res.writableEnded || res.destroyed) return false;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  return true;
}

function normalizePathname(rawUrl) {
  try {
    const parsed = new URL(rawUrl || '/', 'http://localhost');
    const clean = parsed.pathname.replace(/\/+$/, '');
    return clean || '/';
  } catch {
    return '/';
  }
}

/**
 * Create an OpenAI-compatible HTTP `(req, res)` request handler backed by `modelGateway`.
 */
export function createOpenAiCompatGatewayHandler({
  modelGateway,
  getApiKeys = () => [],
  allowUnauthenticated = false,
} = {}) {
  if (!modelGateway || typeof modelGateway !== 'object') {
    throw new Error('createOpenAiCompatGatewayHandler requires a valid modelGateway instance');
  }

  function safeRecordGatewayUsage({
    providerId = '',
    modelId = '',
    usage = null,
    reqStart = Date.now(),
    status = 'ok',
  } = {}) {
    try {
      const normalized = normalizeUsageFields(usage);
      modelGateway.recordGatewayUsage?.({
        providerId: String(providerId || '').trim(),
        modelId: String(modelId || '').trim(),
        source: 'openai-compat',
        promptTokens: normalized.promptTokens,
        completionTokens: normalized.completionTokens,
        totalTokens: normalized.totalTokens,
        cachedTokens: normalized.cachedTokens,
        latencyMs: Math.max(0, Date.now() - reqStart),
        status,
      });
    } catch {
      // Usage logging must never break inference
    }
  }

  async function handleModels(req, res) {
    if (typeof modelGateway.listProviders !== 'function') {
      throw makeGatewayError(503, 'Model gateway provider listing is unavailable', {
        type: 'service_unavailable_error',
        code: 'service_unavailable',
      });
    }

    const providers = await Promise.resolve(
      modelGateway.listProviders({ includeDisabled: false, includeModels: true })
    );
    const list = Array.isArray(providers) ? providers : [];
    const seenIds = new Set();
    const data = [];
    const fallbackCreated = Math.floor(Date.now() / 1000);

    for (const provider of list) {
      if (!provider || provider.enabled === false) continue;
      const models = Array.isArray(provider.models) ? provider.models : [];
      for (const m of models) {
        if (!m || m.enabled === false) continue;
        const id = String(m.modelId ?? m.model_id ?? m.id ?? '').trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);

        const parsedCreated = Date.parse(m.createdAt || provider.createdAt || '');
        const created = Number.isFinite(parsedCreated)
          ? Math.floor(parsedCreated / 1000)
          : fallbackCreated;

        data.push({
          id,
          object: 'model',
          created,
          owned_by: String(provider.presetId || provider.protocol || 'custom'),
          provider_id: String(provider.id || ''),
          protocol: String(provider.protocol || 'openai-chat'),
          context_window: Number(m.contextWindow ?? m.context_window ?? 0) || 0,
        });
      }
    }

    sendJson(res, 200, {
      object: 'list',
      data,
    });
  }

  async function handleChatCompletions(req, res) {
    const reqStart = Date.now();
    const body = await readJsonBody(req);
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!model) {
      throw makeGatewayError(400, 'Missing required parameter: `model`', {
        type: 'invalid_request_error',
        code: 'missing_model',
      });
    }
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      throw makeGatewayError(400, 'Missing or empty required parameter: `messages`', {
        type: 'invalid_request_error',
        code: 'invalid_messages',
      });
    }

    const { signal, cleanup } = attachClientDisconnectAbort(req, res);

    const gatewayReq = {
      model,
      messages: body.messages,
      signal,
    };

    if (body.temperature !== undefined && Number.isFinite(Number(body.temperature))) {
      gatewayReq.temperature = Number(body.temperature);
    }
    const rawMaxTokens = body.max_completion_tokens ?? body.max_tokens;
    if (rawMaxTokens !== undefined && Number.isFinite(Number(rawMaxTokens)) && Number(rawMaxTokens) > 0) {
      gatewayReq.maxTokens = Math.round(Number(rawMaxTokens));
    }
    if (Array.isArray(body.tools) && body.tools.length > 0) {
      gatewayReq.tools = body.tools;
    }
    if (body.tool_choice !== undefined) {
      gatewayReq.toolChoice = body.tool_choice;
    }
    const reasoningEffort = body.reasoning_effort ?? body.reasoning?.effort;
    if (typeof reasoningEffort === 'string' && reasoningEffort.trim()) {
      gatewayReq.reasoningEffort = reasoningEffort.trim();
    }
    if (body.stop !== undefined) {
      gatewayReq.stop = body.stop;
    }

    const isStream = Boolean(body.stream);
    const includeUsage = Boolean(body.stream_options?.include_usage);
    const completionId = `chatcmpl-${crypto.randomBytes(12).toString('hex')}`;
    const created = Math.floor(Date.now() / 1000);

    try {
      if (!isStream) {
        if (typeof modelGateway.chatCompletion !== 'function') {
          throw makeGatewayError(503, 'Model gateway chatCompletion is unavailable', {
            type: 'service_unavailable_error',
            code: 'service_unavailable',
          });
        }
        const result = await modelGateway.chatCompletion(gatewayReq);
        if (signal.aborted || res.writableEnded) return;

        const toolCalls = normalizeToolCalls(result?.toolCalls || result?.tool_calls);
        const usage = normalizeUsageFields(result?.usage);
        const finishReason = String(
          result?.finishReason || result?.finish_reason || (toolCalls.length > 0 ? 'tool_calls' : 'stop')
        );

        const message = {
          role: 'assistant',
          content:
            result?.content !== undefined && result?.content !== null
              ? String(result.content)
              : toolCalls.length > 0
                ? null
                : '',
        };
        if (result?.reasoning) {
          message.reasoning_content = String(result.reasoning);
        }
        if (toolCalls.length > 0) {
          message.tool_calls = toolCalls;
        }

        safeRecordGatewayUsage({
          providerId: result?.providerId || '',
          modelId: result?.model || model,
          usage,
          reqStart,
          status: 'ok',
        });

        sendJson(res, 200, {
          id: completionId,
          object: 'chat.completion',
          created,
          model: String(result?.model || model),
          choices: [
            {
              index: 0,
              message,
              finish_reason: finishReason,
            },
          ],
          usage: {
            prompt_tokens: usage.promptTokens,
            completion_tokens: usage.completionTokens,
            total_tokens: usage.totalTokens,
          },
        });
        return;
      }

      // Streaming SSE path
      if (typeof modelGateway.streamCompletion !== 'function') {
        throw makeGatewayError(503, 'Model gateway streamCompletion is unavailable', {
          type: 'service_unavailable_error',
          code: 'service_unavailable',
        });
      }

      let headersSent = false;
      let roleSent = false;
      let emittedToolCalls = false;
      let streamModel = model;
      let streamUsage = null;

      const ensureSseHeaders = () => {
        if (headersSent || res.writableEnded || res.destroyed) return;
        headersSent = true;
        res.writeHead(200, SSE_HEADERS);
      };

      const emitChunk = (delta, finishReason = null) => {
        if (signal.aborted || res.writableEnded || res.destroyed) return;
        ensureSseHeaders();
        const chunkDelta = { ...delta };
        if (!roleSent && finishReason === null) {
          chunkDelta.role = 'assistant';
          roleSent = true;
        }
        writeSseData(res, {
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: streamModel,
          choices: [
            {
              index: 0,
              delta: chunkDelta,
              finish_reason: finishReason,
            },
          ],
        });
      };

      const onChunk = (chunk) => {
        if (!chunk || typeof chunk !== 'object' || signal.aborted) return;
        if (chunk.model && typeof chunk.model === 'string') {
          streamModel = chunk.model;
        }
        if (chunk.type === 'content' && typeof chunk.delta === 'string' && chunk.delta.length > 0) {
          emitChunk({ content: chunk.delta }, null);
        } else if (
          chunk.type === 'reasoning' &&
          typeof chunk.delta === 'string' &&
          chunk.delta.length > 0
        ) {
          emitChunk({ reasoning_content: chunk.delta }, null);
        } else if (chunk.type === 'tool_call') {
          emittedToolCalls = true;
          const idx = Number.isInteger(chunk.index) ? chunk.index : 0;
          const tc = chunk.toolCall || chunk;
          const fn = tc.function && typeof tc.function === 'object' ? tc.function : {};
          const fnDelta = {};
          const name = fn.name ?? tc.name;
          const args = fn.arguments ?? tc.arguments ?? chunk.delta;
          if (name !== undefined && name !== '') fnDelta.name = String(name);
          if (args !== undefined) {
            fnDelta.arguments = typeof args === 'string' ? args : JSON.stringify(args);
          }
          const tcDelta = {
            index: idx,
            type: 'function',
            function: fnDelta,
          };
          if (tc.id || tc.call_id) tcDelta.id = String(tc.id || tc.call_id);
          emitChunk({ tool_calls: [tcDelta] }, null);
        } else if (chunk.type === 'usage') {
          streamUsage = normalizeUsageFields(chunk.usage || chunk);
        }
      };

      let result;
      try {
        result = await modelGateway.streamCompletion(gatewayReq, onChunk);
      } catch (err) {
        if (signal.aborted || isAbortError(err)) {
          if (headersSent && !res.writableEnded) res.end();
          return;
        }
        if (!headersSent) {
          throw err;
        }
        const classified = classifyError(err);
        writeSseData(res, {
          error: {
            message: classified.message,
            type: classified.type,
            code: classified.code,
          },
        });
        writeSseData(res, '[DONE]');
        if (!res.writableEnded) res.end();
        return;
      }

      if (signal.aborted || res.writableEnded || res.destroyed) return;

      if (result?.model) streamModel = String(result.model);
      ensureSseHeaders();

      // Emit tool calls collected by the protocol engine if not already streamed as tool_call chunks
      const finalToolCalls = normalizeToolCalls(result?.toolCalls || result?.tool_calls);
      if (!emittedToolCalls && finalToolCalls.length > 0) {
        emittedToolCalls = true;
        for (let i = 0; i < finalToolCalls.length; i++) {
          const tc = finalToolCalls[i];
          emitChunk(
            {
              tool_calls: [
                {
                  index: i,
                  id: tc.id,
                  type: 'function',
                  function: {
                    name: tc.function.name,
                    arguments: tc.function.arguments,
                  },
                },
              ],
            },
            null
          );
        }
      }

      // If no delta chunk was emitted at all (e.g. empty completion), send assistant role frame first
      if (!roleSent) {
        emitChunk({ content: '' }, null);
      }

      const finishReason = String(
        result?.finishReason ||
          result?.finish_reason ||
          (emittedToolCalls || finalToolCalls.length > 0 ? 'tool_calls' : 'stop')
      );

      writeSseData(res, {
        id: completionId,
        object: 'chat.completion.chunk',
        created,
        model: streamModel,
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: finishReason,
          },
        ],
      });

      const finalUsage = result?.usage
        ? normalizeUsageFields(result.usage)
        : streamUsage || { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };

      if (includeUsage) {
        writeSseData(res, {
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: streamModel,
          choices: [],
          usage: {
            prompt_tokens: finalUsage.promptTokens,
            completion_tokens: finalUsage.completionTokens,
            total_tokens: finalUsage.totalTokens,
          },
        });
      }

      safeRecordGatewayUsage({
        providerId: result?.providerId || '',
        modelId: result?.model || streamModel || model,
        usage: finalUsage,
        reqStart,
        status: 'ok',
      });

      writeSseData(res, '[DONE]');
      if (!res.writableEnded) res.end();
    } finally {
      cleanup();
    }
  }

  async function handleResponses(req, res) {
    const reqStart = Date.now();
    const body = await readJsonBody(req);
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!model) {
      throw makeGatewayError(400, 'Missing required parameter: `model`', {
        type: 'invalid_request_error',
        code: 'missing_model',
      });
    }
    if (body.input === undefined || body.input === null) {
      throw makeGatewayError(400, 'Missing required parameter: `input`', {
        type: 'invalid_request_error',
        code: 'missing_input',
      });
    }

    const messages = normalizeResponsesInputToMessages(body.instructions, body.input);
    if (messages.length === 0) {
      throw makeGatewayError(400, 'Normalized `input` produced no messages', {
        type: 'invalid_request_error',
        code: 'invalid_input',
      });
    }

    const { signal, cleanup } = attachClientDisconnectAbort(req, res);

    const gatewayReq = {
      model,
      messages,
      signal,
    };

    if (body.temperature !== undefined && Number.isFinite(Number(body.temperature))) {
      gatewayReq.temperature = Number(body.temperature);
    }
    const rawMaxTokens = body.max_output_tokens ?? body.max_tokens;
    if (rawMaxTokens !== undefined && Number.isFinite(Number(rawMaxTokens)) && Number(rawMaxTokens) > 0) {
      gatewayReq.maxTokens = Math.round(Number(rawMaxTokens));
    }
    const reasoningEffort = body.reasoning?.effort ?? body.reasoning_effort;
    if (typeof reasoningEffort === 'string' && reasoningEffort.trim()) {
      gatewayReq.reasoningEffort = reasoningEffort.trim();
    }
    const normalizedTools = normalizeResponsesTools(body.tools);
    if (normalizedTools) {
      gatewayReq.tools = normalizedTools;
    }
    if (body.tool_choice !== undefined) {
      gatewayReq.toolChoice = body.tool_choice;
    }

    const isStream = Boolean(body.stream);
    const responseId = `resp_${crypto.randomBytes(12).toString('hex')}`;
    const messageId = `msg_${crypto.randomBytes(12).toString('hex')}`;
    const reasoningItemId = `rs_${crypto.randomBytes(10).toString('hex')}`;
    const createdAt = Math.floor(Date.now() / 1000);

    const buildResponseObject = ({
      responseModel,
      status = 'completed',
      text = '',
      reasoningText = '',
      toolCalls = [],
      usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    }) => {
      const output = [];
      if (reasoningText) {
        output.push({
          type: 'reasoning',
          id: reasoningItemId,
          summary: [{ type: 'summary_text', text: reasoningText }],
        });
      }
      output.push({
        type: 'message',
        id: messageId,
        status,
        role: 'assistant',
        content: [{ type: 'output_text', text }],
      });
      for (const tc of toolCalls) {
        output.push({
          type: 'function_call',
          id: `fc_${crypto.randomBytes(8).toString('hex')}`,
          call_id: tc.id,
          name: tc.function.name,
          arguments: tc.function.arguments,
          status,
        });
      }
      return {
        id: responseId,
        object: 'response',
        created_at: createdAt,
        status,
        model: responseModel,
        output,
        output_text: text,
        usage: {
          input_tokens: usage.promptTokens,
          output_tokens: usage.completionTokens,
          total_tokens: usage.totalTokens,
        },
      };
    };

    try {
      if (!isStream) {
        if (typeof modelGateway.chatCompletion !== 'function') {
          throw makeGatewayError(503, 'Model gateway chatCompletion is unavailable', {
            type: 'service_unavailable_error',
            code: 'service_unavailable',
          });
        }
        const result = await modelGateway.chatCompletion(gatewayReq);
        if (signal.aborted || res.writableEnded) return;

        const usage = normalizeUsageFields(result?.usage);
        const toolCalls = normalizeToolCalls(result?.toolCalls || result?.tool_calls);
        const payload = buildResponseObject({
          responseModel: String(result?.model || model),
          status: 'completed',
          text: String(result?.content ?? ''),
          reasoningText: String(result?.reasoning ?? ''),
          toolCalls,
          usage,
        });

        safeRecordGatewayUsage({
          providerId: result?.providerId || '',
          modelId: result?.model || model,
          usage,
          reqStart,
          status: 'ok',
        });

        sendJson(res, 200, payload);
        return;
      }

      // Streaming Responses SSE path
      if (typeof modelGateway.streamCompletion !== 'function') {
        throw makeGatewayError(503, 'Model gateway streamCompletion is unavailable', {
          type: 'service_unavailable_error',
          code: 'service_unavailable',
        });
      }

      let headersSent = false;
      let createdEmitted = false;
      let responseModel = model;
      let fullText = '';
      let fullReasoning = '';
      let streamUsage = null;
      const streamedToolCalls = [];

      const ensureCreatedEmitted = () => {
        if (signal.aborted || res.writableEnded || res.destroyed) return;
        if (!headersSent) {
          headersSent = true;
          res.writeHead(200, SSE_HEADERS);
        }
        if (!createdEmitted) {
          createdEmitted = true;
          writeSseEvent(res, 'response.created', {
            type: 'response.created',
            response: {
              id: responseId,
              object: 'response',
              created_at: createdAt,
              status: 'in_progress',
              model: responseModel,
              output: [],
            },
          });
        }
      };

      const onChunk = (chunk) => {
        if (!chunk || typeof chunk !== 'object' || signal.aborted) return;
        if (chunk.model && typeof chunk.model === 'string') {
          responseModel = chunk.model;
        }
        if (chunk.type === 'reasoning' && typeof chunk.delta === 'string' && chunk.delta.length > 0) {
          ensureCreatedEmitted();
          fullReasoning += chunk.delta;
          writeSseEvent(res, 'response.reasoning_summary_text.delta', {
            type: 'response.reasoning_summary_text.delta',
            item_id: reasoningItemId,
            output_index: 0,
            summary_index: 0,
            delta: chunk.delta,
          });
        } else if (
          chunk.type === 'content' &&
          typeof chunk.delta === 'string' &&
          chunk.delta.length > 0
        ) {
          ensureCreatedEmitted();
          fullText += chunk.delta;
          writeSseEvent(res, 'response.output_text.delta', {
            type: 'response.output_text.delta',
            item_id: messageId,
            output_index: fullReasoning ? 1 : 0,
            content_index: 0,
            delta: chunk.delta,
          });
        } else if (chunk.type === 'tool_call') {
          ensureCreatedEmitted();
          const tc = chunk.toolCall || chunk;
          const idx = Number.isInteger(chunk.index) ? chunk.index : streamedToolCalls.length;
          while (streamedToolCalls.length <= idx) {
            streamedToolCalls.push({
              id: `call_${streamedToolCalls.length}`,
              type: 'function',
              function: { name: '', arguments: '' },
            });
          }
          const slot = streamedToolCalls[idx];
          if (tc.id || tc.call_id) slot.id = String(tc.id || tc.call_id);
          const fn = tc.function && typeof tc.function === 'object' ? tc.function : {};
          if (fn.name || tc.name) slot.function.name += String(fn.name || tc.name);
          const argsDelta = fn.arguments ?? tc.arguments ?? chunk.delta;
          if (argsDelta !== undefined) {
            const argsStr = typeof argsDelta === 'string' ? argsDelta : JSON.stringify(argsDelta);
            slot.function.arguments += argsStr;
            writeSseEvent(res, 'response.function_call_arguments.delta', {
              type: 'response.function_call_arguments.delta',
              item_id: slot.id,
              output_index: (fullReasoning ? 2 : 1) + idx,
              delta: argsStr,
            });
          }
        } else if (chunk.type === 'usage') {
          streamUsage = normalizeUsageFields(chunk.usage || chunk);
        }
      };

      let result;
      try {
        result = await modelGateway.streamCompletion(gatewayReq, onChunk);
      } catch (err) {
        if (signal.aborted || isAbortError(err)) {
          if (headersSent && !res.writableEnded) res.end();
          return;
        }
        if (!headersSent) {
          throw err;
        }
        const classified = classifyError(err);
        writeSseEvent(res, 'error', {
          type: 'error',
          error: {
            message: classified.message,
            type: classified.type,
            code: classified.code,
          },
        });
        if (!res.writableEnded) res.end();
        return;
      }

      if (signal.aborted || res.writableEnded || res.destroyed) return;

      if (result?.model) responseModel = String(result.model);
      ensureCreatedEmitted();

      const finalText = fullText || String(result?.content ?? '');
      const finalReasoning = fullReasoning || String(result?.reasoning ?? '');
      const finalToolCalls = normalizeToolCalls(
        result?.toolCalls?.length ? result.toolCalls : result?.tool_calls?.length ? result.tool_calls : streamedToolCalls
      );
      const finalUsage = result?.usage
        ? normalizeUsageFields(result.usage)
        : streamUsage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

      writeSseEvent(res, 'response.output_text.done', {
        type: 'response.output_text.done',
        item_id: messageId,
        output_index: finalReasoning ? 1 : 0,
        content_index: 0,
        text: finalText,
      });

      const completedResponse = buildResponseObject({
        responseModel,
        status: 'completed',
        text: finalText,
        reasoningText: finalReasoning,
        toolCalls: finalToolCalls,
        usage: finalUsage,
      });

      safeRecordGatewayUsage({
        providerId: result?.providerId || '',
        modelId: result?.model || responseModel || model,
        usage: finalUsage,
        reqStart,
        status: 'ok',
      });

      writeSseEvent(res, 'response.completed', {
        type: 'response.completed',
        response: completedResponse,
      });

      if (!res.writableEnded) res.end();
    } finally {
      cleanup();
    }
  }

  return async function openAiCompatGatewayHandler(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    const pathname = normalizePathname(req.url);

    try {
      if (method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      // Public health endpoints (no authentication required)
      if (pathname === '/health/liveliness') {
        if (method !== 'GET' && method !== 'HEAD') {
          throw makeGatewayError(405, `Method ${method} not allowed for ${pathname}`, {
            type: 'invalid_request_error',
            code: 'method_not_allowed',
          });
        }
        sendText(res, 200, "I'm alive!");
        return;
      }

      if (pathname === '/health') {
        if (method !== 'GET' && method !== 'HEAD') {
          throw makeGatewayError(405, `Method ${method} not allowed for ${pathname}`, {
            type: 'invalid_request_error',
            code: 'method_not_allowed',
          });
        }
        sendJson(res, 200, { ok: true, service: 'kuro-model-gateway' });
        return;
      }

      // Authenticate all API endpoints
      if (!verifyApiKey(req, getApiKeys, allowUnauthenticated)) {
        sendOpenAiError(
          res,
          makeGatewayError(401, 'Invalid API key', {
            type: 'authentication_error',
            code: 'invalid_api_key',
          }),
          { 'WWW-Authenticate': 'Bearer' }
        );
        return;
      }

      // Route table
      if (pathname === '/v1/models' || pathname === '/models') {
        if (method !== 'GET') {
          throw makeGatewayError(405, `Method ${method} not allowed for ${pathname}`, {
            type: 'invalid_request_error',
            code: 'method_not_allowed',
          });
        }
        await handleModels(req, res);
        return;
      }

      if (pathname === '/v1/chat/completions') {
        if (method !== 'POST') {
          throw makeGatewayError(405, `Method ${method} not allowed for ${pathname}`, {
            type: 'invalid_request_error',
            code: 'method_not_allowed',
          });
        }
        await handleChatCompletions(req, res);
        return;
      }

      if (pathname === '/v1/responses') {
        if (method !== 'POST') {
          throw makeGatewayError(405, `Method ${method} not allowed for ${pathname}`, {
            type: 'invalid_request_error',
            code: 'method_not_allowed',
          });
        }
        await handleResponses(req, res);
        return;
      }

      throw makeGatewayError(404, `Unknown endpoint: ${method} ${pathname}`, {
        type: 'not_found_error',
        code: 'not_found',
      });
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      sendOpenAiError(res, err);
    }
  };
}

/**
 * Create a standalone HTTP or HTTPS server wrapping the OpenAI-compatible gateway handler.
 */
export function createStandaloneOpenAiCompatServer({
  modelGateway,
  host = '0.0.0.0',
  port = 0,
  tlsCertPath = '',
  tlsKeyPath = '',
  getApiKeys = () => [],
  allowUnauthenticated = false,
} = {}) {
  const handler = createOpenAiCompatGatewayHandler({
    modelGateway,
    getApiKeys,
    allowUnauthenticated,
  });

  const cleanCertPath = typeof tlsCertPath === 'string' ? tlsCertPath.trim() : '';
  const cleanKeyPath = typeof tlsKeyPath === 'string' ? tlsKeyPath.trim() : '';
  const useTls = Boolean(
    cleanCertPath &&
      cleanKeyPath &&
      fs.existsSync(cleanCertPath) &&
      fs.existsSync(cleanKeyPath)
  );

  const server = useTls
    ? https.createServer(
        {
          cert: fs.readFileSync(cleanCertPath),
          key: fs.readFileSync(cleanKeyPath),
        },
        handler
      )
    : http.createServer(handler);

  const activeSockets = new Set();
  server.on('connection', (socket) => {
    activeSockets.add(socket);
    socket.on('close', () => activeSockets.delete(socket));
  });
  if (useTls) {
    server.on('secureConnection', (socket) => {
      activeSockets.add(socket);
      socket.on('close', () => activeSockets.delete(socket));
    });
  }

  let running = false;
  let boundPort = Number(port || 0);
  const protocol = useTls ? 'https' : 'http';

  function getStatus() {
    return {
      running,
      protocol,
      host,
      port: boundPort,
      tls: useTls,
    };
  }

  function start() {
    if (running) {
      return Promise.resolve(getStatus());
    }
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : Number(port || 0);
        running = true;
        resolve(getStatus());
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(Number(port || 0), host);
    });
  }

  function stop() {
    if (!running) {
      return Promise.resolve(getStatus());
    }
    return new Promise((resolve, reject) => {
      server.close((err) => {
        running = false;
        if (err) {
          reject(err);
          return;
        }
        resolve(getStatus());
      });
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
      for (const socket of activeSockets) {
        try {
          socket.destroy();
        } catch {
          // ignore
        }
      }
      activeSockets.clear();
    });
  }

  return {
    start,
    stop,
    getStatus,
  };
}
