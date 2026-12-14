/**
 * HomeNet Hub — Dynamic Multi-Provider Model Gateway, 5-Slot Router &
 * Adaptive Quota Cards Dashboard Component.
 *
 * Strictly backed by `/api/model-gateway/*` real endpoints.
 * Zero plaintext key storage (Vault AES-256-GCM on server). Zero XSS.
 */

import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import {
  badgeHtml,
  confirmAction,
  esc,
  fmtDate,
  fmtRelative,
  safeUrl,
  toast,
} from '../components.js';

const MG_CSS_ID = 'kuro-model-gateway-css';
const MG_CSS_HREF = '/styles/model-gateway.css';

const CAPABILITY_TAGS = [
  { id: 'vision', label: 'vision' },
  { id: 'reasoning', label: 'reasoning' },
  { id: 'tools', label: 'tools' },
  { id: 'free', label: 'free' },
];

const PRESET_CATEGORIES = [
  { id: 'direct', label: '官方直连', desc: '厂商原生或官方 OpenAI 兼容 API' },
  { id: 'gateway', label: '自建聚合网关', desc: 'OpenRouter / SiliconFlow / LiteLLM / New-API / CLIProxyAPI' },
  { id: 'local', label: '本地运行', desc: 'Ollama / vLLM / SGLang / LM Studio 免密推理' },
  { id: 'custom', label: '自定义', desc: '任意支持 5 大标准协议的第三方接口或中转站' },
];

const QUOTA_MODES = [
  { id: 'local-metering', label: '本地计量与预算 (local-metering)' },
  { id: 'provider-balance-api', label: '厂商官方余额 API (provider-balance-api)' },
  { id: 'gateway-admin-api', label: '网关管理接口额度 (gateway-admin-api)' },
  { id: 'custom-http-quota', label: '自定义 HTTP 额度接口 (custom-http-quota)' },
  { id: 'extension-hook', label: '扩展 Hook 额度 (extension-hook)' },
];

const BALANCE_ADAPTERS = [
  { id: 'deepseek-balance', label: 'DeepSeek 官方余额 (deepseek-balance)' },
  { id: 'openrouter-credits', label: 'OpenRouter Credits (openrouter-credits)' },
  { id: 'siliconflow-info', label: '硅基流动账户余额 (siliconflow-info)' },
  { id: 'moonshot-balance', label: 'Moonshot Kimi 余额 (moonshot-balance)' },
];

const GATEWAY_ADAPTERS = [
  { id: 'litellm-key-info', label: 'LiteLLM /key/info (litellm-key-info)' },
  { id: 'newapi-self', label: 'New-API /api/user/self (newapi-self)' },
];

const ADMIN_EXTENSIONS = [
  { id: 'none', label: '无管理扩展 (none)' },
  { id: 'litellm-admin', label: 'LiteLLM 管理扩展 (litellm-admin)' },
  { id: 'newapi-admin', label: 'New-API / One-API 管理扩展 (newapi-admin)' },
];

const DEFAULT_PROTOCOLS = [
  { id: 'openai-chat', name: 'OpenAI Chat Completions', shortName: 'OpenAI Chat' },
  { id: 'openai-responses', name: 'OpenAI Responses API', shortName: 'OpenAI Responses' },
  { id: 'anthropic-messages', name: 'Anthropic Messages API', shortName: 'Anthropic' },
  { id: 'gemini-native', name: 'Google Gemini Native', shortName: 'Gemini Native' },
  { id: 'ollama-native', name: 'Ollama Native (Local)', shortName: 'Ollama' },
];

const DEFAULT_SLOTS_META = [
  { id: 'fast', name: '极速槽位 (Fast)', description: '日常闲聊、摘要、轻量翻译与快速响应' },
  { id: 'balanced', name: '均衡槽位 (Balanced)', description: '常规对话、编码、工具调用与综合分析默认主力' },
  { id: 'deep', name: '深度推理 (Deep)', description: '复杂架构设计、疑难排错与深度多步推理' },
  { id: 'vision', name: '视觉多模态 (Vision)', description: '图片理解、截图分析、OCR 与图文混合对话' },
  { id: 'triage', name: '后台分诊 (Triage)', description: '语义路由、标题生成、后台巡检与低成本批处理' },
];

const QUOTA_MODE_LABELS = {
  'local-metering': '本地计量',
  'provider-balance-api': '官方余额 API',
  'gateway-admin-api': '网关管理额度',
  'custom-http-quota': '自定义 HTTP',
  'extension-hook': '扩展 Hook',
};

const PRESET_MONOS = {
  openai: 'OA',
  anthropic: 'CL',
  gemini: 'GM',
  deepseek: 'DS',
  openrouter: 'OR',
  siliconflow: 'SF',
  groq: 'GQ',
  xai: 'xA',
  qwen: 'QW',
  moonshot: 'KM',
  zhipu: 'GL',
  volcengine: 'ARK',
  mistral: 'MS',
  ollama: 'OL',
  'cli-acp-bridge': 'ACP',
  lmstudio: 'LM',
  litellm: 'LL',
  newapi: 'NA',
  cliproxyapi: 'CP',
  vllm: 'VL',
  custom: 'CU',
};

const ADD_MODAL_CATEGORY_TABS = [
  { id: 'all', label: '全部' },
  { id: 'direct', label: '🔑 直接 API' },
  { id: 'gateway', label: '🌐 网关 / 聚合' },
  { id: 'local', label: '💻 CLI / 本地' },
  { id: 'custom', label: '⚙️ 自定义' },
];

function isPrivateHttpsUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!/^https:\/\//i.test(s)) return false;
  try {
    const host = new URL(s).hostname.toLowerCase();
    if (host === 'localhost' || host === '::1' || /^127\./.test(host)) return true;
    if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return true;
    if (host.endsWith('.local') || host.endsWith('.lan')) return true;
  } catch {
    return false;
  }
  return false;
}

function getProtocolShortName(protocolId, protocolsList = DEFAULT_PROTOCOLS) {
  const id = String(protocolId || 'openai-chat').trim().toLowerCase();
  const hit = (Array.isArray(protocolsList) ? protocolsList : DEFAULT_PROTOCOLS).find((p) => p.id === id);
  if (hit?.shortName) return hit.shortName;
  if (id === 'openai-chat') return 'OpenAI Chat';
  if (id === 'openai-responses') return 'OpenAI Responses';
  if (id === 'anthropic-messages') return 'Anthropic';
  if (id === 'gemini-native') return 'Gemini Native';
  if (id === 'ollama-native') return 'Ollama';
  return id;
}

function parseExtraModelIds(rawText = '') {
  const parts = String(rawText || '')
    .split(/[\s,，;；\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const id of parts) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function ensureModelGatewayStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(MG_CSS_ID)) return;
  const link = document.createElement('link');
  link.id = MG_CSS_ID;
  link.rel = 'stylesheet';
  const assetVer = window.__KURO_ASSET_MANIFEST__?.assets?.[MG_CSS_HREF] || '';
  link.href = assetVer ? `${MG_CSS_HREF}?v=${encodeURIComponent(assetVer)}` : MG_CSS_HREF;
  document.head.appendChild(link);
}

function fmtTokens(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtCurrencyAmount(amount, currency = 'USD') {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '—';
  const cur = String(currency || 'USD').trim().toUpperCase();
  const abs = Math.abs(num);
  const digits = abs > 0 && abs < 0.01 ? 4 : 2;
  const formatted = num.toFixed(digits);
  if (cur === 'USD' || cur === '$') return `$${formatted}`;
  if (cur === 'CNY' || cur === 'RMB' || cur === '¥') return `¥${formatted}`;
  return `${formatted} ${cur}`;
}

function fmtContextWin(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M ctx`;
  if (v >= 1_000) return `${Math.round(v / 1000)}K ctx`;
  return `${v} ctx`;
}

function getPresetBadgeCode(presetId = '', name = '') {
  const key = String(presetId || '').trim().toLowerCase();
  if (PRESET_MONOS[key]) return PRESET_MONOS[key];
  const clean = String(name || key || 'AI').replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '');
  return clean.slice(0, 2).toUpperCase() || 'AI';
}

function diagnoseProbeFailure(result = {}) {
  const rawErr = String(result.error || '连接探测失败');
  const code = String(result.errorCode || '').toUpperCase();
  const status = Number(result.statusCode || 0);
  const lower = rawErr.toLowerCase();

  if (status === 401 || status === 403 || code === 'MISSING_API_KEY' || /\b401\b|\b403\b|unauthorized|invalid.*key|authentication/i.test(rawErr)) {
    return {
      title: '认证失败 (401/403)',
      hint: '请检查 API Key 是否正确、有效，或对应协议头是否匹配。',
      raw: rawErr,
    };
  }
  if (status === 404 || /\b404\b|not found/i.test(rawErr)) {
    return {
      title: '接口路径不存在 (404)',
      hint: '请核对 Base URL（例如是否多写或漏写 /v1）以及所选线协议是否正确。',
      raw: rawErr,
    };
  }
  if (/cert|tls|ssl|self.?signed|unable_to_verify|depth_zero/i.test(lower) || /CERT/i.test(code)) {
    return {
      title: 'TLS 证书校验失败',
      hint: '如目标为局域网自签名 HTTPS 服务，可显式勾选「信任自签名 TLS 证书」后重试。',
      raw: rawErr,
    };
  }
  if (/timeout|timedout|abort|超时/i.test(lower) || code === 'ETIMEDOUT') {
    return {
      title: '连接超时',
      hint: '上游服务未在超时窗口内响应，请检查网络连通性、代理或防火墙规则。',
      raw: rawErr,
    };
  }
  if (/econnrefused|enotfound|ehostunreach/i.test(lower)) {
    return {
      title: '目标主机不可达',
      hint: '请确认服务端口已启动且地址可从本服务器访问。',
      raw: rawErr,
    };
  }
  return {
    title: '连接探测失败',
    hint: '',
    raw: rawErr,
  };
}

function createDraftFromPreset(preset) {
  const p = preset || {};
  return {
    isNew: true,
    id: '',
    presetId: p.id || 'custom',
    name: p.name || '新模型 Provider',
    enabled: true,
    protocol: p.protocol || 'openai-chat',
    baseUrl: p.defaultBaseUrl || '',
    apiKey: '',
    clearApiKey: false,
    hasApiKey: false,
    apiKeyPreview: '',
    tlsInsecure: false, // STRICT: always false by default
    allowNoKey: p.requiresApiKey === false || p.protocol === 'ollama-native',
    adminExtension: p.adminExtension || 'none',
    extraHeadersText: '',
    quotaConfig: {
      mode: p.defaultQuotaMode || 'local-metering',
      adapterId: p.defaultQuotaAdapterId || '',
      monthlyBudgetUsd: '',
      dailyBudgetUsd: '',
      warningThresholdPct: 80,
      autoFallbackOnExhausted: true,
      userId: '',
      extensionHookId: '',
      customUrl: '',
      method: 'GET',
      usedPath: '',
      totalPath: '',
      remainingPath: '',
      resetAtPath: '',
      unit: 'USD',
      authHeaderName: 'Authorization',
      authPrefix: 'Bearer ',
    },
    models: [],
    lastTestStatus: '',
    lastTestLatencyMs: 0,
    lastTestError: '',
    lastTestedAt: '',
  };
}

function createDraftFromProvider(prov) {
  const qc = prov?.quotaConfig && typeof prov.quotaConfig === 'object' ? prov.quotaConfig : {};
  const extraHeaders = prov?.extraHeaders && typeof prov.extraHeaders === 'object' ? prov.extraHeaders : {};
  const hasExtraHeaders = Object.keys(extraHeaders).length > 0;
  return {
    isNew: false,
    id: prov.id,
    presetId: prov.presetId || 'custom',
    name: prov.name || '',
    enabled: Boolean(prov.enabled),
    protocol: prov.protocol || 'openai-chat',
    baseUrl: prov.baseUrl || '',
    apiKey: '',
    clearApiKey: false,
    hasApiKey: Boolean(prov.hasApiKey),
    apiKeyPreview: prov.apiKeyPreview || '',
    tlsInsecure: Boolean(prov.tlsInsecure),
    allowNoKey: Boolean(prov.allowNoKey),
    adminExtension: prov.adminExtension || 'none',
    extraHeadersText: hasExtraHeaders ? JSON.stringify(extraHeaders, null, 2) : '',
    quotaConfig: {
      mode: qc.mode || 'local-metering',
      adapterId: qc.adapterId || '',
      monthlyBudgetUsd: qc.monthlyBudgetUsd !== undefined && qc.monthlyBudgetUsd !== null ? String(qc.monthlyBudgetUsd) : '',
      dailyBudgetUsd: qc.dailyBudgetUsd !== undefined && qc.dailyBudgetUsd !== null ? String(qc.dailyBudgetUsd) : '',
      warningThresholdPct: Number(qc.warningThresholdPct) || 80,
      autoFallbackOnExhausted: qc.autoFallbackOnExhausted !== false,
      userId: qc.userId || '',
      extensionHookId: qc.extensionHookId || '',
      customUrl: qc.customUrl || qc.url || '',
      method: qc.method || 'GET',
      usedPath: qc.usedPath || '',
      totalPath: qc.totalPath || '',
      remainingPath: qc.remainingPath || '',
      resetAtPath: qc.resetAtPath || '',
      unit: qc.unit || 'USD',
      authHeaderName: qc.authHeaderName || 'Authorization',
      authPrefix: qc.authPrefix !== undefined ? qc.authPrefix : 'Bearer ',
    },
    models: Array.isArray(prov.models) ? prov.models : [],
    lastTestStatus: prov.lastTestStatus || '',
    lastTestLatencyMs: Number(prov.lastTestLatencyMs || 0),
    lastTestError: prov.lastTestError || '',
    lastTestedAt: prov.lastTestedAt || '',
  };
}

function buildProviderPayloadFromDraft(draft) {
  let extraHeaders = {};
  const rawHeaders = String(draft.extraHeadersText || '').trim();
  if (rawHeaders) {
    let parsed;
    try {
      parsed = JSON.parse(rawHeaders);
    } catch {
      throw new Error('自定义请求头 (Extra Headers) 必须是合法的 JSON 对象');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('自定义请求头必须是键值对 JSON 对象，例如 {"X-Title":"Kuro Hub"}');
    }
    extraHeaders = parsed;
  }

  const qc = draft.quotaConfig || {};
  const mode = String(qc.mode || 'local-metering').trim();
  const quotaConfig = {
    mode,
    adapterId: String(qc.adapterId || '').trim(),
    warningThresholdPct: Math.max(1, Math.min(100, Number(qc.warningThresholdPct) || 80)),
    autoFallbackOnExhausted: Boolean(qc.autoFallbackOnExhausted),
  };

  const monthly = Number(qc.monthlyBudgetUsd);
  if (String(qc.monthlyBudgetUsd ?? '').trim() !== '' && Number.isFinite(monthly) && monthly > 0) {
    quotaConfig.monthlyBudgetUsd = monthly;
  }
  const daily = Number(qc.dailyBudgetUsd);
  if (String(qc.dailyBudgetUsd ?? '').trim() !== '' && Number.isFinite(daily) && daily > 0) {
    quotaConfig.dailyBudgetUsd = daily;
  }
  if (String(qc.userId || '').trim()) {
    quotaConfig.userId = String(qc.userId).trim();
  }
  if (mode === 'extension-hook' && String(qc.extensionHookId || '').trim()) {
    quotaConfig.extensionHookId = String(qc.extensionHookId).trim();
  }
  if (mode === 'custom-http-quota') {
    if (String(qc.customUrl || '').trim()) quotaConfig.customUrl = String(qc.customUrl).trim();
    if (String(qc.method || '').trim()) quotaConfig.method = String(qc.method).trim().toUpperCase();
    if (String(qc.usedPath || '').trim()) quotaConfig.usedPath = String(qc.usedPath).trim();
    if (String(qc.totalPath || '').trim()) quotaConfig.totalPath = String(qc.totalPath).trim();
    if (String(qc.remainingPath || '').trim()) quotaConfig.remainingPath = String(qc.remainingPath).trim();
    if (String(qc.resetAtPath || '').trim()) quotaConfig.resetAtPath = String(qc.resetAtPath).trim();
    if (String(qc.unit || '').trim()) quotaConfig.unit = String(qc.unit).trim();
    if (String(qc.authHeaderName || '').trim()) quotaConfig.authHeaderName = String(qc.authHeaderName).trim();
    if (qc.authPrefix !== undefined) quotaConfig.authPrefix = String(qc.authPrefix);
  }

  const payload = {
    name: String(draft.name || '').trim(),
    presetId: String(draft.presetId || 'custom').trim(),
    enabled: Boolean(draft.enabled),
    protocol: String(draft.protocol || 'openai-chat').trim(),
    baseUrl: String(draft.baseUrl || '').trim(),
    tlsInsecure: Boolean(draft.tlsInsecure),
    allowNoKey: Boolean(draft.allowNoKey),
    adminExtension: String(draft.adminExtension || 'none').trim(),
    extraHeaders,
    quotaConfig,
  };

  const trimmedKey = String(draft.apiKey || '').trim();
  if (draft.clearApiKey) {
    payload.clearApiKey = true;
  } else if (trimmedKey) {
    payload.apiKey = trimmedKey;
  }

  return payload;
}

/* ============================================================================
 * Export 1: Dynamic Provider Quota Cards Wall HTML (Reusable in agent-usage.js)
 * ============================================================================ */
export function renderDynamicQuotaWallHtml(quotaData = null, opts = {}) {
  const days = Number(quotaData?.days ?? opts.days ?? 30);
  const loading = Boolean(opts.loading);
  const error = String(opts.error || '');
  const showBreakdown = opts.showBreakdown !== false;

  if (loading && !quotaData) {
    return `
      <div class="mg-kpi-grid">
        <div class="mg-kpi-card"><div class="skeleton-row" style="width:52%;height:12px;"></div><div class="skeleton-row" style="width:74%;height:24px;margin-top:8px;"></div></div>
        <div class="mg-kpi-card"><div class="skeleton-row" style="width:52%;height:12px;"></div><div class="skeleton-row" style="width:74%;height:24px;margin-top:8px;"></div></div>
        <div class="mg-kpi-card"><div class="skeleton-row" style="width:52%;height:12px;"></div><div class="skeleton-row" style="width:74%;height:24px;margin-top:8px;"></div></div>
        <div class="mg-kpi-card"><div class="skeleton-row" style="width:52%;height:12px;"></div><div class="skeleton-row" style="width:74%;height:24px;margin-top:8px;"></div></div>
      </div>
      <div class="mg-quota-grid" style="margin-top:12px;">
        <div class="mg-quota-card"><div class="skeleton-row" style="width:60%;height:16px;"></div><div class="skeleton-row" style="width:100%;height:42px;margin-top:8px;"></div></div>
        <div class="mg-quota-card"><div class="skeleton-row" style="width:60%;height:16px;"></div><div class="skeleton-row" style="width:100%;height:42px;margin-top:8px;"></div></div>
      </div>
    `;
  }

  if (error && !quotaData) {
    return `
      <div class="mg-empty-wall">
        <div class="mg-empty-wall-title">无法获取实时模型额度与用量</div>
        <div class="mg-empty-wall-desc">${esc(error)}</div>
        <div style="display:flex;gap:8px;margin-top:6px;">
          <button type="button" class="btn btn-primary btn-sm" data-mg-refresh-quota="1">重试加载</button>
          <button type="button" class="btn btn-tonal btn-sm" data-mg-open-gateway="1">管理模型网关 →</button>
        </div>
      </div>
    `;
  }

  const summary = quotaData?.summary || {};
  const providers = Array.isArray(quotaData?.providers) ? quotaData.providers : [];
  const extensions = Array.isArray(quotaData?.extensions) ? quotaData.extensions : [];
  const breakdown = quotaData?.breakdown || {};
  const byModel = Array.isArray(breakdown.byModel) ? breakdown.byModel.slice(0, 8) : [];
  const byRole = Array.isArray(breakdown.byRole) ? breakdown.byRole.slice(0, 8) : [];

  const todayTokens = providers.reduce((acc, c) => acc + (Number(c?.localUsage?.todayTokens) || 0), 0);
  const todayCost = providers.reduce((acc, c) => acc + (Number(c?.localUsage?.todayCostUsd) || 0), 0);

  const kpiHtml = `
    <div class="mg-kpi-grid">
      <div class="mg-kpi-card">
        <div class="mg-kpi-label">近 ${days} 天总 Tokens</div>
        <div class="mg-kpi-value">${esc(fmtTokens(summary.totalTokens || 0))}</div>
        <div class="mg-kpi-sub mono">今日 ${esc(fmtTokens(todayTokens))} · 缓存命中 ${esc(fmtTokens(summary.totalCachedTokens || 0))}</div>
      </div>
      <div class="mg-kpi-card">
        <div class="mg-kpi-label">近 ${days} 天估算花费</div>
        <div class="mg-kpi-value">${esc(fmtCurrencyAmount(summary.totalEstimatedCostUsd || 0, 'USD'))}</div>
        <div class="mg-kpi-sub mono">今日估算 ${esc(fmtCurrencyAmount(todayCost, 'USD'))}</div>
      </div>
      <div class="mg-kpi-card">
        <div class="mg-kpi-label">近 ${days} 天请求次数</div>
        <div class="mg-kpi-value">${esc(String(Number(summary.totalRequests || 0)))}</div>
        <div class="mg-kpi-sub mono">输入 ${esc(fmtTokens(summary.totalPromptTokens || 0))} / 输出 ${esc(fmtTokens(summary.totalCompletionTokens || 0))}</div>
      </div>
      <div class="mg-kpi-card">
        <div class="mg-kpi-label">已启用模型 Provider</div>
        <div class="mg-kpi-value">${esc(String(Number(summary.enabledProviders || 0)))} <span style="font-size:13px;font-weight:600;color:var(--text-muted);">/ ${esc(String(Number(summary.totalProviders || 0)))}</span></div>
        <div class="mg-kpi-sub">
          健康 ${Number(summary.healthyCount || 0)}
          ${Number(summary.warningCount || 0) > 0 ? ` · 预警 ${Number(summary.warningCount)}` : ''}
          ${Number(summary.exhaustedCount || 0) > 0 ? ` · 耗尽 ${Number(summary.exhaustedCount)}` : ''}
          ${Number(summary.degradedCount || 0) > 0 ? ` · 异常 ${Number(summary.degradedCount)}` : ''}
        </div>
      </div>
    </div>
  `;

  if (providers.length === 0 && extensions.length === 0) {
    return `
      ${kpiHtml}
      <div class="mg-empty-wall">
        <div class="mg-empty-wall-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
        </div>
        <div class="mg-empty-wall-title">尚未配置已启用的模型 Provider</div>
        <div class="mg-empty-wall-desc">
          在「设置 → 模型网关」添加任意 OpenAI / Anthropic / Gemini / DeepSeek / Ollama / LiteLLM / New-API 服务商后，这里将实时呈现余额、预算水位与本地 Token 计量卡片。
        </div>
        <div style="margin-top:8px;">
          <button type="button" class="btn btn-primary btn-sm" data-mg-open-gateway="1">前往配置第一个模型 Provider →</button>
        </div>
      </div>
    `;
  }

  const renderStatusBadge = (status) => {
    if (status === 'exhausted') return badgeHtml('已耗尽', 'danger');
    if (status === 'warning') return badgeHtml('接近上限', 'warn');
    if (status === 'degraded') return badgeHtml('查询降级', 'warn');
    return badgeHtml('正常', 'ok');
  };

  const providerCardsHtml = providers
    .map((card) => {
      const status = String(card.status || 'healthy');
      const modeLabel = QUOTA_MODE_LABELS[card.mode] || card.mode || '本地计量';
      const cur = card.currency || card.unit || 'USD';
      const pct = card.percentUsed !== null && card.percentUsed !== undefined && Number.isFinite(Number(card.percentUsed))
        ? Math.max(0, Math.min(100, Number(card.percentUsed)))
        : null;
      const fillTone = pct !== null && pct >= 100 || status === 'exhausted'
        ? 'tone-danger'
        : pct !== null && pct >= 80 || status === 'warning'
          ? 'tone-warn'
          : 'tone-ok';

      let mainMetricHtml = '';
      if (card.remaining !== null && card.remaining !== undefined && card.total === null) {
        // Pure balance mode (DeepSeek / SiliconFlow / Moonshot)
        mainMetricHtml = `
          <div class="mg-quota-metric">
            <div>
              <div class="mg-quota-main-val ${fillTone}">${esc(fmtCurrencyAmount(card.remaining, cur))}</div>
              <div class="mg-quota-main-sub">账户可用余额 (${esc(cur)})</div>
            </div>
            ${
              card.localUsage?.estimatedCostUsd > 0
                ? `<div class="mg-quota-main-sub">本地估算 ${esc(fmtCurrencyAmount(card.localUsage.estimatedCostUsd, 'USD'))}</div>`
                : ''
            }
          </div>
        `;
      } else if (pct !== null && card.total !== null && card.total !== undefined) {
        // Progress bar mode (Budget / OpenRouter / LiteLLM / New-API / Custom HTTP)
        const periodTag = card.budgetPeriod === 'daily' ? '今日预算' : card.budgetPeriod === 'monthly' ? '本月预算' : '总额度';
        mainMetricHtml = `
          <div class="mg-quota-metric">
            <div>
              <div class="mg-quota-main-val ${fillTone}">
                ${card.remaining !== null && card.remaining !== undefined ? esc(fmtCurrencyAmount(card.remaining, cur)) : `${pct.toFixed(1)}%`}
              </div>
              <div class="mg-quota-main-sub">
                ${card.remaining !== null && card.remaining !== undefined ? `剩余 · ${esc(periodTag)}` : `已用占比 · ${esc(periodTag)}`}
              </div>
            </div>
            <div class="mg-quota-main-sub">${esc(fmtCurrencyAmount(card.used ?? 0, cur))} / ${esc(fmtCurrencyAmount(card.total, cur))}</div>
          </div>
          <div class="mg-progress-wrap">
            <div class="mg-progress-track">
              <div class="mg-progress-fill ${fillTone}" style="width:${pct.toFixed(1)}%;"></div>
            </div>
            <div class="mg-progress-labels">
              <span>已使用 ${pct.toFixed(1)}%</span>
              <span>${card.resetAt ? `重置: ${esc(fmtDate(card.resetAt))}` : `水位 ${status === 'exhausted' ? '已满' : status === 'warning' ? '预警' : '健康'}`}</span>
            </div>
          </div>
        `;
      } else {
        // Local metering without hard budget cap (or spend-only gateway)
        const spendVal = card.used !== null && card.used !== undefined ? card.used : (card.localUsage?.estimatedCostUsd || 0);
        mainMetricHtml = `
          <div class="mg-quota-metric">
            <div>
              <div class="mg-quota-main-val">${esc(fmtCurrencyAmount(spendVal, cur))}</div>
              <div class="mg-quota-main-sub">${card.mode === 'local-metering' ? `近 ${days} 天本地计量（未设硬上限）` : '远端累计消费'}</div>
            </div>
            <div class="mg-quota-main-sub">${esc(fmtTokens(card.localUsage?.totalTokens || 0))} tok</div>
          </div>
        `;
      }

      return `
        <article class="mg-quota-card status-${esc(status)}">
          <div class="mg-quota-head">
            <div class="mg-quota-title-col">
              <div class="mg-quota-name" title="${esc(card.providerName)}">${esc(card.providerName || card.providerId)}</div>
              <div class="mg-quota-chips">
                <span class="mg-proto-tag proto-${esc(card.protocol || 'openai-chat')}">${esc(card.protocol || 'openai-chat')}</span>
                <span class="mg-mode-chip">${esc(modeLabel)}</span>
              </div>
            </div>
            ${renderStatusBadge(status)}
          </div>

          ${mainMetricHtml}

          ${card.error ? `<div class="mg-quota-err">⚠ ${esc(card.error)}</div>` : ''}

          <div class="mg-quota-foot">
            <span class="mg-quota-local-stats">
              <span>${esc(String(Number(card.localUsage?.requests || 0)))} 次请求</span>
              <span>今日 ${esc(fmtTokens(card.localUsage?.todayTokens || 0))} tok</span>
            </span>
            <span title="${esc(card.fetchedAt || '')}">同步于 ${esc(card.fetchedAt ? fmtRelative(card.fetchedAt) : '刚刚')}</span>
          </div>
        </article>
      `;
    })
    .join('');

  const extensionCardsHtml = extensions.length
    ? `
      <div class="mg-card">
        <div class="mg-card-head">
          <div class="mg-card-title-group">
            <h3 class="mg-card-title">扩展额度监控源</h3>
            <div class="mg-card-sub">来自后端已注册的 Pluggable Quota Extension Hooks</div>
          </div>
        </div>
        <div class="mg-quota-grid">
          ${extensions
            .map((ext) => {
              const st = String(ext.status || 'healthy');
              const d = ext.data || {};
              const pct = d.percentUsed !== null && d.percentUsed !== undefined && Number.isFinite(Number(d.percentUsed))
                ? Math.max(0, Math.min(100, Number(d.percentUsed)))
                : null;
              const fillTone = pct !== null && pct >= 100 || st === 'exhausted'
                ? 'tone-danger'
                : pct !== null && pct >= 80 || st === 'warning'
                  ? 'tone-warn'
                  : 'tone-ok';
              return `
                <article class="mg-quota-card status-${esc(st)}">
                  <div class="mg-quota-head">
                    <div class="mg-quota-title-col">
                      <div class="mg-quota-name">${esc(ext.name || ext.id)}</div>
                      <div class="mg-quota-chips">
                        <span class="mg-mode-chip">${esc(ext.category || 'extension')}</span>
                      </div>
                    </div>
                    ${renderStatusBadge(st)}
                  </div>
                  ${
                    pct !== null
                      ? `
                    <div class="mg-progress-wrap">
                      <div class="mg-progress-track"><div class="mg-progress-fill ${fillTone}" style="width:${pct.toFixed(1)}%;"></div></div>
                      <div class="mg-progress-labels">
                        <span>已用 ${pct.toFixed(1)}%</span>
                        <span>${d.remaining !== undefined && d.remaining !== null ? `剩余 ${esc(String(d.remaining))} ${esc(d.unit || '')}` : ''}</span>
                      </div>
                    </div>
                  `
                      : ext.description
                        ? `<div class="mg-card-sub">${esc(ext.description)}</div>`
                        : ''
                  }
                  ${ext.error ? `<div class="mg-quota-err">⚠ ${esc(ext.error)}</div>` : ''}
                  <div class="mg-quota-foot">
                    <span class="mono">${esc(ext.id)}</span>
                    <span>同步于 ${esc(ext.fetchedAt ? fmtRelative(ext.fetchedAt) : '刚刚')}</span>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      </div>
    `
    : '';

  const breakdownHtml =
    showBreakdown && (byModel.length > 0 || byRole.length > 0)
      ? `
      <div class="mg-breakdown-grid">
        <div class="mg-card">
          <div class="mg-card-head">
            <div class="mg-card-title-group">
              <h3 class="mg-card-title">按模型用量分布</h3>
              <div class="mg-card-sub">近 ${days} 天真实聊天计量（Top ${byModel.length}）</div>
            </div>
          </div>
          ${
            byModel.length === 0
              ? `<div class="mg-card-sub">暂无模型用量记录</div>`
              : `
            <table class="mg-breakdown-table">
              <thead><tr><th>模型 ID</th><th class="num">请求</th><th class="num">Tokens</th><th class="num">估算花费</th></tr></thead>
              <tbody>
                ${byModel
                  .map(
                    (m) => `
                  <tr>
                    <td class="mono" style="word-break:break-all;">${esc(m.modelId)}</td>
                    <td class="num">${esc(String(Number(m.requests || 0)))}</td>
                    <td class="num">${esc(fmtTokens(m.totalTokens || 0))}</td>
                    <td class="num">${esc(fmtCurrencyAmount(m.estimatedCostUsd || 0, 'USD'))}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          `
          }
        </div>

        <div class="mg-card">
          <div class="mg-card-head">
            <div class="mg-card-title-group">
              <h3 class="mg-card-title">按角色用量分布</h3>
              <div class="mg-card-sub">近 ${days} 天各协同角色消耗统计</div>
            </div>
          </div>
          ${
            byRole.length === 0
              ? `<div class="mg-card-sub">暂无角色用量记录</div>`
              : `
            <table class="mg-breakdown-table">
              <thead><tr><th>角色</th><th class="num">请求</th><th class="num">Tokens</th><th class="num">估算花费</th></tr></thead>
              <tbody>
                ${byRole
                  .map(
                    (r) => `
                  <tr>
                    <td>${esc(r.roleName || r.roleId)}</td>
                    <td class="num">${esc(String(Number(r.requests || 0)))}</td>
                    <td class="num">${esc(fmtTokens(r.totalTokens || 0))}</td>
                    <td class="num">${esc(fmtCurrencyAmount(r.estimatedCostUsd || 0, 'USD'))}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          `
          }
        </div>
      </div>
    `
      : '';

  return `
    ${kpiHtml}
    <div class="mg-quota-grid">
      ${providerCardsHtml}
    </div>
    ${extensionCardsHtml}
    ${breakdownHtml}
  `;
}

/* ============================================================================
 * Export 2: Unified 2-Step「添加 Provider / 模型」Modal (Reusable Everywhere)
 * ============================================================================ */
export function openAddProviderModal(options = {}) {
  if (typeof document === 'undefined') return null;
  ensureModelGatewayStyles();

  // Close any previously open instance cleanly
  const prevBackdrop = document.getElementById('mgAddProviderModalBackdrop');
  if (prevBackdrop) {
    if (typeof prevBackdrop.__mgCleanup === 'function') {
      prevBackdrop.__mgCleanup();
    } else {
      prevBackdrop.remove();
    }
  }

  let closed = false;
  let step = 1; // 1 = preset chooser, 2 = configure & create
  let loadingPresets = !(Array.isArray(options.presets) && options.presets.length > 0);
  let loadError = '';
  let presets = Array.isArray(options.presets) ? [...options.presets] : [];
  let protocols =
    Array.isArray(options.protocols) && options.protocols.length > 0
      ? [...options.protocols]
      : [...DEFAULT_PROTOCOLS];

  let activeCategory = 'all';
  let searchQuery = '';

  let selectedPreset = null;
  let draft = null;
  let tlsTouched = false;
  let showSecret = false;
  let checkedSampleIds = new Set();
  let extraModelsText = '';
  let syncAfterCreate = true;
  let testing = false;
  let submitting = false;
  let probeResult = null;

  const safeGwConsoleUrl = options.gatewayConsoleUrl ? safeUrl(options.gatewayConsoleUrl) : '';
  const hasLegacyHandler = typeof options.onOpenLegacyLiteLLMForm === 'function';

  const backdrop = document.createElement('div');
  backdrop.id = 'mgAddProviderModalBackdrop';
  backdrop.className = 'mg-add-modal-backdrop';
  backdrop.innerHTML = `<div class="mg-add-modal" role="dialog" aria-modal="true" aria-labelledby="mgAddModalTitle"></div>`;
  const modalEl = backdrop.querySelector('.mg-add-modal');
  document.body.appendChild(backdrop);

  function close() {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
    if (typeof options.onClose === 'function') {
      try {
        options.onClose();
      } catch {
        // ignore callback error
      }
    }
  }
  backdrop.__mgCleanup = close;

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!submitting) close();
    }
  }
  window.addEventListener('keydown', onKeyDown);

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && !submitting) close();
  });

  function selectPreset(preset) {
    selectedPreset = preset || {
      id: 'custom',
      name: '自定义厂商 / 网关',
      category: 'custom',
      protocol: 'openai-chat',
      defaultBaseUrl: '',
      requiresApiKey: true,
      sampleModels: [],
    };
    draft = createDraftFromPreset(selectedPreset);
    draft.tlsInsecure = isPrivateHttpsUrl(draft.baseUrl);
    tlsTouched = false;
    showSecret = false;
    const samples = Array.isArray(selectedPreset.sampleModels) ? selectedPreset.sampleModels : [];
    checkedSampleIds = new Set(samples.map((m) => m.id).filter(Boolean));
    extraModelsText = '';
    syncAfterCreate = true;
    testing = false;
    submitting = false;
    probeResult = null;
    step = 2;
    render();
    requestAnimationFrame(() => {
      if (closed) return;
      const focusTarget =
        !draft.baseUrl
          ? '#mgWizBaseUrl'
          : draft.allowNoKey || draft.protocol === 'ollama-native'
            ? '#mgWizName'
            : '#mgWizApiKey';
      modalEl.querySelector(focusTarget)?.focus();
    });
  }

  function getFilteredPresets() {
    const q = String(searchQuery || '').trim().toLowerCase();
    return presets.filter((p) => {
      if (activeCategory !== 'all' && p.category !== activeCategory) return false;
      if (!q) return true;
      const sampleHit = Array.isArray(p.sampleModels)
        ? p.sampleModels.some(
            (m) =>
              String(m.id || '').toLowerCase().includes(q) ||
              String(m.label || '').toLowerCase().includes(q)
          )
        : false;
      return (
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.id || '').toLowerCase().includes(q) ||
        String(p.description || '').toLowerCase().includes(q) ||
        String(p.protocol || '').toLowerCase().includes(q) ||
        getProtocolShortName(p.protocol, protocols).toLowerCase().includes(q) ||
        sampleHit
      );
    });
  }

  function renderPresetCardsHtml() {
    if (loadingPresets) {
      return `
        <div class="mg-wiz-grid">
          <div class="mg-wiz-preset-card"><div class="skeleton-row" style="width:62%;height:16px;"></div><div class="skeleton-row" style="width:94%;height:30px;margin-top:6px;"></div></div>
          <div class="mg-wiz-preset-card"><div class="skeleton-row" style="width:55%;height:16px;"></div><div class="skeleton-row" style="width:88%;height:30px;margin-top:6px;"></div></div>
          <div class="mg-wiz-preset-card"><div class="skeleton-row" style="width:68%;height:16px;"></div><div class="skeleton-row" style="width:90%;height:30px;margin-top:6px;"></div></div>
        </div>
      `;
    }

    if (loadError) {
      return `
        <div class="mg-wiz-empty">
          <div style="font-weight:700;color:var(--danger-text);margin-bottom:6px;">加载厂商预设失败：${esc(loadError)}</div>
          <button type="button" class="btn btn-primary btn-sm" id="mgWizRetryPresets">重试加载</button>
        </div>
      `;
    }

    const list = getFilteredPresets();
    if (list.length === 0) {
      return `
        <div class="mg-wiz-empty">
          <div>没有匹配 “${esc(searchQuery)}” 的厂商或模型预设</div>
          <div style="margin-top:10px;">
            <button type="button" class="btn btn-tonal btn-sm" data-wiz-pick-custom="1">直接使用自定义协议接入 →</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="mg-wiz-grid">
        ${list
          .map((p) => {
            const samples = Array.isArray(p.sampleModels) ? p.sampleModels : [];
            const protoShort = getProtocolShortName(p.protocol, protocols);
            let samplePillHtml = '';
            if (samples.length > 0) {
              const previewNames = samples
                .slice(0, 2)
                .map((m) => m.id)
                .filter(Boolean)
                .join(' · ');
              const suffix = samples.length > 2 ? ` 等 ${samples.length} 个预设模型` : ` · ${samples.length} 个预设模型`;
              samplePillHtml = `<span class="mg-wiz-sample-pill" title="${esc(samples.map((m) => m.id).join(', '))}">${esc(previewNames)}${esc(suffix)}</span>`;
            } else {
              samplePillHtml = `<span class="mg-wiz-sample-pill">自动同步上游 /v1/models</span>`;
            }

            return `
              <button type="button" class="mg-wiz-preset-card" data-wiz-preset="${esc(p.id)}">
                <div class="mg-wiz-preset-head">
                  <span class="mg-provider-avatar" data-tone="${esc(p.category || 'custom')}">${esc(getPresetBadgeCode(p.id, p.name))}</span>
                  <div class="mg-wiz-preset-title-col">
                    <div class="mg-wiz-preset-name" title="${esc(p.name)}">${esc(p.name)}</div>
                    <div class="mg-wiz-preset-badges">
                      <span class="mg-proto-tag proto-${esc(p.protocol)}">${esc(protoShort)}</span>
                      ${p.requiresApiKey === false ? `<span class="mg-mode-chip">免 Key</span>` : ''}
                      ${p.defaultQuotaMode === 'provider-balance-api' ? `<span class="mg-mode-chip">官方余额</span>` : ''}
                      ${p.defaultQuotaMode === 'gateway-admin-api' ? `<span class="mg-mode-chip">网关额度</span>` : ''}
                    </div>
                  </div>
                </div>
                <div class="mg-wiz-preset-desc">${esc(p.description || '')}</div>
                <div class="mg-wiz-preset-samples">${samplePillHtml}</div>
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderWizardProbeHtml() {
    if (!probeResult) return '';
    if (probeResult.ok) {
      const sampleNames = Array.isArray(probeResult.sampleModels)
        ? probeResult.sampleModels.slice(0, 5).map((m) => m.id || m.label).filter(Boolean).join(', ')
        : '';
      return `
        <div class="mg-probe-banner ok" role="status">
          <div>
            <div class="mg-probe-title">
              <span>✓ 连接成功</span>
              <span class="mono">${esc(String(probeResult.latencyMs ?? 0))} ms</span>
              <span>· 发现 ${esc(String(Number(probeResult.modelCount || 0)))} 个上游模型</span>
            </div>
            ${sampleNames ? `<div class="mg-probe-detail mono">示例：${esc(sampleNames)}${probeResult.modelCount > 5 ? ' …' : ''}</div>` : ''}
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="mgWizDismissProbe" aria-label="关闭诊断">×</button>
        </div>
      `;
    }
    const diag = diagnoseProbeFailure(probeResult);
    return `
      <div class="mg-probe-banner error" role="alert">
        <div>
          <div class="mg-probe-title">
            <span>✕ ${esc(diag.title)}</span>
            ${probeResult.latencyMs ? `<span class="mono">${esc(String(probeResult.latencyMs))} ms</span>` : ''}
          </div>
          <div class="mg-probe-detail">${esc(diag.raw)}</div>
          ${diag.hint ? `<div class="mg-probe-detail">建议：${esc(diag.hint)}</div>` : ''}
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="mgWizDismissProbe" aria-label="关闭诊断">×</button>
      </div>
    `;
  }

  function renderStep1BodyHtml() {
    const counts = { all: presets.length, direct: 0, gateway: 0, local: 0, custom: 0 };
    for (const p of presets) {
      if (counts[p.category] !== undefined) counts[p.category] += 1;
    }

    return `
      <div class="mg-wiz-toolbar">
        <div class="mg-wiz-tabs" role="tablist" aria-label="接入方式分类">
          ${ADD_MODAL_CATEGORY_TABS.map(
            (tab) => `
            <button type="button" role="tab" class="mg-wiz-tab ${activeCategory === tab.id ? 'active' : ''}" data-wiz-cat="${esc(tab.id)}" aria-selected="${activeCategory === tab.id}">
              <span>${esc(tab.label)}</span>
              ${!loadingPresets ? `<span class="mg-wiz-tab-cnt">${counts[tab.id] ?? 0}</span>` : ''}
            </button>
          `
          ).join('')}
        </div>
        <div class="mg-wiz-search-wrap">
          <span class="mg-wiz-search-ico" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>
          </span>
          <input
            type="search"
            class="mg-wiz-search"
            id="mgWizSearchInput"
            value="${esc(searchQuery)}"
            placeholder="搜索厂商或模型，如 OpenAI / Claude / DeepSeek / CLI / Ollama..."
            autocomplete="off"
          />
        </div>
      </div>
      <div id="mgWizGridHost">
        ${renderPresetCardsHtml()}
      </div>
    `;
  }

  function renderStep2BodyHtml() {
    if (!draft || !selectedPreset) return '';
    const samples = Array.isArray(selectedPreset.sampleModels) ? selectedPreset.sampleModels : [];
    const protoShort = getProtocolShortName(draft.protocol, protocols);
    const keyOptional = Boolean(draft.allowNoKey || draft.protocol === 'ollama-native');

    return `
      <div class="mg-wiz-step2-bar">
        <button type="button" class="btn btn-ghost btn-sm" id="mgWizBackStep1" ${submitting ? 'disabled' : ''}>← 换一个厂商</button>
        <div class="mg-wiz-selected-meta">
          <span class="mg-provider-avatar" data-tone="${esc(selectedPreset.category || 'custom')}">${esc(getPresetBadgeCode(selectedPreset.id, selectedPreset.name))}</span>
          <div style="min-width:0;">
            <div style="font-size:13.5px;font-weight:700;color:var(--text-primary);">${esc(selectedPreset.name)}</div>
            <div style="display:flex;align-items:center;gap:6px;margin-top:2px;">
              <span class="mg-proto-tag proto-${esc(draft.protocol)}">${esc(protoShort)}</span>
              ${selectedPreset.requiresApiKey === false ? `<span class="mg-mode-chip">免 Key</span>` : ''}
            </div>
          </div>
        </div>
      </div>

      ${
        selectedPreset.id === 'cli-acp-bridge'
          ? `
        <div class="mg-wiz-cli-tip">
          <span style="font-size:15px;line-height:1.2;">💻</span>
          <div>
            <strong>本地 CLI / ACP OpenAI 兼容桥接</strong>：直接连接本机或局域网启动的 OpenAI 兼容桥接端点（如 <span class="mono">agy acp</span> / <span class="mono">codex</span> / <span class="mono">claude</span> / <span class="mono">opencode</span> 或本地代理，默认 <span class="mono">http://127.0.0.1:8788/v1</span>）。默认无需 API Key，可在下方勾选推荐标识、追加任意自定义 Model ID，或由上游 <span class="mono">/v1/models</span> 自动拉取。
          </div>
        </div>
      `
          : ''
      }

      <div class="mg-vault-note">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        <span>API Key 将通过后端 AES-256-GCM Vault 加密入库，绝不明文存储或回传前端。</span>
      </div>

      ${renderWizardProbeHtml()}

      <form id="mgWizConfigForm" autocomplete="off" style="display:flex;flex-direction:column;gap:13px;">
        <div class="mg-form-grid">
          <div class="mg-field">
            <label class="mg-label" for="mgWizName">显示名称 *</label>
            <input class="mg-input" id="mgWizName" type="text" required maxlength="80" value="${esc(draft.name)}" placeholder="例如：OpenAI 官方 / 本地 CLI 桥接" />
          </div>

          <div class="mg-field">
            <label class="mg-label" for="mgWizProtocol">线协议 (Wire Protocol)</label>
            <select class="mg-select mono" id="mgWizProtocol">
              ${protocols
                .map(
                  (p) =>
                    `<option value="${esc(p.id)}" ${draft.protocol === p.id ? 'selected' : ''}>${esc(p.shortName || p.name)} (${esc(p.id)})</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="mg-field is-full">
            <label class="mg-label" for="mgWizBaseUrl">
              <span>API Base URL *</span>
              <span class="mg-label-hint mono">自动规范化路径，避免重复 /v1</span>
            </label>
            <input class="mg-input mono" id="mgWizBaseUrl" type="url" required value="${esc(draft.baseUrl)}" placeholder="https://api.openai.com/v1" spellcheck="false" />
          </div>

          <div class="mg-field is-full">
            <div class="mg-label">
              <label for="mgWizApiKey">
                API Key
                <span class="mg-label-hint">${keyOptional ? '· 当前配置允许免密钥（可选）' : '· 将写入 AES-256-GCM Vault'}</span>
              </label>
            </div>
            <div class="mg-secret-row">
              <input
                class="mg-input mono"
                id="mgWizApiKey"
                type="${showSecret ? 'text' : 'password'}"
                autocomplete="new-password"
                spellcheck="false"
                value="${esc(draft.apiKey)}"
                placeholder="${keyOptional ? '本地服务 / CLI 桥接通常可留空' : '粘贴 API Key (sk-...)'}"
              />
              <button type="button" class="btn btn-tonal btn-sm" id="mgWizToggleSecret">${showSecret ? '隐藏' : '显示'}</button>
            </div>
          </div>

          <div class="mg-field is-full">
            <div class="mg-check-row">
              <label class="mg-check">
                <input type="checkbox" id="mgWizAllowNoKey" ${draft.allowNoKey ? 'checked' : ''} />
                <span>允许无 API Key（本地 Ollama / CLI 桥接 / vLLM）</span>
              </label>
              <label class="mg-check">
                <input type="checkbox" id="mgWizTlsInsecure" ${draft.tlsInsecure ? 'checked' : ''} />
                <span>信任自签名 TLS 证书（局域网私有 HTTPS 自动勾选）</span>
              </label>
            </div>
          </div>
        </div>

        <div class="mg-wiz-models-box">
          <div class="mg-wiz-models-head">
            <span class="mg-subbox-title">初始模型与上游同步</span>
            ${
              samples.length > 0
                ? `<button type="button" class="btn btn-ghost btn-sm" id="mgWizToggleAllSamples">${checkedSampleIds.size === samples.length ? '取消全选' : '全选推荐模型'} (${checkedSampleIds.size}/${samples.length})</button>`
                : `<span class="mg-label-hint">该预设默认通过上游接口拉取模型</span>`
            }
          </div>

          ${
            samples.length > 0
              ? `
            <div class="mg-wiz-chip-grid" id="mgWizSampleChips">
              ${samples
                .map((m) => {
                  const isChecked = checkedSampleIds.has(m.id);
                  return `
                    <button
                      type="button"
                      class="mg-wiz-model-chip ${isChecked ? 'checked' : ''}"
                      data-wiz-sample-id="${esc(m.id)}"
                      aria-pressed="${isChecked}"
                      title="${esc(m.label || m.id)}"
                    >
                      <span class="mg-wiz-model-chip-check">${isChecked ? '✓' : '+'}</span>
                      <span>${esc(m.id)}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          `
              : ''
          }

          <div class="mg-field">
            <label class="mg-label" for="mgWizExtraModels">
              <span>追加自定义模型 ID（可选，逗号分隔）</span>
            </label>
            <input
              class="mg-input mono"
              id="mgWizExtraModels"
              type="text"
              value="${esc(extraModelsText)}"
              placeholder="例如：gpt-4.1-mini, deepseek-r1, my-custom-model"
              spellcheck="false"
            />
          </div>

          <label class="mg-check">
            <input type="checkbox" id="mgWizSyncAfterCreate" ${syncAfterCreate ? 'checked' : ''} />
            <span>创建后立即从上游拉取完整模型列表（/v1/models）</span>
          </label>
        </div>
      </form>
    `;
  }

  function renderFooterHtml() {
    if (step === 1) {
      return `
        <div class="mg-add-modal-foot-left">
          ${
            safeGwConsoleUrl || hasLegacyHandler
              ? `
            <div class="mg-add-modal-shortcut">
              ${
                safeGwConsoleUrl
                  ? `<span>需要直接修改 LiteLLM 网关路由？打开</span><a class="mg-add-modal-link" href="${esc(safeGwConsoleUrl)}" target="_blank" rel="noopener noreferrer">网关控制台 (/ui) ↗</a>`
                  : ''
              }
              ${
                hasLegacyHandler
                  ? `${safeGwConsoleUrl ? `<span style="opacity:0.5;">·</span>` : ''}<button type="button" class="mg-add-modal-link" id="mgWizOpenLegacyLiteLLM">${safeGwConsoleUrl ? '或手动追加单条 LiteLLM 路由' : '手动追加单条 LiteLLM 路由'}</button>`
                  : ''
              }
            </div>
          `
              : `<span class="mg-label-hint">点击任意预设卡片进入连接与模型配置</span>`
          }
        </div>
        <div class="mg-add-modal-foot-right">
          <button type="button" class="btn btn-ghost btn-sm" id="mgWizCancelBtn">取消</button>
        </div>
      `;
    }

    return `
      <div class="mg-add-modal-foot-left">
        <button type="button" class="btn btn-tonal btn-sm" id="mgWizTestBtn" ${testing || submitting ? 'disabled' : ''}>
          ${testing ? '探测中…' : '⚡ 测试连接'}
        </button>
      </div>
      <div class="mg-add-modal-foot-right">
        <button type="button" class="btn btn-ghost btn-sm" id="mgWizCancelBtn" ${submitting ? 'disabled' : ''}>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="mgWizSubmitBtn" ${submitting ? 'disabled' : ''}>
          ${submitting ? '创建并同步中…' : syncAfterCreate ? '创建并同步模型' : '创建 Provider'}
        </button>
      </div>
    `;
  }

  function bindPresetCardEvents(container) {
    if (!container) return;
    container.querySelectorAll('[data-wiz-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-wiz-preset');
        const found = presets.find((p) => p.id === pid);
        selectPreset(found);
      });
    });
    container.querySelector('[data-wiz-pick-custom]')?.addEventListener('click', () => {
      const customPreset = presets.find((p) => p.id === 'custom') || null;
      selectPreset(customPreset);
    });
    container.querySelector('#mgWizRetryPresets')?.addEventListener('click', () => {
      fetchPresetsCatalog();
    });
  }

  async function handleWizardTest() {
    if (!draft || testing) return;
    let payload;
    try {
      payload = buildProviderPayloadFromDraft(draft);
    } catch (err) {
      toast(err?.message || '配置校验失败', 'warn');
      return;
    }
    if (!payload.baseUrl) {
      toast('请先填写 API Base URL 再测试连接', 'warn');
      modalEl.querySelector('#mgWizBaseUrl')?.focus();
      return;
    }
    testing = true;
    probeResult = null;
    render();
    try {
      const res = await apiPost('/api/model-gateway/providers/test', payload);
      if (closed) return;
      probeResult = res?.result || { ok: false, error: '未收到探测结果' };
      if (probeResult.ok) {
        toast(`连接成功 (${probeResult.latencyMs} ms · 发现 ${probeResult.modelCount} 个模型)`, 'ok');
      } else {
        toast(diagnoseProbeFailure(probeResult).title, 'danger');
      }
    } catch (err) {
      if (!closed) {
        probeResult = { ok: false, error: err?.message || '连接探测失败', statusCode: err?.status || 0 };
        toast(err?.message || '连接探测失败', 'danger');
      }
    } finally {
      testing = false;
      if (!closed) render();
    }
  }

  async function handleWizardSubmit() {
    if (!draft || submitting) return;
    let payload;
    try {
      payload = buildProviderPayloadFromDraft(draft);
    } catch (err) {
      toast(err?.message || '表单校验失败', 'warn');
      return;
    }
    if (!payload.name) {
      toast('请填写 Provider 显示名称', 'warn');
      modalEl.querySelector('#mgWizName')?.focus();
      return;
    }
    if (!payload.baseUrl) {
      toast('请填写 API Base URL', 'warn');
      modalEl.querySelector('#mgWizBaseUrl')?.focus();
      return;
    }
    if (!payload.allowNoKey && payload.protocol !== 'ollama-native' && !payload.apiKey) {
      toast('请填写 API Key（若上游免密钥，请勾选「允许无 API Key」）', 'warn');
      modalEl.querySelector('#mgWizApiKey')?.focus();
      return;
    }

    submitting = true;
    render();

    try {
      // 1. Create provider (skip automatic full preset seeding so we honor checked sample pills exactly)
      const createRes = await apiPost('/api/model-gateway/providers', {
        ...payload,
        seedPresetModels: false,
      });
      const createdProvider = createRes?.provider;
      if (!createdProvider?.id) {
        throw new Error('创建 Provider 失败：服务端未返回 Provider ID');
      }

      // 2. Upsert checked sample models + custom comma-separated models
      const samples = Array.isArray(selectedPreset?.sampleModels) ? selectedPreset.sampleModels : [];
      const selectedSamples = samples.filter((m) => checkedSampleIds.has(m.id));
      const extraIds = parseExtraModelIds(extraModelsText);
      const modelPayloads = [];
      const seenIds = new Set();

      for (const m of selectedSamples) {
        if (!m?.id || seenIds.has(m.id)) continue;
        seenIds.add(m.id);
        modelPayloads.push({
          modelId: m.id,
          label: m.label || m.id,
          enabled: true,
          source: 'preset',
          contextWindow: Number(m.contextWindow || 0),
          tags: Array.isArray(m.tags) ? m.tags : [],
          inputPricePer1M: Number(m.inputPricePer1M || 0),
          outputPricePer1M: Number(m.outputPricePer1M || 0),
        });
      }
      for (const extraId of extraIds) {
        if (seenIds.has(extraId)) continue;
        seenIds.add(extraId);
        modelPayloads.push({
          modelId: extraId,
          label: extraId,
          enabled: true,
          source: 'manual',
        });
      }

      let addedManualCount = 0;
      if (modelPayloads.length > 0) {
        const results = await Promise.allSettled(
          modelPayloads.map((mp) =>
            apiPost(`/api/model-gateway/providers/${encodeURIComponent(createdProvider.id)}/models`, mp)
          )
        );
        addedManualCount = results.filter((r) => r.status === 'fulfilled').length;
      }

      // 3. Optionally sync upstream models gracefully
      let syncSummary = null;
      let syncErrorMsg = '';
      if (syncAfterCreate) {
        try {
          syncSummary = await apiPost(
            `/api/model-gateway/providers/${encodeURIComponent(createdProvider.id)}/models/sync`,
            {}
          );
        } catch (syncErr) {
          syncErrorMsg = syncErr?.message || '上游 /v1/models 拉取失败';
        }
      }

      if (syncSummary) {
        const totalDiscovered = Number(syncSummary.discoveredCount ?? syncSummary.models?.length ?? 0);
        toast(
          `已创建「${createdProvider.name}」并同步 ${totalDiscovered} 个上游模型`,
          'ok'
        );
      } else if (syncErrorMsg) {
        toast(
          `已创建「${createdProvider.name}」（上游拉取未成功：${syncErrorMsg}${addedManualCount ? `，已保留 ${addedManualCount} 个预选模型` : ''}）`,
          'warn'
        );
      } else {
        toast(
          `已创建 Provider「${createdProvider.name}」${addedManualCount ? `（含 ${addedManualCount} 个模型）` : ''}`,
          'ok'
        );
      }

      close();
      if (typeof options.onCreated === 'function') {
        await options.onCreated(createdProvider, { syncSummary, syncErrorMsg, addedManualCount });
      }
    } catch (err) {
      submitting = false;
      if (!closed) {
        toast(err?.message || '创建 Provider 失败', 'danger');
        render();
      }
    }
  }

  function render() {
    if (closed) return;
    const title = step === 1 ? '添加 Provider / 模型' : `配置 ${selectedPreset?.name || 'Provider'}`;
    const subtitle =
      step === 1
        ? '选择直接 API 厂商、聚合网关或本地 CLI / 推理服务，自动预填协议与模型'
        : '配置连接地址、加密密钥与初始模型清单，创建后可自动同步上游模型';

    modalEl.innerHTML = `
      <div class="mg-add-modal-head">
        <div class="mg-add-modal-head-left">
          <div class="mg-add-modal-title-row">
            <h2 class="mg-add-modal-title" id="mgAddModalTitle">${esc(title)}</h2>
            <span class="mg-add-modal-step-pill">步骤 ${step} / 2</span>
          </div>
          <div class="mg-add-modal-sub">${esc(subtitle)}</div>
        </div>
        <button type="button" class="mg-add-modal-close" id="mgWizCloseX" aria-label="关闭">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="mg-add-modal-body">
        ${step === 1 ? renderStep1BodyHtml() : renderStep2BodyHtml()}
      </div>
      <div class="mg-add-modal-foot">
        ${renderFooterHtml()}
      </div>
    `;

    // Bind common chrome
    modalEl.querySelector('#mgWizCloseX')?.addEventListener('click', () => {
      if (!submitting) close();
    });
    modalEl.querySelector('#mgWizCancelBtn')?.addEventListener('click', () => {
      if (!submitting) close();
    });

    if (step === 1) {
      modalEl.querySelectorAll('[data-wiz-cat]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
          const nextCat = tabBtn.getAttribute('data-wiz-cat') || 'all';
          if (nextCat === activeCategory) return;
          activeCategory = nextCat;
          render();
        });
      });

      const searchEl = modalEl.querySelector('#mgWizSearchInput');
      searchEl?.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        const gridHost = modalEl.querySelector('#mgWizGridHost');
        if (gridHost) {
          gridHost.innerHTML = renderPresetCardsHtml();
          bindPresetCardEvents(gridHost);
        }
      });

      bindPresetCardEvents(modalEl.querySelector('#mgWizGridHost'));

      modalEl.querySelector('#mgWizOpenLegacyLiteLLM')?.addEventListener('click', () => {
        close();
        options.onOpenLegacyLiteLLMForm?.();
      });
    } else {
      modalEl.querySelector('#mgWizBackStep1')?.addEventListener('click', () => {
        if (submitting) return;
        step = 1;
        probeResult = null;
        render();
      });
      modalEl.querySelector('#mgWizDismissProbe')?.addEventListener('click', () => {
        probeResult = null;
        render();
      });
      modalEl.querySelector('#mgWizName')?.addEventListener('input', (e) => {
        if (draft) draft.name = e.target.value;
      });
      modalEl.querySelector('#mgWizProtocol')?.addEventListener('change', (e) => {
        if (!draft) return;
        draft.protocol = e.target.value;
        if (draft.protocol === 'ollama-native') draft.allowNoKey = true;
        render();
      });
      modalEl.querySelector('#mgWizBaseUrl')?.addEventListener('input', (e) => {
        if (!draft) return;
        draft.baseUrl = e.target.value;
        if (!tlsTouched) {
          const shouldAutoInsecure = isPrivateHttpsUrl(draft.baseUrl);
          if (draft.tlsInsecure !== shouldAutoInsecure) {
            draft.tlsInsecure = shouldAutoInsecure;
            const tlsChk = modalEl.querySelector('#mgWizTlsInsecure');
            if (tlsChk) tlsChk.checked = shouldAutoInsecure;
          }
        }
      });
      modalEl.querySelector('#mgWizApiKey')?.addEventListener('input', (e) => {
        if (draft) draft.apiKey = e.target.value;
      });
      modalEl.querySelector('#mgWizToggleSecret')?.addEventListener('click', () => {
        showSecret = !showSecret;
        const inp = modalEl.querySelector('#mgWizApiKey');
        const btn = modalEl.querySelector('#mgWizToggleSecret');
        if (inp) inp.type = showSecret ? 'text' : 'password';
        if (btn) btn.textContent = showSecret ? '隐藏' : '显示';
      });
      modalEl.querySelector('#mgWizAllowNoKey')?.addEventListener('change', (e) => {
        if (!draft) return;
        draft.allowNoKey = Boolean(e.target.checked);
        render();
      });
      modalEl.querySelector('#mgWizTlsInsecure')?.addEventListener('change', (e) => {
        if (!draft) return;
        tlsTouched = true;
        draft.tlsInsecure = Boolean(e.target.checked);
      });
      modalEl.querySelectorAll('[data-wiz-sample-id]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const sid = chip.getAttribute('data-wiz-sample-id');
          if (!sid) return;
          if (checkedSampleIds.has(sid)) checkedSampleIds.delete(sid);
          else checkedSampleIds.add(sid);
          render();
        });
      });
      modalEl.querySelector('#mgWizToggleAllSamples')?.addEventListener('click', () => {
        const samples = Array.isArray(selectedPreset?.sampleModels) ? selectedPreset.sampleModels : [];
        if (checkedSampleIds.size === samples.length) {
          checkedSampleIds.clear();
        } else {
          checkedSampleIds = new Set(samples.map((m) => m.id).filter(Boolean));
        }
        render();
      });
      modalEl.querySelector('#mgWizExtraModels')?.addEventListener('input', (e) => {
        extraModelsText = e.target.value;
      });
      modalEl.querySelector('#mgWizSyncAfterCreate')?.addEventListener('change', (e) => {
        syncAfterCreate = Boolean(e.target.checked);
        const submitBtn = modalEl.querySelector('#mgWizSubmitBtn');
        if (submitBtn && !submitting) {
          submitBtn.textContent = syncAfterCreate ? '创建并同步模型' : '创建 Provider';
        }
      });
      modalEl.querySelector('#mgWizConfigForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleWizardSubmit();
      });
      modalEl.querySelector('#mgWizTestBtn')?.addEventListener('click', handleWizardTest);
      modalEl.querySelector('#mgWizSubmitBtn')?.addEventListener('click', handleWizardSubmit);
    }
  }

  async function fetchPresetsCatalog() {
    loadingPresets = true;
    loadError = '';
    render();
    try {
      const res = await apiGet('/api/model-gateway/presets');
      if (closed) return;
      presets = Array.isArray(res?.presets) ? res.presets : [];
      if (Array.isArray(res?.protocols) && res.protocols.length) {
        protocols = res.protocols;
      }
      loadingPresets = false;
      render();
    } catch (err) {
      if (closed) return;
      loadingPresets = false;
      loadError = err?.message || '无法加载预设列表';
      render();
    }
  }

  render();
  if (loadingPresets) {
    fetchPresetsCatalog();
  }

  return { close };
}

/* ============================================================================
 * Export 3: Full Dynamic Model Gateway Management Panel (Settings → 模型网关)
 * ============================================================================ */
export function renderModelGatewayPanel(hostEl, ctx = {}) {
  ensureModelGatewayStyles();

  let destroyed = false;
  let activeSubTab = 'providers'; // 'providers' | 'slots'
  let loading = true;
  let loadError = '';

  let presets = [];
  let protocols = DEFAULT_PROTOCOLS;
  let slotsMeta = DEFAULT_SLOTS_META;
  let providers = [];
  let slots = {};
  let slotsDraft = {};

  let selectedProviderId = ''; // provider id or '__new__'
  let draft = null;
  let draftDirty = false;
  let showSecret = false;
  let showExtraHeaders = false;

  let savingProvider = false;
  let testingProvider = false;
  let probeResult = null;
  let syncingModels = false;
  let modelSearch = '';
  let manualModelOpen = false;
  let addingManualModel = false;
  let savingSlots = false;

  // Per-slot fallback adder temporary state: { [slotId]: { providerId, modelId } }
  const fbAdderState = {};

  function getPresetById(id) {
    return presets.find((p) => p.id === id) || null;
  }

  function getProviderCategoryTone(presetId) {
    const p = getPresetById(presetId);
    return p?.category || 'custom';
  }

  function syncSlotsDraftFromServer(serverSlots = {}) {
    const next = {};
    for (const meta of slotsMeta) {
      const s = serverSlots[meta.id] || {};
      next[meta.id] = {
        slotId: meta.id,
        name: s.name || meta.name,
        description: s.description || meta.description,
        primaryProviderId: String(s.primaryProviderId || ''),
        primaryModelId: String(s.primaryModelId || ''),
        fallbacks: Array.isArray(s.fallbacks)
          ? s.fallbacks.map((f) => ({
              providerId: String(f.providerId || ''),
              modelId: String(f.modelId || ''),
            }))
          : [],
      };
    }
    slotsDraft = next;
  }

  function selectProvider(id, { preserveProbe = false } = {}) {
    selectedProviderId = id || '';
    const found = providers.find((p) => p.id === selectedProviderId);
    draft = found ? createDraftFromProvider(found) : null;
    draftDirty = false;
    showSecret = false;
    showExtraHeaders = Boolean(draft?.extraHeadersText);
    manualModelOpen = false;
    modelSearch = '';
    if (!preserveProbe) probeResult = null;
  }

  async function loadAll({ preserveSelection = true } = {}) {
    loading = true;
    loadError = '';
    render();
    try {
      const [presetsRes, providersRes, slotsRes] = await Promise.all([
        apiGet('/api/model-gateway/presets'),
        apiGet('/api/model-gateway/providers?includeDisabled=1&includeModels=1'),
        apiGet('/api/model-gateway/slots'),
      ]);
      if (destroyed) return;

      presets = Array.isArray(presetsRes?.presets) ? presetsRes.presets : [];
      if (Array.isArray(presetsRes?.protocols) && presetsRes.protocols.length) {
        protocols = presetsRes.protocols;
      }
      if (Array.isArray(presetsRes?.slots) && presetsRes.slots.length) {
        slotsMeta = presetsRes.slots;
      }
      providers = Array.isArray(providersRes?.providers) ? providersRes.providers : [];
      slots = slotsRes?.slots && typeof slotsRes.slots === 'object' ? slotsRes.slots : {};
      syncSlotsDraftFromServer(slots);

      if (preserveSelection && selectedProviderId && selectedProviderId !== '__new__') {
        const stillExists = providers.some((p) => p.id === selectedProviderId);
        if (stillExists) {
          selectProvider(selectedProviderId, { preserveProbe: true });
        } else {
          selectProvider(providers[0]?.id || '');
        }
      } else if (selectedProviderId !== '__new__') {
        selectProvider(providers[0]?.id || '');
      }

      loading = false;
      render();
    } catch (err) {
      if (destroyed) return;
      loading = false;
      loadError = err?.message || '无法加载模型网关配置';
      render();
    }
  }

  function openPresetPickerModal() {
    openAddProviderModal({
      presets,
      protocols,
      onCreated: async (createdProvider) => {
        if (destroyed) return;
        activeSubTab = 'providers';
        if (createdProvider?.id) {
          selectedProviderId = createdProvider.id;
        }
        probeResult = null;
        await loadAll({ preserveSelection: true });
      },
    });
  }

  function renderProbeBannerHtml() {
    if (!probeResult) return '';
    if (probeResult.ok) {
      const sampleNames = Array.isArray(probeResult.sampleModels)
        ? probeResult.sampleModels.slice(0, 5).map((m) => m.id || m.label).filter(Boolean).join(', ')
        : '';
      return `
        <div class="mg-probe-banner ok" role="status">
          <div>
            <div class="mg-probe-title">
              <span>✓ 连接成功</span>
              <span class="mono">${esc(String(probeResult.latencyMs ?? 0))} ms</span>
              <span>· 发现 ${esc(String(Number(probeResult.modelCount || 0)))} 个模型</span>
              ${probeResult.detectedExtension && probeResult.detectedExtension !== 'none' ? `<span class="mg-mode-chip">检测到 ${esc(probeResult.detectedExtension)}</span>` : ''}
            </div>
            ${sampleNames ? `<div class="mg-probe-detail mono">示例模型：${esc(sampleNames)}${probeResult.modelCount > 5 ? ' …' : ''}</div>` : ''}
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="mgDismissProbe" aria-label="关闭诊断">×</button>
        </div>
      `;
    }
    const diag = diagnoseProbeFailure(probeResult);
    return `
      <div class="mg-probe-banner error" role="alert">
        <div>
          <div class="mg-probe-title">
            <span>✕ ${esc(diag.title)}</span>
            ${probeResult.latencyMs ? `<span class="mono">${esc(String(probeResult.latencyMs))} ms</span>` : ''}
          </div>
          <div class="mg-probe-detail">${esc(diag.raw)}</div>
          ${diag.hint ? `<div class="mg-probe-detail">建议：${esc(diag.hint)}</div>` : ''}
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="mgDismissProbe" aria-label="关闭诊断">×</button>
      </div>
    `;
  }

  function renderCatalogRowsHtml() {
    if (!draft || draft.isNew) return '';
    const allModels = Array.isArray(draft.models) ? draft.models : [];
    const q = String(modelSearch || '').trim().toLowerCase();
    const filtered = q
      ? allModels.filter(
          (m) =>
            String(m.modelId || '').toLowerCase().includes(q) ||
            String(m.label || '').toLowerCase().includes(q) ||
            (Array.isArray(m.tags) && m.tags.some((t) => String(t).toLowerCase().includes(q)))
        )
      : allModels;

    if (allModels.length === 0) {
      return `
        <div class="mg-subbox" style="text-align:center;padding:20px;">
          <div class="mg-card-sub">当前目录为空。点击上方「拉取模型 (Fetch Models)」从远端自动同步，或点击「+ 手动添加模型」录入自定义 Model ID。</div>
        </div>
      `;
    }

    if (filtered.length === 0) {
      return `<div class="mg-card-sub" style="padding:12px 4px;">没有匹配 “${esc(modelSearch)}” 的模型。</div>`;
    }

    return filtered
      .map((m) => {
        const tags = Array.isArray(m.tags) ? m.tags : [];
        const ctxStr = fmtContextWin(m.contextWindow);
        return `
          <div class="mg-model-row ${m.enabled ? '' : 'is-disabled'}" data-model-row="${esc(m.modelId)}">
            <div class="mg-model-top">
              <div class="mg-model-ident">
                <label class="mg-switch" title="${m.enabled ? '已启用' : '已停用'}">
                  <input type="checkbox" data-model-toggle="${esc(m.modelId)}" ${m.enabled ? 'checked' : ''} />
                  <span class="mg-switch-track"><span class="mg-switch-thumb"></span></span>
                </label>
                <span class="mg-model-id">${esc(m.modelId)}</span>
                ${m.label && m.label !== m.modelId ? `<span class="mg-model-label">(${esc(m.label)})</span>` : ''}
                ${ctxStr ? `<span class="mg-model-ctx">${esc(ctxStr)}</span>` : ''}
                <span class="mg-mode-chip">${esc(m.source || 'synced')}</span>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" data-model-delete="${esc(m.modelId)}" title="从目录删除该模型">删除</button>
            </div>
            <div class="mg-model-bottom">
              <div class="mg-tag-group">
                ${CAPABILITY_TAGS.map((t) => {
                  const active = tags.includes(t.id);
                  return `<button type="button" class="mg-cap-tag ${active ? 'active' : ''}" data-model-tag="${esc(m.modelId)}" data-tag="${esc(t.id)}" aria-pressed="${active}">${esc(t.label)}</button>`;
                }).join('')}
              </div>
              <div class="mg-pricing-group">
                <span>入 $/1M</span>
                <input type="number" step="0.01" min="0" class="mg-price-input" data-model-in-price="${esc(m.modelId)}" value="${esc(String(Number(m.inputPricePer1M || 0)))}" />
                <span>出 $/1M</span>
                <input type="number" step="0.01" min="0" class="mg-price-input" data-model-out-price="${esc(m.modelId)}" value="${esc(String(Number(m.outputPricePer1M || 0)))}" />
                <button type="button" class="btn btn-tonal btn-sm" data-model-save-price="${esc(m.modelId)}">存单价</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderProviderDetailHtml() {
    if (!draft) {
      return `
        <div class="mg-empty-wall">
          <div class="mg-empty-wall-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4"/></svg>
          </div>
          <div class="mg-empty-wall-title">开始配置你的第一个模型 Provider</div>
          <div class="mg-empty-wall-desc">
            支持 5 大固定线协议（OpenAI Chat / Responses / Anthropic / Gemini / Ollama）与 17 个开箱预设，所有密钥均由后端 AES-256-GCM Vault 加密保管。
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="mgEmptyAddProvider">+ 添加 Provider</button>
        </div>
      `;
    }

    const qc = draft.quotaConfig || {};
    const qMode = qc.mode || 'local-metering';
    const enabledModelsCount = (draft.models || []).filter((m) => m.enabled).length;

    return `
      <!-- Card 1: Connection & Security Config -->
      <form class="mg-card" id="mgProviderForm" autocomplete="off">
        <div class="mg-card-head">
          <div class="mg-card-title-group">
            <h3 class="mg-card-title">
              <span>${draft.isNew ? '新建 Provider' : esc(draft.name || 'Provider 配置')}</span>
              ${draft.isNew ? badgeHtml('未保存草稿', 'indigo') : badgeHtml(draft.enabled ? '已启用' : '已停用', draft.enabled ? 'ok' : 'neutral')}
              <span class="mg-proto-tag proto-${esc(draft.protocol)}">${esc(draft.protocol)}</span>
            </h3>
            <div class="mg-card-sub">
              ${
                draft.isNew
                  ? `预设模板：${esc(draft.presetId)} · 可先点击「测试连接」验证后再保存`
                  : `ID: ${esc(draft.id)}${draft.lastTestedAt ? ` · 上次探测 ${esc(fmtRelative(draft.lastTestedAt))}${draft.lastTestLatencyMs ? ` (${draft.lastTestLatencyMs} ms)` : ''}` : ''}`
              }
            </div>
          </div>
          <div class="mg-card-actions">
            <label class="mg-switch" title="启用或停用该 Provider">
              <input type="checkbox" id="mgInputEnabled" ${draft.enabled ? 'checked' : ''} />
              <span class="mg-switch-track"><span class="mg-switch-thumb"></span></span>
            </label>
          </div>
        </div>

        <div class="mg-vault-note">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          <span>API Key 将经后端 AES-256-GCM Vault 加密保存，绝不明文落盘或回传。</span>
        </div>

        ${renderProbeBannerHtml()}

        <div class="mg-form-grid">
          <div class="mg-field">
            <label class="mg-label" for="mgInputName">显示名称</label>
            <input class="mg-input" id="mgInputName" type="text" required maxlength="80" value="${esc(draft.name)}" placeholder="例如：OpenAI 官方 / 本地 Ollama" />
          </div>

          <div class="mg-field">
            <label class="mg-label" for="mgInputProtocol">线协议 (Wire Protocol)</label>
            <select class="mg-select mono" id="mgInputProtocol">
              ${protocols
                .map(
                  (p) =>
                    `<option value="${esc(p.id)}" ${draft.protocol === p.id ? 'selected' : ''}>${esc(p.name)} (${esc(p.id)})</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="mg-field is-full">
            <label class="mg-label" for="mgInputBaseUrl">
              <span>API Base URL</span>
              <span class="mg-label-hint mono">自动规范化路径，避免重复 /v1</span>
            </label>
            <input class="mg-input mono" id="mgInputBaseUrl" type="url" required value="${esc(draft.baseUrl)}" placeholder="https://api.openai.com/v1" spellcheck="false" />
          </div>

          <div class="mg-field is-full">
            <div class="mg-label">
              <label for="mgInputApiKey">
                API Key
                ${
                  !draft.isNew && draft.hasApiKey
                    ? `<span class="mg-label-hint mono">· 已加密保存 ${esc(draft.apiKeyPreview || '••••••')}</span>`
                    : draft.allowNoKey || draft.protocol === 'ollama-native'
                      ? `<span class="mg-label-hint">· 当前协议允许免密钥</span>`
                      : `<span class="mg-label-hint">· 必填</span>`
                }
              </label>
              ${
                !draft.isNew && draft.hasApiKey
                  ? `<label class="mg-check is-danger"><input type="checkbox" id="mgInputClearKey" ${draft.clearApiKey ? 'checked' : ''} /><span>清空当前 Vault 密钥</span></label>`
                  : ''
              }
            </div>
            <div class="mg-secret-row">
              <input
                class="mg-input mono"
                id="mgInputApiKey"
                type="${showSecret ? 'text' : 'password'}"
                autocomplete="new-password"
                spellcheck="false"
                value="${esc(draft.apiKey)}"
                placeholder="${
                  !draft.isNew && draft.hasApiKey
                    ? '留空保持当前 Vault 密钥不变，输入新密钥即覆盖'
                    : draft.allowNoKey || draft.protocol === 'ollama-native'
                      ? '本地服务通常可留空'
                      : '粘贴 API Key (sk-...)'
                }"
                ${draft.clearApiKey ? 'disabled' : ''}
              />
              <button type="button" class="btn btn-tonal btn-sm" id="mgToggleSecretVis">${showSecret ? '隐藏' : '显示'}</button>
            </div>
          </div>

          <div class="mg-field">
            <label class="mg-label" for="mgInputAdminExt">网关管理扩展 (Admin Extension)</label>
            <select class="mg-select" id="mgInputAdminExt">
              ${ADMIN_EXTENSIONS.map(
                (ext) =>
                  `<option value="${esc(ext.id)}" ${draft.adminExtension === ext.id ? 'selected' : ''}>${esc(ext.label)}</option>`
              ).join('')}
            </select>
          </div>

          <div class="mg-field" style="justify-content:flex-end;">
            <div class="mg-check-row" style="padding-bottom:6px;">
              <label class="mg-check">
                <input type="checkbox" id="mgInputAllowNoKey" ${draft.allowNoKey ? 'checked' : ''} />
                <span>允许无 API Key (Ollama / vLLM)</span>
              </label>
              <label class="mg-check">
                <input type="checkbox" id="mgInputTlsInsecure" ${draft.tlsInsecure ? 'checked' : ''} />
                <span>信任自签名 TLS 证书</span>
              </label>
            </div>
          </div>

          <div class="mg-field is-full">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span class="mg-label">自定义请求头 (Extra Headers JSON，可选)</span>
              <button type="button" class="btn btn-ghost btn-sm" id="mgToggleExtraHeaders">${showExtraHeaders ? '收起' : '展开设置'}</button>
            </div>
            ${
              showExtraHeaders
                ? `<textarea class="mg-textarea mono" id="mgInputExtraHeaders" rows="3" placeholder='{"HTTP-Referer":"https://hub.example.com","X-Title":"Kuro Hub"}'>${esc(draft.extraHeadersText)}</textarea>`
                : ''
            }
          </div>
        </div>

        <!-- Quota Config Section -->
        <div class="mg-subbox">
          <div class="mg-subbox-title">额度与预算策略 (Adaptive Quota)</div>
          <div class="mg-form-grid">
            <div class="mg-field">
              <label class="mg-label" for="mgQuotaMode">额度采集模式</label>
              <select class="mg-select" id="mgQuotaMode">
                ${QUOTA_MODES.map(
                  (m) => `<option value="${esc(m.id)}" ${qMode === m.id ? 'selected' : ''}>${esc(m.label)}</option>`
                ).join('')}
              </select>
            </div>

            ${
              qMode === 'provider-balance-api'
                ? `
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaAdapter">官方余额适配器</label>
                <select class="mg-select mono" id="mgQuotaAdapter">
                  ${BALANCE_ADAPTERS.map(
                    (a) => `<option value="${esc(a.id)}" ${qc.adapterId === a.id ? 'selected' : ''}>${esc(a.label)}</option>`
                  ).join('')}
                </select>
              </div>
            `
                : qMode === 'gateway-admin-api'
                  ? `
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaAdapter">网关额度适配器</label>
                <select class="mg-select mono" id="mgQuotaAdapter">
                  ${GATEWAY_ADAPTERS.map(
                    (a) => `<option value="${esc(a.id)}" ${qc.adapterId === a.id ? 'selected' : ''}>${esc(a.label)}</option>`
                  ).join('')}
                </select>
              </div>
              ${
                qc.adapterId === 'newapi-self'
                  ? `
                <div class="mg-field">
                  <label class="mg-label" for="mgQuotaUserId">New-Api-User ID (可选)</label>
                  <input class="mg-input mono" id="mgQuotaUserId" type="text" value="${esc(qc.userId || '')}" placeholder="例如：1" />
                </div>
              `
                  : ''
              }
            `
                  : qMode === 'extension-hook'
                    ? `
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaExtHook">Extension Hook ID</label>
                <input class="mg-input mono" id="mgQuotaExtHook" type="text" value="${esc(qc.extensionHookId || '')}" placeholder="例如：custom-cli-quota" />
              </div>
            `
                    : `
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaMonthlyBudget">月度预算上限 (USD，可选)</label>
                <input class="mg-input mono" id="mgQuotaMonthlyBudget" type="number" step="0.5" min="0" value="${esc(qc.monthlyBudgetUsd || '')}" placeholder="留空表示不限制" />
              </div>
            `
            }

            ${
              qMode !== 'local-metering'
                ? `
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaMonthlyBudget">月度预算上限 (USD，可选)</label>
                <input class="mg-input mono" id="mgQuotaMonthlyBudget" type="number" step="0.5" min="0" value="${esc(qc.monthlyBudgetUsd || '')}" placeholder="留空表示不限制" />
              </div>
            `
                : ''
            }

            <div class="mg-field">
              <label class="mg-label" for="mgQuotaWarnPct">预警阈值 (%)</label>
              <input class="mg-input mono" id="mgQuotaWarnPct" type="number" min="1" max="100" step="1" value="${esc(String(qc.warningThresholdPct || 80))}" />
            </div>

            <div class="mg-field is-full">
              <label class="mg-check">
                <input type="checkbox" id="mgQuotaAutoFallback" ${qc.autoFallbackOnExhausted !== false ? 'checked' : ''} />
                <span>额度耗尽时自动回退到槽位备选模型 (autoFallbackOnExhausted)</span>
              </label>
            </div>
          </div>

          ${
            qMode === 'custom-http-quota'
              ? `
            <div class="mg-form-grid" style="padding-top:8px;border-top:1px dashed var(--border);">
              <div class="mg-field is-full">
                <label class="mg-label" for="mgQuotaCustomUrl">自定义额度查询 URL</label>
                <input class="mg-input mono" id="mgQuotaCustomUrl" type="url" value="${esc(qc.customUrl || '')}" placeholder="https://api.example.com/v1/billing/quota" />
              </div>
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaUsedPath">已用字段 JSONPath (usedPath)</label>
                <input class="mg-input mono" id="mgQuotaUsedPath" type="text" value="${esc(qc.usedPath || '')}" placeholder="$.data.used" />
              </div>
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaTotalPath">总额字段 JSONPath (totalPath)</label>
                <input class="mg-input mono" id="mgQuotaTotalPath" type="text" value="${esc(qc.totalPath || '')}" placeholder="$.data.total" />
              </div>
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaRemainingPath">剩余字段 JSONPath (remainingPath)</label>
                <input class="mg-input mono" id="mgQuotaRemainingPath" type="text" value="${esc(qc.remainingPath || '')}" placeholder="$.data.remaining" />
              </div>
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaResetAtPath">重置时间 JSONPath (resetAtPath)</label>
                <input class="mg-input mono" id="mgQuotaResetAtPath" type="text" value="${esc(qc.resetAtPath || '')}" placeholder="$.data.reset_at" />
              </div>
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaUnit">货币 / 单位 (unit)</label>
                <input class="mg-input mono" id="mgQuotaUnit" type="text" value="${esc(qc.unit || 'USD')}" placeholder="USD / CNY / Credits" />
              </div>
              <div class="mg-field">
                <label class="mg-label" for="mgQuotaMethod">HTTP 方法</label>
                <select class="mg-select mono" id="mgQuotaMethod">
                  <option value="GET" ${(qc.method || 'GET') === 'GET' ? 'selected' : ''}>GET</option>
                  <option value="POST" ${qc.method === 'POST' ? 'selected' : ''}>POST</option>
                </select>
              </div>
            </div>
          `
              : ''
          }
        </div>

        <div class="mg-form-footer">
          <div>
            ${
              !draft.isNew
                ? `<button type="button" class="btn btn-ghost btn-sm" id="mgBtnDeleteProvider" style="color:var(--danger-text);">删除此 Provider</button>`
                : `<button type="button" class="btn btn-ghost btn-sm" id="mgBtnCancelNew">取消新建</button>`
            }
          </div>
          <div class="mg-form-footer-right">
            <button type="button" class="btn btn-tonal btn-sm" id="mgBtnTestConn" ${testingProvider ? 'disabled' : ''}>
              ${testingProvider ? '探测中…' : '测试连接'}
            </button>
            <button type="submit" class="btn btn-primary btn-sm" id="mgBtnSaveProvider" ${savingProvider ? 'disabled' : ''}>
              ${savingProvider ? '保存中…' : draft.isNew ? '创建并保存' : '保存配置'}
            </button>
          </div>
        </div>
      </form>

      <!-- Card 2: Model Catalog -->
      <section class="mg-card">
        <div class="mg-card-head">
          <div class="mg-card-title-group">
            <h3 class="mg-card-title">
              <span>模型目录 (Model Catalog)</span>
              ${!draft.isNew ? `<span class="mg-subtab-count">${enabledModelsCount} / ${(draft.models || []).length} 启用</span>` : ''}
            </h3>
            <div class="mg-card-sub">从上游自动拉取或手动录入 Model ID，配置能力标签与每百万 Token 单价以支撑成本计量</div>
          </div>
          ${
            !draft.isNew
              ? `
            <div class="mg-card-actions">
              <button type="button" class="btn btn-tonal btn-sm" id="mgBtnSyncModels" ${syncingModels ? 'disabled' : ''}>
                ${syncingModels ? '拉取中…' : '↻ 拉取模型 (Fetch Models)'}
              </button>
              <button type="button" class="btn btn-primary btn-sm" id="mgBtnToggleManualModel">
                ${manualModelOpen ? '收起添加' : '+ 手动添加模型'}
              </button>
            </div>
          `
              : ''
          }
        </div>

        ${
          draft.isNew
            ? `<div class="mg-card-sub">请先点击上方「创建并保存」创建 Provider，保存后即可一键拉取远端模型或手动添加自定义 Model ID。</div>`
            : `
          ${
            manualModelOpen
              ? `
            <form class="mg-manual-model-form" id="mgManualModelForm">
              <div class="mg-form-grid">
                <div class="mg-field">
                  <label class="mg-label" for="mgManualModelId">Model ID (必填)</label>
                  <input class="mg-input mono" id="mgManualModelId" type="text" required placeholder="例如：gpt-4.1-mini 或 deepseek-r1:14b" />
                </div>
                <div class="mg-field">
                  <label class="mg-label" for="mgManualModelLabel">显示名称 (可选)</label>
                  <input class="mg-input" id="mgManualModelLabel" type="text" placeholder="留空默认同 Model ID" />
                </div>
                <div class="mg-field">
                  <label class="mg-label" for="mgManualModelCtx">上下文窗口 (可选)</label>
                  <input class="mg-input mono" id="mgManualModelCtx" type="number" min="0" step="1024" placeholder="例如：128000" />
                </div>
                <div class="mg-field">
                  <label class="mg-label">单价 ($ / 1M Tokens，可选)</label>
                  <div style="display:flex;gap:8px;">
                    <input class="mg-input mono" id="mgManualInPrice" type="number" step="0.01" min="0" placeholder="输入价" />
                    <input class="mg-input mono" id="mgManualOutPrice" type="number" step="0.01" min="0" placeholder="输出价" />
                  </div>
                </div>
                <div class="mg-field is-full">
                  <span class="mg-label">能力标签</span>
                  <div class="mg-check-row">
                    ${CAPABILITY_TAGS.map(
                      (t) => `<label class="mg-check"><input type="checkbox" name="mgManualTag" value="${esc(t.id)}" /><span>${esc(t.label)}</span></label>`
                    ).join('')}
                  </div>
                </div>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;">
                <button type="button" class="btn btn-ghost btn-sm" id="mgCancelManualModel">取消</button>
                <button type="submit" class="btn btn-primary btn-sm" ${addingManualModel ? 'disabled' : ''}>${addingManualModel ? '添加中…' : '确认添加模型'}</button>
              </div>
            </form>
          `
              : ''
          }

          <div class="mg-catalog-toolbar">
            <input class="mg-input mg-catalog-search" id="mgModelSearch" type="search" value="${esc(modelSearch)}" placeholder="按模型 ID、名称或标签 (vision / reasoning / tools / free) 搜索…" />
          </div>

          <div class="mg-catalog-list" id="mgCatalogList">
            ${renderCatalogRowsHtml()}
          </div>
        `
        }
      </section>
    `;
  }

  function renderModelOptionsHtml(providerId, selectedModelId = '') {
    const prov = providers.find((p) => p.id === providerId);
    const list = Array.isArray(prov?.models) ? prov.models : [];
    const opts = ['<option value="">-- 选择模型 --</option>'];
    let matched = false;
    for (const m of list) {
      const sel = m.modelId === selectedModelId;
      if (sel) matched = true;
      const suffix = m.enabled ? '' : ' (已停用)';
      opts.push(`<option value="${esc(m.modelId)}" ${sel ? 'selected' : ''}>${esc(m.label || m.modelId)} [${esc(m.modelId)}]${suffix}</option>`);
    }
    if (selectedModelId && !matched) {
      opts.push(`<option value="${esc(selectedModelId)}" selected>${esc(selectedModelId)} (自定义/历史)</option>`);
    }
    return opts.join('');
  }

  function renderProviderOptionsHtml(selectedProviderIdVal = '') {
    const opts = ['<option value="">-- 选择 Provider --</option>'];
    for (const p of providers) {
      const sel = p.id === selectedProviderIdVal;
      const suffix = p.enabled ? '' : ' (已停用)';
      opts.push(`<option value="${esc(p.id)}" ${sel ? 'selected' : ''}>${esc(p.name)} (${esc(p.protocol)})${suffix}</option>`);
    }
    return opts.join('');
  }

  function renderSlotsMatrixHtml() {
    if (providers.length === 0) {
      return `
        <div class="mg-empty-wall">
          <div class="mg-empty-wall-title">请先添加至少一个模型 Provider</div>
          <div class="mg-empty-wall-desc">配置好 Provider 并同步模型后，即可为 Fast / Balanced / Deep / Vision / Triage 5 个语义槽位指定主力模型与故障自动回退链。</div>
          <button type="button" class="btn btn-primary btn-sm" id="mgSlotsGoAdd">+ 添加 Provider</button>
        </div>
      `;
    }

    return `
      <div class="mg-slots-wrap">
        <div class="mg-card" style="padding:12px 16px;">
          <div class="mg-card-head" style="align-items:center;">
            <div class="mg-card-title-group">
              <h3 class="mg-card-title">5 槽位智能路由矩阵 (Primary + Fallback Chain)</h3>
              <div class="mg-card-sub">聊天、视觉分析、深度推理与后台分诊按槽位自动调度；主通道限流、异常或预算耗尽时依次回退至备选模型</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="mgBtnSaveSlots" ${savingSlots ? 'disabled' : ''}>
              ${savingSlots ? '保存中…' : '保存全部槽位路由'}
            </button>
          </div>
        </div>

        <div class="mg-slots-grid">
          ${slotsMeta
            .map((meta) => {
              const s = slotsDraft[meta.id] || {
                slotId: meta.id,
                primaryProviderId: '',
                primaryModelId: '',
                fallbacks: [],
              };
              const adder = fbAdderState[meta.id] || { providerId: '', modelId: '' };
              const provNameMap = new Map(providers.map((p) => [p.id, p.name]));

              return `
                <div class="mg-slot-card" data-slot-card="${esc(meta.id)}">
                  <div class="mg-slot-head">
                    <div>
                      <div class="mg-slot-name">${esc(meta.name)}</div>
                      <div class="mg-slot-desc">${esc(meta.description)}</div>
                    </div>
                    <span class="mg-slot-badge" data-slot="${esc(meta.id)}">${esc(meta.id)}</span>
                  </div>

                  <div class="mg-field">
                    <span class="mg-label">主力路由 (Primary)</span>
                    <div class="mg-slot-primary-grid">
                      <select class="mg-select" data-slot-primary-provider="${esc(meta.id)}">
                        ${renderProviderOptionsHtml(s.primaryProviderId)}
                      </select>
                      <select class="mg-select mono" data-slot-primary-model="${esc(meta.id)}">
                        ${renderModelOptionsHtml(s.primaryProviderId, s.primaryModelId)}
                      </select>
                    </div>
                  </div>

                  <div class="mg-fallback-box">
                    <div class="mg-fallback-head">
                      <span>故障自动回退链 (Fallbacks)</span>
                      <span class="mono">${s.fallbacks.length} 项</span>
                    </div>
                    <div class="mg-fallback-tags">
                      ${
                        s.fallbacks.length === 0
                          ? `<span class="mg-label-hint">未配置回退项（将自动回退至其他可用 Provider）</span>`
                          : s.fallbacks
                              .map(
                                (fb, idx) => `
                            <span class="mg-fb-tag">
                              <span class="mg-fb-tag-idx">#${idx + 1}</span>
                              <span>${esc(provNameMap.get(fb.providerId) || fb.providerId)}</span>
                              <span class="mono" style="color:var(--text-secondary);">/ ${esc(fb.modelId)}</span>
                              <button type="button" class="mg-fb-tag-remove" data-slot-fb-remove="${esc(meta.id)}" data-fb-idx="${idx}" aria-label="移除回退项">×</button>
                            </span>
                          `
                              )
                              .join('')
                      }
                    </div>
                    <div class="mg-fb-adder">
                      <select class="mg-select" data-slot-fb-provider="${esc(meta.id)}">
                        ${renderProviderOptionsHtml(adder.providerId)}
                      </select>
                      <select class="mg-select mono" data-slot-fb-model="${esc(meta.id)}">
                        ${renderModelOptionsHtml(adder.providerId, adder.modelId)}
                      </select>
                      <button type="button" class="btn btn-tonal btn-sm" data-slot-fb-add="${esc(meta.id)}">+ 回退</button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  function render() {
    if (destroyed) return;
    const enabledCount = providers.filter((p) => p.enabled).length;
    const totalModels = providers.reduce((sum, p) => sum + (Array.isArray(p.models) ? p.models.length : 0), 0);

    if (loading) {
      hostEl.innerHTML = `
        <div class="mg-root">
          <div class="skeleton-row" style="width:45%;height:34px;border-radius:12px;"></div>
          <div class="mg-split">
            <div class="mg-sidebar"><div class="skeleton-row" style="height:240px;border-radius:12px;"></div></div>
            <div class="mg-card"><div class="skeleton-row" style="height:300px;border-radius:12px;"></div></div>
          </div>
        </div>
      `;
      return;
    }

    if (loadError) {
      hostEl.innerHTML = `
        <div class="mg-empty-wall">
          <div class="mg-empty-wall-title">模型网关加载失败</div>
          <div class="mg-empty-wall-desc">${esc(loadError)}</div>
          <button type="button" class="btn btn-primary btn-sm" id="mgBtnRetryLoad">重试加载</button>
        </div>
      `;
      hostEl.querySelector('#mgBtnRetryLoad')?.addEventListener('click', () => loadAll());
      return;
    }

    const sidebarListHtml = providers.length
      ? providers
          .map((p) => {
            const isSel = selectedProviderId === p.id;
            const dotCls =
              p.quotaStatus === 'exhausted' || p.lastTestStatus === 'error'
                ? 'error'
                : p.quotaStatus === 'warning'
                  ? 'warn'
                  : p.lastTestStatus === 'ok'
                    ? 'ok'
                    : 'idle';
            const tone = getProviderCategoryTone(p.presetId);
            const mCount = Array.isArray(p.models) ? p.models.length : Number(p.modelCount || 0);
            return `
              <div class="mg-provider-item ${isSel ? 'active' : ''} ${p.enabled ? '' : 'is-disabled'}" data-select-provider="${esc(p.id)}" role="button" tabindex="0">
                <span class="mg-provider-avatar" data-tone="${esc(tone)}">${esc(getPresetBadgeCode(p.presetId, p.name))}</span>
                <div class="mg-provider-meta">
                  <div class="mg-provider-name-row">
                    <span class="mg-status-dot ${dotCls}" title="${esc(p.lastTestStatus === 'ok' ? `探测正常 (${p.lastTestLatencyMs}ms)` : p.lastTestError || '尚未探测')}"></span>
                    <span class="mg-provider-name" title="${esc(p.name)}">${esc(p.name)}</span>
                  </div>
                  <div class="mg-provider-sub">
                    <span class="mg-proto-tag proto-${esc(p.protocol)}">${esc(p.protocol)}</span>
                    <span class="mg-model-count-mini">${mCount} 模型</span>
                  </div>
                </div>
                <label class="mg-switch" data-stop-select="1" title="${p.enabled ? '点击停用' : '点击启用'}">
                  <input type="checkbox" data-toggle-provider-enabled="${esc(p.id)}" ${p.enabled ? 'checked' : ''} />
                  <span class="mg-switch-track"><span class="mg-switch-thumb"></span></span>
                </label>
              </div>
            `;
          })
          .join('')
      : `<div class="mg-card-sub" style="padding:14px 6px;text-align:center;">暂无已配置的 Provider</div>`;

    hostEl.innerHTML = `
      <div class="mg-root">
        <div class="mg-topbar">
          <div class="mg-subtabs" role="tablist" aria-label="模型网关模块">
            <button type="button" role="tab" class="mg-subtab ${activeSubTab === 'providers' ? 'active' : ''}" data-mg-subtab="providers" aria-selected="${activeSubTab === 'providers'}">
              <span>Provider 与模型目录</span>
              <span class="mg-subtab-count">${enabledCount}/${providers.length}</span>
            </button>
            <button type="button" role="tab" class="mg-subtab ${activeSubTab === 'slots' ? 'active' : ''}" data-mg-subtab="slots" aria-selected="${activeSubTab === 'slots'}">
              <span>5 槽位路由矩阵</span>
              <span class="mg-subtab-count">5</span>
            </button>
          </div>
          <div class="mg-topbar-actions">
            <span class="mg-vault-pill">🔒 Vault 加密存储 · ${totalModels} 模型</span>
            <button type="button" class="btn btn-ghost btn-sm" id="mgBtnRefreshAll">↻ 刷新</button>
            <button type="button" class="btn btn-primary btn-sm" id="mgBtnTopAdd">+ 添加 Provider</button>
          </div>
        </div>

        ${
          activeSubTab === 'providers'
            ? `
          <div class="mg-split">
            <aside class="mg-sidebar" aria-label="模型服务商列表">
              <div class="mg-sidebar-head">
                <span class="mg-sidebar-title">已配置服务商 (${providers.length})</span>
              </div>
              <button type="button" class="mg-add-btn" id="mgBtnAddProvider">+ 添加 Provider</button>
              <div class="mg-provider-list">
                ${
                  draft?.isNew
                    ? `
                  <div class="mg-provider-item active" data-select-provider="__new__">
                    <span class="mg-provider-avatar" data-tone="${esc(getProviderCategoryTone(draft.presetId))}">${esc(getPresetBadgeCode(draft.presetId, draft.name))}</span>
                    <div class="mg-provider-meta">
                      <div class="mg-provider-name-row">
                        <span class="mg-status-dot warn"></span>
                        <span class="mg-provider-name">${esc(draft.name || '新建 Provider')}</span>
                      </div>
                      <div class="mg-provider-sub">
                        <span class="mg-proto-tag proto-${esc(draft.protocol)}">${esc(draft.protocol)}</span>
                        <span class="mg-model-count-mini">未保存</span>
                      </div>
                    </div>
                  </div>
                `
                    : ''
                }
                ${sidebarListHtml}
              </div>
            </aside>

            <div class="mg-detail">
              ${renderProviderDetailHtml()}
            </div>
          </div>
        `
            : renderSlotsMatrixHtml()
        }
      </div>
    `;

    bindEvents();
  }

  async function handleSaveProvider() {
    if (!draft || savingProvider) return;
    let payload;
    try {
      payload = buildProviderPayloadFromDraft(draft);
    } catch (err) {
      toast(err?.message || '表单校验失败', 'warn');
      return;
    }
    if (!payload.name) {
      toast('请填写 Provider 显示名称', 'warn');
      return;
    }
    if (!payload.baseUrl) {
      toast('请填写 API Base URL', 'warn');
      return;
    }

    savingProvider = true;
    render();
    try {
      const res = draft.isNew
        ? await apiPost('/api/model-gateway/providers', payload)
        : await apiPut(`/api/model-gateway/providers/${encodeURIComponent(draft.id)}`, payload);
      if (destroyed) return;

      const savedProv = res?.provider;
      toast(draft.isNew ? `已创建 Provider「${savedProv?.name || payload.name}」` : 'Provider 配置已加密保存', 'ok');
      if (savedProv?.id) {
        selectedProviderId = savedProv.id;
      }
      await loadAll({ preserveSelection: true });
    } catch (err) {
      if (!destroyed) {
        toast(err?.message || '保存 Provider 失败', 'danger');
      }
    } finally {
      savingProvider = false;
      if (!destroyed) render();
    }
  }

  async function handleTestProvider() {
    if (!draft || testingProvider) return;
    let payload;
    try {
      payload = buildProviderPayloadFromDraft(draft);
    } catch (err) {
      toast(err?.message || '请求头格式错误', 'warn');
      return;
    }
    if (!payload.baseUrl) {
      toast('请先填写 API Base URL 再测试连接', 'warn');
      return;
    }

    testingProvider = true;
    probeResult = null;
    render();
    try {
      let res;
      if (draft.isNew) {
        res = await apiPost('/api/model-gateway/providers/test', payload);
      } else {
        // Send empty object if unchanged so backend persists last_test_status on the saved row
        const body = draftDirty ? payload : {};
        res = await apiPost(`/api/model-gateway/providers/${encodeURIComponent(draft.id)}/test`, body);
      }
      if (destroyed) return;
      probeResult = res?.result || { ok: false, error: '未收到探测结果' };
      if (probeResult.ok) {
        toast(`连接成功 (${probeResult.latencyMs} ms · ${probeResult.modelCount} 模型)`, 'ok');
        if (!draft.isNew && !draftDirty) {
          const prov = providers.find((p) => p.id === draft.id);
          if (prov) {
            prov.lastTestStatus = 'ok';
            prov.lastTestLatencyMs = probeResult.latencyMs;
            prov.lastTestError = '';
            prov.lastTestedAt = new Date().toISOString();
          }
        }
      } else {
        toast(diagnoseProbeFailure(probeResult).title, 'danger');
      }
    } catch (err) {
      if (!destroyed) {
        probeResult = { ok: false, error: err?.message || '探测请求失败', statusCode: err?.status || 0 };
        toast(err?.message || '连接探测失败', 'danger');
      }
    } finally {
      testingProvider = false;
      if (!destroyed) render();
    }
  }

  async function handleDeleteProvider() {
    if (!draft || draft.isNew) return;
    const confirmed = await confirmAction({
      title: '删除模型 Provider',
      message: `确定要删除「${draft.name}」吗？其模型目录及关联的 Vault API Key 密钥也将一并安全清除，并从槽位路由中解绑。`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!confirmed || destroyed) return;

    try {
      await apiDelete(`/api/model-gateway/providers/${encodeURIComponent(draft.id)}`);
      if (destroyed) return;
      toast(`已删除 Provider「${draft.name}」`, 'ok');
      selectedProviderId = '';
      probeResult = null;
      await loadAll({ preserveSelection: false });
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除 Provider 失败', 'danger');
    }
  }

  async function handleSyncModels() {
    if (!draft || draft.isNew || syncingModels) return;
    syncingModels = true;
    render();
    try {
      const res = await apiPost(`/api/model-gateway/providers/${encodeURIComponent(draft.id)}/models/sync`, {});
      if (destroyed) return;
      if (Array.isArray(res?.models)) {
        draft.models = res.models;
        const p = providers.find((item) => item.id === draft.id);
        if (p) {
          p.models = res.models;
          p.modelCount = res.models.length;
          p.lastTestStatus = 'ok';
          p.lastTestLatencyMs = res.latencyMs || 0;
        }
      }
      toast(`模型同步完成：发现 ${res?.discoveredCount ?? 0} 个（新增 ${res?.added ?? 0}，更新 ${res?.updated ?? 0}）`, 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '拉取模型列表失败', 'danger');
    } finally {
      syncingModels = false;
      if (!destroyed) render();
    }
  }

  async function handleUpsertModel(modelPayload, successMsg = '') {
    if (!draft || draft.isNew) return;
    try {
      const res = await apiPost(`/api/model-gateway/providers/${encodeURIComponent(draft.id)}/models`, modelPayload);
      if (destroyed) return;
      const updated = res?.model;
      if (updated) {
        const idx = draft.models.findIndex((m) => m.modelId === updated.modelId);
        if (idx >= 0) draft.models[idx] = updated;
        else draft.models.unshift(updated);
        const p = providers.find((item) => item.id === draft.id);
        if (p) {
          p.models = [...draft.models];
          p.modelCount = draft.models.length;
        }
      }
      if (successMsg) toast(successMsg, 'ok');
      const listEl = hostEl.querySelector('#mgCatalogList');
      if (listEl) {
        listEl.innerHTML = renderCatalogRowsHtml();
        bindCatalogRowEvents(listEl);
      }
    } catch (err) {
      if (!destroyed) toast(err?.message || '更新模型失败', 'danger');
    }
  }

  async function handleDeleteModel(modelId) {
    if (!draft || draft.isNew || !modelId) return;
    try {
      await apiDelete(`/api/model-gateway/providers/${encodeURIComponent(draft.id)}/models/${encodeURIComponent(modelId)}`);
      if (destroyed) return;
      draft.models = draft.models.filter((m) => m.modelId !== modelId);
      const p = providers.find((item) => item.id === draft.id);
      if (p) {
        p.models = [...draft.models];
        p.modelCount = draft.models.length;
      }
      toast(`已移除模型 ${modelId}`, 'ok');
      render();
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除模型失败', 'danger');
    }
  }

  async function handleSaveSlots() {
    if (savingSlots) return;
    savingSlots = true;
    render();
    try {
      const payloadSlots = {};
      for (const meta of slotsMeta) {
        const s = slotsDraft[meta.id] || {};
        payloadSlots[meta.id] = {
          primaryProviderId: String(s.primaryProviderId || '').trim(),
          primaryModelId: String(s.primaryModelId || '').trim(),
          fallbacks: Array.isArray(s.fallbacks) ? s.fallbacks : [],
        };
      }
      const res = await apiPut('/api/model-gateway/slots', { slots: payloadSlots });
      if (destroyed) return;
      if (res?.slots) {
        slots = res.slots;
        syncSlotsDraftFromServer(slots);
      }
      toast('5 槽位智能路由矩阵已保存并生效', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存槽位路由失败', 'danger');
    } finally {
      savingSlots = false;
      if (!destroyed) render();
    }
  }

  function bindCatalogRowEvents(listEl) {
    if (!listEl) return;
    listEl.querySelectorAll('[data-model-toggle]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const modelId = chk.getAttribute('data-model-toggle');
        handleUpsertModel({ modelId, enabled: Boolean(chk.checked) });
      });
    });

    listEl.querySelectorAll('[data-model-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modelId = btn.getAttribute('data-model-tag');
        const tag = btn.getAttribute('data-tag');
        const model = draft?.models?.find((m) => m.modelId === modelId);
        if (!model || !tag) return;
        const curTags = Array.isArray(model.tags) ? [...model.tags] : [];
        const nextTags = curTags.includes(tag) ? curTags.filter((t) => t !== tag) : [...curTags, tag];
        handleUpsertModel({ modelId, tags: nextTags });
      });
    });

    listEl.querySelectorAll('[data-model-save-price]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modelId = btn.getAttribute('data-model-save-price');
        const row = btn.closest('[data-model-row]');
        const inVal = Number(row?.querySelector('[data-model-in-price]')?.value || 0);
        const outVal = Number(row?.querySelector('[data-model-out-price]')?.value || 0);
        handleUpsertModel(
          {
            modelId,
            inputPricePer1M: Math.max(0, Number.isFinite(inVal) ? inVal : 0),
            outputPricePer1M: Math.max(0, Number.isFinite(outVal) ? outVal : 0),
          },
          `已保存 ${modelId} 定价`
        );
      });
    });

    listEl.querySelectorAll('[data-model-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modelId = btn.getAttribute('data-model-delete');
        handleDeleteModel(modelId);
      });
    });
  }

  function bindEvents() {
    // Sub-tabs
    hostEl.querySelectorAll('[data-mg-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-mg-subtab');
        if (!next || next === activeSubTab) return;
        activeSubTab = next;
        render();
      });
    });

    // Topbar & Add CTAs
    hostEl.querySelector('#mgBtnRefreshAll')?.addEventListener('click', () => loadAll({ preserveSelection: true }));
    hostEl.querySelector('#mgBtnTopAdd')?.addEventListener('click', openPresetPickerModal);
    hostEl.querySelector('#mgBtnAddProvider')?.addEventListener('click', openPresetPickerModal);
    hostEl.querySelector('#mgEmptyAddProvider')?.addEventListener('click', openPresetPickerModal);
    hostEl.querySelector('#mgSlotsGoAdd')?.addEventListener('click', openPresetPickerModal);

    // Sidebar Provider Selection
    hostEl.querySelectorAll('[data-select-provider]').forEach((item) => {
      const activate = () => {
        const pid = item.getAttribute('data-select-provider');
        if (!pid || pid === selectedProviderId) return;
        if (pid === '__new__') return;
        selectProvider(pid);
        render();
      };
      item.addEventListener('click', (e) => {
        if (e.target.closest('[data-stop-select]')) return;
        activate();
      });
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });

    // Sidebar Quick Enable Toggle
    hostEl.querySelectorAll('[data-toggle-provider-enabled]').forEach((chk) => {
      chk.addEventListener('change', async () => {
        const pid = chk.getAttribute('data-toggle-provider-enabled');
        const nextEnabled = Boolean(chk.checked);
        try {
          const res = await apiPut(`/api/model-gateway/providers/${encodeURIComponent(pid)}`, { enabled: nextEnabled });
          if (destroyed) return;
          const idx = providers.findIndex((p) => p.id === pid);
          if (idx >= 0 && res?.provider) providers[idx] = res.provider;
          if (draft && draft.id === pid) draft.enabled = nextEnabled;
          toast(nextEnabled ? 'Provider 已启用' : 'Provider 已停用', 'ok');
          render();
        } catch (err) {
          if (!destroyed) {
            toast(err?.message || '切换启用状态失败', 'danger');
            render();
          }
        }
      });
    });

    // Provider Detail Form Inputs
    if (draft && activeSubTab === 'providers') {
      const markDirty = () => {
        draftDirty = true;
      };

      hostEl.querySelector('#mgDismissProbe')?.addEventListener('click', () => {
        probeResult = null;
        render();
      });
      hostEl.querySelector('#mgInputEnabled')?.addEventListener('change', (e) => {
        draft.enabled = Boolean(e.target.checked);
        markDirty();
      });
      hostEl.querySelector('#mgInputName')?.addEventListener('input', (e) => {
        draft.name = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgInputProtocol')?.addEventListener('change', (e) => {
        draft.protocol = e.target.value;
        if (draft.protocol === 'ollama-native') draft.allowNoKey = true;
        markDirty();
        render();
      });
      hostEl.querySelector('#mgInputBaseUrl')?.addEventListener('input', (e) => {
        draft.baseUrl = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgInputApiKey')?.addEventListener('input', (e) => {
        draft.apiKey = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgInputClearKey')?.addEventListener('change', (e) => {
        draft.clearApiKey = Boolean(e.target.checked);
        if (draft.clearApiKey) draft.apiKey = '';
        markDirty();
        render();
      });
      hostEl.querySelector('#mgToggleSecretVis')?.addEventListener('click', () => {
        showSecret = !showSecret;
        const inp = hostEl.querySelector('#mgInputApiKey');
        const btn = hostEl.querySelector('#mgToggleSecretVis');
        if (inp) inp.type = showSecret ? 'text' : 'password';
        if (btn) btn.textContent = showSecret ? '隐藏' : '显示';
      });
      hostEl.querySelector('#mgInputAdminExt')?.addEventListener('change', (e) => {
        draft.adminExtension = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgInputAllowNoKey')?.addEventListener('change', (e) => {
        draft.allowNoKey = Boolean(e.target.checked);
        markDirty();
      });
      hostEl.querySelector('#mgInputTlsInsecure')?.addEventListener('change', (e) => {
        draft.tlsInsecure = Boolean(e.target.checked);
        markDirty();
      });
      hostEl.querySelector('#mgToggleExtraHeaders')?.addEventListener('click', () => {
        showExtraHeaders = !showExtraHeaders;
        render();
      });
      hostEl.querySelector('#mgInputExtraHeaders')?.addEventListener('input', (e) => {
        draft.extraHeadersText = e.target.value;
        markDirty();
      });

      // Quota fields
      hostEl.querySelector('#mgQuotaMode')?.addEventListener('change', (e) => {
        const nextMode = e.target.value;
        draft.quotaConfig.mode = nextMode;
        if (nextMode === 'provider-balance-api' && !BALANCE_ADAPTERS.some((a) => a.id === draft.quotaConfig.adapterId)) {
          draft.quotaConfig.adapterId = BALANCE_ADAPTERS[0].id;
        } else if (nextMode === 'gateway-admin-api' && !GATEWAY_ADAPTERS.some((a) => a.id === draft.quotaConfig.adapterId)) {
          draft.quotaConfig.adapterId = GATEWAY_ADAPTERS[0].id;
        }
        markDirty();
        render();
      });
      hostEl.querySelector('#mgQuotaAdapter')?.addEventListener('change', (e) => {
        draft.quotaConfig.adapterId = e.target.value;
        markDirty();
        render();
      });
      hostEl.querySelector('#mgQuotaUserId')?.addEventListener('input', (e) => {
        draft.quotaConfig.userId = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaExtHook')?.addEventListener('input', (e) => {
        draft.quotaConfig.extensionHookId = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaMonthlyBudget')?.addEventListener('input', (e) => {
        draft.quotaConfig.monthlyBudgetUsd = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaWarnPct')?.addEventListener('input', (e) => {
        draft.quotaConfig.warningThresholdPct = Number(e.target.value) || 80;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaAutoFallback')?.addEventListener('change', (e) => {
        draft.quotaConfig.autoFallbackOnExhausted = Boolean(e.target.checked);
        markDirty();
      });
      hostEl.querySelector('#mgQuotaCustomUrl')?.addEventListener('input', (e) => {
        draft.quotaConfig.customUrl = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaUsedPath')?.addEventListener('input', (e) => {
        draft.quotaConfig.usedPath = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaTotalPath')?.addEventListener('input', (e) => {
        draft.quotaConfig.totalPath = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaRemainingPath')?.addEventListener('input', (e) => {
        draft.quotaConfig.remainingPath = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaResetAtPath')?.addEventListener('input', (e) => {
        draft.quotaConfig.resetAtPath = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaUnit')?.addEventListener('input', (e) => {
        draft.quotaConfig.unit = e.target.value;
        markDirty();
      });
      hostEl.querySelector('#mgQuotaMethod')?.addEventListener('change', (e) => {
        draft.quotaConfig.method = e.target.value;
        markDirty();
      });

      // Form Submit / Test / Delete / Cancel
      hostEl.querySelector('#mgProviderForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleSaveProvider();
      });
      hostEl.querySelector('#mgBtnTestConn')?.addEventListener('click', handleTestProvider);
      hostEl.querySelector('#mgBtnDeleteProvider')?.addEventListener('click', handleDeleteProvider);
      hostEl.querySelector('#mgBtnCancelNew')?.addEventListener('click', () => {
        selectProvider(providers[0]?.id || '');
        render();
      });

      // Catalog Actions
      hostEl.querySelector('#mgBtnSyncModels')?.addEventListener('click', handleSyncModels);
      hostEl.querySelector('#mgBtnToggleManualModel')?.addEventListener('click', () => {
        manualModelOpen = !manualModelOpen;
        render();
        if (manualModelOpen) hostEl.querySelector('#mgManualModelId')?.focus();
      });
      hostEl.querySelector('#mgCancelManualModel')?.addEventListener('click', () => {
        manualModelOpen = false;
        render();
      });
      hostEl.querySelector('#mgManualModelForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (addingManualModel) return;
        const modelId = String(hostEl.querySelector('#mgManualModelId')?.value || '').trim();
        if (!modelId) {
          toast('请输入 Model ID', 'warn');
          return;
        }
        const label = String(hostEl.querySelector('#mgManualModelLabel')?.value || '').trim() || modelId;
        const contextWindow = Number(hostEl.querySelector('#mgManualModelCtx')?.value || 0) || 0;
        const inputPricePer1M = Number(hostEl.querySelector('#mgManualInPrice')?.value || 0) || 0;
        const outputPricePer1M = Number(hostEl.querySelector('#mgManualOutPrice')?.value || 0) || 0;
        const tags = Array.from(hostEl.querySelectorAll('input[name="mgManualTag"]:checked')).map((el) => el.value);

        addingManualModel = true;
        render();
        try {
          await handleUpsertModel(
            { modelId, label, enabled: true, source: 'manual', contextWindow, tags, inputPricePer1M, outputPricePer1M },
            `已添加模型 ${modelId}`
          );
          manualModelOpen = false;
        } finally {
          addingManualModel = false;
          if (!destroyed) render();
        }
      });

      // Search models live without re-rendering whole panel (preserves IME!)
      hostEl.querySelector('#mgModelSearch')?.addEventListener('input', (e) => {
        modelSearch = e.target.value;
        const listEl = hostEl.querySelector('#mgCatalogList');
        if (listEl) {
          listEl.innerHTML = renderCatalogRowsHtml();
          bindCatalogRowEvents(listEl);
        }
      });

      bindCatalogRowEvents(hostEl.querySelector('#mgCatalogList'));
    }

    // 5-Slot Router Matrix Events
    if (activeSubTab === 'slots') {
      hostEl.querySelector('#mgBtnSaveSlots')?.addEventListener('click', handleSaveSlots);

      hostEl.querySelectorAll('[data-slot-primary-provider]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const slotId = sel.getAttribute('data-slot-primary-provider');
          const nextPid = sel.value;
          const s = slotsDraft[slotId];
          if (!s) return;
          s.primaryProviderId = nextPid;
          const prov = providers.find((p) => p.id === nextPid);
          const firstEnabled = (prov?.models || []).find((m) => m.enabled) || prov?.models?.[0];
          s.primaryModelId = firstEnabled ? firstEnabled.modelId : '';
          render();
        });
      });

      hostEl.querySelectorAll('[data-slot-primary-model]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const slotId = sel.getAttribute('data-slot-primary-model');
          if (slotsDraft[slotId]) slotsDraft[slotId].primaryModelId = sel.value;
        });
      });

      hostEl.querySelectorAll('[data-slot-fb-provider]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const slotId = sel.getAttribute('data-slot-fb-provider');
          const nextPid = sel.value;
          const prov = providers.find((p) => p.id === nextPid);
          const firstEnabled = (prov?.models || []).find((m) => m.enabled) || prov?.models?.[0];
          fbAdderState[slotId] = {
            providerId: nextPid,
            modelId: firstEnabled ? firstEnabled.modelId : '',
          };
          render();
        });
      });

      hostEl.querySelectorAll('[data-slot-fb-model]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const slotId = sel.getAttribute('data-slot-fb-model');
          fbAdderState[slotId] = {
            ...(fbAdderState[slotId] || { providerId: '' }),
            modelId: sel.value,
          };
        });
      });

      hostEl.querySelectorAll('[data-slot-fb-add]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const slotId = btn.getAttribute('data-slot-fb-add');
          const s = slotsDraft[slotId];
          const adder = fbAdderState[slotId];
          if (!s || !adder?.providerId || !adder?.modelId) {
            toast('请先选择备选回退的 Provider 与模型', 'warn');
            return;
          }
          const dup = s.fallbacks.some((f) => f.providerId === adder.providerId && f.modelId === adder.modelId);
          if (dup) {
            toast('该回退模型已存在于列表', 'info');
            return;
          }
          if (s.fallbacks.length >= 8) {
            toast('每个槽位最多配置 8 个回退项', 'warn');
            return;
          }
          s.fallbacks.push({ providerId: adder.providerId, modelId: adder.modelId });
          fbAdderState[slotId] = { providerId: '', modelId: '' };
          render();
        });
      });

      hostEl.querySelectorAll('[data-slot-fb-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const slotId = btn.getAttribute('data-slot-fb-remove');
          const idx = Number(btn.getAttribute('data-fb-idx'));
          const s = slotsDraft[slotId];
          if (!s || !Number.isInteger(idx)) return;
          s.fallbacks.splice(idx, 1);
          render();
        });
      });
    }
  }

  loadAll({ preserveSelection: false });

  return () => {
    destroyed = true;
  };
}
