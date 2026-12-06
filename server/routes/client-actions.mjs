import { readJsonBody, sendError, sendJson } from '../http-utils.mjs';
import {
  CLIENT_ACTION_REGISTRY,
  listClientActionRegistry,
  sanitizeClientActionParams,
} from '../lib/gen-ui.mjs';

const VALID_TRIGGER_SOURCES = new Set(['auto', 'click', 'confirmed', 'cancelled']);
const VALID_AUDIT_STATUSES = new Set(['executed', 'cancelled', 'failed', 'blocked']);
const SENSITIVE_KEY_RE = /(?:token|secret|pass(?:word|wd)?|cookie|auth(?:orization)?|api[_-]?key|credential|private[_-]?key)/i;
const SAFE_AUDIT_KEY_RE = /^[a-zA-Z0-9._-]{1,40}$/;

function cleanAuditText(raw, maxLen = 120) {
  const s = String(raw ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/<\s*script[\s\S]*?<\s*\/\s*script\s*>/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function redactAuditParams(rawParams, depth = 0) {
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    return {};
  }
  const out = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(rawParams)) {
    if (count >= 12) break;
    const key = String(rawKey ?? '').trim();
    if (!SAFE_AUDIT_KEY_RE.test(key)) continue;
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
      count += 1;
      continue;
    }
    if (typeof rawVal === 'number') {
      if (Number.isFinite(rawVal)) {
        out[key] = rawVal;
        count += 1;
      }
    } else if (typeof rawVal === 'boolean') {
      out[key] = rawVal;
      count += 1;
    } else if (typeof rawVal === 'string') {
      out[key] = cleanAuditText(rawVal, 120);
      count += 1;
    } else if (depth === 0 && rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) {
      const nested = redactAuditParams(rawVal, depth + 1);
      if (Object.keys(nested).length > 0) {
        out[key] = nested;
        count += 1;
      }
    }
  }
  return out;
}

export async function handleClientActionRoutes(ctx) {
  const { req, res, pathname, db, user } = ctx;
  const method = req.method;

  if (!user) return false;

  // GET /api/client-actions/registry
  if (method === 'GET' && pathname === '/api/client-actions/registry') {
    return sendJson(res, 200, {
      ok: true,
      actions: listClientActionRegistry(),
      registry: CLIENT_ACTION_REGISTRY,
    });
  }

  // POST /api/client-actions/audit
  if (method === 'POST' && pathname === '/api/client-actions/audit') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendError(res, Number(err?.statusCode) || 400, err?.message || 'Invalid JSON body');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendError(res, 400, 'Request body must be a JSON object');
    }

    const rawActionId = String(body.actionId ?? '').trim();
    if (!rawActionId || rawActionId.length > 80) {
      return sendError(res, 400, 'actionId is required');
    }

    const triggerSource = String(body.triggerSource ?? '').trim().toLowerCase();
    if (!VALID_TRIGGER_SOURCES.has(triggerSource)) {
      return sendError(res, 400, 'Invalid triggerSource');
    }

    const requestedStatus = String(body.status ?? '').trim().toLowerCase();
    if (!VALID_AUDIT_STATUSES.has(requestedStatus)) {
      return sendError(res, 400, 'Invalid status');
    }

    const isWhitelisted = Object.prototype.hasOwnProperty.call(CLIENT_ACTION_REGISTRY, rawActionId);
    const safeActionId = isWhitelisted ? rawActionId : cleanAuditText(rawActionId, 64) || 'unknown';
    const effectiveStatus = isWhitelisted ? requestedStatus : 'blocked';
    const reg = isWhitelisted ? CLIENT_ACTION_REGISTRY[rawActionId] : null;

    const validatedParams = isWhitelisted
      ? sanitizeClientActionParams(rawActionId, body.params)
      : null;
    const sanitizedParams = validatedParams || redactAuditParams(body.params);

    const roomId = cleanAuditText(body.roomId, 80);
    const messageId = cleanAuditText(body.messageId, 80);
    const reason = cleanAuditText(body.reason ?? body.error, 200);
    const actor = String(user?.username || 'admin');

    const auditDetail = {
      actionId: safeActionId,
      whitelisted: isWhitelisted,
      riskLevel: reg ? reg.riskLevel : 'unknown',
      triggerSource,
      status: effectiveStatus,
      ...(roomId ? { roomId } : {}),
      ...(messageId ? { messageId } : {}),
      params: sanitizedParams,
      ...(reason ? { reason } : {}),
    };

    db.addAudit({
      actor,
      module: 'client_action',
      action: safeActionId,
      target: [roomId, messageId].filter(Boolean).join(':') || safeActionId,
      detail: JSON.stringify(auditDetail),
      status: effectiveStatus === 'failed' || effectiveStatus === 'blocked' ? 'error' : 'ok',
    });

    return sendJson(res, 200, {
      ok: true,
      actionId: safeActionId,
      status: effectiveStatus,
    });
  }

  return false;
}
