let bootstrap = null;
let openPanel = null; // null | 'switcher' | 'diag'
let countdownTimer = null;

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function setPanel(panelName) {
  openPanel = openPanel === panelName ? null : panelName;
  await window.kuroShell.setOverlayOpen(Boolean(openPanel));
  render();
}

async function closePanels() {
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
  pill.textContent = `将于 ${sec}s 后自动探测重连…`;
  pill.hidden = false;
}

function renderTopbar() {
  const view = bootstrap.view;
  const activeProfile =
    bootstrap.config.profiles.find((p) => p.id === bootstrap.config.activeProfileId) ||
    bootstrap.config.profiles[0];

  $('activeHubName').textContent = activeProfile?.name || 'Kuro Hub';
  const badge = $('activeModeBadge');
  const isLocal = activeProfile?.mode === 'local';
  badge.textContent = isLocal ? '本地单机' : '远端 Hub';
  badge.className = `mode-badge ${isLocal ? 'local' : 'remote'}`;

  const dot = $('statusDot');
  dot.className = `status-dot ${view.phase || 'loading'}`;

  const statusMap = {
    booting: '初始化中…',
    loading: '连接中…',
    online: isLocal ? `本地运行中 (${view.targetUrl || '127.0.0.1'})` : `已连接 · ${view.targetUrl}`,
    degraded: '连接中断 · 自动探活中',
    offline: '离线 / 不可达（已安全接管）',
    unresponsive: '页面无响应（外壳可控）',
    crashed: '进程异常（可一键恢复）',
    cert_prompt: '等待确认自签名证书',
  };
  $('statusText').textContent = statusMap[view.phase] || view.title || '';
  $('btnSwitchLocal').hidden = isLocal;

  const degradedBanner = $('degradedBanner');
  if (view.phase === 'degraded' && !openPanel) {
    $('degradedMsg').textContent = view.degradedMessage || '远端连接暂时中断，正在后台自动重连…';
    degradedBanner.hidden = false;
  } else {
    degradedBanner.hidden = true;
  }
}

function renderPanels() {
  const view = bootstrap.view;
  const isSwitcher = openPanel === 'switcher';
  const isDiag = openPanel === 'diag';

  $('switcherPanel').hidden = !isSwitcher;
  $('diagPanel').hidden = !isDiag;

  const showStageCard = !isSwitcher && !isDiag;
  $('loadingView').hidden = !(showStageCard && (view.phase === 'booting' || view.phase === 'loading'));
  $('certView').hidden = !(showStageCard && view.phase === 'cert_prompt');
  $('faultView').hidden = !(
    showStageCard &&
    (view.phase === 'offline' || view.phase === 'unresponsive' || view.phase === 'crashed')
  );

  if (view.phase === 'booting' || view.phase === 'loading') {
    $('loadingTitle').textContent = view.title || '正在连接 Kuro Hub…';
    $('loadingDetail').textContent = view.detail || '';
  }

  if (view.phase === 'offline' || view.phase === 'unresponsive' || view.phase === 'crashed') {
    $('faultTitle').textContent = view.title || '连接异常';
    $('faultDetail').textContent = view.detail || '';
    $('faultCode').textContent = view.errorCode || view.phase.toUpperCase();
    $('faultCode').hidden = !view.errorCode;
    $('btnFaultLocal').hidden = view.mode === 'local';
    $('btnFaultRetry').textContent = view.phase === 'unresponsive' ? '强制重载视图' : '立即重试';
    updateCountdown();
  }

  if (view.phase === 'cert_prompt' && view.pendingCert) {
    const c = view.pendingCert;
    $('certDetail').textContent = view.detail || '';
    const expiry = c.validExpiry ? new Date(c.validExpiry * 1000).toLocaleDateString('zh-CN') : '未知';
    $('certGrid').innerHTML = `
      <dt>目标主机</dt><dd>${esc(c.hostPort || c.hostname)}</dd>
      <dt>证书主体</dt><dd>${esc(c.subjectName)}</dd>
      <dt>颁发机构</dt><dd>${esc(c.issuerName)}</dd>
      <dt>到期时间</dt><dd>${esc(expiry)}</dd>
      <dt>SHA-256</dt><dd>${esc(c.fingerprint)}</dd>
    `;
  }

  if (isSwitcher) renderSwitcher();
  if (isDiag) renderDiagnostics();
}

function renderSwitcher() {
  const cfg = bootstrap.config;
  const list = $('profileList');
  list.innerHTML = cfg.profiles
    .map((p) => {
      const active = p.id === cfg.activeProfileId;
      return `
        <div class="profile-item ${active ? 'active' : ''}">
          <div class="profile-info">
            <div class="profile-title">
              <span>${esc(p.name)}</span>
              <span class="mode-badge ${p.mode === 'local' ? 'local' : 'remote'}">${p.mode === 'local' ? '本地单机' : '远端'}</span>
            </div>
            <div class="profile-sub">${esc(p.mode === 'local' ? p.description : p.url)}</div>
          </div>
          <div class="profile-actions">
            <button class="btn ${active ? 'ghost' : 'primary'}" data-select-id="${esc(p.id)}">${active ? '当前使用' : '切换'}</button>
            ${p.mode === 'remote' ? `<button class="btn danger" data-delete-id="${esc(p.id)}">删除</button>` : ''}
          </div>
        </div>
      `;
    })
    .join('');

  list.querySelectorAll('[data-select-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-select-id');
      openPanel = null;
      bootstrap = await window.kuroShell.selectProfile(id);
      render();
    });
  });

  list.querySelectorAll('[data-delete-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-delete-id');
      bootstrap = await window.kuroShell.deleteRemoteProfile(id);
      render();
    });
  });

  $('prefMinimizeToTray').checked = Boolean(cfg.preferences?.minimizeToTray);
  $('prefAutoReconnect').checked = Boolean(cfg.preferences?.autoReconnect);
  $('prefLaunchAtLogin').checked = Boolean(cfg.preferences?.launchAtLogin);

  const certs = Object.entries(cfg.trustedCerts || {});
  $('trustedCertsBox').hidden = certs.length === 0;
  $('trustedCertsList').innerHTML = certs
    .map(
      ([hostPort, info]) => `
      <div class="cert-row">
        <div>
          <strong>${esc(hostPort)}</strong>
          <div class="muted small">${esc(String(info.fingerprint || '').slice(0, 32))}…</div>
        </div>
        <button class="btn danger" data-revoke-cert="${esc(hostPort)}">撤销</button>
      </div>
    `
    )
    .join('');

  $('trustedCertsList')
    .querySelectorAll('[data-revoke-cert]')
    .forEach((btn) => {
      btn.addEventListener('click', async () => {
        bootstrap = await window.kuroShell.revokeCert(btn.getAttribute('data-revoke-cert'));
        render();
      });
    });
}

function renderDiagnostics() {
  const ls = bootstrap.localServer;
  $('runtimeSummary').textContent = `Electron ${bootstrap.electronVersion} · 内置 Node ${bootstrap.nodeVersion} · Chromium ${bootstrap.chromeVersion} · 本地后端状态: ${ls.status}${ls.info ? ` (${ls.info.url}, sqlite=${ls.info.sqliteAvailable})` : ''}`;

  const backendLines = (ls.logs || []).map(
    (entry) => `[${entry.at.slice(11, 19)}] [${entry.level}] ${entry.text}`
  );
  $('localBackendLogs').textContent =
    backendLines.length > 0 ? backendLines.join('\n') : '本地单机后端尚未启动。';

  const eventLines = (bootstrap.view.events || []).map(
    (entry) => `[${entry.at.slice(11, 19)}] [${entry.level}] ${entry.text}`
  );
  $('clientEventLogs').textContent =
    eventLines.length > 0 ? eventLines.join('\n') : '暂无事件记录。';
}

function render() {
  if (!bootstrap) return;
  renderTopbar();
  renderPanels();
}

function bindEvents() {
  $('hubSwitcherBtn').addEventListener('click', () => setPanel('switcher'));
  $('btnDiagnostics').addEventListener('click', () => setPanel('diag'));
  $('btnCloseSwitcher').addEventListener('click', () => closePanels());
  $('btnCloseDiag').addEventListener('click', () => closePanels());

  $('btnReload').addEventListener('click', async () => {
    await closePanels();
    bootstrap = await window.kuroShell.retryNow({ hard: false });
    render();
  });

  $('btnSwitchLocal').addEventListener('click', async () => {
    openPanel = null;
    bootstrap = await window.kuroShell.selectProfile('local-standalone');
    render();
  });

  $('btnExtensions').addEventListener('click', () => window.kuroShell.openDirectory('extensions'));
  $('btnOpenExtDir').addEventListener('click', () => window.kuroShell.openDirectory('extensions'));
  $('btnOpenDataDir').addEventListener('click', () => window.kuroShell.openDirectory('data'));
  $('btnDevTools').addEventListener('click', () => window.kuroShell.openDevTools('hub'));

  $('btnRestartLocal').addEventListener('click', async () => {
    bootstrap = await window.kuroShell.restartLocalBackend();
    render();
  });

  $('btnFaultRetry').addEventListener('click', async () => {
    bootstrap = await window.kuroShell.retryNow({ hard: true });
    render();
  });
  $('btnFaultLocal').addEventListener('click', async () => {
    bootstrap = await window.kuroShell.selectProfile('local-standalone');
    render();
  });
  $('btnFaultSwitch').addEventListener('click', () => setPanel('switcher'));
  $('btnFaultDiag').addEventListener('click', () => setPanel('diag'));

  $('degradedRetryBtn').addEventListener('click', async () => {
    bootstrap = await window.kuroShell.retryNow({ hard: true });
    render();
  });
  $('degradedLocalBtn').addEventListener('click', async () => {
    bootstrap = await window.kuroShell.selectProfile('local-standalone');
    render();
  });

  $('btnTrustCert').addEventListener('click', async () => {
    bootstrap = await window.kuroShell.trustPendingCert();
    render();
  });
  $('btnCertCancel').addEventListener('click', () => setPanel('switcher'));

  $('remoteForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errEl = $('formError');
    errEl.hidden = true;
    try {
      const res = await window.kuroShell.upsertRemoteProfile({
        name: $('inputName').value,
        url: $('inputUrl').value,
        description: $('inputDesc').value,
        activateNow: $('inputActivateNow').checked,
      });
      $('inputName').value = '';
      $('inputUrl').value = '';
      $('inputDesc').value = '';
      if ($('inputActivateNow').checked) {
        openPanel = null;
      }
      bootstrap = res.bootstrap;
      render();
    } catch (err) {
      errEl.textContent = err?.message || '保存失败';
      errEl.hidden = false;
    }
  });

  $('prefMinimizeToTray').addEventListener('change', (ev) => {
    window.kuroShell.updatePreferences({ minimizeToTray: ev.target.checked });
  });
  $('prefAutoReconnect').addEventListener('change', (ev) => {
    window.kuroShell.updatePreferences({ autoReconnect: ev.target.checked });
  });
  $('prefLaunchAtLogin').addEventListener('change', (ev) => {
    window.kuroShell.updatePreferences({ launchAtLogin: ev.target.checked });
  });

  window.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      setPanel('switcher');
    } else if (ev.key === 'Escape' && openPanel) {
      closePanels();
    }
  });
}

async function init() {
  bindEvents();
  bootstrap = await window.kuroShell.getBootstrap();
  render();

  window.kuroShell.onStateChange((next) => {
    bootstrap = next;
    render();
  });

  window.kuroShell.onShortcutAction((action) => {
    if (action === 'toggle-switcher') {
      setPanel('switcher');
    }
  });

  countdownTimer = setInterval(updateCountdown, 500);
}

init();
