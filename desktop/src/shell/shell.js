let bootstrap = null;
let openPanel = null; // null | 'diag' | 'edit-remote' | 'onboarding'
let onboardPrefilled = false;
let onboardBusy = false;
let editBusy = false;
let countdownTimer = null;

const $ = (id) => document.getElementById(id);

const SUN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const MOON_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/></svg>`;

const PHASE_LABELS = {
  onboarding: '等待连接配置',
  loading: '正在连接…',
  online: '已连接',
  degraded: '连接波动 · 自动重连中',
  offline: '连接已断开',
  cert_prompt: '等待确认证书',
  unresponsive: '页面无响应',
  crashed: '渲染进程异常',
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function applyBootstrap(next) {
  if (next && typeof next === 'object') {
    bootstrap = next.config || next.view ? next : next.bootstrap || bootstrap;
  }
}

function getTheme() {
  return (bootstrap?.theme || bootstrap?.config?.theme) === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = normalized;
  $('themeToggleIcon').innerHTML = normalized === 'dark' ? MOON_ICON : SUN_ICON;
  $('themeToggleLabel').textContent = normalized === 'dark' ? '深色' : '浅色';
}

function setButtonLoading(btn, loading, busyText, idleText) {
  btn.disabled = loading;
  const spinner = btn.querySelector('.btn-spinner');
  const label = btn.querySelector('.btn-label');
  if (spinner) spinner.hidden = !loading;
  if (label) label.textContent = loading ? busyText : idleText;
}

function showInlineError(el, message) {
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.textContent = message;
  el.hidden = false;
}

function showProbeResult(el, result, rawUrl) {
  if (!result) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'probe-pill';
    return;
  }
  if (result.ok) {
    const statusText = result.statusCode ? ` (HTTP ${result.statusCode})` : '';
    const normText =
      result.normalizedUrl && result.normalizedUrl !== rawUrl.trim()
        ? ` · ${result.normalizedUrl}`
        : '';
    el.className = 'probe-pill ok';
    el.textContent = `连通正常${statusText}${normText}`;
  } else {
    const detail =
      result.reason ||
      (result.statusCode ? `HTTP ${result.statusCode}` : '请检查服务器地址、端口或网络连通性');
    el.className = 'probe-pill warn';
    el.textContent = `暂不可达：${detail}`;
  }
  el.hidden = false;
}

function prefillOnboardingFields(force = false) {
  if (onboardPrefilled && !force) return;
  const cfg = bootstrap?.config || {};
  $('onboardUrl').value = cfg.remoteUrl || '';
  $('onboardName').value = cfg.remoteName || '';
  showInlineError($('onboardError'), '');
  showProbeResult($('onboardProbeStatus'), null, '');
  onboardPrefilled = true;
}

function prefillEditRemoteFields() {
  const cfg = bootstrap?.config || {};
  $('editRemoteUrl').value = cfg.remoteUrl || '';
  $('editRemoteName').value = cfg.remoteName || '';
  $('editBlockSlowFonts').checked = cfg.blockSlowExternalFonts !== false;
  showInlineError($('editRemoteError'), '');
  showProbeResult($('editProbeStatus'), null, '');
}

async function setPanel(panelName) {
  if (panelName && openPanel === panelName) {
    await closePanels();
    return;
  }
  openPanel = panelName;
  if (openPanel === 'edit-remote') {
    prefillEditRemoteFields();
  } else if (openPanel === 'onboarding') {
    prefillOnboardingFields(true);
  }
  await window.kuroShell.setOverlayOpen(Boolean(openPanel));
  render();
  if (openPanel === 'edit-remote') {
    $('editRemoteUrl').focus();
  } else if (openPanel === 'onboarding') {
    $('onboardUrl').focus();
  }
}

async function closePanels() {
  if (!openPanel) return;
  openPanel = null;
  await window.kuroShell.setOverlayOpen(false);
  render();
}

function updateCountdown() {
  const pill = $('retryCountdown');
  const nextRetryAt = bootstrap?.view?.nextRetryAt || 0;
  if (!nextRetryAt || nextRetryAt <= Date.now()) {
    pill.hidden = true;
    return;
  }
  const sec = Math.max(1, Math.ceil((nextRetryAt - Date.now()) / 1000));
  pill.textContent = `将于 ${sec} 秒后自动重连…`;
  pill.hidden = false;
}

function renderDiagnostics() {
  const cfg = bootstrap?.config || {};
  const view = bootstrap?.view || {};

  const serverLabel = cfg.remoteName
    ? `${cfg.remoteName} · ${cfg.remoteUrl || ''}`
    : cfg.remoteUrl || view.activeUrl || '未配置';
  $('diagServerValue').textContent = serverLabel;
  $('diagServerValue').title = serverLabel;

  const versions = `Electron ${bootstrap.electronVersion || '-'} / Chrome ${bootstrap.chromeVersion || '-'}`;
  $('diagVersionValue').textContent = versions;
  $('diagVersionValue').title = bootstrap.appVersion
    ? `Kuro Hub v${bootstrap.appVersion} · ${versions}`
    : versions;

  const phase = view.phase || 'loading';
  $('diagStatusDot').className = `status-dot ${phase}`;
  $('diagStatusValue').textContent = PHASE_LABELS[phase] || view.title || phase;

  const eventLines = (view.events || []).map((entry) => {
    const time = entry?.at ? String(entry.at).slice(11, 19) : '--:--:--';
    const level = entry?.level || 'info';
    return `[${time}] [${level}] ${entry?.text || ''}`;
  });
  $('clientEventLogs').textContent =
    eventLines.length > 0 ? eventLines.join('\n') : '暂无连接事件记录。';

  const prefs = cfg.preferences || {};
  $('prefMinimizeToTray').checked = Boolean(prefs.minimizeToTray);
  $('prefAutoReconnect').checked = Boolean(prefs.autoReconnect);
  $('prefLaunchAtLogin').checked = Boolean(prefs.launchAtLogin);

  const certs = Object.entries(cfg.trustedCerts || {});
  const listEl = $('diagTrustedCertsList');
  const emptyEl = $('diagTrustedCertsEmpty');
  emptyEl.hidden = certs.length > 0;
  listEl.innerHTML = certs
    .map(
      ([hostPort, info]) => `
        <div class="cert-row">
          <div class="cert-row-info">
            <div class="cert-row-host">${esc(hostPort)}</div>
            <div class="cert-row-fp">${esc(String(info?.fingerprint || '').slice(0, 36))}${info?.fingerprint ? '…' : ''}</div>
          </div>
          <button type="button" class="btn danger" data-revoke-cert="${esc(hostPort)}">撤销</button>
        </div>
      `
    )
    .join('');

  listEl.querySelectorAll('[data-revoke-cert]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const hostPort = btn.getAttribute('data-revoke-cert');
      btn.disabled = true;
      try {
        applyBootstrap(await window.kuroShell.revokeCert(hostPort));
      } finally {
        render();
      }
    });
  });
}

function render() {
  if (!bootstrap) return;

  applyTheme(getTheme());

  const cfg = bootstrap.config || {};
  const view = bootstrap.view || {};
  const phase = view.phase || 'onboarding';

  if (phase === 'onboarding' && openPanel === 'onboarding') {
    openPanel = null;
  }

  const isDiag = openPanel === 'diag';
  const isEditRemote = openPanel === 'edit-remote';
  const isOnboardingOverlay = openPanel === 'onboarding';
  const showBaseStage = !isDiag && !isEditRemote && !isOnboardingOverlay;

  const showOnboarding = isOnboardingOverlay || (showBaseStage && phase === 'onboarding');
  const showLoading = showBaseStage && phase === 'loading';
  const showCert = showBaseStage && phase === 'cert_prompt';
  const showFault =
    showBaseStage && (phase === 'offline' || phase === 'unresponsive' || phase === 'crashed');

  $('onboardingView').hidden = !showOnboarding;
  $('loadingView').hidden = !showLoading;
  $('certView').hidden = !showCert;
  $('faultView').hidden = !showFault;
  $('editRemoteView').hidden = !isEditRemote;
  $('diagPanel').hidden = !isDiag;

  // Theme toggle pill is strictly limited to the Onboarding screen
  $('themeToggleBtn').hidden = !showOnboarding;

  // Minimal floating Liquid Glass toast ONLY when degraded with no overlay open
  const showDegraded = showBaseStage && phase === 'degraded';
  $('degradedToast').hidden = !showDegraded;
  if (showDegraded) {
    $('degradedMsg').textContent =
      view.degradedMessage || view.detail || '连接暂时波动，正在后台重连…';
  }

  if (showOnboarding) {
    prefillOnboardingFields(false);
  }

  if (showLoading) {
    const targetName = cfg.remoteName || cfg.remoteUrl || view.activeUrl || '';
    $('loadingTitle').textContent = view.title || '正在连接 Kuro Hub…';
    $('loadingDetail').textContent =
      view.detail || (targetName ? `正在连接 ${targetName}…` : '正在建立连接并加载工作区…');
  }

  if (showFault) {
    $('faultTitle').textContent = view.title || '无法连接到 Kuro Hub';
    $('faultDetail').textContent = view.detail || '请检查网络连接或服务器运行状态。';
    const codeEl = $('faultCode');
    if (view.errorCode) {
      codeEl.textContent = view.errorCode;
      codeEl.hidden = false;
    } else {
      codeEl.hidden = true;
    }
    $('btnFaultRetry').textContent = phase === 'unresponsive' ? '强制重载视图' : '立即重试';
    updateCountdown();
  }

  if (showCert && view.pendingCert) {
    const c = view.pendingCert;
    $('certDetail').textContent =
      view.detail || '请核对以下服务器证书指纹，确认是你自己部署的 Kuro Hub 实例后再继续。';
    const expiry = c.validExpiry
      ? new Date(c.validExpiry * 1000).toLocaleDateString('zh-CN')
      : '未知';
    $('certGrid').innerHTML = `
      <dt>目标主机</dt><dd>${esc(c.hostPort || c.hostname)}</dd>
      <dt>证书主体</dt><dd>${esc(c.subjectName || '-')}</dd>
      <dt>颁发机构</dt><dd>${esc(c.issuerName || '-')}</dd>
      <dt>到期时间</dt><dd>${esc(expiry)}</dd>
      <dt>SHA-256</dt><dd>${esc(c.fingerprint || '-')}</dd>
    `;
  }

  if (isDiag) {
    renderDiagnostics();
  }
}

async function handleProbe(inputEl, buttonEl, statusEl, errorEl) {
  const url = inputEl.value.trim();
  showInlineError(errorEl, '');
  if (!url) {
    showInlineError(errorEl, '请先输入 Kuro Hub 服务器地址');
    inputEl.focus();
    return;
  }

  buttonEl.disabled = true;
  const origText = buttonEl.textContent;
  buttonEl.textContent = '检测中…';
  showProbeResult(statusEl, null, '');

  try {
    const res = await window.kuroShell.probeRemoteUrl(url);
    showProbeResult(statusEl, res, url);
  } catch (err) {
    showProbeResult(
      statusEl,
      { ok: false, reason: err?.message || '检测失败，请检查地址格式' },
      url
    );
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = origText;
  }
}

async function submitRemoteConnection({
  urlInput,
  nameInput,
  blockSlowExternalFonts,
  submitBtn,
  busyText,
  idleText,
  errorEl,
  isEdit,
}) {
  const url = urlInput.value.trim();
  const name = nameInput.value.trim();
  showInlineError(errorEl, '');

  if (!url) {
    showInlineError(errorEl, '请输入有效的 Kuro Hub 服务器地址');
    urlInput.focus();
    return;
  }

  if (isEdit) {
    if (editBusy) return;
    editBusy = true;
  } else {
    if (onboardBusy) return;
    onboardBusy = true;
  }
  setButtonLoading(submitBtn, true, busyText, idleText);

  try {
    const next = await window.kuroShell.chooseRemoteMode({
      url,
      name,
      blockSlowExternalFonts: Boolean(blockSlowExternalFonts),
    });
    applyBootstrap(next);
    openPanel = null;
    await window.kuroShell.setOverlayOpen(false);
    render();
  } catch (err) {
    showInlineError(errorEl, err?.message || '连接配置无效，请检查服务器地址格式');
  } finally {
    if (isEdit) {
      editBusy = false;
    } else {
      onboardBusy = false;
    }
    setButtonLoading(submitBtn, false, busyText, idleText);
  }
}

function bindEvents() {
  // Onboarding Theme Toggle
  $('themeToggleBtn').addEventListener('click', async () => {
    const nextTheme = getTheme() === 'dark' ? 'light' : 'dark';
    if (bootstrap) bootstrap.theme = nextTheme;
    applyTheme(nextTheme);
    try {
      const updated = await window.kuroShell.setTheme(nextTheme);
      applyBootstrap(updated);
      applyTheme(getTheme());
    } catch {
      // Keep optimistic theme state if IPC returns void
    }
  });

  // Onboarding Form
  $('onboardUrl').addEventListener('input', () => {
    showInlineError($('onboardError'), '');
    showProbeResult($('onboardProbeStatus'), null, '');
  });

  $('btnOnboardProbe').addEventListener('click', () => {
    handleProbe(
      $('onboardUrl'),
      $('btnOnboardProbe'),
      $('onboardProbeStatus'),
      $('onboardError')
    );
  });

  $('onboardForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    submitRemoteConnection({
      urlInput: $('onboardUrl'),
      nameInput: $('onboardName'),
      blockSlowExternalFonts: bootstrap?.config?.blockSlowExternalFonts !== false,
      submitBtn: $('btnOnboardSubmit'),
      busyText: '正在连接…',
      idleText: '连接并进入 Kuro Hub →',
      errorEl: $('onboardError'),
      isEdit: false,
    });
  });

  // Degraded Toast Retry
  $('degradedRetryBtn').addEventListener('click', async () => {
    applyBootstrap(await window.kuroShell.retryNow({ hard: true }));
    render();
  });

  // Fault Card Actions
  $('btnFaultRetry').addEventListener('click', async () => {
    applyBootstrap(await window.kuroShell.retryNow({ hard: true }));
    render();
  });
  $('btnFaultEditRemote').addEventListener('click', () => setPanel('edit-remote'));
  $('btnFaultDiag').addEventListener('click', () => setPanel('diag'));

  // Cert TOFU Card Actions
  $('btnTrustCert').addEventListener('click', async () => {
    const btn = $('btnTrustCert');
    btn.disabled = true;
    try {
      applyBootstrap(await window.kuroShell.trustPendingCert());
      render();
    } finally {
      btn.disabled = false;
    }
  });
  $('btnCertEditRemote').addEventListener('click', () => setPanel('edit-remote'));

  // Edit Remote Modal
  $('editRemoteUrl').addEventListener('input', () => {
    showInlineError($('editRemoteError'), '');
    showProbeResult($('editProbeStatus'), null, '');
  });

  $('btnEditProbe').addEventListener('click', () => {
    handleProbe(
      $('editRemoteUrl'),
      $('btnEditProbe'),
      $('editProbeStatus'),
      $('editRemoteError')
    );
  });

  $('editRemoteForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    submitRemoteConnection({
      urlInput: $('editRemoteUrl'),
      nameInput: $('editRemoteName'),
      blockSlowExternalFonts: $('editBlockSlowFonts').checked,
      submitBtn: $('btnEditRemoteSave'),
      busyText: '正在重连…',
      idleText: '保存并重新连接',
      errorEl: $('editRemoteError'),
      isEdit: true,
    });
  });

  $('btnCloseEditRemote').addEventListener('click', () => closePanels());

  // Diagnostics Overlay Actions
  $('btnDiagEditRemote').addEventListener('click', () => setPanel('edit-remote'));
  $('btnDevTools').addEventListener('click', () => window.kuroShell.openDevTools('hub'));
  $('btnCloseDiag').addEventListener('click', () => closePanels());

  // Preferences
  $('prefMinimizeToTray').addEventListener('change', (ev) => {
    window.kuroShell.updatePreferences({ minimizeToTray: ev.target.checked });
  });
  $('prefAutoReconnect').addEventListener('change', (ev) => {
    window.kuroShell.updatePreferences({ autoReconnect: ev.target.checked });
  });
  $('prefLaunchAtLogin').addEventListener('change', (ev) => {
    window.kuroShell.updatePreferences({ launchAtLogin: ev.target.checked });
  });

  // Keyboard Shortcuts
  window.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'd') {
      ev.preventDefault();
      setPanel('diag');
    } else if (ev.key === 'Escape' && openPanel) {
      ev.preventDefault();
      closePanels();
    }
  });
}

async function init() {
  bindEvents();
  applyBootstrap(await window.kuroShell.getBootstrap());
  render();

  if (bootstrap?.view?.phase === 'onboarding') {
    $('onboardUrl').focus();
  }

  window.kuroShell.onStateChange((next) => {
    applyBootstrap(next);
    render();
  });

  window.kuroShell.onShellAction(async (action) => {
    if (action === 'toggle-diag') {
      await setPanel('diag');
    } else if (action === 'open-edit-remote') {
      await setPanel('edit-remote');
    } else if (action === 'open-onboarding') {
      if (bootstrap?.view?.phase === 'onboarding') {
        await closePanels();
        prefillOnboardingFields(true);
        render();
        $('onboardUrl').focus();
      } else {
        await setPanel('onboarding');
      }
    } else if (action === 'close-overlays') {
      await closePanels();
    }
  });

  countdownTimer = setInterval(updateCountdown, 500);
}

init();
