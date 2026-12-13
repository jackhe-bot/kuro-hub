import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
const {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
} = electron;
import { ProfileStore, extractHostLabel, normalizeHubUrl } from './profile-store.mjs';
import { ResilientViewController, probeHubHealth } from './resilient-view.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const CAPTURE_ARG = process.argv.find((arg) => arg.startsWith('--capture-screenshots='));
const CAPTURE_DIR = CAPTURE_ARG ? CAPTURE_ARG.slice('--capture-screenshots='.length).trim() : '';
const CAPTURE_URL_ARG = process.argv.find((arg) => arg.startsWith('--capture-url='));
const CAPTURE_URL = CAPTURE_URL_ARG ? CAPTURE_URL_ARG.slice('--capture-url='.length).trim() : '';
const IS_CAPTURE_MODE = Boolean(CAPTURE_DIR);
const IS_AUTOMATED_RUN = IS_SMOKE_TEST || IS_CAPTURE_MODE;

if (IS_AUTOMATED_RUN) {
  const autoDataDir = path.join(os.tmpdir(), `kuro-hub-desktop-auto-${process.pid}`);
  fs.rmSync(autoDataDir, { recursive: true, force: true });
  app.setPath('userData', autoDataDir);
}

const gotSingleLock = IS_AUTOMATED_RUN ? true : app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let tray = null;
let profileStore = null;
let viewController = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadAppIcon(resizeSize = null) {
  const candidates = [
    path.resolve(__dirname, '../../build-resources/icon.png'),
    path.resolve(__dirname, '../../../public/icon-512.png'),
    path.resolve(__dirname, '../../../public/icon-128.png'),
    path.resolve(__dirname, '../../../public/favicon-32.png'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) {
        return resizeSize ? img.resize({ width: resizeSize, height: resizeSize }) : img;
      }
    }
  }
  return nativeImage.createEmpty();
}

function createFallbackTrayIcon() {
  return loadAppIcon(16);
}

function buildBootstrapPayload() {
  const cfg = profileStore.getSnapshot();
  return {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    platform: process.platform,
    theme: cfg.theme === 'dark' ? 'dark' : 'light',
    config: cfg,
    view: viewController.getState(),
    localServer: null,
  };
}

function broadcastState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('shell:state', buildBootstrapPayload());
}

function showAndFocusWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function applyWindowTheme(rawTheme, { forceBroadcast = false } = {}) {
  const normalized = rawTheme === 'dark' ? 'dark' : 'light';
  const isDark = normalized === 'dark';
  const prevTheme = profileStore?.getSnapshot().theme;
  const changed = prevTheme !== normalized;

  if (profileStore && changed) {
    profileStore.setTheme(normalized);
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setBackgroundColor(isDark ? '#0B1220' : '#EEF5FF');
    } catch {
      // ignore unsupported platform
    }
    if (process.platform === 'win32' || process.platform === 'linux') {
      try {
        mainWindow.setTitleBarOverlay({
          color: '#00000000',
          symbolColor: isDark ? '#E8EFFC' : '#1E293B',
          height: 42,
        });
      } catch {
        // ignore if platform does not support setTitleBarOverlay
      }
    }
  }

  if (changed || forceBroadcast) {
    broadcastState();
  }
  return normalized;
}

async function performResetConnection({ showWindow = false } = {}) {
  profileStore.resetConnection();
  viewController.setShellOverlayOpen(false);
  await viewController.connectActiveProfile({ resetRetry: true });
  rebuildTrayMenu();
  broadcastState();
  if (showWindow) {
    showAndFocusWindow();
  }
}

function rebuildTrayMenu() {
  if (!tray) return;
  const snap = profileStore.getSnapshot();
  const active = profileStore.getActiveProfile();
  const host = active ? extractHostLabel(active.url) : '';
  const serverStatusLabel = active
    ? active.name && active.name !== host
      ? `当前服务器：${active.name} (${host})`
      : `当前服务器：${host || active.name}`
    : '当前服务器：尚未配置';

  const menu = Menu.buildFromTemplate([
    { label: '显示 Kuro Hub', click: () => showAndFocusWindow() },
    { label: serverStatusLabel, enabled: false },
    { type: 'separator' },
    {
      label: '刷新页面 (Ctrl+R)',
      enabled: Boolean(active),
      click: () => {
        viewController.reloadCurrent({ hard: false }).catch(() => {});
      },
    },
    {
      label: '连接诊断 (Ctrl+Shift+D)',
      click: () => {
        showAndFocusWindow();
        mainWindow?.webContents.send('shell:action', 'toggle-diag');
      },
    },
    {
      label: '修改服务器地址…',
      click: () => {
        showAndFocusWindow();
        mainWindow?.webContents.send('shell:action', 'open-edit-remote');
      },
    },
    { type: 'separator' },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: Boolean(snap.preferences?.launchAtLogin),
      click: (menuItem) => {
        const prefs = profileStore.updatePreferences({ launchAtLogin: Boolean(menuItem.checked) });
        if (!IS_AUTOMATED_RUN) {
          try {
            app.setLoginItemSettings({ openAtLogin: prefs.launchAtLogin });
          } catch {
            // ignore unsupported platform
          }
        }
        rebuildTrayMenu();
        broadcastState();
      },
    },
    { type: 'separator' },
    {
      label: '退出 Kuro Hub',
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function setupTray() {
  if (IS_AUTOMATED_RUN) return;
  try {
    tray = new Tray(createFallbackTrayIcon());
    tray.setToolTip('Kuro Hub');
    tray.on('click', () => {
      if (mainWindow?.isVisible()) {
        mainWindow.focus();
      } else {
        showAndFocusWindow();
      }
    });
    rebuildTrayMenu();
  } catch {
    tray = null;
  }
}

function registerIpcHandlers() {
  ipcMain.handle('shell:get-bootstrap', () => buildBootstrapPayload());

  ipcMain.handle('shell:choose-remote', async (_event, payload) => {
    profileStore.setRemoteMode(payload || {});
    viewController.setShellOverlayOpen(false);
    rebuildTrayMenu();
    await viewController.connectActiveProfile({ resetRetry: true });
    broadcastState();
    return buildBootstrapPayload();
  });

  ipcMain.handle('shell:probe-remote', async (_event, rawUrl) => {
    let normalizedUrl;
    try {
      normalizedUrl = normalizeHubUrl(rawUrl);
    } catch (err) {
      return {
        ok: false,
        normalizedUrl: '',
        statusCode: 0,
        reason: err?.message || '无效的服务器地址',
      };
    }
    const probe = await probeHubHealth(normalizedUrl, {
      allowSelfSigned: true,
      timeoutMs: 4500,
    });
    return {
      ok: Boolean(probe.ok),
      normalizedUrl,
      statusCode: probe.statusCode || 0,
      reason: probe.reason || '',
    };
  });

  ipcMain.handle('shell:reset-connection', async () => {
    await performResetConnection({ showWindow: false });
    return buildBootstrapPayload();
  });

  ipcMain.handle('shell:retry', async (_event, opts) => {
    await viewController.reloadCurrent({ hard: Boolean(opts?.hard) });
    broadcastState();
    return buildBootstrapPayload();
  });

  ipcMain.handle('shell:trust-pending-cert', async () => {
    await viewController.trustPendingCertificate();
    broadcastState();
    return buildBootstrapPayload();
  });

  ipcMain.handle('shell:revoke-cert', async (_event, hostPort) => {
    profileStore.revokeCert(hostPort);
    broadcastState();
    return buildBootstrapPayload();
  });

  ipcMain.handle('shell:set-overlay-open', (_event, open) => {
    viewController.setShellOverlayOpen(Boolean(open));
    return { ok: true };
  });

  ipcMain.handle('shell:update-prefs', (_event, patch) => {
    const prefs = profileStore.updatePreferences(patch);
    if (typeof patch?.launchAtLogin === 'boolean' && !IS_AUTOMATED_RUN) {
      try {
        app.setLoginItemSettings({ openAtLogin: prefs.launchAtLogin });
      } catch {
        // ignore unsupported platform
      }
    }
    rebuildTrayMenu();
    broadcastState();
    return prefs;
  });

  ipcMain.handle('shell:open-devtools', (_event, target) => {
    if (target === 'shell') {
      mainWindow?.webContents.openDevTools({ mode: 'detach' });
    } else if (viewController.activeView) {
      viewController.activeView.webContents.openDevTools({ mode: 'detach' });
    }
    return { ok: true };
  });

  ipcMain.handle('shell:set-theme', (_event, theme) => {
    const normalized = applyWindowTheme(theme, { forceBroadcast: true });
    return { ok: true, theme: normalized, bootstrap: buildBootstrapPayload() };
  });

  // Hub page preload bridge handlers
  ipcMain.handle('hub:notify', (_event, payload) => {
    if (!Notification.isSupported()) return { ok: false };
    const n = new Notification({
      title: String(payload?.title || 'Kuro Hub').slice(0, 100),
      body: String(payload?.body || '').slice(0, 260),
    });
    n.on('click', () => showAndFocusWindow());
    n.show();
    return { ok: true };
  });

  ipcMain.handle('hub:runtime-info', () => {
    const active = profileStore.getActiveProfile();
    return {
      isDesktop: true,
      appVersion: app.getVersion(),
      mode: active ? 'remote' : null,
      hubName: active?.name || 'Kuro Hub',
      nodeVersion: process.versions.node,
      electronVersion: process.versions.electron,
    };
  });

  ipcMain.handle('hub:sync-theme', (_event, theme) => {
    const normalized = applyWindowTheme(theme, { forceBroadcast: false });
    return { ok: true, theme: normalized };
  });
}

function createMockHubServer() {
  const html = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <title>Kuro Hub · Mock Remote</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: linear-gradient(145deg, #eef5ff 0%, #f8fbff 55%, #e8f1ff 100%);
      color: #0f172a;
      height: 100vh;
      display: flex;
    }
    html[data-theme="dark"] body {
      background: linear-gradient(145deg, #0b1220 0%, #111c32 100%);
      color: #e8effc;
    }
    .sidebar {
      width: 236px;
      border-right: 1px solid rgba(15, 23, 42, 0.08);
      background: rgba(255, 255, 255, 0.72);
      backdrop-filter: blur(18px);
      display: flex;
      flex-direction: column;
    }
    .sidebar-head {
      height: 62px;
      padding: 0 16px;
      display: flex;
      align-items: center;
      font-weight: 700;
      letter-spacing: 0.04em;
    }
    .main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
    .topbar {
      height: 64px;
      padding: 0 24px 0 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid rgba(15, 23, 42, 0.06);
      background: rgba(255, 255, 255, 0.56);
    }
    .topbar-right { display: flex; align-items: center; gap: 10px; }
    .btn {
      padding: 7px 12px;
      border-radius: 10px;
      border: 1px solid rgba(15, 23, 42, 0.12);
      background: rgba(255, 255, 255, 0.85);
      color: #0f172a;
      font-size: 13px;
      cursor: pointer;
    }
    .content { padding: 28px; }
    .card {
      padding: 22px;
      border-radius: 18px;
      background: rgba(255, 255, 255, 0.78);
      border: 1px solid rgba(15, 23, 42, 0.08);
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.06);
      max-width: 640px;
    }
  </style>
</head>
<body>
  <aside class="sidebar">
    <div class="sidebar-head">KURO HUB</div>
  </aside>
  <div class="main">
    <header class="topbar">
      <div class="topbar-left"><strong>工作台 · 远端连接正常</strong></div>
      <div class="topbar-right">
        <button class="btn" id="btnThemeToggle" type="button">切换深浅色</button>
        <button class="btn" type="button">通知</button>
        <button class="btn" type="button">账户</button>
      </div>
    </header>
    <main class="content">
      <div class="card">
        <h2>Kuro Hub Desktop Full-Bleed View</h2>
        <p style="margin-top:8px;opacity:0.75;">零顶部黑条 · 原生无边框 titleBarOverlay · 顶部右侧安全留白 146px。</p>
      </div>
    </main>
  </div>
  <script>
    document.getElementById('btnThemeToggle').addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
    });
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    if (req.url === '/livez') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function waitForPhase(controller, predicate, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (predicate(controller.getState().phase)) {
      resolve(controller.getState());
      return;
    }
    const timer = setTimeout(() => {
      controller.off('state', onState);
      reject(new Error(`Timeout waiting for phase (current=${controller.getState().phase})`));
    }, timeoutMs);
    const onState = (s) => {
      if (predicate(s.phase)) {
        clearTimeout(timer);
        controller.off('state', onState);
        resolve(s);
      }
    };
    controller.on('state', onState);
  });
}

async function waitForCondition(predicate, timeoutMs = 4000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(intervalMs);
  }
  return Boolean(predicate());
}

async function runSmokeTest() {
  const report = {
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    chromeVersion: process.versions.chrome,
    checks: {},
  };

  let mockHub = null;
  try {
    // Check 1: Fresh install starts in phase === 'onboarding' with setupCompleted === false
    await viewController.connectActiveProfile();
    const initialSnap = profileStore.getSnapshot();
    const initialView = viewController.getState();
    report.checks.freshOnboarding = {
      ok:
        initialSnap.setupCompleted === false &&
        initialView.phase === 'onboarding' &&
        viewController.viewAttached === false &&
        viewController.activeView === null,
      setupCompleted: initialSnap.setupCompleted,
      phase: initialView.phase,
      viewAttached: viewController.viewAttached,
    };

    // Check 2: Remote Hub connection attaches full-bleed WebContentsView (y === 0),
    // injects drag/padding CSS, and syncs light/dark theme via window.kuroDesktop.syncTheme
    mockHub = await createMockHubServer();
    profileStore.setRemoteMode({ url: mockHub.url, name: 'Mock Remote Hub' });
    await viewController.connectActiveProfile({ resetRetry: true });
    await waitForPhase(viewController, (p) => p === 'online', 12_000);
    await sleep(250);

    const bounds = viewController.activeView.getBounds();
    const [winW, winH] = mainWindow.getContentSize();
    const pageInspection = await viewController.activeView.webContents.executeJavaScript(`(() => {
      const topbar = document.querySelector('.topbar');
      const style = topbar ? getComputedStyle(topbar) : null;
      return {
        title: document.title,
        hasDesktopBridge: Boolean(window.kuroDesktop && window.kuroDesktop.isDesktop === true),
        hasSyncTheme: typeof window.kuroDesktop?.syncTheme === 'function',
        hasRemovedOpenSwitcher: typeof window.kuroDesktop?.openSwitcher === 'undefined',
        cssInjected: document.documentElement.dataset.kuroDesktopCss === '1',
        desktopMarker: document.documentElement.dataset.kuroDesktop === '1',
        topbarPaddingRight: style ? style.paddingRight : '',
      };
    })()`);

    // Trigger live dark theme mutation inside WebContentsView and verify sync to main process
    await viewController.activeView.webContents.executeJavaScript(
      `document.documentElement.dataset.theme = 'dark';`
    );
    const themeSyncedToDark = await waitForCondition(
      () => profileStore.getSnapshot().theme === 'dark',
      3000
    );

    const expectedPaddingOk =
      process.platform === 'darwin' ? true : pageInspection.topbarPaddingRight === '146px';

    report.checks.remoteFullBleedAndThemeSync = {
      ok:
        viewController.viewAttached === true &&
        bounds.x === 0 &&
        bounds.y === 0 &&
        bounds.width === winW &&
        bounds.height === winH &&
        Boolean(pageInspection.title) &&
        pageInspection.hasDesktopBridge &&
        pageInspection.hasSyncTheme &&
        pageInspection.hasRemovedOpenSwitcher &&
        pageInspection.cssInjected &&
        pageInspection.desktopMarker &&
        expectedPaddingOk &&
        themeSyncedToDark,
      bounds,
      windowContentSize: { width: winW, height: winH },
      ...pageInspection,
      themeSyncedToDark,
    };

    // Check 3: Refused remote triggers offline fault takeover (no blank page)
    profileStore.setRemoteMode({ url: 'http://127.0.0.1:59999', name: '不可达测试节点' });
    await viewController.connectActiveProfile({ resetRetry: true });
    await waitForPhase(viewController, (p) => p === 'offline', 10_000);
    const faultState = viewController.getState();
    report.checks.remoteRefusedTakeover = {
      ok:
        faultState.phase === 'offline' &&
        viewController.viewAttached === false &&
        Boolean(faultState.title) &&
        faultState.nextRetryAt > Date.now(),
      phase: faultState.phase,
      viewDetached: !viewController.viewAttached,
      title: faultState.title,
      errorCode: faultState.errorCode,
      autoReconnectScheduled: faultState.nextRetryAt > Date.now(),
    };

    // Check 4: HTTP 503 remote triggers HTTP_503 fault takeover
    const mock503Server = http.createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>503 Service Temporarily Unavailable</h1>');
    });
    const mock503Port = await new Promise((resolve) => {
      mock503Server.listen(0, '127.0.0.1', () => resolve(mock503Server.address().port));
    });
    try {
      profileStore.setRemoteMode({
        url: `http://127.0.0.1:${mock503Port}`,
        name: '网关503测试节点',
      });
      await viewController.connectActiveProfile({ resetRetry: true });
      await waitForPhase(viewController, (p) => p === 'offline', 10_000);
      const gwState = viewController.getState();
      report.checks.gateway503Takeover = {
        ok:
          gwState.phase === 'offline' &&
          gwState.errorCode === 'HTTP_503' &&
          viewController.viewAttached === false,
        phase: gwState.phase,
        errorCode: gwState.errorCode,
        title: gwState.title,
      };
    } finally {
      mock503Server.close();
    }

    // Check 5: resetConnection() cleanly returns to onboarding & detaches view
    await performResetConnection({ showWindow: false });
    const resetSnap = profileStore.getSnapshot();
    const resetView = viewController.getState();
    report.checks.resetConnectionOnboarding = {
      ok:
        resetSnap.setupCompleted === false &&
        Boolean(resetSnap.remoteUrl) &&
        resetView.phase === 'onboarding' &&
        viewController.viewAttached === false &&
        viewController.activeView === null,
      setupCompleted: resetSnap.setupCompleted,
      preservedRemoteUrl: resetSnap.remoteUrl,
      phase: resetView.phase,
      viewAttached: viewController.viewAttached,
    };

    const allOk = Object.values(report.checks).every((c) => c.ok);
    report.allOk = allOk;
    console.log('SMOKE_TEST_RESULT=' + JSON.stringify(report, null, 2));
    app.exit(allOk ? 0 : 1);
  } catch (err) {
    report.allOk = false;
    report.fatalError = err?.stack || err?.message || String(err);
    console.log('SMOKE_TEST_RESULT=' + JSON.stringify(report, null, 2));
    app.exit(1);
  } finally {
    if (mockHub?.server) {
      mockHub.server.close();
    }
  }
}

async function runCaptureScreenshots() {
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  const outputs = {};
  let mockHub = null;

  try {
    // 1. Onboarding (Light)
    await performResetConnection({ showWindow: true });
    applyWindowTheme('light', { forceBroadcast: true });
    await sleep(700);
    const lightImg = await mainWindow.webContents.capturePage();
    const lightPath = path.join(CAPTURE_DIR, 'onboarding-light.png');
    fs.writeFileSync(lightPath, lightImg.toPNG());
    outputs.onboardingLight = lightPath;

    // 2. Onboarding (Dark)
    applyWindowTheme('dark', { forceBroadcast: true });
    await sleep(500);
    const darkImg = await mainWindow.webContents.capturePage();
    const darkPath = path.join(CAPTURE_DIR, 'onboarding-dark.png');
    fs.writeFileSync(darkPath, darkImg.toPNG());
    outputs.onboardingDark = darkPath;

    // 3. Connected Remote Full-Bleed (Light)
    applyWindowTheme('light', { forceBroadcast: true });
    let targetUrl = CAPTURE_URL;
    if (!targetUrl) {
      mockHub = await createMockHubServer();
      targetUrl = mockHub.url;
    }
    profileStore.setRemoteMode({ url: targetUrl, name: 'Kuro Hub' });
    await viewController.connectActiveProfile({ resetRetry: true });
    await waitForPhase(viewController, (p) => p === 'online', 15_000);
    await sleep(900);

    const viewBounds = viewController.activeView ? viewController.activeView.getBounds() : null;
    const connectedImg = viewController.activeView
      ? await viewController.activeView.webContents.capturePage()
      : await mainWindow.webContents.capturePage();
    const connectedPath = path.join(CAPTURE_DIR, 'connected-remote-light.png');
    fs.writeFileSync(connectedPath, connectedImg.toPNG());
    outputs.connectedRemoteLight = connectedPath;

    console.log(
      'CAPTURE_SCREENSHOTS_RESULT=' +
        JSON.stringify({ ok: true, outputs, viewBounds }, null, 2)
    );
    app.exit(0);
  } catch (err) {
    console.log(
      'CAPTURE_SCREENSHOTS_RESULT=' +
        JSON.stringify(
          { ok: false, error: err?.stack || err?.message || String(err), outputs },
          null,
          2
        )
    );
    app.exit(1);
  } finally {
    if (mockHub?.server) {
      mockHub.server.close();
    }
  }
}

async function createMainWindow() {
  const userDataDir = app.getPath('userData');
  profileStore = new ProfileStore(userDataDir);

  const snap = profileStore.getSnapshot();
  const bounds = snap.windowBounds;
  const initialDark =
    snap.theme === 'dark' || (!snap.theme && nativeTheme.shouldUseDarkColors);
  const windowIcon = loadAppIcon();

  const windowOptions = {
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 920,
    minHeight: 600,
    show: !IS_SMOKE_TEST,
    title: 'Kuro Hub',
    icon: windowIcon.isEmpty() ? undefined : windowIcon,
    titleBarStyle: 'hidden',
    backgroundColor: initialDark ? '#0B1220' : '#EEF5FF',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/shell-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  };

  if (process.platform === 'win32' || process.platform === 'linux') {
    windowOptions.titleBarOverlay = {
      color: '#00000000',
      symbolColor: initialDark ? '#E8EFFC' : '#1E293B',
      height: 42,
    };
  } else if (process.platform === 'darwin') {
    windowOptions.trafficLightPosition = { x: 14, y: 15 };
  }

  mainWindow = new BrowserWindow(windowOptions);

  viewController = new ResilientViewController({
    mainWindow,
    profileStore,
  });

  viewController.on('state', () => broadcastState());
  viewController.on('shell-action', (action) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('shell:action', action);
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrlOrMeta = Boolean(input.control || input.meta);
    const key = String(input.key || '').toLowerCase();

    if (ctrlOrMeta && input.shift && key === 'd') {
      event.preventDefault();
      mainWindow.webContents.send('shell:action', 'toggle-diag');
      return;
    }

    if (key === 'escape' && viewController.overlayLockedByShell) {
      event.preventDefault();
      mainWindow.webContents.send('shell:action', 'close-overlay');
      return;
    }

    if (((ctrlOrMeta && key === 'r') || key === 'f5') && profileStore.getActiveProfile()) {
      event.preventDefault();
      viewController.reloadCurrent({ hard: Boolean(input.shift) }).catch(() => {});
    }
  });

  mainWindow.on('close', (event) => {
    if (
      !app.isQuitting &&
      !IS_AUTOMATED_RUN &&
      profileStore.getSnapshot().preferences.minimizeToTray &&
      tray
    ) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    profileStore.updateWindowBounds(mainWindow.getBounds());
  });

  mainWindow.on('moved', () => {
    if (!mainWindow.isMaximized() && !mainWindow.isMinimized()) {
      profileStore.updateWindowBounds(mainWindow.getBounds());
    }
  });

  registerIpcHandlers();
  setupTray();

  const shellHtml = path.resolve(__dirname, '../shell/index.html');
  await mainWindow.loadFile(shellHtml);

  if (IS_SMOKE_TEST) {
    await runSmokeTest();
    return;
  }

  if (IS_CAPTURE_MODE) {
    await runCaptureScreenshots();
    return;
  }

  try {
    globalShortcut.register('CommandOrControl+Shift+K', () => {
      if (mainWindow?.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        showAndFocusWindow();
      }
    });
  } catch {
    // ignore shortcut registration conflict
  }

  await viewController.connectActiveProfile();
}

app.on('second-instance', () => showAndFocusWindow());

app.on('before-quit', () => {
  app.isQuitting = true;
  globalShortcut.unregisterAll();
  viewController?.dispose();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.whenReady().then(createMainWindow);
