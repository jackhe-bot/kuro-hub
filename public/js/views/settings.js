/**
 * HomeNet Hub — macOS Sequoia / iOS 26 Liquid Glass Global System Settings
 * 4 Pure Core Tabs: 账号与安全 (default) · 模型网关 · 系统与状态 · 数据与备份
 * (All plugin-specific settings live in first-class `#/plugins` Plugin Configuration Center)
 */

import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import {
  esc,
  badgeHtml,
  copyText,
  emptyStateHtml,
  fmtBytes,
  fmtDate,
  fmtRelative,
  toast,
} from '../components.js';

const SECTIONS = [
  {
    id: 'account',
    label: '账号与安全',
    desc: '',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>`,
  },
  {
    id: 'model-gateway',
    label: '模型网关',
    desc: '多协议动态 Provider、AES-256-GCM Vault 密钥、模型目录与 5 槽位智能路由',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`,
  },
  {
    id: 'system',
    label: '系统与状态',
    desc: '',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  },
  {
    id: 'backup',
    label: '数据与备份',
    desc: '',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><polyline points="9 15 12 18 15 15"/></svg>`,
  },
];

const LEGACY_TAB_MAP = {
  general: 'system',
  subscription: 'system',
  audit: 'backup',
  gateway: 'model-gateway',
  providers: 'model-gateway',
  models: 'model-gateway',
};

const PLUGIN_TAB_ALIASES = new Set(['plugins', 'plugin', 'extensions', 'integrations']);

function isPluginCenterRedirectTab(rawTab) {
  const key = String(rawTab || '').trim().toLowerCase();
  return PLUGIN_TAB_ALIASES.has(key);
}

function resolveComponentImportUrl(relPath, absPath) {
  const manifest = typeof window !== 'undefined' ? window.__KURO_ASSET_MANIFEST__ : null;
  const manifestMap =
    manifest && typeof manifest === 'object'
      ? manifest.assets && typeof manifest.assets === 'object'
        ? manifest.assets
        : manifest
      : null;
  const ver =
    manifestMap && typeof manifestMap[absPath] === 'string' && manifestMap[absPath].trim()
      ? manifestMap[absPath].trim()
      : '20261214v162';
  return `${relPath}?v=${encodeURIComponent(ver)}`;
}

function redirectToPluginsCenter(ctx = {}, pluginId = '') {
  const pid = String(pluginId || '').trim();
  const params = pid ? { pluginId: pid } : null;
  if (typeof ctx?.navigate === 'function') {
    ctx.navigate('plugins', params);
  } else if (typeof ctx?.store?.navigate === 'function') {
    ctx.store.navigate('plugins', params);
  } else {
    window.location.hash = pid ? `#/plugins?plugin=${encodeURIComponent(pid)}` : '#/plugins';
  }
}

function normalizeSettingsTab(rawTab) {
  const key = String(rawTab || '').trim().toLowerCase();
  const mapped = LEGACY_TAB_MAP[key] || key;
  return SECTIONS.some((s) => s.id === mapped) ? mapped : 'account';
}

function resolveDeepLinkSettingsTab(explicitTab, ctx = {}) {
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
    const mapped = LEGACY_TAB_MAP[key] || key;
    if (SECTIONS.some((s) => s.id === mapped)) return mapped;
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

function statusTone(st) {
  if (st === 'connected' || st === 'live' || st === 'ok' || st === 'online' || st === 'healthy') return 'ok';
  if (st === 'demo') return 'indigo';
  if (st === 'degraded' || st === 'warn') return 'warn';
  if (st === 'unconfigured' || st === 'disabled') return 'neutral';
  return 'danger';
}

function renderDynamicPluginHealthBadge(plugin, healthEntry) {
  const rawStatus = String(healthEntry?.status || '').trim().toLowerCase();
  const rawMode = String(healthEntry?.mode || '').trim().toLowerCase();
  if (rawMode === 'demo' || rawStatus === 'demo') {
    return badgeHtml('演示模式', 'indigo');
  }
  if (rawStatus === 'unconfigured') {
    return badgeHtml('未配置', 'neutral');
  }
  if (rawStatus === 'degraded' || rawStatus === 'warn') {
    return badgeHtml('降级', 'warn');
  }
  if (rawStatus === 'error' || rawStatus === 'offline' || healthEntry?.ok === false) {
    return badgeHtml('异常', 'danger');
  }
  if (rawStatus === 'healthy' || rawStatus === 'ok' || rawStatus === 'connected' || rawStatus === 'online') {
    return badgeHtml('运行正常', 'ok');
  }
  return badgeHtml(plugin?.enabled ? '已启用' : '已停用', plugin?.enabled ? 'ok' : 'neutral');
}

function currentThemeValue() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function snapshotKindMeta(kind) {
  const k = String(kind || '').trim().toLowerCase();
  if (k === 'manual') return { label: '手动', tone: 'accent' };
  if (k === 'auto') return { label: '定时', tone: 'teal' };
  if (k === 'pre_restore') return { label: '恢复前保护', tone: 'warn' };
  return { label: kind || '快照', tone: 'neutral' };
}

function formatHourLabel(hour) {
  const h = Math.min(23, Math.max(0, Math.floor(Number(hour) || 0)));
  return `${String(h).padStart(2, '0')}:00`;
}

function formatSnapshotCountsLine(counts) {
  if (!counts || typeof counts !== 'object') return '';
  const parts = [];
  if (counts.chatRooms !== undefined) parts.push(`会话 ${Number(counts.chatRooms) || 0}`);
  if (counts.chatMessages !== undefined) parts.push(`消息 ${Number(counts.chatMessages) || 0}`);
  if (counts.memories !== undefined) parts.push(`记忆 ${Number(counts.memories) || 0}`);
  const mediaTotal = (Number(counts.personalAttachments ?? counts.attachments) || 0) + (Number(counts.artifacts) || 0);
  if (counts.personalAttachments !== undefined || counts.attachments !== undefined || counts.artifacts !== undefined) {
    parts.push(`附件/产物 ${mediaTotal}`);
  }
  return parts.join(' · ');
}

function triggerSnapshotDownload(snapshotId, filename = '') {
  if (!snapshotId) return;
  const a = document.createElement('a');
  a.href = `/api/backup/snapshots/${encodeURIComponent(snapshotId)}/download`;
  if (filename) a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取本地快照文件失败'));
    reader.onload = () => {
      const raw = String(reader.result || '');
      const commaIdx = raw.indexOf(',');
      const b64 = commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw;
      if (!b64) {
        reject(new Error('所选文件内容为空'));
        return;
      }
      resolve(b64);
    };
    reader.readAsDataURL(file);
  });
}

function mountSettingsPanel(hostEl, ctx = {}, { isModal = false, initialTab = '', onClose = null } = {}) {
  let destroyed = false;
  let activeTab = resolveDeepLinkSettingsTab(initialTab, ctx);
  let gatewayCleanup = null;
  let gatewayMounted = false;
  let gatewayLoadSeq = 0;
  let loaded = false;
  let loadError = null;
  let settingsData = null;

  // Dynamic enabled plugins & health state (zero hardcoded plugin names)
  let pluginsList = [];
  let pluginHealthById = {};
  let runtimeHealthById = {};
  let pluginsLoaded = false;

  // Inline disclosure toggles inside Account & Security
  let pwdOpen = false;
  let oidcOpen = false;

  // Backup & Safe Restore Center state
  let backupLoaded = false;
  let backupLoading = false;
  let backupError = null;
  let backupData = null;

  let snapLabel = '';
  let snapEncrypt = false;
  let snapPassphrase = '';
  let snapPassVisible = false;
  let snapCreating = false;
  let snapCreatingAction = '';

  let scheduleDraft = {
    enabled: false,
    frequency: 'daily',
    hour: 4,
    retentionCount: 7,
  };
  let scheduleSaving = false;

  let pendingDeleteId = null;
  let deletingId = null;
  let restoreState = null;

  function syncScheduleDraft(sched = {}) {
    const rawFreq = String(sched?.frequency || 'daily').trim();
    const validFreq = ['daily', 'every3days', 'weekly'].includes(rawFreq) ? rawFreq : 'daily';
    const parsedHour = Number(sched?.hour);
    const parsedRetention = Number(sched?.retentionCount);
    scheduleDraft = {
      enabled: Boolean(sched?.enabled),
      frequency: validFreq,
      hour: Number.isFinite(parsedHour) ? Math.min(23, Math.max(0, Math.floor(parsedHour))) : 4,
      retentionCount: Number.isFinite(parsedRetention)
        ? Math.min(30, Math.max(1, Math.round(parsedRetention)))
        : 7,
    };
  }

  async function fetchBackupStatus({ silent = false } = {}) {
    if (backupLoading) return;
    backupLoading = true;
    if (!silent) {
      backupError = null;
      if (activeTab === 'backup' && loaded) renderContent({ preserveScroll: true });
    }
    try {
      const res = await apiGet('/api/backup/status');
      if (destroyed) return;
      backupData = res || {};
      syncScheduleDraft(backupData.schedule || {});
      backupLoaded = true;
      backupError = null;
    } catch (err) {
      if (destroyed) return;
      backupError = err?.message || '无法加载备份中心状态';
      if (silent) toast(backupError, 'danger');
    } finally {
      backupLoading = false;
      if (!destroyed && activeTab === 'backup' && loaded) {
        renderContent({ preserveScroll: true });
      }
    }
  }

  const authState = ctx.store?.get ? ctx.store.get() : {};
  const currentUser = authState.user?.username || 'admin';
  const userRole = authState.user?.role || 'admin';
  const authMethod = authState.user?.authMethod || 'local';
  const oidc = authState.oidc || {};
  const origin = window.location.origin;

  const oidcEnvExample = `OIDC_PROVIDER_NAME=Authentik SSO\nOIDC_ISSUER=https://sso.example.com/application/o/homenet-hub\nOIDC_CLIENT_ID=homenet-hub\nOIDC_CLIENT_SECRET=<YOUR_CLIENT_SECRET>\nOIDC_REDIRECT_URI=${origin}/auth/oidc/callback\nOIDC_ALLOWED_USERS=admin,admin@example.com`;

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

  /* ==========================================================================
   * Tab 1: 账号与安全 (Default)
   * ========================================================================== */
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

  /* ==========================================================================
   * Tab 2: 系统与状态 (Pure Core Runtime + Dynamic Enabled Plugins Status)
   * ========================================================================== */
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
                      return `
                        <div class="codex-settings-row">
                          <div class="codex-settings-row-info">
                            <div class="codex-settings-row-title">
                              <span>${esc(displayName)}</span>
                              <span class="badge badge-neutral mono">${esc(p.protocol || 'plugin')}</span>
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

  /* ==========================================================================
   * Tab 3: 数据与备份 — Snapshot Backup & Safe Restore Center
   * ========================================================================== */
  function renderRestorePanel() {
    if (!restoreState) return '';

    const currentCounts = backupData?.footprint?.counts || {};
    const preview = restoreState.preview;
    const manifest = preview?.manifest || {};
    const meta = preview?.meta || {};
    const snapMeta = restoreState.snapshotMeta || {};
    const targetCounts = manifest.counts || meta.counts || snapMeta.counts || null;
    const sourceLabel = restoreState.source === 'upload' ? '上传文件' : '本地快照';
    const createdAt = manifest.createdAt || meta.createdAt || snapMeta.createdAt || '';
    const shaFull = String(preview?.sha256 || snapMeta.sha256 || '');
    const sizeBytes = preview?.sizeBytes ?? snapMeta.sizeBytes ?? 0;
    const fileCount = preview?.fileCount ?? manifest.fileCount ?? null;
    const isEncrypted = Boolean(preview?.encrypted ?? snapMeta.encrypted);

    const hasAttachCount =
      targetCounts &&
      (targetCounts.personalAttachments !== undefined ||
        targetCounts.attachments !== undefined ||
        targetCounts.artifacts !== undefined);
    const compareItems = targetCounts
      ? [
          {
            label: 'AI 会话',
            cur: `${Number(currentCounts.chatRooms) || 0} 房 / ${Number(currentCounts.chatMessages) || 0} 条`,
            next:
              targetCounts.chatRooms !== undefined
                ? `${Number(targetCounts.chatRooms) || 0} 房 / ${Number(targetCounts.chatMessages) || 0} 条`
                : `${Number(targetCounts.chatMessages) || 0} 条消息`,
          },
          {
            label: '长期记忆',
            cur: `${Number(currentCounts.memories) || 0} 条`,
            next: `${Number(targetCounts.memories) || 0} 条`,
          },
          ...(hasAttachCount
            ? [
                {
                  label: '附件与产物',
                  cur: `${(Number(currentCounts.personalAttachments) || 0) + (Number(currentCounts.artifacts) || 0)} 个`,
                  next: `${(Number(targetCounts.personalAttachments ?? targetCounts.attachments) || 0) + (Number(targetCounts.artifacts) || 0)} 个`,
                },
              ]
            : []),
        ]
      : [];

    let bodyHtml = '';
    if (restoreState.loading) {
      bodyHtml = `
        <div class="bk-restore-loading">
          <span class="bk-spinner" aria-hidden="true"></span>
          <span>正在校验快照完整性并读取清单…</span>
        </div>
      `;
    } else if (restoreState.needsPassphrase) {
      bodyHtml = `
        <div class="bk-restore-pass-box">
          <div class="bk-restore-hint">该快照已使用口令加密 (<code class="mono">.kurobak</code>)，请输入创建快照时设置的口令以解密并校验清单。</div>
          ${restoreState.error ? `<div class="bk-restore-err">${esc(restoreState.error)}</div>` : ''}
          <form id="bkRestorePassForm" class="bk-restore-pass-form">
            <div class="bk-pass-input-wrap">
              <input
                class="codex-input bk-pass-input"
                id="bkRestorePassInput"
                type="${restoreState.passVisible ? 'text' : 'password'}"
                autocomplete="off"
                placeholder="输入快照解密口令"
                value="${esc(restoreState.passphrase)}"
              />
              <button type="button" class="bk-pass-eye" id="btnToggleRestorePassVis" aria-label="${restoreState.passVisible ? '隐藏口令' : '显示口令'}">
                ${restoreState.passVisible ? '隐藏' : '显示'}
              </button>
            </div>
            <div class="bk-restore-actions">
              <button type="button" class="btn btn-ghost btn-sm" id="btnCancelRestore">取消</button>
              <button type="submit" class="btn btn-primary btn-sm" id="btnVerifyRestorePass">解密并校验</button>
            </div>
          </form>
        </div>
      `;
    } else if (restoreState.error && !preview) {
      bodyHtml = `
        <div class="bk-restore-err">${esc(restoreState.error)}</div>
        <div class="bk-restore-actions" style="margin-top:10px;">
          <button type="button" class="btn btn-ghost btn-sm" id="btnCancelRestore">关闭</button>
        </div>
      `;
    } else if (preview) {
      bodyHtml = `
        <div class="bk-restore-meta-grid">
          <div class="bk-restore-meta-item">
            <span class="bk-meta-k">快照文件</span>
            <span class="bk-meta-v mono truncate" title="${esc(preview.filename || meta.filename || restoreState.filename)}">${esc(preview.filename || meta.filename || restoreState.filename)}</span>
          </div>
          <div class="bk-restore-meta-item">
            <span class="bk-meta-k">拍摄时间</span>
            <span class="bk-meta-v mono">${esc(createdAt ? fmtDate(createdAt) : '—')}</span>
          </div>
          <div class="bk-restore-meta-item">
            <span class="bk-meta-k">SHA-256 校验</span>
            <span class="bk-meta-v mono">
              ${
                shaFull
                  ? `<button type="button" class="bk-hash-copy" id="btnCopyRestoreHash" title="点击复制完整 SHA-256">${esc(shaFull.slice(0, 14))}…</button>`
                  : '—'
              }
            </span>
          </div>
          <div class="bk-restore-meta-item">
            <span class="bk-meta-k">归档规模</span>
            <span class="bk-meta-v mono">${esc(fmtBytes(sizeBytes))}${fileCount !== null ? ` · ${Number(fileCount)} 个文件` : ''}</span>
          </div>
        </div>

        ${
          compareItems.length
            ? `
          <div class="bk-compare-block">
            <div class="bk-compare-head">数据规模对比（当前全站 → 快照内容）</div>
            <div class="bk-compare-grid">
              ${compareItems
                .map(
                  (it) => `
                <div class="bk-compare-chip">
                  <span class="bk-compare-label">${esc(it.label)}</span>
                  <span class="bk-compare-vals mono">
                    <span class="bk-val-cur">${esc(it.cur)}</span>
                    <span class="bk-val-arrow" aria-hidden="true">→</span>
                    <span class="bk-val-next">${esc(it.next)}</span>
                  </span>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        `
            : ''
        }

        <div class="bk-safety-banner">
          <span class="bk-safety-text">🛡️ 恢复前系统将自动为当前全站数据拍摄一份「恢复前保护快照」，随时可回滚</span>
        </div>

        ${restoreState.error ? `<div class="bk-restore-err">${esc(restoreState.error)}</div>` : ''}

        <label class="bk-confirm-check" for="bkRestoreConfirmCheck">
          <input type="checkbox" id="bkRestoreConfirmCheck" ${restoreState.confirmed ? 'checked' : ''} ${restoreState.restoring ? 'disabled' : ''} />
          <span>我已核对快照内容，确认覆盖当前全站数据</span>
        </label>

        <div class="bk-restore-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="btnCancelRestore" ${restoreState.restoring ? 'disabled' : ''}>取消</button>
          <button
            type="button"
            class="btn btn-danger btn-sm bk-btn-restore-exec"
            id="btnExecRestore"
            ${!restoreState.confirmed || restoreState.restoring ? 'disabled' : ''}
          >
            ${restoreState.restoring ? '正在安全恢复…' : '确认安全恢复'}
          </button>
        </div>
      `;
    }

    return `
      <div class="bk-restore-panel" id="bkRestorePanel">
        <div class="bk-restore-head">
          <div class="bk-restore-title-row">
            <span class="bk-restore-title">安全恢复校验</span>
            ${badgeHtml(sourceLabel, restoreState.source === 'upload' ? 'indigo' : 'accent')}
            ${isEncrypted ? `<span class="badge badge-indigo">🔒 加密</span>` : ''}
            ${preview ? badgeHtml('校验通过', 'ok') : ''}
          </div>
          <button type="button" class="bk-restore-close" id="btnCloseRestorePanel" aria-label="关闭恢复预览" ${restoreState.restoring ? 'disabled' : ''}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="bk-restore-body">${bodyHtml}</div>
      </div>
    `;
  }

  function renderBackupSection() {
    const fp = backupData?.footprint || {};
    const counts = fp.counts || {};
    const sched = backupData?.schedule || {};
    const snapshots = Array.isArray(backupData?.snapshots) ? backupData.snapshots : [];

    const mediaBytes = (Number(fp.attachmentsBytes) || 0) + (Number(fp.artifactsBytes) || 0);
    const enabledPlugins = pluginsList.filter((p) => p && p.enabled);
    const pluginStorageBytes = enabledPlugins.reduce(
      (sum, p) => sum + (p.storage?.exists ? Number(p.storage.sizeBytes || 0) : 0),
      0
    );
    const initializedPluginDbCount = enabledPlugins.filter((p) => p.storage?.exists).length;
    const freqOptions = [
      { value: 'daily', label: '每天' },
      { value: 'every3days', label: '每 3 天' },
      { value: 'weekly', label: '每周' },
    ];
    const hourOptions = Array.from({ length: 24 }, (_, h) => ({
      value: h,
      label: formatHourLabel(h),
    }));

    const lastStatus = String(sched.lastAutoBackupStatus || '').trim().toLowerCase();
    const lastStatusBadge = sched.lastAutoBackupAt
      ? lastStatus === 'ok' || lastStatus === 'success'
        ? badgeHtml('正常', 'ok')
        : lastStatus === 'error' || lastStatus === 'failed'
          ? `<span class="badge badge-danger" title="${esc(sched.lastAutoBackupError || '上次自动备份失败')}">异常</span>`
          : ''
      : '';

    const backupCoreHtml =
      backupLoading && !backupLoaded
        ? `
        <section class="codex-settings-section">
          <h3 class="codex-settings-section-title">全站数据概览 &amp; 立即快照</h3>
          <div class="codex-settings-loading">
            <div class="bk-footprint-grid">
              <div class="skeleton-row" style="height:66px;border-radius:14px;"></div>
              <div class="skeleton-row" style="height:66px;border-radius:14px;"></div>
              <div class="skeleton-row" style="height:66px;border-radius:14px;"></div>
              <div class="skeleton-row" style="height:66px;border-radius:14px;"></div>
            </div>
            <div class="skeleton-row" style="width:100%;height:96px;margin-top:12px;border-radius:16px;"></div>
          </div>
        </section>
      `
        : backupError && !backupLoaded
          ? `
        <section class="codex-settings-section">
          <h3 class="codex-settings-section-title">全站快照备份中心</h3>
          <div class="codex-settings-list">
            <div class="bk-error-card">
              <div class="bk-error-text">
                <div class="codex-settings-row-title">无法获取快照备份状态</div>
                <div class="codex-settings-row-desc">${esc(backupError)}</div>
              </div>
              <button type="button" class="btn btn-primary btn-sm" id="btnRetryBackupStatus">重试加载</button>
            </div>
          </div>
        </section>
      `
          : `
        <section class="codex-settings-section">
          <div class="codex-settings-section-head">
            <h3 class="codex-settings-section-title">全站数据概览 &amp; 立即快照</h3>
            <button type="button" class="btn btn-ghost btn-sm bk-refresh-btn" id="btnRefreshBackup" ${backupLoading ? 'disabled' : ''}>
              ${backupLoading ? '刷新中…' : '刷新状态'}
            </button>
          </div>

          <div class="bk-footprint-grid">
            <div class="bk-metric-card">
              <div class="bk-metric-label">总数据体积</div>
              <div class="bk-metric-value mono">${esc(fmtBytes(fp.totalBytes))}</div>
              <div class="bk-metric-sub mono">SQLite 主库 ${esc(fmtBytes(fp.dbBytes))}</div>
            </div>
            <div class="bk-metric-card">
              <div class="bk-metric-label">已启用插件隔离库</div>
              <div class="bk-metric-value mono">${enabledPlugins.length} 个插件 · ${esc(fmtBytes(pluginStorageBytes))}</div>
              <div class="bk-metric-sub">已初始化独立库 ${initializedPluginDbCount} 个</div>
            </div>
            <div class="bk-metric-card">
              <div class="bk-metric-label">AI 会话 &amp; 长期记忆</div>
              <div class="bk-metric-value mono">${Number(counts.chatRooms) || 0} 房间 / ${Number(counts.chatMessages) || 0} 消息</div>
              <div class="bk-metric-sub">长期记忆 ${Number(counts.memories) || 0} 条</div>
            </div>
            <div class="bk-metric-card">
              <div class="bk-metric-label">图片附件 &amp; AI 产物</div>
              <div class="bk-metric-value mono">${esc(fmtBytes(mediaBytes))}</div>
              <div class="bk-metric-sub">附件 ${Number(counts.personalAttachments) || 0} · 产物 ${Number(counts.artifacts) || 0}</div>
            </div>
          </div>

          <div class="codex-settings-list bk-create-card">
            <form id="bkCreateSnapForm" class="bk-create-form">
              <div class="bk-create-main-row">
                <input
                  class="codex-input bk-label-input"
                  id="bkSnapLabel"
                  type="text"
                  maxlength="80"
                  placeholder="备注（可选，例如：升级前备份）"
                  value="${esc(snapLabel)}"
                  ${snapCreating ? 'disabled' : ''}
                />
                <div class="bk-create-btns">
                  <button type="submit" class="btn btn-primary btn-sm" id="btnCreateSnap" ${snapCreating ? 'disabled' : ''}>
                    ${snapCreating && snapCreatingAction === 'create' ? '创建中…' : '立即创建快照'}
                  </button>
                  <button type="button" class="btn btn-tonal btn-sm" id="btnCreateDownloadSnap" ${snapCreating ? 'disabled' : ''}>
                    ${snapCreating && snapCreatingAction === 'create_download' ? '打包中…' : '创建并下载'}
                  </button>
                </div>
              </div>

              <div class="bk-encrypt-row">
                <label class="bk-check-label" for="bkEncryptToggle">
                  <input type="checkbox" id="bkEncryptToggle" ${snapEncrypt ? 'checked' : ''} ${snapCreating ? 'disabled' : ''} />
                  <span>口令加密 <code class="mono">.kurobak</code></span>
                </label>
                ${
                  snapEncrypt
                    ? `
                  <div class="bk-pass-input-wrap bk-create-pass-wrap">
                    <input
                      class="codex-input bk-pass-input"
                      id="bkSnapPassphrase"
                      type="${snapPassVisible ? 'text' : 'password'}"
                      minlength="4"
                      autocomplete="new-password"
                      placeholder="设置加密口令（至少 4 位，恢复时必填）"
                      value="${esc(snapPassphrase)}"
                      ${snapCreating ? 'disabled' : ''}
                    />
                    <button type="button" class="bk-pass-eye" id="btnToggleSnapPassVis" aria-label="${snapPassVisible ? '隐藏口令' : '显示口令'}">
                      ${snapPassVisible ? '隐藏' : '显示'}
                    </button>
                  </div>
                `
                    : `<span class="bk-encrypt-hint">开启后将使用口令加密归档，离线保管更安全</span>`
                }
              </div>
            </form>
          </div>
        </section>

        <section class="codex-settings-section">
          <h3 class="codex-settings-section-title">定时自动快照策略</h3>
          <form id="bkScheduleForm" class="codex-settings-list">
            <div class="codex-settings-row">
              <div class="codex-settings-row-info">
                <label class="codex-settings-row-title" for="bkScheduleEnabled">启用定时自动快照</label>
                <div class="codex-settings-row-desc">按计划在后台静默拍摄全站快照并自动轮换清理过期自动备份</div>
              </div>
              <div class="codex-settings-row-ctrl">
                <label class="bk-switch">
                  <input type="checkbox" role="switch" id="bkScheduleEnabled" ${scheduleDraft.enabled ? 'checked' : ''} />
                  <span class="bk-switch-track" aria-hidden="true"><span class="bk-switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <div class="bk-schedule-fields ${scheduleDraft.enabled ? '' : 'is-dimmed'}" id="bkScheduleFields">
              <div class="bk-schedule-controls">
                <div class="bk-field-col">
                  <label class="bk-field-label" for="bkScheduleFreq">备份频率</label>
                  <select class="codex-select bk-select-compact" id="bkScheduleFreq">
                    ${freqOptions
                      .map(
                        (opt) =>
                          `<option value="${esc(opt.value)}" ${scheduleDraft.frequency === opt.value ? 'selected' : ''}>${esc(opt.label)}</option>`
                      )
                      .join('')}
                  </select>
                </div>

                <div class="bk-field-col">
                  <label class="bk-field-label" for="bkScheduleHour">执行时间</label>
                  <select class="codex-select bk-select-compact mono" id="bkScheduleHour">
                    ${hourOptions
                      .map(
                        (opt) =>
                          `<option value="${opt.value}" ${Number(scheduleDraft.hour) === opt.value ? 'selected' : ''}>${esc(opt.label)}</option>`
                      )
                      .join('')}
                  </select>
                </div>

                <div class="bk-field-col">
                  <label class="bk-field-label" for="bkScheduleRetention">自动保留份数</label>
                  <div class="codex-num-group">
                    <input
                      class="codex-input codex-input-num"
                      id="bkScheduleRetention"
                      type="number"
                      min="1"
                      max="30"
                      step="1"
                      value="${esc(scheduleDraft.retentionCount)}"
                    />
                    <span class="codex-unit">份</span>
                  </div>
                </div>
              </div>
              <div class="bk-schedule-note">保留最近 1~30 份自动快照，手动快照不受影响</div>
            </div>

            <div class="bk-schedule-footer">
              <div class="bk-schedule-status">
                <span>上次自动备份：</span>
                <span class="mono">${esc(sched.lastAutoBackupAt ? fmtDate(sched.lastAutoBackupAt) : '尚未执行')}</span>
                ${lastStatusBadge}
                <span class="bk-sep" aria-hidden="true">·</span>
                <span>下次预计：</span>
                <span class="mono">${
                  sched.enabled && sched.nextRunAt
                    ? `${esc(fmtDate(sched.nextRunAt))} (${esc(fmtRelative(sched.nextRunAt))})`
                    : '未启用'
                }</span>
              </div>
              <button type="submit" class="btn btn-primary btn-sm" id="btnSaveSchedule" ${scheduleSaving ? 'disabled' : ''}>
                ${scheduleSaving ? '保存中…' : '保存策略'}
              </button>
            </div>
          </form>
        </section>

        <section class="codex-settings-section">
          <div class="codex-settings-section-head">
            <h3 class="codex-settings-section-title">
              <span>本地快照历史 &amp; 安全恢复</span>
              <span class="bk-count-pill mono">${snapshots.length} 份</span>
            </h3>
            <div class="bk-history-head-actions">
              <input type="file" id="bkUploadFileInput" accept=".tar.gz,.tgz,.kurobak,.gz" hidden />
              <button type="button" class="btn btn-tonal btn-sm" id="btnUploadRestore">上传快照恢复…</button>
            </div>
          </div>

          ${renderRestorePanel()}

          <div class="codex-settings-list bk-snap-list">
            ${
              snapshots.length === 0
                ? `
              <div class="bk-empty-snaps">
                <div class="bk-empty-title">暂无本地快照</div>
                <div class="bk-empty-desc">点击上方「立即创建快照」生成全站快照，或点击右上角「上传快照恢复…」导入外部备份包。</div>
              </div>
            `
                : snapshots
                    .map((snap) => {
                      const km = snapshotKindMeta(snap.kind);
                      const isPendingDel = pendingDeleteId === snap.id;
                      const isDeleting = deletingId === snap.id;
                      const isRestoringThis = restoreState?.source === 'snapshot' && restoreState?.snapshotId === snap.id;
                      const titleText = snap.label ? snap.label : snap.filename || snap.id;
                      const countsLine = formatSnapshotCountsLine(snap.counts);
                      const shortSha = snap.sha256 ? String(snap.sha256).slice(0, 10) : '';
                      return `
                        <div class="codex-settings-row bk-snap-row ${isRestoringThis ? 'is-selected' : ''}">
                          <div class="codex-settings-row-info bk-snap-info">
                            <div class="codex-settings-row-title bk-snap-title-line">
                              ${badgeHtml(km.label, km.tone)}
                              ${snap.encrypted ? `<span class="badge badge-indigo bk-lock-pill">🔒 加密</span>` : ''}
                              <span class="bk-snap-name truncate" title="${esc(snap.filename || titleText)}">${esc(titleText)}</span>
                            </div>
                            <div class="bk-snap-meta mono">
                              <span>${esc(fmtDate(snap.createdAt))}</span>
                              <span class="bk-sep">·</span>
                              <span>${esc(fmtBytes(snap.sizeBytes))}</span>
                              ${shortSha ? `<span class="bk-sep">·</span><span title="SHA-256: ${esc(snap.sha256)}">SHA ${esc(shortSha)}</span>` : ''}
                              ${snap.label && snap.filename ? `<span class="bk-sep">·</span><span class="bk-snap-fname truncate" title="${esc(snap.filename)}">${esc(snap.filename)}</span>` : ''}
                            </div>
                            ${countsLine ? `<div class="bk-snap-counts">${esc(countsLine)}</div>` : ''}
                          </div>
                          <div class="codex-settings-row-ctrl bk-snap-actions">
                            ${
                              isPendingDel
                                ? `
                              <span class="bk-del-confirm-text">确认删除？</span>
                              <button type="button" class="btn btn-danger btn-sm" data-bk-del-confirm="${esc(snap.id)}" ${isDeleting ? 'disabled' : ''}>
                                ${isDeleting ? '删除中…' : '确认'}
                              </button>
                              <button type="button" class="btn btn-ghost btn-sm" data-bk-del-cancel ${isDeleting ? 'disabled' : ''}>取消</button>
                            `
                                : `
                              <button type="button" class="btn btn-ghost btn-sm" data-bk-download="${esc(snap.id)}" data-bk-filename="${esc(snap.filename || '')}">下载</button>
                              <button type="button" class="btn btn-tonal btn-sm" data-bk-restore="${esc(snap.id)}">恢复</button>
                              <button type="button" class="btn btn-ghost btn-sm bk-btn-del" data-bk-del="${esc(snap.id)}">删除</button>
                            `
                            }
                          </div>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        </section>
      `;

    return `
      ${backupCoreHtml}

      <section class="codex-settings-section">
        <div class="codex-settings-section-head">
          <h3 class="codex-settings-section-title">已启用插件隔离存储 (SQLite · ${enabledPlugins.length})</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="btnBackupGoPluginCenter">前往插件中心 ↗</button>
        </div>
        <div class="codex-settings-list">
          ${
            enabledPlugins.length === 0
              ? `<div class="codex-settings-row"><div class="codex-settings-row-info"><div class="codex-settings-row-desc">当前未启用插件，暂无独立插件数据库</div></div></div>`
              : enabledPlugins
                  .map((p) => {
                    const displayName = p.uiOverride?.customName || p.name || p.id;
                    const st = p.storage || {};
                    const dbPath = st.dbPath || `<DATA_DIR>/plugins/${p.id}/${p.id}.sqlite`;
                    const sizeText = st.exists ? fmtBytes(st.sizeBytes || 0) : '未初始化 (0 B)';
                    return `
                      <div class="codex-settings-row">
                        <div class="codex-settings-row-info">
                          <div class="codex-settings-row-title">
                            <span>${esc(displayName)}</span>
                            <span class="badge badge-neutral mono">${esc(st.storageMode || 'data-root')}</span>
                          </div>
                          <div class="codex-settings-row-desc mono truncate" title="${esc(dbPath)}">${esc(dbPath)}</div>
                        </div>
                        <div class="codex-settings-row-ctrl" style="display:flex;align-items:center;gap:8px;">
                          <span class="mono muted" style="font-size:12px;">${esc(sizeText)}</span>
                          <button type="button" class="btn btn-ghost btn-sm" data-cs-goto-plugin="${esc(p.id)}">管理 →</button>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      </section>

      <section class="codex-settings-section">
        <h3 class="codex-settings-section-title">轻量工具与日志审计</h3>
        <div class="codex-settings-list">
          <div class="codex-settings-row">
            <div class="codex-settings-row-info">
              <div class="codex-settings-row-title">导出脱敏配置 JSON</div>
              <div class="codex-settings-row-desc">导出核心平台脱敏配置快照，自动剔除密钥与密码</div>
            </div>
            <div class="codex-settings-row-ctrl">
              <button type="button" class="btn btn-tonal btn-sm" id="btnExportConfig">导出 JSON</button>
            </div>
          </div>

          <div class="codex-settings-row">
            <div class="codex-settings-row-info">
              <div class="codex-settings-row-title">全站异常与操作审计记录</div>
              <div class="codex-settings-row-desc">在日志中心查看按模块筛选的操作审计、安全攻击拦截与实时异常流</div>
            </div>
            <div class="codex-settings-row-ctrl">
              <button type="button" class="btn btn-tonal btn-sm" id="btnGoAuditLogs">前往日志中心 ↗</button>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  async function handleCreateSnapshot(downloadAfter = false) {
    if (snapCreating) return;
    const cleanLabel = String(snapLabel || '').trim();
    const cleanPass = String(snapPassphrase || '');
    if (snapEncrypt && cleanPass.length < 4) {
      toast('加密口令至少需要 4 位字符', 'warn');
      hostEl.querySelector('#bkSnapPassphrase')?.focus();
      return;
    }

    snapCreating = true;
    snapCreatingAction = downloadAfter ? 'create_download' : 'create';
    renderContent({ preserveScroll: true });
    try {
      const payload = {};
      if (cleanLabel) payload.label = cleanLabel;
      if (snapEncrypt) payload.passphrase = cleanPass;
      const res = await apiPost('/api/backup/create', payload);
      if (destroyed) return;
      const created = res?.snapshot;
      snapLabel = '';
      snapPassphrase = '';
      snapEncrypt = false;
      snapPassVisible = false;
      if (downloadAfter && created?.id) {
        triggerSnapshotDownload(created.id, created.filename || '');
        toast('全站快照已创建，正在下载归档文件', 'ok');
      } else {
        toast('全站快照已成功创建', 'ok');
      }
      await fetchBackupStatus({ silent: true });
    } catch (err) {
      if (!destroyed) {
        toast(err?.message || '创建快照失败', 'danger');
      }
    } finally {
      snapCreating = false;
      snapCreatingAction = '';
      if (!destroyed && activeTab === 'backup') {
        renderContent({ preserveScroll: true });
      }
    }
  }

  async function handleSaveSchedule() {
    if (scheduleSaving) return;
    const parsedHour = Number(scheduleDraft.hour);
    const parsedRetention = Number(scheduleDraft.retentionCount);
    const hour = Number.isFinite(parsedHour) ? Math.min(23, Math.max(0, Math.floor(parsedHour))) : 4;
    const retentionCount = Number.isFinite(parsedRetention)
      ? Math.min(30, Math.max(1, Math.round(parsedRetention)))
      : 7;

    scheduleSaving = true;
    renderContent({ preserveScroll: true });
    try {
      const res = await apiPut('/api/backup/schedule', {
        enabled: Boolean(scheduleDraft.enabled),
        frequency: scheduleDraft.frequency || 'daily',
        hour,
        retentionCount,
      });
      if (destroyed) return;
      if (res?.schedule) {
        if (!backupData) backupData = {};
        backupData.schedule = res.schedule;
        syncScheduleDraft(res.schedule);
      }
      toast(scheduleDraft.enabled ? '定时自动快照策略已保存并启用' : '定时自动快照已暂停并保存', 'ok');
    } catch (err) {
      if (!destroyed) {
        toast(err?.message || '保存自动快照策略失败', 'danger');
      }
    } finally {
      scheduleSaving = false;
      if (!destroyed && activeTab === 'backup') {
        renderContent({ preserveScroll: true });
      }
    }
  }

  async function handleDeleteSnapshot(snapshotId) {
    if (!snapshotId || deletingId) return;
    deletingId = snapshotId;
    renderContent({ preserveScroll: true });
    try {
      await apiDelete(`/api/backup/snapshots/${encodeURIComponent(snapshotId)}`);
      if (destroyed) return;
      if (pendingDeleteId === snapshotId) pendingDeleteId = null;
      if (restoreState?.source === 'snapshot' && restoreState?.snapshotId === snapshotId) {
        restoreState = null;
      }
      toast('已删除该本地快照', 'ok');
      await fetchBackupStatus({ silent: true });
    } catch (err) {
      if (!destroyed) {
        toast(err?.message || '删除快照失败', 'danger');
      }
    } finally {
      deletingId = null;
      if (!destroyed && activeTab === 'backup') {
        renderContent({ preserveScroll: true });
      }
    }
  }

  async function runRestorePreview({ passphrase } = {}) {
    if (!restoreState) return;
    const wasPromptingPass = Boolean(restoreState.needsPassphrase);
    const activePass = passphrase !== undefined ? passphrase : restoreState.passphrase;
    restoreState = {
      ...restoreState,
      passphrase: activePass || '',
      loading: true,
      error: '',
      preview: null,
      confirmed: false,
    };
    renderContent({ preserveScroll: true });

    try {
      const payload =
        restoreState.source === 'snapshot'
          ? { snapshotId: restoreState.snapshotId }
          : { fileBase64: restoreState.fileBase64, filename: restoreState.filename };
      if (activePass) payload.passphrase = activePass;

      const res = await apiPost('/api/backup/preview', payload);
      if (destroyed || !restoreState) return;

      if (res?.needsPassphrase) {
        restoreState = {
          ...restoreState,
          loading: false,
          needsPassphrase: true,
          preview: null,
          error: wasPromptingPass && activePass ? '口令校验未通过，请重新输入' : '',
        };
      } else {
        restoreState = {
          ...restoreState,
          loading: false,
          needsPassphrase: false,
          preview: res,
          error: '',
        };
      }
    } catch (err) {
      if (destroyed || !restoreState) return;
      const errNeedsPass = Boolean(err?.data?.needsPassphrase || wasPromptingPass);
      restoreState = {
        ...restoreState,
        loading: false,
        needsPassphrase: errNeedsPass,
        preview: null,
        error: err?.message || (errNeedsPass ? '解密失败，请核对快照口令' : '无法校验或解析该快照'),
      };
    }

    if (!destroyed && activeTab === 'backup') {
      renderContent({ preserveScroll: true });
      if (restoreState?.needsPassphrase) {
        hostEl.querySelector('#bkRestorePassInput')?.focus();
      }
    }
  }

  function openSnapshotRestorePreview(snapshotId) {
    const snapshots = Array.isArray(backupData?.snapshots) ? backupData.snapshots : [];
    const snap = snapshots.find((s) => s.id === snapshotId);
    if (!snap) return;
    pendingDeleteId = null;
    restoreState = {
      source: 'snapshot',
      snapshotId: snap.id,
      filename: snap.filename || snap.label || snap.id,
      snapshotMeta: snap,
      loading: true,
      error: '',
      needsPassphrase: false,
      passphrase: '',
      passVisible: false,
      preview: null,
      confirmed: false,
      restoring: false,
    };
    runRestorePreview();
    requestAnimationFrame(() => {
      hostEl.querySelector('#bkRestorePanel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  async function handleUploadRestoreFile(file) {
    if (!file) return;
    if (file.size > 64 * 1024 * 1024) {
      toast('备份文件超过 64 MB 上传大小上限', 'warn');
      return;
    }
    pendingDeleteId = null;
    restoreState = {
      source: 'upload',
      fileBase64: '',
      filename: file.name,
      snapshotMeta: null,
      loading: true,
      error: '',
      needsPassphrase: false,
      passphrase: '',
      passVisible: false,
      preview: null,
      confirmed: false,
      restoring: false,
    };
    renderContent({ preserveScroll: true });
    requestAnimationFrame(() => {
      hostEl.querySelector('#bkRestorePanel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    try {
      const b64 = await readFileAsBase64(file);
      if (destroyed || !restoreState) return;
      restoreState.fileBase64 = b64;
      await runRestorePreview();
    } catch (err) {
      if (destroyed || !restoreState) return;
      restoreState = {
        ...restoreState,
        loading: false,
        error: err?.message || '读取上传的快照文件失败',
      };
      renderContent({ preserveScroll: true });
    }
  }

  async function handleExecuteRestore() {
    if (!restoreState || !restoreState.preview || !restoreState.confirmed || restoreState.restoring) return;
    restoreState = {
      ...restoreState,
      restoring: true,
      error: '',
    };
    renderContent({ preserveScroll: true });

    try {
      const payload =
        restoreState.source === 'snapshot'
          ? { snapshotId: restoreState.snapshotId, confirmRestore: true }
          : { fileBase64: restoreState.fileBase64, filename: restoreState.filename, confirmRestore: true };
      if (restoreState.passphrase) payload.passphrase = restoreState.passphrase;

      const res = await apiPost('/api/backup/restore', payload);
      if (destroyed) return;
      const preName = res?.preRestoreSnapshot?.filename;
      toast(
        preName
          ? `安全恢复完成（已自动保存恢复前保护快照），即将刷新页面…`
          : '全站数据已安全恢复，即将刷新页面…',
        'ok',
        4000
      );
      setTimeout(() => {
        window.location.reload();
      }, 1200);
    } catch (err) {
      if (destroyed || !restoreState) return;
      restoreState = {
        ...restoreState,
        restoring: false,
        error: err?.message || '执行快照恢复失败，当前数据未被破坏',
      };
      toast(restoreState.error, 'danger');
      renderContent({ preserveScroll: true });
    }
  }

  function bindActiveContent(contentEl) {
    // Theme segmented control (instant apply)
    contentEl.querySelectorAll('[data-cs-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-cs-theme');
        applyThemeChoice(target);
        syncThemeControl();
        toast(target === 'dark' ? '已切换至深色外观' : '已切换至浅色外观', 'ok');
      });
    });

    // Dynamic plugin center jump buttons (close Settings modal & navigate to #/plugins?plugin=<id>)
    const openPluginCenter = (pluginId = '') => {
      if (typeof onClose === 'function') onClose();
      redirectToPluginsCenter(ctx, pluginId);
    };
    contentEl.querySelector('#btnSysGoPluginCenter')?.addEventListener('click', () => openPluginCenter(''));
    contentEl.querySelector('#btnSysEmptyGoPlugins')?.addEventListener('click', () => openPluginCenter(''));
    contentEl.querySelector('#btnBackupGoPluginCenter')?.addEventListener('click', () => openPluginCenter(''));
    contentEl.querySelectorAll('[data-cs-goto-plugin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-cs-goto-plugin') || '';
        openPluginCenter(pid);
      });
    });

    // Account: inline password form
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

    // OIDC actions
    contentEl.querySelector('#btnCopyOidc')?.addEventListener('click', () => {
      copyText(oidcEnvExample, '已复制 OIDC 环境变量模板');
    });
    contentEl.querySelector('#btnToggleOidc')?.addEventListener('click', () => {
      oidcOpen = !oidcOpen;
      renderContent();
    });

    // Export config JSON
    contentEl.querySelector('#btnExportConfig')?.addEventListener('click', async () => {
      try {
        const exported = await apiGet('/api/export-config');
        const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `homenet-hub-export-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('已导出脱敏配置备份文件', 'ok');
      } catch (err) {
        toast(err?.message || '导出配置失败', 'danger');
      }
    });

    // Jump to full Audit Logs center
    contentEl.querySelector('#btnGoAuditLogs')?.addEventListener('click', () => {
      if (typeof onClose === 'function') onClose();
      if (typeof ctx.navigate === 'function') {
        ctx.navigate('logs', { tab: 'audits' });
      } else if (typeof ctx.store?.navigate === 'function') {
        ctx.store.navigate('logs', { tab: 'audits' });
      } else {
        window.location.hash = '#/logs';
      }
    });

    // Backup & Safe Restore Center bindings
    contentEl.querySelector('#btnRetryBackupStatus')?.addEventListener('click', () => {
      fetchBackupStatus();
    });
    contentEl.querySelector('#btnRefreshBackup')?.addEventListener('click', () => {
      fetchBackupStatus({ silent: true });
    });

    contentEl.querySelector('#bkSnapLabel')?.addEventListener('input', (e) => {
      snapLabel = e.target.value;
    });
    contentEl.querySelector('#bkEncryptToggle')?.addEventListener('change', (e) => {
      snapEncrypt = Boolean(e.target.checked);
      if (!snapEncrypt) {
        snapPassphrase = '';
        snapPassVisible = false;
      }
      renderContent({ preserveScroll: true });
      if (snapEncrypt) hostEl.querySelector('#bkSnapPassphrase')?.focus();
    });
    contentEl.querySelector('#bkSnapPassphrase')?.addEventListener('input', (e) => {
      snapPassphrase = e.target.value;
    });
    contentEl.querySelector('#btnToggleSnapPassVis')?.addEventListener('click', () => {
      snapPassVisible = !snapPassVisible;
      const input = contentEl.querySelector('#bkSnapPassphrase');
      const btn = contentEl.querySelector('#btnToggleSnapPassVis');
      if (input) input.type = snapPassVisible ? 'text' : 'password';
      if (btn) {
        btn.textContent = snapPassVisible ? '隐藏' : '显示';
        btn.setAttribute('aria-label', snapPassVisible ? '隐藏口令' : '显示口令');
      }
    });
    contentEl.querySelector('#bkCreateSnapForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      handleCreateSnapshot(false);
    });
    contentEl.querySelector('#btnCreateDownloadSnap')?.addEventListener('click', () => {
      handleCreateSnapshot(true);
    });

    // Schedule controls
    contentEl.querySelector('#bkScheduleEnabled')?.addEventListener('change', (e) => {
      scheduleDraft.enabled = Boolean(e.target.checked);
      contentEl.querySelector('#bkScheduleFields')?.classList.toggle('is-dimmed', !scheduleDraft.enabled);
    });
    contentEl.querySelector('#bkScheduleFreq')?.addEventListener('change', (e) => {
      scheduleDraft.frequency = e.target.value;
    });
    contentEl.querySelector('#bkScheduleHour')?.addEventListener('change', (e) => {
      scheduleDraft.hour = Number(e.target.value);
    });
    contentEl.querySelector('#bkScheduleRetention')?.addEventListener('input', (e) => {
      scheduleDraft.retentionCount = e.target.value;
    });
    contentEl.querySelector('#bkScheduleForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSaveSchedule();
    });

    // Upload snapshot to restore
    const uploadInput = contentEl.querySelector('#bkUploadFileInput');
    contentEl.querySelector('#btnUploadRestore')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      uploadInput.value = '';
      if (file) handleUploadRestoreFile(file);
    });

    // Snapshot row actions
    contentEl.querySelectorAll('[data-bk-download]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-bk-download');
        const fname = btn.getAttribute('data-bk-filename') || '';
        triggerSnapshotDownload(id, fname);
        toast('正在下载快照归档文件…', 'info');
      });
    });
    contentEl.querySelectorAll('[data-bk-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-bk-restore');
        if (id) openSnapshotRestorePreview(id);
      });
    });
    contentEl.querySelectorAll('[data-bk-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingDeleteId = btn.getAttribute('data-bk-del');
        renderContent({ preserveScroll: true });
      });
    });
    contentEl.querySelectorAll('[data-bk-del-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingDeleteId = null;
        renderContent({ preserveScroll: true });
      });
    });
    contentEl.querySelectorAll('[data-bk-del-confirm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-bk-del-confirm');
        if (id) handleDeleteSnapshot(id);
      });
    });

    // Inline Safe Restore panel controls
    const closeRestorePanel = () => {
      if (restoreState?.restoring) return;
      restoreState = null;
      renderContent({ preserveScroll: true });
    };
    contentEl.querySelector('#btnCloseRestorePanel')?.addEventListener('click', closeRestorePanel);
    contentEl.querySelector('#btnCancelRestore')?.addEventListener('click', closeRestorePanel);
    contentEl.querySelector('#bkRestorePassInput')?.addEventListener('input', (e) => {
      if (restoreState) restoreState.passphrase = e.target.value;
    });
    contentEl.querySelector('#btnToggleRestorePassVis')?.addEventListener('click', () => {
      if (!restoreState) return;
      restoreState.passVisible = !restoreState.passVisible;
      const input = contentEl.querySelector('#bkRestorePassInput');
      const btn = contentEl.querySelector('#btnToggleRestorePassVis');
      if (input) input.type = restoreState.passVisible ? 'text' : 'password';
      if (btn) {
        btn.textContent = restoreState.passVisible ? '隐藏' : '显示';
        btn.setAttribute('aria-label', restoreState.passVisible ? '隐藏口令' : '显示口令');
      }
    });
    contentEl.querySelector('#bkRestorePassForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!restoreState) return;
      const val = contentEl.querySelector('#bkRestorePassInput')?.value || '';
      if (!val) {
        toast('请输入快照解密口令', 'warn');
        contentEl.querySelector('#bkRestorePassInput')?.focus();
        return;
      }
      runRestorePreview({ passphrase: val });
    });
    contentEl.querySelector('#btnCopyRestoreHash')?.addEventListener('click', () => {
      const fullSha = restoreState?.preview?.sha256 || restoreState?.snapshotMeta?.sha256;
      if (fullSha) copyText(fullSha, '已复制完整 SHA-256 校验值');
    });
    contentEl.querySelector('#bkRestoreConfirmCheck')?.addEventListener('change', (e) => {
      if (!restoreState) return;
      restoreState.confirmed = Boolean(e.target.checked);
      const execBtn = contentEl.querySelector('#btnExecRestore');
      if (execBtn) execBtn.disabled = !restoreState.confirmed || restoreState.restoring;
    });
    contentEl.querySelector('#btnExecRestore')?.addEventListener('click', () => {
      handleExecuteRestore();
    });
  }

  function cleanupGatewayPanel() {
    gatewayLoadSeq += 1;
    gatewayMounted = false;
    if (typeof gatewayCleanup === 'function') {
      try {
        gatewayCleanup();
      } catch {
        // ignore cleanup errors
      }
      gatewayCleanup = null;
    }
  }

  function mountGatewayTab(contentEl) {
    if (gatewayMounted) return;
    cleanupGatewayPanel();
    const seq = ++gatewayLoadSeq;
    gatewayMounted = true;
    contentEl.innerHTML = renderLoadingHtml();
    import(resolveComponentImportUrl('../components/model-gateway-panel.js', '/js/components/model-gateway-panel.js'))
      .then((mod) => {
        if (destroyed || activeTab !== 'model-gateway' || seq !== gatewayLoadSeq) return;
        if (typeof mod.ensureModelGatewayStyles === 'function') {
          mod.ensureModelGatewayStyles();
        }
        if (typeof mod.renderModelGatewayPanel === 'function') {
          gatewayCleanup = mod.renderModelGatewayPanel(contentEl, ctx);
        }
      })
      .catch((err) => {
        if (destroyed || activeTab !== 'model-gateway' || seq !== gatewayLoadSeq) return;
        gatewayMounted = false;
        contentEl.innerHTML = emptyStateHtml({
          title: '模型网关模块加载失败',
          desc: err?.message || '无法加载模型网关组件',
          actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnRetryGatewayMod">重试加载</button>`,
        });
        contentEl.querySelector('#btnRetryGatewayMod')?.addEventListener('click', () => mountGatewayTab(contentEl));
      });
  }

  function renderContent({ preserveScroll = false } = {}) {
    if (destroyed) return;
    const section = SECTIONS.find((s) => s.id === activeTab) || SECTIONS[0];

    // Sync nav active state
    hostEl.querySelectorAll('[data-cs-tab]').forEach((btn) => {
      const isCur = btn.getAttribute('data-cs-tab') === activeTab;
      btn.classList.toggle('active', isCur);
      btn.setAttribute('aria-selected', String(isCur));
    });

    const titleEl = hostEl.querySelector('#csActiveTitle');
    const descEl = hostEl.querySelector('#csActiveDesc');
    if (titleEl) titleEl.textContent = section.label;
    if (descEl) {
      descEl.textContent = section.desc || '';
      descEl.hidden = !section.desc;
    }

    const footEl = hostEl.querySelector('#csNavFoot');
    if (footEl && settingsData?.system) {
      const ver = settingsData.system.version || authState.app?.version || '1.0.0';
      footEl.textContent = `v${ver} · ${formatUptime(settingsData.system.uptimeSec)}`;
    }

    const contentEl = hostEl.querySelector('#csContentBody');
    if (!contentEl) return;

    contentEl.classList.toggle('is-gateway-pane', activeTab === 'model-gateway');

    if (activeTab === 'model-gateway') {
      mountGatewayTab(contentEl);
      return;
    }

    cleanupGatewayPanel();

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
    if (activeTab === 'account') html = renderAccountSection();
    else if (activeTab === 'system') html = renderSystemSection();
    else if (activeTab === 'backup') html = renderBackupSection();

    contentEl.innerHTML = html;
    contentEl.scrollTop = prevScroll;
    bindActiveContent(contentEl);
  }

  function renderShell() {
    const section = SECTIONS.find((s) => s.id === activeTab) || SECTIONS[0];
    hostEl.innerHTML = `
      <div class="codex-settings-modal ${isModal ? '' : 'is-embedded'}" role="${isModal ? 'dialog' : 'region'}" ${isModal ? 'aria-modal="true"' : ''} aria-label="系统设置">
        <aside class="codex-settings-nav" aria-label="设置分类">
          <div class="codex-settings-nav-head">
            <span class="codex-settings-nav-title">系统设置</span>
          </div>
          <div class="codex-settings-nav-list" role="tablist" aria-orientation="vertical">
            ${SECTIONS.map(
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
            ).join('')}
          </div>
          <div style="padding:10px 10px 4px;margin-top:auto;">
            <button
              type="button"
              class="btn btn-tonal btn-sm"
              id="btnSettingsGoPlugins"
              style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:6px;"
            >
              <span>🧩 插件配置中心</span>
              <span aria-hidden="true">↗</span>
            </button>
          </div>
          <div class="codex-settings-nav-foot mono" id="csNavFoot">Kuro Hub</div>
        </aside>

        <div class="codex-settings-main">
          <header class="codex-settings-header">
            <div class="codex-settings-header-text">
              <h2 class="codex-settings-title" id="csActiveTitle">${esc(section.label)}</h2>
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

    hostEl.querySelectorAll('[data-cs-tab]').forEach((btn) => {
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
        if (activeTab === 'backup' && !backupLoaded && !backupLoading) {
          fetchBackupStatus();
        }
      });
    });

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
      const [settingsRes, pluginsRes, pluginHealthRes, runtimeHealthRes] = await Promise.allSettled([
        apiGet('/api/settings'),
        apiGet('/api/plugins'),
        apiGet('/api/plugins/health'),
        apiGet('/api/health/plugins'),
      ]);
      if (destroyed) return;
      if (settingsRes.status !== 'fulfilled') {
        throw settingsRes.reason;
      }
      settingsData = settingsRes.value || {};
      if (pluginsRes.status === 'fulfilled' && Array.isArray(pluginsRes.value?.plugins)) {
        pluginsList = pluginsRes.value.plugins;
      } else {
        pluginsList = [];
      }
      pluginHealthById =
        pluginHealthRes.status === 'fulfilled' && pluginHealthRes.value?.byId && typeof pluginHealthRes.value.byId === 'object'
          ? pluginHealthRes.value.byId
          : {};
      runtimeHealthById =
        runtimeHealthRes.status === 'fulfilled' && runtimeHealthRes.value?.plugins && typeof runtimeHealthRes.value.plugins === 'object'
          ? runtimeHealthRes.value.plugins
          : {};
      pluginsLoaded = true;
      loaded = true;
      renderContent();
      if (activeTab === 'backup' && !backupLoaded && !backupLoading) {
        fetchBackupStatus();
      }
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
    cleanupGatewayPanel();
    window.removeEventListener('homenet:theme-change', onThemeChange);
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
    initialTab: '',
  });
}
