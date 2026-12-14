/**
 * Kuro Hub — Unified Multi-Tab Log Management Center (统一日志管理中心)
 * Apple iOS Liquid Glass Bento Layout ·
 * 4-Tab Overview KPI Strip · Built-in Reverse-Proxy Error Stream ·
 * Module Task Executions · MCP/Vault Tool Calls · Operation Audits ·
 * Independent Exact-Host Chip · 2-Step Clear Preview Drawer · Zero-IME-Break Search
 */

import { auditTableHtml, bindAuditDetails } from '../audit-format.js';
import { pageInfo, pagerHtml, bindPager } from '../pagination.js';
import { apiGet, apiPost } from '../api.js';
import {
  esc,
  fmtDate,
  fmtRelative,
  badgeHtml,
  copyText,
  emptyStateHtml,
  openDrawer,
  confirmAction,
  skeletonHtml,
  toast,
} from '../components.js';
import { staggerReveal } from '../effects.js';
import { launchStewardInvestigation, STEWARD_SPARKLE_SVG } from '../steward-handoff.js';

const LOGS_CENTER_CSS_ID = 'kuro-logs-center-css';
const LOGS_CENTER_CSS_HREF = '/styles/logs-center.css';

function ensureLogsCenterCss() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(LOGS_CENTER_CSS_ID)) return;
  const link = document.createElement('link');
  link.id = LOGS_CENTER_CSS_ID;
  link.rel = 'stylesheet';
  link.href = LOGS_CENTER_CSS_HREF;
  document.head.appendChild(link);
}

const CATEGORY_META = {
  attack: { label: '攻击拦截', tone: 'danger' },
  proxy_error: { label: '反代异常', tone: 'warn' },
  vps_offline: { label: '节点掉线', tone: 'danger' },
  sub_limit: { label: '订阅风控', tone: 'warn' },
  auth_fail: { label: '登录失败', tone: 'warn' },
  cert: { label: '证书告警', tone: 'indigo' },
  system: { label: '系统告警', tone: 'neutral' },
  infra_limit: { label: '节点与订阅风控', tone: 'indigo' },
  auth_system: { label: '登录失败与系统告警', tone: 'teal' },
};

const SOURCE_LABELS = {
  gateway: '服务反代',
  waf: 'WAF',
  openlucky: 'OpenLucky',
  auth: 'Auth',
  vps: 'VPS',
  sub: 'Sub',
  mesh: 'Mesh',
  scheduler: 'Scheduler',
};

const SEVERITY_LABELS = {
  all: '全部级别',
  danger: '严重',
  warn: '告警',
  info: '提示',
};

const TASK_MODULE_META = {
  all: { label: '全部模块', tone: 'neutral' },
  schedule: { label: '定时任务', tone: 'indigo' },
  cli_updater: { label: 'CLI 升级', tone: 'teal' },
  proactive: { label: '主动管家', tone: 'info' },
  backup: { label: '备份快照', tone: 'ok' },
  system: { label: '系统运维', tone: 'neutral' },
};

const TASK_STATUS_META = {
  all: { label: '全部状态', tone: 'neutral' },
  ok: { label: '成功', tone: 'ok' },
  error: { label: '失败', tone: 'danger' },
  running: { label: '运行中', tone: 'info' },
};

const TOOL_SOURCE_META = {
  all: { label: '全部来源', tone: 'neutral' },
  mcp: { label: 'MCP 工具', tone: 'indigo' },
  vault: { label: '密钥库', tone: 'teal' },
};

const TOOL_STATUS_META = {
  all: { label: '全部结果', tone: 'neutral' },
  ok: { label: '成功', tone: 'ok' },
  denied: { label: '拒绝/取消', tone: 'warn' },
  error: { label: '报错', tone: 'danger' },
  pending: { label: '待录入', tone: 'info' },
};

const TAB_META = {
  events: {
    label: '安全与反代报错',
    placeholder: '搜索域名、路径、来源 IP、状态码、服务反代或详情摘要…',
    pagerLabel: '安全与反代报错分页',
  },
  tasks: {
    label: '模块任务执行',
    placeholder: '搜索定时任务、CLI 升级、主动管家、备份快照或错误信息…',
    pagerLabel: '模块任务分页',
  },
  tools: {
    label: '工具与密钥调用',
    placeholder: '搜索 MCP 工具名、密钥名、角色、令牌名称或调用参数…',
    pagerLabel: '工具与密钥调用分页',
  },
  audits: {
    label: '门户操作审计',
    placeholder: '搜索审计操作、模块、操作人或目标详情…',
    pagerLabel: '操作审计分页',
  },
};

function normalizeInitialTab(rawTab, hasHost) {
  const t = String(rawTab || '').trim().toLowerCase();
  if (t === 'security' || t === 'events') return 'events';
  if (t === 'tasks') return 'tasks';
  if (t === 'tools') return 'tools';
  if (t === 'audits') return hasHost && !rawTab ? 'events' : 'audits';
  return 'events';
}

function statusToneForCode(code) {
  const n = Number(code || 0);
  if (n === 403 || n === 429) return 'danger';
  if (n >= 500) return 'danger';
  if (n >= 400) return 'warn';
  return 'neutral';
}

function severityBadge(sev, statusCode) {
  const code = Number(statusCode || 0);
  if (code > 0) {
    return badgeHtml(`HTTP ${code}`, statusToneForCode(code));
  }
  if (sev === 'danger') return badgeHtml('严重', 'danger');
  if (sev === 'warn') return badgeHtml('告警', 'warn');
  return badgeHtml('提示', 'info');
}

function taskStatusBadgeHtml(item) {
  if (item.status === 'running') {
    return `<span class="badge badge-info logs-running-pill"><span class="logs-running-dot"></span><span>运行中</span></span>`;
  }
  if (item.status === 'error') {
    return badgeHtml('失败', 'danger');
  }
  if (item.meta?.skippedBusy || item.meta?.rawStatus === 'skipped_busy') {
    return badgeHtml('忙碌跳过', 'warn');
  }
  if (item.level === 'warn') {
    return badgeHtml('告警', 'warn');
  }
  return badgeHtml('成功', 'ok');
}

function toolStatusBadgeHtml(item) {
  if (item.status === 'error') return badgeHtml('报错', 'danger');
  if (item.status === 'denied') return badgeHtml('拒绝', 'warn');
  if (item.status === 'pending') return badgeHtml('待录入', 'info');
  return badgeHtml('成功', 'ok');
}

const LOG_SVG_SHIELD =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
const LOG_SVG_STAR =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
const LOG_SVG_CLOCK =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0;" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';

function retentionBadgeHtml(item, retentionDays) {
  if (item.retentionTier === 'permanent') {
    return `<span class="logs-ret-pill perm" title="攻击/WAF 事件受留存铁律保护，永不自动清理">${LOG_SVG_SHIELD}<span>永久</span></span>`;
  }
  if (item.pinned) {
    return `<span class="logs-ret-pill pinned" title="已手动标星，清理过期日志时永久保留">${LOG_SVG_STAR}<span>标星永久</span></span>`;
  }
  return `<span class="logs-ret-pill std" title="超过 ${esc(retentionDays)} 天后自动滚动清理">${LOG_SVG_CLOCK}<span>${esc(retentionDays)}天</span></span>`;
}

function formatDuration(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 60_000) {
    const mins = Math.floor(n / 60_000);
    const secs = ((n % 60_000) / 1000).toFixed(0);
    return `${mins}m ${secs}s`;
  }
  if (n >= 1000) return `${(n / 1000).toFixed(2)}s`;
  return `${n >= 10 ? Math.round(n) : n.toFixed(1)}ms`;
}

function windowLabel(hours) {
  if (hours === 1) return '近 1 小时';
  if (hours === 24) return '近 24 小时';
  if (hours === 168) return '近 7 天';
  return '全部时间';
}

export async function renderView(containerEl, ctx = {}) {
  ensureLogsCenterCss();

  // Read routeParams from unified router (with fallback to legacy sessionStorage key)
  const routeParams = ctx?.consumeRouteParams?.() || null;
  let storedHost = '';
  try {
    storedHost = sessionStorage.getItem('homenet.logHost') || '';
    sessionStorage.removeItem('homenet.logHost');
  } catch {
    // ignore storage restrictions
  }

  let exactHost = String(routeParams?.host || storedHost || '').trim();
  const initialTab = normalizeInitialTab(routeParams?.tab, Boolean(exactHost));

  const parsedRouteHours =
    routeParams?.hours !== undefined && routeParams?.hours !== null && routeParams?.hours !== ''
      ? Number(routeParams.hours)
      : NaN;
  const initialHours = [0, 1, 24, 168].includes(parsedRouteHours) ? parsedRouteHours : 24;

  const validTaskModules = new Set(Object.keys(TASK_MODULE_META));
  const validTaskStatuses = new Set(Object.keys(TASK_STATUS_META));
  const validToolSources = new Set(Object.keys(TOOL_SOURCE_META));
  const validToolStatuses = new Set(['all', 'ok', 'denied', 'error']);
  const validEventSources = new Set(['all', ...Object.keys(SOURCE_LABELS)]);
  const validEventCategories = new Set(['all', ...Object.keys(CATEGORY_META)]);

  const routeModule = String(routeParams?.module || '').trim().toLowerCase();
  const routeSource = String(routeParams?.source || '').trim().toLowerCase();
  const routeStatus = String(routeParams?.status || '').trim().toLowerCase();
  const routeCategory = String(routeParams?.category || '').trim().toLowerCase();

  let destroyed = false;
  let searchDebounce = null;
  let isComposing = false;
  let fetchSeq = 0;
  let overviewSeq = 0;
  let page = 1;
  let pageSize = 20;
  let lastFilter = '';

  const filterState = {
    tab: initialTab, // 'events' | 'tasks' | 'tools' | 'audits'
    hours: initialHours,
    search: String(routeParams?.search || '').trim(),
    // Events tab filters
    category: validEventCategories.has(routeCategory) ? routeCategory : 'all',
    eventSource: initialTab === 'events' && validEventSources.has(routeSource) ? routeSource : 'all',
    retention: 'all', // 'all' | 'permanent' | 'standard'
    severity: 'all', // 'all' | 'danger' | 'warn' | 'info'
    statusCode: String(routeParams?.statusCode || '').trim(),
    // Tasks tab filters
    taskModule: validTaskModules.has(routeModule) ? routeModule : 'all',
    taskStatus: initialTab === 'tasks' && validTaskStatuses.has(routeStatus) ? routeStatus : 'all',
    // Tools tab filters
    toolSource: initialTab === 'tools' && validToolSources.has(routeSource) ? routeSource : 'all',
    toolStatus: initialTab === 'tools' && validToolStatuses.has(routeStatus) ? routeStatus : 'all',
  };

  let overviewData = {
    hours: initialHours,
    security: { total: 0, errorCount: 0, attackCount: 0, proxyErrorCount: 0, gatewayErrorCount: 0, permanentCount: 0 },
    tasks: { total: 0, errorCount: 0, runningCount: 0, byModule: {} },
    tools: { total: 0, errorCount: 0, deniedCount: 0, mcpCount: 0, vaultCount: 0 },
    audits: { total: 0, errorCount: 0 },
  };

  let latestData = {
    hours: initialHours,
    retentionDays: 7,
    summary: {
      total: 0,
      filteredTotal: 0,
      attackCount: 0,
      proxyErrorCount: 0,
      authFailCount: 0,
      infraLimitCount: 0,
      permanentCount: 0,
      permanentAttackTotal: 0,
      topHosts: [],
      statusCodes: [],
    },
    items: [],
    audits: [],
  };

  // Mount persistent shell ONCE so search input & IME composition NEVER break across tab switches
  containerEl.innerHTML = `
    <div class="logs-page">
      <!-- 1. Hero Header & Retention Policy Bar -->
      <section class="bento-card logs-hero reveal-item">
        <div class="logs-hero-top">
          <div class="logs-hero-title-wrap">
            <div class="section-title" style="font-size:19px;">统一日志管理中心</div>
            <div class="logs-policy-strip" id="logsPolicyStrip">
              <span class="logs-policy-dot"></span>
              <span id="logsPolicyText">普通安全日志滚动保留 7 天 · 攻击与暴破事件永久存档 · 已永久归档 0 条</span>
            </div>
          </div>
          <div class="logs-hero-actions">
            <button type="button" class="btn btn-tonal btn-sm" id="btnLogsClear" title="按当前筛选清理普通异常，保留攻击及标星记录">手动清理</button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnLogsPrune" title="清理超过保留天数的普通日志（攻击事件与标星日志永不删除）">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
              立即清理过期
            </button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnLogsExport">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              导出当前页 JSON
            </button>
            <button type="button" class="btn btn-primary btn-sm" id="btnLogsRefresh">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
              刷新
            </button>
          </div>
        </div>
      </section>

      <!-- 2. Four Overview KPI Bento Cards Across All 4 Tabs -->
      <section class="bento-grid-4 logs-kpi-grid" id="logsOverviewGrid">
        <button type="button" class="bento-card bento-kpi logs-kpi-card logs-overview-card tone-card-danger reveal-item" data-overview-tab="events">
          <div class="logs-kpi-head-row">
            <span class="icon-tile tone-danger" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            </span>
            <span class="logs-kpi-err-chip is-clean mono" id="ovErrSecurity">正常</span>
          </div>
          <div>
            <div class="muted" style="font-size:12px;">安全与反代报错</div>
            <div class="kpi-value mono tabular" id="ovValSecurity" style="margin-top:4px;">0</div>
          </div>
          <div class="bento-kpi-foot">
            <span class="muted" id="ovSubSecurity">攻击 0 · 反代异常 0</span>
          </div>
        </button>

        <button type="button" class="bento-card bento-kpi logs-kpi-card logs-overview-card tone-card-indigo reveal-item" data-overview-tab="tasks">
          <div class="logs-kpi-head-row">
            <span class="icon-tile tone-indigo" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
            </span>
            <span class="logs-kpi-err-chip is-clean mono" id="ovErrTasks">正常</span>
          </div>
          <div>
            <div class="muted" style="font-size:12px;">模块任务执行</div>
            <div class="kpi-value mono tabular" id="ovValTasks" style="margin-top:4px;">0</div>
          </div>
          <div class="bento-kpi-foot">
            <span class="muted" id="ovSubTasks">定时任务 · CLI 升级 · 主动管家</span>
          </div>
        </button>

        <button type="button" class="bento-card bento-kpi logs-kpi-card logs-overview-card tone-card-teal reveal-item" data-overview-tab="tools">
          <div class="logs-kpi-head-row">
            <span class="icon-tile tone-teal" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            </span>
            <span class="logs-kpi-err-chip is-clean mono" id="ovErrTools">正常</span>
          </div>
          <div>
            <div class="muted" style="font-size:12px;">工具与密钥调用</div>
            <div class="kpi-value mono tabular" id="ovValTools" style="margin-top:4px;">0</div>
          </div>
          <div class="bento-kpi-foot">
            <span class="muted" id="ovSubTools">MCP 0 · 密钥库 0</span>
          </div>
        </button>

        <button type="button" class="bento-card bento-kpi logs-kpi-card logs-overview-card tone-card-accent reveal-item" data-overview-tab="audits">
          <div class="logs-kpi-head-row">
            <span class="icon-tile tone-accent" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            </span>
            <span class="logs-kpi-err-chip is-clean mono" id="ovErrAudits">正常</span>
          </div>
          <div>
            <div class="muted" style="font-size:12px;">门户操作审计</div>
            <div class="kpi-value mono tabular" id="ovValAudits" style="margin-top:4px;">0</div>
          </div>
          <div class="bento-kpi-foot">
            <span class="muted" id="ovSubAudits">管理配置与安全操作记录</span>
          </div>
        </button>
      </section>

      <!-- 3. Persistent 4-Tab Bar + Tab-Aware Filters + IME-Safe Search + Stream + Pagination -->
      <section class="bento-card band-flush reveal-item" style="overflow:visible;">
        <div class="logs-filter-bar">
          <!-- Row 1: 4-Tab Switcher & Shared Time Window -->
          <div class="logs-filter-row">
            <div class="ios-segmented logs-tab-bar" id="logsModeSeg" role="tablist" aria-label="日志中心视图切换">
              <button type="button" role="tab" class="ios-seg-btn ${initialTab === 'events' ? 'active' : ''}" aria-selected="${initialTab === 'events'}" data-tab="events">
                <span>安全与反代报错</span><span class="logs-tab-count mono" id="tabCntEvents">0</span>
              </button>
              <button type="button" role="tab" class="ios-seg-btn ${initialTab === 'tasks' ? 'active' : ''}" aria-selected="${initialTab === 'tasks'}" data-tab="tasks">
                <span>模块任务执行</span><span class="logs-tab-count mono" id="tabCntTasks">0</span>
              </button>
              <button type="button" role="tab" class="ios-seg-btn ${initialTab === 'tools' ? 'active' : ''}" aria-selected="${initialTab === 'tools'}" data-tab="tools">
                <span>工具与密钥调用</span><span class="logs-tab-count mono" id="tabCntTools">0</span>
              </button>
              <button type="button" role="tab" class="ios-seg-btn ${initialTab === 'audits' ? 'active' : ''}" aria-selected="${initialTab === 'audits'}" data-tab="audits">
                <span>门户操作审计</span><span class="logs-tab-count mono" id="tabCntAudits">0</span>
              </button>
            </div>

            <div class="ios-segmented" id="logsTimeSeg" role="tablist" aria-label="时间范围" style="margin-left:auto;">
              <button type="button" class="ios-seg-btn" data-hours="1">近 1 小时</button>
              <button type="button" class="ios-seg-btn" data-hours="24">近 24 小时</button>
              <button type="button" class="ios-seg-btn" data-hours="168">近 7 天</button>
              <button type="button" class="ios-seg-btn" data-hours="0">全部</button>
            </div>
          </div>

          <!-- Row 2A: Events-Only Subfilters -->
          <div class="logs-subfilter-row" id="logsEventsOnlyControls">
            <div class="logs-subfilter-group">
              <div class="filter-pills" id="logsCatPills">
                <button type="button" class="pill active" data-cat="all">全部分类</button>
                <button type="button" class="pill" data-cat="attack">攻击拦截</button>
                <button type="button" class="pill" data-cat="proxy_error">反代异常</button>
                <button type="button" class="pill" data-cat="infra_limit">节点与订阅风控</button>
                <button type="button" class="pill" data-cat="auth_system">登录与系统告警</button>
              </div>
              <select class="logs-sev-select" id="logsEventSourceSelect" aria-label="事件来源筛选">
                <option value="all">全部来源</option>
                <option value="gateway">服务反代 (Gateway)</option>
                <option value="openlucky">OpenLucky</option>
                <option value="waf">WAF</option>
                <option value="auth">Auth</option>
                <option value="vps">VPS</option>
                <option value="sub">Sub</option>
                <option value="mesh">Mesh</option>
                <option value="scheduler">Scheduler</option>
              </select>
            </div>

            <div class="logs-subfilter-group">
              <div class="filter-pills" id="logsRetPills">
                <button type="button" class="pill active" data-ret="all">全部留存</button>
                <button type="button" class="pill" data-ret="permanent">${LOG_SVG_SHIELD}<span>仅永久攻击</span></button>
                <button type="button" class="pill" data-ret="standard" id="pillRetStd">${LOG_SVG_CLOCK}<span>7天滚动</span></button>
              </div>

              <div class="logs-level-control" id="logsLevelControl">
                <select hidden id="logsSevSelect" aria-hidden="true">
                  <option value="all">全部级别</option>
                  <option value="danger">严重</option>
                  <option value="warn">告警</option>
                  <option value="info">提示</option>
                </select>
                <button type="button" class="logs-level-trigger" id="logsLevelTrigger" aria-label="告警级别" aria-haspopup="listbox" aria-expanded="false">
                  <span>全部级别</span>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>
                </button>
                <div class="logs-level-options" id="logsLevelOptions" role="listbox" aria-label="告警级别选项" hidden>
                  ${[
                    ['all', '全部级别'],
                    ['danger', '严重'],
                    ['warn', '告警'],
                    ['info', '提示'],
                  ]
                    .map(
                      ([v, label]) =>
                        `<button type="button" role="option" aria-selected="${v === 'all'}" data-level="${v}"><span class="level-dot level-${v}"></span><span>${label}</span><span class="level-check">✓</span></button>`
                    )
                    .join('')}
                </div>
              </div>
            </div>
          </div>

          <!-- Row 2B: Tasks-Only Subfilters -->
          <div class="logs-subfilter-row" id="logsTasksOnlyControls" style="display:none;">
            <div class="logs-subfilter-group">
              <span class="logs-subfilter-label">模块</span>
              <div class="filter-pills" id="logsTaskModPills">
                <button type="button" class="pill active" data-task-mod="all">全部模块</button>
                <button type="button" class="pill" data-task-mod="schedule">定时任务</button>
                <button type="button" class="pill" data-task-mod="cli_updater">CLI 升级</button>
                <button type="button" class="pill" data-task-mod="proactive">主动管家</button>
                <button type="button" class="pill" data-task-mod="backup">备份快照</button>
                <button type="button" class="pill" data-task-mod="system">系统运维</button>
              </div>
            </div>

            <div class="logs-subfilter-group">
              <span class="logs-subfilter-label">状态</span>
              <div class="filter-pills" id="logsTaskStatusPills">
                <button type="button" class="pill active" data-task-status="all">全部</button>
                <button type="button" class="pill" data-task-status="ok">成功</button>
                <button type="button" class="pill" data-task-status="error">失败</button>
                <button type="button" class="pill" data-task-status="running">运行中</button>
              </div>
            </div>
          </div>

          <!-- Row 2C: Tools-Only Subfilters -->
          <div class="logs-subfilter-row" id="logsToolsOnlyControls" style="display:none;">
            <div class="logs-subfilter-group">
              <span class="logs-subfilter-label">来源</span>
              <div class="filter-pills" id="logsToolSourcePills">
                <button type="button" class="pill active" data-tool-source="all">全部来源</button>
                <button type="button" class="pill" data-tool-source="mcp">MCP 工具</button>
                <button type="button" class="pill" data-tool-source="vault">密钥库</button>
              </div>
            </div>

            <div class="logs-subfilter-group">
              <span class="logs-subfilter-label">结果</span>
              <div class="filter-pills" id="logsToolStatusPills">
                <button type="button" class="pill active" data-tool-status="all">全部</button>
                <button type="button" class="pill" data-tool-status="ok">成功</button>
                <button type="button" class="pill" data-tool-status="denied">拒绝/取消</button>
                <button type="button" class="pill" data-tool-status="error">报错</button>
              </div>
            </div>
          </div>

          <!-- Row 3: Persistent IME-Safe Search Box -->
          <div class="logs-filter-row logs-search-row">
            <div class="search-box logs-search-box">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input
                id="logsSearchInput"
                type="text"
                placeholder="${esc(TAB_META[initialTab]?.placeholder || TAB_META.events.placeholder)}"
                value="${esc(filterState.search)}"
                autocomplete="off"
                spellcheck="false"
              />
              <button type="button" class="logs-search-clear" id="btnLogsSearchClear" title="清空搜索" style="display:none;">×</button>
            </div>
            <div class="logs-result-meta mono muted" id="logsResultMeta">加载中…</div>
          </div>
        </div>

        <!-- Independent Dismissible Active Filter Chips Bar -->
        <div id="logsActiveChipsRow" class="logs-chips-row" style="display:none;"></div>

        <div id="logsStreamHost" style="padding:16px;">${skeletonHtml(5)}</div>
        <div id="logsPagerHost"></div>
      </section>
    </div>
  `;

  const searchInput = containerEl.querySelector('#logsSearchInput');
  const searchClearBtn = containerEl.querySelector('#btnLogsSearchClear');
  const eventSourceSelect = containerEl.querySelector('#logsEventSourceSelect');
  const levelAbort = new AbortController();
  const levelTrigger = containerEl.querySelector('#logsLevelTrigger');
  const levelOptions = containerEl.querySelector('#logsLevelOptions');

  if (eventSourceSelect) {
    eventSourceSelect.value = filterState.eventSource;
  }

  const closeLevel = () => {
    if (!levelOptions || !levelTrigger) return;
    levelOptions.hidden = true;
    levelTrigger.setAttribute('aria-expanded', 'false');
  };

  const syncLevel = () => {
    if (!levelTrigger || !levelOptions) return;
    const span = levelTrigger.querySelector('span');
    if (span) span.textContent = SEVERITY_LABELS[filterState.severity] || SEVERITY_LABELS.all;
    levelOptions.querySelectorAll('[data-level]').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.level === filterState.severity));
    });
  };

  function renderActiveFilterChips() {
    const chipsRow = containerEl.querySelector('#logsActiveChipsRow');
    if (!chipsRow) return;

    const chips = [];
    if (filterState.tab === 'events') {
      if (exactHost) {
        chips.push(`
          <span class="logs-chip-item is-host">
            <span>精确主机：</span>
            <span class="mono">${esc(exactHost)}</span>
            <span style="opacity:0.72;font-size:11px;font-weight:500;">(含全部入口)</span>
            <button type="button" class="logs-chip-x" id="btnClearExactHost" aria-label="移除精确主机筛选" title="移除精确主机筛选">×</button>
          </span>
        `);
      }
      if (filterState.category !== 'all') {
        const catMeta = CATEGORY_META[filterState.category] || { label: filterState.category };
        chips.push(`
          <span class="logs-chip-item">
            <span>分类：${esc(catMeta.label)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="category" aria-label="清除分类筛选">×</button>
          </span>
        `);
      }
      if (filterState.eventSource !== 'all') {
        chips.push(`
          <span class="logs-chip-item">
            <span>来源：${esc(SOURCE_LABELS[filterState.eventSource] || filterState.eventSource)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="eventSource" aria-label="清除来源筛选">×</button>
          </span>
        `);
      }
      if (filterState.retention !== 'all') {
        const retLabel =
          filterState.retention === 'permanent' ? '仅永久攻击存档' : `${latestData.retentionDays || 7}天滚动`;
        chips.push(`
          <span class="logs-chip-item">
            <span>留存：${esc(retLabel)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="retention" aria-label="清除留存筛选">×</button>
          </span>
        `);
      }
      if (filterState.statusCode) {
        chips.push(`
          <span class="logs-chip-item">
            <span class="mono">状态码：HTTP ${esc(filterState.statusCode)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="statusCode" aria-label="清除状态码筛选">×</button>
          </span>
        `);
      }
      if (filterState.severity !== 'all') {
        chips.push(`
          <span class="logs-chip-item">
            <span>级别：${esc(SEVERITY_LABELS[filterState.severity] || filterState.severity)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="severity" aria-label="清除级别筛选">×</button>
          </span>
        `);
      }
    } else if (filterState.tab === 'tasks') {
      if (filterState.taskModule !== 'all') {
        chips.push(`
          <span class="logs-chip-item">
            <span>模块：${esc(TASK_MODULE_META[filterState.taskModule]?.label || filterState.taskModule)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="taskModule" aria-label="清除模块筛选">×</button>
          </span>
        `);
      }
      if (filterState.taskStatus !== 'all') {
        chips.push(`
          <span class="logs-chip-item">
            <span>状态：${esc(TASK_STATUS_META[filterState.taskStatus]?.label || filterState.taskStatus)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="taskStatus" aria-label="清除状态筛选">×</button>
          </span>
        `);
      }
    } else if (filterState.tab === 'tools') {
      if (filterState.toolSource !== 'all') {
        chips.push(`
          <span class="logs-chip-item">
            <span>来源：${esc(TOOL_SOURCE_META[filterState.toolSource]?.label || filterState.toolSource)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="toolSource" aria-label="清除来源筛选">×</button>
          </span>
        `);
      }
      if (filterState.toolStatus !== 'all') {
        chips.push(`
          <span class="logs-chip-item">
            <span>结果：${esc(TOOL_STATUS_META[filterState.toolStatus]?.label || filterState.toolStatus)}</span>
            <button type="button" class="logs-chip-x" data-clear-chip="toolStatus" aria-label="清除结果筛选">×</button>
          </span>
        `);
      }
    }

    if (!chips.length) {
      chipsRow.style.display = 'none';
      chipsRow.innerHTML = '';
      return;
    }

    chipsRow.style.display = 'flex';
    chipsRow.innerHTML = `
      <span class="muted" style="font-size:11.5px;font-weight:600;">已启用筛选：</span>
      ${chips.join('')}
      <button type="button" class="btn btn-ghost btn-sm" id="btnLogsClearFilters" style="margin-left:auto;height:26px;padding:0 10px;font-size:11.5px;color:var(--accent-text);">
        重置全部筛选
      </button>
    `;

    chipsRow.querySelector('#btnClearExactHost')?.addEventListener('click', () => {
      exactHost = '';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    });

    chipsRow.querySelectorAll('[data-clear-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.getAttribute('data-clear-chip');
        if (kind === 'category') filterState.category = 'all';
        else if (kind === 'eventSource') {
          filterState.eventSource = 'all';
          if (eventSourceSelect) eventSourceSelect.value = 'all';
        } else if (kind === 'retention') filterState.retention = 'all';
        else if (kind === 'statusCode') filterState.statusCode = '';
        else if (kind === 'severity') {
          filterState.severity = 'all';
          const sevEl = containerEl.querySelector('#logsSevSelect');
          if (sevEl) sevEl.value = 'all';
          syncLevel();
        } else if (kind === 'taskModule') filterState.taskModule = 'all';
        else if (kind === 'taskStatus') filterState.taskStatus = 'all';
        else if (kind === 'toolSource') filterState.toolSource = 'all';
        else if (kind === 'toolStatus') filterState.toolStatus = 'all';
        page = 1;
        syncFilterVisuals();
        fetchActiveTab(false);
      });
    });

    chipsRow.querySelector('#btnLogsClearFilters')?.addEventListener('click', () => {
      if (filterState.tab === 'events') {
        exactHost = '';
        filterState.category = 'all';
        filterState.eventSource = 'all';
        filterState.retention = 'all';
        filterState.severity = 'all';
        filterState.statusCode = '';
        if (eventSourceSelect) eventSourceSelect.value = 'all';
        const sevEl = containerEl.querySelector('#logsSevSelect');
        if (sevEl) sevEl.value = 'all';
        syncLevel();
      } else if (filterState.tab === 'tasks') {
        filterState.taskModule = 'all';
        filterState.taskStatus = 'all';
      } else if (filterState.tab === 'tools') {
        filterState.toolSource = 'all';
        filterState.toolStatus = 'all';
      }
      filterState.search = '';
      if (searchInput) searchInput.value = '';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    });
  }

  function syncFilterVisuals() {
    const tab = filterState.tab;
    const isEvents = tab === 'events';
    const isTasks = tab === 'tasks';
    const isTools = tab === 'tools';

    const eventsControls = containerEl.querySelector('#logsEventsOnlyControls');
    const tasksControls = containerEl.querySelector('#logsTasksOnlyControls');
    const toolsControls = containerEl.querySelector('#logsToolsOnlyControls');
    const clearBtn = containerEl.querySelector('#btnLogsClear');

    if (eventsControls) eventsControls.style.display = isEvents ? 'flex' : 'none';
    if (tasksControls) tasksControls.style.display = isTasks ? 'flex' : 'none';
    if (toolsControls) toolsControls.style.display = isTools ? 'flex' : 'none';
    if (clearBtn) clearBtn.style.display = isEvents ? '' : 'none';

    if (!isEvents) closeLevel();

    if (searchInput) {
      const meta = TAB_META[tab] || TAB_META.events;
      searchInput.placeholder = meta.placeholder;
      searchInput.title = meta.placeholder;
    }

    containerEl.querySelectorAll('[data-overview-tab]').forEach((card) => {
      card.classList.toggle('active', card.getAttribute('data-overview-tab') === tab);
    });

    containerEl.querySelectorAll('#logsModeSeg [data-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    containerEl.querySelectorAll('#logsTimeSeg [data-hours]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.getAttribute('data-hours')) === filterState.hours);
    });

    containerEl.querySelectorAll('#logsCatPills .pill').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-cat') === filterState.category);
    });

    containerEl.querySelectorAll('#logsRetPills .pill').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-ret') === filterState.retention);
    });

    containerEl.querySelectorAll('#logsTaskModPills .pill').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-task-mod') === filterState.taskModule);
    });

    containerEl.querySelectorAll('#logsTaskStatusPills .pill').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-task-status') === filterState.taskStatus);
    });

    containerEl.querySelectorAll('#logsToolSourcePills .pill').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-tool-source') === filterState.toolSource);
    });

    containerEl.querySelectorAll('#logsToolStatusPills .pill').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-tool-status') === filterState.toolStatus);
    });

    if (eventSourceSelect && eventSourceSelect.value !== filterState.eventSource) {
      eventSourceSelect.value = filterState.eventSource;
    }

    if (searchClearBtn) {
      searchClearBtn.style.display = filterState.search ? '' : 'none';
    }

    renderActiveFilterChips();
  }

  function renderOverviewStrip(ov) {
    if (!ov) return;
    const setText = (sel, txt) => {
      const el = containerEl.querySelector(sel);
      if (el) el.textContent = String(txt);
    };
    const setErrChip = (sel, count, label, tone = 'err') => {
      const el = containerEl.querySelector(sel);
      if (!el) return;
      el.classList.remove('has-err', 'is-warn', 'is-clean');
      if (count > 0) {
        el.classList.add(tone === 'warn' ? 'is-warn' : 'has-err');
        el.textContent = `${label} ${count}`;
      } else {
        el.classList.add('is-clean');
        el.textContent = '平稳';
      }
    };

    const sec = ov.security || {};
    const tasks = ov.tasks || {};
    const tools = ov.tools || {};
    const audits = ov.audits || {};

    setText('#ovValSecurity', sec.total ?? 0);
    setText('#ovValTasks', tasks.total ?? 0);
    setText('#ovValTools', tools.total ?? 0);
    setText('#ovValAudits', audits.total ?? 0);

    setText('#tabCntEvents', sec.total ?? 0);
    setText('#tabCntTasks', tasks.total ?? 0);
    setText('#tabCntTools', tools.total ?? 0);
    setText('#tabCntAudits', audits.total ?? 0);

    setErrChip('#ovErrSecurity', sec.errorCount || 0, '告警', 'err');
    setErrChip('#ovErrTasks', tasks.errorCount || 0, '失败', 'err');
    setErrChip('#ovErrTools', tools.errorCount || 0, '拦截/错', 'warn');
    setErrChip('#ovErrAudits', audits.errorCount || 0, '失败', 'err');

    const gwNote = sec.gatewayErrorCount ? ` · 网关 ${sec.gatewayErrorCount}` : '';
    setText('#ovSubSecurity', `攻击 ${sec.attackCount || 0} · 反代 ${sec.proxyErrorCount || 0}${gwNote}`);
    setText(
      '#ovSubTasks',
      tasks.runningCount > 0
        ? `运行中 ${tasks.runningCount} · 定时 ${tasks.byModule?.schedule || 0} · 升级 ${tasks.byModule?.cli_updater || 0}`
        : `定时 ${tasks.byModule?.schedule || 0} · CLI ${tasks.byModule?.cli_updater || 0} · 管家 ${tasks.byModule?.proactive || 0}`
    );
    setText(
      '#ovSubTools',
      `MCP ${tools.mcpCount || 0} · 密钥库 ${tools.vaultCount || 0}${tools.deniedCount ? ` · 拒绝 ${tools.deniedCount}` : ''}`
    );
    setText('#ovSubAudits', `窗口：${windowLabel(filterState.hours)} · 异常 ${audits.errorCount || 0}`);

    const days = Number(latestData.retentionDays || 7);
    const permCount = Number(latestData.summary?.permanentCount ?? sec.permanentCount ?? 0);
    setText(
      '#logsPolicyText',
      `普通安全日志滚动保留 ${days} 天 · 攻击与暴破事件永久存档 · 已永久归档 ${permCount} 条`
    );
  }

  function openEventDetailDrawer(item) {
    if (!item) return;
    const catMeta = CATEGORY_META[item.category] || { label: item.category, tone: 'neutral' };
    const isPerm = item.retentionTier === 'permanent';
    const retentionText = isPerm
      ? '攻击/WAF 永久存档（自动清理永不删除）'
      : item.pinned
        ? '已由管理员标星永久保留（自动清理跳过）'
        : `普通异常日志（${latestData.retentionDays || 7} 天滚动自动清理）`;

    openDrawer({
      title: item.title || '安全事件详情',
      subtitle: `${catMeta.label} · ${SOURCE_LABELS[item.source] || item.source} · ${fmtDate(item.createdAt)}`,
      width: 560,
      contentHtml: `
        <div class="logs-drawer-content">
          <div class="logs-drawer-badges">
            ${badgeHtml(catMeta.label, catMeta.tone)}
            ${severityBadge(item.severity, item.statusCode)}
            ${retentionBadgeHtml(item, latestData.retentionDays || 7)}
          </div>

          <div class="logs-drawer-box">
            <div class="logs-drawer-label">事件摘要与诊断详情</div>
            <div class="logs-drawer-detail">${esc(item.detail || item.title || '—')}</div>
          </div>

          <div class="logs-drawer-kv">
            <div class="logs-kv-item">
              <span class="logs-kv-k">发生时间</span>
              <span class="logs-kv-v mono">${esc(fmtDate(item.createdAt))} (${esc(fmtRelative(item.createdAt))})</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">目标主机 / 对象</span>
              <span class="logs-kv-v mono" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
                <span>${esc(item.host || '—')}</span>
                ${
                  item.host && item.host !== '—'
                    ? `<button type="button" class="btn btn-ghost btn-sm" id="drawerFilterThisHost" style="height:22px;padding:0 8px;font-size:11px;color:var(--accent-text);">按此主机筛选</button>`
                    : ''
                }
              </span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">请求方法与路径</span>
              <span class="logs-kv-v mono" style="word-break:break-all;">${esc(item.method ? `${item.method} ${item.path || '/'}` : item.path || '—')}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">监听通道</span>
              <span class="logs-kv-v mono">${esc(item.listener || 'default')}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">来源 IP</span>
              <span class="logs-kv-v mono">${esc(item.clientIp || '—')}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">处理耗时</span>
              <span class="logs-kv-v mono">${esc(formatDuration(item.durationMs))}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">事件来源</span>
              <span class="logs-kv-v mono">${esc(SOURCE_LABELS[item.source] || item.source)}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">留存策略</span>
              <span class="logs-kv-v">${esc(retentionText)}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">事件 ID</span>
              <span class="logs-kv-v mono muted">${esc(item.id)}</span>
            </div>
          </div>

          <div class="logs-drawer-actions">
            <button type="button" class="btn btn-primary" id="drawerEventAskStewardBtn">
              ${STEWARD_SPARKLE_SVG}<span>交由管家排查</span>
            </button>
            ${
              !isPerm
                ? `
              <button type="button" class="btn btn-tonal" id="drawerPinToggleBtn">
                ${item.pinned ? '取消标星永久保留' : `${LOG_SVG_STAR}<span>标星永久保留</span>`}
              </button>
            `
                : `
              <span class="muted" style="font-size:12px;display:inline-flex;align-items:center;gap:5px;">${LOG_SVG_SHIELD}<span>该事件属于永久安全取证档案，无需手动标星</span></span>
            `
            }
            <button type="button" class="btn btn-tonal" id="drawerCopyJsonBtn">复制结构化 JSON</button>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#drawerEventAskStewardBtn')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          if (!btn || btn.disabled) return;
          const origHtml = btn.innerHTML;
          btn.disabled = true;
          btn.innerHTML = `${STEWARD_SPARKLE_SVG}<span>发起中…</span>`;
          try {
            const reqLine = item.method ? `${item.method} ${item.path || '/'}` : item.path || '';
            const res = await launchStewardInvestigation({
              sourcePlugin: 'logs',
              title: `${catMeta.label} · ${item.host || item.title || '安全异常'}`,
              summary: item.title || catMeta.label,
              target: item.host || reqLine || SOURCE_LABELS[item.source] || item.source || '—',
              errorText: item.detail || item.title || '',
              logExcerpt: JSON.stringify(item, null, 2),
              metadata: {
                分类: catMeta.label,
                来源: SOURCE_LABELS[item.source] || item.source || '—',
                状态码或级别: item.statusCode
                  ? `HTTP ${item.statusCode}`
                  : SEVERITY_LABELS[item.severity] || item.severity || '—',
                目标主机: item.host || '—',
                请求路径: reqLine || '—',
                来源IP: item.clientIp || '—',
                监听通道: item.listener || 'default',
                处理耗时: formatDuration(item.durationMs),
                发生时间: fmtDate(item.createdAt),
              },
              ctx,
            });
            if (res?.ok) close?.();
          } finally {
            if (document.body.contains(btn)) {
              btn.disabled = false;
              btn.innerHTML = origHtml;
            }
          }
        });
        bodyEl.querySelector('#drawerCopyJsonBtn')?.addEventListener('click', () => {
          copyText(JSON.stringify(item, null, 2), '已复制事件脱敏 JSON');
        });
        bodyEl.querySelector('#drawerFilterThisHost')?.addEventListener('click', () => {
          exactHost = String(item.host || '').trim();
          filterState.tab = 'events';
          page = 1;
          close();
          syncFilterVisuals();
          fetchActiveTab(false);
        });
        bodyEl.querySelector('#drawerPinToggleBtn')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            const nextPinned = !item.pinned;
            const res = await apiPost(`/api/logs/${encodeURIComponent(item.id)}/pin`, { pinned: nextPinned });
            toast(nextPinned ? '已标星为永久保留，过期清理将跳过该条' : '已取消标星，恢复按保留天数滚动清理', 'ok');
            close();
            await fetchActiveTab(false);
            fetchOverview().catch(() => {});
            ctx.refreshOverview?.().catch(() => {});
            if (res?.event) openEventDetailDrawer(res.event);
          } catch (err) {
            toast(err?.message || '切换标星失败', 'danger');
            btn.disabled = false;
          }
        });
      },
    });
  }

  function openNormalizedDetailDrawer(item) {
    if (!item) return;
    const isTask = item.tab === 'tasks';
    const modMeta = isTask
      ? TASK_MODULE_META[item.module] || { label: item.moduleLabel || item.module, tone: 'neutral' }
      : TOOL_SOURCE_META[item.source] || { label: item.moduleLabel || item.source, tone: 'neutral' };
    const statusBadge = isTask ? taskStatusBadgeHtml(item) : toolStatusBadgeHtml(item);
    const levelBadge =
      item.level === 'error'
        ? badgeHtml('ERROR', 'danger')
        : item.level === 'warn'
          ? badgeHtml('WARN', 'warn')
          : badgeHtml('INFO', 'neutral');

    const prettyJson = JSON.stringify(item, null, 2);
    const extraError = item.meta?.error ? String(item.meta.error) : '';
    const extraRisk = item.meta?.riskLevel ? String(item.meta.riskLevel) : '';
    const extraScope = item.meta?.scopeRequired ? String(item.meta.scopeRequired) : '';
    const isFailedNorm = item.status === 'error' || item.status === 'denied' || item.level === 'error';

    openDrawer({
      title: item.title || '日志记录详情',
      subtitle: `${modMeta.label} · ${fmtDate(item.timestamp)}`,
      width: 600,
      contentHtml: `
        <div class="logs-drawer-content">
          <div class="logs-drawer-badges">
            ${badgeHtml(modMeta.label, modMeta.tone)}
            ${statusBadge}
            ${levelBadge}
            ${extraScope ? badgeHtml(`scope: ${extraScope}`, 'neutral') : ''}
            ${extraRisk ? badgeHtml(`风险: ${extraRisk}`, extraRisk === 'high' || extraRisk === 'critical' ? 'danger' : extraRisk === 'medium' ? 'warn' : 'neutral') : ''}
          </div>

          <div class="logs-drawer-box">
            <div class="logs-drawer-label">执行输出与诊断详情（已自动脱敏）</div>
            <pre class="logs-drawer-code">${esc(item.detail || item.summary || '—')}</pre>
          </div>

          ${
            extraError && !String(item.detail || '').includes(extraError)
              ? `
            <div class="logs-drawer-box" style="border-color:var(--danger-border);background:var(--danger-dim);">
              <div class="logs-drawer-label" style="color:var(--danger-text);">错误信息</div>
              <pre class="logs-drawer-code">${esc(extraError)}</pre>
            </div>
          `
              : ''
          }

          <div class="logs-drawer-kv">
            <div class="logs-kv-item">
              <span class="logs-kv-k">发生时间</span>
              <span class="logs-kv-v mono">${esc(fmtDate(item.timestamp))} (${esc(fmtRelative(item.timestamp))})</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">${isTask ? '所属模块' : '调用来源'}</span>
              <span class="logs-kv-v mono">${esc(item.moduleLabel || item.module)} (${esc(item.source)})</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">${isTask ? '目标对象' : '工具 / 密钥目标'}</span>
              <span class="logs-kv-v mono" style="word-break:break-all;">${esc(item.target || '—')}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">${isTask ? '触发 / 执行者' : '调用者 / 角色'}</span>
              <span class="logs-kv-v mono">${esc(item.actor || '—')}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">执行耗时</span>
              <span class="logs-kv-v mono">${esc(formatDuration(item.durationMs))}</span>
            </div>
            <div class="logs-kv-item">
              <span class="logs-kv-k">记录 ID</span>
              <span class="logs-kv-v mono muted">${esc(item.id)}</span>
            </div>
          </div>

          <details class="logs-drawer-json-details">
            <summary>完整结构化 JSON 元数据</summary>
            <div class="logs-drawer-json-body">
              <pre class="logs-drawer-code">${esc(prettyJson)}</pre>
            </div>
          </details>

          <div class="logs-drawer-actions">
            ${
              isFailedNorm
                ? `<button type="button" class="btn btn-primary" id="drawerNormAskStewardBtn">${STEWARD_SPARKLE_SVG}<span>交由管家排查</span></button>`
                : ''
            }
            <button type="button" class="btn btn-tonal" id="drawerCopyDetailBtn">复制详情文本</button>
            <button type="button" class="btn ${isFailedNorm ? 'btn-tonal' : 'btn-primary'}" id="drawerCopyNormJsonBtn">一键复制 JSON</button>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#drawerNormAskStewardBtn')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          if (!btn || btn.disabled) return;
          const origHtml = btn.innerHTML;
          btn.disabled = true;
          btn.innerHTML = `${STEWARD_SPARKLE_SVG}<span>发起中…</span>`;
          try {
            const res = await launchStewardInvestigation({
              sourcePlugin: isTask ? 'logs' : item.source || 'logs',
              title: `${modMeta.label}异常 · ${item.title || item.target || '执行失败'}`,
              summary: item.summary || item.title || `${modMeta.label}执行异常`,
              target: item.target || item.title || '—',
              errorText: extraError || item.summary || item.detail || '',
              logExcerpt: item.detail || prettyJson,
              metadata: {
                分类: isTask ? '模块任务执行' : '工具与密钥调用',
                所属模块: `${modMeta.label} (${item.source || item.module || 'logs'})`,
                执行状态: String(item.status || item.level || 'error'),
                触发或执行者: item.actor || '—',
                执行耗时: formatDuration(item.durationMs),
                发生时间: fmtDate(item.timestamp),
                记录ID: item.id || '—',
              },
              ctx,
            });
            if (res?.ok) close?.();
          } finally {
            if (document.body.contains(btn)) {
              btn.disabled = false;
              btn.innerHTML = origHtml;
            }
          }
        });
        bodyEl.querySelector('#drawerCopyDetailBtn')?.addEventListener('click', () => {
          copyText(item.detail || item.summary || item.title || '', '已复制脱敏详情文本');
        });
        bodyEl.querySelector('#drawerCopyNormJsonBtn')?.addEventListener('click', () => {
          copyText(prettyJson, '已复制结构化脱敏 JSON');
        });
      },
    });
  }

  function renderEventsStream(data) {
    const host = containerEl.querySelector('#logsStreamHost');
    const metaEl = containerEl.querySelector('#logsResultMeta');
    const days = Number(data.retentionDays || 7);

    const stdPill = containerEl.querySelector('#pillRetStd');
    if (stdPill) stdPill.innerHTML = `${LOG_SVG_CLOCK}<span>${esc(days)}天滚动</span>`;

    const policyText = containerEl.querySelector('#logsPolicyText');
    if (policyText) {
      policyText.textContent = `普通安全日志滚动保留 ${days} 天 · 攻击与暴破事件永久存档 · 已永久归档 ${data.summary?.permanentCount || 0} 条`;
    }

    const items = Array.isArray(data.items) ? data.items : [];
    if (metaEl) {
      const totalMatched = Number(data.pagination?.total ?? data.summary?.filteredTotal ?? items.length);
      metaEl.textContent = `安全与反代事件 · 命中 ${totalMatched} 条（当前页 ${items.length} 条）`;
    }

    if (!items.length) {
      host.innerHTML = emptyStateHtml({
        title: exactHost ? `主机 ${exactHost} 暂无匹配的异常或攻击记录` : '当前筛选条件下暂无安全或反代报错记录',
        desc: '系统运行平稳，或尝试切换时间范围至「近 7 天」/「全部」查看历史记录。',
      });
      return;
    }

    host.innerHTML = `
      <div class="logs-stream-list" role="list">
        <div class="logs-stream-head">
          <span>时间</span>
          <span>分类与留存</span>
          <span>状态 / 来源</span>
          <span>目标与路径</span>
          <span>来源 IP · 耗时</span>
          <span>事件摘要</span>
          <span style="text-align:right;">操作</span>
        </div>
        ${items
          .map((item) => {
            const catMeta = CATEGORY_META[item.category] || { label: item.category, tone: 'neutral' };
            const isPerm = item.retentionTier === 'permanent';
            return `
            <div class="logs-row ${isPerm ? 'is-permanent' : ''} ${item.pinned ? 'is-pinned' : ''}" data-log-id="${esc(item.id)}" role="listitem" tabindex="0">
              <div class="logs-col-time" title="${esc(fmtDate(item.createdAt))}">
                <div class="mono logs-time-rel">${esc(fmtRelative(item.createdAt))}</div>
                <div class="mono muted logs-time-abs">${esc(fmtDate(item.createdAt).slice(5))}</div>
              </div>

              <div class="logs-col-cat">
                ${badgeHtml(catMeta.label, catMeta.tone)}
                ${retentionBadgeHtml(item, days)}
              </div>

              <div class="logs-col-sev">
                ${severityBadge(item.severity, item.statusCode)}
                <span class="mono muted" style="font-size:10.5px;">${esc(SOURCE_LABELS[item.source] || item.source)}</span>
              </div>

              <div class="logs-col-target">
                <div class="mono logs-target-host truncate" title="${esc(item.host || '—')}">${esc(item.host || '—')}</div>
                <div class="mono muted logs-target-path truncate" title="${esc(item.method ? `${item.method} ${item.path || '/'}` : item.path || '')}">
                  ${item.method ? `<span class="logs-method-tag">${esc(item.method)}</span>` : ''}${esc(item.path || '—')}
                </div>
              </div>

              <div class="logs-col-ip">
                <div class="mono logs-ip-val truncate">${esc(item.clientIp || '—')}</div>
                <div class="mono muted logs-dur-val">${esc(formatDuration(item.durationMs))}</div>
              </div>

              <div class="logs-col-summary">
                <div class="logs-summary-title truncate" title="${esc(item.title)}">${esc(item.title)}</div>
                <div class="logs-summary-detail truncate" title="${esc(item.detail)}">${esc(item.detail || '—')}</div>
              </div>

              <div class="logs-col-actions">
                ${
                  !isPerm
                    ? `
                  <button
                    type="button"
                    class="logs-pin-btn ${item.pinned ? 'active' : ''}"
                    data-pin-id="${esc(item.id)}"
                    data-pin-next="${item.pinned ? '0' : '1'}"
                    title="${item.pinned ? '取消标星永久保留' : '标星永久保留（免疫自动清理）'}"
                    aria-label="${item.pinned ? '取消标星' : '标星永久保留'}"
                  >
                    ${item.pinned ? '★' : '☆'}
                  </button>
                `
                    : `
                  <span class="logs-perm-lock" title="攻击事件永久存档">${LOG_SVG_SHIELD}</span>
                `
                }
              </div>
            </div>
          `;
          })
          .join('')}
      </div>
    `;

    const itemById = new Map(items.map((it) => [it.id, it]));
    host.querySelectorAll('.logs-row[data-log-id]').forEach((row) => {
      const openRow = () => openEventDetailDrawer(itemById.get(row.getAttribute('data-log-id')));
      row.addEventListener('click', (e) => {
        if (e.target?.closest?.('[data-pin-id]')) return;
        openRow();
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openRow();
        }
      });
    });

    host.querySelectorAll('[data-pin-id]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-pin-id');
        const nextPinned = btn.getAttribute('data-pin-next') === '1';
        btn.disabled = true;
        try {
          await apiPost(`/api/logs/${encodeURIComponent(id)}/pin`, { pinned: nextPinned });
          toast(nextPinned ? '已标星永久保留' : '已取消标星', 'ok');
          await fetchActiveTab(false);
          fetchOverview().catch(() => {});
          ctx.refreshOverview?.().catch(() => {});
        } catch (err) {
          toast(err?.message || '操作失败', 'danger');
          btn.disabled = false;
        }
      });
    });
  }

  function renderTasksStream(data) {
    const host = containerEl.querySelector('#logsStreamHost');
    const metaEl = containerEl.querySelector('#logsResultMeta');
    const items = Array.isArray(data.items) ? data.items : [];
    const totalMatched = Number(data.pagination?.total ?? data.summary?.filteredTotal ?? items.length);

    if (metaEl) {
      metaEl.textContent = `模块任务执行 · 命中 ${totalMatched} 条（当前页 ${items.length} 条）`;
    }

    if (!items.length) {
      host.innerHTML = emptyStateHtml({
        title: '暂无匹配的模块任务执行日志',
        desc: '放宽模块、状态或时间范围筛选后，可查看定时任务、CLI 升级、主动管家与备份快照的执行记录。',
      });
      return;
    }

    host.innerHTML = `
      <div class="logs-unified-list is-tasks" role="list">
        <div class="logs-unified-head">
          <span>时间</span>
          <span>模块</span>
          <span>状态</span>
          <span>任务标题与目标</span>
          <span>触发 / 执行者</span>
          <span>耗时</span>
          <span>执行摘要</span>
        </div>
        ${items
          .map((item) => {
            const modMeta = TASK_MODULE_META[item.module] || { label: item.moduleLabel || item.module, tone: 'neutral' };
            const rowCls = item.status === 'error' ? 'is-error' : item.status === 'running' ? 'is-running' : '';
            return `
            <div class="logs-unified-row ${rowCls}" data-norm-id="${esc(item.id)}" role="listitem" tabindex="0">
              <div class="logs-u-col logs-u-col-time" title="${esc(fmtDate(item.timestamp))}">
                <div class="mono logs-time-rel">${esc(fmtRelative(item.timestamp))}</div>
                <div class="mono muted logs-time-abs">${esc(fmtDate(item.timestamp).slice(5))}</div>
              </div>

              <div class="logs-u-col logs-u-col-badge is-inline">
                ${badgeHtml(modMeta.label, modMeta.tone)}
              </div>

              <div class="logs-u-col logs-u-col-status is-inline">
                ${taskStatusBadgeHtml(item)}
              </div>

              <div class="logs-u-col logs-u-col-main">
                <div class="logs-u-title truncate" title="${esc(item.title)}">${esc(item.title || '—')}</div>
                <div class="mono logs-u-sub truncate" title="${esc(item.target)}">${esc(item.target || '—')}</div>
              </div>

              <div class="logs-u-col logs-u-col-actor">
                <div class="mono logs-u-actor truncate" title="${esc(item.actor)}">${esc(item.actor || '—')}</div>
              </div>

              <div class="logs-u-col logs-u-col-dur">
                <div class="mono logs-u-dur">${esc(formatDuration(item.durationMs))}</div>
              </div>

              <div class="logs-u-col logs-u-col-summary" style="display:flex;align-items:center;gap:8px;min-width:0;">
                <div class="logs-summary-detail truncate" style="flex:1;min-width:0;" title="${esc(item.summary)}">${esc(item.summary || '—')}</div>
                ${
                  item.status === 'error'
                    ? `<button type="button" class="btn btn-primary btn-sm" style="flex-shrink:0;" data-task-log-ask-steward="${esc(item.id)}">${STEWARD_SPARKLE_SVG}<span>交由管家排查</span></button>`
                    : ''
                }
              </div>
            </div>
          `;
          })
          .join('')}
      </div>
    `;

    bindNormalizedRowClicks(host, items);
  }

  function renderToolsStream(data) {
    const host = containerEl.querySelector('#logsStreamHost');
    const metaEl = containerEl.querySelector('#logsResultMeta');
    const items = Array.isArray(data.items) ? data.items : [];
    const totalMatched = Number(data.pagination?.total ?? data.summary?.filteredTotal ?? items.length);

    if (metaEl) {
      metaEl.textContent = `工具与密钥调用 · 命中 ${totalMatched} 条（当前页 ${items.length} 条）`;
    }

    if (!items.length) {
      host.innerHTML = emptyStateHtml({
        title: '暂无匹配的工具或密钥调用记录',
        desc: '当 Agent 通过 MCP 调用工具或访问密钥库（租约、代理注入、明文查看、采集请求）时，将统一汇聚于此。',
      });
      return;
    }

    host.innerHTML = `
      <div class="logs-unified-list is-tools" role="list">
        <div class="logs-unified-head">
          <span>时间</span>
          <span>来源</span>
          <span>调用者 / 角色</span>
          <span>工具 / 密钥目标</span>
          <span>结果</span>
          <span>耗时</span>
          <span>调用摘要</span>
        </div>
        ${items
          .map((item) => {
            const srcMeta = TOOL_SOURCE_META[item.source] || { label: item.moduleLabel || item.source, tone: 'neutral' };
            const rowCls = item.status === 'error' ? 'is-error' : item.status === 'denied' ? 'is-denied' : '';
            return `
            <div class="logs-unified-row ${rowCls}" data-norm-id="${esc(item.id)}" role="listitem" tabindex="0">
              <div class="logs-u-col logs-u-col-time" title="${esc(fmtDate(item.timestamp))}">
                <div class="mono logs-time-rel">${esc(fmtRelative(item.timestamp))}</div>
                <div class="mono muted logs-time-abs">${esc(fmtDate(item.timestamp).slice(5))}</div>
              </div>

              <div class="logs-u-col logs-u-col-badge is-inline">
                ${badgeHtml(srcMeta.label, srcMeta.tone)}
              </div>

              <div class="logs-u-col logs-u-col-actor">
                <div class="mono logs-u-actor truncate" title="${esc(item.actor)}">${esc(item.actor || '—')}</div>
              </div>

              <div class="logs-u-col logs-u-col-main">
                <div class="logs-u-title mono truncate" title="${esc(item.target)}">${esc(item.target || '—')}</div>
                <div class="logs-u-sub truncate" title="${esc(item.title)}">${esc(item.title || '—')}</div>
              </div>

              <div class="logs-u-col logs-u-col-status is-inline">
                ${toolStatusBadgeHtml(item)}
              </div>

              <div class="logs-u-col logs-u-col-dur">
                <div class="mono logs-u-dur">${esc(formatDuration(item.durationMs))}</div>
              </div>

              <div class="logs-u-col logs-u-col-summary" style="display:flex;align-items:center;gap:8px;min-width:0;">
                <div class="logs-summary-detail truncate" style="flex:1;min-width:0;" title="${esc(item.summary)}">${esc(item.summary || '—')}</div>
                ${
                  item.status === 'error'
                    ? `<button type="button" class="btn btn-primary btn-sm" style="flex-shrink:0;" data-task-log-ask-steward="${esc(item.id)}">${STEWARD_SPARKLE_SVG}<span>交由管家排查</span></button>`
                    : ''
                }
              </div>
            </div>
          `;
          })
          .join('')}
      </div>
    `;

    bindNormalizedRowClicks(host, items);
  }

  function renderAuditsStream(data) {
    const host = containerEl.querySelector('#logsStreamHost');
    const metaEl = containerEl.querySelector('#logsResultMeta');
    const audits = Array.isArray(data.audits) ? data.audits : [];
    if (metaEl) metaEl.textContent = `门户操作审计 · 共 ${data.pagination?.total ?? audits.length} 条`;

    if (!audits.length) {
      host.innerHTML = emptyStateHtml({
        title: '暂无匹配的操作审计流水',
        desc: '执行管理配置变更或放宽时间/关键词搜索条件后将显示审计记录。',
      });
      return;
    }

    host.innerHTML = auditTableHtml(audits);
    bindAuditDetails(host, audits);
  }

  function bindNormalizedRowClicks(host, items) {
    const itemById = new Map(items.map((it) => [it.id, it]));
    host.querySelectorAll('[data-task-log-ask-steward]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (btn.disabled) return;
        const item = itemById.get(btn.getAttribute('data-task-log-ask-steward'));
        if (!item) return;
        const isTask = item.tab === 'tasks';
        const modMeta = isTask
          ? TASK_MODULE_META[item.module] || { label: item.moduleLabel || item.module, tone: 'neutral' }
          : TOOL_SOURCE_META[item.source] || { label: item.moduleLabel || item.source, tone: 'neutral' };
        const origHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = `${STEWARD_SPARKLE_SVG}<span>发起中…</span>`;
        try {
          await launchStewardInvestigation({
            sourcePlugin: isTask ? 'logs' : item.source || 'logs',
            title: `${modMeta.label}失败 · ${item.title || item.target || '执行异常'}`,
            summary: item.summary || item.title || `${modMeta.label}执行失败`,
            target: item.target || item.title || '—',
            errorText: item.meta?.error ? String(item.meta.error) : item.summary || item.detail || '',
            logExcerpt: item.detail || JSON.stringify(item, null, 2),
            metadata: {
              分类: isTask ? '模块任务执行' : '工具与密钥调用',
              所属模块: `${modMeta.label} (${item.source || item.module || 'logs'})`,
              状态: String(item.status || 'error'),
              触发或执行者: item.actor || '—',
              执行耗时: formatDuration(item.durationMs),
              发生时间: fmtDate(item.timestamp),
              记录ID: item.id || '—',
            },
            ctx,
          });
        } finally {
          if (document.body.contains(btn)) {
            btn.disabled = false;
            btn.innerHTML = origHtml;
          }
        }
      });
    });
    host.querySelectorAll('.logs-unified-row[data-norm-id]').forEach((row) => {
      const openRow = () => openNormalizedDetailDrawer(itemById.get(row.getAttribute('data-norm-id')));
      row.addEventListener('click', (e) => {
        if (e.target?.closest?.('[data-task-log-ask-steward]')) return;
        openRow();
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openRow();
        }
      });
    });
  }

  async function fetchOverview() {
    const seq = ++overviewSeq;
    try {
      const data = await apiGet(`/api/logs/overview?hours=${encodeURIComponent(String(filterState.hours))}`);
      if (destroyed || seq !== overviewSeq) return;
      overviewData = data || overviewData;
      renderOverviewStrip(overviewData);
    } catch {
      // Keep previous counts gracefully
    }
  }

  async function fetchActiveTab(forceRefresh = false) {
    const seq = ++fetchSeq;
    const tab = filterState.tab;
    const params = new URLSearchParams();
    params.set('hours', String(filterState.hours));
    if (filterState.search.trim()) params.set('search', filterState.search.trim());

    let endpoint = '/api/logs/unified';
    if (tab === 'events') {
      if (exactHost) params.set('host', exactHost);
      if (filterState.statusCode) params.set('statusCode', filterState.statusCode);
      params.set('category', filterState.category);
      params.set('source', filterState.eventSource);
      params.set('retention', filterState.retention);
      params.set('severity', filterState.severity);
      if (forceRefresh) params.set('refresh', '1');
    } else if (tab === 'audits') {
      params.set('includeAudits', '1');
    } else if (tab === 'tasks') {
      endpoint = '/api/logs/tasks';
      params.set('module', filterState.taskModule);
      params.set('status', filterState.taskStatus);
    } else if (tab === 'tools') {
      endpoint = '/api/logs/tools';
      params.set('source', filterState.toolSource);
      params.set('status', filterState.toolStatus);
    }

    const filterKey = JSON.stringify({
      tab,
      hours: filterState.hours,
      search: filterState.search,
      exactHost: tab === 'events' ? exactHost : '',
      category: tab === 'events' ? filterState.category : '',
      eventSource: tab === 'events' ? filterState.eventSource : '',
      retention: tab === 'events' ? filterState.retention : '',
      severity: tab === 'events' ? filterState.severity : '',
      statusCode: tab === 'events' ? filterState.statusCode : '',
      taskModule: tab === 'tasks' ? filterState.taskModule : '',
      taskStatus: tab === 'tasks' ? filterState.taskStatus : '',
      toolSource: tab === 'tools' ? filterState.toolSource : '',
      toolStatus: tab === 'tools' ? filterState.toolStatus : '',
    });

    if (filterKey !== lastFilter) {
      page = 1;
      lastFilter = filterKey;
    }

    params.set('page', String(page));
    params.set('limit', String(pageSize));

    try {
      const data = await apiGet(`${endpoint}?${params.toString()}`);
      if (destroyed || seq !== fetchSeq) return;
      latestData = data || latestData;
      renderActiveFilterChips();

      if (tab === 'events') renderEventsStream(latestData);
      else if (tab === 'tasks') renderTasksStream(latestData);
      else if (tab === 'tools') renderToolsStream(latestData);
      else renderAuditsStream(latestData);

      const p = pageInfo(data.pagination?.total || 0, data.pagination?.page || page, pageSize);
      page = p.page;
      const ph = containerEl.querySelector('#logsPagerHost');
      if (ph) {
        if (p.total > 0) {
          ph.innerHTML = pagerHtml(p, TAB_META[tab]?.pagerLabel || '日志分页');
          bindPager(ph, p, (next, size) => {
            page = next;
            pageSize = size;
            fetchActiveTab(false);
          });
        } else {
          ph.innerHTML = '';
        }
      }
    } catch (err) {
      if (destroyed || seq !== fetchSeq) return;
      const host = containerEl.querySelector('#logsStreamHost');
      if (host) {
        host.innerHTML = emptyStateHtml({ title: '日志拉取失败', desc: err?.message });
      }
    }
  }

  // 2-Step Clear Preview Drawer (Events Tab Only)
  function openClearPreviewDrawer() {
    if (filterState.tab !== 'events') {
      toast('请切换到「安全与反代报错」标签后再执行手动清理', 'info');
      return;
    }

    const retentionLabel =
      filterState.retention === 'permanent'
        ? '仅永久攻击存档'
        : filterState.retention === 'standard'
          ? `${latestData.retentionDays || 7}天滚动`
          : '';
    const activeFilterSummary = [
      `时间范围：${windowLabel(filterState.hours)}`,
      exactHost ? `精确主机：${exactHost}` : '',
      filterState.category !== 'all' ? `分类：${CATEGORY_META[filterState.category]?.label || filterState.category}` : '',
      filterState.eventSource !== 'all' ? `来源：${SOURCE_LABELS[filterState.eventSource] || filterState.eventSource}` : '',
      retentionLabel ? `留存：${retentionLabel}` : '',
      filterState.statusCode ? `状态码：HTTP ${filterState.statusCode}` : '',
      filterState.severity !== 'all' ? `级别：${SEVERITY_LABELS[filterState.severity] || filterState.severity}` : '',
      filterState.search.trim() ? `关键词：${filterState.search.trim()}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    openDrawer({
      title: '手动清理普通异常',
      width: 500,
      contentHtml: `<div id="logsClearDrawerBody"></div>`,
      onMount(bodyEl, { close }) {
        const root = bodyEl.querySelector('#logsClearDrawerBody');

        function renderStep1(infoBanner = '') {
          root.innerHTML = `
            <div style="display:flex;flex-direction:column;gap:14px;">
              ${
                infoBanner
                  ? `<div style="padding:10px 12px;border-radius:12px;background:var(--accent-dim);border:1px solid var(--accent-border);color:var(--accent-text);font-size:12.5px;">${esc(infoBanner)}</div>`
                  : ''
              }
              <div style="padding:14px;border-radius:16px;background:var(--ios-surface-low);border:1px solid var(--ios-divider);display:flex;flex-direction:column;gap:10px;">
                <div style="font-weight:650;font-size:13.5px;color:var(--text-primary);">方案一：清理当前筛选条件下的普通异常</div>
                <div class="muted" style="font-size:12px;line-height:1.5;">
                  范围涵盖全部分页（${esc(activeFilterSummary)}）。
                </div>
                <div>
                  <button type="button" class="btn btn-primary btn-sm" data-clear-scope="filtered">下一步：预览当前筛选数量</button>
                </div>
              </div>

              <div style="padding:14px;border-radius:16px;background:var(--ios-surface-low);border:1px solid var(--ios-divider);display:flex;flex-direction:column;gap:10px;">
                <div style="font-weight:650;font-size:13.5px;color:var(--text-primary);">方案二：清理全部反代访问异常日志</div>
                <div class="muted" style="font-size:12px;line-height:1.5;">
                  包含全部时间与域名的 HTTP 4xx/5xx 及内置反代报错记录，无需等待自动滚动过期。
                </div>
                <div>
                  <button type="button" class="btn btn-tonal btn-sm" data-clear-scope="proxy">下一步：预览全部反代异常</button>
                </div>
              </div>

              <div style="padding:11px 13px;border-radius:13px;background:var(--ok-dim);border:1px solid var(--ok-border);font-size:12px;color:var(--ok-text);line-height:1.5;display:flex;align-items:flex-start;gap:7px;">
                <span style="margin-top:2px;">${LOG_SVG_SHIELD}</span>
                <span>安全留存铁律：WAF / 暴破等永久攻击存档、手动标星记录以及操作审计日志均会被自动跳过并完整保留。</span>
              </div>
            </div>
          `;

          root.querySelectorAll('[data-clear-scope]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const isProxy = btn.dataset.clearScope === 'proxy';
              const label = isProxy ? '清理全部反代访问异常' : '清理当前筛选的普通异常';
              const filters = isProxy
                ? { hours: 0, category: 'proxy_error', source: 'all', severity: 'all', retention: 'all', host: '', search: '' }
                : {
                    hours: filterState.hours,
                    category: filterState.category,
                    source: filterState.eventSource,
                    severity: filterState.severity,
                    retention: filterState.retention,
                    host: exactHost,
                    statusCode: filterState.statusCode,
                    search: filterState.search,
                  };

              root.querySelectorAll('button').forEach((b) => {
                b.disabled = true;
              });
              btn.textContent = '正在统计预览…';

              try {
                const preview = await apiPost('/api/logs/clear-preview', { filters });
                if (destroyed) return;
                if (!preview?.count) {
                  toast('当前筛选下没有可清理的普通异常', 'info');
                  renderStep1(`「${label}」范围内没有可清理的普通异常记录（受保护/跳过 ${preview?.skipped || 0} 条）。`);
                  return;
                }
                renderStep2(preview, label);
              } catch (err) {
                toast(err?.message || '获取清理预览失败', 'danger');
                renderStep1(err?.message || '获取清理预览失败，请重试');
              }
            });
          });
        }

        function renderStep2(preview, label) {
          root.innerHTML = `
            <div style="display:flex;flex-direction:column;gap:14px;">
              <div style="font-size:13px;font-weight:650;color:var(--text-primary);">第二步：确认清理预览 · ${esc(label)}</div>

              <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                <div style="padding:14px;border-radius:16px;background:var(--danger-dim);border:1px solid var(--danger-border);">
                  <div class="muted" style="font-size:11.5px;">即将移出列表</div>
                  <div class="mono" style="font-size:24px;font-weight:750;color:var(--danger-text);margin-top:4px;">${esc(preview.count)}</div>
                  <div class="muted" style="font-size:11px;margin-top:2px;">条普通异常记录</div>
                </div>
                <div style="padding:14px;border-radius:16px;background:var(--ok-dim);border:1px solid var(--ok-border);">
                  <div class="muted" style="font-size:11.5px;">受保护自动跳过</div>
                  <div class="mono" style="font-size:24px;font-weight:750;color:var(--ok-text);margin-top:4px;">${esc(preview.skipped || 0)}</div>
                  <div class="muted" style="font-size:11px;margin-top:2px;">条永久攻击 / 标星记录</div>
                </div>
              </div>

              <div class="muted" style="font-size:12px;line-height:1.6;">
                已锁定本次预览的精确事件快照，后续新到达的故障告警不会受影响；操作审计与原去重标记保留，刷新页面后已清理记录不会重新出现。
                ${preview.truncated ? '<br><strong style="color:var(--warn-text);">提示：本次单批最多处理前 10,000 条，剩余记录可再次清理。</strong>' : ''}
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:10px;border-top:1px solid var(--ios-divider);">
                <button type="button" class="btn btn-tonal" id="btnClearStepBack">← 返回重选</button>
                <div style="display:flex;gap:8px;">
                  <button type="button" class="btn btn-ghost" id="btnClearStepCancel">取消</button>
                  <button type="button" class="btn btn-danger" id="btnClearStepConfirm">确认清理 ${esc(preview.count)} 条</button>
                </div>
              </div>
            </div>
          `;

          root.querySelector('#btnClearStepBack')?.addEventListener('click', () => renderStep1());
          root.querySelector('#btnClearStepCancel')?.addEventListener('click', close);
          root.querySelector('#btnClearStepConfirm')?.addEventListener('click', async (e) => {
            const confirmBtn = e.currentTarget;
            confirmBtn.disabled = true;
            confirmBtn.textContent = '清理中…';
            try {
              const result = await apiPost('/api/logs/clear', { ids: preview.ids });
              toast(
                `已清理 ${result.cleared || 0} 条普通异常${result.skipped ? `，跳过 ${result.skipped} 条` : ''}`,
                'ok'
              );
              close();
              page = 1;
              await Promise.all([fetchActiveTab(false), fetchOverview()]);
              ctx.refreshOverview?.().catch(() => {});
            } catch (err) {
              toast(err?.message || '执行清理失败', 'danger');
              confirmBtn.disabled = false;
              confirmBtn.textContent = `确认清理 ${preview.count} 条`;
            }
          });
        }

        renderStep1();
      },
    });
  }

  function switchTab(nextTab) {
    if (!TAB_META[nextTab] || filterState.tab === nextTab) return;
    filterState.tab = nextTab;
    page = 1;
    syncFilterVisuals();
    fetchActiveTab(false);
  }

  // Bind Overview KPI Cards click -> switch tab
  containerEl.querySelectorAll('[data-overview-tab]').forEach((card) => {
    card.addEventListener('click', () => {
      switchTab(card.getAttribute('data-overview-tab') || 'events');
    });
  });

  // Bind 4-Tab Switcher
  containerEl.querySelectorAll('#logsModeSeg [data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.getAttribute('data-tab') || 'events');
    });
  });

  // Bind Shared Time Window segmented control
  containerEl.querySelectorAll('#logsTimeSeg [data-hours]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filterState.hours = Number(btn.getAttribute('data-hours') ?? 24);
      page = 1;
      syncFilterVisuals();
      fetchOverview();
      fetchActiveTab(false);
    });
  });

  // Bind Events Subfilters: Category, Source, Retention, Severity
  containerEl.querySelectorAll('#logsCatPills .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      filterState.category = pill.getAttribute('data-cat') || 'all';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    });
  });

  eventSourceSelect?.addEventListener('change', (e) => {
    filterState.eventSource = e.target.value || 'all';
    page = 1;
    syncFilterVisuals();
    fetchActiveTab(false);
  });

  containerEl.querySelectorAll('#logsRetPills .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      filterState.retention = pill.getAttribute('data-ret') || 'all';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    });
  });

  levelTrigger?.addEventListener('click', () => {
    if (!levelOptions) return;
    levelOptions.hidden = !levelOptions.hidden;
    levelTrigger.setAttribute('aria-expanded', String(!levelOptions.hidden));
    if (!levelOptions.hidden) {
      levelOptions.querySelector('[aria-selected="true"]')?.focus();
    }
  });

  levelOptions?.querySelectorAll('[data-level]').forEach((b) => {
    b.addEventListener('click', () => {
      const select = containerEl.querySelector('#logsSevSelect');
      if (select) {
        select.value = b.dataset.level;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      syncLevel();
      closeLevel();
      levelTrigger?.focus();
    });
  });

  document.addEventListener(
    'click',
    (e) => {
      if (!e.target.closest('.logs-level-control')) closeLevel();
    },
    { signal: levelAbort.signal }
  );

  levelOptions?.addEventListener('keydown', (e) => {
    const choices = [...levelOptions.querySelectorAll('[data-level]')];
    const i = choices.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      closeLevel();
      levelTrigger?.focus();
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const idx =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? choices.length - 1
            : (i + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
      choices[idx]?.focus();
    }
  });

  containerEl.querySelector('#logsSevSelect')?.addEventListener('change', (e) => {
    filterState.severity = e.target.value || 'all';
    page = 1;
    syncFilterVisuals();
    fetchActiveTab(false);
  });

  // Bind Tasks Subfilters
  containerEl.querySelectorAll('#logsTaskModPills .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      filterState.taskModule = pill.getAttribute('data-task-mod') || 'all';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    });
  });

  containerEl.querySelectorAll('#logsTaskStatusPills .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      filterState.taskStatus = pill.getAttribute('data-task-status') || 'all';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    });
  });

  // Bind Tools Subfilters
  containerEl.querySelectorAll('#logsToolSourcePills .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      filterState.toolSource = pill.getAttribute('data-tool-source') || 'all';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    });
  });

  containerEl.querySelectorAll('#logsToolStatusPills .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      filterState.toolStatus = pill.getAttribute('data-tool-status') || 'all';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    });
  });

  // Bind IME-Safe Persistent Search Box
  const scheduleSearch = () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      filterState.search = searchInput ? searchInput.value : '';
      page = 1;
      syncFilterVisuals();
      fetchActiveTab(false);
    }, 220);
  };

  searchInput?.addEventListener('compositionstart', () => {
    isComposing = true;
  });
  searchInput?.addEventListener('compositionend', () => {
    isComposing = false;
    scheduleSearch();
  });
  searchInput?.addEventListener('input', () => {
    if (isComposing) return;
    scheduleSearch();
  });
  searchClearBtn?.addEventListener('click', () => {
    if (searchInput) searchInput.value = '';
    filterState.search = '';
    page = 1;
    syncFilterVisuals();
    fetchActiveTab(false);
    searchInput?.focus();
  });

  // Bind Top Action Buttons: 2-Step Clear Drawer, Prune, Export JSON, Refresh
  containerEl.querySelector('#btnLogsClear')?.addEventListener('click', openClearPreviewDrawer);

  containerEl.querySelector('#btnLogsPrune')?.addEventListener('click', async () => {
    const days = Number(latestData.retentionDays || 7);
    const ok = await confirmAction({
      title: '清理过期普通日志',
      message: `将清理超过 ${days} 天的普通异常日志与旧审计记录。所有 WAF / 暴破攻击事件及手动标星记录将 100% 永久保留，不受影响。`,
      confirmLabel: '立即清理',
    });
    if (!ok) return;
    try {
      const res = await apiPost('/api/logs/prune', {});
      toast(
        `已清理 ${res.prunedEvents || 0} 条过期普通日志、${res.prunedAudits || 0} 条旧审计（永久档案保留 ${res.permanentKept || 0} 条）`,
        'ok'
      );
      await Promise.all([fetchActiveTab(false), fetchOverview()]);
      ctx.refreshOverview?.().catch(() => {});
    } catch (err) {
      toast(err?.message || '清理过期日志失败', 'danger');
    }
  });

  containerEl.querySelector('#btnLogsExport')?.addEventListener('click', () => {
    const tab = filterState.tab;
    const rows = tab === 'audits' ? latestData.audits || [] : latestData.items || [];
    const payload = {
      exportedAt: new Date().toISOString(),
      service: 'kuro-hub',
      tab,
      filter: {
        hours: filterState.hours,
        search: filterState.search,
        ...(tab === 'events'
          ? {
              host: exactHost,
              category: filterState.category,
              source: filterState.eventSource,
              retention: filterState.retention,
              severity: filterState.severity,
              statusCode: filterState.statusCode,
            }
          : tab === 'tasks'
            ? { module: filterState.taskModule, status: filterState.taskStatus }
            : tab === 'tools'
              ? { source: filterState.toolSource, status: filterState.toolStatus }
              : {}),
      },
      summary: latestData.summary || undefined,
      items: rows,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kuro-hub-${tab}-logs-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已导出当前页 ${rows.length} 条${TAB_META[tab]?.label || ''} JSON`, 'ok');
  });

  containerEl.querySelector('#btnLogsRefresh')?.addEventListener('click', async () => {
    await Promise.all([fetchOverview(), fetchActiveTab(true)]);
    ctx.refreshOverview?.().catch(() => {});
    toast('已同步最新日志数据', 'info');
  });

  syncLevel();
  syncFilterVisuals();
  await Promise.all([fetchOverview(), fetchActiveTab(false)]);
  staggerReveal(containerEl);

  return () => {
    levelAbort.abort();
    destroyed = true;
    clearTimeout(searchDebounce);
  };
}
