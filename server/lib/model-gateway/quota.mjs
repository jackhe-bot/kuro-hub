/**
 * 5-Mode Adaptive Quota & Usage Metering Engine for Kuro Hub Model Gateway.
 *
 * Modes:
 *   1. local-metering       — Real SQLite `agent_chat_messages.usage_json` + `model_catalog` pricing + budget thresholds
 *   2. provider-balance-api — Built-in live fetchers (DeepSeek / OpenRouter / SiliconFlow / Moonshot)
 *   3. gateway-admin-api    — LiteLLM `/key/info` & New-API `/api/user/self`
 *   4. custom-http-quota    — User-defined HTTP endpoint + safe JSONPath extraction + Vault secretRef
 *   5. extension-hook       — Pluggable external/private quota providers via registerQuotaExtensionHook()
 *
 * Pure Node.js built-ins only. Never fabricates demo data on remote failures.
 */

import { getProviderPreset } from './presets.mjs';
import {
  buildRequestHeaders,
  rawGatewayHttpRequest,
  resolveProtocolEndpoint,
} from './protocols.mjs';
import {
  CODEX_QUOTA_BACKOFF_MS,
  CODEX_QUOTA_COOLDOWN_MS,
  CODEX_QUOTA_MIN_TTL_MS,
  fetchCodexWhamQuota,
  resetCodexQuotaGuardState,
} from './codex-oauth.mjs';

const QUOTA_CACHE_TTL_MS = 60_000;
const OFFICIAL_BALANCE_MIN_TTL_MS = CODEX_QUOTA_MIN_TTL_MS; // 15 min base TTL
const OFFICIAL_BALANCE_COOLDOWN_MS = CODEX_QUOTA_COOLDOWN_MS; // 60s min manual refresh cooldown
const OFFICIAL_BALANCE_BACKOFF_MS = CODEX_QUOTA_BACKOFF_MS; // 60 min circuit breaker on 429/403
const REMOTE_QUOTA_TIMEOUT_MS = 8_000;
const DANGEROUS_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NEWAPI_QUOTA_PER_USD = 500_000;
const MODEL_EFFORT_SUFFIX_RE = /-(?:minimal|low|medium|high|xhigh)$/i;

/**
 * Strip trailing reasoning-effort suffix (`-minimal`, `-low`, `-medium`, `-high`, `-xhigh`)
 * from a model ID so effort variants map to their canonical model and provider.
 */
export function stripModelEffortSuffix(rawModelId) {
  const raw = String(rawModelId || '').trim();
  if (!raw) return '';
  const stripped = raw.replace(MODEL_EFFORT_SUFFIX_RE, '').trim();
  return stripped || raw;
}

/** @type {Map<string, { id: string, name: string, category: string, description: string, fetch: Function }>} */
const quotaExtensionHooks = new Map();

/** @type {Map<string, { at: number, data: any }>} */
const quotaCache = new Map();

/**
 * Per-provider anti-risk-control cache & circuit-breaker state for official external balance APIs
 * (DeepSeek / OpenRouter / SiliconFlow / Moonshot). Separate from 60s top-level `quotaCache` so
 * normal cache invalidations and page loads NEVER hammer external balance endpoints.
 * @type {Map<string, { card: object|null, fetchedAtMs: number, expiresAtMs: number, lastAttemptAtMs: number, backoffUntilMs: number, backoffStatus: number, backoffReason: string }>}
 */
const officialBalanceGuardMap = new Map();

function roundUsd(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 10000) / 10000;
}

function roundPct(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return null;
  return Math.round(Math.max(0, Math.min(100, v)) * 100) / 100;
}

function parseJsonSafe(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function tableExists(sqliteDb, tableName) {
  if (!sqliteDb) return false;
  try {
    const row = sqliteDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(tableName);
    return Boolean(row?.name);
  } catch {
    return false;
  }
}

/**
 * Register a pluggable quota extension hook (e.g. local CLI quota or external subscription monitors).
 * Returns an unregister function.
 */
export function registerQuotaExtensionHook(hook) {
  if (!hook || typeof hook !== 'object') {
    throw new Error('Quota extension hook must be an object');
  }
  const id = String(hook.id || '').trim();
  if (!id || !/^[a-zA-Z0-9._:-]{1,64}$/.test(id)) {
    throw new Error('Quota extension hook requires a valid id');
  }
  if (typeof hook.fetch !== 'function') {
    throw new Error(`Quota extension hook "${id}" requires a fetch function`);
  }
  const normalized = {
    id,
    name: String(hook.name || id).trim(),
    category: String(hook.category || 'extension').trim(),
    description: String(hook.description || '').trim(),
    fetch: hook.fetch,
  };
  quotaExtensionHooks.set(id, normalized);
  invalidateQuotaCache();
  return () => {
    if (quotaExtensionHooks.get(id) === normalized) {
      quotaExtensionHooks.delete(id);
      invalidateQuotaCache();
    }
  };
}

export function unregisterQuotaExtensionHook(id) {
  const deleted = quotaExtensionHooks.delete(String(id || '').trim());
  if (deleted) invalidateQuotaCache();
  return deleted;
}

export function listQuotaExtensionHooks() {
  return [...quotaExtensionHooks.values()].map((h) => ({
    id: h.id,
    name: h.name,
    category: h.category,
    description: h.description,
  }));
}

export function invalidateQuotaCache() {
  quotaCache.clear();
}

/**
 * Reset anti-risk-control cache/backoff state for official external quota endpoints
 * (e.g. when provider credentials are replaced/deleted, or in deterministic unit tests).
 */
export function resetOfficialQuotaGuardState(providerId = '') {
  const key = String(providerId || '').trim();
  resetCodexQuotaGuardState(key);
  if (!key) {
    officialBalanceGuardMap.clear();
    return;
  }
  for (const mapKey of [...officialBalanceGuardMap.keys()]) {
    if (mapKey === key || mapKey.startsWith(`${key}::`)) {
      officialBalanceGuardMap.delete(mapKey);
    }
  }
}

function computeOfficialTtlMs(baseTtlMs, jitterMsOverride) {
  const base = Number.isFinite(Number(baseTtlMs)) && Number(baseTtlMs) >= 0
    ? Number(baseTtlMs)
    : OFFICIAL_BALANCE_MIN_TTL_MS;
  if (jitterMsOverride !== undefined && Number.isFinite(Number(jitterMsOverride))) {
    return Math.max(0, Math.round(base + Number(jitterMsOverride)));
  }
  const jitterRange = Math.round(base * 0.1);
  const offset = Math.round((Math.random() * 2 - 1) * jitterRange);
  return Math.max(1000, base + offset);
}

/**
 * Safe, zero-eval JSONPath value extractor supporting dotted paths & numeric array indexes
 * (e.g. `$.data.total_balance`, `balance_infos[0].total_balance`, `data.credits`).
 */
export function extractJsonPath(obj, pathExpr) {
  if (!obj || typeof obj !== 'object') return undefined;
  const raw = String(pathExpr || '').trim();
  if (!raw) return undefined;

  const cleaned = raw.replace(/^\$\.?/, '');
  if (!cleaned) return obj;

  const tokens = [];
  const re = /([^.[\]]+)|\[(\d+|'[^']*'|"[^"]*")\]/g;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    let tok = match[1] !== undefined ? match[1] : match[2];
    if (
      (tok.startsWith('"') && tok.endsWith('"')) ||
      (tok.startsWith("'") && tok.endsWith("'"))
    ) {
      tok = tok.slice(1, -1);
    }
    if (!tok || DANGEROUS_PATH_KEYS.has(tok)) return undefined;
    tokens.push(tok);
  }

  let cur = obj;
  for (const tok of tokens) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      const idx = Number.parseInt(tok, 10);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, tok)) return undefined;
      cur = cur[tok];
    }
  }
  return cur;
}

function emptyProviderSlice(providerId = '') {
  return {
    providerId,
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    estimatedCostUsd: 0,
    todayRequests: 0,
    todayTokens: 0,
    todayCostUsd: 0,
    monthRequests: 0,
    monthTokens: 0,
    monthCostUsd: 0,
  };
}

/**
 * Aggregate real local token metering & cost estimates from `agent_chat_messages.usage_json`
 * and `model_gateway_usage_logs` combined with `model_catalog` pricing and `model_providers`.
 */
export function aggregateLocalMetering(db, { days = 30, providerId = '' } = {}) {
  const sqliteDb = db?.db || db;
  const safeDays = Math.max(1, Math.min(365, Math.round(Number(days) || 30)));
  const filterProvider = String(providerId || '').trim();

  const emptyResult = {
    days: safeDays,
    totals: {
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      estimatedCostUsd: 0,
      todayRequests: 0,
      todayTokens: 0,
      todayCostUsd: 0,
    },
    byProvider: [],
    byModel: [],
    byRole: [],
    byDay: [],
    providerSliceMap: new Map(),
  };

  const hasChatMessages = tableExists(sqliteDb, 'agent_chat_messages');
  const hasGatewayLogs = tableExists(sqliteDb, 'model_gateway_usage_logs');
  if (!sqliteDb || (!hasChatMessages && !hasGatewayLogs)) {
    return emptyResult;
  }

  // Load known providers from model_providers for accurate attribution & vendor fallback
  const knownProviderIds = new Set();
  const enabledProviderIds = new Set();
  const providerRows = [];
  if (tableExists(sqliteDb, 'model_providers')) {
    try {
      const pRows = sqliteDb
        .prepare(
          `SELECT id, preset_id, protocol, enabled, sort_order
           FROM model_providers
           ORDER BY enabled DESC, sort_order ASC, id ASC`
        )
        .all();
      for (const p of pRows) {
        const pid = String(p.id || '').trim();
        if (!pid) continue;
        const enabled = p.enabled === undefined ? true : Boolean(p.enabled);
        knownProviderIds.add(pid);
        if (enabled) enabledProviderIds.add(pid);
        providerRows.push({
          id: pid,
          presetId: String(p.preset_id || '').trim().toLowerCase(),
          protocol: String(p.protocol || '').trim().toLowerCase(),
          enabled,
        });
      }
    } catch {
      try {
        const pRows = sqliteDb.prepare('SELECT id, preset_id, protocol FROM model_providers').all();
        for (const p of pRows) {
          const pid = String(p.id || '').trim();
          if (!pid) continue;
          knownProviderIds.add(pid);
          enabledProviderIds.add(pid);
          providerRows.push({
            id: pid,
            presetId: String(p.preset_id || '').trim().toLowerCase(),
            protocol: String(p.protocol || '').trim().toLowerCase(),
            enabled: true,
          });
        }
      } catch {
        // ignore provider lookup failure
      }
    }
  }

  const isPreferredCatalogCandidate = (existing, incoming) => {
    if (!existing) return true;
    const existingEnabled = enabledProviderIds.has(existing.providerId) ? 1 : 0;
    const incomingEnabled = enabledProviderIds.has(incoming.providerId) ? 1 : 0;
    if (incomingEnabled !== existingEnabled) return incomingEnabled > existingEnabled;
    const existingKnown = knownProviderIds.has(existing.providerId) ? 1 : 0;
    const incomingKnown = knownProviderIds.has(incoming.providerId) ? 1 : 0;
    if (incomingKnown !== existingKnown) return incomingKnown > existingKnown;
    const existingHasPrice = existing.inPrice > 0 || existing.outPrice > 0 ? 1 : 0;
    const incomingHasPrice = incoming.inPrice > 0 || incoming.outPrice > 0 ? 1 : 0;
    return incomingHasPrice > existingHasPrice;
  };

  // Load model_catalog pricing & model -> provider maps if available
  const exactPricing = new Map(); // `${providerId}::${modelId}` -> { inPrice, outPrice, providerId }
  const modelPricing = new Map(); // `${modelId}` -> { inPrice, outPrice, providerId }
  const strippedModelPricing = new Map(); // `${stripModelEffortSuffix(modelId)}` -> { inPrice, outPrice, providerId }
  const upstreamModelPricing = new Map(); // `${upstreamModelId}` -> { inPrice, outPrice, providerId }
  const strippedUpstreamModelPricing = new Map(); // `${stripModelEffortSuffix(upstreamModelId)}` -> { inPrice, outPrice, providerId }
  if (tableExists(sqliteDb, 'model_catalog')) {
    try {
      const catCols = sqliteDb.prepare('PRAGMA table_info(model_catalog)').all();
      const hasUpstreamCol = catCols.some((c) => c.name === 'upstream_model_id');
      const catRows = sqliteDb
        .prepare(
          hasUpstreamCol
            ? `SELECT provider_id, model_id, upstream_model_id, input_price_per_1m, output_price_per_1m
               FROM model_catalog`
            : `SELECT provider_id, model_id, input_price_per_1m, output_price_per_1m
               FROM model_catalog`
        )
        .all();
      for (const r of catRows) {
        const pid = String(r.provider_id || '').trim();
        const mid = String(r.model_id || '').trim();
        if (!mid) continue;
        const upstreamId = hasUpstreamCol ? String(r.upstream_model_id || '').trim() : '';
        const entry = {
          inPrice: Number(r.input_price_per_1m || 0) || 0,
          outPrice: Number(r.output_price_per_1m || 0) || 0,
          providerId: pid,
        };
        exactPricing.set(`${pid}::${mid}`, entry);
        const strippedMid = stripModelEffortSuffix(mid);
        if (strippedMid && !exactPricing.has(`${pid}::${strippedMid}`)) {
          exactPricing.set(`${pid}::${strippedMid}`, entry);
        }
        if (isPreferredCatalogCandidate(modelPricing.get(mid), entry)) {
          modelPricing.set(mid, entry);
        }
        if (strippedMid && isPreferredCatalogCandidate(strippedModelPricing.get(strippedMid), entry)) {
          strippedModelPricing.set(strippedMid, entry);
        }
        if (upstreamId) {
          if (!exactPricing.has(`${pid}::${upstreamId}`)) {
            exactPricing.set(`${pid}::${upstreamId}`, entry);
          }
          if (isPreferredCatalogCandidate(upstreamModelPricing.get(upstreamId), entry)) {
            upstreamModelPricing.set(upstreamId, entry);
          }
          const strippedUp = stripModelEffortSuffix(upstreamId);
          if (strippedUp && isPreferredCatalogCandidate(strippedUpstreamModelPricing.get(strippedUp), entry)) {
            strippedUpstreamModelPricing.set(strippedUp, entry);
          }
        }
      }
    } catch {
      // ignore catalog lookup failure
    }
  }

  const pickCatalogProviderId = (entry) => {
    const pid = String(entry?.providerId || '').trim();
    if (!pid) return '';
    if (knownProviderIds.size === 0 || knownProviderIds.has(pid)) return pid;
    return '';
  };

  const resolveVendorFallbackProviderId = (candidateModelId) => {
    const m = String(candidateModelId || '').trim();
    if (!m || providerRows.length === 0) return '';
    if (/^antigravity\//i.test(m)) {
      const match =
        providerRows.find((p) => p.presetId === 'cli-acp-bridge') ||
        providerRows.find((p) => /agy/i.test(p.id));
      return match?.id || '';
    }
    if (/^codex\//i.test(m) || /^(?:gpt-5\.6|gpt-6)/i.test(m)) {
      const match = providerRows.find(
        (p) => p.protocol === 'openai-codex-oauth' || p.presetId === 'openai-codex-oauth'
      );
      return match?.id || '';
    }
    if (/^openai-api\//i.test(m)) {
      const match = providerRows.find((p) => p.presetId === 'openai');
      return match?.id || '';
    }
    if (!/^opencode\//i.test(m) && /^deepseek/i.test(m)) {
      const match = providerRows.find((p) => p.presetId === 'deepseek');
      return match?.id || '';
    }
    return '';
  };

  const resolveProviderId = (explicitProviderId, rawModelId, canonicalModelId) => {
    const explicit = String(explicitProviderId || '').trim();
    if (explicit) {
      if (knownProviderIds.size === 0) return explicit;
      if (enabledProviderIds.has(explicit)) return explicit;
      if (knownProviderIds.has(explicit) && explicit !== 'prov_legacy_gateway') return explicit;
    }

    const fromCatalog =
      pickCatalogProviderId(modelPricing.get(rawModelId)) ||
      pickCatalogProviderId(modelPricing.get(canonicalModelId)) ||
      pickCatalogProviderId(strippedModelPricing.get(canonicalModelId)) ||
      pickCatalogProviderId(upstreamModelPricing.get(rawModelId)) ||
      pickCatalogProviderId(upstreamModelPricing.get(canonicalModelId)) ||
      pickCatalogProviderId(strippedUpstreamModelPricing.get(canonicalModelId));
    if (fromCatalog) return fromCatalog;

    const fromVendor =
      resolveVendorFallbackProviderId(canonicalModelId) ||
      resolveVendorFallbackProviderId(rawModelId);
    if (fromVendor) return fromVendor;

    if (explicit && knownProviderIds.has(explicit)) return explicit;
    return 'unattributed';
  };

  // Load role display names if available
  const roleNames = new Map();
  if (tableExists(sqliteDb, 'agent_chat_role_prefs')) {
    try {
      const roleRows = sqliteDb
        .prepare('SELECT role_id, name FROM agent_chat_role_prefs')
        .all();
      for (const r of roleRows) {
        if (r.role_id && r.name) roleNames.set(String(r.role_id), String(r.name));
      }
    } catch {
      // ignore
    }
  }

  const now = new Date();
  const cutoffIso = new Date(now.getTime() - safeDays * 86_400_000).toISOString();
  const todayPrefix = now.toISOString().slice(0, 10);
  const monthPrefix = now.toISOString().slice(0, 7);

  const totals = {
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    estimatedCostUsd: 0,
    todayRequests: 0,
    todayTokens: 0,
    todayCostUsd: 0,
  };
  const providerMap = new Map();
  const modelMap = new Map();
  const roleMap = new Map();
  const dayMap = new Map();

  const ingestRecord = ({
    rawModelId,
    explicitProviderId,
    promptTokens,
    completionTokens,
    totalTokens,
    cachedTokens,
    createdAt,
    roleId,
    roleName,
  }) => {
    const cleanRawModel = String(rawModelId || 'unknown').trim() || 'unknown';
    const canonicalModelId = stripModelEffortSuffix(cleanRawModel) || cleanRawModel;
    const rowProviderId = resolveProviderId(explicitProviderId, cleanRawModel, canonicalModelId);

    if (filterProvider && rowProviderId !== filterProvider) {
      return;
    }

    const priceEntry =
      exactPricing.get(`${rowProviderId}::${cleanRawModel}`) ||
      exactPricing.get(`${rowProviderId}::${canonicalModelId}`) ||
      modelPricing.get(cleanRawModel) ||
      modelPricing.get(canonicalModelId) ||
      strippedModelPricing.get(canonicalModelId) ||
      upstreamModelPricing.get(cleanRawModel) ||
      upstreamModelPricing.get(canonicalModelId) ||
      strippedUpstreamModelPricing.get(canonicalModelId) || { inPrice: 0, outPrice: 0 };
    const costUsd =
      (promptTokens / 1_000_000) * priceEntry.inPrice +
      (completionTokens / 1_000_000) * priceEntry.outPrice;

    const createdStr = String(createdAt || '');
    const dayKey = createdStr.slice(0, 10) || todayPrefix;
    const isToday = dayKey === todayPrefix;
    const isThisMonth = createdStr.slice(0, 7) === monthPrefix;

    totals.requests += 1;
    totals.promptTokens += promptTokens;
    totals.completionTokens += completionTokens;
    totals.totalTokens += totalTokens;
    totals.cachedTokens += cachedTokens;
    totals.estimatedCostUsd += costUsd;
    if (isToday) {
      totals.todayRequests += 1;
      totals.todayTokens += totalTokens;
      totals.todayCostUsd += costUsd;
    }

    // Provider bucket
    let pBucket = providerMap.get(rowProviderId);
    if (!pBucket) {
      pBucket = emptyProviderSlice(rowProviderId);
      providerMap.set(rowProviderId, pBucket);
    }
    pBucket.requests += 1;
    pBucket.promptTokens += promptTokens;
    pBucket.completionTokens += completionTokens;
    pBucket.totalTokens += totalTokens;
    pBucket.cachedTokens += cachedTokens;
    pBucket.estimatedCostUsd += costUsd;
    if (isToday) {
      pBucket.todayRequests += 1;
      pBucket.todayTokens += totalTokens;
      pBucket.todayCostUsd += costUsd;
    }
    if (isThisMonth) {
      pBucket.monthRequests += 1;
      pBucket.monthTokens += totalTokens;
      pBucket.monthCostUsd += costUsd;
    }

    // Model bucket (normalized under canonical model ID without effort suffix)
    const mKey = `${rowProviderId}::${canonicalModelId}`;
    let mBucket = modelMap.get(mKey);
    if (!mBucket) {
      mBucket = {
        providerId: rowProviderId,
        modelId: canonicalModelId,
        requests: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cachedTokens: 0,
        estimatedCostUsd: 0,
        _variants: new Set(),
      };
      modelMap.set(mKey, mBucket);
    }
    mBucket.requests += 1;
    mBucket.promptTokens += promptTokens;
    mBucket.completionTokens += completionTokens;
    mBucket.totalTokens += totalTokens;
    mBucket.cachedTokens += cachedTokens;
    mBucket.estimatedCostUsd += costUsd;
    mBucket._variants.add(cleanRawModel);

    // Role bucket
    const cleanRoleId = String(roleId || '').trim();
    if (cleanRoleId) {
      let rBucket = roleMap.get(cleanRoleId);
      if (!rBucket) {
        rBucket = {
          roleId: cleanRoleId,
          roleName: String(roleName || roleNames.get(cleanRoleId) || cleanRoleId).trim() || cleanRoleId,
          requests: 0,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          cachedTokens: 0,
          estimatedCostUsd: 0,
        };
        roleMap.set(cleanRoleId, rBucket);
      }
      rBucket.requests += 1;
      rBucket.promptTokens += promptTokens;
      rBucket.completionTokens += completionTokens;
      rBucket.totalTokens += totalTokens;
      rBucket.cachedTokens += cachedTokens;
      rBucket.estimatedCostUsd += costUsd;
    }

    // Day bucket
    let dBucket = dayMap.get(dayKey);
    if (!dBucket) {
      dBucket = {
        date: dayKey,
        requests: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cachedTokens: 0,
        estimatedCostUsd: 0,
      };
      dayMap.set(dayKey, dBucket);
    }
    dBucket.requests += 1;
    dBucket.promptTokens += promptTokens;
    dBucket.completionTokens += completionTokens;
    dBucket.totalTokens += totalTokens;
    dBucket.cachedTokens += cachedTokens;
    dBucket.estimatedCostUsd += costUsd;
  };

  if (hasChatMessages) {
    let rows = [];
    try {
      rows = sqliteDb
        .prepare(
          `SELECT role_id, sender_name, usage_json, meta_json, created_at
           FROM agent_chat_messages
           WHERE created_at >= ?
             AND usage_json IS NOT NULL
             AND usage_json != ''
             AND usage_json != 'null'`
        )
        .all(cutoffIso);
    } catch {
      rows = [];
    }

    for (const row of rows) {
      const usage = parseJsonSafe(row.usage_json, null);
      if (!usage || typeof usage !== 'object') continue;
      const meta = parseJsonSafe(row.meta_json, {}) || {};

      const promptTokens = Math.max(
        0,
        Number(
          usage.promptTokens ??
            usage.prompt_tokens ??
            usage.inputTokens ??
            usage.input_tokens ??
            0
        ) || 0
      );
      const completionTokens = Math.max(
        0,
        Number(
          usage.completionTokens ??
            usage.completion_tokens ??
            usage.outputTokens ??
            usage.output_tokens ??
            0
        ) || 0
      );
      const totalTokens = Math.max(
        promptTokens + completionTokens,
        Number(usage.totalTokens ?? usage.total_tokens ?? 0) || 0
      );
      const cachedTokens = Math.max(
        0,
        Number(usage.cachedTokens ?? usage.cached_tokens ?? 0) || 0
      );
      if (totalTokens === 0 && promptTokens === 0 && completionTokens === 0) continue;

      const rawModelId =
        String(
          usage.model ||
            meta.model ||
            meta.resolvedModel ||
            meta.modelUsed ||
            meta.acpModel ||
            'unknown'
        ).trim() || 'unknown';
      const explicitProviderId = String(
        usage.providerId || usage.provider_id || meta.providerId || ''
      ).trim();
      const roleId = String(row.role_id || 'default').trim() || 'default';
      const roleName = roleNames.get(roleId) || String(row.sender_name || roleId).trim() || roleId;

      ingestRecord({
        rawModelId,
        explicitProviderId,
        promptTokens,
        completionTokens,
        totalTokens,
        cachedTokens,
        createdAt: row.created_at,
        roleId,
        roleName,
      });
    }
  }

  if (hasGatewayLogs) {
    let gwRows = [];
    try {
      gwRows = sqliteDb
        .prepare(
          `SELECT provider_id, model_id, source, role_id,
                  prompt_tokens, completion_tokens, total_tokens, cached_tokens,
                  status, created_at
           FROM model_gateway_usage_logs
           WHERE created_at >= ?`
        )
        .all(cutoffIso);
    } catch {
      gwRows = [];
    }

    for (const row of gwRows) {
      const promptTokens = Math.max(0, Number(row.prompt_tokens || 0) || 0);
      const completionTokens = Math.max(0, Number(row.completion_tokens || 0) || 0);
      const totalTokens = Math.max(
        promptTokens + completionTokens,
        Number(row.total_tokens || 0) || 0
      );
      const cachedTokens = Math.max(0, Number(row.cached_tokens || 0) || 0);
      if (
        totalTokens === 0 &&
        promptTokens === 0 &&
        completionTokens === 0 &&
        String(row.status || '').toLowerCase() !== 'ok'
      ) {
        continue;
      }

      const rawRoleId = String(row.role_id || '').trim();
      const effectiveRoleId = rawRoleId || 'gateway_external';
      const effectiveRoleName = rawRoleId
        ? roleNames.get(rawRoleId) || rawRoleId
        : '外部网关调用';

      ingestRecord({
        rawModelId: String(row.model_id || 'unknown').trim() || 'unknown',
        explicitProviderId: String(row.provider_id || '').trim(),
        promptTokens,
        completionTokens,
        totalTokens,
        cachedTokens,
        createdAt: row.created_at,
        roleId: effectiveRoleId,
        roleName: effectiveRoleName,
      });
    }
  }

  totals.estimatedCostUsd = roundUsd(totals.estimatedCostUsd);
  totals.todayCostUsd = roundUsd(totals.todayCostUsd);

  const byProvider = [...providerMap.values()]
    .map((p) => ({
      ...p,
      estimatedCostUsd: roundUsd(p.estimatedCostUsd),
      todayCostUsd: roundUsd(p.todayCostUsd),
      monthCostUsd: roundUsd(p.monthCostUsd),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const finalizedSliceMap = new Map(byProvider.map((p) => [p.providerId, p]));

  const byModel = [...modelMap.values()]
    .map((m) => {
      const variants = [...m._variants].sort();
      const out = {
        providerId: m.providerId,
        modelId: m.modelId,
        requests: m.requests,
        promptTokens: m.promptTokens,
        completionTokens: m.completionTokens,
        totalTokens: m.totalTokens,
        cachedTokens: m.cachedTokens,
        estimatedCostUsd: roundUsd(m.estimatedCostUsd),
      };
      if (variants.length > 1 || (variants.length === 1 && variants[0] !== m.modelId)) {
        out.variants = variants;
      }
      return out;
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const byRole = [...roleMap.values()]
    .map((r) => ({ ...r, estimatedCostUsd: roundUsd(r.estimatedCostUsd) }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const byDay = [...dayMap.values()]
    .map((d) => ({ ...d, estimatedCostUsd: roundUsd(d.estimatedCostUsd) }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    days: safeDays,
    totals,
    byProvider,
    byModel,
    byRole,
    byDay,
    providerSliceMap: finalizedSliceMap,
  };
}

// ============================================================================
// Per-Provider 5-Mode Quota Fetchers
// ============================================================================

function computeBudgetStatus(localSlice, quotaConfig = {}) {
  const warnThreshold = Math.max(1, Math.min(100, Number(quotaConfig.warningThresholdPct) || 80));
  const monthlyBudget = Number(quotaConfig.monthlyBudgetUsd || 0);
  const dailyBudget = Number(quotaConfig.dailyBudgetUsd || 0);

  let percentUsed = null;
  let budgetLimitUsd = null;
  let budgetUsedUsd = localSlice.estimatedCostUsd;
  let budgetPeriod = 'window';

  if (Number.isFinite(dailyBudget) && dailyBudget > 0) {
    const dailyPct = (localSlice.todayCostUsd / dailyBudget) * 100;
    percentUsed = roundPct(dailyPct);
    budgetLimitUsd = roundUsd(dailyBudget);
    budgetUsedUsd = roundUsd(localSlice.todayCostUsd);
    budgetPeriod = 'daily';
  }
  if (Number.isFinite(monthlyBudget) && monthlyBudget > 0) {
    const monthlyPct = (localSlice.monthCostUsd / monthlyBudget) * 100;
    if (percentUsed === null || monthlyPct >= percentUsed) {
      percentUsed = roundPct(monthlyPct);
      budgetLimitUsd = roundUsd(monthlyBudget);
      budgetUsedUsd = roundUsd(localSlice.monthCostUsd);
      budgetPeriod = 'monthly';
    }
  }

  let status = 'healthy';
  if (percentUsed !== null) {
    if (percentUsed >= 100) status = 'exhausted';
    else if (percentUsed >= warnThreshold) status = 'warning';
  }

  return {
    status,
    percentUsed,
    budgetLimitUsd,
    budgetUsedUsd,
    budgetRemainingUsd: budgetLimitUsd !== null ? roundUsd(Math.max(0, budgetLimitUsd - budgetUsedUsd)) : null,
    budgetPeriod,
    warningThresholdPct: warnThreshold,
  };
}

function buildDegradedCard(provider, mode, adapterId, localSlice, errorMsg) {
  return {
    providerId: provider.id,
    providerName: provider.name,
    presetId: provider.presetId || 'custom',
    protocol: provider.protocol || 'openai-chat',
    mode,
    adapterId: adapterId || '',
    status: 'degraded',
    error: String(errorMsg || '无法获取远端额度'),
    percentUsed: null,
    remaining: null,
    used: null,
    total: null,
    unit: '',
    currency: '',
    resetAt: '',
    localUsage: localSlice,
    fetchedAt: new Date().toISOString(),
  };
}

async function fetchBuiltInBalanceAdapter(adapterId, provider, apiKey, localSlice, timeoutMs, opts = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    return buildDegradedCard(
      provider,
      'provider-balance-api',
      adapterId,
      localSlice,
      adapterId === 'codex-wham-quota' ? '未配置 Codex OAuth 凭据，无法查询官方额度' : '未配置 API Key，无法查询余额'
    );
  }

  // Codex official /backend-api/wham/usage (enforces 15m TTL, 60s cooldown, 60m 429/403 backoff internally)
  if (adapterId === 'codex-wham-quota') {
    const card = await fetchCodexWhamQuota(provider, key, {
      proxyUrl: provider.proxyUrl || provider.proxy_url || opts.proxyUrl || '',
      onRefreshed: opts.onRefreshed,
      usageUrl: opts.usageUrl || '',
      tokenUrl: opts.tokenUrl,
      timeoutMs,
      tlsInsecure: Boolean(provider.tlsInsecure ?? false),
      warningThresholdPct: provider.quotaConfig?.warningThresholdPct,
      forceRefresh: Boolean(opts.forceRefresh),
      bypassCooldown: Boolean(opts.bypassCooldown),
      nowMs: opts.nowMs,
      cacheTtlMs: opts.cacheTtlMs,
      jitterMs: opts.jitterMs,
      cooldownMs: opts.cooldownMs,
      backoffMs: opts.backoffMs,
    });
    return {
      ...card,
      localUsage: localSlice,
    };
  }

  // Anti-risk-control guard for all other official external balance APIs (DeepSeek / OpenRouter / SiliconFlow / Moonshot)
  const now = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const guardKey = `${provider.id || 'prov'}::${adapterId}`;
  const state = officialBalanceGuardMap.get(guardKey) || null;
  const forceRefresh = Boolean(opts.forceRefresh);
  const bypassCooldown = Boolean(opts.bypassCooldown);
  const effectiveCooldownMs = Number.isFinite(Number(opts.cooldownMs)) && Number(opts.cooldownMs) >= 0
    ? Number(opts.cooldownMs)
    : OFFICIAL_BALANCE_COOLDOWN_MS;
  const effectiveBackoffMs = Number.isFinite(Number(opts.backoffMs)) && Number(opts.backoffMs) > 0
    ? Number(opts.backoffMs)
    : OFFICIAL_BALANCE_BACKOFF_MS;

  // 1) Active 60-minute circuit-breaker backoff on HTTP 429/403
  if (state && !bypassCooldown && state.backoffUntilMs > now) {
    const retryAfterMin = Math.max(1, Math.ceil((state.backoffUntilMs - now) / 60_000));
    const backoffUntilIso = new Date(state.backoffUntilMs).toISOString();
    const note = `官方余额接口触发防风控退避 (${state.backoffReason || 'HTTP 429/403'})，将在 ${retryAfterMin} 分钟后自动恢复，当前展示缓存数据`;
    if (state.card) {
      return {
        ...state.card,
        localUsage: localSlice,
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
      ...buildDegradedCard(provider, 'provider-balance-api', adapterId, localSlice, note),
      stale: true,
      backoffActive: true,
      backoffUntil: backoffUntilIso,
      antiRiskNote: note,
    };
  }

  // 2) Normal 15-minute TTL cache hit
  if (state?.card && !forceRefresh && !bypassCooldown && now < state.expiresAtMs) {
    return {
      ...state.card,
      localUsage: localSlice,
      cached: true,
      stale: false,
      backoffActive: false,
      cacheExpiresAt: new Date(state.expiresAtMs).toISOString(),
    };
  }

  // 3) 60-second manual refresh cooldown
  if (
    state?.card &&
    forceRefresh &&
    !bypassCooldown &&
    effectiveCooldownMs > 0 &&
    now - state.lastAttemptAtMs < effectiveCooldownMs
  ) {
    const remainingSec = Math.max(1, Math.ceil((effectiveCooldownMs - (now - state.lastAttemptAtMs)) / 1000));
    const note = `防风控冷却中（${remainingSec}s 后可再次手动刷新），当前返回缓存余额`;
    return {
      ...state.card,
      localUsage: localSlice,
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

  const tlsInsecure = Boolean(provider.tlsInsecure ?? false);
  const proxyUrl = String(provider.proxyUrl || provider.proxy_url || opts.proxyUrl || '').trim();
  const authHeaders = {
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
  };

  const handleRateLimitBackoff = (statusCode) => {
    const backoffUntilMs = now + effectiveBackoffMs;
    const backoffUntilIso = new Date(backoffUntilMs).toISOString();
    const reason = `HTTP ${statusCode} ${statusCode === 429 ? 'Too Many Requests' : 'Forbidden / WAF'}`;
    const note = `官方余额接口触发防风控退避 (${reason})，已自动暂停查询 60 分钟并保留上次缓存数据`;
    officialBalanceGuardMap.set(guardKey, {
      card: state?.card || null,
      fetchedAtMs: state?.fetchedAtMs || 0,
      expiresAtMs: state?.expiresAtMs || 0,
      lastAttemptAtMs: now,
      backoffUntilMs,
      backoffStatus: statusCode,
      backoffReason: reason,
    });
    if (state?.card) {
      return {
        ...state.card,
        localUsage: localSlice,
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
      ...buildDegradedCard(provider, 'provider-balance-api', adapterId, localSlice, note),
      stale: true,
      backoffActive: true,
      backoffUntil: backoffUntilIso,
      antiRiskNote: note,
    };
  };

  const cacheSuccessCard = (card) => {
    const effectiveTtlMs =
      opts.cacheTtlMs !== undefined
        ? computeOfficialTtlMs(opts.cacheTtlMs, opts.jitterMs !== undefined ? opts.jitterMs : 0)
        : computeOfficialTtlMs(OFFICIAL_BALANCE_MIN_TTL_MS, opts.jitterMs);
    const expiresAtMs = now + effectiveTtlMs;
    const enriched = {
      ...card,
      cached: false,
      stale: false,
      backoffActive: false,
      cacheExpiresAt: new Date(expiresAtMs).toISOString(),
      fetchedAt: new Date(now).toISOString(),
    };
    officialBalanceGuardMap.set(guardKey, {
      card: enriched,
      fetchedAtMs: now,
      expiresAtMs,
      lastAttemptAtMs: now,
      backoffUntilMs: 0,
      backoffStatus: 0,
      backoffReason: '',
    });
    return enriched;
  };

  if (adapterId === 'deepseek-balance') {
    const res = await rawGatewayHttpRequest('GET', opts.balanceUrl || 'https://api.deepseek.com/user/balance', {
      headers: authHeaders,
      proxyUrl,
      tlsInsecure,
      timeoutMs,
    });
    if (res.statusCode === 429 || res.statusCode === 403) {
      return handleRateLimitBackoff(res.statusCode);
    }
    if (res.statusCode < 200 || res.statusCode >= 300 || !res.json) {
      return buildDegradedCard(
        provider,
        'provider-balance-api',
        adapterId,
        localSlice,
        `DeepSeek 余额查询失败 (HTTP ${res.statusCode})`
      );
    }
    const infos = Array.isArray(res.json.balance_infos) ? res.json.balance_infos : [];
    const primary = infos.find((b) => String(b.currency).toUpperCase() === 'CNY') || infos[0] || {};
    const totalBal = Number(primary.total_balance ?? 0);
    const isAvailable = res.json.is_available !== false && totalBal > 0;
    const currency = String(primary.currency || 'CNY').toUpperCase();
    return cacheSuccessCard({
      providerId: provider.id,
      providerName: provider.name,
      presetId: provider.presetId || 'deepseek',
      protocol: provider.protocol,
      mode: 'provider-balance-api',
      adapterId,
      status: !isAvailable ? 'exhausted' : totalBal < 5 ? 'warning' : 'healthy',
      error: '',
      percentUsed: null,
      remaining: roundUsd(totalBal),
      used: roundUsd(localSlice.estimatedCostUsd),
      total: null,
      unit: currency,
      currency,
      resetAt: '',
      details: {
        isAvailable: Boolean(res.json.is_available),
        grantedBalance: Number(primary.granted_balance ?? 0),
        toppedUpBalance: Number(primary.topped_up_balance ?? 0),
        balanceInfos: infos,
      },
      localUsage: localSlice,
      fetchedAt: new Date(now).toISOString(),
    });
  }

  if (adapterId === 'openrouter-credits') {
    const res = await rawGatewayHttpRequest('GET', opts.balanceUrl || 'https://openrouter.ai/api/v1/credits', {
      headers: authHeaders,
      proxyUrl,
      tlsInsecure,
      timeoutMs,
    });
    if (res.statusCode === 429 || res.statusCode === 403) {
      return handleRateLimitBackoff(res.statusCode);
    }
    if (res.statusCode < 200 || res.statusCode >= 300 || !res.json?.data) {
      return buildDegradedCard(
        provider,
        'provider-balance-api',
        adapterId,
        localSlice,
        `OpenRouter Credits 查询失败 (HTTP ${res.statusCode})`
      );
    }
    const totalCredits = Number(res.json.data.total_credits ?? 0);
    const totalUsage = Number(res.json.data.total_usage ?? 0);
    const remaining = Math.max(0, totalCredits - totalUsage);
    const pct = totalCredits > 0 ? roundPct((totalUsage / totalCredits) * 100) : null;
    const status =
      totalCredits > 0 && remaining <= 0
        ? 'exhausted'
        : pct !== null && pct >= 85
          ? 'warning'
          : 'healthy';
    return cacheSuccessCard({
      providerId: provider.id,
      providerName: provider.name,
      presetId: provider.presetId || 'openrouter',
      protocol: provider.protocol,
      mode: 'provider-balance-api',
      adapterId,
      status,
      error: '',
      percentUsed: pct,
      remaining: roundUsd(remaining),
      used: roundUsd(totalUsage),
      total: roundUsd(totalCredits),
      unit: 'USD',
      currency: 'USD',
      resetAt: '',
      localUsage: localSlice,
      fetchedAt: new Date(now).toISOString(),
    });
  }

  if (adapterId === 'siliconflow-info') {
    const res = await rawGatewayHttpRequest('GET', opts.balanceUrl || 'https://api.siliconflow.cn/v1/user/info', {
      headers: authHeaders,
      proxyUrl,
      tlsInsecure,
      timeoutMs,
    });
    if (res.statusCode === 429 || res.statusCode === 403) {
      return handleRateLimitBackoff(res.statusCode);
    }
    if (res.statusCode < 200 || res.statusCode >= 300 || !res.json?.data) {
      return buildDegradedCard(
        provider,
        'provider-balance-api',
        adapterId,
        localSlice,
        `SiliconFlow 账户余额查询失败 (HTTP ${res.statusCode})`
      );
    }
    const d = res.json.data;
    const totalBal = Number(d.totalBalance ?? d.balance ?? 0);
    return cacheSuccessCard({
      providerId: provider.id,
      providerName: provider.name,
      presetId: provider.presetId || 'siliconflow',
      protocol: provider.protocol,
      mode: 'provider-balance-api',
      adapterId,
      status: totalBal <= 0 ? 'exhausted' : totalBal < 5 ? 'warning' : 'healthy',
      error: '',
      percentUsed: null,
      remaining: roundUsd(totalBal),
      used: roundUsd(localSlice.estimatedCostUsd),
      total: null,
      unit: 'CNY',
      currency: 'CNY',
      resetAt: '',
      details: {
        balance: Number(d.balance ?? 0),
        chargeBalance: Number(d.chargeBalance ?? 0),
        status: d.status || '',
      },
      localUsage: localSlice,
      fetchedAt: new Date(now).toISOString(),
    });
  }

  if (adapterId === 'moonshot-balance') {
    const res = await rawGatewayHttpRequest('GET', opts.balanceUrl || 'https://api.moonshot.cn/v1/users/me/balance', {
      headers: authHeaders,
      proxyUrl,
      tlsInsecure,
      timeoutMs,
    });
    if (res.statusCode === 429 || res.statusCode === 403) {
      return handleRateLimitBackoff(res.statusCode);
    }
    if (res.statusCode < 200 || res.statusCode >= 300 || !res.json?.data) {
      return buildDegradedCard(
        provider,
        'provider-balance-api',
        adapterId,
        localSlice,
        `Moonshot 余额查询失败 (HTTP ${res.statusCode})`
      );
    }
    const d = res.json.data;
    const avail = Number(d.available_balance ?? 0);
    return cacheSuccessCard({
      providerId: provider.id,
      providerName: provider.name,
      presetId: provider.presetId || 'moonshot',
      protocol: provider.protocol,
      mode: 'provider-balance-api',
      adapterId,
      status: avail <= 0 ? 'exhausted' : avail < 5 ? 'warning' : 'healthy',
      error: '',
      percentUsed: null,
      remaining: roundUsd(avail),
      used: roundUsd(localSlice.estimatedCostUsd),
      total: null,
      unit: 'CNY',
      currency: 'CNY',
      resetAt: '',
      details: {
        voucherBalance: Number(d.voucher_balance ?? 0),
        cashBalance: Number(d.cash_balance ?? 0),
      },
      localUsage: localSlice,
      fetchedAt: new Date(now).toISOString(),
    });
  }

  return buildDegradedCard(
    provider,
    'provider-balance-api',
    adapterId,
    localSlice,
    `未知的内置余额适配器: ${adapterId}`
  );
}

async function fetchGatewayAdminQuota(adapterId, provider, apiKey, localSlice, timeoutMs) {
  const key = String(apiKey || '').trim();
  if (!key) {
    return buildDegradedCard(provider, 'gateway-admin-api', adapterId, localSlice, '未配置网关 API Key');
  }
  const tlsInsecure = Boolean(provider.tlsInsecure ?? false);
  const effectiveAdapter =
    adapterId ||
    (provider.adminExtension === 'newapi-admin' ? 'newapi-self' : 'litellm-key-info');

  if (effectiveAdapter === 'litellm-key-info') {
    const endpoint = resolveProtocolEndpoint(provider.baseUrl, provider.protocol, 'litellm_key_info');
    const headers = buildRequestHeaders(
      { ...provider, adminExtension: 'litellm-admin' },
      key
    );
    const res = await rawGatewayHttpRequest('GET', endpoint, {
      headers,
      tlsInsecure,
      timeoutMs,
    });
    let info = null;
    let resolvedSource = '/key/info';
    if (res.statusCode >= 200 && res.statusCode < 300 && res.json) {
      info = res.json.info && typeof res.json.info === 'object' ? res.json.info : res.json;
    } else if (res.statusCode === 404 || res.statusCode === 400) {
      // LiteLLM Proxy master_key is not stored as a virtual key in DB, so /key/info returns 404;
      // fall back cleanly to /user/info which returns proxy_admin spend & budget telemetry.
      const userEndpoint = resolveProtocolEndpoint(provider.baseUrl, provider.protocol, 'litellm_user_info');
      const userRes = await rawGatewayHttpRequest('GET', userEndpoint, {
        headers,
        tlsInsecure,
        timeoutMs,
      });
      if (userRes.statusCode >= 200 && userRes.statusCode < 300 && userRes.json) {
        info =
          userRes.json.user_info && typeof userRes.json.user_info === 'object'
            ? userRes.json.user_info
            : userRes.json;
        resolvedSource = '/user/info';
      }
    }
    if (!info) {
      return buildDegradedCard(
        provider,
        'gateway-admin-api',
        effectiveAdapter,
        localSlice,
        `LiteLLM /key/info 查询失败 (HTTP ${res.statusCode})`
      );
    }

    // Best-effort remote spend/token enrichment when local metering has no records yet
    let enrichedLocal = localSlice;
    if (Number(localSlice?.requests || 0) === 0 && Number(localSlice?.totalTokens || 0) === 0) {
      try {
        const logsEndpoint = resolveProtocolEndpoint(provider.baseUrl, provider.protocol, 'litellm_spend_logs');
        const logsRes = await rawGatewayHttpRequest('GET', logsEndpoint, {
          headers,
          tlsInsecure,
          timeoutMs: Math.min(4000, timeoutMs),
        });
        if (logsRes.statusCode >= 200 && logsRes.statusCode < 300 && Array.isArray(logsRes.json)) {
          const todayPrefix = new Date().toISOString().slice(0, 10);
          let totalRequests = 0;
          let totalTokens = 0;
          let todayTokens = 0;
          let totalSpend = 0;
          for (const row of logsRes.json) {
            if (!row || typeof row !== 'object') continue;
            totalRequests += 1;
            const tok = Number(row.total_tokens ?? (Number(row.prompt_tokens || 0) + Number(row.completion_tokens || 0))) || 0;
            totalTokens += tok;
            totalSpend += Number(row.spend || 0) || 0;
            const tsStr = String(row.startTime || row.start_time || row.endTime || '');
            if (tsStr.startsWith(todayPrefix)) {
              todayTokens += tok;
            }
          }
          if (totalRequests > 0) {
            enrichedLocal = {
              ...localSlice,
              requests: totalRequests,
              totalTokens,
              todayTokens,
              estimatedCostUsd: roundUsd(totalSpend || Number(info.spend ?? 0)),
              source: 'litellm-spend-logs',
            };
          }
        }
      } catch {
        // best-effort enrichment only
      }
    }

    const spend = Number(info.spend ?? 0);
    const maxBudget = info.max_budget !== null && info.max_budget !== undefined ? Number(info.max_budget) : null;
    const remaining = maxBudget !== null && Number.isFinite(maxBudget) ? Math.max(0, maxBudget - spend) : null;
    const pct = maxBudget && maxBudget > 0 ? roundPct((spend / maxBudget) * 100) : null;
    const status =
      pct !== null && pct >= 100
        ? 'exhausted'
        : pct !== null && pct >= 80
          ? 'warning'
          : 'healthy';
    return {
      providerId: provider.id,
      providerName: provider.name,
      presetId: provider.presetId || 'litellm',
      protocol: provider.protocol,
      mode: 'gateway-admin-api',
      adapterId: effectiveAdapter,
      status,
      error: '',
      percentUsed: pct,
      remaining: remaining !== null ? roundUsd(remaining) : null,
      used: roundUsd(spend),
      total: maxBudget !== null ? roundUsd(maxBudget) : null,
      unit: 'USD',
      currency: 'USD',
      resetAt: String(info.budget_reset_at || ''),
      details: {
        rpmLimit: info.rpm_limit ?? null,
        tpmLimit: info.tpm_limit ?? null,
        keyAlias: info.key_alias || info.user_alias || info.user_role || '',
        sourceEndpoint: resolvedSource,
      },
      localUsage: enrichedLocal,
      fetchedAt: new Date().toISOString(),
    };
  }

  if (effectiveAdapter === 'newapi-self') {
    const endpoint = resolveProtocolEndpoint(provider.baseUrl, provider.protocol, 'newapi_self');
    const extra = {};
    if (provider.quotaConfig?.userId) {
      extra['New-Api-User'] = String(provider.quotaConfig.userId);
    }
    const headers = buildRequestHeaders(provider, key, extra);
    const res = await rawGatewayHttpRequest('GET', endpoint, {
      headers,
      tlsInsecure,
      timeoutMs,
    });
    if (res.statusCode < 200 || res.statusCode >= 300 || !res.json?.data) {
      return buildDegradedCard(
        provider,
        'gateway-admin-api',
        effectiveAdapter,
        localSlice,
        `New-API /api/user/self 查询失败 (HTTP ${res.statusCode})`
      );
    }
    const d = res.json.data;
    const rawQuota = Number(d.quota ?? 0);
    const rawUsed = Number(d.used_quota ?? 0);
    const remUsd = rawQuota / NEWAPI_QUOTA_PER_USD;
    const usedUsd = rawUsed / NEWAPI_QUOTA_PER_USD;
    const totalUsd = remUsd + usedUsd;
    const pct = totalUsd > 0 ? roundPct((usedUsd / totalUsd) * 100) : null;
    const status =
      rawQuota <= 0
        ? 'exhausted'
        : pct !== null && pct >= 85
          ? 'warning'
          : 'healthy';
    return {
      providerId: provider.id,
      providerName: provider.name,
      presetId: provider.presetId || 'newapi',
      protocol: provider.protocol,
      mode: 'gateway-admin-api',
      adapterId: effectiveAdapter,
      status,
      error: '',
      percentUsed: pct,
      remaining: roundUsd(remUsd),
      used: roundUsd(usedUsd),
      total: roundUsd(totalUsd),
      unit: 'USD',
      currency: 'USD',
      resetAt: '',
      details: {
        rawQuota,
        rawUsedQuota: rawUsed,
        username: d.username || '',
      },
      localUsage: localSlice,
      fetchedAt: new Date().toISOString(),
    };
  }

  return buildDegradedCard(
    provider,
    'gateway-admin-api',
    effectiveAdapter,
    localSlice,
    `未知的网关管理额度适配器: ${effectiveAdapter}`
  );
}

async function fetchCustomHttpQuota(provider, apiKey, localSlice, opts, timeoutMs) {
  const qc = provider.quotaConfig || {};
  const customUrl = String(qc.customUrl || qc.url || '').trim();
  if (!customUrl) {
    return buildDegradedCard(provider, 'custom-http-quota', 'custom', localSlice, '未配置自定义额度查询 URL');
  }

  let resolvedSecret = '';
  if (qc.secretRef && typeof opts.resolveSecret === 'function') {
    resolvedSecret = String((await opts.resolveSecret(qc.secretRef)) || '').trim();
  } else if (apiKey) {
    resolvedSecret = String(apiKey).trim();
  }

  const headers = {
    Accept: 'application/json',
    ...(qc.headers && typeof qc.headers === 'object' ? qc.headers : {}),
  };
  if (resolvedSecret && !headers.Authorization && !headers.authorization) {
    const authHeaderName = String(qc.authHeaderName || 'Authorization').trim() || 'Authorization';
    const authPrefix = qc.authPrefix !== undefined ? String(qc.authPrefix) : 'Bearer ';
    headers[authHeaderName] = `${authPrefix}${resolvedSecret}`;
  }

  const res = await rawGatewayHttpRequest(String(qc.method || 'GET').toUpperCase(), customUrl, {
    headers,
    tlsInsecure: Boolean(qc.tlsInsecure ?? provider.tlsInsecure ?? false),
    timeoutMs,
  });

  if (res.statusCode < 200 || res.statusCode >= 300 || !res.json) {
    return buildDegradedCard(
      provider,
      'custom-http-quota',
      'custom',
      localSlice,
      `自定义额度接口返回 HTTP ${res.statusCode}`
    );
  }

  const rawUsed = qc.usedPath ? extractJsonPath(res.json, qc.usedPath) : undefined;
  const rawTotal = qc.totalPath ? extractJsonPath(res.json, qc.totalPath) : undefined;
  const rawRemaining = qc.remainingPath ? extractJsonPath(res.json, qc.remainingPath) : undefined;
  const rawResetAt = qc.resetAtPath ? extractJsonPath(res.json, qc.resetAtPath) : undefined;

  const used = rawUsed !== undefined && Number.isFinite(Number(rawUsed)) ? Number(rawUsed) : null;
  const total = rawTotal !== undefined && Number.isFinite(Number(rawTotal)) ? Number(rawTotal) : null;
  let remaining =
    rawRemaining !== undefined && Number.isFinite(Number(rawRemaining)) ? Number(rawRemaining) : null;
  if (remaining === null && total !== null && used !== null) {
    remaining = Math.max(0, total - used);
  }

  let percentUsed = null;
  if (total !== null && total > 0) {
    if (used !== null) percentUsed = roundPct((used / total) * 100);
    else if (remaining !== null) percentUsed = roundPct(((total - remaining) / total) * 100);
  }

  const warnPct = Math.max(1, Math.min(100, Number(qc.warningThresholdPct) || 80));
  let status = 'healthy';
  if ((remaining !== null && remaining <= 0) || (percentUsed !== null && percentUsed >= 100)) {
    status = 'exhausted';
  } else if (percentUsed !== null && percentUsed >= warnPct) {
    status = 'warning';
  }

  const unit = String(qc.unit || 'USD').trim();
  return {
    providerId: provider.id,
    providerName: provider.name,
    presetId: provider.presetId || 'custom',
    protocol: provider.protocol,
    mode: 'custom-http-quota',
    adapterId: 'custom-http-quota',
    status,
    error: '',
    percentUsed,
    remaining: remaining !== null ? roundUsd(remaining) : null,
    used: used !== null ? roundUsd(used) : null,
    total: total !== null ? roundUsd(total) : null,
    unit,
    currency: unit,
    resetAt: rawResetAt ? String(rawResetAt) : '',
    localUsage: localSlice,
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Fetch quota status for a single provider across the 5 adaptive quota modes.
 */
export async function fetchProviderQuota(provider, apiKey = '', localMeteringSlice = null, opts = {}) {
  const localSlice = localMeteringSlice || emptyProviderSlice(provider?.id || '');
  const preset = getProviderPreset(provider?.presetId);
  const qc = provider?.quotaConfig && typeof provider.quotaConfig === 'object' ? provider.quotaConfig : {};
  const mode = String(qc.mode || preset?.defaultQuotaMode || 'local-metering').trim().toLowerCase();
  const adapterId = String(qc.adapterId || preset?.defaultQuotaAdapterId || '').trim();
  const timeoutMs = Number(opts.timeoutMs) || REMOTE_QUOTA_TIMEOUT_MS;

  try {
    if (mode === 'provider-balance-api') {
      return await fetchBuiltInBalanceAdapter(adapterId, provider, apiKey, localSlice, timeoutMs, opts);
    }

    if (mode === 'gateway-admin-api') {
      return await fetchGatewayAdminQuota(adapterId, provider, apiKey, localSlice, timeoutMs);
    }

    if (mode === 'custom-http-quota') {
      return await fetchCustomHttpQuota(provider, apiKey, localSlice, opts, timeoutMs);
    }

    if (mode === 'extension-hook') {
      const hookId = String(qc.extensionHookId || adapterId || '').trim();
      const hook = quotaExtensionHooks.get(hookId);
      if (!hook) {
        return buildDegradedCard(
          provider,
          'extension-hook',
          hookId,
          localSlice,
          `扩展额度 Hook "${hookId || '(未指定)'}" 未注册`
        );
      }
      const extResult = await hook.fetch({ provider, apiKey, localUsage: localSlice, opts });
      return {
        providerId: provider.id,
        providerName: provider.name,
        presetId: provider.presetId || 'custom',
        protocol: provider.protocol,
        mode: 'extension-hook',
        adapterId: hook.id,
        status: extResult?.status || 'healthy',
        error: extResult?.error || '',
        percentUsed: extResult?.percentUsed ?? null,
        remaining: extResult?.remaining ?? null,
        used: extResult?.used ?? null,
        total: extResult?.total ?? null,
        unit: extResult?.unit || '',
        currency: extResult?.currency || extResult?.unit || '',
        resetAt: extResult?.resetAt || '',
        details: extResult?.details || undefined,
        localUsage: localSlice,
        fetchedAt: new Date().toISOString(),
      };
    }

    // Default Mode 1: local-metering
    const budget = computeBudgetStatus(localSlice, qc);
    return {
      providerId: provider.id,
      providerName: provider.name,
      presetId: provider.presetId || 'custom',
      protocol: provider.protocol,
      mode: 'local-metering',
      adapterId: 'local-metering',
      status: budget.status,
      error: '',
      percentUsed: budget.percentUsed,
      remaining: budget.budgetRemainingUsd,
      used: budget.budgetUsedUsd,
      total: budget.budgetLimitUsd,
      unit: 'USD',
      currency: 'USD',
      resetAt: '',
      budgetPeriod: budget.budgetPeriod,
      localUsage: localSlice,
      fetchedAt: new Date().toISOString(),
    };
  } catch (err) {
    return buildDegradedCard(
      provider,
      mode,
      adapterId,
      localSlice,
      err?.message || '额度查询异常'
    );
  }
}

/**
 * Collect live quota & metering dashboard across all providers + registered extension hooks.
 * Includes a 60s in-memory cache (bypassed via `forceRefresh: true`).
 */
export async function collectAllProviderQuotas({
  db,
  registry,
  vault = null,
  days = 30,
  forceRefresh = false,
} = {}) {
  const safeDays = Math.max(1, Math.min(365, Math.round(Number(days) || 30)));
  const cacheKey = String(safeDays);
  const now = Date.now();

  if (!forceRefresh) {
    const cachedEntry = quotaCache.get(cacheKey);
    if (cachedEntry && now - cachedEntry.at < QUOTA_CACHE_TTL_MS) {
      return { ...cachedEntry.data, cached: true };
    }
  }

  const metering = aggregateLocalMetering(db, { days: safeDays });
  const allProviders = registry?.listProviders?.({ includeDisabled: true, includeModels: false }) || [];
  const enabledProviders = allProviders.filter((p) => p.enabled);

  const resolveSecret = async (ref) => {
    if (!ref) return '';
    if (typeof registry?.resolveSecretValue === 'function') {
      return registry.resolveSecretValue(ref);
    }
    if (typeof vault?.resolveSecretRef === 'function') {
      const res = vault.resolveSecretRef(ref);
      return typeof res === 'string' ? res : res?.value || '';
    }
    if (String(ref).startsWith('vault://') && typeof vault?.revealSecret === 'function') {
      try {
        return vault.revealSecret(ref, { actorRole: 'system', note: 'quota lookup' })?.value || '';
      } catch {
        return '';
      }
    }
    return '';
  };

  const providerCards = await Promise.all(
    enabledProviders.map(async (provider) => {
      const apiKey = provider.apiKeyRef ? await resolveSecret(provider.apiKeyRef) : '';
      const slice = metering.providerSliceMap.get(provider.id) || emptyProviderSlice(provider.id);
      const onRefreshed =
        provider.protocol === 'openai-codex-oauth' &&
        typeof registry?.updateProviderOAuthBundle === 'function'
          ? (refreshedJson) =>
              registry.updateProviderOAuthBundle(provider.id, refreshedJson, {
                invalidateQuota: false,
                resetGuard: false,
              })
          : undefined;
      return fetchProviderQuota(provider, apiKey, slice, {
        resolveSecret,
        onRefreshed,
        forceRefresh,
      });
    })
  );

  // Run all registered extension hooks as standalone cards as well
  const extensionCards = await Promise.all(
    [...quotaExtensionHooks.values()].map(async (hook) => {
      try {
        const res = await hook.fetch({ db, registry, vault, days: safeDays, metering });
        return {
          id: hook.id,
          name: hook.name,
          category: hook.category,
          description: hook.description,
          status: res?.status || 'healthy',
          error: res?.error || '',
          data: res || null,
          fetchedAt: new Date().toISOString(),
        };
      } catch (err) {
        return {
          id: hook.id,
          name: hook.name,
          category: hook.category,
          description: hook.description,
          status: 'degraded',
          error: err?.message || '扩展额度获取失败',
          data: null,
          fetchedAt: new Date().toISOString(),
        };
      }
    })
  );

  // Build summary
  let healthyCount = 0;
  let warningCount = 0;
  let exhaustedCount = 0;
  let degradedCount = 0;
  for (const card of providerCards) {
    if (card.status === 'exhausted') exhaustedCount += 1;
    else if (card.status === 'warning') warningCount += 1;
    else if (card.status === 'degraded') degradedCount += 1;
    else healthyCount += 1;
  }

  // Feed exhausted status back to registry if supported
  if (typeof registry?._syncProviderQuotaStatuses === 'function') {
    registry._syncProviderQuotaStatuses(providerCards);
  }

  const payload = {
    sourceMode: 'live',
    days: safeDays,
    fetchedAt: new Date().toISOString(),
    cached: false,
    summary: {
      totalProviders: allProviders.length,
      enabledProviders: enabledProviders.length,
      healthyCount,
      warningCount,
      exhaustedCount,
      degradedCount,
      extensionCount: extensionCards.length,
      totalRequests: metering.totals.requests,
      totalPromptTokens: metering.totals.promptTokens,
      totalCompletionTokens: metering.totals.completionTokens,
      totalTokens: metering.totals.totalTokens,
      totalCachedTokens: metering.totals.cachedTokens,
      totalEstimatedCostUsd: metering.totals.estimatedCostUsd,
      todayRequests: metering.totals.todayRequests,
      todayTokens: metering.totals.todayTokens,
      todayCostUsd: metering.totals.todayCostUsd,
    },
    providers: providerCards,
    extensions: extensionCards,
    breakdown: {
      byProvider: metering.byProvider,
      byModel: metering.byModel,
      byRole: metering.byRole,
      byDay: metering.byDay,
    },
  };

  quotaCache.set(cacheKey, { at: now, data: payload });
  return payload;
}
