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
  openModal,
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
  ollama: 'OL',
  litellm: 'LL',
  newapi: 'NA',
  cliproxyapi: 'CP',
  vllm: 'VL',
  custom: 'CU',
};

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
 * Export 2: Full Dynamic Model Gateway Management Panel (Settings → 模型网关)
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
    const groupedHtml = PRESET_CATEGORIES.map((cat) => {
      const items = presets.filter((p) => p.category === cat.id);
      if (items.length === 0) return '';
      return `
        <div class="mg-preset-group">
          <div class="mg-preset-group-title">
            <span>${esc(cat.label)}</span>
            <span class="mg-label-hint">· ${esc(cat.desc)}</span>
          </div>
          <div class="mg-preset-grid">
            ${items
              .map(
                (p) => `
              <button type="button" class="mg-preset-card" data-pick-preset="${esc(p.id)}">
                <div class="mg-preset-card-top">
                  <span class="mg-provider-avatar" data-tone="${esc(p.category || 'custom')}">${esc(getPresetBadgeCode(p.id, p.name))}</span>
                  <div style="min-width:0;">
                    <div class="mg-preset-name">${esc(p.name)}</div>
                  </div>
                </div>
                <div class="mg-preset-desc">${esc(p.description || '')}</div>
                <div class="mg-preset-foot">
                  <span class="mg-proto-tag proto-${esc(p.protocol)}">${esc(p.protocol)}</span>
                  ${p.requiresApiKey === false ? `<span class="mg-mode-chip">免 Key</span>` : ''}
                  ${p.defaultQuotaMode === 'provider-balance-api' ? `<span class="mg-mode-chip">官方余额</span>` : ''}
                  ${p.defaultQuotaMode === 'gateway-admin-api' ? `<span class="mg-mode-chip">网关额度</span>` : ''}
                </div>
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `;
    }).join('');

    openModal({
      title: '添加模型 Provider',
      subtitle: '从 17 个主流厂商、聚合网关与本地推理预设中一键预填协议与额度配置',
      width: 780,
      contentHtml: `<div class="mg-preset-modal">${groupedHtml || '<div class="mg-card-sub">暂无可用预设</div>'}</div>`,
      onMount(bodyEl, { close }) {
        bodyEl.querySelectorAll('[data-pick-preset]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const presetId = btn.getAttribute('data-pick-preset');
            const preset = getPresetById(presetId) || { id: 'custom', name: '自定义厂商 / 网关', protocol: 'openai-chat' };
            close();
            activeSubTab = 'providers';
            selectedProviderId = '__new__';
            draft = createDraftFromPreset(preset);
            draftDirty = true;
            showSecret = false;
            showExtraHeaders = false;
            probeResult = null;
            manualModelOpen = false;
            render();
            requestAnimationFrame(() => {
              const focusTarget = draft.baseUrl ? '#mgInputApiKey' : '#mgInputBaseUrl';
              hostEl.querySelector(focusTarget)?.focus();
            });
          });
        });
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
