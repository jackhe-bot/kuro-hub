/**
 * Kuro Hub — 密钥库 · 安全守卫托管 (#/agent-vault)
 * - AES-256-GCM 本地加密托管，对话流与模型上下文全程零明文
 * - 密钥清单：搜索、分类筛选、一键复制 vault://<keyName>、15 秒限时查看明文、新增/更新/删除
 * - 密钥访问审计日志：记录角色/系统租约读取、存入、临时查看与删除轨迹（零明文）
 */

import { apiDelete, apiGet, apiPost } from '../api.js';
import {
  closeModal,
  confirmAction,
  esc,
  fmtDate,
  fmtRelative,
  openModal,
  renderViewLoadingStageHtml,
  toast,
} from '../components.js';

const REVEAL_TTL_MS = 15000;

const VAULT_ICONS = Object.freeze({
  shieldLock: `<svg class="ac-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><rect width="8" height="6" x="8" y="10.5" rx="1.2"/><path d="M10 10.5V9a2 2 0 1 1 4 0v1.5"/></svg>`,
  lock: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/><circle cx="12" cy="16" r="1"/></svg>`,
  key: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>`,
  plus: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>`,
  refresh: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`,
  search: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`,
  copy: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`,
  eye: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>`,
  edit: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`,
  trash: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
  server: `<svg class="ac-ico" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>`,
  clock: `<svg class="ac-ico" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  audit: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M9 13h6"/><path d="M9 17h4"/></svg>`,
});

const CATEGORY_FILTERS = Object.freeze([
  { id: 'all', label: '全部' },
  { id: 'api_key', label: 'API Key' },
  { id: 'token', label: 'Token' },
  { id: 'password', label: '密码' },
  { id: 'ssh', label: 'SSH' },
  { id: 'other', label: '其他' },
]);

const CATEGORY_META = Object.freeze({
  api_key: { label: 'API Key', cls: 'is-blue' },
  token: { label: 'Token', cls: 'is-indigo' },
  password: { label: '密码', cls: 'is-amber' },
  ssh: { label: 'SSH', cls: 'is-green' },
  other: { label: '其他', cls: 'is-slate' },
});

const AUDIT_FILTERS = Object.freeze([
  { id: 'all', label: '全部记录' },
  { id: 'write', label: '存入 / 更新' },
  { id: 'read', label: '租约读取' },
  { id: 'reveal', label: '临时查看' },
  { id: 'delete', label: '删除' },
  { id: 'request', label: '采集请求' },
]);

function normalizeCategory(raw) {
  const v = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!v) return 'other';
  if (v === 'api_key' || v === 'apikey' || v === 'api' || v === 'key') return 'api_key';
  if (v === 'token' || v === 'bearer' || v === 'pat' || v === 'access_token' || v === 'oauth') return 'token';
  if (v === 'password' || v === 'pass' || v === 'pwd' || v === 'login' || v === 'credential') return 'password';
  if (v === 'ssh' || v === 'ssh_key' || v === 'private_key' || v === 'pem') return 'ssh';
  return 'other';
}

function formatSshMetaChip(secret) {
  if (!secret || normalizeCategory(secret.category) !== 'ssh') return '';
  const meta = secret.sshMeta && typeof secret.sshMeta === 'object' ? secret.sshMeta : null;
  if (!meta) return '';
  const authType = String(meta.authType || '').trim().toLowerCase() === 'private_key' ? 'private_key' : 'password';
  const authLabel = authType === 'private_key' ? 'SSH 私钥' : '账号密码';
  const user = String(meta.username || '').trim();
  const host = String(secret.targetHost || meta.host || '').trim();
  const portNum = Number(meta.port);
  const port = Number.isFinite(portNum) && portNum > 0 && portNum <= 65535 ? Math.floor(portNum) : 22;
  let target = '';
  if (user && host) {
    target = `${user}@${host}:${port}`;
  } else if (user) {
    target = port !== 22 ? `${user}:${port}` : user;
  } else if (host) {
    target = `${host}:${port}`;
  }
  const parts = [authLabel];
  if (target) parts.push(target);
  if (authType === 'private_key' && meta.hasPassphrase) parts.push('+口令');
  return parts.join(' · ');
}

function getSourceMeta(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v.includes('chat') || v.includes('request') || v.includes('capture') || v.includes('dialog')) {
    return { label: '对话安全采集', cls: 'is-green' };
  }
  if (v.includes('note') || v.includes('migrat')) {
    return { label: '随手记迁移', cls: 'is-indigo' };
  }
  if (v.includes('import') || v.includes('sync') || v.includes('env')) {
    return { label: '系统导入', cls: 'is-slate' };
  }
  return { label: '手动录入', cls: 'is-slate' };
}

function getAuditActionMeta(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v.includes('reveal') || v.includes('view')) {
    return { label: '临时查看', group: 'reveal', cls: 'is-amber' };
  }
  if (v.includes('delete') || v.includes('remove') || v.includes('purge')) {
    return { label: '删除密钥', group: 'delete', cls: 'is-danger' };
  }
  if (v.includes('cancel')) {
    return { label: '取消采集', group: 'request', cls: 'is-slate' };
  }
  if (v.includes('request')) {
    return { label: '发起采集', group: 'request', cls: 'is-indigo' };
  }
  if (v.includes('fulfill') || v.includes('create') || v.includes('set') || v.includes('put') || v.includes('store') || v.includes('update') || v.includes('write') || v.includes('migrat')) {
    return { label: v.includes('fulfill') ? '对话安全入库' : '加密存入', group: 'write', cls: 'is-green' };
  }
  if (v.includes('lease') || v.includes('read') || v.includes('inject') || v.includes('use') || v.includes('resolve') || v.includes('get')) {
    return { label: '租约读取', group: 'read', cls: 'is-blue' };
  }
  return { label: raw || '访问', group: 'read', cls: 'is-slate' };
}

function getRiskMeta(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'critical' || v === 'high') return { label: v === 'critical' ? '极高风险' : '高风险', cls: 'is-danger' };
  if (v === 'medium' || v === 'warn') return { label: '中风险', cls: 'is-amber' };
  if (v === 'low') return { label: '低风险', cls: 'is-green' };
  return null;
}

async function copyText(text, successMsg = '已复制到剪贴板') {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      toast(successMsg, 'ok');
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.value = '';
    ta.remove();
    if (ok) {
      toast(successMsg, 'ok');
      return true;
    }
  } catch {
    // ignore
  }
  toast('复制失败，请手动选中复制', 'warn');
  return false;
}

export async function renderView(hostEl) {
  let destroyed = false;
  let activeTab = 'secrets'; // 'secrets' | 'audit'
  let loadingSecrets = true;
  let loadingAudit = false;
  let loadError = '';
  let auditError = '';

  let secrets = [];
  let auditLogs = [];

  let searchQuery = '';
  let categoryFilter = 'all';
  let auditSearchQuery = '';
  let auditActionFilter = 'all';

  // keyName -> { value, passphrase, expiresAt } (never persisted, auto-wiped at 15s and on unmount)
  const revealedMap = new Map();
  const revealingKeys = new Set();
  const deletingKeys = new Set();
  let revealTickTimer = null;

  function wipeRevealedKey(keyName, { rerender = true } = {}) {
    if (!revealedMap.has(keyName)) return;
    const entry = revealedMap.get(keyName);
    if (entry) {
      entry.value = '';
      entry.passphrase = '';
    }
    revealedMap.delete(keyName);
    if (revealedMap.size === 0 && revealTickTimer) {
      clearInterval(revealTickTimer);
      revealTickTimer = null;
    }
    if (rerender && !destroyed) {
      render({ preserveFocus: true });
    }
  }

  function wipeAllRevealed() {
    for (const entry of revealedMap.values()) {
      if (entry) {
        entry.value = '';
        entry.passphrase = '';
      }
    }
    revealedMap.clear();
    if (revealTickTimer) {
      clearInterval(revealTickTimer);
      revealTickTimer = null;
    }
  }

  function ensureRevealTicker() {
    if (revealTickTimer || destroyed) return;
    revealTickTimer = setInterval(() => {
      if (destroyed) {
        wipeAllRevealed();
        return;
      }
      const now = Date.now();
      let expiredAny = false;
      for (const [k, entry] of revealedMap.entries()) {
        const remainMs = entry.expiresAt - now;
        if (remainMs <= 0) {
          entry.value = '';
          entry.passphrase = '';
          revealedMap.delete(k);
          expiredAny = true;
        } else {
          const remainSec = Math.ceil(remainMs / 1000);
          const badge = hostEl.querySelector(`[data-vault-countdown="${CSS.escape(k)}"]`);
          if (badge) {
            badge.textContent = `${remainSec}s 后自动隐藏`;
          }
        }
      }
      if (revealedMap.size === 0 && revealTickTimer) {
        clearInterval(revealTickTimer);
        revealTickTimer = null;
      }
      if (expiredAny && !destroyed) {
        render({ preserveFocus: true });
      }
    }, 300);
  }

  async function fetchSecrets({ silent = false } = {}) {
    if (!silent) {
      loadingSecrets = true;
      loadError = '';
      render({ preserveFocus: true });
    }
    try {
      const res = await apiGet('/api/vault/secrets');
      if (destroyed) return;
      secrets = Array.isArray(res?.secrets) ? res.secrets : [];
      loadError = '';
    } catch (err) {
      if (destroyed) return;
      loadError = err?.message || '加载密钥库失败';
      if (!silent) toast(loadError, 'danger');
    } finally {
      loadingSecrets = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function fetchAudit({ silent = false } = {}) {
    if (!silent) {
      loadingAudit = true;
      auditError = '';
      render({ preserveFocus: true });
    }
    try {
      const res = await apiGet('/api/vault/audit');
      if (destroyed) return;
      auditLogs = Array.isArray(res?.logs) ? res.logs : [];
      auditError = '';
    } catch (err) {
      if (destroyed) return;
      auditError = err?.message || '加载访问审计日志失败';
      if (!silent) toast(auditError, 'danger');
    } finally {
      loadingAudit = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleRevealToggle(keyName) {
    if (!keyName || revealingKeys.has(keyName)) return;
    if (revealedMap.has(keyName)) {
      wipeRevealedKey(keyName, { rerender: true });
      return;
    }
    revealingKeys.add(keyName);
    render({ preserveFocus: true });
    try {
      const res = await apiPost(`/api/vault/secrets/${encodeURIComponent(keyName)}/reveal`, {});
      if (destroyed) return;
      const plain =
        typeof res?.value === 'string'
          ? res.value
          : typeof res?.secret?.value === 'string'
            ? res.secret.value
            : '';
      const passphrase =
        typeof res?.passphrase === 'string'
          ? res.passphrase
          : typeof res?.secret?.passphrase === 'string'
            ? res.secret.passphrase
            : '';
      if (!plain) {
        toast('未获取到密钥明文内容', 'warn');
        return;
      }
      revealedMap.set(keyName, {
        value: plain,
        passphrase,
        expiresAt: Date.now() + REVEAL_TTL_MS,
      });
      ensureRevealTicker();
      fetchAudit({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '临时查看密钥失败', 'danger');
    } finally {
      revealingKeys.delete(keyName);
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleDeleteSecret(secret) {
    if (!secret?.keyName || deletingKeys.has(secret.keyName)) return;
    const confirmed = await confirmAction({
      title: '删除托管密钥',
      message: `确定要永久删除密钥「${secret.label || secret.keyName}」（vault://${secret.keyName}）吗？删除后，引用该凭据的自动化任务或角色工具将无法继续租约使用。`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!confirmed || destroyed) return;

    deletingKeys.add(secret.keyName);
    wipeRevealedKey(secret.keyName, { rerender: false });
    render({ preserveFocus: true });
    try {
      await apiDelete(`/api/vault/secrets/${encodeURIComponent(secret.keyName)}`);
      if (destroyed) return;
      toast(`已删除密钥 vault://${secret.keyName}`, 'ok');
      await Promise.all([fetchSecrets({ silent: true }), fetchAudit({ silent: true })]);
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除密钥失败', 'danger');
    } finally {
      deletingKeys.delete(secret.keyName);
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  function openSecretModal(existing = null) {
    const isEdit = Boolean(existing && existing.keyName);
    const initCat = normalizeCategory(existing?.category || 'api_key');
    let currentCat = initCat;
    let sshAuthType = existing?.sshMeta?.authType === 'private_key' ? 'private_key' : 'password';
    let useMultiline = false;
    let showPlain = false;
    let submitting = false;

    let draftHost = String(existing?.targetHost || existing?.sshMeta?.host || '').trim();
    const initPortNum = Number(existing?.sshMeta?.port);
    let draftPort = Number.isFinite(initPortNum) && initPortNum > 0 && initPortNum <= 65535 ? Math.floor(initPortNum) : 22;
    let draftUser = String(existing?.sshMeta?.username || '').trim();

    const renderCredentialSectionHtml = () => {
      if (currentCat === 'ssh') {
        const isKeyMode = sshAuthType === 'private_key';
        return `
          <div class="ac-vault-ssh-panel">
            <div class="ac-vault-ssh-mode-bar" role="tablist" aria-label="SSH 登录方式">
              <button
                type="button"
                role="tab"
                aria-selected="${!isKeyMode ? 'true' : 'false'}"
                class="ac-vault-ssh-mode-btn ${!isKeyMode ? 'is-active' : ''}"
                data-vault-modal-ssh-mode="password"
              >账号密码登录</button>
              <button
                type="button"
                role="tab"
                aria-selected="${isKeyMode ? 'true' : 'false'}"
                class="ac-vault-ssh-mode-btn ${isKeyMode ? 'is-active' : ''}"
                data-vault-modal-ssh-mode="private_key"
              >SSH 私钥登录</button>
            </div>

            <div class="ac-vault-ssh-conn-grid">
              <label class="ac-vault-ssh-field">
                <span>主机地址</span>
                <input
                  type="text"
                  class="ac-input mono"
                  id="acVaultFieldHost"
                  value="${esc(draftHost)}"
                  placeholder="例如：192.168.31.100"
                  spellcheck="false"
                  autocomplete="off"
                />
              </label>
              <label class="ac-vault-ssh-field">
                <span>端口</span>
                <input
                  type="number"
                  min="1"
                  max="65535"
                  class="ac-input mono"
                  id="acVaultFieldPort"
                  value="${esc(String(draftPort || 22))}"
                  placeholder="22"
                  autocomplete="off"
                />
              </label>
              <label class="ac-vault-ssh-field">
                <span>用户名 <span class="ac-vault-req-star">*</span></span>
                <input
                  type="text"
                  class="ac-input mono"
                  id="acVaultFieldUser"
                  value="${esc(draftUser)}"
                  placeholder="例如：root / admin"
                  spellcheck="false"
                  autocomplete="off"
                  required
                />
              </label>
            </div>

            <div class="ac-vault-field">
              <div class="ac-vault-label-row">
                <label class="ac-vault-label" for="acVaultFieldValue">
                  ${isKeyMode ? (isEdit ? '新 SSH 私钥' : 'SSH 私钥') : isEdit ? '新 SSH 登录密码' : 'SSH 登录密码'} <span class="ac-vault-req-star">*</span>
                </label>
                ${
                  isKeyMode
                    ? ''
                    : `<div class="ac-vault-val-tools">
                        <button type="button" class="ac-vault-mini-link" id="acVaultToggleEye">${showPlain ? '隐藏明文' : '显示明文'}</button>
                      </div>`
                }
              </div>
              <div id="acVaultValueWrap">
                ${
                  isKeyMode
                    ? `<textarea
                        class="ac-input mono ac-vault-textarea ac-vault-req-textarea"
                        id="acVaultFieldValue"
                        rows="5"
                        placeholder="粘贴完整 SSH 私钥（-----BEGIN ... PRIVATE KEY-----）"
                        spellcheck="false"
                        autocapitalize="off"
                        autocorrect="off"
                        autocomplete="off"
                        required
                      ></textarea>`
                    : `<input
                        type="${showPlain ? 'text' : 'password'}"
                        class="ac-input mono"
                        id="acVaultFieldValue"
                        placeholder="${isEdit ? '输入新的 SSH 登录密码以更新加密值' : '输入 SSH 登录密码'}"
                        autocomplete="new-password"
                        spellcheck="false"
                        autocapitalize="off"
                        autocorrect="off"
                        required
                      />`
                }
              </div>
            </div>

            ${
              isKeyMode
                ? `<label class="ac-vault-ssh-field">
                    <span>私钥口令 Passphrase（可选）</span>
                    <input
                      type="password"
                      class="ac-input mono"
                      id="acVaultFieldPassphrase"
                      placeholder="如私钥设置了口令可填写，无口令留空"
                      autocomplete="new-password"
                      spellcheck="false"
                      autocapitalize="off"
                      autocorrect="off"
                    />
                  </label>`
                : ''
            }
          </div>
        `;
      }

      return `
        <div class="ac-vault-field">
          <div class="ac-vault-label-row">
            <label class="ac-vault-label" for="acVaultFieldValue">
              ${isEdit ? '新密钥值' : '密钥值'} <span class="ac-vault-req-star">*</span>
            </label>
            <div class="ac-vault-val-tools">
              <button type="button" class="ac-vault-mini-link" id="acVaultToggleMultiline">${useMultiline ? '单行密文框' : '多行模式'}</button>
              <button type="button" class="ac-vault-mini-link" id="acVaultToggleEye" ${useMultiline ? 'style="display:none;"' : ''}>${showPlain ? '隐藏明文' : '显示明文'}</button>
            </div>
          </div>
          <div id="acVaultValueWrap">
            ${
              useMultiline
                ? `<textarea class="ac-input mono ac-vault-textarea" id="acVaultFieldValue" rows="4" placeholder="粘贴多行凭据内容…" spellcheck="false" autocomplete="off" required></textarea>`
                : `<input type="${showPlain ? 'text' : 'password'}" class="ac-input mono" id="acVaultFieldValue" placeholder="${
                    isEdit ? '输入新的密钥明文以更新加密值' : '输入或粘贴敏感凭据明文'
                  }" autocomplete="new-password" spellcheck="false" autocapitalize="off" autocorrect="off" required />`
            }
          </div>
        </div>

        <div class="ac-vault-field">
          <label class="ac-vault-label" for="acVaultFieldHost">目标主机 / 作用域（可选）</label>
          <input
            type="text"
            class="ac-input mono"
            id="acVaultFieldHost"
            value="${esc(draftHost)}"
            placeholder="例如：api.openai.com / 192.168.1.12 / github.com"
            spellcheck="false"
            autocomplete="off"
          />
        </div>
      `;
    };

    const modalHtml = `
      <form class="ac-vault-modal-form" id="acVaultModalForm" autocomplete="off">
        <div class="ac-vault-form-notice">
          <span class="ac-vault-form-notice-ico" aria-hidden="true">${VAULT_ICONS.lock}</span>
          <span>凭据将在服务端使用 <strong>AES-256-GCM</strong> 加密落盘，不会写入任何对话消息或提示词上下文。</span>
        </div>

        <div class="ac-vault-field">
          <label class="ac-vault-label" for="acVaultFieldKey">
            键名 <span class="ac-vault-req-star">*</span>
            <span class="ac-vault-key-preview mono" id="acVaultKeyPreview">vault://${esc(existing?.keyName || 'my_secret_key')}</span>
          </label>
          <input
            type="text"
            class="ac-input mono"
            id="acVaultFieldKey"
            value="${esc(existing?.keyName || '')}"
            placeholder="例如：openai_api_key / prod_db_password"
            spellcheck="false"
            autocapitalize="off"
            autocomplete="off"
            ${isEdit ? 'readonly' : 'required'}
          />
          <div class="ac-vault-field-hint">${
            isEdit ? '键名创建后不可更改，提交新密钥值将原地安全覆盖加密密文。' : '仅使用英文字母、数字、下划线、短横线或点号，供安全守卫通过 vault://<键名> 引用。'
          }</div>
        </div>

        <div class="ac-vault-field-grid">
          <div class="ac-vault-field">
            <label class="ac-vault-label" for="acVaultFieldLabel">中文名称</label>
            <input
              type="text"
              class="ac-input"
              id="acVaultFieldLabel"
              value="${esc(existing?.label || '')}"
              placeholder="例如：OpenAI 生产密钥"
              autocomplete="off"
            />
          </div>
          <div class="ac-vault-field">
            <label class="ac-vault-label" for="acVaultFieldCategory">分类</label>
            <select class="ac-input" id="acVaultFieldCategory">
              <option value="api_key" ${initCat === 'api_key' ? 'selected' : ''}>API Key</option>
              <option value="token" ${initCat === 'token' ? 'selected' : ''}>Token</option>
              <option value="password" ${initCat === 'password' ? 'selected' : ''}>密码</option>
              <option value="ssh" ${initCat === 'ssh' ? 'selected' : ''}>SSH</option>
              <option value="other" ${initCat === 'other' ? 'selected' : ''}>其他</option>
            </select>
          </div>
        </div>

        <div id="acVaultCredentialSection">
          ${renderCredentialSectionHtml()}
        </div>

        <div class="ac-vault-field">
          <label class="ac-vault-label" for="acVaultFieldDesc">用途备注（可选）</label>
          <input
            type="text"
            class="ac-input"
            id="acVaultFieldDesc"
            value="${esc(existing?.description || '')}"
            placeholder="简要说明该凭据的授权用途与权限边界（禁止填明文）"
            autocomplete="off"
          />
        </div>

        <div class="ac-vault-modal-foot">
          <button type="button" class="ac-btn subtle" id="acVaultModalCancel">取消</button>
          <button type="submit" class="ac-btn primary" id="acVaultModalSubmit">
            ${VAULT_ICONS.lock}
            <span>${isEdit ? '加密更新密钥' : '加密存入密钥库'}</span>
          </button>
        </div>
      </form>
    `;

    openModal({
      title: isEdit ? `更新密钥 · ${existing.label || existing.keyName}` : '新增托管密钥',
      subtitle: isEdit ? `vault://${existing.keyName}` : '由安全守卫加密托管，支持在对话与工具执行中零明文引用',
      width: 520,
      contentHtml: modalHtml,
      onMount(bodyEl, { close }) {
        const form = bodyEl.querySelector('#acVaultModalForm');
        const keyInput = bodyEl.querySelector('#acVaultFieldKey');
        const keyPreview = bodyEl.querySelector('#acVaultKeyPreview');
        const catSelect = bodyEl.querySelector('#acVaultFieldCategory');
        const credSection = bodyEl.querySelector('#acVaultCredentialSection');
        const cancelBtn = bodyEl.querySelector('#acVaultModalCancel');
        const submitBtn = bodyEl.querySelector('#acVaultModalSubmit');

        const getValueEl = () => bodyEl.querySelector('#acVaultFieldValue');
        const getPassphraseEl = () => bodyEl.querySelector('#acVaultFieldPassphrase');

        const snapshotSharedDrafts = () => {
          const hostEl = bodyEl.querySelector('#acVaultFieldHost');
          const portEl = bodyEl.querySelector('#acVaultFieldPort');
          const userEl = bodyEl.querySelector('#acVaultFieldUser');
          if (hostEl) draftHost = String(hostEl.value || '').trim();
          if (portEl) {
            const p = Number(portEl.value);
            draftPort = Number.isFinite(p) && p >= 1 && p <= 65535 ? Math.floor(p) : 22;
          }
          if (userEl) draftUser = String(userEl.value || '').trim();
        };

        const bindCredentialSectionControls = () => {
          credSection?.querySelectorAll('[data-vault-modal-ssh-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const nextMode = btn.getAttribute('data-vault-modal-ssh-mode') === 'private_key' ? 'private_key' : 'password';
              if (nextMode === sshAuthType) return;
              snapshotSharedDrafts();
              const prevValEl = getValueEl();
              const prevPassEl = getPassphraseEl();
              if (prevValEl) prevValEl.value = '';
              if (prevPassEl) prevPassEl.value = '';
              sshAuthType = nextMode;
              showPlain = false;
              rebuildCredentialSection({ preserveValue: false, focusValue: true });
            });
          });

          const toggleMultiBtn = credSection?.querySelector('#acVaultToggleMultiline');
          toggleMultiBtn?.addEventListener('click', () => {
            snapshotSharedDrafts();
            useMultiline = !useMultiline;
            rebuildCredentialSection({ preserveValue: true, focusValue: true });
          });

          const toggleEyeBtn = credSection?.querySelector('#acVaultToggleEye');
          toggleEyeBtn?.addEventListener('click', () => {
            showPlain = !showPlain;
            const el = getValueEl();
            if (el && el.tagName === 'INPUT') {
              el.type = showPlain ? 'text' : 'password';
            }
            toggleEyeBtn.textContent = showPlain ? '隐藏明文' : '显示明文';
          });
        };

        const rebuildCredentialSection = ({ preserveValue = false, focusValue = false } = {}) => {
          if (!credSection) return;
          const prevVal = preserveValue ? String(getValueEl()?.value || '') : '';
          credSection.innerHTML = renderCredentialSectionHtml();
          bindCredentialSectionControls();
          const nextEl = getValueEl();
          if (nextEl && preserveValue && prevVal) {
            nextEl.value = prevVal;
          }
          if (focusValue && nextEl) {
            nextEl.focus();
          }
        };

        bindCredentialSectionControls();

        keyInput?.addEventListener('input', () => {
          const clean = String(keyInput.value || '').trim();
          if (keyPreview) keyPreview.textContent = `vault://${clean || 'my_secret_key'}`;
        });

        catSelect?.addEventListener('change', () => {
          const nextCat = normalizeCategory(catSelect.value || 'other');
          if (nextCat === currentCat) return;
          snapshotSharedDrafts();
          const wasSsh = currentCat === 'ssh';
          const enteringSsh = nextCat === 'ssh';
          const prevVal = String(getValueEl()?.value || '');
          const prevPassEl = getPassphraseEl();
          if (prevPassEl) prevPassEl.value = '';
          currentCat = nextCat;
          if (enteringSsh || wasSsh) {
            showPlain = false;
            rebuildCredentialSection({
              preserveValue: !enteringSsh || sshAuthType === 'password',
              focusValue: false,
            });
            if (prevVal && (!enteringSsh || sshAuthType === 'password')) {
              const nextEl = getValueEl();
              if (nextEl && !nextEl.value) nextEl.value = prevVal;
            }
          }
        });

        cancelBtn?.addEventListener('click', () => {
          const el = getValueEl();
          const passEl = getPassphraseEl();
          if (el) el.value = '';
          if (passEl) passEl.value = '';
          close();
        });

        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitting) return;
          const keyName = String(keyInput?.value || '').trim();
          const valEl = getValueEl();
          const passEl = getPassphraseEl();
          const label = String(bodyEl.querySelector('#acVaultFieldLabel')?.value || '').trim();
          const category = normalizeCategory(catSelect?.value || 'other');
          const targetHost = String(bodyEl.querySelector('#acVaultFieldHost')?.value || '').trim();
          const description = String(bodyEl.querySelector('#acVaultFieldDesc')?.value || '').trim();

          if (!keyName) {
            toast('请输入密钥键名', 'warn');
            keyInput?.focus();
            return;
          }
          if (!/^[a-zA-Z0-9._:-]{2,96}$/.test(keyName)) {
            toast('键名仅支持 2-96 位字母、数字及 . _ : -', 'warn');
            keyInput?.focus();
            return;
          }

          let payload;
          if (category === 'ssh') {
            const userEl = bodyEl.querySelector('#acVaultFieldUser');
            const portEl = bodyEl.querySelector('#acVaultFieldPort');
            const username = String(userEl?.value || '').trim();
            const portParsed = Number(portEl?.value);
            const port = Number.isFinite(portParsed) && portParsed >= 1 && portParsed <= 65535 ? Math.floor(portParsed) : 22;
            const rawInput = String(valEl?.value || '');
            const secretValue = sshAuthType === 'private_key' ? rawInput.trim() : rawInput;
            const passphrase = sshAuthType === 'private_key' ? String(passEl?.value || '') : '';

            if (!username) {
              toast('请输入 SSH 登录用户名', 'warn');
              userEl?.focus();
              return;
            }
            if (!secretValue) {
              toast(sshAuthType === 'private_key' ? '请粘贴 SSH 私钥内容' : '请输入 SSH 登录密码', 'warn');
              valEl?.focus();
              return;
            }

            payload = {
              keyName,
              label: label || keyName,
              category: 'ssh',
              description,
              targetHost,
              authType: sshAuthType,
              username,
              port,
              value: secretValue,
              ...(sshAuthType === 'password'
                ? { password: secretValue }
                : { privateKey: secretValue, ...(passphrase ? { passphrase } : {}) }),
            };
          } else {
            const secretValue = String(valEl?.value || '').trim();
            if (!secretValue) {
              toast('请输入密钥值', 'warn');
              valEl?.focus();
              return;
            }
            payload = {
              keyName,
              value: secretValue,
              label: label || keyName,
              category,
              description,
              targetHost,
            };
          }

          submitting = true;
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = `<span>加密写入中…</span>`;
          }
          try {
            await apiPost('/api/vault/secrets', payload);
            if (valEl) valEl.value = '';
            if (passEl) passEl.value = '';
            wipeRevealedKey(keyName, { rerender: false });
            close();
            toast(isEdit ? `密钥 vault://${keyName} 已加密更新` : `密钥 vault://${keyName} 已安全入库`, 'ok');
            await Promise.all([fetchSecrets({ silent: true }), fetchAudit({ silent: true })]);
          } catch (err) {
            toast(err?.message || '保存密钥失败', 'danger');
            submitting = false;
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.innerHTML = `${VAULT_ICONS.lock}<span>${isEdit ? '加密更新密钥' : '加密存入密钥库'}</span>`;
            }
          } finally {
            payload.value = '';
            if ('password' in payload) payload.password = '';
            if ('privateKey' in payload) payload.privateKey = '';
            if ('passphrase' in payload) payload.passphrase = '';
          }
        });

        setTimeout(() => {
          (isEdit ? getValueEl() : keyInput)?.focus();
        }, 40);
      },
    });
  }

  function getFilteredSecrets() {
    const q = searchQuery.trim().toLowerCase();
    return secrets.filter((s) => {
      if (!s) return false;
      const normCat = normalizeCategory(s.category);
      if (categoryFilter !== 'all' && normCat !== categoryFilter) return false;
      if (!q) return true;
      const hay = [
        s.keyName,
        `vault://${s.keyName || ''}`,
        s.label,
        s.category,
        s.targetHost,
        s.sshMeta?.username,
        s.sshMeta?.authType,
        s.description,
        s.source,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function getFilteredAuditLogs() {
    const q = auditSearchQuery.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (!log) return false;
      const actMeta = getAuditActionMeta(log.action);
      if (auditActionFilter !== 'all' && actMeta.group !== auditActionFilter) return false;
      if (!q) return true;
      const hay = [
        log.secretKey,
        `vault://${log.secretKey || ''}`,
        log.action,
        actMeta.label,
        log.actorRole,
        log.roomId,
        log.note,
        log.riskLevel,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function renderCategoryCounts() {
    const counts = { all: secrets.length, api_key: 0, token: 0, password: 0, ssh: 0, other: 0 };
    for (const s of secrets) {
      const c = normalizeCategory(s?.category);
      counts[c] = (counts[c] || 0) + 1;
    }
    return counts;
  }

  function renderSecretsPanel() {
    const catCounts = renderCategoryCounts();
    const filtered = getFilteredSecrets();

    const toolbarHtml = `
      <div class="ac-vault-toolbar">
        <div class="ac-vault-search-box">
          <span class="ac-vault-search-ico" aria-hidden="true">${VAULT_ICONS.search}</span>
          <input
            type="search"
            id="acVaultSearch"
            class="ac-vault-search-input"
            value="${esc(searchQuery)}"
            placeholder="搜索键名、中文名称、目标主机或备注…"
            autocomplete="off"
          />
        </div>
        <div class="ac-vault-cat-pills" role="tablist" aria-label="密钥分类筛选">
          ${CATEGORY_FILTERS.map((cat) => {
            const cnt = catCounts[cat.id] ?? 0;
            const active = categoryFilter === cat.id;
            return `
              <button
                type="button"
                role="tab"
                aria-selected="${active ? 'true' : 'false'}"
                class="ac-vault-cat-pill ${active ? 'is-active' : ''}"
                data-vault-cat="${esc(cat.id)}"
              >
                <span>${esc(cat.label)}</span>
                <span class="ac-vault-cat-cnt mono">${cnt}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;

    if (loadingSecrets && secrets.length === 0) {
      return `
        ${toolbarHtml}
        ${renderViewLoadingStageHtml({
          title: '正在加载密钥库',
          subtitle: '同步加密清单与访问审计记录…',
          layout: 'table',
          tone: 'green',
          compact: true,
        })}
      `;
    }

    if (loadError && secrets.length === 0) {
      return `
        ${toolbarHtml}
        <div class="ac-vault-empty is-error">
          <div class="ac-vault-empty-title">密钥库加载失败</div>
          <div class="ac-vault-empty-sub">${esc(loadError)}</div>
          <button type="button" class="ac-btn primary sm" id="acVaultBtnRetry">重新加载</button>
        </div>
      `;
    }

    if (secrets.length === 0) {
      return `
        ${toolbarHtml}
        <div class="ac-vault-empty">
          <div class="ac-vault-empty-ico" aria-hidden="true">${VAULT_ICONS.shieldLock}</div>
          <div class="ac-vault-empty-title">密钥库暂无托管凭据</div>
          <div class="ac-vault-empty-sub">你可以点击右上角「新增密钥」提前录入，或在对话中由安全守卫弹出一次性安全采集卡完成入库。</div>
          <button type="button" class="ac-btn primary sm" data-vault-open-add="1">
            ${VAULT_ICONS.plus}
            <span>新增第一条密钥</span>
          </button>
        </div>
      `;
    }

    if (filtered.length === 0) {
      return `
        ${toolbarHtml}
        <div class="ac-vault-empty">
          <div class="ac-vault-empty-title">未找到匹配的密钥</div>
          <div class="ac-vault-empty-sub">尝试更换搜索关键词或切换全部分类查看。</div>
          <button type="button" class="ac-btn subtle sm" id="acVaultBtnResetFilter">重置筛选</button>
        </div>
      `;
    }

    const cardsHtml = filtered
      .map((s) => {
        const keyName = String(s.keyName || '');
        const vaultRef = `vault://${keyName}`;
        const normCat = normalizeCategory(s.category);
        const catMeta = CATEGORY_META[normCat] || CATEGORY_META.other;
        const srcMeta = getSourceMeta(s.source);
        const revealed = revealedMap.get(keyName) || null;
        const remainSec = revealed ? Math.max(1, Math.ceil((revealed.expiresAt - Date.now()) / 1000)) : 0;
        const isRevealing = revealingKeys.has(keyName);
        const isDeleting = deletingKeys.has(keyName);
        const maskedText = s.maskedPreview || '••••••••';
        const lenHint = Number(s.valueLength) > 0 ? `${Number(s.valueLength)} 字符` : '';
        const sshChipText = normCat === 'ssh' && s.sshMeta ? formatSshMetaChip(s) : '';

        return `
          <article class="ac-vault-card ${revealed ? 'is-revealed' : ''}" data-vault-card="${esc(keyName)}">
            <div class="ac-vault-card-head">
              <div class="ac-vault-card-title-wrap">
                <div class="ac-vault-card-title-row">
                  <span class="ac-vault-card-title">${esc(s.label || keyName)}</span>
                  <span class="ac-vault-badge ${catMeta.cls}">${esc(catMeta.label)}</span>
                  <span class="ac-vault-badge ${srcMeta.cls}">${esc(srcMeta.label)}</span>
                </div>
                <div class="ac-vault-ref-row">
                  <button
                    type="button"
                    class="ac-vault-ref-chip mono"
                    data-vault-copy-ref="${esc(vaultRef)}"
                    title="点击复制引用 ${esc(vaultRef)}"
                  >
                    <span class="ac-vault-ref-ico" aria-hidden="true">${VAULT_ICONS.key}</span>
                    <span>${esc(vaultRef)}</span>
                    <span class="ac-vault-ref-copy" aria-hidden="true">${VAULT_ICONS.copy}</span>
                  </button>
                  ${
                    sshChipText
                      ? `<span class="ac-vault-ssh-chip mono" title="SSH 连接与认证信息">${VAULT_ICONS.server}<span>${esc(sshChipText)}</span></span>`
                      : s.targetHost
                        ? `<span class="ac-vault-host-chip mono" title="目标主机 / 作用域">${VAULT_ICONS.server}<span>${esc(s.targetHost)}</span></span>`
                        : ''
                  }
                </div>
              </div>
              <div class="ac-vault-card-actions">
                <button
                  type="button"
                  class="ac-btn subtle sm ac-vault-act-btn ${revealed ? 'is-active' : ''}"
                  data-vault-reveal="${esc(keyName)}"
                  ${isRevealing || isDeleting ? 'disabled' : ''}
                  title="${revealed ? '立即隐藏并清除明文' : '临时查看明文（15 秒后自动清除隐藏）'}"
                >
                  ${revealed ? VAULT_ICONS.eyeOff : VAULT_ICONS.eye}
                  <span>${isRevealing ? '解密中…' : revealed ? '立即隐藏' : '临时查看'}</span>
                </button>
                <button
                  type="button"
                  class="ac-btn subtle sm ac-vault-act-btn"
                  data-vault-edit="${esc(keyName)}"
                  ${isDeleting ? 'disabled' : ''}
                  title="更新密钥加密值或元信息"
                >
                  ${VAULT_ICONS.edit}
                  <span>更新值</span>
                </button>
                <button
                  type="button"
                  class="ac-btn danger sm ac-vault-act-btn"
                  data-vault-delete="${esc(keyName)}"
                  ${isDeleting ? 'disabled' : ''}
                  title="永久删除此密钥"
                >
                  ${VAULT_ICONS.trash}
                  <span>${isDeleting ? '删除中…' : '删除'}</span>
                </button>
              </div>
            </div>

            ${
              revealed
                ? `
                  <div class="ac-vault-reveal-box">
                    <div class="ac-vault-reveal-head">
                      <span class="ac-vault-reveal-warn">临时明文视图 · 严禁截图或发入对话</span>
                      <span class="ac-vault-reveal-timer mono" data-vault-countdown="${esc(keyName)}">${remainSec}s 后自动隐藏</span>
                    </div>
                    <div class="ac-vault-reveal-body">
                      <code class="ac-vault-reveal-val mono">${esc(revealed.value)}</code>
                      <button
                        type="button"
                        class="ac-btn primary sm"
                        data-vault-copy-plain="${esc(keyName)}"
                        title="复制临时明文"
                      >
                        ${VAULT_ICONS.copy}
                        <span>复制明文</span>
                      </button>
                    </div>
                    ${
                      revealed.passphrase
                        ? `
                          <div class="ac-vault-reveal-body">
                            <span class="ac-vault-mask-label">私钥口令</span>
                            <code class="ac-vault-reveal-val mono">${esc(revealed.passphrase)}</code>
                            <button
                              type="button"
                              class="ac-btn subtle sm"
                              data-vault-copy-passphrase="${esc(keyName)}"
                              title="复制私钥口令"
                            >
                              ${VAULT_ICONS.copy}
                              <span>复制口令</span>
                            </button>
                          </div>
                        `
                        : ''
                    }
                  </div>
                `
                : `
                  <div class="ac-vault-mask-row">
                    <span class="ac-vault-mask-label">掩码预览</span>
                    <code class="ac-vault-mask-val mono">${esc(maskedText)}</code>
                    ${lenHint ? `<span class="ac-vault-mask-len mono">${esc(lenHint)}</span>` : ''}
                  </div>
                `
            }

            ${s.description ? `<div class="ac-vault-card-desc">${esc(s.description)}</div>` : ''}

            <div class="ac-vault-card-foot">
              <span class="ac-vault-time-item" title="${s.lastUsedAt ? esc(fmtDate(s.lastUsedAt)) : '尚未被租约使用'}">
                ${VAULT_ICONS.clock}
                <span>最近使用：${esc(s.lastUsedAt ? fmtRelative(s.lastUsedAt) : '从未')}</span>
              </span>
              <span class="ac-vault-time-sep" aria-hidden="true">·</span>
              <span class="ac-vault-time-item" title="${esc(fmtDate(s.updatedAt || s.createdAt))}">
                <span>更新于 ${esc(fmtRelative(s.updatedAt || s.createdAt))}</span>
              </span>
            </div>
          </article>
        `;
      })
      .join('');

    return `
      ${toolbarHtml}
      <div class="ac-vault-list">
        ${cardsHtml}
      </div>
    `;
  }

  function renderAuditPanel() {
    const filteredLogs = getFilteredAuditLogs();

    const toolbarHtml = `
      <div class="ac-vault-toolbar">
        <div class="ac-vault-search-box">
          <span class="ac-vault-search-ico" aria-hidden="true">${VAULT_ICONS.search}</span>
          <input
            type="search"
            id="acVaultAuditSearch"
            class="ac-vault-search-input"
            value="${esc(auditSearchQuery)}"
            placeholder="搜索密钥键名、角色、房间或操作备注…"
            autocomplete="off"
          />
        </div>
        <div class="ac-vault-cat-pills" role="tablist" aria-label="审计动作筛选">
          ${AUDIT_FILTERS.map((f) => {
            const active = auditActionFilter === f.id;
            return `
              <button
                type="button"
                role="tab"
                aria-selected="${active ? 'true' : 'false'}"
                class="ac-vault-cat-pill ${active ? 'is-active' : ''}"
                data-vault-audit-filter="${esc(f.id)}"
              >${esc(f.label)}</button>
            `;
          }).join('')}
        </div>
      </div>
    `;

    if (loadingAudit && auditLogs.length === 0) {
      return `
        ${toolbarHtml}
        ${renderViewLoadingStageHtml({
          title: '正在加载密钥库',
          subtitle: '同步加密清单与访问审计记录…',
          layout: 'table',
          tone: 'green',
          compact: true,
        })}
      `;
    }

    if (auditError && auditLogs.length === 0) {
      return `
        ${toolbarHtml}
        <div class="ac-vault-empty is-error">
          <div class="ac-vault-empty-title">审计日志加载失败</div>
          <div class="ac-vault-empty-sub">${esc(auditError)}</div>
          <button type="button" class="ac-btn primary sm" id="acVaultBtnAuditRetry">重新加载</button>
        </div>
      `;
    }

    if (filteredLogs.length === 0) {
      return `
        ${toolbarHtml}
        <div class="ac-vault-empty">
          <div class="ac-vault-empty-ico" aria-hidden="true">${VAULT_ICONS.audit}</div>
          <div class="ac-vault-empty-title">${auditLogs.length ? '没有匹配的审计记录' : '暂无密钥访问审计日志'}</div>
          <div class="ac-vault-empty-sub">每一次密钥存入、对话采集、角色租约读取、临时查看与删除都会在此留痕（全程零明文）。</div>
        </div>
      `;
    }

    const rowsHtml = filteredLogs
      .map((log) => {
        const actMeta = getAuditActionMeta(log.action);
        const riskMeta = getRiskMeta(log.riskLevel);
        const keyRef = log.secretKey ? `vault://${log.secretKey}` : '—';
        return `
          <tr>
            <td class="ac-vault-audit-time mono" title="${esc(fmtDate(log.createdAt))}">${esc(fmtDate(log.createdAt))}</td>
            <td><span class="ac-vault-badge ${actMeta.cls}">${esc(actMeta.label)}</span></td>
            <td class="mono ac-vault-audit-key">${esc(keyRef)}</td>
            <td><span class="ac-vault-audit-actor">${esc(log.actorRole || '系统')}</span></td>
            <td>${riskMeta ? `<span class="ac-vault-badge ${riskMeta.cls}">${esc(riskMeta.label)}</span>` : '<span class="muted">—</span>'}</td>
            <td class="ac-vault-audit-note">
              ${log.note ? `<span>${esc(log.note)}</span>` : '<span class="muted">—</span>'}
              ${log.roomId ? `<span class="ac-vault-audit-room mono">${esc(log.roomId)}</span>` : ''}
            </td>
          </tr>
        `;
      })
      .join('');

    return `
      ${toolbarHtml}
      <div class="ac-vault-audit-wrap">
        <table class="ac-vault-audit-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>动作</th>
              <th>密钥引用</th>
              <th>角色 / 主体</th>
              <th>风险等级</th>
              <th>说明 / 关联会话</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }

  function bindEvents() {
    hostEl.querySelector('#acVaultBtnAdd')?.addEventListener('click', () => openSecretModal(null));
    hostEl.querySelectorAll('[data-vault-open-add]').forEach((btn) => {
      btn.addEventListener('click', () => openSecretModal(null));
    });

    hostEl.querySelector('#acVaultBtnRefresh')?.addEventListener('click', () => {
      if (activeTab === 'audit') {
        fetchAudit({ silent: false });
      } else {
        fetchSecrets({ silent: false });
        fetchAudit({ silent: true });
      }
    });

    hostEl.querySelector('#acVaultBtnRetry')?.addEventListener('click', () => fetchSecrets({ silent: false }));
    hostEl.querySelector('#acVaultBtnAuditRetry')?.addEventListener('click', () => fetchAudit({ silent: false }));

    hostEl.querySelectorAll('[data-vault-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-vault-tab') === 'audit' ? 'audit' : 'secrets';
        if (nextTab === activeTab) return;
        activeTab = nextTab;
        render({ preserveFocus: false });
        if (activeTab === 'audit') {
          fetchAudit({ silent: auditLogs.length > 0 });
        }
      });
    });

    const searchInput = hostEl.querySelector('#acVaultSearch');
    searchInput?.addEventListener('input', (e) => {
      searchQuery = e.target.value || '';
      render({ preserveFocus: true });
    });

    const auditSearchInput = hostEl.querySelector('#acVaultAuditSearch');
    auditSearchInput?.addEventListener('input', (e) => {
      auditSearchQuery = e.target.value || '';
      render({ preserveFocus: true });
    });

    hostEl.querySelectorAll('[data-vault-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        categoryFilter = btn.getAttribute('data-vault-cat') || 'all';
        render({ preserveFocus: false });
      });
    });

    hostEl.querySelectorAll('[data-vault-audit-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        auditActionFilter = btn.getAttribute('data-vault-audit-filter') || 'all';
        render({ preserveFocus: false });
      });
    });

    hostEl.querySelector('#acVaultBtnResetFilter')?.addEventListener('click', () => {
      searchQuery = '';
      categoryFilter = 'all';
      render({ preserveFocus: false });
    });

    hostEl.querySelectorAll('[data-vault-copy-ref]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ref = btn.getAttribute('data-vault-copy-ref') || '';
        copyText(ref, `已复制引用 ${ref}`);
      });
    });

    hostEl.querySelectorAll('[data-vault-copy-plain]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const keyName = btn.getAttribute('data-vault-copy-plain') || '';
        const entry = revealedMap.get(keyName);
        if (!entry || !entry.value) {
          toast('临时明文已过期清除，请重新点击查看', 'warn');
          return;
        }
        copyText(entry.value, '已复制密钥明文，请注意剪贴板安全');
      });
    });

    hostEl.querySelectorAll('[data-vault-copy-passphrase]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const keyName = btn.getAttribute('data-vault-copy-passphrase') || '';
        const entry = revealedMap.get(keyName);
        if (!entry || !entry.passphrase) {
          toast('临时明文已过期清除，请重新点击查看', 'warn');
          return;
        }
        copyText(entry.passphrase, '已复制私钥口令，请注意剪贴板安全');
      });
    });

    hostEl.querySelectorAll('[data-vault-reveal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const keyName = btn.getAttribute('data-vault-reveal') || '';
        handleRevealToggle(keyName);
      });
    });

    hostEl.querySelectorAll('[data-vault-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const keyName = btn.getAttribute('data-vault-edit') || '';
        const item = secrets.find((s) => s && s.keyName === keyName);
        if (item) openSecretModal(item);
      });
    });

    hostEl.querySelectorAll('[data-vault-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const keyName = btn.getAttribute('data-vault-delete') || '';
        const item = secrets.find((s) => s && s.keyName === keyName);
        if (item) handleDeleteSecret(item);
      });
    });
  }

  function render({ preserveFocus = false } = {}) {
    if (destroyed) return;
    const activeEl = document.activeElement;
    const prevId =
      preserveFocus &&
      activeEl &&
      hostEl.contains(activeEl) &&
      activeEl.id &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
        ? activeEl.id
        : null;
    const prevSel = prevId && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
    const prevScroll = hostEl.querySelector('.ac-vault-page')?.scrollTop ?? null;

    hostEl.innerHTML = `
      <div class="ac-root ac-root-page ac-root-vault">
        <div class="ac-vault-page">
          <header class="ac-vault-header">
            <div class="ac-vault-header-left">
              <div class="ac-vault-brand-badge" aria-hidden="true">${VAULT_ICONS.shieldLock}</div>
              <div class="ac-vault-header-copy">
                <div class="ac-vault-title-row">
                  <h1 class="ac-vault-title">密钥库 · 安全守卫托管</h1>
                  <span class="ac-vault-enc-pill">${VAULT_ICONS.lock}<span>AES-256-GCM 本地加密</span></span>
                </div>
                <p class="ac-vault-subtitle">敏感凭据仅加密落盘于本机密钥库，对话记录与模型上下文全程零明文，执行时由安全守卫按需租约注入。</p>
              </div>
            </div>
            <div class="ac-vault-header-actions">
              <button type="button" class="ac-btn subtle sm" id="acVaultBtnRefresh" title="刷新密钥与审计记录">
                ${VAULT_ICONS.refresh}
                <span>刷新</span>
              </button>
              <button type="button" class="ac-btn primary sm" id="acVaultBtnAdd">
                ${VAULT_ICONS.plus}
                <span>新增密钥</span>
              </button>
            </div>
          </header>

          <div class="ac-vault-subbar">
            <div class="ac-seg" role="tablist" aria-label="密钥库视图切换">
              <button
                type="button"
                role="tab"
                aria-selected="${activeTab === 'secrets' ? 'true' : 'false'}"
                class="ac-seg-btn ${activeTab === 'secrets' ? 'active' : ''}"
                data-vault-tab="secrets"
              >
                ${VAULT_ICONS.key}
                <span>密钥清单</span>
                <span class="ac-tab-count mono">${secrets.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected="${activeTab === 'audit' ? 'true' : 'false'}"
                class="ac-seg-btn ${activeTab === 'audit' ? 'active' : ''}"
                data-vault-tab="audit"
              >
                ${VAULT_ICONS.audit}
                <span>密钥访问审计日志</span>
                <span class="ac-tab-count mono">${auditLogs.length}</span>
              </button>
            </div>
            <div class="ac-vault-subbar-meta">
              <span class="ac-vault-stat-chip mono">托管密钥 ${secrets.length} 项</span>
              <span class="ac-vault-stat-chip is-safe">明文临时查看 15s 自动清除</span>
            </div>
          </div>

          <section class="ac-vault-body">
            ${activeTab === 'secrets' ? renderSecretsPanel() : renderAuditPanel()}
          </section>
        </div>
      </div>
    `;

    bindEvents();

    const nextScrollEl = hostEl.querySelector('.ac-vault-page');
    if (nextScrollEl && prevScroll !== null) {
      nextScrollEl.scrollTop = prevScroll;
    }

    if (prevId) {
      const el = hostEl.querySelector(`#${CSS.escape(prevId)}`);
      if (el) {
        el.focus();
        if (typeof prevSel === 'number' && typeof el.setSelectionRange === 'function') {
          try {
            el.setSelectionRange(prevSel, prevSel);
          } catch {
            // ignore
          }
        }
      }
    }
  }

  const onVaultSseEvent = (e) => {
    if (destroyed) return;
    const ev = e?.detail;
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'vault_request_resolved' || ev.type === 'vault_request_created') {
      fetchSecrets({ silent: true });
      fetchAudit({ silent: true });
    }
  };
  window.addEventListener('homenet:sse-event', onVaultSseEvent);

  render({ preserveFocus: false });
  await Promise.all([fetchSecrets({ silent: false }), fetchAudit({ silent: true })]);

  return () => {
    destroyed = true;
    window.removeEventListener('homenet:sse-event', onVaultSseEvent);
    wipeAllRevealed();
    closeModal();
  };
}
