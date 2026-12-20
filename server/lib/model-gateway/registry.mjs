/**
 * Dynamic Provider Registry, Model Catalog, 5-Slot Router & Fallback Execution Manager.
 *
 * Manages SQLite tables:
 *   - model_providers
 *   - model_catalog
 *   - model_slots
 *
 * Pure Node.js built-ins only. Stores all API keys encrypted via Vault (never plaintext in SQLite).
 */

import crypto from 'node:crypto';
import {
  FIXED_WIRE_PROTOCOLS,
  MODEL_PROVIDER_PRESETS,
  MODEL_SLOTS_META,
  VALID_MODEL_SLOTS,
  getProviderPreset,
  inferModelTags,
  isValidWireProtocol,
} from './presets.mjs';
import {
  chatCompletion as protocolChatCompletion,
  listModels as protocolListModels,
  normalizeBaseUrl,
  streamCompletion as protocolStreamCompletion,
  testConnection as protocolTestConnection,
} from './protocols.mjs';
import {
  collectAllProviderQuotas,
  invalidateQuotaCache,
  resetOfficialQuotaGuardState,
} from './quota.mjs';
import {
  ensureFreshCodexBundle,
  parseCodexAuthBundle,
  summarizeCodexAuthMeta,
} from './codex-oauth.mjs';

export const VALID_SLOTS = VALID_MODEL_SLOTS;

const VALID_ADMIN_EXTENSIONS = new Set(['none', 'litellm-admin', 'newapi-admin']);
const VALID_QUOTA_MODES = new Set([
  'local-metering',
  'provider-balance-api',
  'gateway-admin-api',
  'custom-http-quota',
  'extension-hook',
]);
const SAFE_PROVIDER_ID_RE = /^[a-zA-Z0-9_-]{2,64}$/;
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9._:@/+-]{1,160}$/;

const initializedDbs = new WeakSet();

function nowIso() {
  return new Date().toISOString();
}

function makeHttpError(statusCode, message, extra = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function parseJsonSafe(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed !== null && parsed !== undefined ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function buildMaskedPreview(plaintext = '') {
  const s = String(plaintext || '');
  if (!s) return '';
  if (s.length <= 6) return '••••••';
  if (s.length <= 10) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

function generateProviderId(presetId = '') {
  const slug = String(presetId || 'custom')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 16) || 'custom';
  return `prov_${slug}_${crypto.randomBytes(4).toString('hex')}`;
}

function generateCatalogId() {
  return `mdl_${crypto.randomBytes(6).toString('hex')}`;
}

function sanitizeExtraHeadersObj(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input)) {
    const key = String(k || '').trim();
    const val = String(v ?? '').trim();
    if (!key || !val) continue;
    if (/[\r\n\x00]/.test(key) || /[\r\n\x00]/.test(val)) continue;
    if (!/^[a-zA-Z0-9-]+$/.test(key)) continue;
    out[key] = val.slice(0, 512);
  }
  return out;
}

function sanitizeProxyUrl(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw makeHttpError(400, 'HTTP 代理地址 (proxyUrl) 格式无效，需要以 http:// 或 https:// 开头');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeHttpError(400, 'HTTP 代理地址 (proxyUrl) 仅支持 http:// 或 https:// 协议');
  }
  return clean.slice(0, 512);
}

function sanitizeQuotaConfig(input, preset = null) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const rawMode = String(raw.mode || preset?.defaultQuotaMode || 'local-metering')
    .trim()
    .toLowerCase();
  const mode = VALID_QUOTA_MODES.has(rawMode) ? rawMode : 'local-metering';
  const out = {
    mode,
    adapterId: String(raw.adapterId ?? preset?.defaultQuotaAdapterId ?? '').trim().slice(0, 64),
    autoFallbackOnExhausted: raw.autoFallbackOnExhausted !== false,
    warningThresholdPct: Math.max(
      1,
      Math.min(100, Number(raw.warningThresholdPct) || 80)
    ),
  };
  if (Number.isFinite(Number(raw.monthlyBudgetUsd)) && Number(raw.monthlyBudgetUsd) > 0) {
    out.monthlyBudgetUsd = Number(raw.monthlyBudgetUsd);
  }
  if (Number.isFinite(Number(raw.dailyBudgetUsd)) && Number(raw.dailyBudgetUsd) > 0) {
    out.dailyBudgetUsd = Number(raw.dailyBudgetUsd);
  }
  if (raw.userId !== undefined && String(raw.userId).trim()) {
    out.userId = String(raw.userId).trim().slice(0, 64);
  }
  if (raw.extensionHookId !== undefined && String(raw.extensionHookId).trim()) {
    out.extensionHookId = String(raw.extensionHookId).trim().slice(0, 64);
  }
  if (mode === 'custom-http-quota') {
    if (raw.customUrl || raw.url) out.customUrl = String(raw.customUrl || raw.url).trim().slice(0, 512);
    if (raw.method) out.method = String(raw.method).trim().toUpperCase().slice(0, 10);
    if (raw.secretRef) out.secretRef = String(raw.secretRef).trim().slice(0, 128);
    if (raw.authHeaderName) out.authHeaderName = String(raw.authHeaderName).trim().slice(0, 64);
    if (raw.authPrefix !== undefined) out.authPrefix = String(raw.authPrefix).slice(0, 32);
    if (raw.usedPath) out.usedPath = String(raw.usedPath).trim().slice(0, 128);
    if (raw.totalPath) out.totalPath = String(raw.totalPath).trim().slice(0, 128);
    if (raw.remainingPath) out.remainingPath = String(raw.remainingPath).trim().slice(0, 128);
    if (raw.resetAtPath) out.resetAtPath = String(raw.resetAtPath).trim().slice(0, 128);
    if (raw.unit) out.unit = String(raw.unit).trim().slice(0, 24);
    if (raw.headers && typeof raw.headers === 'object') {
      out.headers = sanitizeExtraHeadersObj(raw.headers);
    }
  }
  return out;
}

function tableExists(sqliteDb, tableName) {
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
 * Initialize Model Gateway SQLite tables (`model_providers`, `model_catalog`, `model_slots`).
 */
export function ensureModelGatewaySchema(db) {
  const sqliteDb = db?.db || db;
  if (!sqliteDb) return;
  if (initializedDbs.has(sqliteDb)) return;

  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS model_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      preset_id TEXT NOT NULL DEFAULT 'custom',
      enabled INTEGER NOT NULL DEFAULT 1,
      protocol TEXT NOT NULL DEFAULT 'openai-chat',
      base_url TEXT NOT NULL DEFAULT '',
      proxy_url TEXT NOT NULL DEFAULT '',
      api_key_ref TEXT NOT NULL DEFAULT '',
      extra_headers_json TEXT NOT NULL DEFAULT '{}',
      tls_insecure INTEGER NOT NULL DEFAULT 0,
      allow_no_key INTEGER NOT NULL DEFAULT 0,
      admin_extension TEXT NOT NULL DEFAULT 'none',
      quota_config_json TEXT NOT NULL DEFAULT '{}',
      last_test_status TEXT NOT NULL DEFAULT '',
      last_test_latency_ms INTEGER NOT NULL DEFAULT 0,
      last_test_error TEXT NOT NULL DEFAULT '',
      last_tested_at TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 100,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS model_catalog (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'synced',
      context_window INTEGER NOT NULL DEFAULT 0,
      tags_json TEXT NOT NULL DEFAULT '[]',
      input_price_per_1m REAL NOT NULL DEFAULT 0,
      output_price_per_1m REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(provider_id, model_id),
      FOREIGN KEY (provider_id) REFERENCES model_providers(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_model_catalog_provider
      ON model_catalog(provider_id, enabled);

    CREATE TABLE IF NOT EXISTS model_slots (
      slot_id TEXT PRIMARY KEY,
      primary_provider_id TEXT NOT NULL DEFAULT '',
      primary_model_id TEXT NOT NULL DEFAULT '',
      fallbacks_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS model_gateway_usage_logs (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL DEFAULT '',
      model_id TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'openai-compat',
      role_id TEXT NOT NULL DEFAULT '',
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cached_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mg_usage_logs_created
      ON model_gateway_usage_logs(created_at DESC);
  `);

  // Idempotent column migration for existing databases
  try {
    const providerCols = sqliteDb.prepare('PRAGMA table_info(model_providers)').all();
    if (!providerCols.some((c) => c.name === 'proxy_url')) {
      sqliteDb.exec("ALTER TABLE model_providers ADD COLUMN proxy_url TEXT NOT NULL DEFAULT ''");
    }
  } catch {
    // ignore if migration already applied
  }
  try {
    const catalogCols = sqliteDb.prepare('PRAGMA table_info(model_catalog)').all();
    if (!catalogCols.some((c) => c.name === 'upstream_model_id')) {
      sqliteDb.exec("ALTER TABLE model_catalog ADD COLUMN upstream_model_id TEXT NOT NULL DEFAULT ''");
    }
  } catch {
    // ignore if migration already applied
  }

  // Ensure all 5 default slot rows exist
  const ts = nowIso();
  const insertSlot = sqliteDb.prepare(
    `INSERT OR IGNORE INTO model_slots (
      slot_id, primary_provider_id, primary_model_id, fallbacks_json, updated_at
    ) VALUES (?, '', '', '[]', ?)`
  );
  for (const slotId of VALID_SLOTS) {
    insertSlot.run(slotId, ts);
  }

  initializedDbs.add(sqliteDb);
}

function isProviderToolCapable(provider) {
  if (!provider || typeof provider !== 'object') return false;
  const presetId = String(provider.presetId || provider.preset_id || '').trim().toLowerCase();
  const protocol = String(provider.protocol || '').trim().toLowerCase();
  if (presetId === 'cli-acp-bridge') return false;
  if (protocol.includes('acp')) return false;
  if (provider.supportsTools === false) return false;
  const preset = getProviderPreset(presetId);
  if (preset?.supportsTools === false) return false;
  if (/acp[-_\s]?bridge|cli[-_\s]?acp/i.test(`${provider.id || ''} ${provider.name || ''}`)) return false;
  return true;
}

function getProviderTransportPriority(provider) {
  if (!provider) return 99;
  const protocol = String(provider.protocol || '').trim().toLowerCase();
  const presetId = String(provider.presetId || '').trim().toLowerCase();
  const preset = getProviderPreset(presetId);

  // 1. Native OAuth (highest priority — fast, subscription-backed, zero ACP overhead)
  if (protocol === 'openai-codex-oauth') return 10;
  // 2. Direct Official API
  if (preset?.category === 'direct') return 20;
  // 3. Aggregator / Gateway
  if (preset?.category === 'gateway' || (provider.adminExtension && provider.adminExtension !== 'none')) {
    return 30;
  }
  // 4. Local native inference (Ollama / vLLM / LM Studio)
  if (protocol === 'ollama-native' || (preset?.category === 'local' && presetId !== 'cli-acp-bridge')) {
    return 40;
  }
  // 5. CLI / ACP bridge fallback (lowest priority when OAuth/Direct exists)
  if (presetId === 'cli-acp-bridge') return 50;
  return 25;
}

function compareProvidersByTransportPriority(a, b) {
  const pa = getProviderTransportPriority(a);
  const pb = getProviderTransportPriority(b);
  if (pa !== pb) return pa - pb;
  const sa = Number(a?.sortOrder ?? 100);
  const sb = Number(b?.sortOrder ?? 100);
  if (sa !== sb) return sa - sb;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

function isRetryableFallbackError(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.code === 'ABORT_ERR' || err.code === 'ERR_CANCELED') {
    return false;
  }
  const status = Number(err.statusCode || 0);
  if (status === 402 || status === 404 || status === 408 || status === 429 || status >= 500) {
    return true;
  }
  const code = String(err.code || '').toUpperCase();
  if (
    [
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'ENOTFOUND',
      'EAI_AGAIN',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'EPIPE',
    ].includes(code)
  ) {
    return true;
  }
  return status === 0;
}

/**
 * Create the Model Gateway Manager instance.
 */
export function createModelGatewayManager({ config = {}, db, vault = null } = {}) {
  const sqliteDb = db?.db || db;
  if (!sqliteDb) {
    throw new Error('createModelGatewayManager requires a valid HubDatabase instance');
  }
  ensureModelGatewaySchema(sqliteDb);

  // Ephemeral fallback map used ONLY when no Vault instance is provided (e.g. minimal unit tests)
  const fallbackSecretStore = new Map();
  // Runtime quota status cache (`providerId -> 'healthy'|'warning'|'exhausted'|'degraded'`)
  const providerQuotaStatus = new Map();

  function storeProviderSecret(providerId, plaintext, { label = '', targetHost = '' } = {}) {
    const clean = String(plaintext || '').trim();
    if (!clean) return '';
    const keyName = `provider/${providerId}/api_key`;
    const meta = {
      label: label || `Model Provider ${providerId} API Key`,
      category: 'api_key',
      description: `Model Gateway Provider (${providerId}) API Key`,
      targetHost: String(targetHost || '').slice(0, 200),
      source: 'model_gateway',
    };

    if (typeof vault?.storeSystemSecret === 'function') {
      const res = vault.storeSystemSecret(keyName, clean, meta);
      if (typeof res === 'string' && res.trim()) return res.trim();
      if (res && typeof res.vaultRef === 'string' && res.vaultRef.trim()) return res.vaultRef.trim();
      return `vault://${keyName}`;
    }

    if (typeof vault?.upsertSecret === 'function') {
      const res = vault.upsertSecret({
        keyName,
        value: clean,
        label: meta.label,
        category: meta.category,
        description: meta.description,
        targetHost: meta.targetHost,
        source: meta.source,
        actorRole: 'system',
        createdBy: 'system',
      });
      if (res && typeof res.vaultRef === 'string' && res.vaultRef.trim()) {
        return res.vaultRef.trim();
      }
      return `vault://${keyName}`;
    }

    const ref = `vault://${keyName}`;
    fallbackSecretStore.set(ref, clean);
    return ref;
  }

  function resolveSecretValue(rawRef) {
    const ref = String(rawRef || '').trim();
    if (!ref) return '';

    if (typeof vault?.resolveSecretRef === 'function') {
      try {
        const res = vault.resolveSecretRef(ref);
        if (typeof res === 'string') return res;
        if (res && typeof res.value === 'string') return res.value;
      } catch {
        // fall through to revealSecret fallback
      }
    }

    if (ref.startsWith('vault://') && typeof vault?.revealSecret === 'function') {
      try {
        const revealed = vault.revealSecret(ref, {
          actorRole: 'system',
          note: 'model-gateway runtime resolve',
        });
        if (typeof revealed === 'string') return revealed;
        if (revealed && typeof revealed.value === 'string') return revealed.value;
      } catch {
        return '';
      }
    }

    if (fallbackSecretStore.has(ref)) {
      return fallbackSecretStore.get(ref);
    }

    return ref.startsWith('vault://') ? '' : ref;
  }

  function deleteProviderSecret(ref) {
    const clean = String(ref || '').trim();
    if (!clean) return;
    fallbackSecretStore.delete(clean);
    if (clean.startsWith('vault://') && typeof vault?.deleteSecret === 'function') {
      try {
        vault.deleteSecret(clean, {
          actorRole: 'system',
          note: 'model-gateway provider deleted/cleared',
        });
      } catch {
        // ignore if already removed
      }
    }
  }

  function getSecretMetadata(ref) {
    const clean = String(ref || '').trim();
    if (!clean) {
      return { hasApiKey: false, apiKeyPreview: '' };
    }
    if (clean.startsWith('vault://') && typeof vault?.getSecretMeta === 'function') {
      try {
        const meta = vault.getSecretMeta(clean);
        if (meta) {
          return {
            hasApiKey: true,
            apiKeyPreview: meta.maskedPreview || '••••••',
          };
        }
      } catch {
        // fall through
      }
    }
    const resolved = resolveSecretValue(clean);
    if (resolved) {
      return {
        hasApiKey: true,
        apiKeyPreview: buildMaskedPreview(resolved),
      };
    }
    return { hasApiKey: false, apiKeyPreview: '' };
  }

  function mapCatalogRow(row) {
    if (!row) return null;
    const tags = parseJsonSafe(row.tags_json, []);
    return {
      id: row.id,
      providerId: row.provider_id,
      modelId: row.model_id,
      upstreamModelId: String(row.upstream_model_id || '').trim(),
      label: row.label || row.model_id,
      enabled: Boolean(row.enabled),
      source: row.source || 'synced',
      contextWindow: Number(row.context_window || 0) || 0,
      tags: Array.isArray(tags) ? tags : [],
      inputPricePer1M: Number(row.input_price_per_1m || 0) || 0,
      outputPricePer1M: Number(row.output_price_per_1m || 0) || 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function listProviderModels(providerId, { includeDisabled = true } = {}) {
    const pid = String(providerId || '').trim();
    if (!pid) return [];
    const sql = includeDisabled
      ? `SELECT * FROM model_catalog WHERE provider_id = ? ORDER BY enabled DESC, label ASC, model_id ASC`
      : `SELECT * FROM model_catalog WHERE provider_id = ? AND enabled = 1 ORDER BY label ASC, model_id ASC`;
    return sqliteDb.prepare(sql).all(pid).map(mapCatalogRow);
  }

  function mapProviderRow(row, { includeModels = true } = {}) {
    if (!row) return null;
    const protocol = row.protocol || 'openai-chat';
    const presetId = row.preset_id || 'custom';
    const preset = getProviderPreset(presetId);
    const secretMeta = getSecretMetadata(row.api_key_ref);
    const extraHeaders = parseJsonSafe(row.extra_headers_json, {});
    const quotaConfig = parseJsonSafe(row.quota_config_json, {});
    const models = includeModels ? listProviderModels(row.id, { includeDisabled: true }) : undefined;

    let oauthMeta = undefined;
    let apiKeyPreview = secretMeta.apiKeyPreview;
    if (protocol === 'openai-codex-oauth') {
      const resolvedSecret = row.api_key_ref ? resolveSecretValue(row.api_key_ref) : '';
      oauthMeta = summarizeCodexAuthMeta(resolvedSecret);
      apiKeyPreview =
        oauthMeta.accountIdMasked ||
        oauthMeta.emailMasked ||
        (oauthMeta.configured ? 'Codex OAuth' : '');
    }

    return {
      id: row.id,
      name: row.name,
      presetId,
      enabled: Boolean(row.enabled),
      protocol,
      supportsTools: preset?.supportsTools !== false,
      baseUrl: row.base_url || '',
      proxyUrl: row.proxy_url || '',
      apiKeyRef: row.api_key_ref || '',
      hasApiKey: secretMeta.hasApiKey,
      apiKeyPreview,
      ...(oauthMeta ? { oauthMeta } : {}),
      extraHeaders: extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {},
      tlsInsecure: Boolean(row.tls_insecure),
      allowNoKey: Boolean(row.allow_no_key),
      adminExtension: row.admin_extension || 'none',
      quotaConfig: quotaConfig && typeof quotaConfig === 'object' ? quotaConfig : { mode: 'local-metering' },
      lastTestStatus: row.last_test_status || '',
      lastTestLatencyMs: Number(row.last_test_latency_ms || 0) || 0,
      lastTestError: row.last_test_error || '',
      lastTestedAt: row.last_tested_at || '',
      quotaStatus: providerQuotaStatus.get(row.id) || '',
      sortOrder: Number(row.sort_order ?? 100),
      ...(includeModels ? { models, modelCount: models.length } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Automatic safe migration from legacy single-gateway `agent_chat_config` / `config.dsh`.
   * Runs only when `model_providers` is empty and a real non-empty URL + Key exist.
   */
  function migrateLegacyGatewayConfig() {
    const countRow = sqliteDb.prepare('SELECT COUNT(*) AS cnt FROM model_providers').get();
    if (Number(countRow?.cnt || 0) > 0) {
      return { migrated: false, reason: 'providers_exist' };
    }

    let legacyUrl = '';
    let legacyKey = '';
    let legacyTlsInsecure = null;
    let fromConfigTable = false;

    const hasAgentConfigTable = tableExists(sqliteDb, 'agent_chat_config');
    if (hasAgentConfigTable) {
      try {
        const readKey = (k) =>
          String(
            sqliteDb.prepare('SELECT value FROM agent_chat_config WHERE key = ? LIMIT 1').get(k)?.value || ''
          ).trim();
        legacyUrl = readKey('model_gateway_url');
        legacyKey = readKey('model_gateway_key');
        const rawTls = readKey('dsh_tls_insecure') || readKey('tls_insecure');
        if (rawTls === '1' || rawTls === 'true') legacyTlsInsecure = true;
        else if (rawTls === '0' || rawTls === 'false') legacyTlsInsecure = false;
        if (legacyKey) fromConfigTable = true;
      } catch {
        // ignore read error
      }
    }

    if (!legacyUrl && config?.dsh?.modelGatewayUrl) {
      legacyUrl = String(config.dsh.modelGatewayUrl).trim();
    }
    if (!legacyKey && config?.dsh?.modelGatewayKey) {
      legacyKey = String(config.dsh.modelGatewayKey).trim();
    }
    if (legacyTlsInsecure === null && config?.dsh?.tlsInsecure !== undefined) {
      legacyTlsInsecure = Boolean(config.dsh.tlsInsecure);
    }

    if (!legacyUrl || !legacyKey) {
      return { migrated: false, reason: 'no_legacy_credentials' };
    }

    let normalizedUrl;
    try {
      normalizedUrl = normalizeBaseUrl(legacyUrl, 'openai-chat');
    } catch {
      return { migrated: false, reason: 'invalid_legacy_url' };
    }

    const providerId = 'prov_legacy_gateway';
    let targetHost = '';
    try {
      targetHost = new URL(normalizedUrl).host;
    } catch {
      targetHost = '';
    }

    let apiKeyRef = legacyKey;
    if (!legacyKey.startsWith('vault://')) {
      apiKeyRef = storeProviderSecret(providerId, legacyKey, {
        label: 'Legacy Model Gateway API Key',
        targetHost,
      });

      // Migrate agent_chat_config.model_gateway_key in-place to Vault ref so no plaintext remains
      if (hasAgentConfigTable && fromConfigTable && apiKeyRef) {
        try {
          sqliteDb
            .prepare(
              `INSERT INTO agent_chat_config (key, value, updated_at)
               VALUES ('model_gateway_key', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            )
            .run(apiKeyRef, nowIso());
        } catch {
          // ignore if config table schema differs
        }
      }
    }

    const looksLikeLiteLLM =
      /:4400\b|:4000\b|litellm/i.test(normalizedUrl);
    const presetId = looksLikeLiteLLM ? 'litellm' : 'custom';
    const adminExtension = looksLikeLiteLLM ? 'litellm-admin' : 'none';
    const quotaConfig = looksLikeLiteLLM
      ? { mode: 'gateway-admin-api', adapterId: 'litellm-key-info', autoFallbackOnExhausted: true }
      : { mode: 'local-metering', adapterId: 'local-metering', autoFallbackOnExhausted: true };

    const isPrivateHttps = /^https:\/\/(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|localhost)/i.test(
      normalizedUrl
    );
    const tlsInsecure = legacyTlsInsecure !== null ? legacyTlsInsecure : isPrivateHttps;
    const ts = nowIso();

    sqliteDb
      .prepare(
        `INSERT INTO model_providers (
          id, name, preset_id, enabled, protocol, base_url, api_key_ref,
          extra_headers_json, tls_insecure, allow_no_key, admin_extension,
          quota_config_json, last_test_status, last_test_latency_ms,
          last_test_error, last_tested_at, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, 1, 'openai-chat', ?, ?, '{}', ?, 0, ?, ?, '', 0, '', '', 10, ?, ?)`
      )
      .run(
        providerId,
        looksLikeLiteLLM ? '默认网关 (LiteLLM 迁移)' : '默认模型网关 (已迁移)',
        presetId,
        normalizedUrl,
        apiKeyRef,
        tlsInsecure ? 1 : 0,
        adminExtension,
        JSON.stringify(quotaConfig),
        ts,
        ts
      );

    invalidateQuotaCache();
    return { migrated: true, providerId, apiKeyRef };
  }

  // Run safe legacy migration automatically on startup
  migrateLegacyGatewayConfig();

  function listProviders({ includeDisabled = true, includeModels = true } = {}) {
    const sql = includeDisabled
      ? 'SELECT * FROM model_providers ORDER BY sort_order ASC, created_at ASC'
      : 'SELECT * FROM model_providers WHERE enabled = 1 ORDER BY sort_order ASC, created_at ASC';
    return sqliteDb.prepare(sql).all().map((row) => mapProviderRow(row, { includeModels }));
  }

  function getProvider(id, { includeModels = true } = {}) {
    const pid = String(id || '').trim();
    if (!pid) return null;
    const row = sqliteDb
      .prepare('SELECT * FROM model_providers WHERE id = ? LIMIT 1')
      .get(pid);
    return mapProviderRow(row, { includeModels });
  }

  function seedPresetModels(providerId, preset) {
    if (!preset || !Array.isArray(preset.sampleModels) || preset.sampleModels.length === 0) {
      return;
    }
    const ts = nowIso();
    const stmt = sqliteDb.prepare(
      `INSERT OR IGNORE INTO model_catalog (
        id, provider_id, model_id, label, enabled, source, context_window,
        tags_json, input_price_per_1m, output_price_per_1m, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, 'preset', ?, ?, ?, ?, ?, ?)`
    );
    for (const m of preset.sampleModels) {
      stmt.run(
        generateCatalogId(),
        providerId,
        m.id,
        m.label || m.id,
        Number(m.contextWindow || 0),
        JSON.stringify(Array.isArray(m.tags) ? m.tags : []),
        Number(m.inputPricePer1M || 0),
        Number(m.outputPricePer1M || 0),
        ts,
        ts
      );
    }
  }

  function upsertProvider(payload = {}) {
    if (!payload || typeof payload !== 'object') {
      throw makeHttpError(400, 'Provider 配置对象不能为空');
    }

    const incomingId = String(payload.id || '').trim();
    const existingRow = incomingId
      ? sqliteDb.prepare('SELECT * FROM model_providers WHERE id = ? LIMIT 1').get(incomingId)
      : null;

    const presetId = String(
      payload.presetId ?? payload.preset_id ?? existingRow?.preset_id ?? 'custom'
    )
      .trim()
      .toLowerCase();
    const preset = getProviderPreset(presetId);

    const id = existingRow
      ? existingRow.id
      : incomingId
        ? (() => {
            if (!SAFE_PROVIDER_ID_RE.test(incomingId)) {
              throw makeHttpError(400, 'Provider ID 仅允许 2~64 位字母、数字、下划线或短横线');
            }
            return incomingId;
          })()
        : generateProviderId(preset?.id || presetId);

    const name = String(
      payload.name !== undefined ? payload.name : existingRow?.name || preset?.name || ''
    )
      .trim()
      .slice(0, 80);
    if (!name) {
      throw makeHttpError(400, 'Provider 名称不能为空');
    }

    const protocol = String(
      payload.protocol !== undefined
        ? payload.protocol
        : existingRow?.protocol || preset?.protocol || 'openai-chat'
    )
      .trim()
      .toLowerCase();
    if (!isValidWireProtocol(protocol)) {
      throw makeHttpError(
        400,
        `不支持的线协议 "${protocol}"，仅允许: ${FIXED_WIRE_PROTOCOLS.map((p) => p.id).join(', ')}`
      );
    }

    const rawBaseUrl =
      payload.baseUrl !== undefined
        ? payload.baseUrl
        : payload.base_url !== undefined
          ? payload.base_url
          : existingRow?.base_url || preset?.defaultBaseUrl || '';
    const baseUrl = normalizeBaseUrl(rawBaseUrl, protocol);

    const rawProxyUrl =
      payload.proxyUrl !== undefined
        ? payload.proxyUrl
        : payload.proxy_url !== undefined
          ? payload.proxy_url
          : existingRow?.proxy_url || '';
    const proxyUrl = sanitizeProxyUrl(rawProxyUrl);

    const enabled =
      payload.enabled !== undefined
        ? Boolean(payload.enabled)
        : existingRow
          ? Boolean(existingRow.enabled)
          : true;

    const tlsInsecure =
      payload.tlsInsecure !== undefined
        ? Boolean(payload.tlsInsecure)
        : payload.tls_insecure !== undefined
          ? Boolean(payload.tls_insecure)
          : existingRow
            ? Boolean(existingRow.tls_insecure)
            : false;

    const allowNoKey =
      payload.allowNoKey !== undefined
        ? Boolean(payload.allowNoKey)
        : payload.allow_no_key !== undefined
          ? Boolean(payload.allow_no_key)
          : existingRow
            ? Boolean(existingRow.allow_no_key)
            : protocol === 'ollama-native' || preset?.requiresApiKey === false;

    const rawAdminExt = String(
      payload.adminExtension !== undefined
        ? payload.adminExtension
        : payload.admin_extension !== undefined
          ? payload.admin_extension
          : existingRow?.admin_extension || preset?.adminExtension || 'none'
    )
      .trim()
      .toLowerCase();
    const adminExtension = VALID_ADMIN_EXTENSIONS.has(rawAdminExt) ? rawAdminExt : 'none';

    const extraHeaders =
      payload.extraHeaders !== undefined
        ? sanitizeExtraHeadersObj(payload.extraHeaders)
        : existingRow
          ? parseJsonSafe(existingRow.extra_headers_json, {})
          : {};

    const quotaConfig =
      payload.quotaConfig !== undefined
        ? sanitizeQuotaConfig(payload.quotaConfig, preset)
        : existingRow
          ? parseJsonSafe(existingRow.quota_config_json, sanitizeQuotaConfig({}, preset))
          : sanitizeQuotaConfig({}, preset);

    const sortOrder = Number.isFinite(Number(payload.sortOrder))
      ? Math.max(0, Math.min(9999, Math.round(Number(payload.sortOrder))))
      : existingRow
        ? Number(existingRow.sort_order ?? 100)
        : 100;

    // Handle API key / OAuth bundle cleanly via Vault (NEVER store plaintext in SQLite!)
    let apiKeyRef = existingRow?.api_key_ref || '';
    let credentialChanged = false;
    const rawOAuthInput =
      protocol === 'openai-codex-oauth'
        ? payload.authBundle !== undefined
          ? payload.authBundle
          : payload.authBundleJson !== undefined
            ? payload.authBundleJson
            : payload.apiKey
        : undefined;

    if (payload.clearApiKey === true) {
      if (apiKeyRef) deleteProviderSecret(apiKeyRef);
      apiKeyRef = '';
      credentialChanged = true;
    } else if (
      protocol === 'openai-codex-oauth' &&
      rawOAuthInput !== undefined &&
      rawOAuthInput !== null &&
      !(typeof rawOAuthInput === 'string' && !rawOAuthInput.trim())
    ) {
      if (typeof rawOAuthInput === 'string' && rawOAuthInput.trim().startsWith('vault://')) {
        apiKeyRef = rawOAuthInput.trim();
      } else {
        const normalizedBundle = parseCodexAuthBundle(rawOAuthInput);
        let targetHost = '';
        try {
          targetHost = new URL(baseUrl).host;
        } catch {
          targetHost = '';
        }
        apiKeyRef = storeProviderSecret(id, JSON.stringify(normalizedBundle), {
          label: `${name} Codex OAuth Bundle`,
          targetHost,
        });
        credentialChanged = true;
      }
    } else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
      const cleanKey = payload.apiKey.trim();
      if (cleanKey.startsWith('vault://')) {
        apiKeyRef = cleanKey;
      } else {
        let targetHost = '';
        try {
          targetHost = new URL(baseUrl).host;
        } catch {
          targetHost = '';
        }
        apiKeyRef = storeProviderSecret(id, cleanKey, {
          label: `${name} API Key`,
          targetHost,
        });
        credentialChanged = true;
      }
    } else if (typeof payload.apiKeyRef === 'string' && payload.apiKeyRef.trim().startsWith('vault://')) {
      apiKeyRef = payload.apiKeyRef.trim();
    }

    const ts = nowIso();
    if (existingRow) {
      sqliteDb
        .prepare(
          `UPDATE model_providers
           SET name = ?, preset_id = ?, enabled = ?, protocol = ?, base_url = ?,
               proxy_url = ?, api_key_ref = ?, extra_headers_json = ?, tls_insecure = ?,
               allow_no_key = ?, admin_extension = ?, quota_config_json = ?,
               sort_order = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          name,
          preset?.id || presetId || 'custom',
          enabled ? 1 : 0,
          protocol,
          baseUrl,
          proxyUrl,
          apiKeyRef,
          JSON.stringify(extraHeaders),
          tlsInsecure ? 1 : 0,
          allowNoKey ? 1 : 0,
          adminExtension,
          JSON.stringify(quotaConfig),
          sortOrder,
          ts,
          id
        );
    } else {
      sqliteDb
        .prepare(
          `INSERT INTO model_providers (
            id, name, preset_id, enabled, protocol, base_url, proxy_url, api_key_ref,
            extra_headers_json, tls_insecure, allow_no_key, admin_extension,
            quota_config_json, last_test_status, last_test_latency_ms,
            last_test_error, last_tested_at, sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, '', '', ?, ?, ?)`
        )
        .run(
          id,
          name,
          preset?.id || presetId || 'custom',
          enabled ? 1 : 0,
          protocol,
          baseUrl,
          proxyUrl,
          apiKeyRef,
          JSON.stringify(extraHeaders),
          tlsInsecure ? 1 : 0,
          allowNoKey ? 1 : 0,
          adminExtension,
          JSON.stringify(quotaConfig),
          sortOrder,
          ts,
          ts
        );

      if (preset && payload.seedPresetModels !== false) {
        seedPresetModels(id, preset);
      }
    }

    if (credentialChanged) {
      resetOfficialQuotaGuardState(id);
    }
    invalidateQuotaCache();
    return getProvider(id, { includeModels: true });
  }

  /**
   * Persist an updated Codex OAuth token bundle into Vault for an existing provider.
   * Returns safe, masked `oauthMeta` (NEVER exposes raw tokens).
   */
  function updateProviderOAuthBundle(
    providerId,
    bundleObjOrJson,
    { invalidateQuota = true, resetGuard = true } = {}
  ) {
    const pid = String(providerId || '').trim();
    const row = pid
      ? sqliteDb.prepare('SELECT * FROM model_providers WHERE id = ? LIMIT 1').get(pid)
      : null;
    if (!row) {
      throw makeHttpError(404, `Provider 不存在: ${providerId}`);
    }
    const normalized = parseCodexAuthBundle(bundleObjOrJson);
    let targetHost = '';
    try {
      targetHost = new URL(row.base_url).host;
    } catch {
      targetHost = '';
    }
    const apiKeyRef = storeProviderSecret(pid, JSON.stringify(normalized), {
      label: `${row.name} Codex OAuth Bundle`,
      targetHost,
    });
    const ts = nowIso();
    sqliteDb
      .prepare('UPDATE model_providers SET api_key_ref = ?, updated_at = ? WHERE id = ?')
      .run(apiKeyRef, ts, pid);
    if (resetGuard) {
      resetOfficialQuotaGuardState(pid);
    }
    if (invalidateQuota) {
      invalidateQuotaCache();
    }
    return summarizeCodexAuthMeta(normalized);
  }

  /**
   * Force immediate `refresh_token` renewal for an `openai-codex-oauth` provider,
   * persist the refreshed bundle back into Vault, and invalidate quota cache.
   */
  async function refreshProviderOAuth(providerId, opts = {}) {
    const pid = String(providerId || '').trim();
    const provider = getProvider(pid, { includeModels: false });
    if (!provider) {
      throw makeHttpError(404, `Provider 不存在: ${providerId}`);
    }
    if (provider.protocol !== 'openai-codex-oauth') {
      throw makeHttpError(400, `Provider "${pid}" 不是 openai-codex-oauth 协议，不支持 OAuth 刷新`);
    }
    const rawSecret = resolveSecretValue(provider.apiKeyRef);
    if (!rawSecret) {
      throw makeHttpError(400, '该 Codex Provider 尚未配置 OAuth 凭据，请先登录授权或导入 auth.json');
    }
    const { bundle } = await ensureFreshCodexBundle({
      providerId: provider.id,
      rawSecret,
      proxyUrl: opts.proxyUrl !== undefined ? sanitizeProxyUrl(opts.proxyUrl) : provider.proxyUrl,
      onRefreshed: (refreshedJson) =>
        updateProviderOAuthBundle(provider.id, refreshedJson, {
          invalidateQuota: true,
          resetGuard: false,
        }),
      forceRefresh: true,
      tokenUrl: opts.tokenUrl,
      timeoutMs: opts.timeoutMs || 20_000,
      tlsInsecure: provider.tlsInsecure,
    });
    invalidateQuotaCache();
    return {
      ok: true,
      providerId: provider.id,
      oauthMeta: summarizeCodexAuthMeta(bundle),
    };
  }

  function deleteProvider(id) {
    const pid = String(id || '').trim();
    if (!pid) return false;
    const existing = sqliteDb
      .prepare('SELECT id, api_key_ref FROM model_providers WHERE id = ? LIMIT 1')
      .get(pid);
    if (!existing) return false;

    // Clean up any slot references pointing to this provider
    const slotRows = sqliteDb.prepare('SELECT * FROM model_slots').all();
    const ts = nowIso();
    for (const s of slotRows) {
      let changed = false;
      let primaryPid = s.primary_provider_id;
      let primaryMid = s.primary_model_id;
      if (primaryPid === pid) {
        primaryPid = '';
        primaryMid = '';
        changed = true;
      }
      const fbs = parseJsonSafe(s.fallbacks_json, []);
      const filtered = Array.isArray(fbs) ? fbs.filter((f) => f && f.providerId !== pid) : [];
      if (Array.isArray(fbs) && filtered.length !== fbs.length) {
        changed = true;
      }
      if (changed) {
        sqliteDb
          .prepare(
            `UPDATE model_slots
             SET primary_provider_id = ?, primary_model_id = ?, fallbacks_json = ?, updated_at = ?
             WHERE slot_id = ?`
          )
          .run(primaryPid, primaryMid, JSON.stringify(filtered), ts, s.slot_id);
      }
    }

    sqliteDb.prepare('DELETE FROM model_providers WHERE id = ?').run(pid);
    if (existing.api_key_ref && existing.api_key_ref.includes(pid)) {
      deleteProviderSecret(existing.api_key_ref);
    }
    providerQuotaStatus.delete(pid);
    resetOfficialQuotaGuardState(pid);
    invalidateQuotaCache();
    return true;
  }

  async function testProvider(idOrDraft, opts = {}) {
    let providerObj = null;
    let apiKey = '';
    let persistToId = '';

    if (typeof idOrDraft === 'string') {
      const saved = getProvider(idOrDraft, { includeModels: false });
      if (!saved) {
        throw makeHttpError(404, `Provider 不存在: ${idOrDraft}`);
      }
      providerObj = saved;
      apiKey = resolveSecretValue(saved.apiKeyRef);
      persistToId = saved.id;
    } else if (idOrDraft && typeof idOrDraft === 'object') {
      const saved = idOrDraft.id ? getProvider(idOrDraft.id, { includeModels: false }) : null;
      const preset = getProviderPreset(idOrDraft.presetId || saved?.presetId || 'custom');
      const protocol = String(
        idOrDraft.protocol || saved?.protocol || preset?.protocol || 'openai-chat'
      )
        .trim()
        .toLowerCase();
      const baseUrl = String(
        idOrDraft.baseUrl ?? idOrDraft.base_url ?? saved?.baseUrl ?? preset?.defaultBaseUrl ?? ''
      ).trim();
      const proxyUrl = sanitizeProxyUrl(
        idOrDraft.proxyUrl !== undefined
          ? idOrDraft.proxyUrl
          : idOrDraft.proxy_url !== undefined
            ? idOrDraft.proxy_url
            : saved?.proxyUrl || ''
      );

      providerObj = {
        id: saved?.id || idOrDraft.id || 'draft',
        name: idOrDraft.name || saved?.name || preset?.name || 'Draft Provider',
        presetId: idOrDraft.presetId || saved?.presetId || 'custom',
        protocol,
        baseUrl,
        proxyUrl,
        tlsInsecure:
          idOrDraft.tlsInsecure !== undefined
            ? Boolean(idOrDraft.tlsInsecure)
            : Boolean(saved?.tlsInsecure ?? false),
        allowNoKey:
          idOrDraft.allowNoKey !== undefined
            ? Boolean(idOrDraft.allowNoKey)
            : Boolean(saved?.allowNoKey ?? (protocol === 'ollama-native' || preset?.requiresApiKey === false)),
        adminExtension:
          idOrDraft.adminExtension || saved?.adminExtension || preset?.adminExtension || 'none',
        extraHeaders:
          idOrDraft.extraHeaders !== undefined
            ? sanitizeExtraHeadersObj(idOrDraft.extraHeaders)
            : saved?.extraHeaders || {},
      };

      const rawDraftKey =
        idOrDraft.apiKey !== undefined
          ? idOrDraft.apiKey
          : idOrDraft.authBundleJson !== undefined
            ? idOrDraft.authBundleJson
            : idOrDraft.authBundle !== undefined
              ? JSON.stringify(idOrDraft.authBundle)
              : '';
      if (typeof rawDraftKey === 'string' && rawDraftKey.trim()) {
        apiKey = rawDraftKey.trim().startsWith('vault://')
          ? resolveSecretValue(rawDraftKey.trim())
          : rawDraftKey.trim();
      } else if (saved?.apiKeyRef) {
        apiKey = resolveSecretValue(saved.apiKeyRef);
      }

      if (saved && !idOrDraft.baseUrl && !idOrDraft.apiKey && !idOrDraft.authBundle && !idOrDraft.authBundleJson) {
        persistToId = saved.id;
      }
    } else {
      throw makeHttpError(400, '缺少待测试的 Provider 信息');
    }

    if (!apiKey && !providerObj.allowNoKey && providerObj.protocol !== 'ollama-native') {
      return {
        ok: false,
        latencyMs: 0,
        protocol: providerObj.protocol,
        modelCount: 0,
        sampleModels: [],
        detectedExtension: providerObj.adminExtension || 'none',
        error: '未配置 API Key（如该服务免密钥，请开启 allowNoKey 或选择 Ollama 协议）',
        errorCode: 'MISSING_API_KEY',
      };
    }

    const testOpts = {
      ...opts,
      ...(persistToId && providerObj.protocol === 'openai-codex-oauth'
        ? {
            onRefreshed: (refreshedJson) =>
              updateProviderOAuthBundle(persistToId, refreshedJson, {
                invalidateQuota: false,
                resetGuard: false,
              }),
          }
        : {}),
    };
    const result = await protocolTestConnection(providerObj, apiKey, testOpts);

    if (persistToId) {
      sqliteDb
        .prepare(
          `UPDATE model_providers
           SET last_test_status = ?, last_test_latency_ms = ?,
               last_test_error = ?, last_tested_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          result.ok ? 'ok' : 'error',
          Number(result.latencyMs || 0),
          result.ok ? '' : String(result.error || '').slice(0, 500),
          nowIso(),
          nowIso(),
          persistToId
        );
    }

    return result;
  }

  async function syncProviderModels(id, opts = {}) {
    const provider = getProvider(id, { includeModels: false });
    if (!provider) {
      throw makeHttpError(404, `Provider 不存在: ${id}`);
    }
    const apiKey = resolveSecretValue(provider.apiKeyRef);
    if (!apiKey && !provider.allowNoKey && provider.protocol !== 'ollama-native') {
      throw makeHttpError(400, '该 Provider 未配置 API Key，无法同步模型列表');
    }

    const start = Date.now();
    const discovered = await protocolListModels(provider, apiKey, opts);
    const latencyMs = Date.now() - start;

    const preset = getProviderPreset(provider.presetId);
    const presetPricing = new Map(
      (preset?.sampleModels || []).map((m) => [
        m.id.toLowerCase(),
        { inPrice: m.inputPricePer1M || 0, outPrice: m.outputPricePer1M || 0, ctx: m.contextWindow || 0 },
      ])
    );

    const existingRows = sqliteDb
      .prepare('SELECT id, model_id, source, input_price_per_1m, output_price_per_1m FROM model_catalog WHERE provider_id = ?')
      .all(provider.id);
    const existingByModelId = new Map(existingRows.map((r) => [r.model_id, r]));

    const ts = nowIso();
    let added = 0;
    let updated = 0;

    const insertStmt = sqliteDb.prepare(
      `INSERT INTO model_catalog (
        id, provider_id, model_id, label, enabled, source, context_window,
        tags_json, input_price_per_1m, output_price_per_1m, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateStmt = sqliteDb.prepare(
      `UPDATE model_catalog
       SET label = ?, context_window = CASE WHEN ? > 0 THEN ? ELSE context_window END,
           tags_json = ?, source = CASE WHEN source = 'manual' THEN 'manual' ELSE ? END,
           updated_at = ?
       WHERE id = ?`
    );

    const discoveredIds = new Set();
    for (const m of discovered) {
      discoveredIds.add(m.id);
      const existing = existingByModelId.get(m.id);
      const priceHint = presetPricing.get(m.id.toLowerCase()) || { inPrice: 0, outPrice: 0, ctx: 0 };
      const ctxWin = Number(m.contextWindow || priceHint.ctx || 0);
      const source = m.source || 'synced';

      if (existing) {
        updateStmt.run(
          m.label || m.id,
          ctxWin,
          ctxWin,
          JSON.stringify(m.tags || []),
          source,
          ts,
          existing.id
        );
        updated += 1;
      } else {
        insertStmt.run(
          generateCatalogId(),
          provider.id,
          m.id,
          m.label || m.id,
          source,
          ctxWin,
          JSON.stringify(m.tags || []),
          priceHint.inPrice,
          priceHint.outPrice,
          ts,
          ts
        );
        added += 1;
      }
    }

    // Prune stale previously-synced models removed upstream (preserve manual user-added entries)
    let removed = 0;
    if (discoveredIds.size > 0) {
      const delStmt = sqliteDb.prepare('DELETE FROM model_catalog WHERE id = ?');
      for (const row of existingRows) {
        if (row.source !== 'manual' && !discoveredIds.has(row.model_id)) {
          delStmt.run(row.id);
          removed += 1;
        }
      }
    }

    sqliteDb
      .prepare(
        `UPDATE model_providers
         SET last_test_status = 'ok', last_test_latency_ms = ?, last_test_error = '',
             last_tested_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(latencyMs, ts, ts, provider.id);

    const models = listProviderModels(provider.id, { includeDisabled: true });
    return {
      ok: true,
      providerId: provider.id,
      latencyMs,
      discoveredCount: discovered.length,
      added,
      updated,
      removed,
      total: models.length,
      models,
    };
  }

  function upsertCatalogModel(providerId, model = {}) {
    const provider = getProvider(providerId, { includeModels: false });
    if (!provider) {
      throw makeHttpError(404, `Provider 不存在: ${providerId}`);
    }
    const modelId = String(model.modelId ?? model.model_id ?? model.id ?? '').trim();
    if (!modelId || !SAFE_MODEL_ID_RE.test(modelId)) {
      throw makeHttpError(400, '模型 ID (modelId) 不能为空且仅允许合法模型标识字符');
    }

    const existing = sqliteDb
      .prepare('SELECT * FROM model_catalog WHERE provider_id = ? AND model_id = ? LIMIT 1')
      .get(provider.id, modelId);

    const label = String(model.label ?? existing?.label ?? modelId).trim().slice(0, 128) || modelId;
    const enabled =
      model.enabled !== undefined ? Boolean(model.enabled) : existing ? Boolean(existing.enabled) : true;
    const contextWindow =
      model.contextWindow !== undefined
        ? Math.max(0, Math.round(Number(model.contextWindow) || 0))
        : existing
          ? Number(existing.context_window || 0)
          : 0;
    const tags =
      model.tags !== undefined
        ? inferModelTags(modelId, Array.isArray(model.tags) ? model.tags : [], {
            presetId: provider.presetId,
            provider,
          })
        : existing
          ? parseJsonSafe(existing.tags_json, [])
          : inferModelTags(modelId, [], { presetId: provider.presetId, provider });
    const inputPrice =
      model.inputPricePer1M !== undefined
        ? Math.max(0, Number(model.inputPricePer1M) || 0)
        : existing
          ? Number(existing.input_price_per_1m || 0)
          : 0;
    const outputPrice =
      model.outputPricePer1M !== undefined
        ? Math.max(0, Number(model.outputPricePer1M) || 0)
        : existing
          ? Number(existing.output_price_per_1m || 0)
          : 0;
    const source = String(model.source || existing?.source || 'manual').trim().slice(0, 32);
    const rawUpstream =
      model.upstreamModelId !== undefined
        ? model.upstreamModelId
        : model.upstream_model_id !== undefined
          ? model.upstream_model_id
          : existing?.upstream_model_id ?? '';
    const upstreamModelId = String(rawUpstream || '').trim();
    if (upstreamModelId && !SAFE_MODEL_ID_RE.test(upstreamModelId)) {
      throw makeHttpError(400, '上游映射模型 ID (upstreamModelId) 包含非法字符');
    }
    const ts = nowIso();

    if (existing) {
      sqliteDb
        .prepare(
          `UPDATE model_catalog
           SET label = ?, enabled = ?, source = ?, context_window = ?,
               tags_json = ?, input_price_per_1m = ?, output_price_per_1m = ?,
               upstream_model_id = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          label,
          enabled ? 1 : 0,
          source,
          contextWindow,
          JSON.stringify(tags),
          inputPrice,
          outputPrice,
          upstreamModelId,
          ts,
          existing.id
        );
    } else {
      sqliteDb
        .prepare(
          `INSERT INTO model_catalog (
            id, provider_id, model_id, upstream_model_id, label, enabled, source, context_window,
            tags_json, input_price_per_1m, output_price_per_1m, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          generateCatalogId(),
          provider.id,
          modelId,
          upstreamModelId,
          label,
          enabled ? 1 : 0,
          source,
          contextWindow,
          JSON.stringify(tags),
          inputPrice,
          outputPrice,
          ts,
          ts
        );
    }

    invalidateQuotaCache();
    const row = sqliteDb
      .prepare('SELECT * FROM model_catalog WHERE provider_id = ? AND model_id = ? LIMIT 1')
      .get(provider.id, modelId);
    return mapCatalogRow(row);
  }

  function deleteCatalogModel(providerId, modelId) {
    const pid = String(providerId || '').trim();
    const mid = String(modelId || '').trim();
    if (!pid || !mid) return false;
    const res = sqliteDb
      .prepare('DELETE FROM model_catalog WHERE provider_id = ? AND (model_id = ? OR id = ?)')
      .run(pid, mid, mid);
    const deleted = Number(res?.changes || 0) > 0;
    if (deleted) invalidateQuotaCache();
    return deleted;
  }

  function getSlots() {
    const rows = sqliteDb.prepare('SELECT * FROM model_slots').all();
    const byId = new Map(rows.map((r) => [r.slot_id, r]));
    const providersById = new Map(
      listProviders({ includeDisabled: true, includeModels: false }).map((p) => [p.id, p])
    );

    const slots = {};
    for (const meta of MODEL_SLOTS_META) {
      const row = byId.get(meta.id);
      const rawFallbacks = parseJsonSafe(row?.fallbacks_json, []);
      const fallbacks = (Array.isArray(rawFallbacks) ? rawFallbacks : [])
        .filter((f) => f && f.providerId && f.modelId)
        .map((f) => ({
          providerId: String(f.providerId),
          modelId: String(f.modelId),
          providerName: providersById.get(String(f.providerId))?.name || '',
        }));
      const primaryPid = String(row?.primary_provider_id || '');
      const primaryMid = String(row?.primary_model_id || '');
      slots[meta.id] = {
        slotId: meta.id,
        name: meta.name,
        description: meta.description,
        primaryProviderId: primaryPid,
        primaryModelId: primaryMid,
        primaryProviderName: providersById.get(primaryPid)?.name || '',
        fallbacks,
        updatedAt: row?.updated_at || '',
      };
    }
    return slots;
  }

  function updateSlots(slotsPayload = {}) {
    if (!slotsPayload || typeof slotsPayload !== 'object') {
      throw makeHttpError(400, 'slots 配置不能为空');
    }

    const entries = [];
    if (Array.isArray(slotsPayload.slots)) {
      for (const item of slotsPayload.slots) {
        if (item && item.slotId) entries.push([String(item.slotId).trim(), item]);
      }
    } else {
      const sourceObj = slotsPayload.slots && typeof slotsPayload.slots === 'object' ? slotsPayload.slots : slotsPayload;
      for (const [k, v] of Object.entries(sourceObj)) {
        if (VALID_SLOTS.includes(k) && v && typeof v === 'object') {
          entries.push([k, v]);
        }
      }
    }

    if (entries.length === 0) {
      throw makeHttpError(400, `至少需要提供一个合法槽位 (${VALID_SLOTS.join(', ')})`);
    }

    const ts = nowIso();
    const stmt = sqliteDb.prepare(
      `INSERT INTO model_slots (
        slot_id, primary_provider_id, primary_model_id, fallbacks_json, updated_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(slot_id) DO UPDATE SET
        primary_provider_id = excluded.primary_provider_id,
        primary_model_id = excluded.primary_model_id,
        fallbacks_json = excluded.fallbacks_json,
        updated_at = excluded.updated_at`
    );

    for (const [slotId, cfg] of entries) {
      if (!VALID_SLOTS.includes(slotId)) {
        throw makeHttpError(400, `非法槽位 ID: ${slotId}`);
      }
      const primaryProviderId = String(cfg.primaryProviderId ?? cfg.primary_provider_id ?? '').trim();
      const primaryModelId = String(cfg.primaryModelId ?? cfg.primary_model_id ?? '').trim();
      const rawFallbacks = Array.isArray(cfg.fallbacks) ? cfg.fallbacks : [];
      const fallbacks = rawFallbacks
        .filter((f) => f && typeof f === 'object' && f.providerId && f.modelId)
        .slice(0, 8)
        .map((f) => ({
          providerId: String(f.providerId).trim(),
          modelId: String(f.modelId).trim(),
        }));
      stmt.run(slotId, primaryProviderId, primaryModelId, JSON.stringify(fallbacks), ts);
    }

    return getSlots();
  }

  // ============================================================================
  // Runtime Readiness, Target Resolution & Automatic Fallback Execution
  // ============================================================================

  function hasUsableCredentials(provider) {
    if (!provider || !provider.enabled || !provider.baseUrl) return false;
    if (provider.allowNoKey || provider.protocol === 'ollama-native') return true;
    return Boolean(resolveSecretValue(provider.apiKeyRef));
  }

  function isReady() {
    const enabled = listProviders({ includeDisabled: false, includeModels: false });
    return enabled.some((p) => hasUsableCredentials(p));
  }

  function resolveTarget({
    slot = 'balanced',
    providerId = '',
    modelId = '',
    requireVision = false,
    requireTools = false,
  } = {}) {
    const effectiveSlot =
      requireVision && (!slot || slot === 'balanced')
        ? 'vision'
        : VALID_SLOTS.includes(slot)
          ? slot
          : 'balanced';

    const enabledProviders = listProviders({ includeDisabled: false, includeModels: true });
    const prioritizedProviders = [...enabledProviders].sort(compareProvidersByTransportPriority);
    const providerById = new Map(enabledProviders.map((p) => [p.id, p]));
    const candidates = [];
    const seen = new Set();

    const tryAddCandidate = (pid, mid, { allowExhausted = false } = {}) => {
      const cleanPid = String(pid || '').trim();
      const cleanMid = String(mid || '').trim();
      if (!cleanPid || !cleanMid) return;
      const key = `${cleanPid}::${cleanMid}`;
      if (seen.has(key)) return;

      const provider = providerById.get(cleanPid);
      if (!provider || !provider.enabled || !provider.baseUrl) return;
      if (requireTools && !isProviderToolCapable(provider)) return;

      const apiKey = resolveSecretValue(provider.apiKeyRef);
      if (!apiKey && !provider.allowNoKey && provider.protocol !== 'ollama-native') return;

      const quotaStatus = providerQuotaStatus.get(cleanPid);
      const autoFallback = provider.quotaConfig?.autoFallbackOnExhausted !== false;
      if (!allowExhausted && autoFallback && quotaStatus === 'exhausted') {
        return;
      }

      const catalogMatch = (provider.models || []).find((m) => m.modelId === cleanMid);
      const upstreamModelId = String(catalogMatch?.upstreamModelId || '').trim() || cleanMid;

      seen.add(key);
      candidates.push({ provider, modelId: cleanMid, upstreamModelId, apiKey });
    };

    const explicitPid = String(providerId || '').trim();
    const explicitMid = String(modelId || '').trim();

    // 1) Explicit provider + model
    if (explicitPid && explicitMid) {
      tryAddCandidate(explicitPid, explicitMid, { allowExhausted: true });
    } else if (explicitMid) {
      // 2) Model ID specified without provider -> match catalog on enabled providers
      // Ranked by transport priority: OAuth > Direct API > Gateway > Local > CLI/ACP
      for (const p of prioritizedProviders) {
        if ((p.models || []).some((m) => m.enabled && m.modelId === explicitMid)) {
          tryAddCandidate(p.id, explicitMid);
        }
      }
      // If not found in catalog, still try highest-priority ready enabled provider
      if (candidates.length === 0) {
        for (const p of prioritizedProviders) {
          tryAddCandidate(p.id, explicitMid);
          if (candidates.length > 0) break;
        }
      }
    }

    // 3) Configured slot primary + fallbacks
    const slots = getSlots();
    const slotCfg = slots[effectiveSlot];
    if (slotCfg) {
      if (slotCfg.primaryProviderId && slotCfg.primaryModelId) {
        tryAddCandidate(slotCfg.primaryProviderId, slotCfg.primaryModelId);
      }
      for (const fb of slotCfg.fallbacks || []) {
        tryAddCandidate(fb.providerId, fb.modelId);
      }
    }

    // 4) Fallback to balanced slot if specialized slot was empty
    if (candidates.length === 0 && effectiveSlot !== 'balanced' && slots.balanced) {
      if (slots.balanced.primaryProviderId && slots.balanced.primaryModelId) {
        tryAddCandidate(slots.balanced.primaryProviderId, slots.balanced.primaryModelId);
      }
      for (const fb of slots.balanced.fallbacks || []) {
        tryAddCandidate(fb.providerId, fb.modelId);
      }
    }

    // 5) Last resort: any ready enabled provider (transport priority order) + first enabled catalog model
    if (candidates.length === 0) {
      for (const p of prioritizedProviders) {
        if (requireTools && !isProviderToolCapable(p)) continue;
        const enabledModels = (p.models || []).filter((m) => m.enabled);
        const preferred = requireVision
          ? enabledModels.find((m) => (m.tags || []).includes('vision')) || enabledModels[0]
          : requireTools
            ? enabledModels.find((m) => (m.tags || []).includes('tools')) || enabledModels[0]
            : enabledModels[0];
        if (preferred) {
          tryAddCandidate(p.id, preferred.modelId);
        }
      }
    }

    return {
      slot: effectiveSlot,
      requireVision: Boolean(requireVision),
      requireTools: Boolean(requireTools),
      candidates,
    };
  }

  async function chatCompletion(req = {}) {
    const resolved = resolveTarget({
      slot: req.slot,
      providerId: req.providerId,
      modelId: req.model || req.modelId,
      requireVision: req.requireVision,
      requireTools: Boolean(req.requireTools),
    });

    if (resolved.candidates.length === 0) {
      throw makeHttpError(
        503,
        '当前没有可用的模型 Provider 或槽位配置，请先在「模型网关」添加并启用至少一个 Provider'
      );
    }

    const attempted = [];
    let lastErr = null;

    for (let i = 0; i < resolved.candidates.length; i++) {
      const cand = resolved.candidates[i];
      attempted.push({ providerId: cand.provider.id, modelId: cand.modelId });
      try {
        const onRefreshed =
          cand.provider.protocol === 'openai-codex-oauth'
            ? (refreshedJson) =>
                updateProviderOAuthBundle(cand.provider.id, refreshedJson, {
                  invalidateQuota: false,
                  resetGuard: false,
                })
            : undefined;
        const result = await protocolChatCompletion(cand.provider, cand.apiKey, {
          ...req,
          model: cand.upstreamModelId || cand.modelId,
          ...(onRefreshed ? { onRefreshed } : {}),
        });
        return {
          ...result,
          model: cand.modelId,
          upstreamModel: cand.upstreamModelId || cand.modelId,
          providerId: cand.provider.id,
          providerName: cand.provider.name,
          protocol: cand.provider.protocol,
          slot: resolved.slot,
          attemptedProviders: attempted,
        };
      } catch (err) {
        lastErr = err;
        const hasNext = i + 1 < resolved.candidates.length;
        if (!hasNext || !isRetryableFallbackError(err)) {
          throw err;
        }
      }
    }

    throw lastErr || makeHttpError(502, '所有候选模型均调用失败');
  }

  async function streamCompletion(req = {}, onChunk = null) {
    const resolved = resolveTarget({
      slot: req.slot,
      providerId: req.providerId,
      modelId: req.model || req.modelId,
      requireVision: req.requireVision,
      requireTools: Boolean(req.requireTools),
    });

    if (resolved.candidates.length === 0) {
      throw makeHttpError(
        503,
        '当前没有可用的模型 Provider 或槽位配置，请先在「模型网关」添加并启用至少一个 Provider'
      );
    }

    const attempted = [];
    let lastErr = null;

    for (let i = 0; i < resolved.candidates.length; i++) {
      const cand = resolved.candidates[i];
      attempted.push({ providerId: cand.provider.id, modelId: cand.modelId });
      let emittedOutput = false;
      const wrappedOnChunk = (chunk) => {
        if (chunk && (chunk.type === 'content' || chunk.type === 'reasoning' || chunk.type === 'tool_call')) {
          emittedOutput = true;
        }
        if (typeof onChunk === 'function') {
          onChunk(chunk);
        }
      };

      try {
        const onRefreshed =
          cand.provider.protocol === 'openai-codex-oauth'
            ? (refreshedJson) =>
                updateProviderOAuthBundle(cand.provider.id, refreshedJson, {
                  invalidateQuota: false,
                  resetGuard: false,
                })
            : undefined;
        const result = await protocolStreamCompletion(
          cand.provider,
          cand.apiKey,
          { ...req, model: cand.upstreamModelId || cand.modelId, ...(onRefreshed ? { onRefreshed } : {}) },
          wrappedOnChunk
        );
        return {
          ...result,
          model: cand.modelId,
          upstreamModel: cand.upstreamModelId || cand.modelId,
          providerId: cand.provider.id,
          providerName: cand.provider.name,
          protocol: cand.provider.protocol,
          slot: resolved.slot,
          attemptedProviders: attempted,
        };
      } catch (err) {
        lastErr = err;
        const hasNext = i + 1 < resolved.candidates.length;
        // Only fall back to next candidate if no tokens were emitted to caller yet
        if (emittedOutput || !hasNext || !isRetryableFallbackError(err)) {
          throw err;
        }
      }
    }

    throw lastErr || makeHttpError(502, '所有候选流式模型均调用失败');
  }

  const COMPAT_KEY_VAULT_NAME = 'model-gateway/compat-api-key';
  const COMPAT_KEY_VAULT_REF = `vault://${COMPAT_KEY_VAULT_NAME}`;

  function getCompatApiKeys() {
    const keys = [];
    const seen = new Set();
    const pushKey = (raw) => {
      const k = String(raw || '').trim();
      if (k && !seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    };
    const envKey = config?.modelGatewayCompat?.apiKey || process.env.MODEL_GATEWAY_COMPAT_API_KEY || '';
    if (envKey) {
      for (const part of String(envKey).split(',')) {
        pushKey(part);
      }
    }
    const vaultKey = resolveSecretValue(COMPAT_KEY_VAULT_REF);
    if (vaultKey) pushKey(vaultKey);
    return keys;
  }

  function getCompatKeyInfo() {
    const envKey = String(config?.modelGatewayCompat?.apiKey || process.env.MODEL_GATEWAY_COMPAT_API_KEY || '').trim();
    const vaultKey = resolveSecretValue(COMPAT_KEY_VAULT_REF);
    const primary = envKey ? envKey.split(',')[0].trim() : vaultKey;
    return {
      configured: Boolean(envKey || vaultKey),
      hasEnvKey: Boolean(envKey),
      hasVaultKey: Boolean(vaultKey),
      keyCount: getCompatApiKeys().length,
      maskedHint: primary ? buildMaskedPreview(primary) : '',
    };
  }

  function rotateCompatApiKey(customKey = '') {
    const nextKey = String(customKey || '').trim() || `sk-kuro-${crypto.randomBytes(20).toString('hex')}`;
    if (nextKey.length < 12) {
      throw makeHttpError(400, '网关访问密钥长度至少需要 12 个字符');
    }
    if (typeof vault?.storeSystemSecret === 'function') {
      vault.storeSystemSecret(COMPAT_KEY_VAULT_NAME, nextKey, {
        label: 'Kuro Hub Outbound OpenAI-Compat Gateway Key',
        category: 'api_key',
        description: 'Bearer API Key for Kuro Hub OpenAI-compatible /v1/* gateway endpoints',
        source: 'model_gateway',
      });
    } else if (typeof vault?.upsertSecret === 'function') {
      vault.upsertSecret({
        keyName: COMPAT_KEY_VAULT_NAME,
        value: nextKey,
        label: 'Kuro Hub Outbound OpenAI-Compat Gateway Key',
        category: 'api_key',
        description: 'Bearer API Key for Kuro Hub OpenAI-compatible /v1/* gateway endpoints',
        source: 'model_gateway',
        actorRole: 'system',
        createdBy: 'system',
      });
    } else {
      fallbackSecretStore.set(COMPAT_KEY_VAULT_REF, nextKey);
    }
    return {
      apiKey: nextKey,
      keyInfo: getCompatKeyInfo(),
    };
  }

  function recordGatewayUsage({
    providerId = '',
    modelId = '',
    source = 'openai-compat',
    roleId = '',
    promptTokens = 0,
    completionTokens = 0,
    totalTokens = 0,
    cachedTokens = 0,
    latencyMs = 0,
    status = 'ok',
    createdAt = '',
  } = {}) {
    try {
      const toSafeInt = (v) => {
        const n = Math.round(Number(v) || 0);
        if (!Number.isFinite(n) || n < 0) return 0;
        return Math.min(n, 1_000_000_000);
      };
      const pTok = toSafeInt(promptTokens);
      const cTok = toSafeInt(completionTokens);
      const tTok = Math.max(pTok + cTok, toSafeInt(totalTokens));
      const cacheTok = toSafeInt(cachedTokens);
      const lat = toSafeInt(latencyMs);
      const cleanProviderId = String(providerId || '').trim().slice(0, 64);
      const cleanModelId = String(modelId || '').trim().slice(0, 160);
      const cleanSource = String(source || 'openai-compat').trim().slice(0, 64) || 'openai-compat';
      const cleanRoleId = String(roleId || '').trim().slice(0, 64);
      const cleanStatus = String(status || 'ok').trim().slice(0, 32) || 'ok';
      const ts = typeof createdAt === 'string' && createdAt.trim() ? createdAt.trim() : nowIso();
      const id = `mglog_${crypto.randomBytes(8).toString('hex')}`;

      sqliteDb
        .prepare(
          `INSERT INTO model_gateway_usage_logs (
            id, provider_id, model_id, source, role_id,
            prompt_tokens, completion_tokens, total_tokens, cached_tokens,
            latency_ms, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          cleanProviderId,
          cleanModelId,
          cleanSource,
          cleanRoleId,
          pTok,
          cTok,
          tTok,
          cacheTok,
          lat,
          cleanStatus,
          ts
        );
      invalidateQuotaCache();
      return { ok: true, id };
    } catch {
      return { ok: false, id: '' };
    }
  }

  function _syncProviderQuotaStatuses(providerCards = []) {
    for (const card of providerCards) {
      if (card?.providerId && card?.status) {
        providerQuotaStatus.set(card.providerId, card.status);
      }
    }
  }

  const manager = {
    getPresets: () => ({
      protocols: FIXED_WIRE_PROTOCOLS,
      slots: MODEL_SLOTS_META,
      presets: MODEL_PROVIDER_PRESETS,
    }),
    migrateLegacyGatewayConfig,
    listProviders,
    getProvider,
    upsertProvider,
    updateProviderOAuthBundle,
    refreshProviderOAuth,
    deleteProvider,
    testProvider,
    syncProviderModels,
    listProviderModels,
    upsertCatalogModel,
    deleteCatalogModel,
    getSlots,
    updateSlots,
    isReady,
    resolveTarget,
    chatCompletion,
    streamCompletion,
    recordGatewayUsage,
    resolveSecretValue,
    invalidateQuotaCache,
    getCompatApiKeys,
    getCompatKeyInfo,
    rotateCompatApiKey,
    getProviderTransportPriority,
    isProviderToolCapable,
    _syncProviderQuotaStatuses,
    getQuotas: ({ days = 30, forceRefresh = false } = {}) =>
      collectAllProviderQuotas({
        db: sqliteDb,
        registry: manager,
        vault,
        days,
        forceRefresh,
      }),
  };

  return manager;
}
