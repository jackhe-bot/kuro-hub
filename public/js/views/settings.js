/**
 * HomeNet Hub — macOS Sequoia / iOS 26 Liquid Glass Global System Settings
 * Core Tabs: 账号与安全 (default) · 系统与外观
 * Dynamic Plugin Tabs: Mounted live from `pluginsBootstrap.settingsTabs` (`nav.zone === 'settings-tab'`).
 * Disabling a plugin automatically unmounts its settings tab; re-enabling restores it immediately.
 */

import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import {
  badgeHtml,
  confirmAction,
  copyText,
  emptyStateHtml,
  esc,
  toast,
} from '../components.js';

const CORE_SECTIONS = [
  {
    id: 'account',
    label: '账号与安全',
    desc: '',
    isCore: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>`,
  },
  {
    id: 'system',
    label: '系统与外观',
    desc: '',
    isCore: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  },
];

const PLUGIN_TAB_ICONS = {
  cpu: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`,
  'hard-drive-download': `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><polyline points="9 15 12 18 15 15"/></svg>`,
  default: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
};

const LEGACY_TAB_MAP = {
  general: 'system',
  subscription: 'system',
  audit: 'backup',
  snapshots: 'backup',
  restore: 'backup',
  'settings-backup': 'backup',
  gateway: 'model-gateway',
  providers: 'model-gateway',
  models: 'model-gateway',
  'llm-providers': 'model-gateway',
  'settings-model-gateway': 'model-gateway',
};

const KNOWN_PLUGIN_TAB_META = {
  'model-gateway': { pluginId: 'model-gateway', label: '模型网关与槽位' },
  backup: { pluginId: 'backup', label: '备份与快照' },
};

const PLUGIN_TAB_ALIASES = new Set(['plugins', 'plugin', 'extensions', 'integrations']);

function isPluginCenterRedirectTab(rawTab) {
  const key = String(rawTab || '').trim().toLowerCase();
  return PLUGIN_TAB_ALIASES.has(key);
}

function isSafePanelEntryPath(entry) {
  const clean = String(entry || '').trim().split('?')[0];
  if (!clean) return false;
  if (!(clean.startsWith('/js/') || clean.startsWith('/plugin-assets/'))) return false;
  if (clean.includes('..') || clean.includes('//')) return false;
  return true;
}

function redirectToPluginsCenter(ctx = {}, pluginId = '') {
  const pid = String(pluginId || '').trim();
  const params = pid ? { pluginId: pid } : null;
  if (typeof ctx?.navigate === 'function') {
    ctx.navigate('plugins', params);
  } else if (typeof ctx?.store?.navigate === 'function') {
    ctx.store.navigate(viewOrPlugins('plugins'), params);
  } else {
    window.location.hash = pid ? `#/plugins?plugin=${encodeURIComponent(pid)}` : '#/plugins';
  }
}

function viewOrPlugins(v) {
  return v || 'plugins';
}

function extractBootstrapSettingsTabs(bootstrap) {
  if (!bootstrap || typeof bootstrap !== 'object') return [];
  if (Array.isArray(bootstrap.settingsTabs)) {
    return bootstrap.settingsTabs.map((t) => ({
      id: String(t.tabId || t.id || t.viewId || t.pluginId || '').trim(),
      tabId: String(t.tabId || t.id || t.viewId || t.pluginId || '').trim(),
      viewId: String(t.viewId || '').trim(),
      pluginId: String(t.pluginId || '').trim(),
      pluginName: String(t.pluginName || t.label || t.pluginId || '').trim(),
      label: String(t.shortLabel || t.label || t.pluginName || t.pluginId || '插件设置').trim(),
      fullLabel: String(t.label || t.pluginName || t.pluginId || '插件设置').trim(),
      desc: String(t.description || '').trim(),
      order: Number.isFinite(Number(t.order)) ? Number(t.order) : 50,
      aliases: Array.isArray(t.aliases) ? t.aliases.map((a) => String(a || '').trim().toLowerCase()).filter(Boolean) : [],
      entry: String(t.entry || '').trim(),
      icon: PLUGIN_TAB_ICONS[String(t.icon?.value || '').trim()] || PLUGIN_TAB_ICONS.default,
      isPlugin: true,
    })).filter((t) => Boolean(t.id));
  }
  const views = Array.isArray(bootstrap.views) ? bootstrap.views : [];
  return views
    .filter((v) => v && v.zone === 'settings-tab' && !v.hiddenInNav)
    .map((v) => {
      const tid = String(v.render?.tab || v.view || v.pluginId || '').trim();
      return {
        id: tid,
        tabId: tid,
        viewId: String(v.view || '').trim(),
        pluginId: String(v.pluginId || '').trim(),
        pluginName: String(v.label || v.pluginId || '').trim(),
        label: String(v.shortLabel || v.label || v.pluginId || '插件设置').trim(),
        fullLabel: String(v.label || v.pluginId || '插件设置').trim(),
        desc: '',
        order: Number.isFinite(Number(v.order)) ? Number(v.order) : 50,
        aliases: [],
        entry: String(v.render?.entry || '').trim(),
        icon: PLUGIN_TAB_ICONS[String(v.icon?.value || '').trim()] || PLUGIN_TAB_ICONS.default,
        isPlugin: true,
      };
    })
    .filter((t) => Boolean(t.id))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

function resolveRawDeepLinkTab(explicitTab, ctx = {}) {
  const candidates = [explicitTab, ctx?.tab, ctx?.routeParams?.tab];

  try {
    const hash = String(window.location.hash || '');
    const qIdx = hash.indexOf('?');
    if (qIdx >= 0) {
      const sp = new URLSearchParams(hash.slice(qIdx + 1));
      const hashTab = sp.get('tab');
      if (hashTab) candidates.push(hashTab);
    }
    const subMatch = hash.match(/^#\/?settings\/([^/?#]+)/i);
    if (subMatch?.[1]) candidates.push(subMatch[1]);
  } catch {
    // ignore hash parsing errors
  }

  try {
    const stored = sessionStorage.getItem('settingsInitialTab');
    if (stored) {
      sessionStorage.removeItem('settingsInitialTab');
      candidates.push(stored);
    }
  } catch {
    // ignore sessionStorage restrictions
  }

  for (const cand of candidates) {
    const key = String(cand || '').trim().toLowerCase();
    if (!key) continue;
    return LEGACY_TAB_MAP[key] || key;
  }
  return 'account';
}

function formatUptime(sec) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

function renderDynamicPluginHealthBadge(plugin, healthEntry) {
  const rawStatus = String(healthEntry?.status || '').trim().toLowerCase();
  const rawMode = String(healthEntry?.mode || '').trim().toLowerCase();
  if (rawMode === 'demo' || rawStatus === 'demo') return badgeHtml('演示模式', 'indigo');
  if (rawStatus === 'unconfigured') return badgeHtml('未配置', 'neutral');
  if (rawStatus === 'degraded' || rawStatus === 'warn') return badgeHtml('降级', 'warn');
  if (rawStatus === 'error' || rawStatus === 'offline' || healthEntry?.ok === false) return badgeHtml('异常', 'danger');
  if (rawStatus === 'healthy' || rawStatus === 'ok' || rawStatus === 'connected' || rawStatus === 'online') {
    return badgeHtml('运行正常', 'ok');
  }
  return badgeHtml(plugin?.enabled ? '已启用' : '已停用', plugin?.enabled ? 'ok' : 'neutral');
}

function currentThemeValue() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function mountSettingsPanel(hostEl, ctx = {}, { isModal = false, initialTab = '', onClose = null } = {}) {
  let destroyed = false;
  let pluginTabs = extractBootstrapSettingsTabs(ctx?.getPluginsBootstrap?.());
  let requestedInitialTab = resolveRawDeepLinkTab(initialTab, ctx);
  let activeTab = requestedInitialTab || 'account';

  let activePluginCleanup = null;
  let activeMountedPluginTabId = '';
  let pluginLoadSeq = 0;

  let loaded = false;
  let loadError = null;
  let settingsData = null;

  let pluginsList = [];
  let pluginHealthById = {};
  let runtimeHealthById = {};
  let pluginsLoaded = false;

  let pwdOpen = false;
  let oidcOpen = false;

  const authState = ctx.store?.get ? ctx.store.get() : {};
  const currentUser = authState.user?.username || 'admin';
  const userRole = authState.user?.role || 'admin';
  const authMethod = authState.user?.authMethod || 'local';
  const oidc = authState.oidc || {};
  const origin = window.location.origin;

  const oidcEnvExample = `OIDC_PROVIDER_NAME=Authentik SSO\nOIDC_ISSUER=https://sso.example.com/application/o/homenet-hub\nOIDC_CLIENT_ID=homenet-hub\nOIDC_CLIENT_SECRET=<YOUR_CLIENT_SECRET>\nOIDC_REDIRECT_URI=${origin}/auth/oidc/callback\nOIDC_ALLOWED_USERS=admin,admin@example.com`;

  function findSectionById(tabKey) {
    const clean = String(tabKey || '').trim().toLowerCase();
    const mapped = LEGACY_TAB_MAP[clean] || clean;
    const core = CORE_SECTIONS.find((s) => s.id === mapped);
    if (core) return core;
    const dyn = pluginTabs.find(
      (t) =>
        t.id.toLowerCase() === mapped ||
        t.viewId.toLowerCase() === mapped ||
        t.pluginId.toLowerCase() === mapped ||
        t.aliases.includes(mapped)
    );
    return dyn || null;
  }

  function applyThemeChoice(target) {
    if (typeof ctx.applyTheme === 'function') {
      ctx.applyTheme(target);
    } else {
      document.documentElement.dataset.theme = target;
      try {
        localStorage.setItem('homenet-theme', target);
      } catch {
        // ignore storage errors
      }
      window.dispatchEvent(new CustomEvent('homenet:theme-change', { detail: { theme: target } }));
    }
  }

  function syncThemeControl() {
    const cur = currentThemeValue();
    hostEl.querySelectorAll('[data-cs-theme]').forEach((btn) => {
      const match = btn.getAttribute('data-cs-theme') === cur;
      btn.classList.toggle('active', match);
      btn.setAttribute('aria-pressed', String(match));
    });
  }

  const onThemeChange = () => {
    if (!destroyed) syncThemeControl();
  };
  window.addEventListener('homenet:theme-change', onThemeChange);

  const onPluginsUpdated = async () => {
    if (destroyed) return;
    try {
      const boot = ctx?.getPluginsBootstrap?.();
      if (boot) {
        pluginTabs = extractBootstrapSettingsTabs(boot);
      } else {
        const fresh = await apiGet('/api/plugins/bootstrap');
        if (destroyed) return;
        pluginTabs = extractBootstrapSettingsTabs(fresh);
      }
      renderNavList();
      if (!findSectionById(activeTab)) {
        cleanupPluginTab();
      }
      renderContent();
    } catch {
      // ignore refresh race
    }
  };
  window.addEventListener('kuro:plugins-updated', onPluginsUpdated);

  function renderLoadingHtml() {
    return `
      <div class="codex-settings-loading">
        <div class="skeleton-row" style="width:36%;height:14px;"></div>
        <div class="skeleton-row" style="width:100%;height:52px;margin-top:10px;border-radius:14px;"></div>
        <div class="skeleton-row" style="width:100%;height:52px;margin-top:8px;border-radius:14px;"></div>
        <div class="skeleton-row" style="width:88%;height:52px;margin-top:8px;border-radius:14px;"></div>
      </div>
    `;
  }

  function renderAccountSection() {
    const liveOidc = settingsData?.integrations?.oidc || oidc;
    const oidcEnabled = Boolean(liveOidc?.enabled);
    const oidcProvider = liveOidc?.providerName || 'SSO';

    return `
      <section class="codex-settings-section">
        <h3 class="codex-settings-section-title">管理员账号</h3>
        <div class="codex-settings-list">
          <div class="codex-settings-row">
            <div class="codex-settings-row-info">
              <div class="codex-settings-row-title">当前登录身份</div>
              <div class="codex-settings-row-desc">角色：${esc(userRole)} · 认证方式：${esc(authMethod)}</div>
            </div>
            <div class="codex-settings-row-ctrl">
              <span class="badge badge-neutral mono">${esc(currentUser)}</span>
            </div>
          </div>

          <div class="codex-settings-row">
            <div class="codex-settings-row-info">
              <div class="codex-settings-row-title">修改管理员密码</div>
              <div class="codex-settings-row-desc">更新成功后自动吊销其他设备的历史登录会话</div>
            </div>
            <div class="codex-settings-row-ctrl">
              <button type="button" class="btn btn-tonal btn-sm" id="btnTogglePwdPanel">${pwdOpen ? '收起' : '修改密码'}</button>
            </div>
          </div>

          ${
            pwdOpen
              ? `
            <div class="codex-settings-disclosure">
              <form id="csPwdForm" class="codex-inline-form">
                <div class="codex-inline-form-grid">
                  <div class="field">
                    <label for="csCurPwd">当前密码</label>
                    <input id="csCurPwd" type="password" required autocomplete="current-password" placeholder="输入当前管理员密码" />
                  </div>
                  <div class="field">
                    <label for="csNewPwd">新密码 <span class="hint mono">至少 8 位</span></label>
                    <input id="csNewPwd" type="password" required minlength="8" autocomplete="new-password" placeholder="输入新密码" />
                  </div>
                  <div class="field">
                    <label for="csConfirmPwd">确认新密码</label>
                    <input id="csConfirmPwd" type="password" required minlength="8" autocomplete="new-password" placeholder="再次输入新密码" />
                  </div>
                </div>
                <div class="codex-inline-form-actions">
                  <button type="button" class="btn btn-ghost btn-sm" id="btnCancelPwd">取消</button>
                  <button type="submit" class="btn btn-primary btn-sm" id="btnSubmitPwd">更新登录密码</button>
                </div>
              </form>
            </div>
          `
              : ''
          }
        </div>
      </section>

      <section class="codex-settings-section">
        <h3 class="codex-settings-section-title">OIDC 单点登录 (SSO)</h3>
        <div class="codex-settings-list">
          <div class="codex-settings-row">
            <div class="codex-settings-row-info">
              <div class="codex-settings-row-title">
                <span>SSO 集成状态</span>
                ${badgeHtml(oidcEnabled ? `已激活 · ${oidcProvider}` : '未启用', oidcEnabled ? 'ok' : 'neutral')}
              </div>
              <div class="codex-settings-row-desc">兼容 Authentik / Authelia / Pocket ID · 默认启用 PKCE S256 与 State/Nonce 校验</div>
            </div>
            <div class="codex-settings-row-ctrl">
              <button type="button" class="btn btn-ghost btn-sm" id="btnCopyOidc">复制 .env</button>
              <button type="button" class="btn btn-tonal btn-sm" id="btnToggleOidc">${oidcOpen ? '收起模板' : '配置模板'}</button>
            </div>
          </div>

          ${
            oidcOpen
              ? `
            <div class="codex-settings-disclosure">
              <div class="codex-disclosure-meta">
                <span>回调地址：</span><code class="mono">${esc(`${origin}/auth/oidc/callback`)}</code>
              </div>
              <pre class="code-block codex-code-block">${esc(oidcEnvExample)}</pre>
              <div class="muted" style="font-size:11.5px;line-height:1.55;">
                配置以上环境变量并重启服务后，登录页将自动激活 SSO 登录按钮；通过 <code class="mono">OIDC_ALLOWED_USERS</code> 限制允许登录的管理员账号。
              </div>
            </div>
          `
              : ''
          }
        </div>
      </section>
    `;
  }

  function renderSystemSection() {
    const curTheme = currentThemeValue();
    const system = settingsData?.system || {};
    const version = system.version || authState.app?.version || '1.0.0';
    const enabledPlugins = pluginsList.filter((p) => p && p.enabled);

    return `
      <section class="codex-settings-section">
        <h3 class="codex-settings-section-title">外观与主题</h3>
        <div class="codex-settings-list">
          <div class="codex-settings-row">
            <div class="codex-settings-row-info">
              <div class="codex-settings-row-title">主题外观</div>
              <div class="codex-settings-row-desc">即时切换全局浅色 / 深色外观并同步所有已打开模块</div>
            </div>
            <div class="codex-settings-row-ctrl">
              <div class="codex-seg-toggle" role="group" aria-label="选择主题外观">
                <button type="button" class="codex-seg-btn ${curTheme === 'light' ? 'active' : ''}" data-cs-theme="light" aria-pressed="${curTheme === 'light'}">浅色</button>
                <button type="button" class="codex-seg-btn ${curTheme === 'dark' ? 'active' : ''}" data-cs-theme="dark" aria-pressed="${curTheme === 'dark'}">深色</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="codex-settings-section">
        <h3 class="codex-settings-section-title">控制平面运行时</h3>
        <div class="codex-settings-list">
          <div class="codex-settings-row">
            <div class="codex-settings-row-info">
              <div class="codex-settings-row-title">核心服务进程</div>
              <div class="codex-settings-row-desc mono">${esc(system.nodeVersion || 'Node.js')} · 已连续运行 ${esc(formatUptime(system.uptimeSec))}</div>
            </div>
            <div class="codex-settings-row-ctrl">
              ${badgeHtml(`v${version}`, 'accent')}
            </div>
          </div>
        </div>
      </section>

      <section class="codex-settings-section">
        <div class="codex-settings-section-head">
          <h3 class="codex-settings-section-title">已启用插件状态（动态渲染 · ${enabledPlugins.length}）</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="btnSysGoPluginCenter">打开插件中心 ↗</button>
        </div>
        <div class="codex-settings-list">
          ${
            !pluginsLoaded
              ? `<div class="codex-settings-row"><div class="codex-settings-row-info"><div class="codex-settings-row-desc">正在读取已启用插件状态…</div></div></div>`
              : enabledPlugins.length === 0
                ? `<div class="codex-settings-row">
                    <div class="codex-settings-row-info">
                      <div class="codex-settings-row-title">当前未启用任何插件</div>
                      <div class="codex-settings-row-desc">前往「插件配置中心」启用所需插件并配置连接参数</div>
                    </div>
                    <div class="codex-settings-row-ctrl">
                      <button type="button" class="btn btn-tonal btn-sm" id="btnSysEmptyGoPlugins">前往开启 →</button>
                    </div>
                  </div>`
                : enabledPlugins
                    .map((p) => {
                      const displayName = p.uiOverride?.customName || p.name || p.id;
                      const healthInfo = runtimeHealthById[p.id] || pluginHealthById[p.id] || null;
                      const detailMsg = healthInfo?.error || healthInfo?.message || '';
                      const isMountedTab = pluginTabs.some((t) => t.pluginId === p.id);
                      return `
                        <div class="codex-settings-row">
                          <div class="codex-settings-row-info">
                            <div class="codex-settings-row-title">
                              <span>${esc(displayName)}</span>
                              <span class="badge badge-neutral mono">${esc(p.protocol || 'plugin')}</span>
                              ${isMountedTab ? `<span class="badge badge-accent">已挂载至设置</span>` : ''}
                            </div>
                            <div class="codex-settings-row-desc mono truncate" title="${esc(detailMsg || p.description || p.id)}">
                              ${esc(p.id)}${detailMsg ? ` · ${esc(detailMsg)}` : p.version ? ` · v${esc(p.version)}` : ''}
                            </div>
                          </div>
                          <div class="codex-settings-row-ctrl" style="display:flex;align-items:center;gap:8px;">
                            ${renderDynamicPluginHealthBadge(p, healthInfo)}
                            <button type="button" class="btn btn-ghost btn-sm" data-cs-goto-plugin="${esc(p.id)}">去配置 →</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')
          }
        </div>
      </section>
    `;
  }

  function bindCoreContent(contentEl) {
    contentEl.querySelectorAll('[data-cs-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-cs-theme');
        applyThemeChoice(target);
        syncThemeControl();
        toast(target === 'dark' ? '已切换至深色外观' : '已切换至浅色外观', 'ok');
      });
    });

    const openPluginCenter = (pluginId = '') => {
      if (typeof onClose === 'function') onClose();
      redirectToPluginsCenter(ctx, pluginId);
    };
    contentEl.querySelector('#btnSysGoPluginCenter')?.addEventListener('click', () => openPluginCenter(''));
    contentEl.querySelector('#btnSysEmptyGoPlugins')?.addEventListener('click', () => openPluginCenter(''));
    contentEl.querySelectorAll('[data-cs-goto-plugin]').forEach((btn) => {
      btn.addEventListener('click', () => openPluginCenter(btn.getAttribute('data-cs-goto-plugin') || ''));
    });

    contentEl.querySelector('#btnTogglePwdPanel')?.addEventListener('click', () => {
      pwdOpen = !pwdOpen;
      renderContent();
      if (pwdOpen) hostEl.querySelector('#csCurPwd')?.focus();
    });

    contentEl.querySelector('#btnCancelPwd')?.addEventListener('click', () => {
      pwdOpen = false;
      renderContent();
    });

    contentEl.querySelector('#csPwdForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentPassword = contentEl.querySelector('#csCurPwd')?.value || '';
      const newPassword = contentEl.querySelector('#csNewPwd')?.value || '';
      const confirmNew = contentEl.querySelector('#csConfirmPwd')?.value || '';
      if (newPassword.length < 8) {
        toast('新密码长度至少为 8 位', 'warn');
        return;
      }
      if (newPassword !== confirmNew) {
        toast('两次输入的新密码不一致', 'warn');
        return;
      }
      const btn = contentEl.querySelector('#btnSubmitPwd');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '更新中…';
      }
      try {
        await apiPut('/api/auth/password', { currentPassword, newPassword });
        toast('管理员密码已更新，其他历史会话已自动注销', 'ok');
        pwdOpen = false;
        renderContent();
      } catch (err) {
        toast(err?.message || '修改密码失败', 'danger');
        if (btn) {
          btn.disabled = false;
          btn.textContent = '更新登录密码';
        }
      }
    });

    contentEl.querySelector('#btnCopyOidc')?.addEventListener('click', () => {
      copyText(oidcEnvExample, '已复制 OIDC 环境变量模板');
    });
    contentEl.querySelector('#btnToggleOidc')?.addEventListener('click', () => {
      oidcOpen = !oidcOpen;
      renderContent();
    });
  }

  function cleanupPluginTab() {
    pluginLoadSeq += 1;
    activeMountedPluginTabId = '';
    if (typeof activePluginCleanup === 'function') {
      try {
        activePluginCleanup();
      } catch {
        // ignore cleanup errors
      }
      activePluginCleanup = null;
    }
  }

  function mountPluginSettingsTab(contentEl, tabDef) {
    if (activeMountedPluginTabId === tabDef.id) return;
    cleanupPluginTab();
    const seq = ++pluginLoadSeq;
    activeMountedPluginTabId = tabDef.id;
    contentEl.innerHTML = renderLoadingHtml();

    const entry = tabDef.entry;
    if (!isSafePanelEntryPath(entry)) {
      contentEl.innerHTML = emptyStateHtml({
        title: `${tabDef.fullLabel} 暂未提供独立设置面板`,
        desc: '你可以在「插件配置中心」管理该插件的参数与权限。',
        actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnFallbackOpenPlugin">在插件中心打开 ↗</button>`,
      });
      contentEl.querySelector('#btnFallbackOpenPlugin')?.addEventListener('click', () => {
        if (typeof onClose === 'function') onClose();
        redirectToPluginsCenter(ctx, tabDef.pluginId);
      });
      return;
    }

    import(entry)
      .then(async (mod) => {
        if (destroyed || activeTab !== tabDef.id || seq !== pluginLoadSeq) return;
        const mountFn =
          typeof mod.renderSettingsPanel === 'function'
            ? mod.renderSettingsPanel
            : typeof mod.default === 'function'
              ? mod.default
              : null;
        if (!mountFn) {
          throw new Error(`插件设置模块 ${entry} 未导出 renderSettingsPanel`);
        }
        const pluginObj = pluginsList.find((p) => p.id === tabDef.pluginId) || { id: tabDef.pluginId, name: tabDef.pluginName };
        const cleanup = await mountFn(contentEl, {
          plugin: pluginObj,
          ctx,
          onCloseHost: onClose,
          pluginsList,
          apiGet,
          apiPut,
          apiPost,
          apiDelete,
          toast,
          confirmAction,
        });
        if (destroyed || activeTab !== tabDef.id || seq !== pluginLoadSeq) {
          if (typeof cleanup === 'function') cleanup();
          return;
        }
        activePluginCleanup = typeof cleanup === 'function' ? cleanup : null;
      })
      .catch((err) => {
        if (destroyed || activeTab !== tabDef.id || seq !== pluginLoadSeq) return;
        activeMountedPluginTabId = '';
        contentEl.innerHTML = emptyStateHtml({
          title: `${tabDef.fullLabel} 加载失败`,
          desc: err?.message || '无法加载该插件设置面板',
          actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnRetryPluginTab">重试加载</button>`,
        });
        contentEl.querySelector('#btnRetryPluginTab')?.addEventListener('click', () => mountPluginSettingsTab(contentEl, tabDef));
      });
  }

  function renderNavList() {
    const navList = hostEl.querySelector('#csNavList');
    if (!navList) return;

    const coreHtml = CORE_SECTIONS.map(
      (s) => `
      <button
        type="button"
        role="tab"
        class="codex-settings-nav-item ${s.id === activeTab ? 'active' : ''}"
        data-cs-tab="${esc(s.id)}"
        data-settings-tab="${esc(s.id)}"
        aria-selected="${s.id === activeTab}"
      >
        <span class="codex-settings-nav-icon" aria-hidden="true">${s.icon}</span>
        <span>${esc(s.label)}</span>
      </button>
    `
    ).join('');

    const pluginHtml =
      pluginTabs.length > 0
        ? `
        <div class="codex-settings-nav-divider" style="margin:10px 8px 6px;padding-top:8px;border-top:1px solid var(--border-subtle, rgba(148,163,184,0.18));font-size:11px;font-weight:600;letter-spacing:0.02em;color:var(--text-muted);">
          已挂载插件设置
        </div>
        ${pluginTabs
          .map(
            (t) => `
          <button
            type="button"
            role="tab"
            class="codex-settings-nav-item ${t.id === activeTab ? 'active' : ''}"
            data-cs-tab="${esc(t.id)}"
            data-settings-tab="${esc(t.id)}"
            data-plugin-id="${esc(t.pluginId)}"
            aria-selected="${t.id === activeTab}"
          >
            <span class="codex-settings-nav-icon" aria-hidden="true">${t.icon}</span>
            <span>${esc(t.label)}</span>
          </button>
        `
          )
          .join('')}
      `
        : '';

    navList.innerHTML = `${coreHtml}${pluginHtml}`;

    navList.querySelectorAll('[data-cs-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-cs-tab');
        if (!next || next === activeTab) return;
        activeTab = next;
        renderContent();
        const bodyEl = hostEl.querySelector('#csContentBody');
        if (bodyEl) {
          bodyEl.classList.remove('hn-tab-content-enter');
          void bodyEl.offsetWidth;
          bodyEl.classList.add('hn-tab-content-enter');
          const clearTabAnim = () => bodyEl.classList.remove('hn-tab-content-enter');
          bodyEl.addEventListener('animationend', clearTabAnim, { once: true });
          setTimeout(clearTabAnim, 240);
        }
      });
    });
  }

  function renderContent({ preserveScroll = false } = {}) {
    if (destroyed) return;
    const section = findSectionById(activeTab);

    hostEl.querySelectorAll('[data-cs-tab]').forEach((btn) => {
      const isCur = btn.getAttribute('data-cs-tab') === (section?.id || activeTab);
      btn.classList.toggle('active', isCur);
      btn.setAttribute('aria-selected', String(isCur));
    });

    const titleEl = hostEl.querySelector('#csActiveTitle');
    const descEl = hostEl.querySelector('#csActiveDesc');
    const footEl = hostEl.querySelector('#csNavFoot');
    if (footEl && settingsData?.system) {
      const ver = settingsData.system.version || authState.app?.version || '1.0.0';
      footEl.textContent = `v${ver} · ${formatUptime(settingsData.system.uptimeSec)}`;
    }

    const contentEl = hostEl.querySelector('#csContentBody');
    if (!contentEl) return;

    // Handle deep-link to a plugin settings-tab whose plugin is currently disabled
    if (!section) {
      cleanupPluginTab();
      contentEl.classList.remove('is-gateway-pane');
      const known = KNOWN_PLUGIN_TAB_META[activeTab];
      if (known) {
        if (titleEl) titleEl.textContent = known.label;
        if (descEl) {
          descEl.textContent = '该设置页由独立插件提供，当前插件处于停用状态';
          descEl.hidden = false;
        }
        contentEl.innerHTML = emptyStateHtml({
          title: `「${known.label}」插件当前已停用`,
          desc: '启用该插件后，此处与系统设置左侧导航将自动挂载其完整配置面板，后台服务也会同步恢复。',
          actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnEnableDisabledTabPlugin">前往插件中心启用 ↗</button>`,
        });
        contentEl.querySelector('#btnEnableDisabledTabPlugin')?.addEventListener('click', () => {
          if (typeof onClose === 'function') onClose();
          redirectToPluginsCenter(ctx, known.pluginId);
        });
        return;
      }
      activeTab = 'account';
      renderContent({ preserveScroll });
      return;
    }

    activeTab = section.id;
    if (titleEl) titleEl.textContent = section.fullLabel || section.label;
    if (descEl) {
      descEl.textContent = section.desc || '';
      descEl.hidden = !section.desc;
    }

    contentEl.classList.toggle('is-gateway-pane', section.id === 'model-gateway');

    if (section.isPlugin) {
      mountPluginSettingsTab(contentEl, section);
      return;
    }

    cleanupPluginTab();

    if (!loaded) {
      if (loadError) {
        contentEl.innerHTML = emptyStateHtml({
          title: '系统设置加载失败',
          desc: loadError,
          actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnRetrySettingsLoad">重试加载</button>`,
        });
        contentEl.querySelector('#btnRetrySettingsLoad')?.addEventListener('click', fetchSettings);
      } else {
        contentEl.innerHTML = renderLoadingHtml();
      }
      return;
    }

    const prevScroll = preserveScroll ? contentEl.scrollTop : 0;
    let html = '';
    if (section.id === 'account') html = renderAccountSection();
    else if (section.id === 'system') html = renderSystemSection();

    contentEl.innerHTML = html;
    contentEl.scrollTop = prevScroll;
    bindCoreContent(contentEl);
  }

  function renderShell() {
    const section = findSectionById(activeTab) || CORE_SECTIONS[0];
    hostEl.innerHTML = `
      <div class="codex-settings-modal ${isModal ? '' : 'is-embedded'}" role="${isModal ? 'dialog' : 'region'}" ${isModal ? 'aria-modal="true"' : ''} aria-label="系统设置">
        <aside class="codex-settings-nav" aria-label="设置分类">
          <div class="codex-settings-nav-head">
            <span class="codex-settings-nav-title">系统设置</span>
          </div>
          <div class="codex-settings-nav-list" id="csNavList" role="tablist" aria-orientation="vertical"></div>
          <div style="padding:10px 10px 4px;margin-top:auto;">
            <button
              type="button"
              class="btn btn-tonal btn-sm"
              id="btnSettingsGoPlugins"
              style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:6px;"
            >
              <span>插件配置中心</span>
              <span aria-hidden="true">↗</span>
            </button>
          </div>
          <div class="codex-settings-nav-foot mono" id="csNavFoot">Kuro Hub</div>
        </aside>

        <div class="codex-settings-main">
          <header class="codex-settings-header">
            <div class="codex-settings-header-text">
              <h2 class="codex-settings-title" id="csActiveTitle">${esc(section.fullLabel || section.label)}</h2>
              <p class="codex-settings-sub" id="csActiveDesc" ${section.desc ? '' : 'hidden'}>${esc(section.desc)}</p>
            </div>
            ${
              isModal
                ? `
              <button type="button" class="codex-settings-close" id="csCloseBtn" aria-label="关闭系统设置" title="关闭 (ESC)">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            `
                : ''
            }
          </header>

          <div class="codex-settings-content" id="csContentBody">
            ${renderLoadingHtml()}
          </div>
        </div>
      </div>
    `;

    renderNavList();

    hostEl.querySelector('#btnSettingsGoPlugins')?.addEventListener('click', () => {
      if (typeof onClose === 'function') onClose();
      redirectToPluginsCenter(ctx, '');
    });

    if (isModal && typeof onClose === 'function') {
      hostEl.querySelector('#csCloseBtn')?.addEventListener('click', onClose);
    }
  }

  async function fetchSettings() {
    loaded = false;
    loadError = null;
    renderContent();
    try {
      const [settingsRes, pluginsRes, pluginHealthRes, runtimeHealthRes, bootRes] = await Promise.allSettled([
        apiGet('/api/settings'),
        apiGet('/api/plugins'),
        apiGet('/api/plugins/health'),
        apiGet('/api/health/plugins'),
        pluginTabs.length ? Promise.resolve(null) : apiGet('/api/plugins/bootstrap'),
      ]);
      if (destroyed) return;
      if (settingsRes.status !== 'fulfilled') {
        throw settingsRes.reason;
      }
      settingsData = settingsRes.value || {};
      pluginsList =
        pluginsRes.status === 'fulfilled' && Array.isArray(pluginsRes.value?.plugins)
          ? pluginsRes.value.plugins
          : [];
      pluginHealthById =
        pluginHealthRes.status === 'fulfilled' && pluginHealthRes.value?.byId && typeof pluginHealthRes.value.byId === 'object'
          ? pluginHealthRes.value.byId
          : {};
      runtimeHealthById =
        runtimeHealthRes.status === 'fulfilled' && runtimeHealthRes.value?.plugins && typeof runtimeHealthRes.value.plugins === 'object'
          ? runtimeHealthRes.value.plugins
          : {};
      if (bootRes.status === 'fulfilled' && bootRes.value) {
        pluginTabs = extractBootstrapSettingsTabs(bootRes.value);
        renderNavList();
      }
      pluginsLoaded = true;
      loaded = true;
      renderContent();
    } catch (err) {
      if (destroyed) return;
      loadError = err?.message || '无法读取系统设置';
      renderContent();
    }
  }

  renderShell();
  fetchSettings();

  return () => {
    destroyed = true;
    cleanupPluginTab();
    window.removeEventListener('homenet:theme-change', onThemeChange);
    window.removeEventListener('kuro:plugins-updated', onPluginsUpdated);
  };
}

/* ============================================================================
 * Singleton Modal Controller
 * ============================================================================ */
let activeSettingsCleanup = null;
let settingsEscHandler = null;
let settingsCloseTimer = null;

function ensureSettingsHost() {
  let host = document.getElementById('settingsModalHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'settingsModalHost';
    document.body.appendChild(host);
  }
  return host;
}

export function closeSettingsModal(immediate = false) {
  if (settingsEscHandler) {
    window.removeEventListener('keydown', settingsEscHandler);
    settingsEscHandler = null;
  }
  if (settingsCloseTimer) {
    clearTimeout(settingsCloseTimer);
    settingsCloseTimer = null;
  }
  if (typeof activeSettingsCleanup === 'function') {
    try {
      activeSettingsCleanup();
    } catch {
      // ignore cleanup error
    }
    activeSettingsCleanup = null;
  }

  const host = document.getElementById('settingsModalHost');
  if (!host) return;
  const backdrop = host.querySelector('.codex-settings-backdrop');
  if (!backdrop || immediate) {
    host.innerHTML = '';
    return;
  }

  backdrop.classList.add('closing');
  settingsCloseTimer = setTimeout(() => {
    if (host.contains(backdrop)) host.innerHTML = '';
    settingsCloseTimer = null;
  }, 180);
}

export function openSettingsModal(ctxOrTab = {}, options = {}) {
  const isTabOnly = typeof ctxOrTab === 'string';
  const ctx = isTabOnly ? {} : (ctxOrTab || {});
  const requestedTab = isTabOnly
    ? ctxOrTab
    : typeof options === 'string'
      ? options
      : options?.tab;

  if (isPluginCenterRedirectTab(requestedTab)) {
    closeSettingsModal(true);
    redirectToPluginsCenter(ctx, options?.pluginId || options?.plugin || '');
    return { close: () => closeSettingsModal(false) };
  }

  closeSettingsModal(true);
  const host = ensureSettingsHost();

  const backdrop = document.createElement('div');
  backdrop.className = 'codex-settings-backdrop';
  backdrop.id = 'codexSettingsBackdrop';
  host.appendChild(backdrop);

  const close = () => closeSettingsModal(false);

  activeSettingsCleanup = mountSettingsPanel(backdrop, ctx, {
    isModal: true,
    initialTab: requestedTab || '',
    onClose: close,
  });

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  settingsEscHandler = (e) => {
    if (e.key !== 'Escape') return;
    const drawerOpen = Boolean(document.querySelector('#drawerHost .drawer-backdrop:not(.closing)'));
    const modalOpen = Boolean(document.querySelector('#modalHost .modal-backdrop:not(.closing)'));
    const cmdOpen = Boolean(document.querySelector('#cmdPaletteHost .cmd-backdrop'));
    if (drawerOpen || modalOpen || cmdOpen) return;
    e.preventDefault();
    close();
  };
  window.addEventListener('keydown', settingsEscHandler);

  return { close };
}

/* ============================================================================
 * Backward-Compatible Full-View Mount (if invoked directly via VIEW_LOADERS)
 * ============================================================================ */
export async function renderView(containerEl, ctx = {}) {
  const requested = ctx?.tab || ctx?.routeParams?.tab || '';
  if (isPluginCenterRedirectTab(requested)) {
    redirectToPluginsCenter(ctx, ctx?.routeParams?.pluginId || ctx?.routeParams?.plugin || '');
    return () => {};
  }
  return mountSettingsPanel(containerEl, ctx, {
    isModal: false,
    initialTab: requested,
  });
}
