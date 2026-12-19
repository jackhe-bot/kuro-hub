/**
 * Kuro Hub — Plugin Configuration Center (插件配置中心)
 *
 * Strictly backed by `/api/plugins/*`, `/api/panel-layout`, and `/api/home-layout`.
 * Features:
 *  - Full-Width Multi-Column Card Wall (sticky Liquid Glass filter bar, dual-section
 *    panel/background grid, search, status/category/source filters, live toggle w/ 409 cascade)
 *  - Right Slide-Out Config Drawer (portal on document.body, dynamic settingsUI tabs,
 *    Vault secret binding, isolated SQLite storage, Nav/Appearance, AI/MCP, Agent, customPanels)
 *  - Panel Layout Organizer (1:1 left-sidebar drag-drop groups & standalone zone, Home Bento Editor)
 *  - Floating README Documentation Modal & Custom Agent-Interactive Plugin Creator Modal
 *  - Strict XSS escaping via `esc()` & safe URL validation via `safeUrl()`
 */

import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import {
  confirmAction,
  copyText,
  emptyStateHtml,
  esc,
  fmtBytes,
  fmtRelative,
  openDrawer,
  openModal,
  safeUrl,
  toast,
} from '../components.js';
import { ensureHomeBentoStyles, openHomeLayoutEditor } from './home-bento-widgets.js';

const PM_CSS_ID = 'kuro-plugin-manager-css';
const PM_CSS_HREF = '/styles/plugin-manager.css';

export function ensurePluginManagerStyles() {
  ensureHomeBentoStyles();
  if (typeof document === 'undefined') return;
  if (document.getElementById(PM_CSS_ID)) return;
  const manifest = typeof window !== 'undefined' ? window.__KURO_ASSET_MANIFEST__ : null;
  const manifestMap =
    manifest && typeof manifest === 'object'
      ? manifest.assets && typeof manifest.assets === 'object'
        ? manifest.assets
        : manifest
      : null;
  const cssVer = manifestMap && typeof manifestMap[PM_CSS_HREF] === 'string' ? manifestMap[PM_CSS_HREF] : '';
  const link = document.createElement('link');
  link.id = PM_CSS_ID;
  link.rel = 'stylesheet';
  link.href = cssVer ? `${PM_CSS_HREF}?v=${encodeURIComponent(cssVer)}` : PM_CSS_HREF;
  document.head.appendChild(link);
}

const UI_CATEGORY_FILTERS = [
  {
    id: 'all',
    label: '全部',
    desc: '查看所有内置、扩展目录部署与自定义插件',
  },
  {
    id: 'panel',
    label: '🖥️ 可见面板插件',
    desc: '会显示在左侧 Panel 侧边栏或首页卡片中的可视化插件',
  },
  {
    id: 'background',
    label: '⚙️ 后台能力插件',
    desc: '看不见独立 Panel 页面，但在后台提供模型、密钥、安全、网关、备份或 AI/MCP 能力的插件',
  },
];

const STANDALONE_GROUP_ID = '__standalone__';

const DEFAULT_PANEL_GROUPS = Object.freeze([
  { id: 'portal-assets', label: '导航与图标', tone: 'teal', order: 10 },
  { id: 'personal', label: '个人空间', tone: 'indigo', order: 20 },
  { id: 'net-compute', label: '网络与计算', tone: 'purple', order: 30 },
  { id: 'gateway-sec', label: '网关与安全', tone: 'green', order: 40 },
]);

const BUILTIN_PLUGIN_PRIMARY_VIEW = Object.freeze({
  portal: 'homepage',
  iconhub: 'iconhub',
  'personal-notes': 'notes',
  'personal-ledger': 'ledger',
  pve: 'pve',
  'vps-sub': 'vps-sub',
  mesh: 'mesh',
  openlucky: 'openlucky',
  logs: 'logs',
});

const BUILTIN_DEFAULT_PLACEMENTS = Object.freeze({
  homepage: { groupId: 'portal-assets', order: 10, hidden: false, standalone: false },
  iconhub: { groupId: 'portal-assets', order: 20, hidden: false, standalone: false },
  notes: { groupId: 'personal', order: 10, hidden: false, standalone: false },
  ledger: { groupId: 'personal', order: 20, hidden: false, standalone: false },
  pve: { groupId: 'net-compute', order: 10, hidden: false, standalone: false },
  'vps-sub': { groupId: 'net-compute', order: 20, hidden: false, standalone: false },
  mesh: { groupId: 'net-compute', order: 30, hidden: false, standalone: false },
  openlucky: { groupId: 'gateway-sec', order: 10, hidden: false, standalone: false },
  logs: { groupId: STANDALONE_GROUP_ID, order: 10, hidden: false, standalone: true },
});

const LEGACY_GROUP_ALIASES = Object.freeze({
  workspace: 'portal-assets',
  'portal-assets': 'portal-assets',
  personal: 'personal',
  'personal-space': 'personal',
  infra: 'net-compute',
  'net-compute': 'net-compute',
  'gateway-sec': 'gateway-sec',
});

const GROUP_TONE_CHOICES = Object.freeze([
  { id: 'teal', label: '青绿' },
  { id: 'indigo', label: '靛蓝' },
  { id: 'purple', label: '紫色' },
  { id: 'green', label: '翠绿' },
  { id: 'blue', label: '海蓝' },
  { id: 'amber', label: '琥珀' },
  { id: 'danger', label: '珊瑚红' },
  { id: 'neutral', label: '石墨灰' },
]);

const PLUGIN_BUILTIN_SVGS = Object.freeze({
  portal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><line x1="9" y1="4" x2="9" y2="20"/><line x1="13" y1="9" x2="17" y2="9"/><line x1="13" y1="13" x2="17" y2="13"/></svg>`,
  iconhub: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5l2.5-3 2 2.5 2.5-3.5 2 4H8.5z"/><circle cx="9.5" cy="9" r="1.2"/></svg>`,
  'personal-notes': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><line x1="9" y1="7" x2="16" y2="7"/><line x1="9" y1="11" x2="14" y2="11"/></svg>`,
  'personal-ledger': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2.5"/><line x1="2" y1="10" x2="22" y2="10"/><path d="M16 14h2.5"/></svg>`,
  pve: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><circle cx="6" cy="7" r="1"/><circle cx="6" cy="17" r="1"/></svg>`,
  'vps-sub': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`,
  mesh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M10.8 7.2L6.2 15.8M13.2 7.2l4.6 8.6M7.5 18h9"/></svg>`,
  openlucky: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M2 12h20"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`,
  gateway: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16"/><path d="M14 6l6 6-6 6"/><circle cx="6" cy="12" r="2"/></svg>`,
  waf: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>`,
  'agent-chat': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
  'model-gateway': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/></svg>`,
  vault: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
  logs: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M7.5 12h2.2l1.3-2.6 2 5.2 1.3-2.6h2.2"/></svg>`,
  backup: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
});

const NAV_ZONES = [
  { id: 'panel-group', label: 'Panel 左侧分组 (panel-group)' },
  { id: 'panel-bottom', label: 'Panel 顶级独立入口 (panel-bottom)' },
  { id: 'panel-top', label: 'Panel 顶部独立项 (panel-top)' },
  { id: 'chat-sidebar', label: 'Chat 侧边栏 (chat-sidebar)' },
  { id: 'settings-tab', label: '设置页签 (settings-tab)' },
  { id: 'hidden', label: '隐藏导航 (hidden)' },
];

const TONE_OPTIONS = ['teal', 'indigo', 'purple', 'green', 'blue', 'amber', 'danger', 'neutral'];

const DEFAULT_ROLES = [
  { id: 'chief', name: '主助理 · 小黑 (chief)' },
  { id: 'operator', name: '运维专家 (operator)' },
  { id: 'guardian', name: '安全守卫 (guardian)' },
  { id: 'office', name: '效率秘书 (office)' },
  { id: 'analyst', name: '数据分析 (analyst)' },
  { id: 'coder', name: '代码工程 (coder)' },
];

const SOURCE_LABELS = {
  builtin: { label: '内置', shortLabel: '内置', cls: 'is-source-builtin' },
  extension: { label: '扩展目录部署', shortLabel: '扩展', cls: 'is-source-extension' },
  custom: { label: '自定义配置', shortLabel: '自定义', cls: 'is-source-custom' },
};

const SOURCE_FILTER_OPTIONS = [
  { id: 'all', label: '全部来源' },
  { id: 'builtin', label: '内置' },
  { id: 'extension', label: '扩展' },
  { id: 'custom', label: '自定义' },
];

const CUSTOM_PRESETS = [
  {
    id: 'agent-mail-ticket',
    title: '自定义邮件/工单 Agent 插件',
    desc: 'HTTP 动作桥接 + 定时巡检 + 收件箱提案与红线保护',
    build: () => ({
      id: 'custom-ticket-agent',
      name: '工单与邮件助理源',
      shortName: '工单源',
      protocol: 'http-service',
      category: 'ai',
      tone: 'teal',
      description: '轮询外部邮件/工单 API，由 Agent 自动分诊摘要并生成回复草稿。',
      navZone: 'hidden',
      navGroup: 'portal-assets',
      baseUrl: 'http://127.0.0.1:8787',
      authType: 'bearer',
      proactiveEnabled: true,
      triggerMode: 'poll',
      pollEndpoint: '/v1/events?status=open',
      intervalSec: 180,
      defaultAutonomy: 'propose',
      triagePromptHint: '阅读来信或工单标题与正文，提炼关键诉求并起草礼貌回复；严禁未经确认直接外发。',
      redlines: '禁止未经人工确认对外发送邮件或回复\n禁止自动关闭高优先级工单',
      mcpNamespace: 'ticket_agent',
      mcpSystemHint: '用于检索外部待处理工单并生成回复草稿，外发动作需人工确认。',
    }),
  },
  {
    id: 'webhook-alert',
    title: 'Webhook 主动告警源',
    desc: '接收外部告警 Webhook，自动写入 Agent 收件箱与动态流',
    build: () => ({
      id: 'custom-webhook-alerts',
      name: '外部 Webhook 告警源',
      shortName: '告警源',
      protocol: 'http-service',
      category: 'observability',
      tone: 'amber',
      description: '接收 Alertmanager / Uptime Kuma / GitLab / CI Webhook 推送并交由小黑分诊。',
      navZone: 'hidden',
      navGroup: 'portal-assets',
      baseUrl: '',
      authType: 'bearer',
      proactiveEnabled: true,
      triggerMode: 'webhook',
      pollEndpoint: '',
      intervalSec: 300,
      defaultAutonomy: 'notify_only',
      triagePromptHint: '评估告警严重程度、定位可能根因并整理排查步骤。',
      redlines: '仅推送诊断与建议，禁止自动重启生产服务',
      mcpNamespace: 'webhook_alerts',
      mcpSystemHint: '接收外部监控告警 Webhook 事件。',
    }),
  },
  {
    id: 'external-mcp',
    title: '外部 MCP 工具服务',
    desc: '接入远程 Streamable HTTP / SSE MCP Server，自动继承角色授权',
    build: () => ({
      id: 'custom-mcp-server',
      name: '外部 MCP 工具集',
      shortName: '外部MCP',
      protocol: 'mcp-only',
      category: 'ai',
      tone: 'indigo',
      description: '通过 Streamable HTTP / SSE 连接外部 MCP Server，让多角色按权限调用其工具。',
      navZone: 'hidden',
      navGroup: 'portal-assets',
      mcpUrl: 'http://127.0.0.1:3001/mcp',
      mcpTransport: 'streamable-http',
      authType: 'bearer',
      mcpNamespace: 'ext_mcp',
      mcpSystemHint: '外部扩展 MCP 工具，遵循角色与单工具审批策略。',
      proactiveEnabled: false,
    }),
  },
  {
    id: 'iframe-panel',
    title: 'Web 面板 iframe 嵌入',
    desc: '把 Grafana / Portainer / 路由器等内网 Web 页面直接嵌入左侧 Panel',
    build: () => ({
      id: 'custom-web-panel',
      name: '自托管 Web 面板',
      shortName: 'Web面板',
      protocol: 'iframe-embed',
      category: 'workspace',
      tone: 'blue',
      description: '以沙盒化全高视图直接嵌入左侧导航，支持暗色主题联动与一键新窗口打开。',
      navZone: 'panel-group',
      navGroup: 'portal-assets',
      iframeUrl: 'http://127.0.0.1:3000',
      proactiveEnabled: false,
    }),
  },
  {
    id: 'declarative-card',
    title: '零代码 JSON 首页卡片',
    desc: '拉取 JSON API 并通过 5 套内置 Bento 模板渲染在首页',
    build: () => ({
      id: 'custom-home-kpi',
      name: '自定义 JSON 指标卡片',
      shortName: 'JSON卡片',
      protocol: 'declarative-card',
      category: 'custom',
      tone: 'green',
      description: '零代码配置 HTTP JSON 数据源与字段映射，直接作为首页 Bento 卡片展示。',
      navZone: 'panel-group',
      navGroup: 'portal-assets',
      widgetTemplate: 'stat-kpi',
      widgetSlot: 'hero-kpi',
      widgetSize: 'sm',
      widgetDataUrl: '',
      widgetStaticJson: JSON.stringify(
        {
          value: '99.98',
          unit: '%',
          delta: '+0.02%',
          trend: 'up',
          subtitle: '最近 24 小时服务可用率',
        },
        null,
        2
      ),
      proactiveEnabled: false,
    }),
  },
];

function getPluginPrimaryViewKey(plugin) {
  const first = Array.isArray(plugin?.nav?.items) ? plugin.nav.items[0] : null;
  const raw = first?.view || first?.viewId || first?.id || BUILTIN_PLUGIN_PRIMARY_VIEW[plugin?.id] || plugin?.id || '';
  return String(raw).trim().toLowerCase();
}

function resolvePluginUiCategory(plugin) {
  const explicit = String(plugin?.uiCategory || '').trim().toLowerCase();
  if (explicit === 'panel' || explicit === 'background') {
    return explicit;
  }
  const zone = String(
    plugin?.uiOverride?.customZone || plugin?.nav?.zone || plugin?.manifest?.nav?.zone || ''
  )
    .trim()
    .toLowerCase();
  const protocol = String(plugin?.protocol || plugin?.manifest?.protocol || '').trim().toLowerCase();
  const hasNavItems = Array.isArray(plugin?.nav?.items) && plugin.nav.items.length > 0;
  const hasHomeWidgets = Array.isArray(plugin?.homeWidgets) && plugin.homeWidgets.length > 0;

  if (zone.startsWith('panel-') && hasNavItems) return 'panel';
  if (protocol === 'iframe-embed' || protocol === 'declarative-card') return 'panel';
  if (hasHomeWidgets && zone !== 'chat-sidebar' && zone !== 'settings-tab' && zone !== 'hidden') return 'panel';
  return 'background';
}

function resolvePluginUiCategoryLabel(plugin) {
  if (plugin?.uiCategoryLabel) return String(plugin.uiCategoryLabel);
  return resolvePluginUiCategory(plugin) === 'panel' ? '可见面板插件' : '后台能力插件';
}

function normalizeInspectorTabKey(rawTab) {
  const key = String(rawTab || '').trim().toLowerCase();
  if (key === 'nav') return 'appearance';
  return key;
}

function resolvePluginSettingsUI(plugin) {
  const uiCat = resolvePluginUiCategory(plugin);
  const raw = plugin?.settingsUI && typeof plugin.settingsUI === 'object' ? plugin.settingsUI : null;
  const rawSec = raw?.sections && typeof raw.sections === 'object' ? raw.sections : null;

  const schemaList = Array.isArray(plugin?.manifest?.configSchema)
    ? plugin.manifest.configSchema
    : Array.isArray(plugin?.configSchema)
      ? plugin.configSchema
      : [];
  const hasConfigFields =
    rawSec?.hasConfigFields !== undefined ? Boolean(rawSec.hasConfigFields) : schemaList.length > 0;
  const hasIsolatedStorage =
    rawSec?.hasIsolatedStorage !== undefined
      ? Boolean(rawSec.hasIsolatedStorage)
      : Boolean(
          plugin?.storage?.storageMode === 'isolated' ||
            plugin?.storage?.dbPath ||
            plugin?.dbStats?.dbPath ||
            plugin?.manifest?.storage?.mode === 'isolated' ||
            plugin?.manifest?.storage?.sqlite
        );
  const hasAppearance = rawSec?.hasAppearance !== undefined ? Boolean(rawSec.hasAppearance) : uiCat === 'panel';
  const mcpMode = String(plugin?.mcpSummary?.mode || plugin?.manifest?.mcp?.mode || 'none').toLowerCase();
  const toolCount = Number(
    plugin?.mcpSummary?.toolCount ||
      plugin?.mcpSummary?.tools?.length ||
      plugin?.manifest?.mcp?.tools?.length ||
      0
  );
  const hasMcp =
    rawSec?.hasMcp !== undefined
      ? Boolean(rawSec.hasMcp)
      : mcpMode !== 'none' || toolCount > 0 || Boolean(plugin?.manifest?.mcp?.enabled);
  const hasAgent =
    rawSec?.hasAgent !== undefined
      ? Boolean(rawSec.hasAgent)
      : Boolean(
          plugin?.agentSummary?.proactiveSource ||
            plugin?.manifest?.agent?.proactiveSource ||
            (Array.isArray(plugin?.agentSummary?.inboxActions) && plugin.agentSummary.inboxActions.length > 0) ||
            (Array.isArray(plugin?.manifest?.agent?.inboxActions) && plugin.manifest.agent.inboxActions.length > 0)
        );

  const customPanels = Array.isArray(raw?.customPanels)
    ? raw.customPanels.filter((cp) => cp && cp.id)
    : Array.isArray(plugin?.manifest?.settingsUI?.customPanels)
      ? plugin.manifest.settingsUI.customPanels.filter((cp) => cp && cp.id)
      : [];

  let tabs = [];
  if (Array.isArray(raw?.tabs) && raw.tabs.length > 0) {
    const seen = new Set();
    for (const t of raw.tabs) {
      const nk = normalizeInspectorTabKey(t);
      if (!nk || seen.has(nk)) continue;
      if (nk === 'appearance' && !hasAppearance) continue;
      if (nk === 'mcp' && !hasMcp) continue;
      if (nk === 'agent' && !hasAgent) continue;
      if (nk === 'config' && !hasConfigFields && !hasIsolatedStorage) continue;
      seen.add(nk);
      tabs.push(nk);
    }
    if (!seen.has('overview')) tabs.push('overview');
  } else {
    if (hasConfigFields || hasIsolatedStorage) tabs.push('config');
    if (hasAppearance) tabs.push('appearance');
    if (hasMcp) tabs.push('mcp');
    if (hasAgent) tabs.push('agent');
    tabs.push('overview');
  }

  return {
    tabs,
    sections: {
      hasConfigFields,
      hasIsolatedStorage,
      hasAppearance,
      hasMcp,
      hasAgent,
    },
    customPanels,
  };
}

function getPluginReadmeSourcePath(plugin) {
  const id = String(plugin?.id || 'plugin');
  const src = String(plugin?.source || 'builtin').toLowerCase();
  if (src === 'extension') return `extensions/${id}/README.md`;
  if (src === 'custom') return `custom/${id}/README.md`;
  return `plugins/${id}/README.md`;
}

function renderPluginIconHtml(plugin) {
  const icon = plugin?.uiOverride?.customIcon || plugin?.nav?.items?.[0]?.icon || null;
  const tone = String(icon?.tone || plugin?.tone || 'teal').toLowerCase();
  const pid = String(plugin?.id || '').toLowerCase();
  let inner = '';
  if (icon?.type === 'emoji' && icon.value) {
    inner = `<span>${esc(icon.value)}</span>`;
  } else if (icon?.type === 'url' && icon.value) {
    const safe = safeUrl(icon.value, { allowRelative: true });
    inner = safe ? `<img src="${esc(safe)}" alt="" loading="lazy" />` : `<span>${esc((plugin?.shortName || plugin?.name || 'P').slice(0, 2))}</span>`;
  } else if (icon?.type === 'iconhub' && icon.value) {
    const slug = String(icon.value).replace(/^\/?i\//, '').replace(/[^a-zA-Z0-9._-]/g, '');
    inner = slug
      ? `<img src="${esc(`/i/${slug}`)}" alt="" loading="lazy" />`
      : `<span>${esc((plugin?.shortName || plugin?.name || 'P').slice(0, 2))}</span>`;
  } else if (PLUGIN_BUILTIN_SVGS[pid]) {
    inner = PLUGIN_BUILTIN_SVGS[pid];
  } else {
    inner = `<span>${esc((plugin?.shortName || plugin?.name || plugin?.id || 'P').slice(0, 2).toUpperCase())}</span>`;
  }
  return `<span class="pm-icon-badge tone-${esc(tone)}" aria-hidden="true">${inner}</span>`;
}

/**
 * Clean, XSS-safe Markdown renderer for plugin README.md files.
 * Supports H1-H4 with deterministic heading IDs for TOC, tables, blockquotes,
 * horizontal rules, lists, inline code/bold/italic, safe links, and
 * language-labeled fenced code blocks with one-click copy buttons.
 */
function renderRichReadmeMarkdown(md, { withCodeCopy = true } = {}) {
  const raw = String(md || '').trim();
  if (!raw) {
    return {
      html: `<div class="muted" style="font-size:12.5px;padding:12px 0;">该插件暂未提供 README.md 说明书。</div>`,
      headings: [],
      codeBlocks: [],
    };
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  const headings = [];
  const codeBlocks = [];
  let inCode = false;
  let codeLang = '';
  let codeLines = [];
  let listType = ''; // 'ul' | 'ol'
  let inTable = false;

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = '';
    }
  };
  const closeTable = () => {
    if (inTable) {
      out.push('</tbody></table></div>');
      inTable = false;
    }
  };

  const formatInline = (text) => {
    let s = esc(text);
    const inlineCodeSlots = [];
    s = s.replace(/`([^`]+)`/g, (_, code) => {
      const idx = inlineCodeSlots.push(`<code>${code}</code>`) - 1;
      return `\u0000IC${idx}\u0000`;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
      const cleanHref = safeUrl(href.replace(/&amp;/g, '&'), { allowRelative: true });
      if (!cleanHref) return label;
      return `<a href="${esc(cleanHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    s = s.replace(/\u0000IC(\d+)\u0000/g, (_, idx) => inlineCodeSlots[Number(idx)] || '');
    return s;
  };

  const emitCodeBlock = () => {
    const codeText = codeLines.join('\n');
    const codeIdx = codeBlocks.push(codeText) - 1;
    const langTag = codeLang
      ? `<span class="pm-code-lang mono">${esc(codeLang)}</span>`
      : '<span class="pm-code-lang mono">code</span>';
    if (withCodeCopy) {
      out.push(
        `<div class="pm-code-block"><div class="pm-code-head">${langTag}<button type="button" class="pm-code-copy-btn" data-readme-copy-code="${codeIdx}">复制</button></div><pre><code>${esc(codeText)}</code></pre></div>`
      );
    } else {
      out.push(`<pre><code>${esc(codeText)}</code></pre>`);
    }
    codeLines = [];
    codeLang = '';
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.trim().match(/^```([a-zA-Z0-9_+-]*)/);

    if (fenceMatch) {
      closeList();
      closeTable();
      if (inCode) {
        emitCodeBlock();
        inCode = false;
      } else {
        inCode = true;
        codeLang = fenceMatch[1] || '';
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      closeTable();
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeList();
      closeTable();
      out.push('<hr class="pm-readme-hr" />');
      continue;
    }

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      closeList();
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      const nextTrimmed = (lines[i + 1] || '').trim();
      if (!inTable && /^\|[\s:-]+(?:\|[\s:-]+)*\|$/.test(nextTrimmed)) {
        out.push(`<div class="pm-table-wrap"><table><thead><tr>${cells.map((c) => `<th>${formatInline(c)}</th>`).join('')}</tr></thead><tbody>`);
        inTable = true;
        i += 1;
        continue;
      }
      if (inTable) {
        out.push(`<tr>${cells.map((c) => `<td>${formatInline(c)}</td>`).join('')}</tr>`);
        continue;
      }
    } else {
      closeTable();
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeList();
      const lvl = heading[1].length;
      const rawText = heading[2].trim();
      const hid = `pm-doc-h-${headings.length}`;
      headings.push({ level: lvl, text: rawText.replace(/[`*_]/g, ''), id: hid });
      out.push(`<h${lvl} id="${hid}">${formatInline(rawText)}</h${lvl}>`);
      continue;
    }

    if (trimmed.startsWith('>')) {
      closeList();
      out.push(`<blockquote>${formatInline(trimmed.replace(/^>\s?/, ''))}</blockquote>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${formatInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listType !== 'ol') {
        closeList();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${formatInline(olMatch[1])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${formatInline(trimmed)}</p>`);
  }

  if (inCode) {
    emitCodeBlock();
  }
  closeList();
  closeTable();

  return {
    html: out.join('\n'),
    headings,
    codeBlocks,
  };
}

function renderSafeReadmeMarkdown(md) {
  return renderRichReadmeMarkdown(md, { withCodeCopy: false }).html;
}

function getAvailableRoles(ctx) {
  const storeRoles = Array.isArray(ctx?.store?.get?.()?.rolesList) ? ctx.store.get().rolesList : [];
  const map = new Map();
  for (const r of DEFAULT_ROLES) {
    map.set(r.id, r);
  }
  for (const r of storeRoles) {
    if (r?.id) {
      map.set(String(r.id).toLowerCase(), {
        id: String(r.id).toLowerCase(),
        name: `${r.name || r.id} (${r.id})`,
      });
    }
  }
  return [...map.values()];
}

export function renderPluginManagerPanel(hostEl, ctx = {}, options = {}) {
  ensurePluginManagerStyles();

  let destroyed = false;
  let activeSubtab = 'plugins'; // 'plugins' | 'panel-layout'
  let activeCategory = 'all';
  let statusFilter = 'all'; // 'all' | 'enabled' | 'disabled'
  let sourceFilter = 'all'; // 'all' | 'builtin' | 'extension' | 'custom'
  let searchQuery = '';
  let loading = true;
  let loadError = '';
  let plugins = [];
  let capabilities = [];
  const togglingIds = new Set();
  let pendingInitialPluginId = String(options?.initialPluginId || '').trim().toLowerCase();
  let pendingInitialTab = String(options?.initialTab || 'config').trim().toLowerCase() || 'config';

  // Right Slide-Out Config Drawer state (mounted as portal on document.body)
  let selectedPluginId = '';
  let drawerOpen = false;
  let drawerBackdropEl = null;
  let drawerCloseTimer = null;
  let drawerKeydownHandler = null;
  let detailTab = normalizeInspectorTabKey(pendingInitialTab) || 'config';
  let detail = null;
  let readme = null;
  let loadingDetail = false;
  let detailError = '';
  let detailRequestSeq = 0;
  let saving = false;
  let syncingMcp = false;
  let rescanning = false;
  let openTesterTool = '';
  let toolArgsMap = {};
  let toolResultMap = {};
  let toolRunning = '';
  let navDraft = null;
  let mcpDraft = null;
  let agentDraft = null;
  let configDraft = {};
  let secretDraft = '';
  let customPanelCleanup = null;
  let customPanelMountSeq = 0;
  const dirtyTabs = new Set();

  // 1:1 Panel Layout state (synced with `/api/panel-layout` & `pluginsBootstrap.panelLayout`)
  let panelLayout = null;
  let panelLayoutSaving = false;
  let createGroupOpen = false;
  let createGroupName = '';
  let createGroupTone = 'blue';
  let renamingGroupId = '';
  let renamingGroupDraft = '';
  let renamingGroupTone = 'blue';
  let dragState = null;

  // Quick add link/embed form state inside Panel Layout tab
  let quickLinkOpen = false;
  let quickLinkSaving = false;

  // Floating README preview modal state & cleanup
  let activeReadmeModalCleanup = null;

  function teardownCustomPanel() {
    if (typeof customPanelCleanup === 'function') {
      try {
        customPanelCleanup();
      } catch {
        // ignore plugin cleanup error
      }
    }
    customPanelCleanup = null;
  }

  function closeReadmeFloatModal() {
    if (typeof activeReadmeModalCleanup === 'function') {
      const fn = activeReadmeModalCleanup;
      activeReadmeModalCleanup = null;
      fn();
    }
  }

  async function openReadmeFloatModal(pluginOrId) {
    if (destroyed || typeof document === 'undefined') return;
    closeReadmeFloatModal();

    const pid = typeof pluginOrId === 'string' ? pluginOrId : String(pluginOrId?.id || '');
    if (!pid) return;
    const summary =
      (typeof pluginOrId === 'object' && pluginOrId) ||
      plugins.find((x) => x.id === pid) ||
      (detail && detail.id === pid ? detail : { id: pid, name: pid, version: '1.0.0', source: 'builtin' });

    const displayName = summary.uiOverride?.customName || summary.name || pid;
    const sourcePath = getPluginReadmeSourcePath(summary);
    let isWide = false;
    let rawMarkdown = '';
    let closed = false;

    const backdrop = document.createElement('div');
    backdrop.id = 'pmReadmeFloatBackdrop';
    backdrop.className = 'pm-readme-float-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', `${displayName} 插件文档预览`);

    backdrop.innerHTML = `
      <div class="pm-readme-float-dialog" id="pmReadmeFloatDialog">
        <div class="pm-readme-float-head">
          <div class="pm-readme-float-ident">
            ${renderPluginIconHtml(summary)}
            <div class="pm-readme-float-title-col">
              <div class="pm-readme-float-title-row">
                <h3 class="pm-readme-float-title">${esc(displayName)}</h3>
                <span class="pm-pill mono">v${esc(summary.version || '1.0.0')}</span>
                <span class="pm-pill is-doc-path mono" title="文档来源路径">${esc(sourcePath)}</span>
              </div>
              <div class="pm-readme-float-sub">${esc(summary.description || '插件说明与使用文档')}</div>
            </div>
          </div>
          <div class="pm-readme-float-actions">
            <button type="button" class="btn btn-tonal btn-sm" id="btnPmReadmeCopyRaw" disabled>📋 复制原文</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btnPmReadmeWide" title="切换宽屏 / 标准宽度">⤢ 宽屏</button>
            <button type="button" class="pm-readme-float-close" id="btnPmReadmeClose" aria-label="关闭文档浮窗" title="关闭 (Esc)">✕</button>
          </div>
        </div>
        <div class="pm-readme-float-main" id="pmReadmeFloatMain">
          <div class="pm-readme-float-body">
            <div class="skeleton-row" style="width:45%;height:20px;border-radius:8px;margin-bottom:12px;"></div>
            <div class="skeleton-row" style="width:100%;height:14px;border-radius:6px;margin-bottom:8px;"></div>
            <div class="skeleton-row" style="width:92%;height:14px;border-radius:6px;margin-bottom:8px;"></div>
            <div class="skeleton-row" style="width:100%;height:120px;border-radius:12px;margin-top:14px;"></div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);
    requestAnimationFrame(() => {
      if (!closed) backdrop.classList.add('is-open');
    });

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeReadmeFloatModal();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    activeReadmeModalCleanup = () => {
      if (closed) return;
      closed = true;
      window.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeReadmeFloatModal();
    });
    backdrop.querySelector('#btnPmReadmeClose')?.addEventListener('click', () => closeReadmeFloatModal());
    backdrop.querySelector('#btnPmReadmeWide')?.addEventListener('click', (e) => {
      isWide = !isWide;
      const dlg = backdrop.querySelector('#pmReadmeFloatDialog');
      if (dlg) dlg.classList.toggle('is-wide', isWide);
      e.currentTarget.textContent = isWide ? '⤡ 标准' : '⤢ 宽屏';
    });
    backdrop.querySelector('#btnPmReadmeCopyRaw')?.addEventListener('click', () => {
      if (rawMarkdown) {
        copyText(rawMarkdown, '已复制 README Markdown 原文');
      }
    });

    try {
      const rRes = await apiGet(`/api/plugins/${encodeURIComponent(pid)}/readme`);
      if (closed || destroyed) return;
      rawMarkdown = String(rRes?.content || '').trim();
      const copyBtn = backdrop.querySelector('#btnPmReadmeCopyRaw');
      if (copyBtn) copyBtn.disabled = !rawMarkdown;

      const mainHost = backdrop.querySelector('#pmReadmeFloatMain');
      if (!mainHost) return;

      if (!rawMarkdown) {
        mainHost.innerHTML = `
          <div class="pm-readme-float-body">
            ${emptyStateHtml({
              title: '暂无独立 README 文档',
              desc: `未在 ${sourcePath} 找到文档正文。简介：${summary.description || '无'}`,
            })}
          </div>
        `;
        return;
      }

      const rendered = renderRichReadmeMarkdown(rawMarkdown, { withCodeCopy: true });
      const tocHeadings = rendered.headings.filter((h) => h.level === 2 || h.level === 3);
      const showToc = tocHeadings.length >= 3;

      mainHost.innerHTML = `
        <div class="pm-readme-float-body pm-readme-md is-float-mode" id="pmReadmeFloatBody">
          ${rendered.html}
        </div>
        ${
          showToc
            ? `
          <aside class="pm-readme-float-toc" aria-label="文档目录大纲">
            <div class="pm-readme-toc-title">文档目录</div>
            <nav class="pm-readme-toc-list">
              ${tocHeadings
                .map(
                  (h) => `
                <button
                  type="button"
                  class="pm-readme-toc-item ${h.level === 3 ? 'is-sub' : ''}"
                  data-pm-toc-id="${esc(h.id)}"
                  title="${esc(h.text)}"
                >${esc(h.text)}</button>
              `
                )
                .join('')}
            </nav>
          </aside>
        `
            : ''
        }
      `;

      mainHost.querySelectorAll('[data-readme-copy-code]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-readme-copy-code'));
          const code = rendered.codeBlocks[idx];
          if (code !== undefined) {
            copyText(code, '已复制代码块');
            const prev = btn.textContent;
            btn.textContent = '已复制 ✓';
            setTimeout(() => {
              if (!closed) btn.textContent = prev;
            }, 1400);
          }
        });
      });

      const bodyEl = mainHost.querySelector('#pmReadmeFloatBody');
      mainHost.querySelectorAll('[data-pm-toc-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tid = btn.getAttribute('data-pm-toc-id');
          if (!tid || !bodyEl) return;
          const target = bodyEl.querySelector(`#${CSS.escape(tid)}`);
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            mainHost.querySelectorAll('[data-pm-toc-id]').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
          }
        });
      });
    } catch (err) {
      if (closed || destroyed) return;
      const mainHost = backdrop.querySelector('#pmReadmeFloatMain');
      if (mainHost) {
        mainHost.innerHTML = `
          <div class="pm-readme-float-body">
            ${emptyStateHtml({
              title: '加载文档失败',
              desc: err?.message || '无法读取该插件的 README.md',
            })}
          </div>
        `;
      }
    }
  }

  /* ==========================================================================
   * 1:1 Panel Layout Data Model & API Synchronization (`/api/panel-layout`)
   * ========================================================================== */
  function getDefaultPanelLayout() {
    return {
      version: 1,
      groups: DEFAULT_PANEL_GROUPS.map((g) => ({ ...g })),
      placements: Object.fromEntries(
        Object.entries(BUILTIN_DEFAULT_PLACEMENTS).map(([k, v]) => [k, { ...v }])
      ),
    };
  }

  function getCurrentLayoutGroups() {
    const srcGroups = Array.isArray(panelLayout?.groups)
      ? panelLayout.groups
      : Array.isArray(ctx?.getPluginsBootstrap?.()?.panelLayout?.groups)
        ? ctx.getPluginsBootstrap().panelLayout.groups
        : DEFAULT_PANEL_GROUPS;
    return [...srcGroups]
      .filter((g) => g && g.id)
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map((g, idx) => ({
        id: String(g.id).trim(),
        label: String(g.label || g.title || g.id).trim(),
        tone: String(g.tone || 'blue').trim(),
        order: Number.isFinite(Number(g.order)) ? Number(g.order) : (idx + 1) * 10,
      }));
  }

  function getEnabledPanelItems() {
    const seenViews = new Set();
    const out = [];
    for (const p of plugins) {
      if (!p.enabled) continue;
      if (resolvePluginUiCategory(p) !== 'panel') continue;
      const vk = getPluginPrimaryViewKey(p);
      if (!vk || seenViews.has(vk)) continue;
      seenViews.add(vk);
      const navItem = Array.isArray(p.nav?.items) ? p.nav.items[0] : null;
      const displayName = p.uiOverride?.customName || navItem?.label || navItem?.name || p.name;
      const routeLink =
        p.protocol === 'iframe-embed'
          ? p.manifest?.iframe?.url || `#/${vk}`
          : `#/${vk}`;
      out.push({
        viewKey: vk,
        pluginId: p.id,
        plugin: p,
        displayName,
        routeLink,
      });
    }
    return out;
  }

  function ensureWorkingPanelLayout() {
    const base =
      panelLayout && Array.isArray(panelLayout.groups)
        ? panelLayout
        : ctx?.getPluginsBootstrap?.()?.panelLayout && Array.isArray(ctx.getPluginsBootstrap().panelLayout.groups)
          ? ctx.getPluginsBootstrap().panelLayout
          : getDefaultPanelLayout();

    const groups = [...(base.groups || [])]
      .filter((g) => g && g.id)
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map((g, idx) => ({
        id: String(g.id).trim(),
        label: String(g.label || g.title || g.id).trim(),
        tone: String(g.tone || 'blue').trim(),
        order: Number.isFinite(Number(g.order)) ? Number(g.order) : (idx + 1) * 10,
      }));
    const groupIdSet = new Set(groups.map((g) => g.id));

    const placements = {};
    if (base.placements && typeof base.placements === 'object') {
      for (const [k, v] of Object.entries(base.placements)) {
        if (!k || !v || typeof v !== 'object') continue;
        const isStandalone = Boolean(v.standalone) || v.groupId === STANDALONE_GROUP_ID;
        let gid = isStandalone ? STANDALONE_GROUP_ID : String(v.groupId || '').trim();
        if (!isStandalone && !groupIdSet.has(gid)) {
          const aliased = LEGACY_GROUP_ALIASES[gid.toLowerCase()];
          if (aliased && groupIdSet.has(aliased)) {
            gid = aliased;
          } else {
            gid = STANDALONE_GROUP_ID;
          }
        }
        placements[k] = {
          groupId: gid,
          order: Number.isFinite(Number(v.order)) ? Number(v.order) : 100,
          hidden: Boolean(v.hidden),
          standalone: gid === STANDALONE_GROUP_ID || isStandalone,
        };
      }
    }

    // Ensure every enabled Panel view has a concrete placement
    const items = getEnabledPanelItems();
    for (let idx = 0; idx < items.length; idx += 1) {
      const it = items[idx];
      if (placements[it.viewKey]) continue;
      const def = BUILTIN_DEFAULT_PLACEMENTS[it.viewKey];
      const zone = String(it.plugin.uiOverride?.customZone || it.plugin.nav?.zone || 'panel-group').toLowerCase();
      const rawGroup = String(
        it.plugin.uiOverride?.customGroupId ||
          it.plugin.nav?.group?.id ||
          (typeof it.plugin.nav?.group === 'string' ? it.plugin.nav.group : '') ||
          def?.groupId ||
          ''
      ).trim();
      const mappedGid = groupIdSet.has(rawGroup)
        ? rawGroup
        : LEGACY_GROUP_ALIASES[rawGroup.toLowerCase()] && groupIdSet.has(LEGACY_GROUP_ALIASES[rawGroup.toLowerCase()])
          ? LEGACY_GROUP_ALIASES[rawGroup.toLowerCase()]
          : groups[0]?.id || STANDALONE_GROUP_ID;
      const isStandalone = Boolean(def?.standalone) || zone === 'panel-bottom' || mappedGid === STANDALONE_GROUP_ID;
      placements[it.viewKey] = {
        groupId: isStandalone ? STANDALONE_GROUP_ID : mappedGid,
        order: Number.isFinite(Number(it.plugin.uiOverride?.customOrder))
          ? Number(it.plugin.uiOverride.customOrder)
          : def?.order ?? (idx + 1) * 10,
        hidden: Boolean(it.plugin.uiOverride?.hiddenInNav),
        standalone: isStandalone,
      };
    }

    return { version: 1, groups, placements };
  }

  function normalizeLayoutOrders(layout) {
    const groups = [...(layout.groups || [])].map((g, idx) => ({
      id: String(g.id).trim(),
      label: String(g.label || g.id).trim(),
      tone: String(g.tone || 'blue').trim(),
      order: (idx + 1) * 10,
    }));
    const validGroupIds = new Set(groups.map((g) => g.id));
    const placements = {};

    const buckets = new Map();
    for (const g of groups) buckets.set(g.id, []);
    buckets.set(STANDALONE_GROUP_ID, []);

    for (const [vk, pl] of Object.entries(layout.placements || {})) {
      if (!vk || !pl) continue;
      const isStandalone = Boolean(pl.standalone) || pl.groupId === STANDALONE_GROUP_ID || !validGroupIds.has(pl.groupId);
      const gid = isStandalone ? STANDALONE_GROUP_ID : pl.groupId;
      buckets.get(gid).push({
        viewKey: vk,
        order: Number.isFinite(Number(pl.order)) ? Number(pl.order) : 100,
        hidden: Boolean(pl.hidden),
        standalone: isStandalone,
        groupId: gid,
      });
    }

    for (const [gid, list] of buckets.entries()) {
      list.sort((a, b) => a.order - b.order || a.viewKey.localeCompare(b.viewKey));
      list.forEach((entry, idx) => {
        placements[entry.viewKey] = {
          groupId: gid,
          order: (idx + 1) * 10,
          hidden: entry.hidden,
          standalone: gid === STANDALONE_GROUP_ID,
        };
      });
    }

    return { version: 1, groups, placements };
  }

  async function loadPanelLayout() {
    try {
      const res = await apiGet('/api/panel-layout');
      if (destroyed) return;
      if (res?.layout && Array.isArray(res.layout.groups)) {
        panelLayout = res.layout;
      }
    } catch {
      const bootLayout = ctx?.getPluginsBootstrap?.()?.panelLayout;
      if (bootLayout && Array.isArray(bootLayout.groups)) {
        panelLayout = bootLayout;
      }
    }
  }

  async function persistPanelLayout(nextLayout, successMsg = '') {
    const normalized = normalizeLayoutOrders(nextLayout);
    panelLayout = normalized;
    panelLayoutSaving = true;
    if (!destroyed && activeSubtab === 'panel-layout') render();
    try {
      const res = await apiPut('/api/panel-layout', {
        groups: normalized.groups,
        placements: normalized.placements,
      });
      if (destroyed) return;
      if (res?.layout && Array.isArray(res.layout.groups)) {
        panelLayout = res.layout;
      }
      await notifyBootstrapRefresh(res?.bootstrap || null);
      if (successMsg) toast(successMsg, 'ok');
    } catch (err) {
      if (destroyed) return;
      toast(err?.message || '保存 Panel 导航编排失败', 'danger');
      await loadPanelLayout();
    } finally {
      panelLayoutSaving = false;
      if (!destroyed && activeSubtab === 'panel-layout') render();
    }
  }

  async function handleRescanExtensions() {
    if (rescanning) return;
    rescanning = true;
    render();
    try {
      const res = await apiPost('/api/plugins/rescan', {});
      if (destroyed) return;
      const added = Number(res?.addedCount ?? res?.added?.length ?? res?.discoveredCount ?? res?.discovered?.length ?? 0);
      const mounted = Number(res?.mountedCount ?? res?.mounted?.length ?? res?.extensionCount ?? res?.totalExtensions ?? 0);
      await Promise.all([loadPlugins({ silent: true, refreshSelectedDetail: true }), loadPanelLayout()]);
      await notifyBootstrapRefresh(res?.bootstrap || null);
      if (added > 0) {
        toast(`扩展扫描完成：发现并挂载 ${added} 个新扩展插件（共 ${mounted || added} 个扩展）`, 'ok');
      } else if (mounted > 0) {
        toast(`扩展扫描完成：当前共已挂载 ${mounted} 个扩展目录插件，暂无新增`, 'ok');
      } else {
        toast(res?.message || '扩展目录扫描完成，未发现新的 drop-in 扩展插件', 'ok');
      }
    } catch (err) {
      if (destroyed) return;
      toast(err?.message || '扫描扩展目录失败', 'danger');
    } finally {
      rescanning = false;
      if (!destroyed) render();
    }
  }

  function getFilteredPlugins() {
    const q = searchQuery.trim().toLowerCase();
    return plugins.filter((p) => {
      if (activeCategory !== 'all' && resolvePluginUiCategory(p) !== activeCategory) return false;
      if (statusFilter === 'enabled' && !p.enabled) return false;
      if (statusFilter === 'disabled' && p.enabled) return false;
      if (sourceFilter !== 'all' && String(p.source || 'builtin').toLowerCase() !== sourceFilter) return false;
      if (!q) return true;
      return (
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.uiOverride?.customName || '').toLowerCase().includes(q) ||
        String(p.id || '').toLowerCase().includes(q) ||
        String(p.description || '').toLowerCase().includes(q) ||
        String(resolvePluginUiCategoryLabel(p)).toLowerCase().includes(q) ||
        (p.provides || []).some((cap) => String(cap).toLowerCase().includes(q))
      );
    });
  }

  async function notifyBootstrapRefresh(preloadedBootstrap = null) {
    if (typeof ctx?.refreshPluginsBootstrap === 'function') {
      try {
        const boot = await ctx.refreshPluginsBootstrap(preloadedBootstrap);
        if (boot?.panelLayout && Array.isArray(boot.panelLayout.groups)) {
          panelLayout = boot.panelLayout;
        }
      } catch {
        // non-blocking bootstrap refresh
      }
    }
  }

  function tryOpenPendingInitialPlugin() {
    if (destroyed) return;
    if (pendingInitialPluginId) {
      const targetId = pendingInitialPluginId;
      const targetTab = normalizeInspectorTabKey(pendingInitialTab || 'config');
      const match = plugins.find((p) => String(p.id || '').toLowerCase() === targetId);
      pendingInitialPluginId = '';
      if (match) {
        selectPlugin(match.id, targetTab, { forceReload: true, skipDirtyConfirm: true });
        return;
      }
    }
    if (!drawerOpen || !selectedPluginId) return;
    const stillExists = plugins.some((p) => p.id === selectedPluginId);
    if (!stillExists) {
      closeConfigDrawer({ skipDirtyConfirm: true });
    } else if (!detail || detail.id !== selectedPluginId) {
      fetchSelectedDetail();
    }
  }

  function updateSummaryChromeInPlace() {
    const totalCount = plugins.length;
    const enabledCount = plugins.filter((p) => p.enabled).length;
    const disabledCount = totalCount - enabledCount;
    const panelCount = plugins.filter((p) => resolvePluginUiCategory(p) === 'panel').length;
    const bgCount = totalCount - panelCount;
    const builtinCount = plugins.filter((p) => String(p.source || 'builtin').toLowerCase() === 'builtin').length;
    const extensionCount = plugins.filter((p) => String(p.source || '').toLowerCase() === 'extension').length;
    const customOnlyCount = plugins.filter((p) => String(p.source || '').toLowerCase() === 'custom').length;
    const customCount = extensionCount + customOnlyCount;
    const mcpToolsTotal = plugins.reduce((acc, p) => acc + (p.enabled && p.mcpEnabled ? Number(p.mcpSummary?.toolCount || 0) : 0), 0);

    const subtabBtn = hostEl.querySelector('[data-pm-subtab="plugins"]');
    if (subtabBtn) subtabBtn.textContent = `🧩 插件目录 (${totalCount})`;

    const statsHost = hostEl.querySelector('.pm-header-stats');
    if (statsHost) {
      statsHost.innerHTML = `
        <span class="pm-stat-chip">已启用 <strong>${enabledCount}/${totalCount}</strong></span>
        <span class="pm-stat-chip">可见面板 <strong>${panelCount}</strong> · 后台能力 <strong>${bgCount}</strong></span>
        <span class="pm-stat-chip">生效 MCP 工具 <strong>${mcpToolsTotal}</strong></span>
        <span class="pm-stat-chip">扩展与自定义 <strong>${customCount}</strong></span>
      `;
    }

    const stAll = hostEl.querySelector('[data-pm-status="all"]');
    const stOn = hostEl.querySelector('[data-pm-status="enabled"]');
    const stOff = hostEl.querySelector('[data-pm-status="disabled"]');
    if (stAll) stAll.textContent = `全部 (${totalCount})`;
    if (stOn) stOn.textContent = `已启用 (${enabledCount})`;
    if (stOff) stOff.textContent = `已停用 (${disabledCount})`;

    const catCounts = { all: totalCount, panel: panelCount, background: bgCount };
    hostEl.querySelectorAll('[data-pm-cat]').forEach((btn) => {
      const cid = btn.getAttribute('data-pm-cat');
      const cntEl = btn.querySelector('.pm-cat-count');
      if (cid && cntEl) cntEl.textContent = String(catCounts[cid] || 0);
    });

    const srcCounts = { all: totalCount, builtin: builtinCount, extension: extensionCount, custom: customOnlyCount };
    hostEl.querySelectorAll('[data-pm-source]').forEach((btn) => {
      const sid = btn.getAttribute('data-pm-source');
      const cntEl = btn.querySelector('.pm-cat-count');
      if (sid && cntEl) cntEl.textContent = String(srcCounts[sid] || 0);
    });
  }

  async function loadPlugins({ silent = false, refreshSelectedDetail = false } = {}) {
    if (!silent) {
      loading = true;
      loadError = '';
      render();
    }
    try {
      const [res] = await Promise.all([apiGet('/api/plugins'), loadPanelLayout()]);
      if (destroyed) return;
      plugins = Array.isArray(res?.plugins) ? res.plugins : [];
      capabilities = Array.isArray(res?.capabilities) ? res.capabilities : [];
      loading = false;
      loadError = '';
      if (silent && activeSubtab === 'plugins' && hostEl.querySelector('#pmCardWallHost')) {
        updateSummaryChromeInPlace();
        updatePluginCardWall();
      } else {
        render();
      }
      tryOpenPendingInitialPlugin();
      if (refreshSelectedDetail && drawerOpen && selectedPluginId && plugins.some((p) => p.id === selectedPluginId)) {
        await fetchSelectedDetail({ silent: true, preserveDirty: true });
      }
    } catch (err) {
      if (destroyed) return;
      loading = false;
      loadError = err?.message || '无法加载插件列表';
      render();
    }
  }

  async function handleTogglePlugin(pluginId, nextEnabled, { cascade = false } = {}) {
    if (!pluginId || togglingIds.has(pluginId)) return;
    togglingIds.add(pluginId);
    updatePluginCardWall();
    if (drawerOpen && pluginId === selectedPluginId) renderConfigDrawer();
    try {
      const res = await apiPost(`/api/plugins/${encodeURIComponent(pluginId)}/toggle`, {
        enabled: Boolean(nextEnabled),
        cascade: Boolean(cascade),
      });
      if (destroyed) return;
      const affected = Array.isArray(res?.affectedIds) ? res.affectedIds : [pluginId];
      toast(
        nextEnabled
          ? `已启用插件（影响 ${affected.length} 项）`
          : `已停用插件（影响 ${affected.length} 项）`,
        'ok'
      );
      await loadPlugins({ silent: true, refreshSelectedDetail: drawerOpen && affected.includes(selectedPluginId) });
      await notifyBootstrapRefresh(res?.bootstrap || null);
      window.dispatchEvent(new CustomEvent('kuro:plugins-updated', { detail: { pluginId, affectedIds: affected } }));
    } catch (err) {
      if (destroyed) return;
      const code = err?.data?.code || '';
      if (err?.status === 409 && code === 'PLUGIN_DEPENDENCY_BLOCKED') {
        const deps = Array.isArray(err.data?.dependents) ? err.data.dependents : [];
        const depLabels = deps.map((id) => plugins.find((p) => p.id === id)?.name || id);
        togglingIds.delete(pluginId);
        updatePluginCardWall();
        if (drawerOpen && pluginId === selectedPluginId) renderConfigDrawer();
        const confirmed = await confirmAction({
          title: '存在依赖插件，是否级联停用？',
          message: `以下已启用插件依赖「${pluginId}」：${depLabels.join('、') || deps.join(', ')}。点击确认将一并停用这些插件。`,
          confirmLabel: '级联停用',
          danger: true,
        });
        if (confirmed && !destroyed) {
          return handleTogglePlugin(pluginId, false, { cascade: true });
        }
        return;
      }
      if (err?.status === 409 && code === 'PLUGIN_DEPENDENCY_DISABLED') {
        const deps = Array.isArray(err.data?.disabledDependencies) ? err.data.disabledDependencies : [];
        const depLabels = deps.map((id) => plugins.find((p) => p.id === id)?.name || id);
        togglingIds.delete(pluginId);
        updatePluginCardWall();
        if (drawerOpen && pluginId === selectedPluginId) renderConfigDrawer();
        const confirmed = await confirmAction({
          title: '前置依赖未启用，是否级联启用？',
          message: `启用「${pluginId}」需要先启用以下依赖插件：${depLabels.join('、') || deps.join(', ')}。`,
          confirmLabel: '级联启用',
          danger: false,
        });
        if (confirmed && !destroyed) {
          return handleTogglePlugin(pluginId, true, { cascade: true });
        }
        return;
      }
      toast(err?.message || '切换插件状态失败', 'danger');
    } finally {
      togglingIds.delete(pluginId);
      if (!destroyed) {
        updatePluginCardWall();
        if (drawerOpen && pluginId === selectedPluginId) renderConfigDrawer();
      }
    }
  }

  async function handleDeleteCustomPlugin(plugin) {
    const ok = await confirmAction({
      title: `删除自定义插件「${plugin.name}」`,
      message: `删除后将永久移除自定义插件清单、配置及关联的加密凭据，且无法撤销。确认删除？`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok || destroyed) return;
    try {
      await apiDelete(`/api/plugins/custom/${encodeURIComponent(plugin.id)}`);
      toast(`已删除自定义插件「${plugin.name}」`, 'ok');
      if (selectedPluginId === plugin.id) {
        await closeConfigDrawer({ skipDirtyConfirm: true });
      }
      await loadPlugins({ silent: true });
      await notifyBootstrapRefresh();
    } catch (err) {
      toast(err?.message || '删除自定义插件失败', 'danger');
    }
  }

  async function openHomeEditorFromCenter() {
    try {
      const [bootRes, layoutRes] = await Promise.all([
        apiGet('/api/plugins/bootstrap').catch(() => ctx?.getPluginsBootstrap?.() || {}),
        apiGet('/api/home-layout').catch(() => ({ layout: {} })),
      ]);
      const enabledSet = new Set(Array.isArray(bootRes?.enabledPluginIds) ? bootRes.enabledPluginIds : []);
      const coreCards = [
        { id: 'core-mascot-clock', title: '时钟与全网状态', pluginId: 'core', isCore: true, slot: 'main-left', size: 'md', allowedSizes: ['sm', 'md', 'lg'], template: 'native-widget' },
        { id: 'core-health-kpi', title: '网络与安全健康', pluginId: 'core', isCore: true, slot: 'main-left', size: 'md', allowedSizes: ['sm', 'md', 'lg'], template: 'native-widget' },
        { id: 'core-alerts-activity', title: '待处理与动态', pluginId: 'core', isCore: true, slot: 'main-left', size: 'md', allowedSizes: ['sm', 'md', 'lg'], template: 'native-widget' },
        ...(enabledSet.size === 0 || enabledSet.has('portal')
          ? [{ id: 'portal-quick-links', title: '常用服务入口', pluginId: 'portal', slot: 'main-right', size: 'lg', allowedSizes: ['md', 'lg', 'full'], template: 'quick-links' }]
          : []),
        ...(enabledSet.size === 0 || enabledSet.has('personal-notes')
          ? [{ id: 'quick-notes', title: '快速随手记', pluginId: 'personal-notes', slot: 'main-right', size: 'md', allowedSizes: ['sm', 'md', 'lg'], template: 'native-widget' }]
          : []),
        ...(enabledSet.size === 0 || enabledSet.has('pve')
          ? [{ id: 'pve-live-grid', title: 'PVE 虚拟机与容器', pluginId: 'pve', slot: 'full-bottom', size: 'full', allowedSizes: ['lg', 'full'], template: 'native-widget' }]
          : []),
      ];
      const existingIds = new Set(coreCards.map((c) => c.id));
      const extraWidgets = (Array.isArray(bootRes?.homeWidgets) ? bootRes.homeWidgets : []).filter(
        (w) => w && w.id && !existingIds.has(w.id)
      );
      openHomeLayoutEditor({
        widgets: [...coreCards, ...extraWidgets],
        layout: layoutRes?.layout || bootRes?.homeLayout || {},
        toast,
        onSave: async (nextLayout) => {
          await apiPut('/api/home-layout', { layout: nextLayout });
          await notifyBootstrapRefresh();
        },
        onReset: async () => {
          await apiDelete('/api/home-layout');
          await notifyBootstrapRefresh();
        },
      });
    } catch (err) {
      toast(err?.message || '打开首页布局编辑器失败', 'danger');
    }
  }

  /* ==========================================================================
   * Inline Master-Detail Inspector (5 Tabs: config | nav | mcp | agent | overview)
   * ========================================================================== */
  function resolveRawToolName(tool, namespace) {
    if (tool?.name && !String(tool.name).includes('__')) return String(tool.name);
    const full = String(tool?.fullName || tool?.name || '');
    const prefix = namespace ? `${namespace}__` : '';
    if (prefix && full.startsWith(prefix)) return full.slice(prefix.length);
    const idx = full.indexOf('__');
    return idx >= 0 ? full.slice(idx + 2) : full;
  }

  function initInspectorDrafts(p, { tabs = null, preserveDirty = false } = {}) {
    const shouldInit = (t) => {
      if (tabs && !tabs.includes(t)) return false;
      if (preserveDirty && dirtyTabs.has(t)) return false;
      return true;
    };

    if (shouldInit('nav')) {
      const ov = p.uiOverride || {};
      const primaryItem = p.nav?.items?.[0] || {};
      const baseIcon = ov.customIcon || primaryItem.icon || { type: 'builtin', value: 'puzzle', tone: p.tone || 'teal' };
      navDraft = {
        customName: ov.customName || '',
        customShortName: ov.customShortName || '',
        customZone: ov.customZone || p.nav?.zone || 'panel-group',
        customGroupId: ov.customGroupId || p.nav?.group?.id || '',
        customOrder: ov.customOrder !== null && ov.customOrder !== undefined ? String(ov.customOrder) : '',
        iconType: baseIcon.type || 'builtin',
        iconValue: baseIcon.value || '',
        iconTone: baseIcon.tone || p.tone || 'teal',
        hiddenInNav: Boolean(ov.hiddenInNav),
      };
      dirtyTabs.delete('nav');
    }

    if (shouldInit('mcp')) {
      const ms = p.mcpSummary || p.manifest?.mcp || {};
      const mOv = p.mcpOverrides || {};
      const ns = mOv.namespace || ms.namespace || p.id.replace(/[^a-z0-9_]+/g, '_');
      const existingOverrides = mOv.tools && typeof mOv.tools === 'object' ? mOv.tools : {};
      const toolApprovals = {};
      const explicitToolOverrides = {};
      for (const t of ms.tools || []) {
        const rawName = resolveRawToolName(t, ns);
        toolApprovals[t.fullName] = t.approvalMode || 'auto';
        const savedOv = existingOverrides[rawName] || existingOverrides[t.fullName];
        if (savedOv?.approvalMode) {
          explicitToolOverrides[rawName] = savedOv.approvalMode;
        }
      }
      mcpDraft = {
        mcpEnabled: Boolean(p.mcpEnabled),
        namespace: ns,
        systemHint: mOv.systemHint ?? ms.systemHint ?? '',
        defaultApprovalMode: mOv.defaultApprovalMode || ms.defaultApprovalMode || 'auto',
        defaultRoles: Array.isArray(mOv.defaultRoles)
          ? [...mOv.defaultRoles]
          : Array.isArray(ms.defaultRoles)
            ? [...ms.defaultRoles]
            : ['chief'],
        toolApprovals,
        explicitToolOverrides,
      };
      dirtyTabs.delete('mcp');
    }

    if (shouldInit('agent')) {
      const ps = p.agentSummary?.proactiveSource || p.manifest?.agent?.proactiveSource || {};
      const redlinesArr = Array.isArray(ps.redlines)
        ? ps.redlines.map((r) => (typeof r === 'string' ? r : r?.rule || '')).filter(Boolean)
        : Array.isArray(p.manifest?.agent?.redlines)
          ? p.manifest.agent.redlines.map((r) => (typeof r === 'string' ? r : r?.rule || '')).filter(Boolean)
          : [];
      const rawAutonomy = String(ps.defaultAutonomy || 'notify_only').toLowerCase();
      const normAutonomy =
        rawAutonomy === 'notify'
          ? 'notify_only'
          : ['notify_only', 'propose', 'auto_execute'].includes(rawAutonomy)
            ? rawAutonomy
            : 'notify_only';

      agentDraft = {
        enabled: Boolean(ps.enabled),
        triggerMode: ['poll', 'webhook'].includes(String(ps.triggerMode || 'poll').toLowerCase())
          ? String(ps.triggerMode || 'poll').toLowerCase()
          : 'poll',
        pollEndpoint: ps.pollEndpoint || ps.endpoint || '',
        intervalSec: Number(ps.intervalSec) || 300,
        triagePromptHint: ps.triagePromptHint || ps.triagePrompt || '',
        defaultAutonomy: normAutonomy,
        redlinesText: redlinesArr.join('\n'),
      };
      dirtyTabs.delete('agent');
    }

    if (shouldInit('config')) {
      configDraft = { ...(p.config && typeof p.config === 'object' ? p.config : {}) };
      secretDraft = '';
      dirtyTabs.delete('config');
    }
  }

  function getDrawerPanelEl() {
    return drawerBackdropEl?.querySelector?.('#pmConfigDrawer') || null;
  }

  function syncActiveCardHighlight() {
    hostEl.querySelectorAll('.pm-plugin-card[data-pm-select]').forEach((card) => {
      card.classList.toggle('is-active', Boolean(drawerOpen && card.getAttribute('data-pm-select') === selectedPluginId));
    });
  }

  function destroyConfigDrawerImmediate() {
    if (drawerCloseTimer) {
      clearTimeout(drawerCloseTimer);
      drawerCloseTimer = null;
    }
    if (drawerKeydownHandler && typeof window !== 'undefined') {
      window.removeEventListener('keydown', drawerKeydownHandler);
      drawerKeydownHandler = null;
    }
    if (drawerBackdropEl) {
      drawerBackdropEl.remove();
      drawerBackdropEl = null;
    }
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('pm-config-drawer-open');
    }
    drawerOpen = false;
    selectedPluginId = '';
    detail = null;
    readme = null;
    dirtyTabs.clear();
  }

  async function closeConfigDrawer({ skipDirtyConfirm = false } = {}) {
    if (!drawerOpen && !drawerBackdropEl) return true;
    if (!skipDirtyConfirm && dirtyTabs.size > 0) {
      const ok = await confirmAction({
        title: '有未保存的配置修改',
        message: '当前插件存在尚未保存的修改，关闭配置抽屉将会放弃这些改动。是否继续关闭？',
        confirmLabel: '放弃并关闭',
        danger: true,
      });
      if (!ok || destroyed) return false;
    }
    teardownCustomPanel();
    drawerOpen = false;
    selectedPluginId = '';
    detail = null;
    readme = null;
    dirtyTabs.clear();
    syncActiveCardHighlight();

    if (drawerKeydownHandler && typeof window !== 'undefined') {
      window.removeEventListener('keydown', drawerKeydownHandler);
      drawerKeydownHandler = null;
    }
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('pm-config-drawer-open');
    }
    if (drawerBackdropEl) {
      const elToRemove = drawerBackdropEl;
      elToRemove.classList.remove('is-open');
      if (drawerCloseTimer) clearTimeout(drawerCloseTimer);
      drawerCloseTimer = setTimeout(() => {
        if (!drawerOpen && elToRemove === drawerBackdropEl) {
          elToRemove.remove();
          drawerBackdropEl = null;
        }
        drawerCloseTimer = null;
      }, 240);
    }
    return true;
  }

  function ensureConfigDrawerMounted() {
    if (destroyed || typeof document === 'undefined' || !document.body) return null;
    if (drawerCloseTimer) {
      clearTimeout(drawerCloseTimer);
      drawerCloseTimer = null;
    }
    if (!drawerBackdropEl || !drawerBackdropEl.isConnected) {
      const backdrop = document.createElement('div');
      backdrop.id = 'pmConfigDrawerBackdrop';
      backdrop.className = 'pm-config-drawer-backdrop';
      backdrop.innerHTML = `<aside class="pm-config-drawer" id="pmConfigDrawer" role="dialog" aria-modal="true" aria-label="插件配置抽屉"></aside>`;
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          closeConfigDrawer();
        }
      });
      document.body.appendChild(backdrop);
      drawerBackdropEl = backdrop;
      requestAnimationFrame(() => {
        if (drawerOpen && drawerBackdropEl === backdrop) {
          backdrop.classList.add('is-open');
        }
      });
    } else {
      drawerBackdropEl.classList.add('is-open');
    }

    document.body.classList.add('pm-config-drawer-open');

    if (!drawerKeydownHandler && typeof window !== 'undefined') {
      drawerKeydownHandler = (e) => {
        if (e.key !== 'Escape' || !drawerOpen || destroyed) return;
        // Floating README modal or confirm/custom modal closes FIRST — never dismiss drawer underneath
        if (document.getElementById('pmReadmeFloatBackdrop')) return;
        if (document.querySelector('#modalHost .modal-backdrop:not(.closing)')) return;
        e.preventDefault();
        closeConfigDrawer();
      };
      window.addEventListener('keydown', drawerKeydownHandler);
    }
    return getDrawerPanelEl();
  }

  function markInspectorDirty(tabName) {
    if (!tabName) return;
    if (!dirtyTabs.has(tabName)) {
      dirtyTabs.add(tabName);
      const pane = getDrawerPanelEl();
      if (pane) {
        const tabBtn = pane.querySelector(`[data-pm-dtab="${CSS.escape(tabName)}"]`);
        if (tabBtn && !tabBtn.querySelector('.pm-tab-dirty-dot')) {
          const dot = document.createElement('span');
          dot.className = 'pm-tab-dirty-dot';
          dot.title = '有未保存修改';
          tabBtn.appendChild(dot);
        }
        const badge = pane.querySelector(`[data-pm-dirty-badge="${CSS.escape(tabName)}"]`);
        if (badge) badge.style.display = 'inline-flex';
        const headerDirty = pane.querySelector('#pmDrawerDirtyPill');
        if (headerDirty) headerDirty.style.display = 'inline-flex';
      }
    }
  }

  async function fetchSelectedDetail({ silent = false, preserveDirty = false, resetTabs = null } = {}) {
    const pid = selectedPluginId;
    if (!pid || !drawerOpen || destroyed) return;
    const seq = ++detailRequestSeq;
    if (!silent) {
      loadingDetail = true;
      detailError = '';
      renderConfigDrawer();
    }
    try {
      const [dRes, rRes] = await Promise.allSettled([
        apiGet(`/api/plugins/${encodeURIComponent(pid)}`),
        apiGet(`/api/plugins/${encodeURIComponent(pid)}/readme`),
      ]);
      if (destroyed || !drawerOpen || seq !== detailRequestSeq || pid !== selectedPluginId) return;
      if (dRes.status !== 'fulfilled' || !dRes.value?.plugin) {
        throw dRes.reason || new Error('加载插件详情失败');
      }
      detail = dRes.value.plugin;
      readme = rRes.status === 'fulfilled' ? rRes.value : { exists: false, content: '' };
      initInspectorDrafts(detail, { tabs: resetTabs, preserveDirty });
      loadingDetail = false;
      detailError = '';
      renderConfigDrawer();
    } catch (err) {
      if (destroyed || !drawerOpen || seq !== detailRequestSeq || pid !== selectedPluginId) return;
      loadingDetail = false;
      detailError = err?.message || '无法读取插件详情';
      renderConfigDrawer();
    }
  }

  async function selectPlugin(pluginId, tab = '', { forceReload = false, skipDirtyConfirm = false } = {}) {
    if (!pluginId || destroyed) return;
    const switchedPlugin = drawerOpen && selectedPluginId && selectedPluginId !== pluginId;
    if (switchedPlugin && !skipDirtyConfirm && dirtyTabs.size > 0) {
      const ok = await confirmAction({
        title: '有未保存的配置修改',
        message: '当前插件存在尚未保存的修改，切换插件将会放弃这些改动。是否继续切换？',
        confirmLabel: '放弃并切换',
        danger: true,
      });
      if (!ok || destroyed) return;
    }
    const isNewPlugin = selectedPluginId !== pluginId;
    if (isNewPlugin) teardownCustomPanel();
    selectedPluginId = pluginId;
    drawerOpen = true;
    const normalizedTab = normalizeInspectorTabKey(tab);
    if (normalizedTab) {
      detailTab = normalizedTab;
    } else if (isNewPlugin) {
      detailTab = '';
    }
    if (isNewPlugin) {
      openTesterTool = '';
      toolArgsMap = {};
      toolResultMap = {};
      toolRunning = '';
      dirtyTabs.clear();
    }
    ensureConfigDrawerMounted();
    syncActiveCardHighlight();
    if (isNewPlugin || forceReload || !detail || detail.id !== pluginId) {
      fetchSelectedDetail();
    } else {
      renderConfigDrawer();
    }
  }

  function openPluginDetailDrawer(pluginId, initialTab = '', opts = {}) {
    return selectPlugin(pluginId, initialTab, { forceReload: true, ...opts });
  }

  function renderSchemaFieldsHtml(schemaList, { scopeAttr = 'cfg' } = {}) {
    const p = detail;
    return `
      <div class="pm-form-grid">
        ${schemaList
          .map((field) => {
            const fKey = field.key || '';
            if (!fKey) return '';
            const envHint = field.env ? ` <span class="muted mono" style="font-size:10.5px;">(${esc(field.env)})</span>` : '';
            if (field.secret) {
              return `
                <div class="pm-field is-full">
                  <label>${esc(field.label || fKey)}${envHint} <span class="muted">(AES-256-GCM Vault 加密保存)</span></label>
                  <input type="password" class="pm-input" data-${scopeAttr}-secret="1" placeholder="${p.secretConfigured ? '已配置，留空保持不变，输入新值将覆盖' : '输入密钥/Token'}" value="${esc(secretDraft)}" />
                  ${field.description ? `<span class="muted" style="font-size:11px;">${esc(field.description)}</span>` : ''}
                </div>
              `;
            }
            if (field.type === 'boolean') {
              const checked =
                configDraft[fKey] !== undefined ? Boolean(configDraft[fKey]) : Boolean(field.default);
              return `
                <div class="pm-field">
                  <label class="pm-check-row">
                    <input type="checkbox" data-${scopeAttr}-bool="${esc(fKey)}" ${checked ? 'checked' : ''} />
                    <span>${esc(field.label || fKey)}${envHint}</span>
                  </label>
                  ${field.description ? `<span class="muted" style="font-size:11px;">${esc(field.description)}</span>` : ''}
                </div>
              `;
            }
            if (field.type === 'number') {
              const numVal = configDraft[fKey] ?? field.default ?? '';
              return `
                <div class="pm-field">
                  <label>${esc(field.label || fKey)}${envHint}</label>
                  <input type="number" class="pm-input mono" data-${scopeAttr}-num="${esc(fKey)}" value="${esc(numVal)}" ${field.min !== undefined ? `min="${esc(field.min)}"` : ''} ${field.max !== undefined ? `max="${esc(field.max)}"` : ''} placeholder="${esc(field.description || '')}" />
                  ${field.description ? `<span class="muted" style="font-size:11px;">${esc(field.description)}</span>` : ''}
                </div>
              `;
            }
            if (field.type === 'select' && Array.isArray(field.options) && field.options.length) {
              const curVal = String(configDraft[fKey] ?? field.default ?? '');
              return `
                <div class="pm-field">
                  <label>${esc(field.label || fKey)}${envHint}</label>
                  <select class="pm-select" data-${scopeAttr}-select="${esc(fKey)}">
                    ${field.options
                      .map((opt) => {
                        const optVal = typeof opt === 'object' ? String(opt.value ?? '') : String(opt);
                        const optLbl = typeof opt === 'object' ? String(opt.label ?? optVal) : String(opt);
                        return `<option value="${esc(optVal)}" ${curVal === optVal ? 'selected' : ''}>${esc(optLbl)}</option>`;
                      })
                      .join('')}
                  </select>
                  ${field.description ? `<span class="muted" style="font-size:11px;">${esc(field.description)}</span>` : ''}
                </div>
              `;
            }
            if (field.type === 'textarea') {
              const rawVal = configDraft[fKey] ?? field.default ?? '';
              const textVal = Array.isArray(rawVal) ? rawVal.join('\n') : String(rawVal);
              const previewUrls = field.previewImages
                ? textVal
                    .split(/\r?\n/)
                    .map((s) => s.trim())
                    .filter((s) => /^(\/|https?:\/\/)/i.test(s))
                    .slice(0, 12)
                : [];
              return `
                <div class="pm-field is-full">
                  <label>${esc(field.label || fKey)}${envHint}</label>
                  <textarea class="pm-textarea mono" rows="4" data-${scopeAttr}-key="${esc(fKey)}" placeholder="${esc(field.description || '')}">${esc(textVal)}</textarea>
                  ${field.description ? `<span class="muted" style="font-size:11px;">${esc(field.description)}</span>` : ''}
                  ${
                    previewUrls.length
                      ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">
                          ${previewUrls
                            .map(
                              (u, idx) =>
                                `<div style="position:relative;width:64px;height:64px;border-radius:10px;overflow:hidden;border:1px solid var(--border);background:rgba(0,0,0,0.18);" title="${esc(u)}">
                                  <img src="${esc(u)}" alt="插图 ${idx + 1}" style="width:100%;height:100%;object-fit:cover;display:block;" loading="lazy" />
                                  <span style="position:absolute;right:3px;bottom:2px;font-size:10px;padding:0 4px;border-radius:6px;background:rgba(0,0,0,0.62);color:#fff;">${idx + 1}</span>
                                </div>`
                            )
                            .join('')}
                        </div>`
                      : ''
                  }
                </div>
              `;
            }
            return `
              <div class="pm-field">
                <label>${esc(field.label || fKey)}${envHint}</label>
                <input type="text" class="pm-input" data-${scopeAttr}-key="${esc(fKey)}" value="${esc(configDraft[fKey] ?? field.default ?? '')}" placeholder="${esc(field.description || '')}" />
                ${field.description ? `<span class="muted" style="font-size:11px;">${esc(field.description)}</span>` : ''}
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderConfigTab(sections = { hasConfigFields: true, hasIsolatedStorage: true }) {
    const p = detail;
    const storage = p.storage || p.dbStats || null;
    const dbPath = storage?.dbPath || `<DATA_DIR>/plugins/${p.id}/${p.id}.sqlite`;
    const storageMode = storage?.storageMode || 'data-root';
    const sizeStr = storage?.exists ? fmtBytes(storage.sizeBytes || 0) : storage ? '尚未初始化 (0 B)' : '独立 WAL 隔离模式';
    const schemaList = Array.isArray(p.manifest?.configSchema) ? p.manifest.configSchema : [];

    const parts = [];

    if (sections.hasConfigFields && schemaList.length > 0) {
      parts.push(`
        <div class="pm-section">
          <div class="pm-section-head">
            <div>
              <h4 class="pm-section-title">基础配置与 Vault 凭据</h4>
              <p class="pm-section-sub">所有连接地址、运行参数与密钥均归属本插件独立管理</p>
            </div>
            <span class="pm-pill">${p.secretConfigured ? '🔒 已托管密钥' : '未配置密钥'}</span>
          </div>
          ${renderSchemaFieldsHtml(schemaList, { scopeAttr: 'cfg' })}
          <div class="pm-form-footer" style="margin-top:4px;padding-top:10px;">
            <span class="muted" style="font-size:11.5px;">密钥仅以 vault:// 引用存储，永不回显明文</span>
            <div class="pm-form-footer-right" style="display:flex;align-items:center;gap:8px;">
              <span class="pm-dirty-pill" data-pm-dirty-badge="config" style="display:${dirtyTabs.has('config') ? 'inline-flex' : 'none'};">有未保存修改</span>
              <button type="button" class="btn btn-primary btn-sm" id="btnSavePluginBasicConfig" ${saving ? 'disabled' : ''}>${saving ? '保存中…' : '保存配置'}</button>
            </div>
          </div>
        </div>
      `);
    }

    if (sections.hasIsolatedStorage) {
      parts.push(`
        <div class="pm-section">
          <div class="pm-section-head">
            <h4 class="pm-section-title">物理隔离 SQLite 存储</h4>
            <span class="pm-pill is-db mono">${esc(storageMode)}</span>
          </div>
          <div class="pm-kv-grid">
            <div class="pm-kv-box" style="grid-column:1 / -1;">
              <span class="pm-kv-k">隔离库路径</span>
              <span class="pm-kv-v mono" title="${esc(dbPath)}">${esc(dbPath)}</span>
            </div>
            <div class="pm-kv-box">
              <span class="pm-kv-k">存储模式</span>
              <span class="pm-kv-v mono">${esc(storageMode)}</span>
            </div>
            <div class="pm-kv-box">
              <span class="pm-kv-k">磁盘占用</span>
              <span class="pm-kv-v mono">${esc(sizeStr)}</span>
            </div>
          </div>
          ${
            !p.enabled
              ? `
            <div class="pm-danger-zone">
              <div style="min-width:0;">
                <div style="font-size:12.5px;font-weight:700;color:var(--danger-text);">清空插件隔离数据</div>
                <div style="font-size:11.5px;color:var(--text-secondary);margin-top:2px;">仅当插件停用时允许清空其独立 SQLite 数据库与附件目录，不影响核心库。</div>
              </div>
              <button type="button" class="btn btn-danger btn-sm" id="btnPurgePluginStorage" ${saving ? 'disabled' : ''}>清空插件隔离数据</button>
            </div>
          `
              : `<div class="muted" style="font-size:11.5px;">提示：如需清空该插件的物理隔离 SQLite 数据，请先在右上方关闭该插件开关。</div>`
          }
        </div>
      `);
    }

    if (!parts.length) {
      parts.push(`
        <div class="pm-section">
          <div class="muted" style="font-size:12.5px;line-height:1.6;">该插件当前未声明静态参数或独立存储配置。</div>
        </div>
      `);
    }

    return parts.join('');
  }

  function renderOverviewTab() {
    const p = detail;
    const uiCat = resolvePluginUiCategory(p);

    return `
      <div class="pm-section">
        <div class="pm-section-head">
          <h4 class="pm-section-title">运行概览与依赖关系</h4>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pm-pill ${uiCat === 'panel' ? 'is-cat-panel' : 'is-cat-bg'}">${uiCat === 'panel' ? '🖥️ 可见面板插件' : '⚙️ 后台能力插件'}</span>
            <span class="pm-pill ${esc(SOURCE_LABELS[p.source]?.cls || '')}">${esc(SOURCE_LABELS[p.source]?.label || p.source)}</span>
          </div>
        </div>
        <div class="pm-kv-grid">
          <div class="pm-kv-box">
            <span class="pm-kv-k">启用状态</span>
            <span class="pm-kv-v">${p.enabled ? '🟢 已启用' : '⚪ 已停用'}</span>
          </div>
          <div class="pm-kv-box">
            <span class="pm-kv-k">版本 / 作者</span>
            <span class="pm-kv-v mono">v${esc(p.version)} · ${esc(p.author || 'Kuro Hub')}</span>
          </div>
          <div class="pm-kv-box">
            <span class="pm-kv-k">提供能力 (provides)</span>
            <span class="pm-kv-v mono">${esc((p.provides || []).join(', ') || '—')}</span>
          </div>
          <div class="pm-kv-box">
            <span class="pm-kv-k">依赖 / 被依赖</span>
            <span class="pm-kv-v mono">${esc((p.requires || []).join(', ') || '无')} / ${esc((p.dependents || []).join(', ') || '无')}</span>
          </div>
        </div>
      </div>

      <div class="pm-section">
        <div class="pm-section-head">
          <div>
            <h4 class="pm-section-title">说明书 (README.md)</h4>
            <span class="muted mono" style="font-size:11px;">${esc(getPluginReadmeSourcePath(p))} · ${readme?.exists ? '已加载文档' : '无独立文档'}</span>
          </div>
          <button type="button" class="btn btn-tonal btn-sm" id="btnOverviewFloatReadme">📖 浮窗预览文档</button>
        </div>
        <div class="pm-readme-md">${renderSafeReadmeMarkdown(readme?.content || p.description || '')}</div>
      </div>
    `;
  }

  function renderNavTab() {
    const p = detail;
    const layoutGroups = getCurrentLayoutGroups();
    const curGroupVal = navDraft.customGroupId || '';
    const hasCurGroupOption =
      !curGroupVal || curGroupVal === STANDALONE_GROUP_ID || layoutGroups.some((g) => g.id === curGroupVal);

    return `
      <form id="pmNavOverrideForm" class="pm-section">
        <div class="pm-section-head">
          <div>
            <h4 class="pm-section-title">外观与导航位置覆盖</h4>
            <p class="pm-section-sub">保存后左侧 Panel 导航栏立即热更新，无需刷新页面；也可在「Panel 导航编排」直接拖拽分组</p>
          </div>
        </div>
        <div class="pm-form-grid">
          <div class="pm-field">
            <label for="pmNavName">显示名称 (displayName)</label>
            <input id="pmNavName" class="pm-input" type="text" placeholder="${esc(p.name)}" value="${esc(navDraft.customName)}" />
          </div>
          <div class="pm-field">
            <label for="pmNavShort">简称 (shortName)</label>
            <input id="pmNavShort" class="pm-input" type="text" placeholder="${esc(p.shortName)}" value="${esc(navDraft.customShortName)}" />
          </div>
          <div class="pm-field">
            <label for="pmNavZone">导航区域 (zone)</label>
            <select id="pmNavZone" class="pm-select">
              ${NAV_ZONES.map((z) => `<option value="${esc(z.id)}" ${navDraft.customZone === z.id ? 'selected' : ''}>${esc(z.label)}</option>`).join('')}
            </select>
          </div>
          <div class="pm-field">
            <label for="pmNavGroup">所属分组</label>
            <select id="pmNavGroup" class="pm-select">
              <option value="">跟随默认分组</option>
              ${layoutGroups
                .map(
                  (g) =>
                    `<option value="${esc(g.id)}" ${curGroupVal === g.id ? 'selected' : ''}>${esc(g.label)}</option>`
                )
                .join('')}
              <option value="${STANDALONE_GROUP_ID}" ${curGroupVal === STANDALONE_GROUP_ID ? 'selected' : ''}>📌 顶级独立入口（不归属分组）</option>
              ${
                !hasCurGroupOption
                  ? `<option value="${esc(curGroupVal)}" selected>${esc(curGroupVal)}</option>`
                  : ''
              }
            </select>
          </div>
          <div class="pm-field">
            <label for="pmNavOrder">排序权重 (order，越小越靠前)</label>
            <input id="pmNavOrder" class="pm-input mono" type="number" placeholder="如 10 / 20 / 30" value="${esc(navDraft.customOrder)}" />
          </div>
          <div class="pm-field">
            <label for="pmNavIconTone">图标色调 (tone)</label>
            <select id="pmNavIconTone" class="pm-select">
              ${TONE_OPTIONS.map((t) => `<option value="${esc(t)}" ${navDraft.iconTone === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
            </select>
          </div>
          <div class="pm-field">
            <label for="pmNavIconType">图标类型 (icon.type)</label>
            <select id="pmNavIconType" class="pm-select">
              <option value="builtin" ${navDraft.iconType === 'builtin' ? 'selected' : ''}>内置标识 (builtin)</option>
              <option value="iconhub" ${navDraft.iconType === 'iconhub' ? 'selected' : ''}>IconHub 图标 (iconhub)</option>
              <option value="emoji" ${navDraft.iconType === 'emoji' ? 'selected' : ''}>Emoji 表情 (emoji)</option>
              <option value="url" ${navDraft.iconType === 'url' ? 'selected' : ''}>自定义 URL (url)</option>
            </select>
          </div>
          <div class="pm-field">
            <label for="pmNavIconValue">图标值 (slug / emoji / URL)</label>
            <input id="pmNavIconValue" class="pm-input mono" type="text" placeholder="如 server / 🚀 / https://..." value="${esc(navDraft.iconValue)}" />
          </div>
          <div class="pm-field is-full">
            <label class="pm-check-row">
              <input type="checkbox" id="pmNavHidden" ${navDraft.hiddenInNav ? 'checked' : ''} />
              <span>在左侧导航栏隐藏此入口（保留功能、API 与 MCP 工具可用）</span>
            </label>
          </div>
        </div>
        <div class="pm-form-footer">
          <button type="button" class="btn btn-ghost btn-sm" id="btnResetUiOverride" ${saving ? 'disabled' : ''}>恢复默认</button>
          <div class="pm-form-footer-right" style="display:flex;align-items:center;gap:8px;">
            <span class="pm-dirty-pill" data-pm-dirty-badge="appearance" style="display:${dirtyTabs.has('appearance') ? 'inline-flex' : 'none'};">有未保存修改</span>
            <button type="submit" class="btn btn-primary btn-sm" id="btnSaveUiOverride" ${saving ? 'disabled' : ''}>${saving ? '保存中…' : '保存外观与导航'}</button>
          </div>
        </div>
      </form>
    `;
  }

  function renderCustomPanelShell(panel) {
    if (panel.entry) {
      return `
        <div class="pm-section pm-custom-panel-section">
          <div class="pm-section-head">
            <div>
              <h4 class="pm-section-title">${panel.icon ? `${esc(panel.icon)} ` : ''}${esc(panel.label || panel.id)}</h4>
              ${panel.description ? `<p class="pm-section-sub">${esc(panel.description)}</p>` : ''}
            </div>
            <span class="pm-pill is-source-extension mono">插件自定义面板</span>
          </div>
          <div id="pmCustomPanelHost" class="pm-custom-panel-host">
            <div class="skeleton-row" style="width:50%;height:16px;border-radius:8px;margin-bottom:10px;"></div>
            <div class="skeleton-row" style="width:100%;height:110px;border-radius:12px;"></div>
          </div>
        </div>
      `;
    }
    if (Array.isArray(panel.fields) && panel.fields.length > 0) {
      return `
        <div class="pm-section">
          <div class="pm-section-head">
            <div>
              <h4 class="pm-section-title">${panel.icon ? `${esc(panel.icon)} ` : ''}${esc(panel.label || panel.id)}</h4>
              ${panel.description ? `<p class="pm-section-sub">${esc(panel.description)}</p>` : ''}
            </div>
            <span class="pm-pill is-source-extension">声明式面板</span>
          </div>
          ${renderSchemaFieldsHtml(panel.fields, { scopeAttr: 'cfg' })}
          <div class="pm-form-footer" style="margin-top:4px;padding-top:10px;">
            <span class="muted" style="font-size:11.5px;">保存后写入插件独立配置并实时生效</span>
            <div class="pm-form-footer-right" style="display:flex;align-items:center;gap:8px;">
              <span class="pm-dirty-pill" data-pm-dirty-badge="${esc(panel.id)}" style="display:${dirtyTabs.has(panel.id) ? 'inline-flex' : 'none'};">有未保存修改</span>
              <button type="button" class="btn btn-primary btn-sm" id="btnSavePluginBasicConfig" ${saving ? 'disabled' : ''}>${saving ? '保存中…' : '保存面板配置'}</button>
            </div>
          </div>
        </div>
      `;
    }
    return `
      <div class="pm-section">
        <h4 class="pm-section-title">${panel.icon ? `${esc(panel.icon)} ` : ''}${esc(panel.label || panel.id)}</h4>
        <p class="pm-section-sub">${esc(panel.description || '该插件自定义配置面板未声明模块入口或表单字段。')}</p>
      </div>
    `;
  }

  async function mountCustomPanelIfNeeded(container, panel, plugin) {
    if (!panel || !panel.entry) return;
    const host = container.querySelector('#pmCustomPanelHost');
    if (!host) return;
    const entry = String(panel.entry || '').trim();
    const isSafeEntry =
      (entry.startsWith('/plugin-assets/') || entry.startsWith('/js/')) &&
      !entry.includes('..') &&
      !entry.includes('//');
    if (!isSafeEntry) {
      host.innerHTML = `<div class="hbw-error-box">已阻止加载不安全的自定义面板入口：<code>${esc(entry)}</code>（仅允许 <code>/plugin-assets/</code> 或 <code>/js/</code> 路径）</div>`;
      return;
    }
    const seq = ++customPanelMountSeq;
    try {
      const mod = await import(entry);
      if (destroyed || seq !== customPanelMountSeq || !host.isConnected) return;
      if (typeof mod?.renderSettingsPanel !== 'function') {
        host.innerHTML = `<div class="hbw-error-box">自定义面板模块未导出 <code>renderSettingsPanel(hostEl, props)</code></div>`;
        return;
      }
      host.innerHTML = '';
      const cleanup = await mod.renderSettingsPanel(host, {
        plugin,
        ctx,
        apiGet,
        apiPut,
        apiPost,
        apiDelete,
        toast,
        confirmAction,
      });
      if (destroyed || seq !== customPanelMountSeq) {
        if (typeof cleanup === 'function') cleanup();
        return;
      }
      if (typeof cleanup === 'function') {
        customPanelCleanup = cleanup;
      }
    } catch (err) {
      if (destroyed || seq !== customPanelMountSeq || !host.isConnected) return;
      host.innerHTML = `<div class="hbw-error-box">加载自定义配置面板失败：${esc(err?.message || String(err))}</div>`;
    }
  }

  function renderMcpTab() {
    const p = detail;
    const ms = p.mcpSummary || null;
    const mode = ms?.mode || p.manifest?.mcp?.mode || 'none';
    const tools = Array.isArray(ms?.tools) ? ms.tools : [];
    const roles = getAvailableRoles(ctx);

    return `
      <form id="pmMcpConfigForm" style="display:flex;flex-direction:column;gap:14px;">
        <div class="pm-section">
          <div class="pm-section-head">
            <div>
              <h4 class="pm-section-title">AI 与 MCP 能力继承</h4>
              <p class="pm-section-sub">四重实时门禁：插件启用 × AI 开关 × 角色授权 × 单工具审批策略</p>
            </div>
            <label class="pm-switch" title="启用/停用该插件的 AI MCP 能力">
              <input type="checkbox" id="pmMcpEnabled" ${mcpDraft.mcpEnabled ? 'checked' : ''} />
              <span class="pm-switch-track"></span>
            </label>
          </div>

          <div class="pm-form-grid">
            <div class="pm-field">
              <label>MCP 接入模式</label>
              <div><span class="pm-pill is-protocol mono">${esc(mode)}</span></div>
            </div>
            <div class="pm-field">
              <label for="pmMcpNamespace">工具命名空间 (namespace)</label>
              <input id="pmMcpNamespace" class="pm-input mono" type="text" value="${esc(mcpDraft.namespace)}" />
            </div>
            <div class="pm-field">
              <label for="pmMcpDefaultApproval">默认审批策略</label>
              <select id="pmMcpDefaultApproval" class="pm-select">
                <option value="auto" ${mcpDraft.defaultApprovalMode === 'auto' ? 'selected' : ''}>自动执行 (auto)</option>
                <option value="confirm" ${mcpDraft.defaultApprovalMode === 'confirm' ? 'selected' : ''}>需人工确认 (confirm)</option>
                <option value="disabled" ${mcpDraft.defaultApprovalMode === 'disabled' ? 'selected' : ''}>默认禁用 (disabled)</option>
              </select>
            </div>
            <div class="pm-field is-full">
              <label for="pmMcpSystemHint">系统提示词摘要 (systemHint)</label>
              <textarea id="pmMcpSystemHint" class="pm-textarea" placeholder="告诉 Agent 何时以及如何安全调用此插件的工具…">${esc(mcpDraft.systemHint)}</textarea>
            </div>
            <div class="pm-field is-full">
              <label>授权调用角色 (defaultRoles)</label>
              <div class="pm-roles-grid">
                ${roles
                  .map((r) => {
                    const checked = mcpDraft.defaultRoles.includes(r.id);
                    return `
                      <label class="pm-role-chip ${checked ? 'is-checked' : ''}">
                        <input type="checkbox" data-mcp-role="${esc(r.id)}" ${checked ? 'checked' : ''} />
                        <span>${esc(r.name)}</span>
                      </label>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          </div>

          ${
            mode === 'external-endpoint'
              ? `
            <div class="pm-copy-box" style="justify-content:space-between;">
              <div style="min-width:0;">
                <div style="font-size:12px;font-weight:600;">外部 MCP 工具目录同步</div>
                <div class="muted" style="font-size:11px;">
                  上次同步：${esc(ms?.syncedAt ? fmtRelative(ms.syncedAt) : '尚未同步')}
                  ${ms?.lastError ? ` · 错误：${esc(ms.lastError)}` : ''}
                </div>
              </div>
              <button type="button" class="btn btn-tonal btn-sm" id="btnSyncExternalMcp" ${syncingMcp ? 'disabled' : ''}>${syncingMcp ? '同步中…' : '立即同步工具'}</button>
            </div>
          `
              : ''
          }
        </div>

        <div class="pm-section">
          <div class="pm-section-head">
            <h4 class="pm-section-title">工具列表与在线测试 (${tools.length})</h4>
            <span class="muted" style="font-size:11.5px;">支持按工具设置 auto / confirm / disabled，修改后点击底部保存一并生效</span>
          </div>
          ${
            tools.length
              ? `<div class="pm-tool-list">
                  ${tools
                    .map((t) => {
                      const curMode = mcpDraft.toolApprovals[t.fullName] || t.approvalMode || 'auto';
                      const isOpen = openTesterTool === t.fullName;
                      const argsJson = toolArgsMap[t.fullName] ?? '{}';
                      const resOut = toolResultMap[t.fullName] || '';
                      return `
                        <div class="pm-tool-row">
                          <div class="pm-tool-row-top">
                            <div class="pm-tool-meta">
                              <div class="pm-tool-name">${esc(t.fullName)}</div>
                              ${t.description ? `<div class="pm-tool-desc">${esc(t.description)}</div>` : ''}
                            </div>
                            <div class="pm-tool-ctrls">
                              <span class="pm-pill mono">${esc(t.riskLevel || 'low')}</span>
                              <select class="hle-slot-select" data-tool-approval="${esc(t.fullName)}" aria-label="审批策略">
                                <option value="auto" ${curMode === 'auto' ? 'selected' : ''}>自动执行</option>
                                <option value="confirm" ${curMode === 'confirm' ? 'selected' : ''}>需确认</option>
                                <option value="disabled" ${curMode === 'disabled' ? 'selected' : ''}>已禁用</option>
                              </select>
                              <button type="button" class="btn btn-tonal btn-sm" data-tool-test-toggle="${esc(t.fullName)}">${isOpen ? '收起测试' : '测试'}</button>
                            </div>
                          </div>
                          ${
                            isOpen
                              ? `
                            <div class="pm-tool-tester">
                              <div class="pm-field">
                                <label>调用参数 (JSON Object)</label>
                                <textarea class="pm-textarea mono" data-tool-args="${esc(t.fullName)}" rows="3">${esc(argsJson)}</textarea>
                              </div>
                              <div style="display:flex;justify-content:flex-end;gap:8px;">
                                <button type="button" class="btn btn-primary btn-sm" data-tool-test-run="${esc(t.fullName)}" ${toolRunning === t.fullName ? 'disabled' : ''}>${toolRunning === t.fullName ? '执行中…' : '执行测试'}</button>
                              </div>
                              ${resOut ? `<pre class="pm-tool-result">${esc(resOut)}</pre>` : ''}
                            </div>
                          `
                              : ''
                          }
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
              : `<div class="muted" style="font-size:12px;padding:6px 2px;">该插件当前未声明可调用的 MCP 工具。</div>`
          }
          <div class="pm-form-footer" style="margin-top:8px;padding-top:10px;">
            <span class="muted" style="font-size:11.5px;">作用域：<code class="mono">${esc(ms?.scopeKey || `plugin:${p.id}`)}</code></span>
            <div class="pm-form-footer-right" style="display:flex;align-items:center;gap:8px;">
              <span class="pm-dirty-pill" data-pm-dirty-badge="mcp" style="display:${dirtyTabs.has('mcp') ? 'inline-flex' : 'none'};">有未保存修改</span>
              <button type="submit" class="btn btn-primary btn-sm" id="btnSaveMcpConfig" ${saving ? 'disabled' : ''}>${saving ? '保存中…' : '保存 AI / MCP 策略'}</button>
            </div>
          </div>
        </div>
      </form>
    `;
  }

  function renderAgentTab() {
    const p = detail;
    const webhookUrl = `${window.location.origin}/api/plugins/${encodeURIComponent(p.id)}/webhook`;
    const inboxActions = Array.isArray(p.agentSummary?.inboxActions) ? p.agentSummary.inboxActions : [];

    return `
      <form id="pmAgentConfigForm" class="pm-section">
        <div class="pm-section-head">
          <div>
            <h4 class="pm-section-title">Agent 主动信息源 (proactiveSource)</h4>
            <p class="pm-section-sub">让小黑通过定时轮询或 Webhook 主动感知事件并分诊至收件箱</p>
          </div>
          <label class="pm-switch" title="开启/关闭主动信息源">
            <input type="checkbox" id="pmAgentEnabled" ${agentDraft.enabled ? 'checked' : ''} />
            <span class="pm-switch-track"></span>
          </label>
        </div>

        <div class="pm-form-grid">
          <div class="pm-field">
            <label for="pmAgentTriggerMode">触发模式 (triggerMode)</label>
            <select id="pmAgentTriggerMode" class="pm-select">
              <option value="poll" ${agentDraft.triggerMode === 'poll' ? 'selected' : ''}>定时轮询 (poll)</option>
              <option value="webhook" ${agentDraft.triggerMode === 'webhook' ? 'selected' : ''}>外部 Webhook 推送 (webhook)</option>
            </select>
          </div>
          <div class="pm-field">
            <label for="pmAgentAutonomy">默认自治级别 (defaultAutonomy)</label>
            <select id="pmAgentAutonomy" class="pm-select">
              <option value="notify_only" ${agentDraft.defaultAutonomy === 'notify_only' ? 'selected' : ''}>仅通知摘要 (notify_only)</option>
              <option value="propose" ${agentDraft.defaultAutonomy === 'propose' ? 'selected' : ''}>生成待审批提案 (propose)</option>
              <option value="auto_execute" ${agentDraft.defaultAutonomy === 'auto_execute' ? 'selected' : ''}>低风险自动执行 (auto_execute)</option>
            </select>
          </div>

          <div class="pm-field is-full">
            <label>Webhook 接收地址（POST JSON，支持 X-Plugin-Webhook-Secret / HMAC-SHA256 验签）</label>
            <div class="pm-copy-box">
              <code title="${esc(webhookUrl)}">${esc(webhookUrl)}</code>
              <button type="button" class="btn btn-tonal btn-sm" id="btnCopyWebhookUrl">复制</button>
            </div>
          </div>

          ${
            agentDraft.triggerMode === 'poll'
              ? `
            <div class="pm-field">
              <label for="pmAgentPollEndpoint">轮询端点 (pollEndpoint)</label>
              <input id="pmAgentPollEndpoint" class="pm-input mono" type="text" placeholder="/v1/events?status=open" value="${esc(agentDraft.pollEndpoint)}" />
            </div>
            <div class="pm-field">
              <label for="pmAgentInterval">轮询间隔（秒，最小 15s）</label>
              <input id="pmAgentInterval" class="pm-input mono" type="number" min="15" step="15" value="${esc(agentDraft.intervalSec)}" />
            </div>
          `
              : ''
          }

          <div class="pm-field is-full">
            <label for="pmAgentTriage">分诊提示词 (triagePromptHint)</label>
            <textarea id="pmAgentTriage" class="pm-textarea" placeholder="告诉主助理如何判断紧急程度、归类、摘要或起草建议…">${esc(agentDraft.triagePromptHint)}</textarea>
          </div>

          <div class="pm-field is-full">
            <label for="pmAgentRedlines">安全红线 (redlines，每行一条硬性约束)</label>
            <textarea id="pmAgentRedlines" class="pm-textarea" placeholder="例如：严禁在未确认前对外发送邮件或关闭工单">${esc(agentDraft.redlinesText)}</textarea>
          </div>
        </div>

        <div class="pm-form-footer" style="margin-top:4px;">
          <span class="muted" style="font-size:11.5px;">更改会立即持久化并同步给主动助理调度器</span>
          <div class="pm-form-footer-right" style="display:flex;align-items:center;gap:8px;">
            <span class="pm-dirty-pill" data-pm-dirty-badge="agent" style="display:${dirtyTabs.has('agent') ? 'inline-flex' : 'none'};">有未保存修改</span>
            <button type="submit" class="btn btn-primary btn-sm" id="btnSaveAgentConfig" ${saving ? 'disabled' : ''}>${saving ? '保存中…' : '保存主动接入配置'}</button>
          </div>
        </div>
      </form>

      <div class="pm-section">
        <div class="pm-section-head">
          <h4 class="pm-section-title">收件箱交互按钮 (inboxActions · ${inboxActions.length})</h4>
          <span class="muted" style="font-size:11.5px;">用户在收件箱卡片上可一键触发的后续动作</span>
        </div>
        ${
          inboxActions.length
            ? `<div class="pm-tool-list">
                ${inboxActions
                  .map(
                    (act) => `
                  <div class="pm-tool-row">
                    <div class="pm-tool-row-top">
                      <div class="pm-tool-meta">
                        <div class="pm-tool-name">${esc(act.label || act.id)}</div>
                        <div class="pm-tool-desc mono">${esc(act.toolName || `${act.method || 'POST'} ${act.path || ''}`)}</div>
                      </div>
                      <span class="pm-pill">${act.confirmRequired !== false ? '需二次确认' : '一键执行'}</span>
                    </div>
                  </div>
                `
                  )
                  .join('')}
              </div>`
            : `<div class="muted" style="font-size:12px;">该插件暂未声明收件箱交互按钮（可通过自定义插件 manifest 扩展）。</div>`
        }
      </div>
    `;
  }

  function renderConfigDrawer({ resetScroll = false } = {}) {
    if (!drawerOpen || !selectedPluginId) return;
    const container = ensureConfigDrawerMounted();
    if (!container) return;

    const prevBody = container.querySelector('.pm-config-drawer-body');
    const prevScrollTop = !resetScroll && prevBody ? prevBody.scrollTop : 0;

    if (loadingDetail) {
      const summary = plugins.find((x) => x.id === selectedPluginId);
      container.innerHTML = `
        <div class="pm-config-drawer-head">
          <div class="pm-inspector-ident">
            ${summary ? renderPluginIconHtml(summary) : ''}
            <div class="pm-inspector-title-wrap">
              <div class="pm-inspector-title-row">
                <h3 class="pm-inspector-name">${esc(summary?.uiOverride?.customName || summary?.name || selectedPluginId)}</h3>
                <span class="pm-pill mono">${esc(selectedPluginId)}</span>
              </div>
              <p class="pm-inspector-desc">${esc(summary?.description || '正在加载插件配置…')}</p>
            </div>
          </div>
          <div class="pm-config-drawer-head-actions">
            <button type="button" class="pm-config-drawer-close" id="btnPmDrawerClose" aria-label="关闭配置抽屉" title="关闭 (Esc)">✕</button>
          </div>
        </div>
        <div class="pm-config-drawer-body">
          <div class="skeleton-row" style="width:45%;height:18px;border-radius:8px;"></div>
          <div class="skeleton-row" style="width:100%;height:140px;border-radius:14px;"></div>
          <div class="skeleton-row" style="width:100%;height:120px;border-radius:14px;"></div>
        </div>
      `;
      container.querySelector('#btnPmDrawerClose')?.addEventListener('click', () => closeConfigDrawer());
      return;
    }

    if (detailError || !detail) {
      container.innerHTML = `
        <div class="pm-config-drawer-head">
          <div class="pm-inspector-ident">
            <div class="pm-inspector-title-wrap">
              <div class="pm-inspector-title-row">
                <h3 class="pm-inspector-name">${esc(selectedPluginId)}</h3>
              </div>
              <p class="pm-inspector-desc">加载插件配置失败</p>
            </div>
          </div>
          <div class="pm-config-drawer-head-actions">
            <button type="button" class="pm-config-drawer-close" id="btnPmDrawerClose" aria-label="关闭配置抽屉" title="关闭 (Esc)">✕</button>
          </div>
        </div>
        <div class="pm-config-drawer-body">
          <div style="padding:28px 12px;">
            ${emptyStateHtml({
              title: '加载插件详情失败',
              desc: detailError || '未找到该插件',
              actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnRetryDetail">重试</button>`,
            })}
          </div>
        </div>
      `;
      container.querySelector('#btnPmDrawerClose')?.addEventListener('click', () => closeConfigDrawer());
      container.querySelector('#btnRetryDetail')?.addEventListener('click', () => fetchSelectedDetail());
      return;
    }

    teardownCustomPanel();

    const p = detail;
    const pluginId = p.id;
    const srcMeta = SOURCE_LABELS[p.source] || { label: p.source, shortLabel: p.source, cls: '' };
    const uiCat = resolvePluginUiCategory(p);
    const displayName = p.uiOverride?.customName || p.name;
    const isToggling = togglingIds.has(pluginId);
    const schemaCount = Array.isArray(p.manifest?.configSchema) ? p.manifest.configSchema.length : 0;
    const toolCount = Number(p.mcpSummary?.toolCount || p.mcpSummary?.tools?.length || 0);
    const proactiveOn = Boolean(p.agentSummary?.proactiveSource?.enabled);

    const settingsUI = resolvePluginSettingsUI(p);
    const customPanelMap = new Map(settingsUI.customPanels.map((cp) => [String(cp.id), cp]));
    const allowedTabOrder = [...settingsUI.customPanels.map((cp) => String(cp.id)), ...settingsUI.tabs];
    const normalizedCurrent = normalizeInspectorTabKey(detailTab);
    if (!normalizedCurrent || !allowedTabOrder.includes(normalizedCurrent)) {
      detailTab = allowedTabOrder[0] || 'overview';
    } else {
      detailTab = normalizedCurrent;
    }

    const activeCustomPanel = customPanelMap.get(detailTab) || null;

    const renderTabButtonHtml = (tabKey) => {
      if (tabKey === 'config') {
        const label =
          settingsUI.sections.hasConfigFields && settingsUI.sections.hasIsolatedStorage
            ? '参数与存储'
            : settingsUI.sections.hasConfigFields
              ? '参数配置'
              : '独立存储';
        return `
          <button type="button" class="pm-detail-tab ${detailTab === 'config' ? 'active' : ''}" data-pm-dtab="config">
            <span>${label}</span>
            ${schemaCount > 0 ? `<span class="pm-tab-badge">${schemaCount}</span>` : ''}
            ${dirtyTabs.has('config') ? `<span class="pm-tab-dirty-dot" title="有未保存修改"></span>` : ''}
          </button>
        `;
      }
      if (tabKey === 'appearance') {
        return `
          <button type="button" class="pm-detail-tab ${detailTab === 'appearance' ? 'active' : ''}" data-pm-dtab="appearance">
            <span>外观与导航</span>
            ${dirtyTabs.has('appearance') ? `<span class="pm-tab-dirty-dot" title="有未保存修改"></span>` : ''}
          </button>
        `;
      }
      if (tabKey === 'mcp') {
        return `
          <button type="button" class="pm-detail-tab ${detailTab === 'mcp' ? 'active' : ''}" data-pm-dtab="mcp">
            <span>AI / MCP</span>
            ${toolCount > 0 ? `<span class="pm-tab-badge ${p.enabled && p.mcpEnabled ? 'is-on' : ''}">${p.mcpEnabled ? toolCount : '关'}</span>` : ''}
            ${dirtyTabs.has('mcp') ? `<span class="pm-tab-dirty-dot" title="有未保存修改"></span>` : ''}
          </button>
        `;
      }
      if (tabKey === 'agent') {
        return `
          <button type="button" class="pm-detail-tab ${detailTab === 'agent' ? 'active' : ''}" data-pm-dtab="agent">
            <span>Agent 接入</span>
            ${proactiveOn ? `<span class="pm-tab-badge is-on">开</span>` : ''}
            ${dirtyTabs.has('agent') ? `<span class="pm-tab-dirty-dot" title="有未保存修改"></span>` : ''}
          </button>
        `;
      }
      if (tabKey === 'overview') {
        return `
          <button type="button" class="pm-detail-tab ${detailTab === 'overview' ? 'active' : ''}" data-pm-dtab="overview">
            <span>概览与说明</span>
          </button>
        `;
      }
      const cp = customPanelMap.get(tabKey);
      if (!cp) return '';
      return `
        <button type="button" class="pm-detail-tab ${detailTab === cp.id ? 'active' : ''}" data-pm-dtab="${esc(cp.id)}">
          <span>${cp.icon ? `${esc(cp.icon)} ` : ''}${esc(cp.label || cp.id)}</span>
          ${dirtyTabs.has(cp.id) ? `<span class="pm-tab-dirty-dot" title="有未保存修改"></span>` : ''}
        </button>
      `;
    };

    const bodyHtml = activeCustomPanel
      ? renderCustomPanelShell(activeCustomPanel)
      : detailTab === 'config'
        ? renderConfigTab(settingsUI.sections)
        : detailTab === 'appearance'
          ? renderNavTab()
          : detailTab === 'mcp'
            ? renderMcpTab()
            : detailTab === 'agent'
              ? renderAgentTab()
              : renderOverviewTab();

    container.setAttribute('aria-label', `${displayName} 插件配置`);
    container.innerHTML = `
      <div class="pm-config-drawer-head">
        <div class="pm-inspector-ident">
          ${renderPluginIconHtml(p)}
          <div class="pm-inspector-title-wrap">
            <div class="pm-inspector-title-row">
              <h3 class="pm-inspector-name">${esc(displayName)}</h3>
              <span class="pm-pill mono">${esc(p.id)} · v${esc(p.version)}</span>
              <span class="pm-pill ${uiCat === 'panel' ? 'is-cat-panel' : 'is-cat-bg'}">${uiCat === 'panel' ? '🖥️ 可见面板' : '⚙️ 后台能力'}</span>
              <span class="pm-pill ${esc(srcMeta.cls)}">${esc(srcMeta.shortLabel || srcMeta.label)}</span>
              <span class="pm-dirty-pill" id="pmDrawerDirtyPill" style="display:${dirtyTabs.size > 0 ? 'inline-flex' : 'none'};">● 有未保存修改</span>
            </div>
            <p class="pm-inspector-desc">${esc(p.description || '暂无插件简介')}</p>
          </div>
        </div>
        <div class="pm-config-drawer-head-actions">
          <button type="button" class="btn btn-tonal btn-sm" id="btnInspectorFloatReadme" title="在浮窗中预览 README 文档">📖 浮窗预览文档</button>
          ${
            p.source === 'custom'
              ? `<button type="button" class="btn btn-ghost btn-sm" id="btnInspectorEditCustom">编辑定义</button>
                 <button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger-text);" id="btnInspectorDelCustom">删除</button>`
              : ''
          }
          <div class="pm-inspector-toggle-wrap ${p.enabled ? 'is-on' : ''}">
            <span>${p.enabled ? '已启用' : '已停用'}</span>
            <label class="pm-switch" title="${p.enabled ? '点击停用插件' : '点击启用插件'}">
              <input type="checkbox" id="pmInspectorToggle" ${p.enabled ? 'checked' : ''} ${isToggling ? 'disabled' : ''} />
              <span class="pm-switch-track"></span>
            </label>
          </div>
          <button type="button" class="pm-config-drawer-close" id="btnPmDrawerClose" aria-label="关闭配置抽屉" title="关闭 (Esc)">✕</button>
        </div>
      </div>

      <div class="pm-config-drawer-tabs pm-inspector-tabs-bar" role="tablist">
        ${allowedTabOrder.map((tk) => renderTabButtonHtml(tk)).join('')}
      </div>

      <div class="pm-config-drawer-body">
        ${bodyHtml}
      </div>
    `;

    const nextBody = container.querySelector('.pm-config-drawer-body');
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }

    // Header actions
    container.querySelector('#btnPmDrawerClose')?.addEventListener('click', () => {
      closeConfigDrawer();
    });
    container.querySelector('#btnInspectorFloatReadme')?.addEventListener('click', () => {
      openReadmeFloatModal(p);
    });
    container.querySelector('#btnOverviewFloatReadme')?.addEventListener('click', () => {
      openReadmeFloatModal(p);
    });
    container.querySelector('#pmInspectorToggle')?.addEventListener('change', (e) => {
      handleTogglePlugin(pluginId, Boolean(e.target.checked));
    });
    container.querySelector('#btnInspectorEditCustom')?.addEventListener('click', () => {
      openCustomPluginModal(p);
    });
    container.querySelector('#btnInspectorDelCustom')?.addEventListener('click', () => {
      handleDeleteCustomPlugin(p);
    });

    // Tab switching
    container.querySelectorAll('[data-pm-dtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        detailTab = btn.getAttribute('data-pm-dtab') || allowedTabOrder[0] || 'overview';
        renderConfigDrawer({ resetScroll: true });
      });
    });
    container.querySelectorAll('[data-pm-jump-dtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        detailTab = normalizeInspectorTabKey(btn.getAttribute('data-pm-jump-dtab') || '') || allowedTabOrder[0] || 'overview';
        renderConfigDrawer({ resetScroll: true });
      });
    });

    if (activeCustomPanel && activeCustomPanel.entry) {
      mountCustomPanelIfNeeded(container, activeCustomPanel, p);
    }

    const activeCfgDirtyKey = activeCustomPanel ? activeCustomPanel.id : 'config';

    // Config & declarative custom panel bindings
    container.querySelectorAll('[data-cfg-key]').forEach((el) => {
      el.addEventListener('input', () => {
        configDraft[el.getAttribute('data-cfg-key')] = el.value;
        markInspectorDirty(activeCfgDirtyKey);
      });
    });
    container.querySelectorAll('[data-cfg-select]').forEach((el) => {
      el.addEventListener('change', () => {
        configDraft[el.getAttribute('data-cfg-select')] = el.value;
        markInspectorDirty(activeCfgDirtyKey);
      });
    });
    container.querySelectorAll('[data-cfg-num]').forEach((el) => {
      el.addEventListener('input', () => {
        const key = el.getAttribute('data-cfg-num');
        const raw = String(el.value ?? '').trim();
        if (raw === '') {
          delete configDraft[key];
        } else {
          const n = Number(raw);
          configDraft[key] = Number.isFinite(n) ? n : raw;
        }
        markInspectorDirty(activeCfgDirtyKey);
      });
    });
    container.querySelectorAll('[data-cfg-bool]').forEach((el) => {
      el.addEventListener('change', () => {
        configDraft[el.getAttribute('data-cfg-bool')] = Boolean(el.checked);
        markInspectorDirty(activeCfgDirtyKey);
      });
    });
    container.querySelector('[data-cfg-secret]')?.addEventListener('input', (e) => {
      secretDraft = e.target.value;
      markInspectorDirty(activeCfgDirtyKey);
    });
    container.querySelector('#btnSavePluginBasicConfig')?.addEventListener('click', async () => {
      if (saving) return;
      saving = true;
      renderConfigDrawer();
      try {
        const payload = { config: configDraft };
        if (secretDraft) payload.secretValue = secretDraft;
        const res = await apiPut(`/api/plugins/${encodeURIComponent(pluginId)}/config`, payload);
        detail = res?.plugin || detail;
        initInspectorDrafts(detail, { tabs: ['config'] });
        dirtyTabs.delete(activeCfgDirtyKey);
        toast('插件配置已安全保存', 'ok');
        await loadPlugins({ silent: true });
        await notifyBootstrapRefresh();
        window.dispatchEvent(new CustomEvent('kuro:plugins-updated', { detail: { pluginId } }));
      } catch (err) {
        toast(err?.message || '保存插件配置失败', 'danger');
      } finally {
        saving = false;
        renderConfigDrawer();
      }
    });
    container.querySelector('#btnPurgePluginStorage')?.addEventListener('click', async () => {
      const ok = await confirmAction({
        title: `清空「${detail.name}」隔离数据？`,
        message: `将永久删除该插件独立 SQLite 数据库及关联附件，无法恢复（不影响系统核心数据）。`,
        confirmLabel: '确认清空',
        danger: true,
      });
      if (!ok) return;
      saving = true;
      renderConfigDrawer();
      try {
        await apiDelete(`/api/plugins/${encodeURIComponent(pluginId)}/storage`);
        toast('插件隔离数据已清空', 'ok');
        await fetchSelectedDetail();
      } catch (err) {
        toast(err?.message || '清空插件隔离数据失败', 'danger');
      } finally {
        saving = false;
        renderConfigDrawer();
      }
    });

    // Appearance & Nav tab bindings
    container.querySelector('#pmNavName')?.addEventListener('input', (e) => { navDraft.customName = e.target.value; markInspectorDirty('appearance'); });
    container.querySelector('#pmNavShort')?.addEventListener('input', (e) => { navDraft.customShortName = e.target.value; markInspectorDirty('appearance'); });
    container.querySelector('#pmNavZone')?.addEventListener('change', (e) => { navDraft.customZone = e.target.value; markInspectorDirty('appearance'); });
    container.querySelector('#pmNavGroup')?.addEventListener('change', (e) => { navDraft.customGroupId = e.target.value; markInspectorDirty('appearance'); });
    container.querySelector('#pmNavOrder')?.addEventListener('input', (e) => { navDraft.customOrder = e.target.value; markInspectorDirty('appearance'); });
    container.querySelector('#pmNavIconType')?.addEventListener('change', (e) => { navDraft.iconType = e.target.value; markInspectorDirty('appearance'); });
    container.querySelector('#pmNavIconValue')?.addEventListener('input', (e) => { navDraft.iconValue = e.target.value; markInspectorDirty('appearance'); });
    container.querySelector('#pmNavIconTone')?.addEventListener('change', (e) => { navDraft.iconTone = e.target.value; markInspectorDirty('appearance'); });
    container.querySelector('#pmNavHidden')?.addEventListener('change', (e) => { navDraft.hiddenInNav = Boolean(e.target.checked); markInspectorDirty('appearance'); });

    container.querySelector('#btnResetUiOverride')?.addEventListener('click', async () => {
      if (saving) return;
      saving = true;
      renderConfigDrawer();
      try {
        await apiDelete(`/api/plugins/${encodeURIComponent(pluginId)}/ui-override`);
        toast('已恢复默认外观与导航', 'ok');
        dirtyTabs.delete('appearance');
        dirtyTabs.delete('nav');
        await loadPlugins({ silent: true, refreshSelectedDetail: true });
        await notifyBootstrapRefresh();
      } catch (err) {
        toast(err?.message || '恢复默认外观失败', 'danger');
      } finally {
        saving = false;
        renderConfigDrawer();
      }
    });

    container.querySelector('#pmNavOverrideForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      renderConfigDrawer();
      try {
        const chosenGroup = navDraft.customGroupId.trim();
        const isStandaloneTarget = chosenGroup === STANDALONE_GROUP_ID || navDraft.customZone === 'panel-bottom';
        const payload = {
          customName: navDraft.customName.trim(),
          customShortName: navDraft.customShortName.trim(),
          customZone: isStandaloneTarget ? 'panel-bottom' : navDraft.customZone,
          customGroupId: isStandaloneTarget ? '' : chosenGroup,
          customOrder: navDraft.customOrder !== '' ? Number(navDraft.customOrder) : null,
          customIcon: navDraft.iconValue.trim()
            ? { type: navDraft.iconType, value: navDraft.iconValue.trim(), tone: navDraft.iconTone }
            : null,
          hiddenInNav: Boolean(navDraft.hiddenInNav),
        };
        await apiPut(`/api/plugins/${encodeURIComponent(pluginId)}/ui-override`, payload);

        // Sync placement with authoritative `/api/panel-layout` if this is a Panel plugin
        if (resolvePluginUiCategory(p) === 'panel') {
          const vk = getPluginPrimaryViewKey(p);
          if (vk) {
            const working = ensureWorkingPanelLayout();
            const prevPl = working.placements[vk] || {
              groupId: working.groups[0]?.id || STANDALONE_GROUP_ID,
              order: 100,
              hidden: false,
              standalone: false,
            };
            const nextGroupId = isStandaloneTarget
              ? STANDALONE_GROUP_ID
              : chosenGroup || (prevPl.standalone ? working.groups[0]?.id || STANDALONE_GROUP_ID : prevPl.groupId);
            working.placements[vk] = {
              groupId: nextGroupId,
              order: navDraft.customOrder !== '' && Number.isFinite(Number(navDraft.customOrder)) ? Number(navDraft.customOrder) : prevPl.order,
              hidden: Boolean(navDraft.hiddenInNav),
              standalone: nextGroupId === STANDALONE_GROUP_ID,
            };
            const normalized = normalizeLayoutOrders(working);
            try {
              const lRes = await apiPut('/api/panel-layout', {
                groups: normalized.groups,
                placements: normalized.placements,
              });
              if (lRes?.layout) panelLayout = lRes.layout;
            } catch {
              // ignore if panel-layout sync failed
            }
          }
        }

        toast('外观与导航已更新并即时生效', 'ok');
        dirtyTabs.delete('appearance');
        dirtyTabs.delete('nav');
        await loadPlugins({ silent: true, refreshSelectedDetail: true });
        await notifyBootstrapRefresh();
      } catch (err) {
        toast(err?.message || '保存外观覆盖失败', 'danger');
      } finally {
        saving = false;
        renderConfigDrawer();
      }
    });

    // MCP tab bindings
    container.querySelector('#pmMcpEnabled')?.addEventListener('change', (e) => { mcpDraft.mcpEnabled = Boolean(e.target.checked); markInspectorDirty('mcp'); });
    container.querySelector('#pmMcpNamespace')?.addEventListener('input', (e) => { mcpDraft.namespace = e.target.value; markInspectorDirty('mcp'); });
    container.querySelector('#pmMcpDefaultApproval')?.addEventListener('change', (e) => { mcpDraft.defaultApprovalMode = e.target.value; markInspectorDirty('mcp'); });
    container.querySelector('#pmMcpSystemHint')?.addEventListener('input', (e) => { mcpDraft.systemHint = e.target.value; markInspectorDirty('mcp'); });
    container.querySelectorAll('[data-mcp-role]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const roleId = chk.getAttribute('data-mcp-role');
        if (!roleId) return;
        if (chk.checked) {
          if (!mcpDraft.defaultRoles.includes(roleId)) mcpDraft.defaultRoles.push(roleId);
        } else {
          mcpDraft.defaultRoles = mcpDraft.defaultRoles.filter((r) => r !== roleId);
        }
        chk.closest('.pm-role-chip')?.classList.toggle('is-checked', chk.checked);
        markInspectorDirty('mcp');
      });
    });
    container.querySelectorAll('[data-tool-approval]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const fn = sel.getAttribute('data-tool-approval');
        if (fn) {
          mcpDraft.toolApprovals[fn] = sel.value;
          const rawName = resolveRawToolName({ fullName: fn }, mcpDraft.namespace);
          mcpDraft.explicitToolOverrides[rawName] = sel.value;
          markInspectorDirty('mcp');
        }
      });
    });
    container.querySelectorAll('[data-tool-test-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fn = btn.getAttribute('data-tool-test-toggle');
        openTesterTool = openTesterTool === fn ? '' : fn;
        renderConfigDrawer();
      });
    });
    container.querySelectorAll('[data-tool-args]').forEach((ta) => {
      ta.addEventListener('input', () => {
        const fn = ta.getAttribute('data-tool-args');
        if (fn) toolArgsMap[fn] = ta.value;
      });
    });
    container.querySelectorAll('[data-tool-test-run]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const fn = btn.getAttribute('data-tool-test-run');
        if (!fn || toolRunning) return;
        let parsedArgs = {};
        const rawArgs = String(toolArgsMap[fn] ?? '{}').trim();
        if (rawArgs) {
          try {
            parsedArgs = JSON.parse(rawArgs);
          } catch {
            toast('工具参数不是合法的 JSON 格式', 'warn');
            return;
          }
        }
        toolRunning = fn;
        renderConfigDrawer();
        try {
          const res = await apiPost(`/api/plugins/${encodeURIComponent(pluginId)}/mcp/test`, {
            toolName: fn,
            args: parsedArgs,
          });
          toolResultMap[fn] = JSON.stringify(res, null, 2);
          toast(`工具执行完成 (${res?.durationMs ?? 0}ms)`, res?.ok === false ? 'warn' : 'ok');
        } catch (err) {
          toolResultMap[fn] = `ERROR (${err?.status || 'ERR'}): ${err?.message || String(err)}`;
          toast(err?.message || '工具测试调用失败', 'danger');
        } finally {
          toolRunning = '';
          renderConfigDrawer();
        }
      });
    });
    container.querySelector('#btnSyncExternalMcp')?.addEventListener('click', async () => {
      if (syncingMcp) return;
      syncingMcp = true;
      renderConfigDrawer();
      try {
        const res = await apiPost(`/api/plugins/${encodeURIComponent(pluginId)}/mcp/sync`, { force: true });
        toast(`已同步 ${res?.tools?.length ?? 0} 个外部 MCP 工具`, 'ok');
        await fetchSelectedDetail();
      } catch (err) {
        toast(err?.message || '同步外部 MCP 工具失败', 'danger');
      } finally {
        syncingMcp = false;
        renderConfigDrawer();
      }
    });
    container.querySelector('#pmMcpConfigForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      renderConfigDrawer();
      try {
        const toolsOverride = {};
        for (const [rawName, modeVal] of Object.entries(mcpDraft.explicitToolOverrides || {})) {
          if (rawName && modeVal) {
            toolsOverride[rawName] = { approvalMode: modeVal };
          }
        }
        const res = await apiPut(`/api/plugins/${encodeURIComponent(pluginId)}/config`, {
          mcpEnabled: mcpDraft.mcpEnabled,
          mcpOverrides: {
            namespace: mcpDraft.namespace.trim(),
            systemHint: mcpDraft.systemHint.trim(),
            defaultApprovalMode: mcpDraft.defaultApprovalMode,
            defaultRoles: mcpDraft.defaultRoles,
            tools: toolsOverride,
          },
        });
        detail = res?.plugin || detail;
        initInspectorDrafts(detail, { tabs: ['mcp'] });
        toast('AI 与 MCP 能力配置已保存', 'ok');
        await loadPlugins({ silent: true });
        await notifyBootstrapRefresh();
      } catch (err) {
        toast(err?.message || '保存 AI/MCP 配置失败', 'danger');
      } finally {
        saving = false;
        renderConfigDrawer();
      }
    });

    // Agent tab bindings
    container.querySelector('#pmAgentEnabled')?.addEventListener('change', (e) => { agentDraft.enabled = Boolean(e.target.checked); markInspectorDirty('agent'); });
    container.querySelector('#pmAgentTriggerMode')?.addEventListener('change', (e) => {
      agentDraft.triggerMode = e.target.value;
      dirtyTabs.add('agent');
      renderConfigDrawer();
    });
    container.querySelector('#pmAgentAutonomy')?.addEventListener('change', (e) => { agentDraft.defaultAutonomy = e.target.value; markInspectorDirty('agent'); });
    container.querySelector('#pmAgentPollEndpoint')?.addEventListener('input', (e) => { agentDraft.pollEndpoint = e.target.value; markInspectorDirty('agent'); });
    container.querySelector('#pmAgentInterval')?.addEventListener('input', (e) => { agentDraft.intervalSec = Number(e.target.value) || 300; markInspectorDirty('agent'); });
    container.querySelector('#pmAgentTriage')?.addEventListener('input', (e) => { agentDraft.triagePromptHint = e.target.value; markInspectorDirty('agent'); });
    container.querySelector('#pmAgentRedlines')?.addEventListener('input', (e) => { agentDraft.redlinesText = e.target.value; markInspectorDirty('agent'); });
    container.querySelector('#btnCopyWebhookUrl')?.addEventListener('click', () => {
      copyText(`${window.location.origin}/api/plugins/${encodeURIComponent(pluginId)}/webhook`, '已复制 Webhook URL');
    });
    container.querySelector('#pmAgentConfigForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      renderConfigDrawer();
      try {
        const redlines = agentDraft.redlinesText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        const res = await apiPut(`/api/plugins/${encodeURIComponent(pluginId)}/config`, {
          agentOverrides: {
            proactiveSource: {
              enabled: Boolean(agentDraft.enabled),
              triggerMode: agentDraft.triggerMode,
              pollEndpoint: agentDraft.pollEndpoint.trim(),
              intervalSec: Math.max(15, Number(agentDraft.intervalSec) || 300),
              triagePromptHint: agentDraft.triagePromptHint.trim(),
              defaultAutonomy: agentDraft.defaultAutonomy,
              redlines,
            },
          },
        });
        detail = res?.plugin || detail;
        initInspectorDrafts(detail, { tabs: ['agent'] });
        toast('Agent 主动接入配置已保存', 'ok');
        await loadPlugins({ silent: true });
        await notifyBootstrapRefresh();
      } catch (err) {
        toast(err?.message || '保存 Agent 主动接入配置失败', 'danger');
      } finally {
        saving = false;
        renderConfigDrawer();
      }
    });
  }

  /* ==========================================================================
   * Custom Plugin Creator / Editor Modal (`+ 添加自定义插件`)
   * ========================================================================== */
  function openCustomPluginModal(existingPlugin = null) {
    const isEdit = Boolean(existingPlugin);
    let selectedPreset = isEdit ? '' : CUSTOM_PRESETS[0].id;
    let form = isEdit
      ? {
          id: existingPlugin.id || '',
          name: existingPlugin.name || '',
          shortName: existingPlugin.shortName || '',
          protocol: existingPlugin.protocol || 'http-service',
          category: existingPlugin.category || 'custom',
          tone: existingPlugin.tone || 'teal',
          description: existingPlugin.description || '',
          navZone: existingPlugin.nav?.zone || 'panel-group',
          navGroup: existingPlugin.nav?.group?.id || 'custom',
          iframeUrl: existingPlugin.manifest?.iframe?.url || '',
          baseUrl: existingPlugin.manifest?.http?.baseUrl || '',
          authType: existingPlugin.manifest?.http?.authType || existingPlugin.manifest?.mcp?.connection?.authType || 'bearer',
          mcpUrl: existingPlugin.manifest?.mcp?.connection?.url || '',
          mcpTransport: existingPlugin.manifest?.mcp?.connection?.transport || 'streamable-http',
          mcpNamespace: existingPlugin.manifest?.mcp?.namespace || existingPlugin.id || '',
          mcpSystemHint: existingPlugin.manifest?.mcp?.systemHint || '',
          widgetTemplate: existingPlugin.homeWidgets?.[0]?.template || 'stat-kpi',
          widgetSlot: existingPlugin.homeWidgets?.[0]?.slot || 'hero-kpi',
          widgetSize: existingPlugin.homeWidgets?.[0]?.size || 'sm',
          widgetDataUrl: existingPlugin.homeWidgets?.[0]?.dataSource?.url || '',
          widgetStaticJson: existingPlugin.homeWidgets?.[0]?.dataSource?.staticData
            ? JSON.stringify(existingPlugin.homeWidgets[0].dataSource.staticData, null, 2)
            : '',
          proactiveEnabled: Boolean(existingPlugin.agentSummary?.proactiveSource?.enabled),
          triggerMode: existingPlugin.agentSummary?.proactiveSource?.triggerMode || 'poll',
          pollEndpoint: existingPlugin.agentSummary?.proactiveSource?.pollEndpoint || '',
          intervalSec: existingPlugin.agentSummary?.proactiveSource?.intervalSec || 300,
          defaultAutonomy: existingPlugin.agentSummary?.proactiveSource?.defaultAutonomy || 'propose',
          triagePromptHint: existingPlugin.agentSummary?.proactiveSource?.triagePromptHint || '',
          redlines: (existingPlugin.agentSummary?.proactiveSource?.redlines || []).join('\n'),
          secretValue: '',
        }
      : { ...CUSTOM_PRESETS[0].build(), secretValue: '' };

    let savingCustom = false;

    openModal({
      title: isEdit ? `编辑自定义插件：${existingPlugin.name}` : '添加自定义插件',
      subtitle: '零代码创建 Agent 主动交互源、外部 MCP 工具、iframe Web 面板或首页 JSON 卡片',
      width: 780,
      contentHtml: `<div id="pmCustomModalBody"></div>`,
      onMount(bodyEl, { close }) {
        const container = bodyEl.querySelector('#pmCustomModalBody');
        if (!container) return;

        const dynamicGroups = getCurrentLayoutGroups();
        if (!form.navGroup || !dynamicGroups.some((g) => g.id === form.navGroup)) {
          form.navGroup = dynamicGroups[0]?.id || 'portal-assets';
        }

        function buildManifestFromForm() {
          const cleanId = String(form.id || '').trim().toLowerCase();
          const viewId = cleanId;
          const navItems =
            form.navZone && form.navZone !== 'hidden'
              ? [
                  {
                    id: viewId,
                    view: viewId,
                    label: form.name.trim() || cleanId,
                    shortLabel: form.shortName.trim() || form.name.trim() || cleanId,
                    order: 80,
                    icon: { type: 'builtin', value: 'puzzle', tone: form.tone || 'teal' },
                  },
                ]
              : [];

          const curGroups = getCurrentLayoutGroups();
          const matchedGrp = curGroups.find((g) => g.id === form.navGroup);
          const manifest = {
            id: cleanId,
            name: form.name.trim() || cleanId,
            shortName: form.shortName.trim() || form.name.trim() || cleanId,
            version: '1.0.0',
            protocol: form.protocol,
            category: form.category || 'custom',
            tone: form.tone || 'teal',
            description: form.description.trim(),
            defaultEnabled: true,
            nav: {
              zone: form.navZone || 'hidden',
              group:
                form.navGroup && form.navGroup !== STANDALONE_GROUP_ID
                  ? {
                      id: form.navGroup,
                      label: matchedGrp?.label || form.navGroup,
                      order: matchedGrp?.order || 60,
                    }
                  : null,
              items: navItems,
            },
          };

          if (form.protocol === 'iframe-embed') {
            manifest.iframe = {
              url: String(form.iframeUrl || '').trim(),
              sandbox: 'allow-same-origin allow-scripts allow-forms allow-popups',
              height: '100%',
            };
          }

          if (form.protocol === 'http-service' || form.baseUrl) {
            manifest.http = {
              baseUrl: String(form.baseUrl || '').trim(),
              authType: form.authType || 'bearer',
              allowPrivateLan: true,
            };
          }

          if (form.protocol === 'mcp-only') {
            manifest.mcp = {
              enabled: true,
              mode: 'external-endpoint',
              namespace: form.mcpNamespace?.trim() || cleanId.replace(/[^a-z0-9_]+/g, '_'),
              systemHint: form.mcpSystemHint?.trim() || '',
              connection: {
                url: String(form.mcpUrl || '').trim(),
                transport: form.mcpTransport || 'streamable-http',
                authType: form.authType || 'bearer',
                allowPrivateLan: true,
              },
              policy: {
                defaultRoles: ['chief', 'operator'],
                defaultApprovalMode: 'auto',
              },
            };
          } else if (form.protocol === 'http-service' && form.baseUrl) {
            manifest.mcp = {
              enabled: true,
              mode: 'http-action-bridge',
              namespace: form.mcpNamespace?.trim() || cleanId.replace(/[^a-z0-9_]+/g, '_'),
              systemHint: form.mcpSystemHint?.trim() || '',
              connection: {
                baseUrl: String(form.baseUrl || '').trim(),
                authType: form.authType || 'bearer',
              },
              actions: [
                {
                  name: 'list_events',
                  description: '拉取外部服务待处理事件列表',
                  method: 'GET',
                  path: form.pollEndpoint?.trim() || '/v1/events',
                  riskLevel: 'low',
                  approvalMode: 'auto',
                },
              ],
            };
          }

          if (form.protocol === 'declarative-card') {
            let staticData = undefined;
            const rawStatic = String(form.widgetStaticJson || '').trim();
            if (rawStatic) {
              staticData = JSON.parse(rawStatic);
            }
            manifest.homeWidgets = [
              {
                id: `${cleanId}-card`,
                title: form.name.trim() || cleanId,
                description: form.description.trim(),
                slot: form.widgetSlot || 'hero-kpi',
                size: form.widgetSize || 'sm',
                allowedSizes: ['sm', 'md', 'lg', 'full'],
                renderMode: 'template-card',
                template: form.widgetTemplate || 'stat-kpi',
                dataSource: form.widgetDataUrl?.trim()
                  ? { url: form.widgetDataUrl.trim(), method: 'GET' }
                  : staticData !== undefined
                    ? { staticData }
                    : { staticData: { value: '0', subtitle: '待配置数据源' } },
              },
            ];
          }

          if (form.proactiveEnabled) {
            const redlines = String(form.redlines || '')
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean);
            manifest.agent = {
              proactiveSource: {
                enabled: true,
                sourceId: cleanId,
                label: form.name.trim() || cleanId,
                triggerMode: form.triggerMode || 'poll',
                pollEndpoint: String(form.pollEndpoint || '').trim(),
                intervalSec: Math.max(15, Number(form.intervalSec) || 300),
                triagePromptHint: String(form.triagePromptHint || '').trim(),
                defaultAutonomy: form.defaultAutonomy || 'propose',
                redlines,
              },
              inboxActions:
                form.triggerMode === 'poll'
                  ? [
                      {
                        id: 'draft_reply',
                        label: '让小黑起草建议',
                        confirmRequired: false,
                        tone: 'blue',
                      },
                    ]
                  : [],
            };
          }

          return manifest;
        }

        function renderCreator() {
          container.innerHTML = `
            ${
              !isEdit
                ? `
              <div style="margin-bottom:6px;font-size:12px;font-weight:700;color:var(--text-secondary);">快捷模板预设（一键填充）</div>
              <div class="pm-preset-grid">
                ${CUSTOM_PRESETS.map(
                  (pr) => `
                  <button type="button" class="pm-preset-card ${selectedPreset === pr.id ? 'active' : ''}" data-pm-preset="${esc(pr.id)}">
                    <span class="pm-preset-title">${esc(pr.title)}</span>
                    <span class="pm-preset-sub">${esc(pr.desc)}</span>
                  </button>
                `
                ).join('')}
              </div>
            `
                : ''
            }

            <form id="pmCustomForm" style="display:flex;flex-direction:column;gap:12px;">
              <div class="pm-section" style="margin-bottom:0;">
                <h4 class="pm-section-title">基础信息</h4>
                <div class="pm-form-grid">
                  <div class="pm-field">
                    <label>插件 ID (小写字母/数字/短横线)</label>
                    <input class="pm-input mono" data-cf="id" required pattern="[a-z0-9][a-z0-9._-]{0,63}" ${isEdit ? 'readonly' : ''} value="${esc(form.id)}" placeholder="如 my-grafana-panel" />
                  </div>
                  <div class="pm-field">
                    <label>协议类型 (protocol)</label>
                    <select class="pm-select" data-cf="protocol">
                      <option value="http-service" ${form.protocol === 'http-service' ? 'selected' : ''}>http-service (HTTP 服务 / 主动桥接)</option>
                      <option value="mcp-only" ${form.protocol === 'mcp-only' ? 'selected' : ''}>mcp-only (外部 MCP 工具服务)</option>
                      <option value="iframe-embed" ${form.protocol === 'iframe-embed' ? 'selected' : ''}>iframe-embed (Web 面板嵌入)</option>
                      <option value="declarative-card" ${form.protocol === 'declarative-card' ? 'selected' : ''}>declarative-card (零代码首页卡片)</option>
                    </select>
                  </div>
                  <div class="pm-field">
                    <label>插件名称</label>
                    <input class="pm-input" data-cf="name" required value="${esc(form.name)}" placeholder="显示名称" />
                  </div>
                  <div class="pm-field">
                    <label>简称 & 色调</label>
                    <div style="display:grid;grid-template-columns:1fr 110px;gap:6px;">
                      <input class="pm-input" data-cf="shortName" value="${esc(form.shortName)}" placeholder="简称" />
                      <select class="pm-select" data-cf="tone">
                        ${TONE_OPTIONS.map((t) => `<option value="${esc(t)}" ${form.tone === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                      </select>
                    </div>
                  </div>
                  <div class="pm-field">
                    <label>Panel 导航位置</label>
                    <select class="pm-select" data-cf="navZone">
                      ${NAV_ZONES.map((z) => `<option value="${esc(z.id)}" ${form.navZone === z.id ? 'selected' : ''}>${esc(z.label)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="pm-field">
                    <label>所属 Panel 分组</label>
                    <select class="pm-select" data-cf="navGroup">
                      ${getCurrentLayoutGroups().map((g) => `<option value="${esc(g.id)}" ${form.navGroup === g.id ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
                      <option value="${STANDALONE_GROUP_ID}" ${form.navGroup === STANDALONE_GROUP_ID ? 'selected' : ''}>📌 顶级独立入口</option>
                    </select>
                  </div>
                  <div class="pm-field is-full">
                    <label>简介说明</label>
                    <input class="pm-input" data-cf="description" value="${esc(form.description)}" placeholder="简短描述此插件的用途与能力" />
                  </div>
                </div>
              </div>

              ${
                form.protocol === 'iframe-embed'
                  ? `
                <div class="pm-section" style="margin-bottom:0;">
                  <h4 class="pm-section-title">Web 面板嵌入地址</h4>
                  <div class="pm-field">
                    <label>目标 URL (支持内网地址或相对路径 /...)</label>
                    <input class="pm-input mono" data-cf="iframeUrl" required value="${esc(form.iframeUrl || '')}" placeholder="http://192.168.1.10:3000 或 https://..." />
                  </div>
                </div>
              `
                  : ''
              }

              ${
                form.protocol === 'mcp-only'
                  ? `
                <div class="pm-section" style="margin-bottom:0;">
                  <h4 class="pm-section-title">外部 MCP Endpoint 连接</h4>
                  <div class="pm-form-grid">
                    <div class="pm-field is-full">
                      <label>MCP Server Endpoint URL</label>
                      <input class="pm-input mono" data-cf="mcpUrl" required value="${esc(form.mcpUrl || '')}" placeholder="http://127.0.0.1:3001/mcp" />
                    </div>
                    <div class="pm-field">
                      <label>传输协议 (transport)</label>
                      <select class="pm-select" data-cf="mcpTransport">
                        <option value="streamable-http" ${form.mcpTransport === 'streamable-http' ? 'selected' : ''}>Streamable HTTP</option>
                        <option value="sse" ${form.mcpTransport === 'sse' ? 'selected' : ''}>SSE (Legacy)</option>
                      </select>
                    </div>
                    <div class="pm-field">
                      <label>工具命名空间 (namespace)</label>
                      <input class="pm-input mono" data-cf="mcpNamespace" value="${esc(form.mcpNamespace || '')}" />
                    </div>
                  </div>
                </div>
              `
                  : ''
              }

              ${
                form.protocol === 'http-service'
                  ? `
                <div class="pm-section" style="margin-bottom:0;">
                  <h4 class="pm-section-title">HTTP 服务连接与 Agent 主动接入</h4>
                  <div class="pm-form-grid">
                    <div class="pm-field">
                      <label>上游 Base URL (Webhook 模式可留空)</label>
                      <input class="pm-input mono" data-cf="baseUrl" value="${esc(form.baseUrl || '')}" placeholder="http://127.0.0.1:8787" />
                    </div>
                    <div class="pm-field">
                      <label>认证方式 (authType)</label>
                      <select class="pm-select" data-cf="authType">
                        <option value="bearer" ${form.authType === 'bearer' ? 'selected' : ''}>Bearer Token</option>
                        <option value="api-key" ${form.authType === 'api-key' ? 'selected' : ''}>X-API-Key</option>
                        <option value="none" ${form.authType === 'none' ? 'selected' : ''}>无认证 (none)</option>
                      </select>
                    </div>
                    <div class="pm-field is-full">
                      <label class="pm-check-row">
                        <input type="checkbox" id="cfProactiveToggle" ${form.proactiveEnabled ? 'checked' : ''} />
                        <span>启用 Agent 主动信息源（支持定时轮询或 Webhook 推送至收件箱）</span>
                      </label>
                    </div>
                    ${
                      form.proactiveEnabled
                        ? `
                      <div class="pm-field">
                        <label>触发模式</label>
                        <select class="pm-select" data-cf="triggerMode">
                          <option value="poll" ${form.triggerMode === 'poll' ? 'selected' : ''}>定时轮询 (poll)</option>
                          <option value="webhook" ${form.triggerMode === 'webhook' ? 'selected' : ''}>Webhook 接收 (webhook)</option>
                        </select>
                      </div>
                      <div class="pm-field">
                        <label>默认自治级别</label>
                        <select class="pm-select" data-cf="defaultAutonomy">
                          <option value="notify_only" ${form.defaultAutonomy === 'notify_only' ? 'selected' : ''}>仅通知 (notify_only)</option>
                          <option value="propose" ${form.defaultAutonomy === 'propose' ? 'selected' : ''}>生成提案 (propose)</option>
                          <option value="auto_execute" ${form.defaultAutonomy === 'auto_execute' ? 'selected' : ''}>自动执行 (auto_execute)</option>
                        </select>
                      </div>
                      ${
                        form.triggerMode === 'poll'
                          ? `
                        <div class="pm-field">
                          <label>轮询路径 (pollEndpoint)</label>
                          <input class="pm-input mono" data-cf="pollEndpoint" value="${esc(form.pollEndpoint || '')}" placeholder="/v1/events?status=open" />
                        </div>
                        <div class="pm-field">
                          <label>轮询间隔（秒）</label>
                          <input class="pm-input mono" type="number" min="15" data-cf="intervalSec" value="${esc(form.intervalSec || 300)}" />
                        </div>
                      `
                          : ''
                      }
                      <div class="pm-field is-full">
                        <label>分诊提示词 (triagePromptHint)</label>
                        <textarea class="pm-textarea" data-cf="triagePromptHint" rows="2">${esc(form.triagePromptHint || '')}</textarea>
                      </div>
                      <div class="pm-field is-full">
                        <label>红线约束（每行一条）</label>
                        <textarea class="pm-textarea" data-cf="redlines" rows="2">${esc(form.redlines || '')}</textarea>
                      </div>
                    `
                        : ''
                    }
                  </div>
                </div>
              `
                  : ''
              }

              ${
                form.protocol === 'declarative-card'
                  ? `
                <div class="pm-section" style="margin-bottom:0;">
                  <h4 class="pm-section-title">首页 Bento 卡片模板与数据源</h4>
                  <div class="pm-form-grid">
                    <div class="pm-field">
                      <label>视觉模板 (template)</label>
                      <select class="pm-select" data-cf="widgetTemplate">
                        <option value="stat-kpi" ${form.widgetTemplate === 'stat-kpi' ? 'selected' : ''}>stat-kpi（核心指标 KPI）</option>
                        <option value="status-list" ${form.widgetTemplate === 'status-list' ? 'selected' : ''}>status-list（状态清单）</option>
                        <option value="quick-links" ${form.widgetTemplate === 'quick-links' ? 'selected' : ''}>quick-links（快捷入口网格）</option>
                        <option value="sparkline-chart" ${form.widgetTemplate === 'sparkline-chart' ? 'selected' : ''}>sparkline-chart（趋势折线图）</option>
                        <option value="action-panel" ${form.widgetTemplate === 'action-panel' ? 'selected' : ''}>action-panel（快捷动作面板）</option>
                      </select>
                    </div>
                    <div class="pm-field">
                      <label>默认槽位 & 尺寸</label>
                      <div style="display:grid;grid-template-columns:1fr 90px;gap:6px;">
                        <select class="pm-select" data-cf="widgetSlot">
                          <option value="hero-kpi" ${form.widgetSlot === 'hero-kpi' ? 'selected' : ''}>hero-kpi</option>
                          <option value="main-left" ${form.widgetSlot === 'main-left' ? 'selected' : ''}>main-left</option>
                          <option value="main-right" ${form.widgetSlot === 'main-right' ? 'selected' : ''}>main-right</option>
                          <option value="full-bottom" ${form.widgetSlot === 'full-bottom' ? 'selected' : ''}>full-bottom</option>
                        </select>
                        <select class="pm-select" data-cf="widgetSize">
                          <option value="sm" ${form.widgetSize === 'sm' ? 'selected' : ''}>sm</option>
                          <option value="md" ${form.widgetSize === 'md' ? 'selected' : ''}>md</option>
                          <option value="lg" ${form.widgetSize === 'lg' ? 'selected' : ''}>lg</option>
                          <option value="full" ${form.widgetSize === 'full' ? 'selected' : ''}>full</option>
                        </select>
                      </div>
                    </div>
                    <div class="pm-field is-full">
                      <label>远程 JSON 接口 URL（可选；留空则使用下方静态 JSON 数据）</label>
                      <input class="pm-input mono" data-cf="widgetDataUrl" value="${esc(form.widgetDataUrl || '')}" placeholder="http://127.0.0.1:8080/api/stats" />
                    </div>
                    <div class="pm-field is-full">
                      <label>静态测试 JSON 数据（可选）</label>
                      <textarea class="pm-textarea mono" data-cf="widgetStaticJson" rows="4">${esc(form.widgetStaticJson || '')}</textarea>
                    </div>
                  </div>
                </div>
              `
                  : ''
              }

              <div class="pm-section" style="margin-bottom:0;">
                <div class="pm-vault-note">
                  <span>🔒 API Token / Webhook Secret 将由后端 Vault (AES-256-GCM) 加密托管，不在前端或明文 JSON 中留存。</span>
                </div>
                <div class="pm-field">
                  <label>访问凭据 / Webhook Secret（可选）</label>
                  <input class="pm-input" type="password" data-cf="secretValue" value="${esc(form.secretValue || '')}" placeholder="${isEdit && existingPlugin?.secretConfigured ? '已配置，留空保持不变' : '输入 Bearer Token / API Key / Webhook Secret'}" />
                </div>
              </div>

              <div class="pm-form-footer">
                <span class="muted" style="font-size:11.5px;">保存后立即生效，无需重启服务</span>
                <div class="pm-form-footer-right">
                  <button type="button" class="btn btn-tonal btn-sm" id="btnCancelCustom" ${savingCustom ? 'disabled' : ''}>取消</button>
                  <button type="submit" class="btn btn-primary btn-sm" id="btnSaveCustom" ${savingCustom ? 'disabled' : ''}>${savingCustom ? '保存中…' : isEdit ? '保存修改' : '创建并启用插件'}</button>
                </div>
              </div>
            </form>
          `;

          // Preset clicks
          container.querySelectorAll('[data-pm-preset]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const pid = btn.getAttribute('data-pm-preset');
              const pr = CUSTOM_PRESETS.find((x) => x.id === pid);
              if (!pr) return;
              selectedPreset = pr.id;
              form = { ...pr.build(), secretValue: '' };
              renderCreator();
            });
          });

          // Field updates
          container.querySelectorAll('[data-cf]').forEach((el) => {
            const key = el.getAttribute('data-cf');
            const ev = el.tagName === 'SELECT' ? 'change' : 'input';
            el.addEventListener(ev, () => {
              form[key] = el.value;
              if (key === 'protocol' || key === 'triggerMode') {
                renderCreator();
              }
            });
          });

          container.querySelector('#cfProactiveToggle')?.addEventListener('change', (e) => {
            form.proactiveEnabled = Boolean(e.target.checked);
            renderCreator();
          });

          container.querySelector('#btnCancelCustom')?.addEventListener('click', () => close());

          container.querySelector('#pmCustomForm')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (savingCustom) return;
            let manifest;
            try {
              manifest = buildManifestFromForm();
            } catch (parseErr) {
              toast(`静态 JSON 数据格式无效：${parseErr.message}`, 'warn');
              return;
            }
            if (!manifest.id) {
              toast('请填写合法的插件 ID', 'warn');
              return;
            }
            savingCustom = true;
            renderCreator();
            try {
              const body = { manifest };
              if (form.secretValue) body.secretValue = form.secretValue;
              if (isEdit) {
                await apiPut(`/api/plugins/custom/${encodeURIComponent(manifest.id)}`, body);
                toast(`自定义插件「${manifest.name}」已更新`, 'ok');
              } else {
                await apiPost('/api/plugins/custom', body);
                toast(`自定义插件「${manifest.name}」已创建并启用`, 'ok');
              }
              close();
              await loadPlugins({ silent: true, refreshSelectedDetail: true });
              await notifyBootstrapRefresh();
            } catch (err) {
              savingCustom = false;
              toast(err?.message || '保存自定义插件失败', 'danger');
              renderCreator();
            }
          });
        }

        renderCreator();
      },
    });
  }

  /* ==========================================================================
   * Subtab 2: Interactive 1:1 Drag-and-Drop Panel Layout Organizer (`Panel 导航编排`)
   * ========================================================================== */
  function renderLayoutItemRowHtml(item, containerGroupId, idx, totalInContainer, groups, placement) {
    const p = item.plugin;
    const hidden = Boolean(placement?.hidden);
    const selectVal = placement?.standalone || containerGroupId === STANDALONE_GROUP_ID ? STANDALONE_GROUP_ID : containerGroupId;
    return `
      <div
        class="pm-layout-row ${hidden ? 'is-hidden-nav' : ''}"
        draggable="true"
        data-drag-item-view="${esc(item.viewKey)}"
        data-drag-item-group="${esc(containerGroupId)}"
      >
        <div class="pm-layout-row-left">
          <span class="pm-drag-handle is-item-handle" title="拖拽调整顺序或移入其他分组" aria-hidden="true">⋮⋮</span>
          ${renderPluginIconHtml(p)}
          <div style="min-width:0;flex:1;">
            <div class="pm-layout-row-name-line">
              <span class="pm-layout-row-name">${esc(item.displayName)}</span>
              ${hidden ? `<span class="pm-row-mini-tag">已隐藏</span>` : ''}
            </div>
            <div class="pm-layout-row-link" title="${esc(item.routeLink)}">${esc(item.routeLink)}</div>
          </div>
        </div>
        <div class="pm-layout-row-ctrls">
          <select class="hle-slot-select" data-layout-group-view="${esc(item.viewKey)}" aria-label="切换所属分组">
            ${groups
              .map(
                (opt) =>
                  `<option value="${esc(opt.id)}" ${selectVal === opt.id ? 'selected' : ''}>${esc(opt.label)}</option>`
              )
              .join('')}
            <option value="${STANDALONE_GROUP_ID}" ${selectVal === STANDALONE_GROUP_ID ? 'selected' : ''}>📌 顶级独立入口</option>
          </select>
          <button
            type="button"
            class="hle-move-btn"
            data-layout-item-up="${esc(item.viewKey)}"
            data-layout-container="${esc(containerGroupId)}"
            ${idx === 0 || panelLayoutSaving ? 'disabled' : ''}
            title="上移"
          >↑</button>
          <button
            type="button"
            class="hle-move-btn"
            data-layout-item-down="${esc(item.viewKey)}"
            data-layout-container="${esc(containerGroupId)}"
            ${idx === totalInContainer - 1 || panelLayoutSaving ? 'disabled' : ''}
            title="下移"
          >↓</button>
          <label class="pm-switch" title="${hidden ? '点击在侧边栏显示' : '点击在侧边栏隐藏'}">
            <input type="checkbox" data-layout-visible-view="${esc(item.viewKey)}" ${!hidden ? 'checked' : ''} ${panelLayoutSaving ? 'disabled' : ''} />
            <span class="pm-switch-track"></span>
          </label>
          <button type="button" class="btn btn-ghost btn-sm" data-pm-open-config="${esc(p.id)}" title="打开参数配置">⚙️ 配置</button>
          <button type="button" class="btn btn-ghost btn-sm" data-pm-open-nav="${esc(p.id)}" title="编辑图标与显示名称">外观</button>
        </div>
      </div>
    `;
  }

  function renderPanelLayoutSubtab() {
    const working = ensureWorkingPanelLayout();
    const groups = working.groups;
    const placements = working.placements;
    const enabledItems = getEnabledPanelItems();

    const itemsByContainer = new Map();
    for (const g of groups) itemsByContainer.set(g.id, []);
    itemsByContainer.set(STANDALONE_GROUP_ID, []);

    for (const it of enabledItems) {
      const pl = placements[it.viewKey];
      const isStandalone = !pl || pl.standalone || pl.groupId === STANDALONE_GROUP_ID || !itemsByContainer.has(pl.groupId);
      const cid = isStandalone ? STANDALONE_GROUP_ID : pl.groupId;
      itemsByContainer.get(cid).push({ item: it, placement: pl || { groupId: cid, order: 100, hidden: false, standalone: isStandalone } });
    }
    for (const list of itemsByContainer.values()) {
      list.sort((a, b) => (a.placement.order ?? 100) - (b.placement.order ?? 100) || a.item.displayName.localeCompare(b.item.displayName));
    }

    const standaloneEntries = itemsByContainer.get(STANDALONE_GROUP_ID) || [];

    return `
      <div class="pm-layout-toolbar">
        <div class="pm-layout-toolbar-desc">
          与左侧 Panel 侧边栏 <strong>1:1 实时同步</strong> · 可拖拽分组和插件排序、跨组移动，或拖入「顶级独立入口」
          ${panelLayoutSaving ? `<span class="pm-pill is-saving">同步中…</span>` : ''}
        </div>
        <div class="pm-layout-toolbar-actions">
          <button type="button" class="btn btn-primary btn-sm" id="btnPmCreateGroup">${createGroupOpen ? '收起新建分组' : '+ 新建分组'}</button>
          <button type="button" class="btn btn-tonal btn-sm" id="btnToggleQuickLinkForm">${quickLinkOpen ? '收起快捷添加' : '+ 添加外部链接 / 嵌入面板'}</button>
          <button type="button" class="btn btn-tonal btn-sm" id="btnOpenHomeLayoutFromLayout">编辑首页卡片布局</button>
          <button type="button" class="btn btn-ghost btn-sm" id="btnPmResetPanelLayout" ${panelLayoutSaving ? 'disabled' : ''}>恢复默认分组</button>
        </div>
      </div>

      ${
        createGroupOpen
          ? `
        <form id="pmCreateGroupForm" class="pm-quick-link-box pm-create-group-box">
          <div class="pm-section-head">
            <h4 class="pm-section-title">新建 Panel 导航分组</h4>
            <span class="muted" style="font-size:11.5px;">创建后可立即拖入任意插件；空分组在左侧侧边栏自动隐藏</span>
          </div>
          <div class="pm-create-group-row">
            <div class="pm-field" style="flex:1;min-width:200px;">
              <label for="pmNewGroupName">分组名称</label>
              <input class="pm-input" id="pmNewGroupName" required maxlength="32" value="${esc(createGroupName)}" placeholder="如 媒体中心 / 智能家居 / 开发工具" />
            </div>
            <div class="pm-field">
              <label>分组色标</label>
              <div class="pm-tone-picker" role="radiogroup" aria-label="选择分组色标">
                ${GROUP_TONE_CHOICES.map(
                  (t) => `
                  <button
                    type="button"
                    class="pm-tone-swatch tone-${esc(t.id)} ${createGroupTone === t.id ? 'active' : ''}"
                    data-new-group-tone="${esc(t.id)}"
                    title="${esc(t.label)}"
                    aria-label="${esc(t.label)}"
                  ></button>
                `
                ).join('')}
              </div>
            </div>
            <div class="pm-create-group-btns">
              <button type="button" class="btn btn-ghost btn-sm" id="btnCancelCreateGroup">取消</button>
              <button type="submit" class="btn btn-primary btn-sm" ${panelLayoutSaving ? 'disabled' : ''}>创建分组</button>
            </div>
          </div>
        </form>
      `
          : ''
      }

      ${
        quickLinkOpen
          ? `
        <form id="pmQuickLinkForm" class="pm-quick-link-box">
          <div class="pm-section-head">
            <h4 class="pm-section-title">快速新增外部链接 / 嵌入面板到 Panel</h4>
            <span class="muted" style="font-size:11.5px;">无需改一行代码，自动保存为自定义插件并立即出现在左侧导航</span>
          </div>
          <div class="pm-form-grid">
            <div class="pm-field">
              <label>面板名称</label>
              <input class="pm-input" id="qlName" required placeholder="如 Grafana 监控 / Portainer" />
            </div>
            <div class="pm-field">
              <label>图标 Emoji 或简称</label>
              <input class="pm-input" id="qlIcon" placeholder="如 📊 / 🐳（留空使用默认图标）" />
            </div>
            <div class="pm-field is-full">
              <label>目标链接 / 嵌入地址</label>
              <input class="pm-input mono" id="qlUrl" required placeholder="http://192.168.1.10:3000 或 https://..." />
            </div>
            <div class="pm-field is-full">
              <label>放入目标分组</label>
              <select class="pm-select" id="qlGroup">
                ${groups.map((g) => `<option value="${esc(g.id)}">${esc(g.label)}</option>`).join('')}
                <option value="${STANDALONE_GROUP_ID}">📌 顶级独立入口（不归属分组）</option>
              </select>
            </div>
          </div>
          <div class="pm-form-footer" style="margin-top:4px;padding-top:10px;">
            <span class="muted" style="font-size:11.5px;">采用安全沙盒 iframe 嵌入，支持自动同步亮/暗色主题</span>
            <div class="pm-form-footer-right">
              <button type="button" class="btn btn-ghost btn-sm" id="btnCancelQuickLink">取消</button>
              <button type="submit" class="btn btn-primary btn-sm" ${quickLinkSaving ? 'disabled' : ''}>${quickLinkSaving ? '添加中…' : '立即添加到 Panel'}</button>
            </div>
          </div>
        </form>
      `
          : ''
      }

      <div class="pm-layout-groups" id="pmLayoutGroupsHost">
        ${groups
          .map((grp, gIdx) => {
            const entries = itemsByContainer.get(grp.id) || [];
            const isRenaming = renamingGroupId === grp.id;
            return `
              <div
                class="pm-layout-group-card"
                draggable="${isRenaming ? 'false' : 'true'}"
                data-group-card-id="${esc(grp.id)}"
                data-drop-group="${esc(grp.id)}"
              >
                <div class="pm-layout-group-head">
                  <div class="pm-layout-group-title">
                    <span class="pm-drag-handle is-group-handle" title="拖拽调整分组顺序" aria-hidden="true">⋮⋮</span>
                    <span class="pm-tone-dot tone-${esc(isRenaming ? renamingGroupTone : grp.tone || 'blue')}" aria-hidden="true"></span>
                    ${
                      isRenaming
                        ? `
                      <div class="pm-group-rename-wrap">
                        <input
                          type="text"
                          class="pm-group-rename-input"
                          id="pmGroupRenameInput"
                          maxlength="32"
                          value="${esc(renamingGroupDraft)}"
                          aria-label="输入新的分组名称"
                        />
                        <div class="pm-tone-picker is-compact">
                          ${GROUP_TONE_CHOICES.map(
                            (t) => `
                            <button
                              type="button"
                              class="pm-tone-swatch tone-${esc(t.id)} ${renamingGroupTone === t.id ? 'active' : ''}"
                              data-rename-group-tone="${esc(t.id)}"
                              title="${esc(t.label)}"
                            ></button>
                          `
                          ).join('')}
                        </div>
                        <button type="button" class="btn btn-primary btn-sm" id="btnConfirmGroupRename">保存</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btnCancelGroupRename">取消</button>
                      </div>
                    `
                        : `
                      <span class="pm-group-name-text">${esc(grp.label)}</span>
                      <span class="pm-pill mono">${entries.length}</span>
                      ${entries.length === 0 ? `<span class="pm-pill is-empty-hint">空分组（侧边栏自动隐藏）</span>` : ''}
                    `
                    }
                  </div>
                  <div class="pm-layout-group-actions">
                    ${
                      !isRenaming
                        ? `<button type="button" class="btn btn-ghost btn-sm" data-group-rename="${esc(grp.id)}" title="重命名分组">✎ 重命名</button>`
                        : ''
                    }
                    <button
                      type="button"
                      class="hle-move-btn"
                      data-group-move-up="${esc(grp.id)}"
                      ${gIdx === 0 || panelLayoutSaving ? 'disabled' : ''}
                      title="分组上移"
                    >↑</button>
                    <button
                      type="button"
                      class="hle-move-btn"
                      data-group-move-down="${esc(grp.id)}"
                      ${gIdx === groups.length - 1 || panelLayoutSaving ? 'disabled' : ''}
                      title="分组下移"
                    >↓</button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm pm-group-del-btn"
                      data-group-delete="${esc(grp.id)}"
                      ${panelLayoutSaving ? 'disabled' : ''}
                      title="删除分组（组内插件自动移至顶级独立入口）"
                    >🗑 删除</button>
                  </div>
                </div>
                <div class="pm-layout-group-body" data-drop-group="${esc(grp.id)}">
                  ${
                    entries.length
                      ? entries
                          .map((entry, idx) =>
                            renderLayoutItemRowHtml(entry.item, grp.id, idx, entries.length, groups, entry.placement)
                          )
                          .join('')
                      : `<div class="pm-empty-dropzone" data-drop-group="${esc(grp.id)}">将任意插件拖拽到此分组，或从右侧下拉菜单移入</div>`
                  }
                </div>
              </div>
            `;
          })
          .join('')}

        <div class="pm-layout-group-card is-standalone-zone" data-drop-group="${STANDALONE_GROUP_ID}">
          <div class="pm-layout-group-head">
            <div class="pm-layout-group-title">
              <span class="pm-standalone-badge" aria-hidden="true">📌</span>
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="pm-group-name-text">顶级独立入口（不归属分组）</span>
                  <span class="pm-pill mono">${standaloneEntries.length}</span>
                </div>
                <div class="muted" style="font-size:11.5px;font-weight:400;margin-top:2px;">
                  直接显示在左侧 Panel 侧边栏分组下方（如「日志中心」）；拖拽任意插件到此处即可提升为顶级入口，也可拖回任意分组
                </div>
              </div>
            </div>
          </div>
          <div class="pm-layout-group-body" data-drop-group="${STANDALONE_GROUP_ID}">
            ${
              standaloneEntries.length
                ? standaloneEntries
                    .map((entry, idx) =>
                      renderLayoutItemRowHtml(
                        entry.item,
                        STANDALONE_GROUP_ID,
                        idx,
                        standaloneEntries.length,
                        groups,
                        entry.placement
                      )
                    )
                    .join('')
                : `<div class="pm-empty-dropzone" data-drop-group="${STANDALONE_GROUP_ID}">将任意插件拖拽到此区域，即可作为顶级独立入口显示在左侧侧边栏</div>`
            }
          </div>
        </div>
      </div>
    `;
  }

  /* ==========================================================================
   * Main Render — Full-Width Multi-Column Card Wall + Sticky Liquid Glass Filter Bar
   * ========================================================================== */
  function renderPluginCardCapsHtml(p) {
    const { sections, customPanels } = resolvePluginSettingsUI(p);
    const toolCount = Number(p.mcpSummary?.toolCount || p.mcpSummary?.tools?.length || 0);
    const tags = [];
    if (sections.hasMcp) {
      if (p.enabled && p.mcpEnabled) {
        tags.push(`<span class="pm-row-mini-tag is-mcp-on mono">MCP${toolCount > 0 ? ` ${toolCount}` : ''}</span>`);
      } else {
        tags.push(`<span class="pm-row-mini-tag is-mcp-off">MCP 关</span>`);
      }
    }
    if (sections.hasIsolatedStorage) tags.push(`<span class="pm-row-mini-tag">独立库</span>`);
    if (sections.hasAgent) tags.push(`<span class="pm-row-mini-tag is-agent-tag">主动源</span>`);
    if (customPanels.length > 0) tags.push(`<span class="pm-row-mini-tag is-custom-panel">自定义配置</span>`);
    if (sections.hasConfigFields) tags.push(`<span class="pm-row-mini-tag">参数</span>`);
    if (p.secretConfigured) tags.push(`<span class="pm-row-mini-tag is-key" title="已托管 Vault 凭据">🔑 Vault</span>`);
    return tags.slice(0, 4).join('');
  }

  function renderSinglePluginCardHtml(p) {
    const isActive = Boolean(drawerOpen && p.id === selectedPluginId);
    const isToggling = togglingIds.has(p.id);
    const displayName = p.uiOverride?.customName || p.name;
    const srcMeta = SOURCE_LABELS[p.source] || { label: p.source, shortLabel: p.source, cls: '' };
    const capsHtml = renderPluginCardCapsHtml(p);
    return `
      <article
        class="pm-plugin-card ${isActive ? 'is-active' : ''} ${p.enabled ? '' : 'is-disabled'}"
        data-pm-select="${esc(p.id)}"
        role="button"
        tabindex="0"
        aria-label="${esc(displayName)}，点击打开配置抽屉"
      >
        <div class="pm-plugin-card-top">
          <div class="pm-plugin-card-ident">
            ${renderPluginIconHtml(p)}
            <div class="pm-plugin-card-title-col">
              <div class="pm-plugin-card-name-row">
                <span class="pm-plugin-card-name" title="${esc(displayName)}">${esc(displayName)}</span>
                <span class="pm-row-src-tag ${esc(srcMeta.cls)}">${esc(srcMeta.shortLabel || srcMeta.label)}</span>
              </div>
              <div class="pm-plugin-card-id mono" title="${esc(p.id)}">${esc(p.id)}</div>
            </div>
          </div>
          <div class="pm-plugin-card-switch" data-pm-switch-stop="1">
            <label class="pm-switch" title="${p.enabled ? '点击停用插件' : '点击启用插件'}">
              <input type="checkbox" data-pm-toggle="${esc(p.id)}" ${p.enabled ? 'checked' : ''} ${isToggling ? 'disabled' : ''} />
              <span class="pm-switch-track"></span>
            </label>
          </div>
        </div>

        <div class="pm-plugin-card-mid">
          <p class="pm-plugin-card-desc" title="${esc(p.description || '')}">${esc(p.description || '暂无插件简介')}</p>
          ${capsHtml ? `<div class="pm-plugin-card-caps">${capsHtml}</div>` : ''}
        </div>

        <div class="pm-plugin-card-foot">
          <span class="pm-card-status ${p.enabled ? 'is-on' : ''}">${p.enabled ? '● 已启用' : '○ 已停用'}</span>
          <div class="pm-plugin-card-actions" data-pm-switch-stop="1">
            <button type="button" class="pm-card-btn is-config" data-pm-card-config="${esc(p.id)}" title="打开插件配置抽屉">⚙ 配置</button>
            <button type="button" class="pm-card-btn is-doc" data-pm-card-readme="${esc(p.id)}" title="在浮窗中预览 README 文档">📖 文档</button>
          </div>
        </div>
      </article>
    `;
  }

  function renderPluginCardSectionHtml({ kind, title, subtitle, list }) {
    return `
      <section class="pm-wall-section" aria-label="${esc(title)}">
        <div class="pm-wall-section-head is-${esc(kind)}">
          <div class="pm-wall-section-title-row">
            <h2 class="pm-wall-section-title">${esc(title)}</h2>
            <span class="pm-pill mono">${list.length}</span>
          </div>
          <p class="pm-wall-section-sub">${esc(subtitle)}</p>
        </div>
        <div class="pm-card-grid">
          ${list.map((p) => renderSinglePluginCardHtml(p)).join('')}
        </div>
      </section>
    `;
  }

  function renderPluginCardWallHtml() {
    const filtered = getFilteredPlugins();
    const hasFilters = Boolean(
      searchQuery.trim() || statusFilter !== 'all' || activeCategory !== 'all' || sourceFilter !== 'all'
    );
    if (!filtered.length) {
      return `
        <div class="pm-wall-empty">
          ${emptyStateHtml({
            title: '未找到匹配的插件',
            desc: '请尝试清空搜索关键词或切换状态、分类与来源筛选条件',
            actionHtml: hasFilters
              ? `<button type="button" class="btn btn-tonal btn-sm" id="btnPmResetFilters">重置筛选条件</button>`
              : '',
          })}
        </div>
      `;
    }

    const panelList = filtered.filter((p) => resolvePluginUiCategory(p) === 'panel');
    const bgList = filtered.filter((p) => resolvePluginUiCategory(p) !== 'panel');

    const sections = [];
    if ((activeCategory === 'all' || activeCategory === 'panel') && panelList.length > 0) {
      sections.push(
        renderPluginCardSectionHtml({
          kind: 'panel',
          title: '🖥️ 可见面板插件',
          subtitle: '映射到左侧 Panel 侧边栏与首页卡片，可在「Panel 导航编排」自由拖拽分组',
          list: panelList,
        })
      );
    }
    if ((activeCategory === 'all' || activeCategory === 'background') && bgList.length > 0) {
      sections.push(
        renderPluginCardSectionHtml({
          kind: 'background',
          title: '⚙️ 后台能力插件',
          subtitle: '后台运行，为系统提供模型、密钥、安全、网关、备份及 AI / MCP 核心能力',
          list: bgList,
        })
      );
    }
    return sections.join('');
  }

  function bindCardWallEvents(scopeEl) {
    if (!scopeEl) return;
    scopeEl.querySelectorAll('[data-pm-switch-stop]').forEach((wrap) => {
      wrap.addEventListener('click', (e) => e.stopPropagation());
    });
    scopeEl.querySelectorAll('[data-pm-toggle]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        e.stopPropagation();
        const id = chk.getAttribute('data-pm-toggle');
        if (id) handleTogglePlugin(id, Boolean(chk.checked));
      });
    });
    scopeEl.querySelectorAll('[data-pm-card-config]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-pm-card-config');
        if (id) selectPlugin(id, '');
      });
    });
    scopeEl.querySelectorAll('[data-pm-card-readme]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-pm-card-readme');
        if (id) openReadmeFloatModal(id);
      });
    });
    scopeEl.querySelectorAll('[data-pm-select]').forEach((card) => {
      card.addEventListener('click', () => {
        const id = card.getAttribute('data-pm-select');
        if (id) selectPlugin(id, '');
      });
      card.addEventListener('keydown', (e) => {
        if (e.target !== card) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          const id = card.getAttribute('data-pm-select');
          if (id) selectPlugin(id, '');
        }
      });
    });
    scopeEl.querySelector('#btnPmResetFilters')?.addEventListener('click', () => {
      searchQuery = '';
      statusFilter = 'all';
      activeCategory = 'all';
      sourceFilter = 'all';
      render();
    });
  }

  function updatePluginCardWall() {
    const wallHost = hostEl.querySelector('#pmCardWallHost');
    if (!wallHost) return;
    wallHost.innerHTML = renderPluginCardWallHtml();
    bindCardWallEvents(wallHost);
  }

  function render() {
    if (destroyed) return;

    const totalCount = plugins.length;
    const enabledCount = plugins.filter((p) => p.enabled).length;
    const disabledCount = totalCount - enabledCount;
    const panelCount = plugins.filter((p) => resolvePluginUiCategory(p) === 'panel').length;
    const bgCount = totalCount - panelCount;
    const builtinCount = plugins.filter((p) => String(p.source || 'builtin').toLowerCase() === 'builtin').length;
    const extensionCount = plugins.filter((p) => String(p.source || '').toLowerCase() === 'extension').length;
    const customOnlyCount = plugins.filter((p) => String(p.source || '').toLowerCase() === 'custom').length;
    const customCount = extensionCount + customOnlyCount;
    const mcpToolsTotal = plugins.reduce((acc, p) => acc + (p.enabled && p.mcpEnabled ? Number(p.mcpSummary?.toolCount || 0) : 0), 0);

    const catCounts = { all: totalCount, panel: panelCount, background: bgCount };
    const srcCounts = { all: totalCount, builtin: builtinCount, extension: extensionCount, custom: customOnlyCount };

    hostEl.innerHTML = `
      <div class="pm-root">
        <div class="bento-card pm-topbar-card">
          <div class="pm-header">
            <div class="pm-header-left">
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <h1 class="pm-page-title">插件配置中心</h1>
                <div class="pm-subtabs" role="tablist">
                  <button type="button" class="pm-subtab ${activeSubtab === 'plugins' ? 'active' : ''}" data-pm-subtab="plugins">🧩 插件目录 (${totalCount})</button>
                  <button type="button" class="pm-subtab ${activeSubtab === 'panel-layout' ? 'active' : ''}" data-pm-subtab="panel-layout">🗂️ Panel 导航编排</button>
                </div>
              </div>
              <div class="pm-header-stats">
                <span class="pm-stat-chip">已启用 <strong>${enabledCount}/${totalCount}</strong></span>
                <span class="pm-stat-chip">可见面板 <strong>${panelCount}</strong> · 后台能力 <strong>${bgCount}</strong></span>
                <span class="pm-stat-chip">生效 MCP 工具 <strong>${mcpToolsTotal}</strong></span>
                <span class="pm-stat-chip">扩展与自定义 <strong>${customCount}</strong></span>
              </div>
            </div>
            <div class="pm-header-actions">
              <button type="button" class="btn btn-tonal btn-sm" id="btnPmRescan" ${rescanning || loading ? 'disabled' : ''} title="热扫描 extensions/ 目录，自动发现并挂载新放入的扩展插件">${rescanning ? '扫描中…' : '🔄 扫描扩展目录'}</button>
              <button type="button" class="btn btn-tonal btn-sm" id="btnPmHomeLayout">首页卡片布局</button>
              <button type="button" class="btn btn-ghost btn-sm" id="btnPluginsGoSystemSettings">系统设置</button>
              <button type="button" class="btn btn-ghost btn-sm" id="btnPmRefresh" ${loading ? 'disabled' : ''}>刷新</button>
              <button type="button" class="btn btn-primary btn-sm" id="btnPmAddCustom">+ 添加插件</button>
            </div>
          </div>
        </div>

        ${
          loading
            ? `<div style="display:flex;flex-direction:column;gap:12px;padding:8px 0;">
                 <div class="skeleton-row" style="width:100%;height:56px;border-radius:16px;"></div>
                 <div class="pm-card-grid">
                   <div class="skeleton-row" style="width:100%;height:158px;border-radius:18px;"></div>
                   <div class="skeleton-row" style="width:100%;height:158px;border-radius:18px;"></div>
                   <div class="skeleton-row" style="width:100%;height:158px;border-radius:18px;"></div>
                   <div class="skeleton-row" style="width:100%;height:158px;border-radius:18px;"></div>
                 </div>
               </div>`
            : loadError
              ? emptyStateHtml({
                  title: '插件中心加载失败',
                  desc: loadError,
                  actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnPmRetry">重试加载</button>`,
                })
              : activeSubtab === 'panel-layout'
                ? renderPanelLayoutSubtab()
                : `
                <div class="pm-catalog-shell">
                  <div class="pm-card-filter-bar" role="region" aria-label="插件筛选栏">
                    <div class="pm-filter-primary">
                      <div class="pm-search-wrap">
                        <span class="pm-search-ico" aria-hidden="true">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                        </span>
                        <input type="text" class="pm-search-input" id="pmSearchInput" placeholder="搜索插件名称、ID 或能力..." value="${esc(searchQuery)}" />
                      </div>
                      <div class="pm-status-seg" role="tablist" aria-label="启用状态筛选">
                        <button type="button" class="pm-status-btn ${statusFilter === 'all' ? 'active' : ''}" data-pm-status="all">全部 (${totalCount})</button>
                        <button type="button" class="pm-status-btn ${statusFilter === 'enabled' ? 'active' : ''}" data-pm-status="enabled">已启用 (${enabledCount})</button>
                        <button type="button" class="pm-status-btn ${statusFilter === 'disabled' ? 'active' : ''}" data-pm-status="disabled">已停用 (${disabledCount})</button>
                      </div>
                    </div>

                    <div class="pm-filter-secondary">
                      <div class="pm-cat-pills" role="tablist" aria-label="插件可见性分类">
                        ${UI_CATEGORY_FILTERS.map(
                          (c) => `
                          <button
                            type="button"
                            class="pm-cat-pill ${activeCategory === c.id ? 'active' : ''}"
                            data-pm-cat="${esc(c.id)}"
                            title="${esc(c.desc)}"
                          >
                            <span>${esc(c.label)}</span>
                            <span class="pm-cat-count">${catCounts[c.id] || 0}</span>
                          </button>
                        `
                        ).join('')}
                      </div>
                      <span class="pm-filter-divider" aria-hidden="true"></span>
                      <div class="pm-source-pills" role="tablist" aria-label="插件来源筛选">
                        ${SOURCE_FILTER_OPTIONS.map(
                          (s) => `
                          <button
                            type="button"
                            class="pm-source-pill ${sourceFilter === s.id ? 'active' : ''}"
                            data-pm-source="${esc(s.id)}"
                          >
                            <span>${esc(s.label)}</span>
                            <span class="pm-cat-count">${srcCounts[s.id] || 0}</span>
                          </button>
                        `
                        ).join('')}
                      </div>
                    </div>
                  </div>

                  <div class="pm-card-wall" id="pmCardWallHost">
                    ${renderPluginCardWallHtml()}
                  </div>
                </div>
              `
        }
      </div>
    `;

    bindMainEvents();
    if (!loading && !loadError && activeSubtab === 'panel-layout' && renamingGroupId) {
      const inp = hostEl.querySelector('#pmGroupRenameInput');
      if (inp) {
        inp.focus();
        inp.select();
      }
    }
    if (!loading && !loadError && activeSubtab === 'panel-layout' && createGroupOpen) {
      hostEl.querySelector('#pmNewGroupName')?.focus();
    }
  }

  function bindPanelLayoutEvents() {
    const clearDragVisuals = () => {
      hostEl
        .querySelectorAll('.is-dragging, .is-drag-over, .is-drop-before, .is-drop-after')
        .forEach((el) => el.classList.remove('is-dragging', 'is-drag-over', 'is-drop-before', 'is-drop-after'));
    };

    const getOrderedViewsInContainer = (layout, containerId) => {
      const enabledKeys = new Set(getEnabledPanelItems().map((x) => x.viewKey));
      const entries = [];
      for (const vk of enabledKeys) {
        const pl = layout.placements[vk];
        if (!pl) continue;
        const cid = pl.standalone || pl.groupId === STANDALONE_GROUP_ID ? STANDALONE_GROUP_ID : pl.groupId;
        if (cid === containerId) {
          entries.push({ viewKey: vk, order: pl.order ?? 100 });
        }
      }
      entries.sort((a, b) => a.order - b.order || a.viewKey.localeCompare(b.viewKey));
      return entries.map((e) => e.viewKey);
    };

    const moveItemToPosition = (viewKey, targetContainerId, anchorViewKey = '', position = 'after') => {
      const working = ensureWorkingPanelLayout();
      const targetOrder = getOrderedViewsInContainer(working, targetContainerId).filter((k) => k !== viewKey);

      if (anchorViewKey && anchorViewKey !== viewKey) {
        const anchorIdx = targetOrder.indexOf(anchorViewKey);
        if (anchorIdx >= 0) {
          const insertIdx = position === 'before' ? anchorIdx : anchorIdx + 1;
          targetOrder.splice(insertIdx, 0, viewKey);
        } else {
          targetOrder.push(viewKey);
        }
      } else {
        targetOrder.push(viewKey);
      }

      const prevPl = working.placements[viewKey] || { hidden: false };
      targetOrder.forEach((vk, idx) => {
        const existing = working.placements[vk] || (vk === viewKey ? prevPl : { hidden: false });
        working.placements[vk] = {
          groupId: targetContainerId,
          order: (idx + 1) * 10,
          hidden: Boolean(existing.hidden),
          standalone: targetContainerId === STANDALONE_GROUP_ID,
        };
      });

      const targetLabel =
        targetContainerId === STANDALONE_GROUP_ID
          ? '顶级独立入口'
          : working.groups.find((g) => g.id === targetContainerId)?.label || targetContainerId;
      persistPanelLayout(working, `已更新至「${targetLabel}」并同步侧边栏`);
    };

    const moveGroupToPosition = (sourceGroupId, targetGroupId, position = 'before') => {
      if (!sourceGroupId || !targetGroupId || sourceGroupId === targetGroupId) return;
      const working = ensureWorkingPanelLayout();
      const srcIdx = working.groups.findIndex((g) => g.id === sourceGroupId);
      if (srcIdx < 0) return;
      const [moved] = working.groups.splice(srcIdx, 1);
      const tgtIdx = working.groups.findIndex((g) => g.id === targetGroupId);
      if (tgtIdx < 0) {
        working.groups.push(moved);
      } else {
        const insertIdx = position === 'before' ? tgtIdx : tgtIdx + 1;
        working.groups.splice(insertIdx, 0, moved);
      }
      persistPanelLayout(working, '分组顺序已更新并同步侧边栏');
    };

    // Create group form
    hostEl.querySelector('#btnPmCreateGroup')?.addEventListener('click', () => {
      createGroupOpen = !createGroupOpen;
      if (createGroupOpen) quickLinkOpen = false;
      render();
    });
    hostEl.querySelector('#btnCancelCreateGroup')?.addEventListener('click', () => {
      createGroupOpen = false;
      createGroupName = '';
      render();
    });
    hostEl.querySelector('#pmNewGroupName')?.addEventListener('input', (e) => {
      createGroupName = e.target.value;
    });
    hostEl.querySelectorAll('[data-new-group-tone]').forEach((btn) => {
      btn.addEventListener('click', () => {
        createGroupTone = btn.getAttribute('data-new-group-tone') || 'blue';
        hostEl.querySelectorAll('[data-new-group-tone]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-new-group-tone') === createGroupTone)
        );
      });
    });
    hostEl.querySelector('#pmCreateGroupForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const label = String(createGroupName || hostEl.querySelector('#pmNewGroupName')?.value || '').trim();
      if (!label) {
        toast('请输入分组名称', 'warn');
        return;
      }
      const working = ensureWorkingPanelLayout();
      const slug = label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 20);
      let gid = `grp-${slug || 'custom'}-${Date.now().toString(36).slice(-4)}`;
      while (working.groups.some((g) => g.id === gid)) {
        gid = `${gid}x`;
      }
      working.groups.push({
        id: gid,
        label,
        tone: createGroupTone || 'blue',
        order: (working.groups.length + 1) * 10,
      });
      createGroupOpen = false;
      createGroupName = '';
      await persistPanelLayout(working, `已新建分组「${label}」，可拖拽插件移入`);
    });

    // Reset default groups
    hostEl.querySelector('#btnPmResetPanelLayout')?.addEventListener('click', async () => {
      const ok = await confirmAction({
        title: '恢复默认 Panel 导航分组？',
        message: '将恢复为「导航与图标 / 个人空间 / 网络与计算 / 网关与安全」和「日志中心」独立入口的默认排布，不影响已安装插件及其参数配置。',
        confirmLabel: '确认恢复',
        danger: true,
      });
      if (!ok || destroyed) return;
      panelLayoutSaving = true;
      render();
      try {
        const res = await apiDelete('/api/panel-layout');
        if (destroyed) return;
        panelLayout = res?.layout || getDefaultPanelLayout();
        renamingGroupId = '';
        await notifyBootstrapRefresh(res?.bootstrap || null);
        toast('已恢复默认 Panel 导航分组并同步左侧栏', 'ok');
      } catch (err) {
        toast(err?.message || '恢复默认分组失败', 'danger');
      } finally {
        panelLayoutSaving = false;
        if (!destroyed) render();
      }
    });

    // Quick add external link / embed panel
    hostEl.querySelector('#btnToggleQuickLinkForm')?.addEventListener('click', () => {
      quickLinkOpen = !quickLinkOpen;
      if (quickLinkOpen) createGroupOpen = false;
      render();
    });
    hostEl.querySelector('#btnCancelQuickLink')?.addEventListener('click', () => {
      quickLinkOpen = false;
      render();
    });
    hostEl.querySelector('#pmQuickLinkForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (quickLinkSaving) return;
      const name = String(hostEl.querySelector('#qlName')?.value || '').trim();
      const iconVal = String(hostEl.querySelector('#qlIcon')?.value || '').trim();
      const targetUrl = String(hostEl.querySelector('#qlUrl')?.value || '').trim();
      const targetGroupId = String(hostEl.querySelector('#qlGroup')?.value || '').trim() || STANDALONE_GROUP_ID;
      if (!name || !targetUrl) {
        toast('请填写面板名称和目标链接', 'warn');
        return;
      }
      const isStandalone = targetGroupId === STANDALONE_GROUP_ID;
      const matchedGrp = getCurrentLayoutGroups().find((g) => g.id === targetGroupId);
      const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
      const id = `panel-${slug || 'link'}-${Date.now().toString(36).slice(-4)}`;
      quickLinkSaving = true;
      render();
      try {
        await apiPost('/api/plugins/custom', {
          manifest: {
            id,
            name,
            shortName: name.slice(0, 12),
            version: '1.0.0',
            protocol: 'iframe-embed',
            category: isStandalone ? 'custom' : targetGroupId,
            tone: matchedGrp?.tone || 'blue',
            description: `嵌入外部链接：${targetUrl}`,
            iframe: {
              url: targetUrl,
              sandbox: 'allow-same-origin allow-scripts allow-forms allow-popups',
              height: '100%',
            },
            nav: {
              zone: isStandalone ? 'panel-bottom' : 'panel-group',
              group: isStandalone
                ? null
                : { id: targetGroupId, label: matchedGrp?.label || targetGroupId, order: matchedGrp?.order || 60 },
              items: [
                {
                  id,
                  view: id,
                  label: name,
                  shortLabel: name.slice(0, 12),
                  order: 85,
                  icon: iconVal
                    ? { type: 'emoji', value: iconVal, tone: matchedGrp?.tone || 'blue' }
                    : { type: 'builtin', value: 'link', tone: matchedGrp?.tone || 'blue' },
                },
              ],
            },
          },
        });
        quickLinkOpen = false;
        const working = ensureWorkingPanelLayout();
        working.placements[id] = {
          groupId: targetGroupId,
          order: 999,
          hidden: false,
          standalone: isStandalone,
        };
        await loadPlugins({ silent: true });
        await persistPanelLayout(working, `已将「${name}」添加到 Panel 导航`);
      } catch (err) {
        toast(err?.message || '添加 Panel 链接失败', 'danger');
      } finally {
        quickLinkSaving = false;
        if (!destroyed) render();
      }
    });

    // Inline group rename
    const commitGroupRename = async () => {
      if (!renamingGroupId) return;
      const gid = renamingGroupId;
      const nextLabel = String(renamingGroupDraft || '').trim();
      const nextTone = renamingGroupTone || 'blue';
      renamingGroupId = '';
      if (!nextLabel) {
        render();
        return;
      }
      const working = ensureWorkingPanelLayout();
      const grp = working.groups.find((g) => g.id === gid);
      if (!grp) {
        render();
        return;
      }
      if (grp.label === nextLabel && grp.tone === nextTone) {
        render();
        return;
      }
      grp.label = nextLabel;
      grp.tone = nextTone;
      await persistPanelLayout(working, `分组已重命名为「${nextLabel}」`);
    };

    hostEl.querySelectorAll('[data-group-rename]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const gid = btn.getAttribute('data-group-rename');
        const grp = getCurrentLayoutGroups().find((g) => g.id === gid);
        if (!grp) return;
        renamingGroupId = grp.id;
        renamingGroupDraft = grp.label;
        renamingGroupTone = grp.tone || 'blue';
        render();
      });
    });

    const renameInput = hostEl.querySelector('#pmGroupRenameInput');
    if (renameInput) {
      let renameCanceled = false;
      renameInput.addEventListener('input', (e) => {
        renamingGroupDraft = e.target.value;
      });
      renameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitGroupRename();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          renameCanceled = true;
          renamingGroupId = '';
          render();
        }
      });
      renameInput.addEventListener('blur', () => {
        if (!renameCanceled && renamingGroupId) {
          commitGroupRename();
        }
      });
      hostEl.querySelectorAll('[data-rename-group-tone]').forEach((sw) => {
        sw.addEventListener('mousedown', (e) => e.preventDefault());
        sw.addEventListener('click', () => {
          renamingGroupTone = sw.getAttribute('data-rename-group-tone') || 'blue';
          hostEl.querySelectorAll('[data-rename-group-tone]').forEach((b) =>
            b.classList.toggle('active', b.getAttribute('data-rename-group-tone') === renamingGroupTone)
          );
          const card = sw.closest('.pm-layout-group-card');
          const dot = card?.querySelector('.pm-tone-dot');
          if (dot) dot.className = `pm-tone-dot tone-${renamingGroupTone}`;
        });
      });
      hostEl.querySelector('#btnConfirmGroupRename')?.addEventListener('mousedown', (e) => e.preventDefault());
      hostEl.querySelector('#btnConfirmGroupRename')?.addEventListener('click', () => commitGroupRename());
      hostEl.querySelector('#btnCancelGroupRename')?.addEventListener('mousedown', (e) => e.preventDefault());
      hostEl.querySelector('#btnCancelGroupRename')?.addEventListener('click', () => {
        renameCanceled = true;
        renamingGroupId = '';
        render();
      });
    }

    // Group move up / down buttons
    const moveGroupStep = (gid, delta) => {
      const working = ensureWorkingPanelLayout();
      const idx = working.groups.findIndex((g) => g.id === gid);
      const swapIdx = idx + delta;
      if (idx < 0 || swapIdx < 0 || swapIdx >= working.groups.length) return;
      [working.groups[idx], working.groups[swapIdx]] = [working.groups[swapIdx], working.groups[idx]];
      persistPanelLayout(working, '分组顺序已更新');
    };
    hostEl.querySelectorAll('[data-group-move-up]').forEach((btn) => {
      btn.addEventListener('click', () => moveGroupStep(btn.getAttribute('data-group-move-up'), -1));
    });
    hostEl.querySelectorAll('[data-group-move-down]').forEach((btn) => {
      btn.addEventListener('click', () => moveGroupStep(btn.getAttribute('data-group-move-down'), 1));
    });

    // Group delete button (moves contained items cleanly to Standalone)
    hostEl.querySelectorAll('[data-group-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const gid = btn.getAttribute('data-group-delete');
        const working = ensureWorkingPanelLayout();
        const grp = working.groups.find((g) => g.id === gid);
        if (!grp) return;
        const memberViews = getOrderedViewsInContainer(working, gid);
        if (memberViews.length > 0) {
          const ok = await confirmAction({
            title: `删除分组「${grp.label}」？`,
            message: `该分组内的 ${memberViews.length} 个插件将自动移至「顶级独立入口」，不会停用或丢失任何插件。`,
            confirmLabel: '删除分组',
            danger: true,
          });
          if (!ok || destroyed) return;
        }
        working.groups = working.groups.filter((g) => g.id !== gid);
        for (const [vk, pl] of Object.entries(working.placements)) {
          if (pl && pl.groupId === gid) {
            working.placements[vk] = {
              ...pl,
              groupId: STANDALONE_GROUP_ID,
              standalone: true,
              order: 500 + (Number(pl.order) || 0),
            };
          }
        }
        if (renamingGroupId === gid) renamingGroupId = '';
        await persistPanelLayout(
          working,
          memberViews.length > 0
            ? `已删除分组「${grp.label}」，${memberViews.length} 个插件已移至顶级独立入口`
            : `已删除空分组「${grp.label}」`
        );
      });
    });

    // Item controls: dropdown group select, up/down, visibility toggle, config, appearance
    hostEl.querySelectorAll('[data-layout-group-view]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const vk = sel.getAttribute('data-layout-group-view');
        const targetContainer = sel.value || STANDALONE_GROUP_ID;
        if (vk) moveItemToPosition(vk, targetContainer);
      });
    });

    const moveItemStep = (viewKey, containerId, delta) => {
      const working = ensureWorkingPanelLayout();
      const ordered = getOrderedViewsInContainer(working, containerId);
      const idx = ordered.indexOf(viewKey);
      const swapIdx = idx + delta;
      if (idx < 0 || swapIdx < 0 || swapIdx >= ordered.length) return;
      [ordered[idx], ordered[swapIdx]] = [ordered[swapIdx], ordered[idx]];
      ordered.forEach((vk, i) => {
        working.placements[vk] = {
          ...(working.placements[vk] || {}),
          groupId: containerId,
          standalone: containerId === STANDALONE_GROUP_ID,
          order: (i + 1) * 10,
        };
      });
      persistPanelLayout(working);
    };

    hostEl.querySelectorAll('[data-layout-item-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        moveItemStep(btn.getAttribute('data-layout-item-up'), btn.getAttribute('data-layout-container'), -1);
      });
    });
    hostEl.querySelectorAll('[data-layout-item-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        moveItemStep(btn.getAttribute('data-layout-item-down'), btn.getAttribute('data-layout-container'), 1);
      });
    });

    hostEl.querySelectorAll('[data-layout-visible-view]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const vk = chk.getAttribute('data-layout-visible-view');
        if (!vk) return;
        const working = ensureWorkingPanelLayout();
        if (working.placements[vk]) {
          working.placements[vk].hidden = !chk.checked;
          persistPanelLayout(working, chk.checked ? '已在左侧导航栏显示' : '已在左侧导航栏隐藏');
        }
      });
    });

    hostEl.querySelectorAll('[data-pm-open-config]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-pm-open-config');
        if (pid) openPluginDetailDrawer(pid, 'config');
      });
    });

    hostEl.querySelectorAll('[data-pm-open-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-pm-open-nav');
        if (pid) openPluginDetailDrawer(pid, 'appearance');
      });
    });

    // HTML5 Drag & Drop — Plugin Item Rows (reorder within group, move across groups, move to/from standalone)
    hostEl.querySelectorAll('[data-drag-item-view]').forEach((row) => {
      row.addEventListener('dragstart', (e) => {
        if (e.target && e.target.closest('button, select, input, label, a')) {
          e.preventDefault();
          return;
        }
        e.stopPropagation();
        const viewKey = row.getAttribute('data-drag-item-view');
        const fromGroupId = row.getAttribute('data-drag-item-group') || STANDALONE_GROUP_ID;
        dragState = { kind: 'item', viewKey, fromGroupId };
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', `item:${viewKey}`);
        }
        requestAnimationFrame(() => row.classList.add('is-dragging'));
      });

      row.addEventListener('dragover', (e) => {
        if (!dragState || dragState.kind !== 'item') return;
        const targetView = row.getAttribute('data-drag-item-view');
        if (!targetView || targetView === dragState.viewKey) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const rect = row.getBoundingClientRect();
        const pos = e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
        clearDragVisuals();
        const draggingEl = hostEl.querySelector(`[data-drag-item-view="${CSS.escape(dragState.viewKey)}"]`);
        if (draggingEl) draggingEl.classList.add('is-dragging');
        row.classList.add(pos === 'before' ? 'is-drop-before' : 'is-drop-after');
        row.closest('.pm-layout-group-card')?.classList.add('is-drag-over');
      });

      row.addEventListener('drop', (e) => {
        if (!dragState || dragState.kind !== 'item') return;
        const targetView = row.getAttribute('data-drag-item-view');
        const targetGroup = row.getAttribute('data-drag-item-group') || STANDALONE_GROUP_ID;
        if (!targetView || targetView === dragState.viewKey) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = row.getBoundingClientRect();
        const pos = e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
        const draggedKey = dragState.viewKey;
        dragState = null;
        clearDragVisuals();
        moveItemToPosition(draggedKey, targetGroup, targetView, pos);
      });

      row.addEventListener('dragend', () => {
        dragState = null;
        clearDragVisuals();
      });
    });

    // HTML5 Drag & Drop — Group Cards (reorder groups AND accept dropped items into empty/any group or standalone)
    hostEl.querySelectorAll('.pm-layout-group-card[data-drop-group]').forEach((card) => {
      const cardGroupId = card.getAttribute('data-group-card-id') || '';
      const dropGroupId = card.getAttribute('data-drop-group') || STANDALONE_GROUP_ID;

      if (cardGroupId) {
        card.addEventListener('dragstart', (e) => {
          if (e.target && e.target.closest('[data-drag-item-view], button, input, select, label, a')) {
            return;
          }
          dragState = { kind: 'group', groupId: cardGroupId };
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', `group:${cardGroupId}`);
          }
          requestAnimationFrame(() => card.classList.add('is-dragging'));
        });

        card.addEventListener('dragend', () => {
          dragState = null;
          clearDragVisuals();
        });
      }

      card.addEventListener('dragover', (e) => {
        if (!dragState) return;
        if (dragState.kind === 'group') {
          if (!cardGroupId || cardGroupId === dragState.groupId) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          const rect = card.getBoundingClientRect();
          const pos = e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
          clearDragVisuals();
          const draggingCard = hostEl.querySelector(`[data-group-card-id="${CSS.escape(dragState.groupId)}"]`);
          if (draggingCard) draggingCard.classList.add('is-dragging');
          card.classList.add(pos === 'before' ? 'is-drop-before' : 'is-drop-after');
          return;
        }
        if (dragState.kind === 'item') {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          if (!e.target?.closest?.('[data-drag-item-view]')) {
            clearDragVisuals();
            const draggingEl = hostEl.querySelector(`[data-drag-item-view="${CSS.escape(dragState.viewKey)}"]`);
            if (draggingEl) draggingEl.classList.add('is-dragging');
            card.classList.add('is-drag-over');
          }
        }
      });

      card.addEventListener('drop', (e) => {
        if (!dragState) return;
        if (dragState.kind === 'group') {
          if (!cardGroupId || cardGroupId === dragState.groupId) return;
          e.preventDefault();
          const rect = card.getBoundingClientRect();
          const pos = e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
          const srcGid = dragState.groupId;
          dragState = null;
          clearDragVisuals();
          moveGroupToPosition(srcGid, cardGroupId, pos);
          return;
        }
        if (dragState.kind === 'item') {
          e.preventDefault();
          const draggedKey = dragState.viewKey;
          dragState = null;
          clearDragVisuals();
          moveItemToPosition(draggedKey, dropGroupId);
        }
      });
    });
  }

  function bindMainEvents() {
    hostEl.querySelectorAll('[data-pm-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-pm-subtab');
        if (next && next !== activeSubtab) {
          activeSubtab = next;
          renamingGroupId = '';
          render();
          if (activeSubtab === 'plugins') {
            tryOpenPendingInitialPlugin();
          } else if (activeSubtab === 'panel-layout') {
            loadPanelLayout().then(() => {
              if (!destroyed && activeSubtab === 'panel-layout') render();
            });
          }
        }
      });
    });

    hostEl.querySelector('#btnPmRescan')?.addEventListener('click', () => handleRescanExtensions());
    hostEl.querySelector('#btnPmRefresh')?.addEventListener('click', () => loadPlugins({ refreshSelectedDetail: true }));
    hostEl.querySelector('#btnPmRetry')?.addEventListener('click', () => loadPlugins());
    hostEl.querySelector('#btnPmAddCustom')?.addEventListener('click', () => openCustomPluginModal(null));
    hostEl.querySelector('#btnPmHomeLayout')?.addEventListener('click', () => openHomeEditorFromCenter());
    hostEl.querySelector('#btnOpenHomeLayoutFromLayout')?.addEventListener('click', () => openHomeEditorFromCenter());
    hostEl.querySelector('#btnPluginsGoSystemSettings')?.addEventListener('click', () => {
      if (typeof ctx?.openSettings === 'function') {
        ctx.openSettings();
      } else {
        window.dispatchEvent(new CustomEvent('homenet:open-settings'));
      }
    });

    hostEl.querySelectorAll('[data-pm-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-pm-status') || 'all';
        if (next === statusFilter) return;
        statusFilter = next;
        hostEl.querySelectorAll('[data-pm-status]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-pm-status') === statusFilter)
        );
        updatePluginCardWall();
      });
    });

    hostEl.querySelectorAll('[data-pm-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCategory = btn.getAttribute('data-pm-cat') || 'all';
        hostEl.querySelectorAll('[data-pm-cat]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-pm-cat') === activeCategory)
        );
        updatePluginCardWall();
      });
    });

    hostEl.querySelectorAll('[data-pm-source]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-pm-source') || 'all';
        if (next === sourceFilter) return;
        sourceFilter = next;
        hostEl.querySelectorAll('[data-pm-source]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-pm-source') === sourceFilter)
        );
        updatePluginCardWall();
      });
    });

    const searchInput = hostEl.querySelector('#pmSearchInput');
    searchInput?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      updatePluginCardWall();
    });

    bindCardWallEvents(hostEl.querySelector('#pmCardWallHost'));

    if (activeSubtab === 'panel-layout') {
      bindPanelLayoutEvents();
    }
  }

  const onExternalOpenPlugin = (e) => {
    if (destroyed) return;
    const pid = String(e?.detail?.pluginId || e?.detail?.plugin || '').trim().toLowerCase();
    const tab = normalizeInspectorTabKey(e?.detail?.tab || 'config') || 'config';
    if (!pid) return;
    const match = plugins.find((p) => String(p.id || '').toLowerCase() === pid);
    if (match) {
      openPluginDetailDrawer(match.id, tab);
    } else {
      pendingInitialPluginId = pid;
      pendingInitialTab = tab;
      if (!loading) loadPlugins({ silent: true });
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('kuro:open-plugin-config', onExternalOpenPlugin);
  }

  loadPlugins();

  return () => {
    destroyed = true;
    teardownCustomPanel();
    destroyConfigDrawerImmediate();
    closeReadmeFloatModal();
    if (typeof window !== 'undefined') {
      window.removeEventListener('kuro:open-plugin-config', onExternalOpenPlugin);
    }
  };
}
