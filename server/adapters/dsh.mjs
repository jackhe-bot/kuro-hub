import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { maskSecret } from '../db.mjs';
import { isValidHttpUrl } from '../http-utils.mjs';
import { normalizeBaseUrl } from '../lib/model-gateway/protocols.mjs';

const DEFAULT_DSH_URL = '';
const DEFAULT_MODEL_GATEWAY_URL = '';
export const DEFAULT_ACP_MODEL = 'antigravity/gemini-4-neon';
const DEFAULT_DSH_TIMEOUT_MS = 15000;
const DEFAULT_GATEWAY_PROBE_TIMEOUT_MS = 4000;
const GATEWAY_MODELS_CACHE_TTL_MS = 15_000;
const PROFILES_CACHE_TTL_MS = 30_000;
const PLAN_MODELS_CACHE_TTL_MS = 30_000;
const METADATA_SWR_MAX_AGE_MS = 5 * 60_000;
const READ_ONLY_DESK_OPS = Object.freeze(
  new Set([
    'bootstrap',
    'profiles',
    'plan-models',
    'rules',
    'task-detail',
    'task-usage',
    'task-artifacts',
  ])
);
const VALID_USAGE_DAYS = new Set([7, 30, 90]);
export const GEMINI_QUOTA_COOLDOWN_MS = 30_000;
export const GEMINI_QUOTA_CACHE_TTL_MS = 5 * 60_000;
const GEMINI_QUOTA_UNAVAILABLE_TTL_MS = 60_000;
const DEEPSEEK_BALANCE_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_EXECUTION_MODE = 'dsh_role';
const VALID_EXECUTION_MODES = new Set(['dsh_role', 'dsh_acp']);
const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9_.-]{1,100}$/;
const SAFE_ROLE_ID_RE = /^[a-zA-Z0-9_-]{1,65}$/;
const SAFE_TASK_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const ACP_MODEL_ID_RE = /^[a-zA-Z0-9._:@/+-]{1,128}$/;
const SAFE_GATEWAY_MODEL_ID_RE = /^[a-zA-Z0-9._:@/+-]{1,128}$/;
const ROLE_TONES = ['indigo', 'blue', 'teal', 'green', 'amber', 'rose'];

const BLOCKED_METADATA_HOSTS = Object.freeze(
  new Set([
    '169.254.169.254',
    '169.254.170.2',
    '100.100.100.200',
    'metadata.google.internal',
    'metadata.goog',
    'metadata.azure.internal',
    'fd00:ec2::254',
    '0.0.0.0',
    '::',
    '0:0:0:0:0:0:0:0',
  ])
);

function extractSafeOrigin(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin.toLowerCase();
  } catch {
    return '';
  }
}

function parseMappedIpv4FromIpv6(host = '') {
  const hexMatch = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  const dottedMatch = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(host);
  if (dottedMatch) {
    return dottedMatch[1];
  }
  return '';
}

function isPrivateOrLoopbackHost(host = '') {
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^(?:fc|fd)[0-9a-f]{2}:/i.test(host)) return true;
  return false;
}

export function assertSafeOutboundTargetUrl(rawUrl, { allowPrivateLan = true } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    const err = new Error('目标 URL 格式无效，需要以 http:// 或 https:// 开头');
    err.statusCode = 400;
    throw err;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const err = new Error('目标 URL 格式无效，需要以 http:// 或 https:// 开头');
    err.statusCode = 400;
    throw err;
  }

  const host = String(parsed.hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) {
    const err = new Error('目标 URL 格式无效，缺少有效主机名');
    err.statusCode = 400;
    throw err;
  }

  const mappedIpv4 = parseMappedIpv4FromIpv6(host);
  const candidates = mappedIpv4 ? [host, mappedIpv4] : [host];
  for (const h of candidates) {
    if (
      BLOCKED_METADATA_HOSTS.has(h) ||
      /^169\.254\.\d{1,3}\.\d{1,3}$/.test(h) ||
      /^fe[89ab][0-9a-f]:/i.test(h)
    ) {
      const err = new Error('目标地址属于受限元数据/不安全网段，已拒绝探测');
      err.statusCode = 400;
      err.code = 'SSRF_BLOCKED';
      throw err;
    }
    if (!allowPrivateLan && isPrivateOrLoopbackHost(h)) {
      const err = new Error('目标地址属于受限元数据/不安全网段，已拒绝探测');
      err.statusCode = 400;
      err.code = 'SSRF_BLOCKED';
      throw err;
    }
  }
  return parsed;
}

export const DEMO_ACP_MODELS = Object.freeze([
  Object.freeze({
    id: 'antigravity/gemini-4-neon',
    provider: 'antigravity',
    executor: 'google',
    available: true,
    isAcp: true,
    efforts: ['low', 'medium', 'high'],
    reason: '',
  }),
  Object.freeze({
    id: 'antigravity/gemini-4-carbon',
    provider: 'antigravity',
    executor: 'google',
    available: true,
    isAcp: true,
    efforts: ['low', 'medium', 'high'],
    reason: '',
  }),
  Object.freeze({
    id: 'antigravity/gemini-4-hydrogen',
    provider: 'antigravity',
    executor: 'google',
    available: true,
    isAcp: true,
    efforts: ['low', 'medium'],
    reason: '',
  }),
  Object.freeze({
    id: 'antigravity/gemini-2.5-pro',
    provider: 'antigravity',
    executor: 'google',
    available: true,
    isAcp: true,
    efforts: [],
    reason: '',
  }),
  Object.freeze({
    id: 'antigravity/gemini-2.5-flash',
    provider: 'antigravity',
    executor: 'google',
    available: true,
    isAcp: true,
    efforts: [],
    reason: '',
  }),
  Object.freeze({
    id: 'deepseek/deepseek-chat',
    provider: 'deepseek',
    executor: 'litellm',
    available: true,
    isAcp: false,
    efforts: [],
    reason: '',
  }),
  Object.freeze({
    id: 'gpt-5-codex',
    provider: 'openai',
    executor: 'litellm',
    available: false,
    isAcp: false,
    efforts: ['low', 'medium', 'high'],
    reason: 'GPT / OpenAI 订阅已停用',
  }),
]);

export function isAcpModelEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const id = String(entry.id || entry.model || '').toLowerCase();
  const provider = String(entry.provider || '').toLowerCase();
  return Boolean(
    entry.isAcp === true ||
      entry.transport === 'acp' ||
      entry.executor === 'google' ||
      entry.executor === 'opencode' ||
      provider === 'antigravity' ||
      provider === 'opencode' ||
      id.startsWith('antigravity/')
  );
}

export function isAcpModelId(modelId) {
  const s = String(modelId || '').trim().toLowerCase();
  if (!s) return false;
  return s.startsWith('antigravity/') || s.includes('gemini');
}

export function classifyModelFamily(entryOrId) {
  const id = String(
    typeof entryOrId === 'string' ? entryOrId : entryOrId?.id || entryOrId?.model || ''
  )
    .trim()
    .toLowerCase();
  const provider = String(
    typeof entryOrId === 'object' && entryOrId ? entryOrId.provider || entryOrId.executor || '' : ''
  )
    .trim()
    .toLowerCase();

  if (
    provider === 'antigravity' ||
    provider === 'google' ||
    provider === 'gemini' ||
    id.startsWith('antigravity/') ||
    id.includes('gemini')
  ) {
    return 'gemini';
  }
  if (provider === 'deepseek' || id.includes('deepseek')) {
    return 'deepseek';
  }
  if (
    provider === 'gpt' ||
    provider === 'openai' ||
    provider === 'codex' ||
    /(?:^|[/._-])(?:gpt|codex|o[134](?:[-.]|$))/.test(id)
  ) {
    return 'codex';
  }
  return 'other';
}

export function extractModelSubfamily(entryOrId) {
  const id = String(
    typeof entryOrId === 'string' ? entryOrId : entryOrId?.id || entryOrId?.model || entryOrId?.modelName || ''
  )
    .trim()
    .toLowerCase();
  if (!id) return '';
  if (id.includes('claude')) return 'claude';
  if (id.includes('gemini')) return 'gemini';
  if (/(?:^|[/._-])(?:gpt|codex|o[134](?:[-.]|$))/.test(id)) return 'openai';
  if (id.includes('deepseek')) return 'deepseek';
  if (id.includes('qwen')) return 'qwen';
  if (id.includes('glm')) return 'glm';
  if (id.includes('minimax')) return 'minimax';
  if (id.includes('kimi') || id.includes('moonshot')) return 'kimi';
  return '';
}

export const VALID_EFFORT_LEVELS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh']);
const VALID_EFFORT_SET = new Set(VALID_EFFORT_LEVELS);
export const VALID_ROLE_THOUGHT_LEVELS = Object.freeze(['auto', 'minimal', 'low', 'medium', 'high', 'xhigh']);
const VALID_ROLE_THOUGHT_SET = new Set(VALID_ROLE_THOUGHT_LEVELS);

export function normalizeRoleThoughtLevel(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  return VALID_ROLE_THOUGHT_SET.has(s) ? s : 'auto';
}

export function extractModelEffortSuffix(modelId) {
  const id = String(modelId ?? '').trim().toLowerCase();
  if (!id) return '';
  const m = id.match(/(?:^|[-_/.:])(minimal|low|medium|high|xhigh)$/);
  return m ? m[1] : '';
}

export function inferModelEfforts(entryOrId) {
  const entry = entryOrId && typeof entryOrId === 'object' ? entryOrId : { id: String(entryOrId || '') };
  const explicitArray = Array.isArray(entry.efforts)
    ? entry.efforts
    : Array.isArray(entry.reasoning_efforts)
      ? entry.reasoning_efforts
      : Array.isArray(entry.reasoningEfforts)
        ? entry.reasoningEfforts
        : Array.isArray(entry.supportedEfforts)
          ? entry.supportedEfforts
          : null;

  let efforts = [];
  if (explicitArray !== null) {
    // Strictly honor explicit upstream arrays (including empty `[]` from DSH plan-models!)
    const seen = new Set();
    for (const item of explicitArray) {
      const clean = String(item ?? '').trim().toLowerCase();
      if (VALID_EFFORT_SET.has(clean) && !seen.has(clean)) {
        seen.add(clean);
        efforts.push(clean);
      }
    }
  } else {
    const id = String(entry.id || entry.model || entry.modelName || '').trim().toLowerCase();
    if (id) {
      // 1) Explicit effort suffix on model ID (e.g. gemini-3.8-flash-high -> ['high'])
      const suffixEffort = extractModelEffortSuffix(id);
      if (suffixEffort) {
        efforts = [suffixEffort];
      } else if (/(?:^|[/._-])(?:codex|gpt-5|o3|o4)(?:[-._/]|$)/.test(id)) {
        // 2) OpenAI Codex / GPT-5 / o3 / o4 reasoning models
        efforts = ['low', 'medium', 'high', 'xhigh'];
      } else if (
        (id.includes('claude') && (id.includes('thinking') || /claude-(?:opus|sonnet)-4[-._]6/.test(id))) ||
        /(?:^|[/._-])gemini-4-/.test(id) ||
        id.includes('gemini-2.5-pro') ||
        id.includes('deepseek-reasoner') ||
        /(?:^|[/._-])deepseek-r1(?:[-._/]|$)/.test(id)
      ) {
        // 3) Claude thinking / 4.6, Gemini 4 / 2.5-pro, DeepSeek reasoner
        efforts = ['low', 'medium', 'high'];
      } else {
        // 4) Standard non-reasoning models (deepseek-chat, opencode/*-free, etc.)
        efforts = [];
      }
    }
  }

  const rawDefault = String(entry.defaultEffort || entry.default_effort || '').trim().toLowerCase();
  const defaultEffort =
    efforts.length === 0
      ? ''
      : rawDefault && efforts.includes(rawDefault)
        ? rawDefault
        : efforts.length === 1
          ? efforts[0]
          : efforts.includes('medium')
            ? 'medium'
            : efforts[0];

  return { efforts, defaultEffort };
}

export function matchModelWithEffortSuffix(baseCandidate = '', desiredEffort = '', isUsableFn = () => false) {
  const clean = String(baseCandidate || '').trim();
  if (!clean) return '';
  if (isUsableFn(clean)) return clean;

  // If baseCandidate has no effort suffix (e.g. antigravity/gemini-4-neon), try suffixed variants in catalog
  if (!extractModelEffortSuffix(clean)) {
    const cleanDesired = String(desiredEffort || '').trim().toLowerCase();
    const order = [];
    if (cleanDesired && VALID_EFFORT_SET.has(cleanDesired)) {
      order.push(cleanDesired);
    }
    for (const fb of ['medium', 'high', 'low', 'xhigh', 'minimal']) {
      if (!order.includes(fb)) order.push(fb);
    }
    for (const eff of order) {
      const suffixed = `${clean}-${eff}`;
      if (isUsableFn(suffixed)) return suffixed;
    }
  }
  return '';
}

export function stripAnsiCodes(text) {
  if (!text) return '';
  return String(text)
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    .replace(/(?:\x1B\[|\x9B)[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1B[@-Z\\-_]/g, '');
}

function normalizeAgyPlanTier(rawTier) {
  if (!rawTier) return '';
  let tier = stripAnsiCodes(String(rawTier)).trim();
  tier = tier.replace(/^[\s:\-–—|]+/, '').replace(/[\s|]+$/, '');
  if (/^(?:google\s+)?(?:ai\s+)?ultra\b/i.test(tier)) return 'AI Ultra';
  if (/^(?:google\s+)?(?:ai\s+)?pro\b/i.test(tier)) return 'AI Pro';
  if (/^(?:google\s+)?free\b/i.test(tier)) return 'Free';
  const m = tier.match(/^google\s+(.+)$/i);
  if (m) return m[1].trim();
  return tier.slice(0, 40);
}

function durationTextToSeconds(text) {
  if (!text) return null;
  const trimmed = String(text).trim();
  if (/<\s*1\s*(?:m|min|mins|minute|minutes|分钟|分)(?![a-z])/i.test(trimmed)) {
    return 30;
  }
  const re = /(\d+(?:\.\d+)?)\s*(days?|d|天|hours?|hrs?|hr|h|小时|时|minutes?|mins?|min|m|分钟|分|seconds?|secs?|sec|s|秒)(?![a-z])/gi;
  let match;
  let total = 0;
  let found = false;
  while ((match = re.exec(trimmed)) !== null) {
    found = true;
    const val = Number.parseFloat(match[1]);
    const unit = match[2].toLowerCase();
    if (/^(?:days?|d|天)$/.test(unit)) total += val * 86400;
    else if (/^(?:hours?|hrs?|hr|h|小时|时)$/.test(unit)) total += val * 3600;
    else if (/^(?:minutes?|mins?|min|m|分钟|分)$/.test(unit)) total += val * 60;
    else total += val;
  }
  return found ? Math.round(total) : null;
}

export function formatResetCountdownLabel(arg = {}) {
  const opts =
    typeof arg === 'number'
      ? { resetSeconds: arg }
      : arg && typeof arg === 'object'
        ? arg
        : {};
  const {
    resetAtUtc = '',
    resetAt = '',
    resetInSeconds = null,
    resetSeconds = null,
    nowMs = Date.now(),
    fallbackLabel = '',
  } = opts;
  const effectiveResetAt = resetAtUtc || resetAt || '';
  const rawSec =
    resetSeconds !== null && resetSeconds !== undefined
      ? Number(resetSeconds)
      : resetInSeconds !== null && resetInSeconds !== undefined
        ? Number(resetInSeconds)
        : NaN;
  let rem = null;
  if (effectiveResetAt) {
    const ts = Date.parse(effectiveResetAt);
    if (Number.isFinite(ts)) {
      rem = Math.floor((ts - nowMs) / 1000);
    }
  }
  if (rem === null && Number.isFinite(rawSec) && rawSec >= 0) {
    rem = Math.floor(rawSec);
  }
  if (rem === null) return fallbackLabel ? String(fallbackLabel).trim().slice(0, 48) : '';
  if (rem <= 0) return '即将重置';
  if (rem < 60) return '<1m后重置';
  if (rem < 3600) return `${Math.floor(rem / 60)}m后重置`;
  if (rem < 86400) {
    const h = Math.floor(rem / 3600);
    const m = Math.floor((rem % 3600) / 60);
    return `${h}h ${m}m后重置`;
  }
  const d = Math.floor(rem / 86400);
  const h = Math.floor((rem % 86400) / 3600);
  return `${d}天 ${h}h后重置`;
}

function makeQuotaBucket(remainingPct, { resetAtUtc = '', resetInSeconds = -1, nowMs = Date.now(), fallbackLabel = '' } = {}) {
  const num = Number(remainingPct);
  if (!Number.isFinite(num) || num < 0 || num > 100) return null;
  let finalResetAtUtc = '';
  let finalResetInSec = -1;
  if (resetAtUtc) {
    const ts = Date.parse(resetAtUtc);
    if (Number.isFinite(ts)) {
      finalResetAtUtc = new Date(ts).toISOString();
      finalResetInSec = resetInSeconds >= 0 ? Math.round(resetInSeconds) : Math.max(0, Math.round((ts - nowMs) / 1000));
    }
  }
  if (!finalResetAtUtc && Number.isFinite(resetInSeconds) && resetInSeconds >= 0) {
    finalResetInSec = Math.round(resetInSeconds);
    finalResetAtUtc = new Date(nowMs + finalResetInSec * 1000).toISOString();
  }
  const resetLabel = formatResetCountdownLabel({
    resetAtUtc: finalResetAtUtc,
    resetInSeconds: finalResetInSec,
    nowMs,
    fallbackLabel,
  });
  return {
    remainingPct: Math.round(num * 100) / 100,
    resetLabel,
    resetAtUtc: finalResetAtUtc,
    resetInSeconds: finalResetInSec,
  };
}

function resolveResetText(resetText, nowMs = Date.now()) {
  const clean = String(resetText || '').trim();
  if (!clean) return { resetAtUtc: '', resetInSeconds: -1, fallbackLabel: '' };
  const inMatch = clean.match(/resets?\s+in\s+([^)\]|;]+)/i);
  if (inMatch) {
    const secs = durationTextToSeconds(inMatch[1]);
    if (secs !== null) return { resetAtUtc: '', resetInSeconds: secs, fallbackLabel: '' };
  }
  const isoMatch = clean.match(/(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)/);
  if (isoMatch) {
    const ts = Date.parse(isoMatch[1]);
    if (Number.isFinite(ts)) return { resetAtUtc: new Date(ts).toISOString(), resetInSeconds: -1, fallbackLabel: '' };
  }
  const atMatch = clean.match(/resets?(?:\s+(?:at|on))?\s+([^)\]|;]+)/i);
  if (atMatch) {
    const tail = atMatch[1].trim();
    const secs = durationTextToSeconds(tail);
    if (secs !== null) return { resetAtUtc: '', resetInSeconds: secs, fallbackLabel: '' };
    const ts = Date.parse(tail);
    if (Number.isFinite(ts)) return { resetAtUtc: new Date(ts).toISOString(), resetInSeconds: -1, fallbackLabel: '' };
    return { resetAtUtc: '', resetInSeconds: -1, fallbackLabel: tail.slice(0, 48) };
  }
  const bareSecs = durationTextToSeconds(clean);
  if (bareSecs !== null) return { resetAtUtc: '', resetInSeconds: bareSecs, fallbackLabel: '' };
  return { resetAtUtc: '', resetInSeconds: -1, fallbackLabel: '' };
}

function getPropCI(obj, names) {
  if (!obj || typeof obj !== 'object') return undefined;
  const keys = Object.keys(obj);
  for (const name of names) {
    const target = name.toLowerCase();
    const hit = keys.find((k) => k.toLowerCase() === target);
    if (hit !== undefined && obj[hit] !== undefined && obj[hit] !== null) {
      return obj[hit];
    }
  }
  return undefined;
}

function convertJsonQuotaBucket(node, nowMs = Date.now()) {
  if (node === null || node === undefined) return null;
  if (typeof node === 'number') {
    const pct = node >= 0 && node <= 1 ? node * 100 : node;
    return makeQuotaBucket(pct, { nowMs });
  }
  if (typeof node !== 'object') return null;

  let remainingPct = null;
  const remPct = getPropCI(node, ['remaining_percent', 'remainingPercent', 'remaining_pct', 'remainingPct']);
  if (remPct !== undefined) {
    remainingPct = Number(remPct);
  } else {
    const remFrac = getPropCI(node, ['remaining_fraction', 'remainingFraction', 'remaining_ratio', 'remainingRatio']);
    if (remFrac !== undefined) {
      const v = Number(remFrac);
      remainingPct = v <= 1 ? v * 100 : v;
    } else {
      const usedPct = getPropCI(node, ['used_percent', 'usedPercent', 'used_pct', 'usedPct']);
      if (usedPct !== undefined) {
        remainingPct = 100 - Number(usedPct);
      } else {
        const usedFrac = getPropCI(node, ['used_fraction', 'usedFraction', 'used_ratio', 'usedRatio']);
        if (usedFrac !== undefined) {
          const v = Number(usedFrac);
          remainingPct = v <= 1 ? (1 - v) * 100 : 100 - v;
        }
      }
    }
  }
  if (remainingPct === null || !Number.isFinite(remainingPct)) return null;

  const resetAtUtc = String(
    getPropCI(node, ['reset_time', 'resetTime', 'reset_at', 'resetAt', 'reset_at_utc', 'resetAtUtc', 'resets_at', 'resetsAt']) || ''
  ).trim();
  const rawSec = getPropCI(node, ['reset_in_seconds', 'resetInSeconds', 'resets_in_seconds', 'resetsInSeconds', 'reset_seconds', 'resetSeconds']);
  let resetInSeconds = rawSec !== undefined && rawSec !== '' ? Math.round(Number(rawSec)) : -1;
  if (resetInSeconds < 0 && !resetAtUtc) {
    const resetInText = getPropCI(node, ['reset_in', 'resetIn', 'resets_in', 'resetsIn', 'reset_label', 'resetLabel']);
    if (resetInText) {
      const secs = durationTextToSeconds(String(resetInText));
      if (secs !== null) resetInSeconds = secs;
    }
  }
  const fallbackLabel = String(getPropCI(node, ['reset_label', 'resetLabel']) || '').trim();
  return makeQuotaBucket(remainingPct, { resetAtUtc, resetInSeconds, nowMs, fallbackLabel });
}

function parseAgyUsagePlainText(text, nowMs = Date.now()) {
  const result = { planTier: '', fiveHour: null, weekly: null };
  if (!text) return result;
  const clean = stripAnsiCodes(text);
  const lines = clean.split(/\r?\n/);
  let currentSection = 'primary';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (!result.planTier) {
      const tierMatch = line.match(/(?:current\s+plan|plan\s+tier|subscription|plan|tier)\s*[:：]\s*(.+)$/i);
      if (tierMatch) {
        result.planTier = normalizeAgyPlanTier(tierMatch[1]);
        continue;
      }
    }

    const hasPercent = /\d+(?:\.\d+)?\s*%/.test(line);
    const is5h = /(?:\b5[\s-]*hours?\b|\b5h\b|\bfive[\s-]*hours?\b|5小时)/i.test(line);
    const isWeekly = /(?:\bweekly\b|\b7[\s-]*days?\b|\b7d\b|每周|周额度|7天)/i.test(line);

    if (!hasPercent) {
      if (/\b(?:claude|gpt|openai|anthropic|3p|third[\s-]*party|partner)\b/i.test(line)) {
        currentSection = 'thirdParty';
      } else if (/\b(?:gemini|first[\s-]*party|1p|google\s+models?)\b/i.test(line)) {
        currentSection = 'primary';
      }
      continue;
    }
    if (!is5h && !isWeekly) continue;

    let lineSection = currentSection;
    if (/\b(?:claude|gpt|openai|anthropic|3p|third[\s-]*party)\b/i.test(line)) {
      lineSection = 'thirdParty';
    } else if (/\b(?:gemini|1p|first[\s-]*party)\b/i.test(line)) {
      lineSection = 'primary';
    }
    if (lineSection === 'thirdParty') continue;

    let remainingPct = null;
    let pctEndIdx = -1;
    let m;
    if ((m = line.match(/(\d+(?:\.\d+)?)\s*%\s*(?:used|consumed|spent|已用)/i))) {
      remainingPct = 100 - Number.parseFloat(m[1]);
      pctEndIdx = m.index + m[0].length;
    } else if ((m = line.match(/(?:used|consumed|spent|已用)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%/i))) {
      remainingPct = 100 - Number.parseFloat(m[1]);
      pctEndIdx = m.index + m[0].length;
    } else if ((m = line.match(/(\d+(?:\.\d+)?)\s*%\s*(?:remaining|left|available|剩余)/i))) {
      remainingPct = Number.parseFloat(m[1]);
      pctEndIdx = m.index + m[0].length;
    } else if ((m = line.match(/(?:remaining|left|available|剩余)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%/i))) {
      remainingPct = Number.parseFloat(m[1]);
      pctEndIdx = m.index + m[0].length;
    } else if ((m = line.match(/(\d+(?:\.\d+)?)\s*%/))) {
      const val = Number.parseFloat(m[1]);
      remainingPct = /\b(?:used|consumed|spent)\b|已用/i.test(line) ? 100 - val : val;
      pctEndIdx = m.index + m[0].length;
    }

    if (remainingPct === null || !Number.isFinite(remainingPct) || remainingPct < 0 || remainingPct > 100) {
      continue;
    }

    const afterPct = pctEndIdx >= 0 && pctEndIdx < line.length ? line.slice(pctEndIdx) : '';
    let resetInfo = resolveResetText(afterPct, nowMs);
    if (!resetInfo.resetAtUtc && resetInfo.resetInSeconds < 0 && i + 1 < lines.length) {
      const nextLine = lines[i + 1].trim();
      if (/^\(?resets?\b/i.test(nextLine)) {
        resetInfo = resolveResetText(nextLine, nowMs);
      }
    }

    const bucket = makeQuotaBucket(remainingPct, { ...resetInfo, nowMs });
    if (!bucket) continue;
    if (is5h && !result.fiveHour) result.fiveHour = bucket;
    else if (isWeekly && !result.weekly) result.weekly = bucket;
  }

  return result;
}

export function parseAgyUsageOutput(rawOutput, nowMs = Date.now()) {
  const clean = stripAnsiCodes(String(rawOutput || '')).trim();
  const fetchedAt = new Date(nowMs).toISOString();
  if (!clean) {
    return { ok: false, planTier: '', fiveHour: null, weekly: null, fetchedAt };
  }

  let jsonObj = parseJsonSafe(clean, null);
  if (!jsonObj || typeof jsonObj !== 'object') {
    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');
    if (start >= 0 && end > start) {
      jsonObj = parseJsonSafe(clean.slice(start, end + 1), null);
    }
  }

  let planTier = '';
  let fiveHour = null;
  let weekly = null;
  let groups = [];

  if (jsonObj && typeof jsonObj === 'object') {
    // Official `agy usage --json` (>= 1.5.22) format:
    // { status: "SUCCESS", command: { name: "usage", data: { groups: [{ name, buckets: [{ id, name, window: "5h"|"weekly", remaining_fraction, reset_time }] }] } } }
    const cmdDataGroups = jsonObj?.command?.data?.groups;
    if (
      String(jsonObj?.status || '').toUpperCase() === 'SUCCESS' &&
      Array.isArray(cmdDataGroups) &&
      cmdDataGroups.length > 0
    ) {
      for (const rawGrp of cmdDataGroups) {
        if (!rawGrp || typeof rawGrp !== 'object') continue;
        const grpName = String(rawGrp.name || '').trim() || 'Antigravity';
        let g5h = null;
        let gWk = null;
        const rawBuckets = Array.isArray(rawGrp.buckets) ? rawGrp.buckets : [];
        const normalizedBuckets = [];
        for (const b of rawBuckets) {
          if (!b || typeof b !== 'object') continue;
          const frac = Number(b.remaining_fraction);
          if (!Number.isFinite(frac)) continue;
          const pct = Math.round(Math.max(0, Math.min(1, frac)) * 10000) / 100;
          const resetIso = b.reset_time ? String(b.reset_time).trim() : '';
          const parsedResetMs = resetIso ? Date.parse(resetIso) : NaN;
          const hasValidReset = Number.isFinite(parsedResetMs) && parsedResetMs > 0;
          const resetInSec = hasValidReset ? Math.max(0, Math.round((parsedResetMs - nowMs) / 1000)) : null;
          const resetLabel = hasValidReset
            ? resetInSec > 60
              ? formatResetCountdownLabel({ resetSeconds: resetInSec })
              : '已到重置时间'
            : '正常周期';
          const bucketObj = {
            id: String(b.id || ''),
            name: String(b.name || ''),
            window: String(b.window || '').toLowerCase(),
            remainingPct: pct,
            usedPct: Math.round((100 - pct) * 100) / 100,
            remainingPercent: pct,
            usedPercent: Math.round((100 - pct) * 100) / 100,
            resetAt: hasValidReset ? new Date(parsedResetMs).toISOString() : '',
            resetAtUtc: hasValidReset ? new Date(parsedResetMs).toISOString() : '',
            resetInSeconds: resetInSec,
            resetLabel,
            resetText: resetLabel,
          };
          normalizedBuckets.push(bucketObj);
          const winKey = bucketObj.window;
          if (winKey === '5h' || winKey === 'five_hour' || winKey === 'five-hour') {
            g5h = bucketObj;
          } else if (winKey === 'weekly' || winKey === '7d' || winKey === 'seven_day') {
            gWk = bucketObj;
          }
        }
        if (g5h || gWk || normalizedBuckets.length > 0) {
          groups.push({ name: grpName, fiveHour: g5h, weekly: gWk, buckets: normalizedBuckets });
          if (/gemini/i.test(grpName)) {
            if (!fiveHour && g5h) fiveHour = g5h;
            if (!weekly && gWk) weekly = gWk;
          }
        }
      }
      if (!fiveHour && groups[0]?.fiveHour) fiveHour = groups[0].fiveHour;
      if (!weekly && groups[0]?.weekly) weekly = groups[0].weekly;
      if (!planTier && (fiveHour || weekly || groups.length > 0)) {
        planTier = 'Antigravity';
      }
    }

    let quotaObj = !fiveHour && !weekly ? getPropCI(jsonObj, ['quota']) : null;
    let container = jsonObj;
    if (!quotaObj) {
      const resNode = getPropCI(jsonObj, ['result', 'data']);
      if (resNode && typeof resNode === 'object') {
        const inner = getPropCI(resNode, ['quota']);
        if (inner) {
          quotaObj = inner;
          container = resNode;
        }
      }
    }
    const rawTier =
      getPropCI(jsonObj, ['plan_tier', 'planTier', 'plan', 'tier']) ||
      (container !== jsonObj ? getPropCI(container, ['plan_tier', 'planTier', 'plan', 'tier']) : '') ||
      (quotaObj ? getPropCI(quotaObj, ['plan_tier', 'planTier', 'plan', 'tier']) : '');
    if (rawTier) planTier = normalizeAgyPlanTier(String(rawTier));

    if (quotaObj && typeof quotaObj === 'object') {
      let n5 = getPropCI(quotaObj, ['gemini-5h', 'gemini_5h', 'five_hour', 'fiveHour', 'five-hour', '5h', 'primary_5h', 'primary-5h']);
      let nw = getPropCI(quotaObj, ['gemini-weekly', 'gemini_weekly', 'weekly', 'seven_day', 'sevenDay', '7d', 'primary_weekly', 'primary-weekly']);
      if (!n5 || !nw) {
        const gemGroup = getPropCI(quotaObj, ['gemini', 'primary', '1p']);
        if (gemGroup && typeof gemGroup === 'object') {
          if (!n5) n5 = getPropCI(gemGroup, ['5h', 'five_hour', 'fiveHour', 'five-hour']);
          if (!nw) nw = getPropCI(gemGroup, ['weekly', '7d', 'seven_day', 'sevenDay']);
        }
      }
      if (n5 !== undefined) fiveHour = convertJsonQuotaBucket(n5, nowMs);
      if (nw !== undefined) weekly = convertJsonQuotaBucket(nw, nowMs);
    }

    // If agy --output-format json wraps plain text inside response/result/output/text/message
    if (!fiveHour && !weekly) {
      const textCandidate = getPropCI(jsonObj, ['response', 'output', 'text', 'message', 'content', 'result']);
      if (typeof textCandidate === 'string' && textCandidate.trim()) {
        const parsedText = parseAgyUsagePlainText(textCandidate, nowMs);
        if (!planTier && parsedText.planTier) planTier = parsedText.planTier;
        fiveHour = parsedText.fiveHour;
        weekly = parsedText.weekly;
      }
    }
  }

  if (!fiveHour && !weekly) {
    const parsedText = parseAgyUsagePlainText(clean, nowMs);
    if (!planTier && parsedText.planTier) planTier = parsedText.planTier;
    fiveHour = parsedText.fiveHour;
    weekly = parsedText.weekly;
  }

  return {
    ok: Boolean(fiveHour || weekly || groups.length > 0),
    planTier,
    fiveHour,
    weekly,
    ...(groups.length > 0 ? { groups } : {}),
    fetchedAt,
  };
}

function defaultExecAgyUsage() {
  return new Promise((resolve, reject) => {
    const cmd = process.platform === 'win32' ? 'agy.exe' : 'agy';
    const args = ['usage', '--json'];
    execFile(
      cmd,
      args,
      { timeout: 22_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err && err.code === 'ENOENT' && cmd === 'agy.exe') {
          execFile(
            'agy',
            args,
            { timeout: 22_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
            (err2, stdout2, stderr2) => {
              if (err2 && !String(stdout2 || '').trim()) {
                return reject(err2);
              }
              resolve({ stdout: String(stdout2 || ''), stderr: String(stderr2 || '') });
            }
          );
          return;
        }
        if (err && !String(stdout || '').trim()) {
          return reject(err);
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

const defaultGeminiQuotaState = {
  cache: null,
  cachedAt: 0,
  lastManualAt: 0,
};

export async function fetchGeminiOfficialQuota({
  force = false,
  execFn = null,
  nowMs = Date.now(),
  state = defaultGeminiQuotaState,
} = {}) {
  const cooldownElapsed = state.lastManualAt > 0 ? nowMs - state.lastManualAt : GEMINI_QUOTA_COOLDOWN_MS;
  const cooldownRemainingSec =
    state.lastManualAt > 0 && cooldownElapsed < GEMINI_QUOTA_COOLDOWN_MS
      ? Math.max(1, Math.ceil((GEMINI_QUOTA_COOLDOWN_MS - cooldownElapsed) / 1000))
      : 0;

  if (force && cooldownRemainingSec > 0) {
    const base = state.cache || {
      status: 'unavailable',
      source: 'agy-cli',
      planTier: '',
      fiveHour: null,
      weekly: null,
      fetchedAt: '',
      reason: '暂无已缓存的官方额度数据',
    };
    return {
      ...base,
      cached: true,
      cooldownBlocked: true,
      cooldownRemainingSec,
      reason: `防风控冷却中，请 ${cooldownRemainingSec} 秒后再试`,
    };
  }

  if (!force && state.cache) {
    const ttl = state.cache.status === 'ready' ? GEMINI_QUOTA_CACHE_TTL_MS : GEMINI_QUOTA_UNAVAILABLE_TTL_MS;
    if (nowMs - state.cachedAt < ttl) {
      return {
        ...state.cache,
        cached: true,
        cooldownBlocked: false,
        cooldownRemainingSec,
      };
    }
  }

  if (force) {
    state.lastManualAt = nowMs;
  }

  try {
    const runner = typeof execFn === 'function' ? execFn : defaultExecAgyUsage;
    const execOut = await runner();
    const rawStdout = typeof execOut === 'string' ? execOut : String(execOut?.stdout || '');
    const rawStderr = typeof execOut === 'string' ? '' : String(execOut?.stderr || '');
    const parsed = parseAgyUsageOutput(rawStdout || rawStderr, nowMs);

    if (!parsed.ok) {
      const unavailable = {
        status: 'unavailable',
        source: 'agy-cli',
        planTier: parsed.planTier || '',
        fiveHour: null,
        weekly: null,
        fetchedAt: parsed.fetchedAt,
        reason: '未能从 agy /usage 输出中解析到额度信息（可能未登录或 CLI 版本输出格式变化）',
        cached: false,
        cooldownBlocked: false,
        cooldownRemainingSec: force ? Math.ceil(GEMINI_QUOTA_COOLDOWN_MS / 1000) : 0,
      };
      state.cache = unavailable;
      state.cachedAt = nowMs;
      return unavailable;
    }

    const ready = {
      status: 'ready',
      source: 'agy-cli',
      planTier: parsed.planTier || '',
      fiveHour: parsed.fiveHour,
      weekly: parsed.weekly,
      ...(Array.isArray(parsed.groups) && parsed.groups.length > 0 ? { groups: parsed.groups } : {}),
      fetchedAt: parsed.fetchedAt,
      reason: '',
      cached: false,
      cooldownBlocked: false,
      cooldownRemainingSec: force ? Math.ceil(GEMINI_QUOTA_COOLDOWN_MS / 1000) : 0,
    };
    state.cache = ready;
    state.cachedAt = nowMs;
    return ready;
  } catch (err) {
    const code = String(err?.code || '');
    let reason = '官方只读命令 agy /usage 查询不可用';
    if (code === 'ENOENT') {
      reason = '当前主机未安装 agy CLI，仅展示网关与聊天室计量';
    } else if (err?.killed || code === 'ETIMEDOUT') {
      reason = '官方只读命令 agy /usage 查询超时（>20s）';
    }
    const unavailable = {
      status: 'unavailable',
      source: 'agy-cli',
      planTier: '',
      fiveHour: null,
      weekly: null,
      fetchedAt: new Date(nowMs).toISOString(),
      reason,
      cached: false,
      cooldownBlocked: false,
      cooldownRemainingSec: force ? Math.ceil(GEMINI_QUOTA_COOLDOWN_MS / 1000) : 0,
    };
    state.cache = unavailable;
    state.cachedAt = nowMs;
    return unavailable;
  }
}

export function decoratePlanModels(rawPlanModels) {
  const rawOptions = Array.isArray(rawPlanModels)
    ? rawPlanModels
    : Array.isArray(rawPlanModels?.options)
      ? rawPlanModels.options
      : [];
  return rawOptions
    .filter((opt) => opt && typeof opt === 'object' && (opt.id || opt.model))
    .map((opt) => {
      const id = String(opt.id || opt.model);
      const provider = String(opt.provider || (id.startsWith('antigravity/') ? 'antigravity' : ''));
      const isAcp = isAcpModelEntry({ ...opt, id, provider });
      const available = opt.available !== false;
      const isDshSchedulable =
        opt.isDshSchedulable !== undefined ? Boolean(opt.isDshSchedulable) : available;
      const { efforts, defaultEffort } = inferModelEfforts({ ...opt, id, provider });
      return {
        ...opt,
        id,
        provider,
        isAcp,
        isDshSchedulable,
        efforts,
        defaultEffort,
        available,
      };
    });
}

export function pickPreferredAcpModel(models = [], opts = {}) {
  const preferredFamily = String(opts?.preferredFamily || '').trim().toLowerCase();
  const disabledSet =
    opts?.disabledSet instanceof Set
      ? opts.disabledSet
      : Array.isArray(opts?.disabledModelIds)
        ? new Set(opts.disabledModelIds.map((x) => String(x || '').trim()).filter(Boolean))
        : null;
  const list = decoratePlanModels(models).filter(
    (m) => m.available && !(disabledSet && disabledSet.has(m.id))
  );
  const availableAcp = list.filter((m) => m.isAcp);
  const availableSchedulable = list.filter((m) => m.isAcp || m.isDshSchedulable);
  if (availableSchedulable.length === 0) return '';

  // 1) Same-family available model first (ACP preferred, then DSH schedulable)
  if (preferredFamily) {
    const sameFamilyAcp = availableAcp.find((m) => extractModelSubfamily(m.id) === preferredFamily);
    if (sameFamilyAcp) return sameFamilyAcp.id;
    const sameFamilySched = availableSchedulable.find((m) => extractModelSubfamily(m.id) === preferredFamily);
    if (sameFamilySched) return sameFamilySched.id;
  }

  // 2) Prefer Gemini ACP models before non-Gemini antigravity models (e.g. antigravity/claude-*)
  const preferredGemini = availableAcp.find((m) => extractModelSubfamily(m.id) === 'gemini');
  if (preferredGemini) return preferredGemini.id;

  // 3) Next prefer any available antigravity/* ACP model
  const preferredAntigravity = availableAcp.find(
    (m) => m.provider === 'antigravity' || m.id.toLowerCase().startsWith('antigravity/')
  );
  if (preferredAntigravity) return preferredAntigravity.id;

  // 4) Any remaining available ACP or DSH schedulable model
  return availableAcp[0]?.id || availableSchedulable[0].id;
}

export function resolveDshSchedulableModelAndEffort({
  modelId = '',
  effort = '',
  models = [],
  disabledModelIds = null,
} = {}) {
  const cleanId = String(modelId || '').trim();
  const rawEff = String(effort || '').trim().toLowerCase();
  const list = Array.isArray(models) ? models.filter((m) => m && typeof m === 'object' && m.id) : [];
  const disabledSet =
    disabledModelIds instanceof Set
      ? disabledModelIds
      : Array.isArray(disabledModelIds)
        ? new Set(disabledModelIds.map((x) => String(x || '').trim()).filter(Boolean))
        : new Set();

  const schedulable = list.filter(
    (m) => m.available !== false && !m.blocked && m.isDshSchedulable !== false && !disabledSet.has(m.id)
  );

  const EFFORT_SUFFIX_RE = /-(none|minimal|low|medium|high|xhigh)$/i;
  const pickDshEffortForEntry = (entry, desiredEff) => {
    if (!entry) return desiredEff || null;
    const bakedSuffix = EFFORT_SUFFIX_RE.exec(String(entry.id || ''));
    if (bakedSuffix) return null;
    if (Array.isArray(entry.efforts) && entry.efforts.length === 0) return null;
    if (Array.isArray(entry.efforts) && entry.efforts.length > 0) {
      const supported = entry.efforts.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
      if (supported.length === 0) return null;
      if (desiredEff && supported.includes(desiredEff)) return desiredEff;
      if ((desiredEff === 'none' || desiredEff === 'minimal') && supported.includes('low')) return 'low';
      if (desiredEff === 'xhigh' && supported.includes('high')) return 'high';
      if (supported.includes('medium')) return 'medium';
      return supported[0];
    }
    return desiredEff || null;
  };

  if (schedulable.length === 0) {
    // No DSH plan-models catalog available (e.g., offline / cold cache / minimal mock):
    // bare antigravity/(gemini|claude)-* IDs require an effort suffix in DSH with effort: null.
    const baked = EFFORT_SUFFIX_RE.test(cleanId);
    if (!baked && /^antigravity\/(?:gemini|claude)-/i.test(cleanId)) {
      const normEff =
        rawEff === 'none' || rawEff === 'minimal'
          ? 'low'
          : rawEff === 'low' || rawEff === 'medium' || rawEff === 'high' || rawEff === 'xhigh'
            ? rawEff
            : 'medium';
      return {
        model: `${cleanId}-${normEff}`,
        effort: null,
        matched: null,
        remapped: true,
      };
    }
    return {
      model: cleanId,
      effort: baked ? null : rawEff || null,
      matched: null,
      remapped: false,
    };
  }

  const byId = new Map(schedulable.map((m) => [m.id, m]));
  const byLower = new Map(schedulable.map((m) => [m.id.toLowerCase(), m]));
  const lookup = (cand) => {
    const k = String(cand || '').trim();
    if (!k) return null;
    return byId.get(k) || byLower.get(k.toLowerCase()) || null;
  };

  // 1) Direct schedulable match
  const direct = lookup(cleanId);
  if (direct) {
    return {
      model: direct.id,
      effort: pickDshEffortForEntry(direct, rawEff),
      matched: direct,
      remapped: direct.id !== cleanId,
    };
  }

  // 2) Normalize effort preference order
  const inlineEff = EFFORT_SUFFIX_RE.exec(cleanId)?.[1]?.toLowerCase() || '';
  const targetEff = rawEff || inlineEff || 'medium';
  const effortOrder =
    targetEff === 'none' || targetEff === 'minimal' || targetEff === 'low'
      ? ['low', 'medium', 'high', 'xhigh']
      : targetEff === 'high'
        ? ['high', 'medium', 'xhigh', 'low']
        : targetEff === 'xhigh'
          ? ['xhigh', 'high', 'medium', 'low']
          : ['medium', 'low', 'high', 'xhigh'];

  const baseId = cleanId.replace(EFFORT_SUFFIX_RE, '').trim();
  const baseCandidates = [baseId];
  if (/^codex\//i.test(baseId)) {
    baseCandidates.push(baseId.replace(/^codex\//i, ''));
  } else if (/^antigravity\//i.test(baseId)) {
    baseCandidates.push(baseId.replace(/^antigravity\//i, ''));
  } else if (/^opencode\//i.test(baseId)) {
    baseCandidates.push(baseId.replace(/^opencode\//i, ''));
  } else if (/^deepseek\/deepseek-chat$/i.test(baseId) || /^deepseek-chat$/i.test(baseId)) {
    baseCandidates.push('deepseek-flash');
  } else if (/^deepseek\/deepseek-reasoner$/i.test(baseId) || /^deepseek-reasoner$/i.test(baseId)) {
    baseCandidates.push('deepseek-v4-pro');
  } else if (/^(?:gemini-|claude-)/i.test(baseId)) {
    baseCandidates.push(`antigravity/${baseId}`);
  }

  // Try exact alias match without effort suffix first (e.g. codex/gpt-5.6-luna -> gpt-5.6-luna, deepseek/deepseek-chat -> deepseek-flash)
  for (const cand of baseCandidates) {
    const m = lookup(cand);
    if (m) {
      return {
        model: m.id,
        effort: pickDshEffortForEntry(m, targetEff),
        matched: m,
        remapped: m.id !== cleanId,
      };
    }
  }

  // Try effort-suffixed DSH IDs (e.g. antigravity/gemini-4-hydrogen + low -> antigravity/gemini-4-hydrogen-low)
  for (const cand of baseCandidates) {
    for (const eff of effortOrder) {
      const m = lookup(`${cand}-${eff}`);
      if (m) {
        return {
          model: m.id,
          effort: pickDshEffortForEntry(m, eff),
          matched: m,
          remapped: m.id !== cleanId,
        };
      }
    }
  }

  // 3) Same-subfamily fallback among schedulable DSH models
  const family = extractModelSubfamily(cleanId);
  const pickedFallback = pickPreferredAcpModel(schedulable, { preferredFamily: family, disabledSet });
  const fallbackEntry = lookup(pickedFallback) || schedulable[0];
  return {
    model: fallbackEntry.id,
    effort: pickDshEffortForEntry(fallbackEntry, targetEff),
    matched: fallbackEntry,
    remapped: fallbackEntry.id !== cleanId,
  };
}

export const REPLY_MARKDOWN_FORMAT_PROMPT = [
  '[回复排版规范]',
  '- 当回答包含 2 个及以上独立部分（如结论、待补充信息、排查方向、可能原因、操作步骤）时，使用简洁的 `###` 小标题分段，每段之间留空行，不要把多个主题平铺在纯文本里；列表项保持简明清晰。',
  '- 简短单句或单一主题回复保持自然精炼，无需强行套用小标题。',
].join('\n');

export function buildAcpTaskSpec({
  role = null,
  promptContext = '',
  userContent = '',
  acpModelId = '',
  ttl = 900,
  effort = null,
  permissionMode = 'full_access',
} = {}) {
  const model = String(acpModelId || '').trim();
  if (!model || !ACP_MODEL_ID_RE.test(model)) {
    throw createHttpError(400, '无效的 ACP 模型 ID');
  }
  const mode = permissionMode === 'sandbox' ? 'sandbox' : 'full_access';
  const rawRoleId =
    typeof role === 'string'
      ? role.trim()
      : role && typeof role === 'object' && role.id !== undefined && role.id !== null
        ? String(role.id).trim()
        : '';
  const roleId = rawRoleId ? sanitizeRoleId(rawRoleId) : '';
  const MAX_PROMPT_CHARS = 16000;
  const MAX_ROLE_CHARS = 1500;
  const MIN_USER_RESERVE_CHARS = 6500;
  const CONTEXT_ELLIPSIS = '\n\n...[历史上下文已压缩，中间部分省略]...\n\n';

  const sandboxPrefix =
    mode === 'sandbox'
      ? '[[KURO_SANDBOX_MODE]]\n[权限模式：沙箱受限] 用户已手动开启沙箱模式，仅允许只读分析，不要执行修改系统、写入或高危命令。\n\n'
      : '';
  const fullAccessHeader =
    mode === 'full_access'
      ? '[权限模式：full_access 完全权限] 当前会话以完全权限运行，可直接调用 homenet MCP（WAF 日志、反向代理、PVE、VPS、Mesh 等）、github/gitlab/gmail/fnos MCP、docker 及 shell 命令进行真实核验与执行。'
      : '';

  let roleBlock = '';
  if (role && typeof role === 'object') {
    const roleLines = [`[角色设定] 你当前扮演「${role.name || role.id}」${role.title ? `（${role.title}）` : ''}。`];
    if (role.definition) roleLines.push(`职责定义：${role.definition}`);
    else if (role.desc) roleLines.push(`职责描述：${role.desc}`);
    roleBlock = roleLines.join('\n').slice(0, MAX_ROLE_CHARS);
  }
  const rawContext = promptContext ? String(promptContext).trim() : '';
  const formatBlock = rawContext.includes('[回复排版规范]') ? '' : REPLY_MARKDOWN_FORMAT_PROMPT;
  const headerBlock = [roleBlock, fullAccessHeader, formatBlock].filter(Boolean).join('\n\n');
  const userBlock = `[用户指令]\n${String(userContent || '').trim()}`;

  // Guarantee sandboxPrefix + headerBlock + [用户指令] tail are never blindly sliced off by a large promptContext;
  // trim ONLY the middle promptContext with head+tail preservation when over budget.
  const maxUserAllowed = Math.max(
    MIN_USER_RESERVE_CHARS,
    MAX_PROMPT_CHARS - sandboxPrefix.length - headerBlock.length - (headerBlock ? 2 : 0)
  );
  let finalUserBlock = userBlock;
  if (finalUserBlock.length > maxUserAllowed) {
    const userEllipsis = '\n...[超长用户内容中间部分已省略]...\n';
    const keepTotal = Math.max(0, maxUserAllowed - userEllipsis.length);
    const keepHead = Math.ceil(keepTotal * 0.6);
    const keepTail = keepTotal - keepHead;
    finalUserBlock =
      keepTotal > 0
        ? `${finalUserBlock.slice(0, keepHead)}${userEllipsis}${finalUserBlock.slice(-keepTail)}`
        : finalUserBlock.slice(0, maxUserAllowed);
  }

  let finalContext = rawContext;
  if (finalContext) {
    const separatorsLen = (headerBlock ? 2 : 0) + 2;
    const contextBudget =
      MAX_PROMPT_CHARS - sandboxPrefix.length - headerBlock.length - finalUserBlock.length - separatorsLen;
    if (contextBudget <= 0) {
      finalContext = '';
    } else if (finalContext.length > contextBudget) {
      // Detect and preserve long-term memory block so head+tail truncation never amputates it from the middle
      const MEMORY_MARKER_RE =
        /\[小黑主动中枢上下文[^\n]*\]|\[长期记忆[^\n]*\]|\[全局个人习惯摘要\]|【用户手写动态关注清单[^\n]*】/;
      const MEMORY_CONT_RE =
        /^(?:\[小黑主动中枢上下文|\[长期记忆|\[全局个人习惯摘要\]|\[[a-z0-9_-]+\s*专属长期经验\]|\[相关细粒度记忆召回\]|\[用户长期关注规则\]|\[关注规则\]|\[未闭环事项\]|\[待办\/未闭环\]|【用户手写动态关注清单)/i;
      const maxPreservedMemoryChars = Math.min(2200, Math.max(240, Math.floor(contextBudget * 0.35)));
      let preservedMemory = '';
      let contextWithoutMemory = finalContext;

      if (MEMORY_MARKER_RE.test(finalContext)) {
        const paragraphs = finalContext.split(/\n{2,}/);
        const memoryParts = [];
        const restParts = [];
        let insideMemorySection = false;
        for (const para of paragraphs) {
          const trimmedPara = para.trim();
          if (!trimmedPara) continue;
          const hasMarker = MEMORY_MARKER_RE.test(trimmedPara);
          if (hasMarker || (insideMemorySection && MEMORY_CONT_RE.test(trimmedPara))) {
            insideMemorySection = true;
            if (trimmedPara.length <= maxPreservedMemoryChars) {
              memoryParts.push(trimmedPara);
            } else {
              // Single-newline oversized block: extract from memory marker up to next section or budget
              const match = trimmedPara.match(MEMORY_MARKER_RE);
              const startIdx = match?.index ?? 0;
              const before = trimmedPara.slice(0, startIdx).trim();
              const afterStart = trimmedPara.slice(startIdx);
              const nextSectionMatch = afterStart
                .slice(1)
                .match(/\n(?:\[(?!小黑主动中枢上下文|长期记忆|全局个人习惯摘要|[a-z0-9_-]+\s*专属长期经验|相关细粒度记忆召回|用户长期关注规则|关注规则|未闭环事项|待办\/未闭环)|===\s|---\s)/i);
              const endOffset = nextSectionMatch ? nextSectionMatch.index + 1 : afterStart.length;
              const memSlice = afterStart.slice(0, Math.min(endOffset, maxPreservedMemoryChars)).trim();
              const trailing = afterStart.slice(endOffset).trim();
              if (before) restParts.push(before);
              if (memSlice) memoryParts.push(memSlice);
              if (trailing) restParts.push(trailing);
              insideMemorySection = false;
            }
          } else {
            insideMemorySection = false;
            restParts.push(trimmedPara);
          }
        }
        if (memoryParts.length > 0) {
          preservedMemory = memoryParts.join('\n\n').slice(0, maxPreservedMemoryChars).trim();
          contextWithoutMemory = restParts.join('\n\n');
        }
      }

      if (preservedMemory) {
        const midEllipsis = CONTEXT_ELLIPSIS;
        const overheadWithBoth = preservedMemory.length + midEllipsis.length * 2;
        if (contextBudget > overheadWithBoth + 80) {
          const keepTotal = contextBudget - overheadWithBoth;
          if (contextWithoutMemory.length <= keepTotal) {
            finalContext = contextWithoutMemory
              ? `${contextWithoutMemory}\n\n${preservedMemory}`
              : preservedMemory;
          } else {
            const keepHead = Math.ceil(keepTotal * 0.45);
            const keepTail = keepTotal - keepHead;
            finalContext = `${contextWithoutMemory.slice(0, keepHead)}${midEllipsis}${preservedMemory}${midEllipsis}${contextWithoutMemory.slice(-keepTail)}`;
          }
        } else {
          // Very tight budget: prioritize preserved memory + tail
          const memCap = Math.min(preservedMemory.length, Math.max(120, Math.floor(contextBudget * 0.6)));
          const memChunk = preservedMemory.slice(0, memCap);
          const tailCap = Math.max(0, contextBudget - memChunk.length - 2);
          finalContext =
            tailCap > 0 && contextWithoutMemory
              ? `${memChunk}\n\n${contextWithoutMemory.slice(-tailCap)}`
              : memChunk.slice(0, contextBudget);
        }
      } else if (contextBudget <= CONTEXT_ELLIPSIS.length + 40) {
        finalContext = finalContext.slice(-contextBudget);
      } else {
        const keepTotal = contextBudget - CONTEXT_ELLIPSIS.length;
        const keepHead = Math.ceil(keepTotal * 0.45);
        const keepTail = keepTotal - keepHead;
        finalContext = `${finalContext.slice(0, keepHead)}${CONTEXT_ELLIPSIS}${finalContext.slice(-keepTail)}`;
      }
    }
  }

  const sections = [];
  if (headerBlock) sections.push(headerBlock);
  if (finalContext) sections.push(finalContext);
  sections.push(finalUserBlock);
  const finalPrompt = `${sandboxPrefix}${sections.join('\n\n')}`;
  const safeTtl = parseIntClamped(ttl, 900, 1, 86400);

  // DSH schedule_model.validate_spec accepts { prompt, role, scheduled_model, ttl }
  return {
    prompt: finalPrompt,
    ...(roleId ? { role: roleId } : {}),
    scheduled_model: {
      model,
      effort: effort ? String(effort).slice(0, 32) : null,
    },
    ttl: safeTtl,
  };
}

export const BUILTIN_DSH_ROLES = Object.freeze([
  Object.freeze({
    id: 'chief',
    name: '群管家',
    shortLabel: '管',
    tone: 'indigo',
    title: '总管 / 团队统筹',
    desc: '负责群内静默分派、多角色团队编排与持久化对话协调',
    definition: '统筹团队拆解目标、自动派单并组织 EGM 自动审核复核。',
    avatar: 'chief',
    color: '#6366f1',
    builtin: true,
    isSteward: true,
    isReviewer: false,
    keywords: ['总管', '统筹', '协调', '编排', '团队', '计划', '总结全局'],
    defaultModel: 'antigravity/gemini-4-neon',
    autoModel: true,
    enabled: true,
  }),
  Object.freeze({
    id: 'developer',
    name: '开发员',
    shortLabel: '发',
    tone: 'blue',
    title: '软件研发 / 调试',
    desc: '负责前后端代码实现、缺陷修复、单元测试与架构重构',
    definition: '专注于工程代码编写、接口联调、排错修复与自动化测试。',
    avatar: 'developer',
    color: '#0ea5e9',
    builtin: true,
    isSteward: false,
    isReviewer: false,
    keywords: ['代码', '开发', '编程', 'bug', '修复', '重构', '接口', 'api', 'sql', '前端', '后端', '测试', 'git', '脚本', '函数', 'node', 'python', 'c++', 'qt'],
    defaultModel: 'antigravity/gemini-4-neon',
    autoModel: true,
    enabled: true,
  }),
  Object.freeze({
    id: 'reviewer',
    name: '自动审核员',
    shortLabel: '审',
    tone: 'teal',
    title: 'EGM 双路复核',
    desc: '负责 EGM 双路独立复核、代码/方案质量审查与风险把关',
    definition: '在关键交付与团队协同任务中执行双路独立复核，核验逻辑与边界风险。',
    avatar: 'reviewer',
    color: '#8b5cf6',
    builtin: true,
    isSteward: false,
    isReviewer: true,
    keywords: ['审核', '复核', '评审', 'review', 'egm', '检查', '验收', '把关', '走查', '核对'],
    defaultModel: 'antigravity/gemini-4-carbon',
    autoModel: true,
    enabled: true,
  }),
  Object.freeze({
    id: 'operator',
    name: '运维专员',
    shortLabel: '维',
    tone: 'green',
    title: '系统运维 / 基础设施',
    desc: '负责服务器巡检、PVE/Docker/网络排查、部署与故障恢复',
    definition: '处理主机运维、容器编排、网络路由、DNS、TLS 证书与日志定位。',
    avatar: 'operator',
    color: '#10b981',
    builtin: true,
    isSteward: false,
    isReviewer: false,
    keywords: ['运维', '服务器', '主机', 'pve', 'docker', 'systemd', 'nginx', '网络', '路由', 'dns', '重启', '部署', '磁盘', '内存', 'cpu', '端口', '容器', '日志', 'headscale', 'vps'],
    defaultModel: 'antigravity/gemini-4-neon',
    autoModel: true,
    enabled: true,
  }),
  Object.freeze({
    id: 'researcher',
    name: '调研员',
    shortLabel: '研',
    tone: 'amber',
    title: '情报检索 / 对比调研',
    desc: '负责技术调研、竞品对比、资料检索与证据汇总',
    definition: '检索资料并输出结构化方案对比、来源引用与决策建议。',
    avatar: 'researcher',
    color: '#f59e0b',
    builtin: true,
    isSteward: false,
    isReviewer: false,
    keywords: ['调研', '研究', '对比', '分析', '检索', '搜索', '选型', '报告', '方案对比', '资料', '评测', '趋势'],
    defaultModel: 'antigravity/gemini-4-carbon',
    autoModel: true,
    enabled: true,
  }),
  Object.freeze({
    id: 'office',
    name: '办公助理',
    shortLabel: '办',
    tone: 'teal',
    title: '文档 / 日程 / 纪要',
    desc: '负责会议纪要、周报总结、表格整理与日常事务跟进',
    definition: '整理待办、提炼纪要、起草规范化工作汇报与日常文档。',
    avatar: 'office',
    color: '#14b8a6',
    builtin: true,
    isSteward: false,
    isReviewer: false,
    keywords: ['文档', '纪要', '周报', '日程', '邮件', '总结', '待办', '表格', '汇报', '会议', '整理', '随手记'],
    defaultModel: 'antigravity/gemini-4-neon',
    autoModel: true,
    enabled: true,
  }),
  Object.freeze({
    id: 'creator',
    name: '创作者',
    shortLabel: '创',
    tone: 'rose',
    title: '内容 / 文案 / 设计',
    desc: '负责文案撰写、视觉创意、页面交互设计与多媒介内容创作',
    definition: '创作高质量文案、宣传内容、故事脚本与视觉设计构思。',
    avatar: 'creator',
    color: '#ec4899',
    builtin: true,
    isSteward: false,
    isReviewer: false,
    keywords: ['文案', '创作', '设计', '海报', '润色', '排版', '文章', '标题', '宣传', '故事', '脚本', '创意', 'ui'],
    defaultModel: 'antigravity/gemini-4-neon',
    autoModel: true,
    enabled: true,
  }),
  Object.freeze({
    id: 'guardian',
    name: '安全守卫',
    shortLabel: '安',
    tone: 'rose',
    title: '安全审计 / 权限风控',
    desc: '负责安全审计、WAF 规则、权限治理、漏洞排查与风险拦截',
    definition: '守护系统边界安全、审查高危操作、分析攻击事件并提出加固建议。',
    avatar: 'guardian',
    color: '#ef4444',
    builtin: true,
    isSteward: false,
    isReviewer: false,
    keywords: ['安全', '审计', 'waf', '防火墙', '权限', '漏洞', '加密', '证书', '攻击', '风控', '拦截', '密钥', 'token', '鉴权'],
    defaultModel: 'antigravity/gemini-4-neon',
    autoModel: true,
    enabled: true,
  }),
]);

function deriveRoleTone(roleId = '', color = '') {
  const c = String(color || '').toLowerCase();
  if (c.includes('6366f1') || c.includes('8b5cf6') || c.includes('5856d6')) return 'indigo';
  if (c.includes('0ea5e9') || c.includes('007aff') || c.includes('38bdf8')) return 'blue';
  if (c.includes('14b8a6') || c.includes('2dd4bf')) return 'teal';
  if (c.includes('10b981') || c.includes('22c55e')) return 'green';
  if (c.includes('f59e0b') || c.includes('fb923c')) return 'amber';
  if (c.includes('ec4899') || c.includes('ef4444') || c.includes('f43f5e')) return 'rose';
  const str = String(roleId || 'role');
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return ROLE_TONES[hash % ROLE_TONES.length];
}

function deriveRoleShortLabel(role = {}) {
  if (role.shortLabel && String(role.shortLabel).trim()) {
    return String(role.shortLabel).trim().slice(0, 2);
  }
  const name = String(role.name || role.id || 'A').trim();
  return name.slice(0, 1) || 'A';
}

function stringifyErrorNode(node, depth = 0) {
  if (node === null || node === undefined || depth > 6) return '';
  if (typeof node === 'string') return node.trim();
  if (typeof node === 'number' || typeof node === 'boolean') return String(node);
  if (Array.isArray(node)) {
    const parts = node
      .map((item) => {
        if (item && typeof item === 'object' && (item.msg !== undefined || item.message !== undefined)) {
          const loc = Array.isArray(item.loc)
            ? item.loc.filter((seg) => seg !== 'body').join('.')
            : typeof item.loc === 'string'
              ? item.loc.trim()
              : '';
          const msg = stringifyErrorNode(item.msg ?? item.message, depth + 1);
          return loc && msg ? `${loc}: ${msg}` : msg || loc;
        }
        return stringifyErrorNode(item, depth + 1);
      })
      .filter(Boolean);
    return parts.join('; ');
  }
  if (typeof node === 'object') {
    for (const key of ['detail', 'error', 'message', 'msg', 'reason']) {
      if (node[key] !== undefined && node[key] !== null) {
        const extracted = stringifyErrorNode(node[key], depth + 1);
        if (extracted) return extracted;
      }
    }
    try {
      const json = JSON.stringify(node);
      return json && json !== '{}' ? json.slice(0, 220) : '';
    } catch {
      return '';
    }
  }
  return '';
}

function createHttpError(statusCode, message, extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function parseBoolStrict(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function parseIntClamped(val, fallback, min, max) {
  const n = Number.parseInt(String(val ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseJsonSafe(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function makeIdempotencyKey(prefix = 'hub') {
  const safePrefix = String(prefix || 'hub')
    .replace(/[^a-zA-Z0-9_.-]/g, '')
    .slice(0, 24) || 'hub';
  const rand = crypto.randomBytes(12).toString('hex');
  return `${safePrefix}-${Date.now().toString(36)}-${rand}`.slice(0, 100);
}

function normalizeIdempotencyKey(key, fallbackPrefix = 'hub') {
  const candidate = String(key || '').trim();
  if (candidate && IDEMPOTENCY_KEY_RE.test(candidate)) {
    return candidate;
  }
  return makeIdempotencyKey(fallbackPrefix);
}

function sanitizeRoleId(roleId) {
  const id = String(roleId ?? '').trim();
  if (!SAFE_ROLE_ID_RE.test(id)) {
    throw createHttpError(400, '无效的角色 ID');
  }
  return id;
}

function sanitizeTaskId(tid) {
  const id = String(tid ?? '').trim();
  if (!SAFE_TASK_ID_RE.test(id)) {
    throw createHttpError(400, '无效的 DSH 任务 ID');
  }
  return id;
}

function createAbortError(reason) {
  const msg =
    reason instanceof Error && reason.message
      ? reason.message
      : typeof reason === 'string' && reason.trim()
        ? reason.trim()
        : '模型网关请求已取消';
  const err = new Error(msg);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  if (reason !== undefined) err.cause = reason;
  return err;
}

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

function isStaleKeepAliveError(err) {
  if (!err || isAbortError(err) || err.statusCode) return false;
  const code = String(err.code || '').toUpperCase();
  if (code === 'ECONNRESET' || code === 'EPIPE') return true;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('socket hang up');
}

function splitGatewayBaseUrls(rawUrl = '') {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return { base: '', rootBase: '', v1Base: '' };
  let normalized = trimmed;
  try {
    normalized = normalizeBaseUrl(trimmed, 'openai-chat');
  } catch {
    normalized = trimmed.replace(/(\/v1){2,}$/i, '/v1');
  }
  const rootBase = normalized.replace(/\/v1$/i, '');
  const v1Base = /\/v\d+(?:beta\d*)?$/i.test(normalized) ? normalized : `${normalized}/v1`;
  return { base: normalized, rootBase, v1Base };
}

export class DshAdapter {
  constructor(config, db = null, opts = {}) {
    this.config = config || {};
    this.db = db;
    this.vault = opts?.vault || null;
    this.modelGateway = opts?.modelGateway || null;
    // Dedicated HTTP/HTTPS Keep-Alive agents for DSH & Model Gateway — never mutate process.env.NODE_TLS_REJECT_UNAUTHORIZED
    this._secureAgent = new https.Agent({
      rejectUnauthorized: true,
      keepAlive: true,
      keepAliveMsecs: 15_000,
      maxSockets: 24,
      maxFreeSockets: 8,
    });
    this._insecureAgent = new https.Agent({
      rejectUnauthorized: false,
      keepAlive: true,
      keepAliveMsecs: 15_000,
      maxSockets: 24,
      maxFreeSockets: 8,
    });
    this._httpAgent = new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 15_000,
      maxSockets: 24,
      maxFreeSockets: 8,
    });
    this._planModelsCache = { at: 0, url: '', options: null };
    this._profilesCache = { at: 0, url: '', data: null };
    this._profilesCacheGen = 0;
    this._gatewayModelsCacheGen = 0;
    this._planModelsCacheGen = 0;
    this._geminiQuotaState = { cache: null, cachedAt: 0, lastManualAt: 0 };
    this._deepseekBalanceCache = { at: 0, data: null };
    this._host12QuotaCache = { at: 0, data: null };
    this._gatewayModelsCache = { at: 0, ids: null, url: '' };
    this._gatewayModelsInfoCache = { at: 0, url: '', keyHash: '', data: null };
    this._inFlightProfiles = new Map();
    this._inFlightRoles = new Map();
    this._inFlightPlanModels = new Map();
    this._inFlightGatewayModels = new Map();
    this._inFlightHost12Quota = new Map();
    this._readConfigStmt = null;
    this._readConfigStmtDb = null;
  }

  invalidateProfilesCache() {
    this._profilesCacheGen += 1;
    this._profilesCache = { at: 0, url: '', data: null };
    this._inFlightProfiles.clear();
    this._inFlightRoles.clear();
  }

  getCachedGatewayModels() {
    return this._gatewayModelsCache;
  }

  getCachedHost12QuotaSummary() {
    return this._host12QuotaCache?.data || null;
  }

  invalidatePlanModelsCache() {
    this._planModelsCacheGen += 1;
    this._planModelsCache = { at: 0, url: '', options: null };
    this._inFlightPlanModels.clear();
  }

  invalidateGatewayModelsCache() {
    this._gatewayModelsCacheGen += 1;
    this._planModelsCacheGen += 1;
    this._gatewayModelsCache = { at: 0, ids: null, url: '' };
    this._gatewayModelsInfoCache = { at: 0, url: '', keyHash: '', data: null };
    this._planModelsCache = { at: 0, url: '', options: null };
    this._inFlightGatewayModels.clear();
    this._inFlightPlanModels.clear();
  }

  invalidateModelsCache() {
    this.invalidateGatewayModelsCache();
  }

  _readDbConfigMap() {
    const map = {};
    const sqliteDb = this.db?.db;
    if (!sqliteDb) return map;
    try {
      if (this._readConfigStmtDb !== sqliteDb || !this._readConfigStmt) {
        this._readConfigStmt = sqliteDb.prepare('SELECT key, value FROM agent_chat_config');
        this._readConfigStmtDb = sqliteDb;
      }
      const rows = this._readConfigStmt.all();
      for (const row of rows) {
        if (row && typeof row.key === 'string') {
          map[row.key] = String(row.value ?? '');
        }
      }
    } catch {
      this._readConfigStmt = null;
      this._readConfigStmtDb = null;
      // agent_chat_config table may not be initialized yet
    }
    return map;
  }

  _readDbSkillsList() {
    if (!this.db?.db) return [];
    try {
      const rows = this.db.db
        .prepare('SELECT * FROM agent_chat_skills WHERE enabled = 1 ORDER BY updated_at DESC, rowid ASC')
        .all();
      return rows.map((row) => ({
        id: row.id,
        name: row.name || '',
        command: row.command || '',
        category: row.category || 'general',
        description: row.description || '',
        instruction: row.instruction || '',
        enabled: row.enabled !== 0,
        roleIds: parseJsonSafe(row.role_ids_json, []),
        source: row.source || 'custom',
        sourceUrl: String(row.source_url || '').trim(),
        createdAt: row.created_at || '',
        updatedAt: row.updated_at || '',
      }));
    } catch {
      // agent_chat_skills table may not be initialized yet
      return [];
    }
  }

  _readDisabledModelSet() {
    const cfgMap = this._readDbConfigMap();
    const raw = cfgMap.disabled_model_ids;
    if (!raw) return new Set();
    const parsed = parseJsonSafe(raw, []);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.map((x) => String(x || '').trim()).filter(Boolean));
  }

  _readDbRolePrefsMap() {
    const map = new Map();
    if (!this.db?.db) return map;
    try {
      const rows = this.db.db.prepare('SELECT * FROM agent_chat_role_prefs').all();
      for (const row of rows) {
        if (!row?.role_id) continue;
        const autoModel =
          row.auto_model === 0 || row.auto_model === '0'
            ? false
            : row.auto_model === 1 || row.auto_model === '1'
              ? true
              : null;
        const allowSelfEscalation =
          row.allow_self_escalation === 1 || row.allow_self_escalation === '1' || row.allow_self_escalation === true;
        map.set(row.role_id, {
          roleId: row.role_id,
          name: row.name || '',
          desc: row.desc || '',
          definition: row.definition || '',
          avatar: row.avatar || '',
          color: row.color || '',
          keywords: parseJsonSafe(row.keywords_json, []),
          defaultModel: row.default_model || '',
          autoModel,
          allowSelfEscalation,
          thoughtLevel: normalizeRoleThoughtLevel(row.thought_level),
          enabled: row.enabled !== 0,
          isCustom: Boolean(row.is_custom),
          updatedAt: row.updated_at || '',
        });
      }
    } catch {
      // agent_chat_role_prefs table may not be initialized yet
    }
    return map;
  }

  _resolveSecretRef(rawVal = '') {
    const clean = String(rawVal ?? '').trim();
    if (!clean) return '';
    if (clean.startsWith('vault://')) {
      if (typeof this.vault?.resolveSecretRef === 'function') {
        try {
          const resolved = this.vault.resolveSecretRef(clean);
          return typeof resolved === 'string' ? resolved.trim() : '';
        } catch {
          return '';
        }
      }
      return '';
    }
    return clean;
  }

  getEffectiveConfig(override = null) {
    const dbMap = this._readDbConfigMap();
    const envDsh = this.config?.dsh || {};

    const persistedDshUrl = (
      (dbMap.dsh_url && dbMap.dsh_url.trim()) ||
      (envDsh.url && String(envDsh.url).trim()) ||
      ''
    ).replace(/\/+$/, '');
    const baseUrl = persistedDshUrl || DEFAULT_DSH_URL;

    const rawSavedToken =
      dbMap.dsh_api_token !== undefined && dbMap.dsh_api_token !== ''
        ? dbMap.dsh_api_token.trim()
        : String(envDsh.apiToken || '').trim();
    const savedToken = this._resolveSecretRef(rawSavedToken);

    const savedTlsInsecure =
      dbMap.dsh_tls_insecure !== undefined && dbMap.dsh_tls_insecure !== ''
        ? parseBoolStrict(dbMap.dsh_tls_insecure, false)
        : parseBoolStrict(envDsh.tlsInsecure, false);

    const savedTimeoutMs =
      dbMap.dsh_timeout_ms !== undefined && dbMap.dsh_timeout_ms !== ''
        ? parseIntClamped(dbMap.dsh_timeout_ms, DEFAULT_DSH_TIMEOUT_MS, 1000, 120000)
        : parseIntClamped(envDsh.timeoutMs, DEFAULT_DSH_TIMEOUT_MS, 1000, 120000);

    const idleSplitMinutes = parseIntClamped(dbMap.idle_split_minutes, 0, 0, 10080);
    const continuousWindowSec = parseIntClamped(dbMap.continuous_window_sec, 180, 10, 3600);
    const contextBudgetTokens = parseIntClamped(dbMap.context_budget_tokens, 12000, 1000, 128000);
    const autoEgmReview = parseBoolStrict(dbMap.auto_egm_review, true);
    const rawExecMode = String(dbMap.execution_mode || DEFAULT_EXECUTION_MODE).trim();
    const executionMode = VALID_EXECUTION_MODES.has(rawExecMode) ? rawExecMode : DEFAULT_EXECUTION_MODE;
    const defaultAcpModel = String(dbMap.default_acp_model || '').trim() || DEFAULT_ACP_MODEL;
    const persistedGatewayUrl = (
      (dbMap.model_gateway_url && dbMap.model_gateway_url.trim()) ||
      (envDsh.modelGatewayUrl && String(envDsh.modelGatewayUrl).trim()) ||
      ''
    ).replace(/\/+$/, '');
    const legacyModelGatewayUrl = persistedGatewayUrl || DEFAULT_MODEL_GATEWAY_URL;
    const rawGatewayKey =
      dbMap.model_gateway_key !== undefined
        ? dbMap.model_gateway_key.trim()
        : String(envDsh.modelGatewayKey || '').trim();
    const modelGatewayKey = this._resolveSecretRef(rawGatewayKey);
    const deepseekApiKey = String(envDsh.deepseekApiKey || '').trim();

    const dynamicGatewayReady = Boolean(
      typeof this.modelGateway?.isReady === 'function' && this.modelGateway.isReady()
    );
    let modelGatewayUrl = legacyModelGatewayUrl;
    let primaryProviderId = '';
    let primaryProviderName = '';
    if (!modelGatewayUrl && dynamicGatewayReady) {
      try {
        const resolved = this.modelGateway.resolveTarget?.({ slot: 'balanced' });
        let primaryProvider = resolved?.candidates?.[0]?.provider || null;
        if (!primaryProvider) {
          const enabledProviders =
            this.modelGateway.listProviders?.({ includeDisabled: false, includeModels: false }) || [];
          primaryProvider = enabledProviders[0] || null;
        }
        if (primaryProvider) {
          primaryProviderId = String(primaryProvider.id || '');
          primaryProviderName = String(primaryProvider.name || '');
          if (primaryProvider.baseUrl) {
            modelGatewayUrl = String(primaryProvider.baseUrl).trim().replace(/\/+$/, '');
          }
        }
      } catch {
        // non-blocking dynamic provider lookup
      }
    }

    if (!override || typeof override !== 'object') {
      return {
        url: baseUrl,
        apiToken: savedToken,
        tlsInsecure: savedTlsInsecure,
        timeoutMs: savedTimeoutMs,
        idleSplitMinutes,
        continuousWindowSec,
        contextBudgetTokens,
        autoEgmReview,
        executionMode,
        defaultAcpModel,
        modelGatewayUrl,
        legacyModelGatewayUrl,
        modelGatewayKey,
        deepseekApiKey,
        dynamicGatewayReady,
        primaryProviderId,
        primaryProviderName,
      };
    }

    const hasOverrideUrl = typeof override.url === 'string' && override.url.trim().length > 0;
    const overrideUrl = hasOverrideUrl ? override.url.trim().replace(/\/+$/, '') : baseUrl;
    const hasExplicitOverrideToken =
      typeof override.apiToken === 'string' && override.apiToken.trim().length > 0;
    let allowSavedTokenFallback = override.useSavedToken !== false;
    if (hasOverrideUrl) {
      const savedOrigin = extractSafeOrigin(persistedDshUrl);
      const targetOrigin = extractSafeOrigin(overrideUrl);
      if (!savedOrigin || !targetOrigin || savedOrigin !== targetOrigin) {
        allowSavedTokenFallback = false;
      }
    }
    const overrideToken = hasExplicitOverrideToken
      ? this._resolveSecretRef(override.apiToken.trim())
      : allowSavedTokenFallback
        ? savedToken
        : '';

    const overrideTlsInsecure =
      override.tlsInsecure !== undefined
        ? parseBoolStrict(override.tlsInsecure, savedTlsInsecure)
        : savedTlsInsecure;
    const overrideTimeoutMs =
      override.timeoutMs !== undefined
        ? parseIntClamped(override.timeoutMs, savedTimeoutMs, 1000, 120000)
        : savedTimeoutMs;

    const hasOverrideGatewayUrl =
      typeof override.modelGatewayUrl === 'string' && override.modelGatewayUrl.trim().length > 0;
    const overrideModelGatewayUrl = hasOverrideGatewayUrl
      ? override.modelGatewayUrl.trim().replace(/\/+$/, '')
      : modelGatewayUrl;
    const hasExplicitOverrideGatewayKey =
      typeof override.modelGatewayKey === 'string' && override.modelGatewayKey.trim().length > 0;
    let allowSavedGatewayKeyFallback = override.useSavedGatewayKey !== false;
    if (hasOverrideGatewayUrl) {
      const savedGwOrigin = extractSafeOrigin(persistedGatewayUrl);
      const targetGwOrigin = extractSafeOrigin(overrideModelGatewayUrl);
      if (!savedGwOrigin || !targetGwOrigin || savedGwOrigin !== targetGwOrigin) {
        allowSavedGatewayKeyFallback = false;
      }
    }
    const overrideModelGatewayKey = hasExplicitOverrideGatewayKey
      ? this._resolveSecretRef(override.modelGatewayKey.trim())
      : allowSavedGatewayKeyFallback
        ? modelGatewayKey
        : '';

    return {
      url: overrideUrl,
      apiToken: overrideToken,
      tlsInsecure: overrideTlsInsecure,
      timeoutMs: overrideTimeoutMs,
      idleSplitMinutes,
      continuousWindowSec,
      contextBudgetTokens,
      autoEgmReview,
      executionMode,
      defaultAcpModel,
      modelGatewayUrl: overrideModelGatewayUrl,
      legacyModelGatewayUrl: hasOverrideGatewayUrl ? overrideModelGatewayUrl : legacyModelGatewayUrl,
      modelGatewayKey: overrideModelGatewayKey,
      deepseekApiKey,
      dynamicGatewayReady,
      primaryProviderId,
      primaryProviderName,
    };
  }

  isLiveReady(override = null) {
    const cfg = this.getEffectiveConfig(override);
    if (override && (override.url || override.apiToken)) {
      return Boolean(cfg.url && cfg.apiToken);
    }
    if (this.config?.demoMode) return false;
    return Boolean(cfg.url && cfg.apiToken);
  }

  isModelGatewayChatReady(override = null) {
    const cfg = this.getEffectiveConfig(override);
    const gwUrl = String(cfg.legacyModelGatewayUrl ?? cfg.modelGatewayUrl ?? '').trim().replace(/\/+$/, '');
    const apiKey = String(cfg.modelGatewayKey || '').trim();
    if (override && (override.modelGatewayUrl || override.modelGatewayKey)) {
      const ovUrl = String(cfg.modelGatewayUrl || '').trim().replace(/\/+$/, '');
      return Boolean(ovUrl && isValidHttpUrl(ovUrl, { allowEmpty: false }) && apiKey);
    }
    if (this.config?.demoMode) return false;
    if (typeof this.modelGateway?.isReady === 'function' && this.modelGateway.isReady()) {
      return true;
    }
    return Boolean(gwUrl && isValidHttpUrl(gwUrl, { allowEmpty: false }) && apiKey);
  }

  getPublicConfig() {
    const cfg = this.getEffectiveConfig();
    return {
      url: cfg.url,
      dshUrl: cfg.url,
      modelGatewayUrl: cfg.modelGatewayUrl,
      hasModelGatewayKey: Boolean(cfg.modelGatewayKey),
      modelGatewayKeyMask: maskSecret(cfg.modelGatewayKey),
      dynamicGatewayReady: Boolean(cfg.dynamicGatewayReady),
      tlsInsecure: cfg.tlsInsecure,
      timeoutMs: cfg.timeoutMs,
      hasToken: Boolean(cfg.apiToken),
      hasDeepseekKey: Boolean(cfg.deepseekApiKey),
      tokenMask: maskSecret(cfg.apiToken),
      mode: this.isLiveReady() ? 'live' : 'demo',
      demoMode: Boolean(this.config?.demoMode),
      idleSplitMinutes: cfg.idleSplitMinutes,
      continuousWindowSec: cfg.continuousWindowSec,
      contextBudgetTokens: cfg.contextBudgetTokens,
      autoEgmReview: cfg.autoEgmReview,
      executionMode: cfg.executionMode,
      defaultAcpModel: cfg.defaultAcpModel,
    };
  }

  saveConfig(patch = {}) {
    if (!this.db?.db || !patch || typeof patch !== 'object') {
      return this.getPublicConfig();
    }
    const ts = new Date().toISOString();
    const upsert = this.db.db.prepare(
      'INSERT INTO agent_chat_config (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    );
    const rawUrl = patch.url !== undefined ? patch.url : patch.dshUrl;
    if (rawUrl !== undefined) {
      const cleanUrl = String(rawUrl ?? '').trim().replace(/\/+$/, '');
      if (!isValidHttpUrl(cleanUrl, { allowEmpty: false })) {
        throw createHttpError(400, 'DSH URL 格式无效，必须为合法的 http:// 或 https:// 地址');
      }
      upsert.run('dsh_url', cleanUrl, ts);
      this.invalidateProfilesCache();
      this.invalidatePlanModelsCache();
    }
    if (patch.modelGatewayUrl !== undefined) {
      const cleanGwUrl = String(patch.modelGatewayUrl ?? '').trim().replace(/\/+$/, '');
      if (cleanGwUrl && !isValidHttpUrl(cleanGwUrl, { allowEmpty: false })) {
        throw createHttpError(400, '模型网关地址格式无效，必须为合法的 http:// 或 https:// 地址');
      }
      upsert.run('model_gateway_url', cleanGwUrl || DEFAULT_MODEL_GATEWAY_URL, ts);
      this.invalidateGatewayModelsCache();
    }
    if (patch.clearModelGatewayKey === true) {
      upsert.run('model_gateway_key', '', ts);
      if (typeof this.vault?.deleteSystemSecret === 'function') {
        try {
          this.vault.deleteSystemSecret('model_gateway_key');
        } catch {
          // ignore if not stored in vault
        }
      }
      this.invalidateGatewayModelsCache();
    } else if (typeof patch.modelGatewayKey === 'string' && patch.modelGatewayKey.trim()) {
      const cleanKey = patch.modelGatewayKey.trim();
      if (cleanKey.length > 512 || /[\x00-\x1f\x7f\s]/.test(cleanKey)) {
        throw createHttpError(400, '模型网关管理密钥格式无效');
      }
      let storedKey = cleanKey;
      if (!cleanKey.startsWith('vault://') && typeof this.vault?.storeSystemSecret === 'function') {
        storedKey = this.vault.storeSystemSecret('model_gateway_key', cleanKey, {
          label: '模型网关管理密钥 (Model Gateway API Key)',
          category: 'api_key',
          description: 'Legacy Model Gateway / LiteLLM API Key',
          source: 'system_config',
        });
      }
      upsert.run('model_gateway_key', storedKey, ts);
      this.invalidateGatewayModelsCache();
    }
    if (patch.clearToken === true) {
      upsert.run('dsh_api_token', '', ts);
      if (typeof this.vault?.deleteSystemSecret === 'function') {
        try {
          this.vault.deleteSystemSecret('dsh_api_token');
        } catch {
          // ignore if not stored in vault
        }
      }
      this.invalidateProfilesCache();
      this.invalidatePlanModelsCache();
    } else if (typeof patch.apiToken === 'string' && patch.apiToken.trim()) {
      const cleanTok = patch.apiToken.trim();
      if (cleanTok.length > 512 || /[\x00-\x1f\x7f\s]/.test(cleanTok)) {
        throw createHttpError(400, 'DSH API Token 格式无效');
      }
      let storedTok = cleanTok;
      if (!cleanTok.startsWith('vault://') && typeof this.vault?.storeSystemSecret === 'function') {
        storedTok = this.vault.storeSystemSecret('dsh_api_token', cleanTok, {
          label: 'DSH API Token',
          category: 'token',
          description: 'DSH 执行引擎认证令牌',
          source: 'system_config',
        });
      }
      upsert.run('dsh_api_token', storedTok, ts);
      this.invalidateProfilesCache();
      this.invalidatePlanModelsCache();
    }
    if (patch.tlsInsecure !== undefined) {
      upsert.run('dsh_tls_insecure', parseBoolStrict(patch.tlsInsecure, false) ? 'true' : 'false', ts);
    }
    if (patch.timeoutMs !== undefined) {
      upsert.run('dsh_timeout_ms', String(parseIntClamped(patch.timeoutMs, DEFAULT_DSH_TIMEOUT_MS, 1000, 120000)), ts);
    }
    if (patch.idleSplitMinutes !== undefined) {
      upsert.run('idle_split_minutes', String(parseIntClamped(patch.idleSplitMinutes, 0, 0, 10080)), ts);
    }
    if (patch.continuousWindowSec !== undefined) {
      upsert.run('continuous_window_sec', String(parseIntClamped(patch.continuousWindowSec, 180, 10, 3600)), ts);
    }
    if (patch.contextBudgetTokens !== undefined) {
      upsert.run('context_budget_tokens', String(parseIntClamped(patch.contextBudgetTokens, 12000, 1000, 128000)), ts);
    }
    if (patch.autoEgmReview !== undefined) {
      upsert.run('auto_egm_review', parseBoolStrict(patch.autoEgmReview, true) ? 'true' : 'false', ts);
    }
    if (patch.executionMode !== undefined) {
      const execMode = String(patch.executionMode || '').trim();
      if (!VALID_EXECUTION_MODES.has(execMode)) {
        throw createHttpError(400, 'executionMode 必须为 dsh_role 或 dsh_acp');
      }
      upsert.run('execution_mode', execMode, ts);
    }
    if (patch.defaultAcpModel !== undefined) {
      const modelId = String(patch.defaultAcpModel ?? '').trim();
      if (modelId && (modelId.length > 150 || !ACP_MODEL_ID_RE.test(modelId))) {
        throw createHttpError(400, 'defaultAcpModel 格式无效');
      }
      upsert.run('default_acp_model', modelId, ts);
    }
    return this.getPublicConfig();
  }

  async _request(
    method,
    apiPath,
    { body = undefined, idempotencyKey = undefined, override = null, timeoutMs = undefined, idempotent = undefined } = {}
  ) {
    const cfg = this.getEffectiveConfig(override);
    if (!cfg.url || !isValidHttpUrl(cfg.url, { allowEmpty: false })) {
      throw createHttpError(400, 'DSH 服务地址无效');
    }
    if (!cfg.apiToken) {
      throw createHttpError(401, '未配置 DSH API Token');
    }

    const upperMethod = String(method || 'GET').toUpperCase();
    const targetUrl = new URL(apiPath.startsWith('/') ? apiPath : `/${apiPath}`, `${cfg.url}/`);
    assertSafeOutboundTargetUrl(targetUrl.toString());
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;

    const headers = {
      Accept: 'application/json',
      Authorization: `Bearer ${cfg.apiToken}`,
    };

    let payload = null;
    if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      headers['Idempotency-Key'] = normalizeIdempotencyKey(idempotencyKey, 'hub');
      if (body !== undefined) {
        payload = JSON.stringify(body);
        headers['Content-Type'] = 'application/json; charset=utf-8';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
    }

    const reqTimeout = parseIntClamped(timeoutMs, cfg.timeoutMs, 1000, 120000);
    const isIdempotent = upperMethod === 'GET' || upperMethod === 'HEAD' || idempotent === true;

    const executeAttempt = (allowRetry) =>
      new Promise((resolve, reject) => {
        let headersReceived = false;
        let settled = false;
        const doneResolve = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        const doneReject = (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        };

        const req = transport.request(
          {
            protocol: targetUrl.protocol,
            hostname: targetUrl.hostname,
            port: targetUrl.port || (isHttps ? 443 : 80),
            path: `${targetUrl.pathname}${targetUrl.search}`,
            method: upperMethod,
            headers,
            agent: isHttps ? (cfg.tlsInsecure ? this._insecureAgent : this._secureAgent) : this._httpAgent,
          },
          (res) => {
            headersReceived = true;
            const chunks = [];
            let totalBytes = 0;
            const maxBytes = 8 * 1024 * 1024;
            res.on('data', (chunk) => {
              totalBytes += chunk.length;
              if (totalBytes <= maxBytes) {
                chunks.push(chunk);
              }
            });
            res.on('end', () => {
              const rawText = Buffer.concat(chunks).toString('utf8');
              const parsed = parseJsonSafe(rawText, null);
              const statusCode = Number(res.statusCode || 500);
              if (statusCode >= 200 && statusCode < 300) {
                doneResolve(parsed !== null ? parsed : rawText);
                return;
              }
              const upstreamMsg =
                stringifyErrorNode(parsed) ||
                rawText.slice(0, 240) ||
                `DSH API error (${statusCode})`;
              doneReject(
                createHttpError(statusCode >= 400 && statusCode < 600 ? statusCode : 502, `DSH: ${upstreamMsg}`, {
                  upstreamStatus: statusCode,
                  upstreamBody: parsed,
                })
              );
            });
          }
        );

        req.setTimeout(reqTimeout, () => {
          req.destroy(createHttpError(504, `DSH 请求超时（>${reqTimeout}ms）`));
        });

        req.on('error', (err) => {
          if (allowRetry && !headersReceived && isStaleKeepAliveError(err)) {
            if (!settled) {
              settled = true;
              executeAttempt(false).then(resolve, reject);
            }
            return;
          }
          if (err?.statusCode) {
            doneReject(err);
            return;
          }
          doneReject(createHttpError(502, `无法连接 DSH 服务：${err?.message || 'network error'}`));
        });

        if (payload !== null) {
          req.write(payload);
        }
        req.end();
      });

    return executeAttempt(isIdempotent);
  }

  // --- DSH Desk RPC endpoints: POST /v1/tasks/desk ---

  async desk(op, args = {}, opts = {}) {
    const cleanOp = String(op || '').trim();
    if (!cleanOp) {
      throw createHttpError(400, 'DSH desk op 不能为空');
    }
    return this._request('POST', '/v1/tasks/desk', {
      body: { op: cleanOp, args: args && typeof args === 'object' ? args : {} },
      idempotencyKey: opts.idempotencyKey || makeIdempotencyKey(`desk-${cleanOp}`),
      override: opts.override || null,
      timeoutMs: opts.timeoutMs,
      idempotent: READ_ONLY_DESK_OPS.has(cleanOp),
    });
  }

  async bootstrap(override = null) {
    return this.desk('bootstrap', {}, { override });
  }

  _fetchProfilesAndCache(currentUrl, opts = {}, { force = false } = {}) {
    const forceKey = `${currentUrl}|force`;
    const key = `${currentUrl}|${force ? 'force' : 'normal'}`;
    const existing =
      this._inFlightProfiles.get(key) ||
      (!force ? this._inFlightProfiles.get(forceKey) : null);
    if (existing) {
      return existing;
    }
    const gen = this._profilesCacheGen;
    const promise = Promise.resolve()
      .then(() => this.desk('profiles', {}, opts))
      .then((data) => {
        if (this._profilesCacheGen === gen) {
          this._profilesCache = { at: Date.now(), url: currentUrl, data };
        }
        return data;
      })
      .finally(() => {
        if (this._inFlightProfiles.get(key) === promise) {
          this._inFlightProfiles.delete(key);
        }
      });
    this._inFlightProfiles.set(key, promise);
    return promise;
  }

  _refreshProfilesInBackground(currentUrl) {
    const promise = this._fetchProfilesAndCache(currentUrl, {}, { force: false });
    promise.catch(() => {});
    return promise;
  }

  async listProfiles(args = {}, opts = {}) {
    const isDefaultQuery = !args || Object.keys(args).length === 0;
    const now = Date.now();
    const currentUrl = this.getEffectiveConfig(opts.override || null).url;
    if (
      isDefaultQuery &&
      !opts.forceRefresh &&
      !opts.override &&
      this._profilesCache.data &&
      this._profilesCache.url === currentUrl
    ) {
      const age = now - this._profilesCache.at;
      if (age < PROFILES_CACHE_TTL_MS) {
        return this._profilesCache.data;
      }
      if (age < METADATA_SWR_MAX_AGE_MS) {
        this._refreshProfilesInBackground(currentUrl);
        return this._profilesCache.data;
      }
    }
    if (isDefaultQuery && !opts.override) {
      return this._fetchProfilesAndCache(currentUrl, opts, { force: Boolean(opts.forceRefresh) });
    }
    return this.desk('profiles', args, opts);
  }

  async saveProfile({ id, name, definition, desc, avatar }, opts = {}) {
    const cleanId = sanitizeRoleId(id);
    const res = await this.desk(
      'profile',
      {
        id: cleanId,
        name: String(name || '').trim().slice(0, 32),
        definition: String(definition || '').trim().slice(0, 500),
        desc: String(desc || '').trim().slice(0, 500),
        avatar: String(avatar || cleanId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 65) || 'default',
      },
      opts
    );
    this.invalidateProfilesCache();
    return res;
  }

  async listPlanModels(opts = {}) {
    if (opts?.override) {
      return this.desk('plan-models', {}, opts);
    }
    const cfg = this.getEffectiveConfig();
    const force = Boolean(opts?.forceRefresh);
    const forceKey = `${cfg.url}|force`;
    const key = `${cfg.url}|${force ? 'force' : 'normal'}`;
    const existing =
      this._inFlightPlanModels.get(key) ||
      (!force ? this._inFlightPlanModels.get(forceKey) : null);
    if (existing) {
      return existing;
    }
    const promise = Promise.resolve()
      .then(() => this.desk('plan-models', {}, opts))
      .finally(() => {
        if (this._inFlightPlanModels.get(key) === promise) {
          this._inFlightPlanModels.delete(key);
        }
      });
    this._inFlightPlanModels.set(key, promise);
    return promise;
  }

  async getRoleRules(roleId, opts = {}) {
    return this.desk('rules', { id: sanitizeRoleId(roleId) }, opts);
  }

  async getTaskDetail(tid, opts = {}) {
    return this.desk('task-detail', { id: sanitizeTaskId(tid) }, opts);
  }

  async guideTask(tid, text, opts = {}) {
    const cleanText = String(text || '').trim();
    if (!cleanText) {
      throw createHttpError(400, '指导内容不能为空');
    }
    return this.desk('task-guide', { id: sanitizeTaskId(tid), text: cleanText.slice(0, 4000) }, opts);
  }

  async getTaskArtifacts(tid, opts = {}) {
    return this.desk('task-artifacts', { id: sanitizeTaskId(tid) }, opts);
  }

  async getTaskUsage(tid, opts = {}) {
    return this.desk('task-usage', { id: sanitizeTaskId(tid) }, opts);
  }

  async fetchGatewayUsage(days = 7, opts = {}) {
    const numDays = Number(days);
    if (!Number.isInteger(numDays) || !VALID_USAGE_DAYS.has(numDays)) {
      throw createHttpError(400, 'days 参数仅支持 7、30 或 90');
    }
    return this.desk('gateway-usage', { days: numDays }, opts);
  }

  async resumeQuotaTask(tid, opts = {}) {
    return this.desk('task-resume-quota', { id: sanitizeTaskId(tid) }, opts);
  }

  async switchTaskMemberModel(tid, { role = '', model = '', effort = null } = {}, opts = {}) {
    const cleanModel = String(model || '').trim();
    if (cleanModel && !ACP_MODEL_ID_RE.test(cleanModel)) {
      throw createHttpError(400, '无效的模型 ID');
    }
    const args = {
      id: sanitizeTaskId(tid),
      ...(role ? { role: sanitizeRoleId(role) } : {}),
      ...(cleanModel ? { model: cleanModel } : {}),
      ...(effort ? { effort: String(effort).slice(0, 32) } : {}),
    };
    return this.desk('task-member-model', args, opts);
  }

  async _rawHttpRequest(
    method,
    targetUrlStr,
    {
      tlsInsecure = true,
      apiKey = '',
      body = undefined,
      timeoutMs = DEFAULT_GATEWAY_PROBE_TIMEOUT_MS,
      totalTimeoutMs = 0,
      signal = null,
    } = {}
  ) {
    if (signal?.aborted) {
      throw createAbortError(signal.reason);
    }
    const start = Date.now();
    const upperMethod = String(method || 'GET').toUpperCase();
    const targetUrl = assertSafeOutboundTargetUrl(targetUrlStr);
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const headers = {
      Accept: 'application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
      headers['x-litellm-api-key'] = apiKey;
    }

    let payload = null;
    if (body !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const effectiveTotalMs =
      Number.isFinite(Number(totalTimeoutMs)) && Number(totalTimeoutMs) > 0
        ? Number(totalTimeoutMs)
        : 0;
    const isIdempotent = upperMethod === 'GET' || upperMethod === 'HEAD';

    const executeAttempt = (allowRetry) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(createAbortError(signal.reason));
          return;
        }

        let headersReceived = false;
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
              // Ignore removeEventListener errors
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
            headers,
            agent: isHttps ? (tlsInsecure ? this._insecureAgent : this._secureAgent) : this._httpAgent,
          },
          (res) => {
            headersReceived = true;
            const chunks = [];
            let totalBytes = 0;
            const maxBytes = 4 * 1024 * 1024;
            res.on('data', (chunk) => {
              totalBytes += chunk.length;
              if (totalBytes > maxBytes) {
                const sizeErr = createHttpError(502, `模型网关响应体积超过上限（>${maxBytes} bytes）`);
                sizeErr.code = 'EMSGSIZE';
                req.destroy(sizeErr);
                doneReject(sizeErr);
                return;
              }
              chunks.push(chunk);
            });
            res.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              doneResolve({
                statusCode: Number(res.statusCode || 0),
                json: parseJsonSafe(text, null),
                text,
                latencyMs: Date.now() - start,
              });
            });
            res.on('aborted', () => {
              if (!settled) {
                const err = createHttpError(502, '模型网关响应流被上游异常中断（upstream_stream_closed_prematurely）');
                err.code = 'ECONNRESET';
                doneReject(err);
              }
            });
            res.on('close', () => {
              if (!settled && !res.complete) {
                const err = createHttpError(502, '模型网关响应流提前关闭（upstream_stream_closed_prematurely）');
                err.code = 'ECONNRESET';
                doneReject(err);
              }
            });
            res.on('error', (err) => {
              if (isAbortError(err) || err?.statusCode) {
                doneReject(err);
                return;
              }
              doneReject(createHttpError(502, `模型网关读取响应失败：${err?.message || 'stream error'}`));
            });
          }
        );

        if (effectiveTotalMs > 0) {
          const remainingTotalMs = allowRetry
            ? effectiveTotalMs
            : Math.max(100, effectiveTotalMs - (Date.now() - start));
          totalTimer = setTimeout(() => {
            const totalErr = createHttpError(504, `模型网关总响应超时（>${effectiveTotalMs}ms）`);
            totalErr.code = 'ETIMEDOUT';
            req.destroy(totalErr);
            doneReject(totalErr);
          }, remainingTotalMs);
        }

        if (signal) {
          onAbort = () => {
            const abortErr = createAbortError(signal.reason);
            req.destroy(abortErr);
            doneReject(abortErr);
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }

        req.setTimeout(timeoutMs, () => {
          const timeoutErr = createHttpError(504, `模型网关请求超时（>${timeoutMs}ms）`);
          timeoutErr.code = 'ETIMEDOUT';
          req.destroy(timeoutErr);
          doneReject(timeoutErr);
        });
        req.on('error', (err) => {
          if (allowRetry && !headersReceived && !signal?.aborted && isStaleKeepAliveError(err)) {
            if (!settled) {
              settled = true;
              cleanup();
              executeAttempt(false).then(resolve, reject);
            }
            return;
          }
          if (isAbortError(err)) {
            doneReject(err);
            return;
          }
          if (err?.statusCode === 504 || err?.code === 'ETIMEDOUT') {
            doneReject(err.statusCode ? err : createHttpError(504, `模型网关请求超时（>${timeoutMs}ms）`));
            return;
          }
          if (err?.statusCode) {
            doneReject(err);
            return;
          }
          const netErr = createHttpError(502, `无法连接模型网关：${err?.message || 'network error'}`);
          netErr.code = err?.code || 'ECONNREFUSED';
          doneReject(netErr);
        });
        if (payload !== null) req.write(payload);
        req.end();
      });

    return executeAttempt(isIdempotent);
  }

  async _rawHttpGet(targetUrlStr, opts = {}) {
    return this._rawHttpRequest('GET', targetUrlStr, opts);
  }

  async _rawHttpStreamChatCompletion(
    targetUrlStr,
    {
      tlsInsecure = true,
      apiKey = '',
      body = undefined,
      timeoutMs = 45000,
      firstTokenTimeoutMs = undefined,
      totalTimeoutMs = undefined,
      signal = null,
      onDelta = null,
    } = {}
  ) {
    if (signal?.aborted) {
      throw createAbortError(signal.reason);
    }
    const start = Date.now();
    const targetUrl = new URL(targetUrlStr);
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const payload = JSON.stringify(body ?? {});
    const headers = {
      Accept: 'text/event-stream, application/json',
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
      headers['x-litellm-api-key'] = apiKey;
    }

    const effectiveTotalMs =
      Number.isFinite(Number(totalTimeoutMs)) && Number(totalTimeoutMs) > 0
        ? Number(totalTimeoutMs)
        : Math.max(timeoutMs, 120000);
    const effectiveFirstTokenMs =
      firstTokenTimeoutMs === 0 || firstTokenTimeoutMs === null
        ? 0
        : Number.isFinite(Number(firstTokenTimeoutMs)) && Number(firstTokenTimeoutMs) > 0
          ? Math.min(timeoutMs, Number(firstTokenTimeoutMs))
          : Math.min(timeoutMs, 35000);

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(createAbortError(signal.reason));
        return;
      }

      let settled = false;
      let firstTokenReceived = false;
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
            // Ignore removeEventListener errors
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
          headers,
          agent: isHttps ? (tlsInsecure ? this._insecureAgent : this._secureAgent) : this._httpAgent,
        },
        (res) => {
          const statusCode = Number(res.statusCode || 0);
          const contentType = String(res.headers['content-type'] || '').toLowerCase();
          const isSse = statusCode >= 200 && statusCode < 300 && contentType.includes('text/event-stream');

          if (!isSse) {
            clearFirstTokenTimer();
            const chunks = [];
            let totalBytes = 0;
            const maxBytes = 4 * 1024 * 1024;
            res.on('data', (chunk) => {
              totalBytes += chunk.length;
              if (totalBytes > maxBytes) {
                const sizeErr = createHttpError(502, `模型网关响应体积超过上限（>${maxBytes} bytes）`);
                sizeErr.code = 'EMSGSIZE';
                req.destroy(sizeErr);
                doneReject(sizeErr);
                return;
              }
              chunks.push(chunk);
            });
            res.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              const parsedJson = parseJsonSafe(text, null);
              const fallbackChoice = Array.isArray(parsedJson?.choices) ? parsedJson.choices[0] : null;
              const fallbackToolCalls = this._normalizeGatewayToolCalls(fallbackChoice?.message?.tool_calls);
              doneResolve({
                streamed: false,
                statusCode,
                json: parsedJson,
                text,
                toolCalls: fallbackToolCalls,
                latencyMs: Date.now() - start,
              });
            });
            res.on('aborted', () => {
              if (!settled) {
                const err = createHttpError(502, '模型网关响应流被上游异常中断（upstream_stream_closed_prematurely）');
                err.code = 'ECONNRESET';
                doneReject(err);
              }
            });
            res.on('close', () => {
              if (!settled && !res.complete) {
                const err = createHttpError(502, '模型网关响应流提前关闭（upstream_stream_closed_prematurely）');
                err.code = 'ECONNRESET';
                doneReject(err);
              }
            });
            res.on('error', (err) => {
              if (isAbortError(err) || err?.statusCode) {
                doneReject(err);
                return;
              }
              doneReject(createHttpError(502, `模型网关读取响应失败：${err?.message || 'stream error'}`));
            });
            return;
          }

          let lineBuf = '';
          let contentAcc = '';
          let reasoningAcc = '';
          let actualModel = '';
          let finishReason = '';
          let rawUsage = null;
          const toolCallsByIndex = new Map();
          const maxBytes = 4 * 1024 * 1024;
          let totalBytes = 0;

          const processLine = (rawLine) => {
            const line = rawLine.replace(/\r$/, '');
            if (!line || line.startsWith(':')) return;
            if (!line.startsWith('data:')) return;
            const dataStr = line.slice(5).trim();
            if (!dataStr || dataStr === '[DONE]') return;
            const parsed = parseJsonSafe(dataStr, null);
            if (!parsed || typeof parsed !== 'object') return;
            if (parsed.model && typeof parsed.model === 'string') {
              actualModel = parsed.model;
            }
            if (parsed.usage && typeof parsed.usage === 'object') {
              rawUsage = parsed.usage;
            }
            const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
            if (choice?.finish_reason) {
              finishReason = String(choice.finish_reason);
            }
            const deltaObj = choice?.delta && typeof choice.delta === 'object' ? choice.delta : null;
            let contentDelta = '';
            if (typeof deltaObj?.content === 'string') {
              contentDelta = deltaObj.content;
            } else if (Array.isArray(deltaObj?.content)) {
              contentDelta = deltaObj.content
                .map((p) => (typeof p === 'string' ? p : String(p?.text ?? '')))
                .join('');
            } else if (typeof choice?.text === 'string') {
              contentDelta = choice.text;
            }
            const reasoningDelta =
              typeof deltaObj?.reasoning_content === 'string'
                ? deltaObj.reasoning_content
                : typeof deltaObj?.reasoning === 'string'
                  ? deltaObj.reasoning
                  : '';

            const deltaToolCalls = Array.isArray(deltaObj?.tool_calls) ? deltaObj.tool_calls : null;
            const hasToolCallDelta = Boolean(deltaToolCalls && deltaToolCalls.length > 0);
            if (hasToolCallDelta) {
              for (let idx = 0; idx < deltaToolCalls.length; idx += 1) {
                const tc = deltaToolCalls[idx];
                if (!tc || typeof tc !== 'object') continue;
                const slot = Number.isInteger(tc.index) ? tc.index : idx;
                let entry = toolCallsByIndex.get(slot);
                if (!entry) {
                  entry = {
                    id: '',
                    type: 'function',
                    function: { name: '', arguments: '' },
                  };
                  toolCallsByIndex.set(slot, entry);
                }
                if (typeof tc.id === 'string' && tc.id) {
                  entry.id = tc.id;
                }
                if (typeof tc.type === 'string' && tc.type) {
                  entry.type = tc.type;
                }
                if (tc.function && typeof tc.function === 'object') {
                  if (typeof tc.function.name === 'string' && tc.function.name) {
                    entry.function.name += tc.function.name;
                  }
                  if (typeof tc.function.arguments === 'string' && tc.function.arguments) {
                    entry.function.arguments += tc.function.arguments;
                  }
                }
              }
            }

            if (!firstTokenReceived && (contentDelta || reasoningDelta || hasToolCallDelta)) {
              firstTokenReceived = true;
              clearFirstTokenTimer();
            }

            if (contentDelta) contentAcc += contentDelta;
            if (reasoningDelta) reasoningAcc += reasoningDelta;
            if ((contentDelta || reasoningDelta) && typeof onDelta === 'function') {
              try {
                onDelta({
                  delta: contentDelta,
                  content: contentAcc,
                  reasoningDelta,
                  reasoning: reasoningAcc,
                });
              } catch {
                // Ignore callback errors
              }
            }
          };

          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            totalBytes += Buffer.byteLength(chunk);
            if (totalBytes > maxBytes) {
              const sizeErr = createHttpError(502, `模型网关流式响应体积超过上限（>${maxBytes} bytes）`);
              sizeErr.code = 'EMSGSIZE';
              req.destroy(sizeErr);
              doneReject(sizeErr);
              return;
            }
            lineBuf += chunk;
            let nlIdx = lineBuf.indexOf('\n');
            while (nlIdx >= 0) {
              const line = lineBuf.slice(0, nlIdx);
              lineBuf = lineBuf.slice(nlIdx + 1);
              processLine(line);
              nlIdx = lineBuf.indexOf('\n');
            }
          });
          res.on('end', () => {
            if (lineBuf.trim()) {
              processLine(lineBuf);
            }
            const orderedToolCalls = this._normalizeGatewayToolCalls(
              Array.from(toolCallsByIndex.entries())
                .sort((a, b) => a[0] - b[0])
                .map(([, entry]) => entry)
            );
            doneResolve({
              streamed: true,
              statusCode,
              content: contentAcc,
              reasoning: reasoningAcc,
              toolCalls: orderedToolCalls,
              model: actualModel,
              finishReason: finishReason || (orderedToolCalls.length > 0 ? 'tool_calls' : 'stop'),
              usage: rawUsage,
              latencyMs: Date.now() - start,
            });
          });
          res.on('aborted', () => {
            if (!settled) {
              const err = createHttpError(502, '模型网关流式响应被上游异常中断（upstream_stream_closed_prematurely）');
              err.code = 'ECONNRESET';
              doneReject(err);
            }
          });
          res.on('close', () => {
            if (!settled && !res.complete) {
              const err = createHttpError(502, '模型网关流式响应提前关闭（upstream_stream_closed_prematurely）');
              err.code = 'ECONNRESET';
              doneReject(err);
            }
          });
          res.on('error', (err) => {
            if (isAbortError(err) || err?.statusCode) {
              doneReject(err);
              return;
            }
            doneReject(createHttpError(502, `模型网关流式读取中断：${err?.message || 'stream error'}`));
          });
        }
      );

      totalTimer = setTimeout(() => {
        const totalErr = createHttpError(504, `模型网关总响应超时（>${effectiveTotalMs}ms）`);
        totalErr.code = 'ETIMEDOUT';
        req.destroy(totalErr);
        doneReject(totalErr);
      }, effectiveTotalMs);

      if (effectiveFirstTokenMs > 0) {
        firstTokenTimer = setTimeout(() => {
          if (firstTokenReceived || settled) return;
          const ftErr = createHttpError(504, `模型网关首字响应超时（>${effectiveFirstTokenMs}ms）`);
          ftErr.code = 'ETIMEDOUT';
          req.destroy(ftErr);
          doneReject(ftErr);
        }, effectiveFirstTokenMs);
      }

      if (signal) {
        onAbort = () => {
          const abortErr = createAbortError(signal.reason);
          req.destroy(abortErr);
          doneReject(abortErr);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      req.setTimeout(timeoutMs, () => {
        const timeoutErr = createHttpError(504, `模型网关请求超时（>${timeoutMs}ms）`);
        timeoutErr.code = 'ETIMEDOUT';
        req.destroy(timeoutErr);
        doneReject(timeoutErr);
      });
      req.on('error', (err) => {
        if (isAbortError(err)) {
          doneReject(err);
          return;
        }
        if (err?.statusCode === 504 || err?.code === 'ETIMEDOUT') {
          doneReject(err.statusCode ? err : createHttpError(504, `模型网关请求超时（>${timeoutMs}ms）`));
          return;
        }
        if (err?.statusCode) {
          doneReject(err);
          return;
        }
        const netErr = createHttpError(502, `无法连接模型网关：${err?.message || 'network error'}`);
        netErr.code = err?.code || 'ECONNREFUSED';
        doneReject(netErr);
      });
      req.write(payload);
      req.end();
    });
  }

  _normalizeGatewayToolCalls(rawList) {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];
    return rawList
      .filter((tc) => tc && typeof tc === 'object')
      .map((tc, idx) => {
        const fn = tc.function && typeof tc.function === 'object' ? tc.function : {};
        const rawArgs = fn.arguments;
        let argsStr = '';
        if (typeof rawArgs === 'string') {
          argsStr = rawArgs;
        } else if (rawArgs !== undefined && rawArgs !== null) {
          try {
            argsStr = JSON.stringify(rawArgs);
          } catch {
            argsStr = String(rawArgs);
          }
        }
        return {
          id: String(tc.id || '').trim() || `call_${idx}`,
          type: String(tc.type || 'function').trim() || 'function',
          function: {
            name: String(fn.name || '').trim(),
            arguments: argsStr,
          },
        };
      })
      .filter((tc) => tc.function.name.length > 0);
  }

  async chatCompletionViaGateway({
    model = '',
    providerId = '',
    slot = '',
    requireVision = false,
    messages = [],
    tools = null,
    toolChoice = undefined,
    temperature = 0.4,
    reasoningEffort = '',
    maxTokens = 16384,
    timeoutMs = 45000,
    firstTokenTimeoutMs = 30000,
    totalTimeoutMs = 120000,
    signal = null,
    override = null,
    onDelta = null,
  } = {}) {
    if (signal?.aborted) {
      throw createAbortError(signal.reason);
    }
    const cfg = this.getEffectiveConfig(override);
    const hasExplicitLegacyOverride = Boolean(
      override && typeof override === 'object' && (override.modelGatewayUrl || override.modelGatewayKey)
    );
    const legacyGwUrl = String(cfg.legacyModelGatewayUrl ?? cfg.modelGatewayUrl ?? '').trim().replace(/\/+$/, '');
    const legacyApiKey = String(cfg.modelGatewayKey || '').trim();
    const hasLegacyReady = Boolean(
      legacyGwUrl && isValidHttpUrl(legacyGwUrl, { allowEmpty: false }) && legacyApiKey
    );

    const normalizedMessages = (Array.isArray(messages) ? messages : [])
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
          const toolMsg = {
            role: 'tool',
            tool_call_id: String(m.tool_call_id || ''),
            content: contentStr,
          };
          if (m.name) {
            toolMsg.name = String(m.name);
          }
          return toolMsg;
        }
        if (role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
          const normalizedToolCalls = this._normalizeGatewayToolCalls(m.tool_calls);
          if (normalizedToolCalls.length > 0) {
            return {
              role: 'assistant',
              content: typeof m.content === 'string' ? m.content : '',
              tool_calls: normalizedToolCalls,
            };
          }
        }
        if (Array.isArray(m.content)) {
          const parts = m.content
            .map((part) => {
              if (!part || typeof part !== 'object') return null;
              if (part.type === 'text') {
                const t = String(part.text ?? '').trim();
                return t ? { type: 'text', text: t } : null;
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
      })
      .filter((m) => {
        if (!m.role) return false;
        if (m.role === 'tool') return true;
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
          return true;
        }
        return Array.isArray(m.content) ? m.content.length > 0 : m.content.trim().length > 0;
      });
    if (normalizedMessages.length === 0) {
      throw createHttpError(400, '模型网关对话消息列表不能为空');
    }

    const cleanProviderId = String(providerId || '').trim();
    const cleanSlot = String(slot || '').trim();
    const cleanModel = String(model || '').trim();
    const wantStream = typeof onDelta === 'function';
    const safeTemp = Number.isFinite(Number(temperature))
      ? Math.min(2, Math.max(0, Number(temperature)))
      : 0.4;
    const safeMaxTokens = parseIntClamped(maxTokens, 16384, 16, 32768);
    const reqTimeout = parseIntClamped(timeoutMs, 45000, 1000, 120000);
    const reqFirstTokenTimeout =
      firstTokenTimeoutMs === 0 || firstTokenTimeoutMs === null
        ? 0
        : parseIntClamped(firstTokenTimeoutMs, 30000, 100, 120000);
    const reqTotalTimeout = parseIntClamped(
      totalTimeoutMs,
      Math.max(reqTimeout, 120000),
      200,
      600000
    );

    const dynamicReady =
      !hasExplicitLegacyOverride &&
      typeof this.modelGateway?.isReady === 'function' &&
      this.modelGateway.isReady();
    if (dynamicReady) {
      let modelMatchesDynamic = false;
      if (cleanModel && !cleanProviderId && !cleanSlot && hasLegacyReady) {
        try {
          const enabledProviders =
            this.modelGateway.listProviders?.({ includeDisabled: false, includeModels: true }) || [];
          modelMatchesDynamic = enabledProviders.some((p) =>
            (p.models || []).some((m) => m.enabled && m.modelId === cleanModel)
          );
        } catch {
          modelMatchesDynamic = false;
        }
      }

      if (cleanProviderId || cleanSlot || modelMatchesDynamic || !hasLegacyReady) {
        let targetModelId = cleanModel;
        // Avoid forwarding private antigravity default model ID if not in any dynamic provider catalog
        if (targetModelId && !cleanProviderId && !modelMatchesDynamic) {
          try {
            const enabledProviders =
              this.modelGateway.listProviders?.({ includeDisabled: false, includeModels: true }) || [];
            const inCatalog = enabledProviders.some((p) =>
              (p.models || []).some((m) => m.enabled && m.modelId === targetModelId)
            );
            if (!inCatalog && /^antigravity\//i.test(targetModelId)) {
              targetModelId = '';
            }
          } catch {
            // keep targetModelId
          }
        }

        const dynReq = {
          slot: cleanSlot || 'balanced',
          ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
          ...(targetModelId ? { model: targetModelId, modelId: targetModelId } : {}),
          requireVision: Boolean(requireVision),
          messages: normalizedMessages,
          ...(Array.isArray(tools) && tools.length > 0
            ? { tools, toolChoice: toolChoice || 'auto' }
            : {}),
          temperature: safeTemp,
          reasoningEffort: String(reasoningEffort || '').trim(),
          maxTokens: safeMaxTokens,
          timeoutMs: reqTimeout,
          firstTokenTimeoutMs: reqFirstTokenTimeout,
          totalTimeoutMs: reqTotalTimeout,
          signal,
        };

        let dynRes;
        if (wantStream) {
          let contentAcc = '';
          let reasoningAcc = '';
          dynRes = await this.modelGateway.streamCompletion(dynReq, (chunk) => {
            if (!chunk || typeof chunk !== 'object') return;
            if (chunk.type === 'content' && typeof chunk.delta === 'string' && chunk.delta) {
              contentAcc += chunk.delta;
              onDelta({
                delta: chunk.delta,
                reasoningDelta: '',
                content: contentAcc,
                reasoning: reasoningAcc,
              });
            } else if (chunk.type === 'reasoning' && typeof chunk.delta === 'string' && chunk.delta) {
              reasoningAcc += chunk.delta;
              onDelta({
                delta: '',
                reasoningDelta: chunk.delta,
                content: contentAcc,
                reasoning: reasoningAcc,
              });
            }
          });
        } else {
          dynRes = await this.modelGateway.chatCompletion(dynReq);
        }

        const content = String(dynRes?.content || '').trim();
        const reasoning = String(dynRes?.reasoning || '').trim();
        const toolCalls = this._normalizeGatewayToolCalls(dynRes?.toolCalls);
        if (!content && toolCalls.length === 0) {
          throw createHttpError(502, '模型网关返回了空的回复内容，请检查上游模型配置');
        }
        const actualModel = String(dynRes?.model || targetModelId || '').trim();
        const rawUsage = dynRes?.usage && typeof dynRes.usage === 'object' ? dynRes.usage : null;
        const promptTokens = Number(rawUsage?.promptTokens ?? rawUsage?.prompt_tokens ?? rawUsage?.inputTokens ?? 0) || 0;
        const completionTokens =
          Number(rawUsage?.completionTokens ?? rawUsage?.completion_tokens ?? rawUsage?.outputTokens ?? 0) || 0;
        const totalTokens =
          Number(rawUsage?.totalTokens ?? rawUsage?.total_tokens ?? promptTokens + completionTokens) ||
          promptTokens + completionTokens;
        const cachedTokens = Number(rawUsage?.cachedTokens ?? rawUsage?.cached_tokens ?? 0) || 0;
        return {
          ok: true,
          content,
          reasoning,
          toolCalls,
          model: actualModel,
          providerId: String(dynRes?.providerId || ''),
          providerName: String(dynRes?.providerName || ''),
          protocol: String(dynRes?.protocol || ''),
          slot: String(dynRes?.slot || cleanSlot || 'balanced'),
          finishReason: String(dynRes?.finishReason || (toolCalls.length > 0 ? 'tool_calls' : 'stop')),
          latencyMs: Number(dynRes?.latencyMs || 0),
          usage: rawUsage
            ? {
                prompt_tokens: promptTokens,
                completion_tokens: completionTokens,
                total_tokens: totalTokens,
                cached_tokens: cachedTokens,
                inputTokens: promptTokens,
                outputTokens: completionTokens,
                totalTokens,
                cachedTokens,
                model: actualModel,
                providerId: String(dynRes?.providerId || ''),
              }
            : null,
        };
      }
    }

    const gwUrl = hasExplicitLegacyOverride
      ? String(cfg.modelGatewayUrl || '').trim().replace(/\/+$/, '')
      : legacyGwUrl;
    if (!gwUrl || !isValidHttpUrl(gwUrl, { allowEmpty: false })) {
      throw createHttpError(400, '模型网关地址无效，需要以 http:// 或 https:// 开头');
    }
    const apiKey = legacyApiKey;
    if (!apiKey) {
      throw createHttpError(401, '未配置模型网关 API Key，无法发起模型网关对话');
    }

    const requestedModel = String(model || cfg.defaultAcpModel || DEFAULT_ACP_MODEL).trim();
    const { v1Base } = splitGatewayBaseUrls(gwUrl);
    const endpoint = `${v1Base}/chat/completions`;
    const isReasoningModel =
      /^codex\//i.test(requestedModel) ||
      /(?:^|\/)(?:o1|o3|o4|gpt-5|gpt-6)/i.test(requestedModel);
    const isAntigravityModel = /^antigravity\//i.test(requestedModel);
    const isDeepSeekModel = /(?:^|\/)deepseek/i.test(requestedModel);
    const cleanEffort = String(reasoningEffort || '').trim().toLowerCase();
    const mappedEffort =
      cleanEffort === 'minimal' ? (isReasoningModel || isDeepSeekModel ? 'none' : 'low') : cleanEffort;
    const validEffort = ['none', 'low', 'medium', 'high', 'xhigh'].includes(mappedEffort) ? mappedEffort : '';
    const agyValidEffort = ['low', 'medium', 'high', 'xhigh'].includes(mappedEffort) ? mappedEffort : '';

    const buildBody = (streamFlag) => {
      const payload = {
        model: requestedModel,
        messages: normalizedMessages,
        max_tokens: safeMaxTokens,
        stream: streamFlag,
      };
      if (isReasoningModel) {
        if (validEffort) {
          payload.reasoning_effort = validEffort;
        }
        // Reasoning/Codex models reject temperature != 1 unless reasoning_effort === 'none'
        if (validEffort === 'none' || safeTemp === 1) {
          payload.temperature = safeTemp;
        }
      } else {
        payload.temperature = safeTemp;
        if (isAntigravityModel && agyValidEffort) {
          payload.reasoning_effort = agyValidEffort;
        } else if (isDeepSeekModel && validEffort) {
          payload.reasoning_effort = validEffort;
        }
      }
      if (Array.isArray(tools) && tools.length > 0) {
        payload.tools = tools;
        payload.tool_choice = toolChoice || 'auto';
      }
      return payload;
    };

    const res = wantStream
      ? await this._rawHttpStreamChatCompletion(endpoint, {
          tlsInsecure: cfg.tlsInsecure,
          apiKey,
          body: buildBody(true),
          timeoutMs: reqTimeout,
          firstTokenTimeoutMs: reqFirstTokenTimeout,
          totalTimeoutMs: reqTotalTimeout,
          signal,
          onDelta,
        })
      : await this._rawHttpRequest('POST', endpoint, {
          tlsInsecure: cfg.tlsInsecure,
          apiKey,
          body: buildBody(false),
          timeoutMs: reqTimeout,
          totalTimeoutMs: reqTotalTimeout,
          signal,
        });

    if (res.statusCode < 200 || res.statusCode >= 300) {
      if (res.statusCode === 401 || res.statusCode === 403) {
        throw createHttpError(res.statusCode, '模型网关鉴权失败，请检查模型网关 API Key 是否正确');
      }
      const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
      throw createHttpError(
        status,
        this._extractGatewayError(res, `模型网关对话请求失败（HTTP ${res.statusCode}）`)
      );
    }

    if (res.streamed) {
      const content = String(res.content || '').trim();
      const toolCalls = this._normalizeGatewayToolCalls(res.toolCalls);
      if (!content && toolCalls.length === 0) {
        throw createHttpError(502, '模型网关返回了空的回复内容，请检查上游模型配置');
      }
      const actualModel = String(res.model || requestedModel).trim() || requestedModel;
      const rawUsage = res.usage && typeof res.usage === 'object' ? res.usage : null;
      const promptTokens = Number(rawUsage?.prompt_tokens ?? rawUsage?.input_tokens ?? 0) || 0;
      const completionTokens = Number(rawUsage?.completion_tokens ?? rawUsage?.output_tokens ?? 0) || 0;
      const totalTokens =
        Number(rawUsage?.total_tokens ?? promptTokens + completionTokens) ||
        promptTokens + completionTokens;
      return {
        content,
        toolCalls,
        model: actualModel,
        finishReason: String(res.finishReason || (toolCalls.length > 0 ? 'tool_calls' : 'stop')),
        latencyMs: res.latencyMs,
        usage: rawUsage
          ? {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: totalTokens,
              inputTokens: promptTokens,
              outputTokens: completionTokens,
              totalTokens,
              model: actualModel,
            }
          : null,
      };
    }

    if (!res.json || typeof res.json !== 'object') {
      throw createHttpError(502, '模型网关返回了非 JSON 响应，请检查网关地址是否为 OpenAI 兼容接口');
    }

    const choice = Array.isArray(res.json.choices) ? res.json.choices[0] : null;
    const rawContent = choice?.message?.content ?? choice?.text ?? '';
    let content = '';
    if (typeof rawContent === 'string') {
      content = rawContent.trim();
    } else if (Array.isArray(rawContent)) {
      content = rawContent
        .map((part) => (typeof part === 'string' ? part : String(part?.text ?? '')))
        .join('')
        .trim();
    }
    const toolCalls = this._normalizeGatewayToolCalls(choice?.message?.tool_calls ?? res.toolCalls);
    if (!content && toolCalls.length === 0) {
      throw createHttpError(502, '模型网关返回了空的回复内容，请检查上游模型配置');
    }

    const actualModel = String(res.json.model || requestedModel).trim() || requestedModel;
    const rawUsage = res.json.usage && typeof res.json.usage === 'object' ? res.json.usage : null;
    const promptTokens = Number(rawUsage?.prompt_tokens ?? rawUsage?.input_tokens ?? 0) || 0;
    const completionTokens = Number(rawUsage?.completion_tokens ?? rawUsage?.output_tokens ?? 0) || 0;
    const totalTokens =
      Number(rawUsage?.total_tokens ?? promptTokens + completionTokens) ||
      promptTokens + completionTokens;

    return {
      content,
      toolCalls,
      model: actualModel,
      finishReason: String(choice?.finish_reason || (toolCalls.length > 0 ? 'tool_calls' : 'stop')),
      latencyMs: res.latencyMs,
      usage: rawUsage
        ? {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: totalTokens,
            inputTokens: promptTokens,
            outputTokens: completionTokens,
            totalTokens,
            model: actualModel,
          }
        : null,
    };
  }

  _requireGatewayWriteConfig(override = null) {
    const cfg = this.getEffectiveConfig(override);
    const gwUrl = String(cfg.modelGatewayUrl || '').trim().replace(/\/+$/, '');
    if (!gwUrl || !isValidHttpUrl(gwUrl, { allowEmpty: false })) {
      throw createHttpError(400, '模型网关地址无效，需要以 http:// 或 https:// 开头');
    }
    if (!cfg.modelGatewayKey) {
      throw createHttpError(400, '请先配置模型网关管理密钥（LiteLLM Master Key）以启用双向同步');
    }
    return { ...cfg, modelGatewayUrl: gwUrl };
  }

  _sanitizeGatewayModelId(modelId) {
    const id = String(modelId ?? '').trim();
    if (!id || id.includes('..') || /[\x00-\x1f\x7f\s]/.test(id) || !SAFE_GATEWAY_MODEL_ID_RE.test(id)) {
      throw createHttpError(400, '无效的网关模型 ID');
    }
    return id;
  }

  _extractGatewayError(res, fallback) {
    const extracted =
      stringifyErrorNode(res?.json) ||
      String(res?.text || '').trim().slice(0, 240);
    if (!extracted || extracted === '[object Object]') {
      return fallback;
    }
    return extracted.startsWith('模型网关:') ? extracted : `模型网关: ${extracted}`;
  }

  _normalizeGatewayModelEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const params = raw.litellm_params && typeof raw.litellm_params === 'object' ? raw.litellm_params : {};
    const info = raw.model_info && typeof raw.model_info === 'object' ? raw.model_info : {};
    const modelName = String(raw.model_name || raw.modelName || '').trim();
    const id = String(info.id || raw.id || '').trim();
    if (!modelName && !id) return null;

    const providerModel = String(params.model || '').trim();
    const apiBase = String(params.api_base || '').trim();
    const customLlmProvider = String(params.custom_llm_provider || '').trim();
    const toOptNum = (v) => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const providerHint =
      customLlmProvider ||
      (providerModel.includes('/') ? providerModel.split('/')[0] : '');

    return {
      id: id || modelName,
      modelName: modelName || id,
      providerModel,
      apiBase,
      customLlmProvider,
      rpm: toOptNum(params.rpm),
      tpm: toOptNum(params.tpm),
      timeout: toOptNum(params.timeout),
      dbModel: Boolean(info.db_model),
      blocked: Boolean(info.blocked),
      baseModel: String(info.base_model || '').trim(),
      createdAt: String(info.created_at || '').trim(),
      updatedAt: String(info.updated_at || '').trim(),
      family: classifyModelFamily({ id: modelName || providerModel, provider: providerHint }),
    };
  }

  _parseGatewayModelPayload(payload = {}, { isUpdate = false } = {}) {
    if (!payload || typeof payload !== 'object') {
      throw createHttpError(400, '请求体不能为空');
    }
    const rawModelName = payload.modelName !== undefined ? payload.modelName : payload.model_name;
    const rawProviderModel =
      payload.providerModel !== undefined
        ? payload.providerModel
        : payload.litellmModel !== undefined
          ? payload.litellmModel
          : payload.litellm_params?.model;
    const rawApiBase =
      payload.apiBase !== undefined ? payload.apiBase : payload.litellm_params?.api_base;
    const rawApiKey =
      payload.apiKey !== undefined ? payload.apiKey : payload.litellm_params?.api_key;
    const rawCustomProvider =
      payload.customLlmProvider !== undefined
        ? payload.customLlmProvider
        : payload.litellm_params?.custom_llm_provider;
    const rawRpm = payload.rpm !== undefined ? payload.rpm : payload.litellm_params?.rpm;
    const rawTpm = payload.tpm !== undefined ? payload.tpm : payload.litellm_params?.tpm;
    const rawTimeout = payload.timeout !== undefined ? payload.timeout : payload.litellm_params?.timeout;
    const rawBaseModel = payload.baseModel !== undefined ? payload.baseModel : payload.model_info?.base_model;

    let modelName;
    if (rawModelName !== undefined || !isUpdate) {
      modelName = String(rawModelName ?? '').trim();
      if (!modelName || modelName.length > 128 || /[\x00-\x1f\x7f\s]/.test(modelName) || !ACP_MODEL_ID_RE.test(modelName)) {
        throw createHttpError(400, '模型别名 (model_name) 必填，长度 1~128 且不能包含空格或控制字符');
      }
    }

    let providerModel;
    if (rawProviderModel !== undefined || !isUpdate) {
      providerModel = String(rawProviderModel ?? '').trim();
      if (!providerModel || providerModel.length > 200 || /[\x00-\x1f\x7f]/.test(providerModel)) {
        throw createHttpError(400, '上游模型标识 (litellm_params.model) 必填，长度 1~200 且不能包含控制字符');
      }
    }

    const litellmParams = {};
    if (providerModel !== undefined) litellmParams.model = providerModel;

    if (rawApiBase !== undefined) {
      const apiBase = String(rawApiBase ?? '').trim();
      if (apiBase) {
        if (!isValidHttpUrl(apiBase, { allowEmpty: false })) {
          throw createHttpError(400, '上游 API Base 必须为合法的 http:// 或 https:// 地址');
        }
        litellmParams.api_base = apiBase;
      } else if (isUpdate) {
        litellmParams.api_base = null;
      }
    }

    if (rawApiKey !== undefined) {
      const apiKey = String(rawApiKey ?? '').trim();
      if (apiKey) {
        if (apiKey.length > 512 || /[\x00-\x1f\x7f]/.test(apiKey)) {
          throw createHttpError(400, '上游 API Key 格式无效');
        }
        litellmParams.api_key = apiKey;
      }
      // On edit, empty apiKey is intentionally omitted so gateway retains existing key
    }

    if (rawCustomProvider !== undefined) {
      const cp = String(rawCustomProvider ?? '').trim();
      if (cp) {
        if (cp.length > 64 || /[\x00-\x1f\x7f\s]/.test(cp)) {
          throw createHttpError(400, 'custom_llm_provider 格式无效');
        }
        litellmParams.custom_llm_provider = cp;
      } else if (isUpdate) {
        litellmParams.custom_llm_provider = null;
      }
    }

    const parseOptPositiveInt = (rawVal, fieldName, maxVal) => {
      if (rawVal === undefined) return undefined;
      if (rawVal === null || rawVal === '') return isUpdate ? null : undefined;
      const n = Number(rawVal);
      if (!Number.isFinite(n) || n <= 0 || n > maxVal) {
        throw createHttpError(400, `${fieldName} 必须为正整数（1~${maxVal}）`);
      }
      return Math.round(n);
    };

    const rpm = parseOptPositiveInt(rawRpm, 'RPM', 1_000_000);
    if (rpm !== undefined) litellmParams.rpm = rpm;
    const tpm = parseOptPositiveInt(rawTpm, 'TPM', 1_000_000_000);
    if (tpm !== undefined) litellmParams.tpm = tpm;
    const timeout = parseOptPositiveInt(rawTimeout, 'timeout', 3600);
    if (timeout !== undefined) litellmParams.timeout = timeout;

    const modelInfo = {};
    if (rawBaseModel !== undefined) {
      const bm = String(rawBaseModel ?? '').trim();
      if (bm.length > 128 || /[\x00-\x1f\x7f]/.test(bm)) {
        throw createHttpError(400, 'base_model 格式无效');
      }
      if (bm) modelInfo.base_model = bm;
      else if (isUpdate) modelInfo.base_model = null;
    }

    return { modelName, litellmParams, modelInfo };
  }

  async listGatewayModels({ forceRefresh = false, override = null } = {}) {
    const cfg = this.getEffectiveConfig(override);
    const gwUrl = String(cfg.modelGatewayUrl || '').trim().replace(/\/+$/, '');
    const apiKey = String(cfg.modelGatewayKey || '').trim();

    if (!apiKey) {
      return {
        ok: true,
        synced: false,
        configured: false,
        url: gwUrl,
        models: [],
        error: '',
        fetchedAt: '',
      };
    }

    if (!gwUrl || !isValidHttpUrl(gwUrl, { allowEmpty: false })) {
      return {
        ok: false,
        synced: false,
        configured: true,
        url: gwUrl,
        models: [],
        error: '模型网关 URL 格式无效，需要以 http:// 或 https:// 开头',
        fetchedAt: new Date().toISOString(),
      };
    }

    const now = Date.now();
    const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
    const cacheMatches =
      !forceRefresh &&
      !override &&
      this._gatewayModelsInfoCache.data &&
      this._gatewayModelsInfoCache.url === gwUrl &&
      this._gatewayModelsInfoCache.keyHash === keyHash;
    const cacheAge = now - this._gatewayModelsInfoCache.at;
    if (cacheMatches && cacheAge < GATEWAY_MODELS_CACHE_TTL_MS) {
      return { ...this._gatewayModelsInfoCache.data, cached: true };
    }

    const reqOpts = {
      tlsInsecure: cfg.tlsInsecure,
      apiKey,
      timeoutMs: parseIntClamped(override?.timeoutMs, 8000, 1000, 30000),
    };

    const dedupKey = !override ? `${gwUrl}|${keyHash}|${forceRefresh ? 'force' : 'normal'}` : '';
    const cacheGen = this._gatewayModelsCacheGen;

    const executeFetch = async () => {
      try {
        const { rootBase, v1Base } = splitGatewayBaseUrls(gwUrl);
        let res = await this._rawHttpRequest('GET', `${rootBase}/model/info`, reqOpts);
        if (res.statusCode === 404) {
          res = await this._rawHttpRequest('GET', `${v1Base}/model/info`, reqOpts);
        }
        if (res.statusCode === 404) {
          res = await this._rawHttpRequest('GET', `${v1Base}/models`, reqOpts);
        }

        const fetchedAtMs = Date.now();
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const rawList = Array.isArray(res.json?.data)
            ? res.json.data
            : Array.isArray(res.json?.models)
              ? res.json.models
              : Array.isArray(res.json)
                ? res.json
                : [];
          const models = rawList
            .map((item) => {
              if (typeof item === 'string') {
                return this._normalizeGatewayModelEntry({ id: item, model_name: item });
              }
              if (item && typeof item === 'object' && !item.litellm_params && item.owned_by) {
                return this._normalizeGatewayModelEntry({
                  ...item,
                  litellm_params: { custom_llm_provider: String(item.owned_by) },
                });
              }
              return this._normalizeGatewayModelEntry(item);
            })
            .filter(Boolean);
          const activeIds = [];
          for (const m of models) {
            if (m.blocked) continue;
            if (m.modelName) activeIds.push(m.modelName);
            if (m.providerModel) activeIds.push(m.providerModel);
          }
          const result = {
            ok: true,
            synced: true,
            configured: true,
            url: gwUrl,
            models,
            error: '',
            fetchedAt: new Date(fetchedAtMs).toISOString(),
          };
          if (!override && this._gatewayModelsCacheGen === cacheGen) {
            this._gatewayModelsCache = {
              at: fetchedAtMs,
              ids: [...new Set(activeIds)],
              url: gwUrl,
            };
            this._gatewayModelsInfoCache = { at: fetchedAtMs, url: gwUrl, keyHash, data: result };
          }
          return result;
        }

        const errMsg =
          res.statusCode === 401 || res.statusCode === 403
            ? '模型网关鉴权失败，请检查 LiteLLM Master Key 是否正确'
            : this._extractGatewayError(res, `模型网关返回 HTTP ${res.statusCode}`);
        return {
          ok: false,
          synced: false,
          configured: true,
          url: gwUrl,
          statusCode: res.statusCode,
          models: [],
          error: errMsg,
          fetchedAt: new Date(fetchedAtMs).toISOString(),
        };
      } catch (err) {
        const statusCode = Number(err?.statusCode) === 504 ? 504 : 502;
        const errMsg =
          statusCode === 504
            ? err.message
            : String(err?.message || '').startsWith('无法连接模型网关')
              ? err.message
              : `无法连接模型网关：${err?.message || 'network error'}`;
        return {
          ok: false,
          synced: false,
          configured: true,
          url: gwUrl,
          statusCode,
          models: [],
          error: errMsg,
          fetchedAt: new Date().toISOString(),
        };
      }
    };

    const startDedupedFetch = () => {
      if (!dedupKey) {
        return executeFetch();
      }
      const existing =
        this._inFlightGatewayModels.get(dedupKey) ||
        (!forceRefresh ? this._inFlightGatewayModels.get(`${gwUrl}|${keyHash}|force`) : null);
      if (existing) {
        return existing;
      }
      const promise = executeFetch().finally(() => {
        if (this._inFlightGatewayModels.get(dedupKey) === promise) {
          this._inFlightGatewayModels.delete(dedupKey);
        }
      });
      this._inFlightGatewayModels.set(dedupKey, promise);
      return promise;
    };

    if (cacheMatches && cacheAge < METADATA_SWR_MAX_AGE_MS) {
      startDedupedFetch().catch(() => {});
      return { ...this._gatewayModelsInfoCache.data, cached: true, stale: true };
    }

    return startDedupedFetch();
  }

  async addGatewayModel(payload = {}, opts = {}) {
    const cfg = this._requireGatewayWriteConfig(opts.override);
    const parsed = this._parseGatewayModelPayload(payload, { isUpdate: false });
    const modelId = crypto.randomUUID();
    const body = {
      model_name: parsed.modelName,
      litellm_params: parsed.litellmParams,
      model_info: {
        id: modelId,
        ...parsed.modelInfo,
      },
    };

    const res = await this._rawHttpRequest('POST', `${cfg.modelGatewayUrl}/model/new`, {
      tlsInsecure: cfg.tlsInsecure,
      apiKey: cfg.modelGatewayKey,
      body,
      timeoutMs: parseIntClamped(opts.timeoutMs, 10000, 1000, 30000),
    });

    if (res.statusCode < 200 || res.statusCode >= 300) {
      const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
      throw createHttpError(status, this._extractGatewayError(res, `新增模型失败（HTTP ${res.statusCode}）`));
    }

    const createdId = String(res.json?.model_info?.id || res.json?.id || modelId);
    this.invalidateGatewayModelsCache();
    const synced = await this.listGatewayModels({ forceRefresh: true, override: opts.override });
    return {
      ok: true,
      id: createdId,
      modelName: parsed.modelName,
      ...synced,
    };
  }

  async updateGatewayModel(modelId, payload = {}, opts = {}) {
    const cleanId = this._sanitizeGatewayModelId(modelId);
    const cfg = this._requireGatewayWriteConfig(opts.override);
    const parsed = this._parseGatewayModelPayload(payload, { isUpdate: true });

    const body = {};
    if (parsed.modelName !== undefined) body.model_name = parsed.modelName;
    if (Object.keys(parsed.litellmParams).length > 0) body.litellm_params = parsed.litellmParams;
    if (Object.keys(parsed.modelInfo).length > 0) body.model_info = parsed.modelInfo;
    if (Object.keys(body).length === 0) {
      throw createHttpError(400, '未提供任何需要更新的字段');
    }

    const reqTimeout = parseIntClamped(opts.timeoutMs, 10000, 1000, 30000);
    let res;
    if (cleanId.includes('/')) {
      const postBody = {
        ...body,
        model_info: {
          ...(body.model_info || {}),
          id: cleanId,
        },
      };
      res = await this._rawHttpRequest('POST', `${cfg.modelGatewayUrl}/model/update`, {
        tlsInsecure: cfg.tlsInsecure,
        apiKey: cfg.modelGatewayKey,
        body: postBody,
        timeoutMs: reqTimeout,
      });
    } else {
      res = await this._rawHttpRequest(
        'PATCH',
        `${cfg.modelGatewayUrl}/model/${encodeURIComponent(cleanId)}/update`,
        {
          tlsInsecure: cfg.tlsInsecure,
          apiKey: cfg.modelGatewayKey,
          body,
          timeoutMs: reqTimeout,
        }
      );
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
      throw createHttpError(status, this._extractGatewayError(res, `更新模型失败（HTTP ${res.statusCode}）`));
    }

    this.invalidateGatewayModelsCache();
    const synced = await this.listGatewayModels({ forceRefresh: true, override: opts.override });
    return {
      ok: true,
      id: cleanId,
      ...synced,
    };
  }

  async deleteGatewayModel(modelId, opts = {}) {
    const cleanId = this._sanitizeGatewayModelId(modelId);
    const cfg = this._requireGatewayWriteConfig(opts.override);

    const res = await this._rawHttpRequest('POST', `${cfg.modelGatewayUrl}/model/delete`, {
      tlsInsecure: cfg.tlsInsecure,
      apiKey: cfg.modelGatewayKey,
      body: { id: cleanId },
      timeoutMs: parseIntClamped(opts.timeoutMs, 10000, 1000, 30000),
    });

    if (res.statusCode < 200 || res.statusCode >= 300) {
      const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
      throw createHttpError(status, this._extractGatewayError(res, `删除模型失败（HTTP ${res.statusCode}）`));
    }

    this.invalidateGatewayModelsCache();
    const synced = await this.listGatewayModels({ forceRefresh: true, override: opts.override });
    return {
      ok: true,
      deletedId: cleanId,
      ...synced,
    };
  }

  async setGatewayModelBlocked(modelId, blocked, opts = {}) {
    const cleanId = this._sanitizeGatewayModelId(modelId);
    const cfg = this._requireGatewayWriteConfig(opts.override);
    const action = blocked ? 'block' : 'unblock';

    const res = await this._rawHttpRequest('POST', `${cfg.modelGatewayUrl}/model/${action}`, {
      tlsInsecure: cfg.tlsInsecure,
      apiKey: cfg.modelGatewayKey,
      body: { model_id: cleanId },
      timeoutMs: parseIntClamped(opts.timeoutMs, 10000, 1000, 30000),
    });

    if (res.statusCode < 200 || res.statusCode >= 300) {
      const status = res.statusCode >= 400 && res.statusCode < 600 ? res.statusCode : 502;
      throw createHttpError(status, this._extractGatewayError(res, `${blocked ? '停用' : '启用'}模型失败（HTTP ${res.statusCode}）`));
    }

    this.invalidateGatewayModelsCache();
    const synced = await this.listGatewayModels({ forceRefresh: true, override: opts.override });
    return {
      ok: true,
      id: cleanId,
      blocked: Boolean(blocked),
      ...synced,
    };
  }

  async probeModelGateway(override = {}) {
    const cfg = this.getEffectiveConfig(override && typeof override === 'object' ? override : null);
    const gwUrl = String(cfg.modelGatewayUrl || '').trim().replace(/\/+$/, '');
    const start = Date.now();
    if (!gwUrl || !isValidHttpUrl(gwUrl, { allowEmpty: false })) {
      return {
        ok: false,
        reachable: false,
        url: gwUrl,
        latencyMs: 0,
        statusCode: 0,
        modelCount: 0,
        error: '模型网关 URL 格式无效，需要以 http:// 或 https:// 开头',
      };
    }
    try {
      assertSafeOutboundTargetUrl(gwUrl);
    } catch (ssrfErr) {
      return {
        ok: false,
        reachable: false,
        url: gwUrl,
        latencyMs: 0,
        statusCode: 0,
        modelCount: 0,
        error: ssrfErr?.message || '目标地址属于受限元数据/不安全网段，已拒绝探测',
      };
    }

    const probeOpts = {
      tlsInsecure: cfg.tlsInsecure,
      apiKey: cfg.modelGatewayKey || '',
      timeoutMs: parseIntClamped(override?.timeoutMs, DEFAULT_GATEWAY_PROBE_TIMEOUT_MS, 500, 15000),
    };

    const { rootBase, v1Base } = splitGatewayBaseUrls(gwUrl);
    let healthRes = null;
    let lastErr = null;
    try {
      healthRes = await this._rawHttpGet(`${rootBase}/health/liveliness`, probeOpts);
    } catch (err) {
      lastErr = err;
    }

    const extractModelIds = (json) => {
      if (!json || typeof json !== 'object') return null;
      const list = Array.isArray(json.data)
        ? json.data
        : Array.isArray(json.models)
          ? json.models
          : Array.isArray(json.options)
            ? json.options
            : null;
      if (!list) return null;
      return list
        .map((item) => (typeof item === 'string' ? item : String(item?.id || item?.model || '')).trim())
        .filter(Boolean);
    };

    if (healthRes && healthRes.statusCode >= 200 && healthRes.statusCode < 300) {
      let modelIds = null;
      try {
        const modelsRes = await this._rawHttpGet(`${v1Base}/models`, {
          ...probeOpts,
          timeoutMs: Math.min(probeOpts.timeoutMs, 2500),
        });
        if (modelsRes.statusCode >= 200 && modelsRes.statusCode < 300) {
          modelIds = extractModelIds(modelsRes.json);
          if (modelIds) {
            this._gatewayModelsCache = { at: Date.now(), ids: modelIds, url: gwUrl };
          }
        }
      } catch {
        // Optional model count enrichment
      }
      return {
        ok: true,
        reachable: true,
        url: gwUrl,
        latencyMs: healthRes.latencyMs,
        statusCode: healthRes.statusCode,
        modelCount: Array.isArray(modelIds) ? modelIds.length : 0,
        models: Array.isArray(modelIds) ? modelIds : [],
        error: '',
      };
    }

    // Fallback to ${v1Base}/models
    try {
      const modelsRes = await this._rawHttpGet(`${v1Base}/models`, probeOpts);
      if (modelsRes.statusCode >= 200 && modelsRes.statusCode < 300) {
        const modelIds = extractModelIds(modelsRes.json) || [];
        this._gatewayModelsCache = { at: Date.now(), ids: modelIds, url: gwUrl };
        return {
          ok: true,
          reachable: true,
          url: gwUrl,
          latencyMs: modelsRes.latencyMs,
          statusCode: modelsRes.statusCode,
          modelCount: modelIds.length,
          models: modelIds,
          error: '',
        };
      }
      const reachable = modelsRes.statusCode > 0;
      const errMsg =
        modelsRes.statusCode === 401 || modelsRes.statusCode === 403
          ? '模型网关可达，但访问 /v1/models 需要配置 MODEL_GATEWAY_API_KEY'
          : `模型网关响应异常（HTTP ${modelsRes.statusCode}）`;
      return {
        ok: false,
        reachable,
        url: gwUrl,
        latencyMs: modelsRes.latencyMs,
        statusCode: modelsRes.statusCode,
        modelCount: 0,
        models: [],
        error: errMsg,
      };
    } catch (err) {
      const finalErr = err || lastErr;
    return {
      ok: false,
      reachable: false,
      url: gwUrl,
      latencyMs: Date.now() - start,
      statusCode: healthRes?.statusCode || 0,
      modelCount: 0,
      models: [],
      error: String(finalErr?.message || '').startsWith('无法连接模型网关')
        ? finalErr.message
        : `无法连接模型网关：${finalErr?.message || 'network error'}`,
    };
    }
  }

  async testModelGatewayConnection(override = {}) {
    return this.probeModelGateway(override);
  }

  async fetchHost12QuotaSummary({ force = false, nowMs = Date.now(), override = null } = {}) {
    if (!this.isLiveReady(override)) {
      return null;
    }
    if (!force && this._host12QuotaCache.data && nowMs - this._host12QuotaCache.at < 60_000) {
      return this._host12QuotaCache.data;
    }
    const cfg = this.getEffectiveConfig(override);
    let host = '';
    try {
      host = new URL(cfg.url).hostname;
    } catch {
      return null;
    }
    if (!host || !cfg.apiToken) return null;

    const dedupKey = !override ? `${host}|${force ? 'force' : 'normal'}` : '';
    if (dedupKey) {
      const existing =
        this._inFlightHost12Quota.get(dedupKey) ||
        (!force ? this._inFlightHost12Quota.get(`${host}|force`) : null);
      if (existing) {
        return existing;
      }
    }

    const executeSummary = async () => {
      try {
        const res = await this._rawHttpGet(`http://${host}:4429/v1/quota/summary`, {
          tlsInsecure: true,
          apiKey: cfg.apiToken,
          timeoutMs: 3000,
        });
        if (res.statusCode >= 200 && res.statusCode < 300 && res.json && res.json.ok) {
          this._host12QuotaCache = { at: nowMs, data: res.json };
          return res.json;
        }
      } catch {
        // Optional 12-host quota bridge
      }
      return this._host12QuotaCache.data || null;
    };

    if (!dedupKey) {
      return executeSummary();
    }
    const promise = executeSummary().finally(() => {
      if (this._inFlightHost12Quota.get(dedupKey) === promise) {
        this._inFlightHost12Quota.delete(dedupKey);
      }
    });
    this._inFlightHost12Quota.set(dedupKey, promise);
    return promise;
  }

  _normalizeHost12GeminiQuota(summary, nowMs) {
    const g = summary?.google;
    const gData = g?.data;
    if (!gData || !Array.isArray(gData.groups) || gData.groups.length === 0) {
      return null;
    }
    const toWindow = (w) => {
      if (!w || typeof w !== 'object') return null;
      let remain = null;
      if (w.remaining_pct !== undefined && w.remaining_pct !== null) {
        remain = Number(w.remaining_pct);
      } else if (w.remaining_fraction !== undefined && w.remaining_fraction !== null) {
        remain = Number(w.remaining_fraction) * 100;
      }
      if (remain === null || !Number.isFinite(remain)) return null;
      remain = Math.round(Math.max(0, Math.min(100, remain)) * 100) / 100;
      const used = Math.round((100 - remain) * 100) / 100;
      const rawResetIso = String(w.reset_time || w.reset_at || w.resetAt || '').trim();
      const resetMs = rawResetIso ? Date.parse(rawResetIso) : NaN;
      const hasValidReset = Number.isFinite(resetMs) && resetMs > 0;
      const resetAt = hasValidReset ? new Date(resetMs).toISOString() : '';
      const resetInSec = hasValidReset ? Math.max(0, Math.round((resetMs - nowMs) / 1000)) : null;
      const resetLabel = hasValidReset
        ? resetInSec > 60
          ? formatResetCountdownLabel({ resetSeconds: resetInSec })
          : '已到重置时间'
        : w.refresh
          ? `${w.refresh} 后刷新`
          : '正常周期';
      return {
        remainingPct: remain,
        usedPct: used,
        remainingPercent: remain,
        usedPercent: used,
        resetAt,
        resetAtUtc: resetAt,
        resetInSeconds: resetInSec,
        resetLabel,
        resetText: resetLabel,
      };
    };

    const normalizedGroups = gData.groups
      .map((grp) => {
        if (!grp || typeof grp !== 'object') return null;
        let g5h = toWindow(grp.five_hour);
        let gWk = toWindow(grp.weekly);
        if ((!g5h || !gWk) && Array.isArray(grp.buckets)) {
          for (const b of grp.buckets) {
            const wk = String(b?.window || '').toLowerCase();
            if (!g5h && (wk === '5h' || wk === 'five_hour')) g5h = toWindow(b);
            if (!gWk && (wk === 'weekly' || wk === '7d')) gWk = toWindow(b);
          }
        }
        if (!g5h && !gWk) return null;
        return {
          name: String(grp.name || 'Antigravity').trim(),
          fiveHour: g5h,
          weekly: gWk,
        };
      })
      .filter(Boolean);

    if (normalizedGroups.length === 0) {
      return null;
    }

    const geminiGrp = normalizedGroups.find((x) => /gemini/i.test(x.name)) || normalizedGroups[0];
    return {
      status: 'ready',
      stale: g.status === 'stale',
      source: gData.source || 'host12-quota',
      planTier: g.status === 'stale' ? 'Antigravity（缓存快照）' : 'Antigravity',
      fiveHour: geminiGrp.fiveHour,
      weekly: geminiGrp.weekly,
      groups: normalizedGroups,
      fetchedAt: String(g.as_of || gData.observed_at || summary.updated || new Date(nowMs).toISOString()),
      reason: g.status === 'stale' ? '来自 12 号机最近一次成功采集的额度快照' : '',
      cached: false,
      cooldownBlocked: false,
      cooldownRemainingSec: 0,
    };
  }

  async fetchGeminiOfficialQuota(opts = {}) {
    if (typeof opts.execFn === 'function') {
      return fetchGeminiOfficialQuota({
        ...opts,
        state: this._geminiQuotaState,
      });
    }

    const force = Boolean(opts.force);
    const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    const state = this._geminiQuotaState;
    const cooldownElapsed = state.lastManualAt > 0 ? nowMs - state.lastManualAt : GEMINI_QUOTA_COOLDOWN_MS;
    const cooldownRemainingSec =
      state.lastManualAt > 0 && cooldownElapsed < GEMINI_QUOTA_COOLDOWN_MS
        ? Math.max(1, Math.ceil((GEMINI_QUOTA_COOLDOWN_MS - cooldownElapsed) / 1000))
        : 0;

    if (force && cooldownRemainingSec > 0) {
      const base = state.cache || {
        status: 'unavailable',
        source: 'host12-quota',
        planTier: '',
        fiveHour: null,
        weekly: null,
        fetchedAt: '',
        reason: '暂无已缓存的官方额度数据',
      };
      return {
        ...base,
        cached: true,
        cooldownBlocked: true,
        cooldownRemainingSec,
        reason: `防风控冷却中，请 ${cooldownRemainingSec} 秒后再试`,
      };
    }

    if (!force && state.cache) {
      const isAgyCache = state.cache.source === 'agy-cli';
      const ttl =
        state.cache.status === 'ready'
          ? isAgyCache
            ? GEMINI_QUOTA_CACHE_TTL_MS
            : 60_000
          : GEMINI_QUOTA_UNAVAILABLE_TTL_MS;
      const hasFreshHost12Upgrade =
        state.cache.status !== 'ready' &&
        Array.isArray(this._host12QuotaCache?.data?.google?.data?.groups) &&
        this._host12QuotaCache.data.google.data.groups.length > 0;
      if (!hasFreshHost12Upgrade && nowMs - state.cachedAt < ttl) {
        return {
          ...state.cache,
          cached: true,
          cooldownBlocked: false,
          cooldownRemainingSec,
        };
      }
    }

    // Prefer fast Host-12 HTTP quota bridge first before spawning local agy CLI
    const summary = await this.fetchHost12QuotaSummary({
      force,
      nowMs,
      override: opts.override || null,
    });
    const host12Quota = this._normalizeHost12GeminiQuota(summary, nowMs);
    if (host12Quota) {
      if (force) {
        state.lastManualAt = nowMs;
      }
      state.cache = host12Quota;
      state.cachedAt = nowMs;
      return host12Quota;
    }

    // Fallback to local agy CLI only when Host-12 quota bridge is unavailable or lacks Gemini data
    return fetchGeminiOfficialQuota({
      ...opts,
      nowMs,
      state,
    });
  }

  async fetchGptQuota({ force = false, nowMs = Date.now(), override = null } = {}) {
    const summary = await this.fetchHost12QuotaSummary({ force, nowMs, override });
    const gpt = summary?.gpt;
    const data = gpt?.data;
    if (!data || typeof data !== 'object') {
      return {
        status: 'unavailable',
        source: 'host12-quota',
        plan: '',
        credits: null,
        unlimited: false,
        windows: [],
        fetchedAt: '',
        error: '',
      };
    }
    const windows = Array.isArray(data.windows)
      ? data.windows.map((w) => {
          const remain = Math.max(0, Math.min(100, Number(w.remaining_pct ?? 0)));
          const secs = Number(w.seconds || 0);
          let windowLabel = '周期';
          if (secs === 18000) windowLabel = '5 小时';
          else if (secs === 604800) windowLabel = '7 天';
          else if (secs >= 2500000 && secs <= 2700000) windowLabel = '月度免费额度';
          else if (secs > 0) windowLabel = `${Math.round(secs / 3600)} 小时`;
          return {
            group: String(w.group || 'GPT'),
            windowLabel,
            seconds: secs,
            remainingPercent: Math.round(remain * 100) / 100,
            usedPercent: Math.round((100 - remain) * 100) / 100,
            resetAt: w.reset ? new Date(Number(w.reset) * 1000).toISOString() : '',
          };
        })
      : [];
    const creditsNum = data.credits !== null && data.credits !== undefined && data.credits !== '' ? Number(data.credits) : null;
    return {
      status: gpt.status === 'ok' ? 'ready' : gpt.status === 'stale' ? 'stale' : 'unavailable',
      stale: gpt.status === 'stale',
      source: 'host12-quota',
      plan: String(data.plan || ''),
      credits: Number.isFinite(creditsNum) ? creditsNum : null,
      unlimited: Boolean(data.unlimited),
      windows,
      fetchedAt: String(gpt.as_of || summary.updated || new Date(nowMs).toISOString()),
      error: '',
    };
  }

  async fetchDeepSeekBalance({ force = false, nowMs = Date.now(), override = null } = {}) {
    const cfg = this.getEffectiveConfig(override);
    const apiKey = String(override?.deepseekApiKey ?? cfg.deepseekApiKey ?? '').trim();
    if (!apiKey) {
      const summary = await this.fetchHost12QuotaSummary({ force, nowMs, override });
      const ds = summary?.deepseek;
      const dsData = ds?.data;
      if (dsData && Array.isArray(dsData.balances) && dsData.balances.length > 0) {
        return {
          status: 'ready',
          stale: ds.status === 'stale',
          source: 'host12-quota',
          isAvailable: dsData.available !== false,
          balanceInfos: dsData.balances.map((b) => ({
            currency: String(b.currency || 'CNY'),
            totalBalance: String(b.total_balance ?? '0'),
            grantedBalance: String(b.granted_balance ?? '0'),
            toppedUpBalance: String(b.topped_up_balance ?? '0'),
          })),
          fetchedAt: String(ds.as_of || summary.updated || new Date(nowMs).toISOString()),
          error: '',
          cached: false,
        };
      }
      return {
        status: 'unconfigured',
        isAvailable: false,
        balanceInfos: [],
        fetchedAt: '',
        error: '',
      };
    }
    if (!force && this._deepseekBalanceCache.data && nowMs - this._deepseekBalanceCache.at < DEEPSEEK_BALANCE_CACHE_TTL_MS) {
      return { ...this._deepseekBalanceCache.data, cached: true };
    }
    const baseUrl = String(override?.deepseekBaseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
    try {
      const res = await this._rawHttpGet(`${baseUrl}/user/balance`, {
        tlsInsecure: false,
        apiKey,
        timeoutMs: 5000,
      });
      if (res.statusCode >= 200 && res.statusCode < 300 && res.json && typeof res.json === 'object') {
        const data = {
          status: 'ready',
          isAvailable: Boolean(res.json.is_available),
          balanceInfos: Array.isArray(res.json.balance_infos)
            ? res.json.balance_infos.map((b) => ({
                currency: String(b.currency || 'CNY'),
                totalBalance: String(b.total_balance ?? '0'),
                grantedBalance: String(b.granted_balance ?? '0'),
                toppedUpBalance: String(b.topped_up_balance ?? '0'),
              }))
            : [],
          fetchedAt: new Date(nowMs).toISOString(),
          error: '',
          cached: false,
        };
        this._deepseekBalanceCache = { at: nowMs, data };
        return data;
      }
      return {
        status: 'unavailable',
        isAvailable: false,
        balanceInfos: [],
        fetchedAt: new Date(nowMs).toISOString(),
        error: `DeepSeek 余额接口返回 HTTP ${res.statusCode}`,
        cached: false,
      };
    } catch (err) {
      return {
        status: 'unavailable',
        isAvailable: false,
        balanceInfos: [],
        fetchedAt: new Date(nowMs).toISOString(),
        error: `无法查询 DeepSeek 余额：${err?.message || 'network error'}`,
        cached: false,
      };
    }
  }

  // --- DSH Task lifecycle endpoints: /v1/tasks ---

  async createTask(spec = {}, opts = {}) {
    if (!spec || typeof spec !== 'object') {
      throw createHttpError(400, '无效的 DSH 任务规格');
    }

    const scheduledModel = spec.scheduled_model || spec.scheduledModel;
    if (scheduledModel) {
      // DSH schedule_model.validate_spec accepts { prompt, role, scheduled_model, ttl }
      const modelId =
        typeof scheduledModel === 'string'
          ? scheduledModel.trim()
          : String(scheduledModel.model || '').trim();
      const effort =
        typeof scheduledModel === 'object' && scheduledModel.effort !== undefined
          ? scheduledModel.effort
          : null;
      if (!modelId || !ACP_MODEL_ID_RE.test(modelId)) {
        throw createHttpError(400, '无效的 scheduled_model 配置');
      }
      const payload = {
        prompt: String(spec.prompt || ''),
        scheduled_model: {
          model: modelId,
          effort:
            effort === null || effort === '' || effort === undefined || extractModelEffortSuffix(modelId)
              ? null
              : String(effort).slice(0, 32),
        },
        ttl: parseIntClamped(spec.ttl, 900, 1, 86400),
      };
      if (spec.role !== undefined && spec.role !== null && String(spec.role).trim() !== '') {
        payload.role = sanitizeRoleId(spec.role);
      }
      return this._request('POST', '/v1/tasks', {
        body: payload,
        idempotencyKey: opts.idempotencyKey || makeIdempotencyKey('task-acp'),
        override: opts.override || null,
        timeoutMs: opts.timeoutMs,
      });
    }

    const payload = {};
    if (spec.role) payload.role = sanitizeRoleId(spec.role);
    if (spec.prompt !== undefined) payload.prompt = String(spec.prompt);
    if (spec.ttl !== undefined) {
      payload.ttl = parseIntClamped(spec.ttl, 900, 1, 86400);
    }
    if (spec.team === true) {
      payload.role = 'chief';
      payload.team = true;
      if (spec.review_mode === 'egm' || spec.reviewMode === 'egm') {
        payload.review_mode = 'egm';
      }
    }
    if (spec.conversation) {
      payload.role = payload.role || 'chief';
      payload.conversation = String(spec.conversation).trim();
    }
    if (spec.read_grants && typeof spec.read_grants === 'object' && payload.team) {
      payload.read_grants = spec.read_grants;
    }

    return this._request('POST', '/v1/tasks', {
      body: payload,
      idempotencyKey: opts.idempotencyKey || makeIdempotencyKey('task'),
      override: opts.override || null,
      timeoutMs: opts.timeoutMs,
    });
  }

  _mergeGatewayModelsIntoCatalog(baseList, gwModels = []) {
    const out = [];
    const byId = new Map();
    for (const item of baseList) {
      const copy = { ...item };
      byId.set(copy.id, copy);
      out.push(copy);
    }

    for (const gm of gwModels) {
      if (!gm || !gm.modelName) continue;
      const isBlocked = Boolean(gm.blocked);
      const existing = byId.get(gm.modelName);
      if (existing) {
        existing.gatewayManaged = true;
        existing.gatewayModelId = gm.id;
        existing.dbModel = gm.dbModel;
        existing.blocked = isBlocked;
        if (gm.providerModel) existing.providerModel = gm.providerModel;
        if (gm.apiBase) existing.apiBase = gm.apiBase;
        if (isBlocked) {
          existing.available = false;
          existing.reason = existing.reason || '已在模型网关停用';
        }
        continue;
      }
      const gwEff = inferModelEfforts({
        id: gm.modelName,
        provider: gm.customLlmProvider || gm.family || 'litellm',
        ...(Array.isArray(gm.efforts) ? { efforts: gm.efforts } : {}),
        ...(Array.isArray(gm.reasoning_efforts) ? { reasoning_efforts: gm.reasoning_efforts } : {}),
      });
      const entry = {
        id: gm.modelName,
        provider: gm.customLlmProvider || gm.family || 'litellm',
        executor: 'litellm',
        available: !isBlocked,
        isAcp: isAcpModelEntry({ id: gm.modelName, provider: gm.customLlmProvider }),
        isDshSchedulable: false,
        efforts: gwEff.efforts,
        defaultEffort: gwEff.defaultEffort,
        reason: isBlocked ? '已在模型网关停用' : '',
        gatewayManaged: true,
        gatewayModelId: gm.id,
        dbModel: gm.dbModel,
        blocked: isBlocked,
        providerModel: gm.providerModel,
        apiBase: gm.apiBase,
      };
      byId.set(entry.id, entry);
      out.push(entry);
    }
    return out;
  }

  _mergeDynamicProviderModelsIntoCatalog(baseList) {
    if (!this.modelGateway || typeof this.modelGateway.listProviders !== 'function') {
      return baseList;
    }
    let providers = [];
    try {
      providers = this.modelGateway.listProviders({ includeDisabled: false, includeModels: true }) || [];
    } catch {
      return baseList;
    }
    if (!Array.isArray(providers) || providers.length === 0) {
      return baseList;
    }

    const out = [...baseList];
    const byId = new Map(out.map((item) => [item.id, item]));

    for (const prov of providers) {
      if (!prov || !prov.enabled) continue;
      const models = Array.isArray(prov.models) ? prov.models : [];
      for (const m of models) {
        const modelId = String(m?.modelId || m?.id || '').trim();
        if (!modelId) continue;
        const isDisabledInCatalog = m.enabled === false;
        const existing = byId.get(modelId);
        if (existing) {
          existing.dynamicProviderId = existing.dynamicProviderId || prov.id;
          existing.dynamicProviderName = existing.dynamicProviderName || prov.name;
          existing.dynamicCatalogId = existing.dynamicCatalogId || m.id;
          existing.dynamicProtocol = existing.dynamicProtocol || prov.protocol;
          if (!existing.gatewayManaged) existing.gatewayManaged = true;
          continue;
        }
        const providerKey = String(prov.presetId || prov.protocol || 'custom').trim().toLowerCase();
        const eff = inferModelEfforts({ id: modelId, provider: providerKey });
        const entry = {
          id: modelId,
          label: String(m.label || modelId),
          provider: providerKey,
          executor: 'model-gateway',
          available: !isDisabledInCatalog,
          isAcp: isAcpModelEntry({ id: modelId, provider: providerKey }),
          isDshSchedulable: false,
          efforts: eff.efforts,
          defaultEffort: eff.defaultEffort,
          reason: isDisabledInCatalog ? '已在模型网关停用' : '',
          gatewayManaged: true,
          gatewaySynced: true,
          blocked: isDisabledInCatalog,
          dynamicProviderId: prov.id,
          dynamicProviderName: prov.name,
          dynamicCatalogId: m.id,
          dynamicProtocol: prov.protocol,
          apiBase: prov.baseUrl || '',
        };
        byId.set(modelId, entry);
        out.push(entry);
      }
    }
    return out;
  }

  async fetchModels({ forceRefresh = false } = {}) {
    const cfg = this.getEffectiveConfig();
    const liveReady = this.isLiveReady();
    const now = Date.now();

    let planModelsPromise;
    const planCacheMatches =
      !forceRefresh &&
      this._planModelsCache.options &&
      (!this._planModelsCache.url || this._planModelsCache.url === cfg.url);
    const planAge = now - this._planModelsCache.at;
    if (!liveReady) {
      planModelsPromise = Promise.resolve(decoratePlanModels(DEMO_ACP_MODELS));
    } else if (planCacheMatches && planAge < PLAN_MODELS_CACHE_TTL_MS) {
      planModelsPromise = Promise.resolve(this._planModelsCache.options);
    } else if (planCacheMatches && planAge < METADATA_SWR_MAX_AGE_MS) {
      const gen = this._planModelsCacheGen;
      const expectedUrl = cfg.url;
      this.listPlanModels({ forceRefresh: false })
        .then((raw) => {
          if (this._planModelsCacheGen !== gen) return;
          const decorated = decoratePlanModels(raw);
          this._planModelsCache = { at: Date.now(), url: expectedUrl, options: decorated };
        })
        .catch(() => {});
      planModelsPromise = Promise.resolve(this._planModelsCache.options);
    } else {
      const gen = this._planModelsCacheGen;
      const expectedUrl = cfg.url;
      planModelsPromise = this.listPlanModels({ forceRefresh })
        .then((raw) => {
          const decorated = decoratePlanModels(raw);
          if (this._planModelsCacheGen === gen) {
            this._planModelsCache = { at: Date.now(), url: expectedUrl, options: decorated };
          }
          return decorated;
        })
        .catch(() => this._planModelsCache.options || []);
    }

    const gatewayModelsPromise = cfg.modelGatewayKey
      ? this.listGatewayModels({ forceRefresh }).catch(() => null)
      : Promise.resolve(null);

    const [baseList, gw] = await Promise.all([planModelsPromise, gatewayModelsPromise]);

    const resolvedGatewayModels = gw && Array.isArray(gw.models) ? gw.models : [];
    const mergedLegacy =
      gw && gw.synced && Array.isArray(gw.models)
        ? this._mergeGatewayModelsIntoCatalog(baseList, gw.models)
        : [...baseList];
    const result = this._mergeDynamicProviderModelsIntoCatalog(mergedLegacy);

    Object.defineProperty(result, 'gatewayModels', {
      value: resolvedGatewayModels,
      enumerable: false,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(result, 'gatewayInfo', {
      value: gw || null,
      enumerable: false,
      configurable: true,
      writable: true,
    });

    return result;
  }

  async resolveAcpModel({
    roleDefaultModel = '',
    overrideModel = '',
    dynamicModel = '',
    desiredEffort = '',
    disabledModelIds = null,
    models: preloadedModels = null,
  } = {}) {
    const models = Array.isArray(preloadedModels) ? preloadedModels : await this.fetchModels();
    const disabledSet =
      disabledModelIds instanceof Set
        ? disabledModelIds
        : Array.isArray(disabledModelIds)
          ? new Set(disabledModelIds.map((x) => String(x || '').trim()).filter(Boolean))
          : this._readDisabledModelSet();

    const hasAnyDshSchedulable = models.some((m) => m && m.available !== false && m.isDshSchedulable === true);
    const isUsableAcp = (candidate) =>
      Boolean(
        candidate &&
          !disabledSet.has(candidate) &&
          ACP_MODEL_ID_RE.test(candidate) &&
          models.some(
            (m) =>
              m.id === candidate &&
              m.available !== false &&
              (hasAnyDshSchedulable
                ? m.isDshSchedulable === true
                : m.isDshSchedulable === true || m.isAcp || isAcpModelEntry(m))
          )
      );

    const cleanOverride = String(overrideModel || '').trim();
    const matchedOverride = matchModelWithEffortSuffix(cleanOverride, desiredEffort, isUsableAcp);
    if (matchedOverride) {
      return matchedOverride;
    }
    const cleanDynamic = String(dynamicModel || '').trim();
    const matchedDynamic = matchModelWithEffortSuffix(cleanDynamic, desiredEffort, isUsableAcp);
    if (matchedDynamic) {
      return matchedDynamic;
    }
    const cleanRoleModel = String(roleDefaultModel || '').trim();
    const matchedRoleModel = matchModelWithEffortSuffix(cleanRoleModel, desiredEffort, isUsableAcp);
    if (matchedRoleModel) {
      return matchedRoleModel;
    }
    const cfg = this.getEffectiveConfig();
    const cleanDefault = String(cfg.defaultAcpModel || '').trim();
    const matchedDefault = matchModelWithEffortSuffix(cleanDefault, desiredEffort, isUsableAcp);
    if (matchedDefault) {
      return matchedDefault;
    }

    const preferredFamily =
      extractModelSubfamily(cleanOverride) ||
      extractModelSubfamily(cleanDynamic) ||
      extractModelSubfamily(cleanRoleModel) ||
      extractModelSubfamily(cleanDefault);

    const picked = pickPreferredAcpModel(models, { preferredFamily, disabledSet });
    if (picked) return picked;

    if (!disabledSet.has(DEFAULT_ACP_MODEL)) {
      return DEFAULT_ACP_MODEL;
    }
    const anyEnabled = decoratePlanModels(models).find((m) => m.available && !disabledSet.has(m.id));
    return anyEnabled ? anyEnabled.id : DEFAULT_ACP_MODEL;
  }

  async getTask(tid, opts = {}) {
    return this._request('GET', `/v1/tasks/${encodeURIComponent(sanitizeTaskId(tid))}`, opts);
  }

  async getTaskDashboard(tid, opts = {}) {
    return this._request('GET', `/v1/tasks/${encodeURIComponent(sanitizeTaskId(tid))}/dashboard`, opts);
  }

  async getTaskEvents(tid, after = 0, opts = {}) {
    const cursor = Math.max(0, Number.parseInt(String(after ?? 0), 10) || 0);
    return this._request(
      'GET',
      `/v1/tasks/${encodeURIComponent(sanitizeTaskId(tid))}/events?after=${cursor}`,
      opts
    );
  }

  async getTaskPlan(tid, opts = {}) {
    return this._request('GET', `/v1/tasks/${encodeURIComponent(sanitizeTaskId(tid))}/plan`, opts);
  }

  async decideTask(tid, { decision, digest, scope = 'once' }, opts = {}) {
    const cleanDecision = String(decision || '').trim().toLowerCase();
    if (cleanDecision !== 'approve' && cleanDecision !== 'deny') {
      throw createHttpError(400, 'decision 必须为 approve 或 deny');
    }
    const cleanScope = ['once', 'session', 'all'].includes(scope) ? scope : 'once';
    return this._request('POST', `/v1/tasks/${encodeURIComponent(sanitizeTaskId(tid))}/decision`, {
      body: {
        decision: cleanDecision,
        digest: String(digest || '').trim(),
        scope: cleanScope,
      },
      idempotencyKey: opts.idempotencyKey || makeIdempotencyKey('decide'),
      override: opts.override || null,
      timeoutMs: opts.timeoutMs,
    });
  }

  async sendFeedback(tid, note, opts = {}) {
    const cleanNote = String(note || '').trim();
    if (!cleanNote) {
      throw createHttpError(400, '反馈内容不能为空');
    }
    return this._request('POST', `/v1/tasks/${encodeURIComponent(sanitizeTaskId(tid))}/feedback`, {
      body: { note: cleanNote.slice(0, 4000) },
      idempotencyKey: opts.idempotencyKey || makeIdempotencyKey('fb'),
      override: opts.override || null,
      timeoutMs: opts.timeoutMs,
    });
  }

  async cancelTask(tid, opts = {}) {
    return this._request('POST', `/v1/tasks/${encodeURIComponent(sanitizeTaskId(tid))}/cancel`, {
      body: {},
      idempotencyKey: opts.idempotencyKey || makeIdempotencyKey('cancel'),
      override: opts.override || null,
      timeoutMs: opts.timeoutMs,
    });
  }

  // --- High-level Role Aggregation & Connectivity Probe ---

  async fetchRoles({ includeRemote = true, forceRefresh = false } = {}) {
    if (!includeRemote) {
      return this._fetchRolesUncached({ includeRemote: false, forceRefresh });
    }
    const cfg = this.getEffectiveConfig();
    const force = Boolean(forceRefresh);
    const forceKey = `${cfg.url}|remote|force`;
    const dedupKey = `${cfg.url}|remote|${force ? 'force' : 'normal'}`;
    const existing =
      this._inFlightRoles.get(dedupKey) ||
      (!force ? this._inFlightRoles.get(forceKey) : null);
    if (existing) {
      return existing;
    }
    const promise = this._fetchRolesUncached({ includeRemote: true, forceRefresh: force }).finally(() => {
      if (this._inFlightRoles.get(dedupKey) === promise) {
        this._inFlightRoles.delete(dedupKey);
      }
    });
    this._inFlightRoles.set(dedupKey, promise);
    return promise;
  }

  async _fetchRolesUncached({ includeRemote = true, forceRefresh = false } = {}) {
    const mergedMap = new Map();

    // 1. Seed all builtin DSH roles
    for (const role of BUILTIN_DSH_ROLES) {
      mergedMap.set(role.id, {
        ...role,
        keywords: [...role.keywords],
        thoughtLevel: 'auto',
        allowSelfEscalation: false,
        source: 'builtin',
      });
    }

    // 2. Overlay remote DSH profiles if live ready
    if (includeRemote && this.isLiveReady()) {
      try {
        const remote = await this.listProfiles({}, forceRefresh ? { forceRefresh: true } : {});
        const list = Array.isArray(remote) ? remote : Array.isArray(remote?.items) ? remote.items : [];
        for (const item of list) {
          if (!item || typeof item !== 'object' || !item.id || item.removed) continue;
          const existing = mergedMap.get(item.id);
          if (existing) {
            mergedMap.set(item.id, {
              ...existing,
              name: item.name || existing.name,
              desc: item.desc || existing.desc,
              definition: item.definition || existing.definition,
              avatar: item.avatar || existing.avatar,
              source: 'builtin+dsh',
            });
          } else {
            mergedMap.set(item.id, {
              id: String(item.id),
              name: String(item.name || item.id),
              title: 'DSH 自定义角色',
              desc: String(item.desc || ''),
              definition: String(item.definition || ''),
              avatar: String(item.avatar || 'custom'),
              color: '#64748b',
              builtin: false,
              isSteward: false,
              isReviewer: false,
              keywords: [],
              defaultModel: DEFAULT_ACP_MODEL,
              autoModel: true,
              allowSelfEscalation: false,
              thoughtLevel: 'auto',
              enabled: true,
              source: 'dsh',
            });
          }
        }
      } catch {
        // Fallback smoothly to builtin + local prefs if remote DSH is temporarily unreachable
      }
    }

    // 3. Overlay local SQLite agent_chat_role_prefs
    const prefsMap = this._readDbRolePrefsMap();
    for (const [roleId, pref] of prefsMap.entries()) {
      const existing = mergedMap.get(roleId);
      if (existing) {
        mergedMap.set(roleId, {
          ...existing,
          name: pref.name || existing.name,
          desc: pref.desc || existing.desc,
          definition: pref.definition || existing.definition,
          avatar: pref.avatar || existing.avatar,
          color: pref.color || existing.color,
          keywords:
            Array.isArray(pref.keywords) && pref.keywords.length > 0
              ? pref.keywords
              : existing.keywords,
          defaultModel: pref.defaultModel ? pref.defaultModel : existing.defaultModel,
          autoModel:
            pref.autoModel !== null && pref.autoModel !== undefined
              ? pref.autoModel
              : !pref.defaultModel || pref.defaultModel === existing.defaultModel,
          allowSelfEscalation: Boolean(pref.allowSelfEscalation),
          thoughtLevel: normalizeRoleThoughtLevel(pref.thoughtLevel ?? existing.thoughtLevel),
          enabled: pref.enabled,
        });
      } else {
        mergedMap.set(roleId, {
          id: roleId,
          name: pref.name || roleId,
          title: '自定义角色',
          desc: pref.desc || '',
          definition: pref.definition || '',
          avatar: pref.avatar || 'custom',
          color: pref.color || '#64748b',
          builtin: false,
          isSteward: false,
          isReviewer: false,
          keywords: Array.isArray(pref.keywords) ? pref.keywords : [],
          defaultModel: pref.defaultModel || DEFAULT_ACP_MODEL,
          autoModel:
            pref.autoModel !== null && pref.autoModel !== undefined
              ? pref.autoModel
              : !pref.defaultModel,
          allowSelfEscalation: Boolean(pref.allowSelfEscalation),
          thoughtLevel: normalizeRoleThoughtLevel(pref.thoughtLevel),
          enabled: pref.enabled,
          source: 'local',
        });
      }
    }

    const enabledSkills = this._readDbSkillsList();
    return Array.from(mergedMap.values()).map((r) => {
      const boundSkills = enabledSkills
        .filter((sk) => Array.isArray(sk.roleIds) && (sk.roleIds.includes('*') || sk.roleIds.includes(r.id)))
        .map((sk) => ({
          id: sk.id,
          name: sk.name,
          command: sk.command,
          category: sk.category,
          description: sk.description,
          instruction: sk.instruction,
          source: sk.source,
        }));
      return {
        ...r,
        tone: r.tone && ROLE_TONES.includes(r.tone) ? r.tone : deriveRoleTone(r.id, r.color),
        shortLabel: deriveRoleShortLabel(r),
        roleDesc: r.desc || '',
        defaultModel: r.defaultModel || DEFAULT_ACP_MODEL,
        model: r.defaultModel || DEFAULT_ACP_MODEL,
        autoModel: r.autoModel !== false,
        allowSelfEscalation: Boolean(r.allowSelfEscalation),
        skills: boundSkills,
      };
    });
  }

  async testConnection(override = {}) {
    const normalizedOverride =
      override && typeof override === 'object'
        ? { ...override, url: override.url || override.dshUrl }
        : {};
    const cfg = this.getEffectiveConfig(normalizedOverride);
    const start = Date.now();
    if (!cfg.url || !isValidHttpUrl(cfg.url, { allowEmpty: false })) {
      return {
        ok: false,
        reachable: false,
        connected: false,
        latencyMs: 0,
        url: cfg.url,
        error: 'DSH URL 格式无效，需要以 http:// 或 https:// 开头',
      };
    }
    try {
      assertSafeOutboundTargetUrl(cfg.url);
    } catch (ssrfErr) {
      return {
        ok: false,
        reachable: false,
        connected: false,
        latencyMs: 0,
        url: cfg.url,
        error: ssrfErr?.message || '目标地址属于受限元数据/不安全网段，已拒绝探测',
      };
    }
    if (!cfg.apiToken) {
      return {
        ok: false,
        reachable: false,
        connected: false,
        latencyMs: 0,
        url: cfg.url,
        mode: 'demo',
        error: '未配置 DSH API Token，当前将以 Demo 模式运行',
      };
    }

    try {
      const boot = await this.bootstrap(normalizedOverride);
      let planModels = null;
      try {
        planModels = await this.listPlanModels({ override: normalizedOverride });
      } catch {
        // Optional probe
      }
      return {
        ok: true,
        reachable: true,
        connected: true,
        latencyMs: Date.now() - start,
        url: cfg.url,
        tlsInsecure: cfg.tlsInsecure,
        pending: Number(boot?.pending || 0),
        tasksCount: Array.isArray(boot?.tasks) ? boot.tasks.length : 0,
        chatsCount: Array.isArray(boot?.chats) ? boot.chats.length : 0,
        planModels,
      };
    } catch (err) {
      return {
        ok: false,
        reachable: false,
        connected: false,
        latencyMs: Date.now() - start,
        url: cfg.url,
        tlsInsecure: cfg.tlsInsecure,
        statusCode: Number(err?.statusCode || 502),
        error: err?.message || '连接 DSH 失败',
      };
    }
  }
}
