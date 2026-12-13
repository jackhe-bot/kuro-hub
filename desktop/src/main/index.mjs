import fs from 'node:fs';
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
  shell,
} = electron;
import { LocalServerManager, resolveHubSourceDir } from './local-server.mjs';
import { ProfileStore } from './profile-store.mjs';
import { ResilientViewController } from './resilient-view.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IS_SMOKE_TEST = process.argv.includes('--smoke-test');

if (IS_SMOKE_TEST) {
  const smokeDataDir = path.join(os.tmpdir(), `kuro-hub-desktop-smoke-${process.pid}`);
  fs.rmSync(smokeDataDir, { recursive: true, force: true });
  app.setPath('userData', smokeDataDir);
}

const gotSingleLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let tray = null;
let profileStore = null;
let localServer = null;
let viewController = null;

function loadAppIcon(resizeSize = null) {
  const hubDir = resolveHubSourceDir();
  const candidates = [
    path.resolve(__dirname, '../../build-resources/icon.png'),
    hubDir ? path.join(hubDir, 'public', 'icon-512.png') : '',
    hubDir ? path.join(hubDir, 'public', 'icon-128.png') : '',
    hubDir ? path.join(hubDir, 'public', 'favicon-32.png') : '',
  ].filter(Boolean);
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
  return {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    platform: process.platform,
    config: profileStore.getSnapshot(),
    view: viewController.getState(),
    localServer: localServer.getState(),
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

function rebuildTrayMenu() {
  if (!tray) return;
  const snap = profileStore.getSnapshot();
  const profileItems = snap.profiles.map((p) => ({
    label: `${p.id === snap.activeProfileId ? '● ' : ''}${p.name} (${p.mode === 'local' ? '本地单机' : '远端'})`,
    click: () => {
      profileStore.setActiveProfile(p.id);
      viewController.connectActiveProfile().catch(() => {});
      showAndFocusWindow();
      rebuildTrayMenu();
      broadcastState();
    },
  }));

  const menu = Menu.buildFromTemplate([
    { label: '显示 Kuro Hub', click: () => showAndFocusWindow() },
    { type: 'separator' },
    ...profileItems,
    { type: 'separator' },
    {
      label: '打开本地扩展目录 (extensions)',
      click: () => shell.openPath(localServer.extensionsDir),
    },
    {
      label: '打开本地数据目录 (data)',
      click: () => shell.openPath(localServer.dataDir),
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
  if (IS_SMOKE_TEST) return;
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

  ipcMain.handle('shell:select-profile', async (_event, id) => {
    profileStore.setActiveProfile(id);
    viewController.setShellOverlayOpen(false);
    rebuildTrayMenu();
    await viewController.connectActiveProfile({ resetRetry: true });
    broadcastState();
    return buildBootstrapPayload();
  });

  ipcMain.handle('shell:upsert-remote', async (_event, payload) => {
    const saved = profileStore.upsertRemoteProfile(payload);
    if (payload?.activateNow) {
      profileStore.setActiveProfile(saved.id);
      viewController.setShellOverlayOpen(false);
      await viewController.connectActiveProfile({ resetRetry: true });
    }
    rebuildTrayMenu();
    broadcastState();
    return { saved, bootstrap: buildBootstrapPayload() };
  });

  ipcMain.handle('shell:delete-remote', async (_event, id) => {
    const wasActive = profileStore.getActiveProfile()?.id === id;
    profileStore.deleteRemoteProfile(id);
    if (wasActive) {
      await viewController.connectActiveProfile({ resetRetry: true });
    }
    rebuildTrayMenu();
    broadcastState();
    return buildBootstrapPayload();
  });

  ipcMain.handle('shell:retry', async (_event, opts) => {
    await viewController.reloadCurrent({ hard: Boolean(opts?.hard) });
    broadcastState();
    return buildBootstrapPayload();
  });

  ipcMain.handle('shell:restart-local', async () => {
    await localServer.ensureStarted({ forceRestart: true });
    if (profileStore.getActiveProfile()?.mode === 'local') {
      await viewController.connectActiveProfile({ resetRetry: true });
    }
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

  ipcMain.handle('shell:open-dir', async (_event, kind) => {
    const target = kind === 'data' ? localServer.dataDir : localServer.extensionsDir;
    fs.mkdirSync(target, { recursive: true });
    await shell.openPath(target);
    return { ok: true, path: target };
  });

  ipcMain.handle('shell:update-prefs', (_event, patch) => {
    const prefs = profileStore.updatePreferences(patch);
    if (typeof patch?.launchAtLogin === 'boolean' && !IS_SMOKE_TEST) {
      try {
        app.setLoginItemSettings({ openAtLogin: prefs.launchAtLogin });
      } catch {
        // ignore unsupported platform
      }
    }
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

  ipcMain.handle('hub:open-extensions-dir', async () => {
    fs.mkdirSync(localServer.extensionsDir, { recursive: true });
    await shell.openPath(localServer.extensionsDir);
    return { ok: true };
  });

  ipcMain.handle('hub:open-switcher', () => {
    showAndFocusWindow();
    mainWindow?.webContents.send('shell:action', 'toggle-switcher');
    return { ok: true };
  });

  ipcMain.handle('hub:runtime-info', () => {
    const active = profileStore.getActiveProfile();
    return {
      isDesktop: true,
      appVersion: app.getVersion(),
      mode: active?.mode || 'local',
      hubName: active?.name || 'Kuro Hub',
      nodeVersion: process.versions.node,
      electronVersion: process.versions.electron,
    };
  });
}

async function runSmokeTest() {
  const report = {
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    chromeVersion: process.versions.chrome,
    checks: {},
  };

  try {
    // Check 1: Local backend boot + node:sqlite + /livez
    const srv = await localServer.ensureStarted();
    const liveRes = await fetch(`${srv.url}/livez`);
    const liveText = await liveRes.text();
    report.checks.localBackend = {
      ok: liveRes.ok && srv.sqliteAvailable === true,
      url: srv.url,
      nodeVersion: srv.nodeVersion,
      sqliteAvailable: srv.sqliteAvailable,
      bootMs: srv.bootMs,
      liveStatus: liveRes.status,
      liveBody: liveText.slice(0, 120),
    };

    // Check 2: External extensions directory dynamic ESM import test
    const testExtDir = path.join(localServer.extensionsDir, 'smoke-ext');
    fs.mkdirSync(testExtDir, { recursive: true });
    const testExtFile = path.join(testExtDir, 'manifest.mjs');
    fs.writeFileSync(
      testExtFile,
      `export default { id: 'smoke-ext', name: 'Smoke Test Extension', version: '1.0.0' };\n`,
      'utf8'
    );
    const { pathToFileURL } = await import('node:url');
    const importedExt = await import(`${pathToFileURL(testExtFile).href}?t=${Date.now()}`);
    report.checks.externalExtensionDynamicImport = {
      ok: importedExt?.default?.id === 'smoke-ext',
      loadedId: importedExt?.default?.id || null,
    };

    // Check 3: Local UI loads cleanly in WebContentsView
    await viewController.connectActiveProfile();
    await waitForPhase(viewController, (p) => p === 'online', 15_000);
    const title = await viewController.activeView.webContents.executeJavaScript('document.title');
    const hasBridge = await viewController.activeView.webContents.executeJavaScript(
      'Boolean(window.kuroDesktop && window.kuroDesktop.isDesktop === true)'
    );
    report.checks.localViewRender = {
      ok: Boolean(title) && hasBridge === true,
      title,
      hasDesktopBridge: hasBridge,
      phase: viewController.getState().phase,
    };

    // Check 4: Fault takeover when connecting to a refused remote Hub (ERR_CONNECTION_REFUSED, no blank browser error!)
    const badRemote = profileStore.upsertRemoteProfile({
      name: '不可达测试节点',
      url: 'http://127.0.0.1:59999',
    });
    profileStore.setActiveProfile(badRemote.id);
    await viewController.connectActiveProfile();
    await waitForPhase(viewController, (p) => p === 'offline', 10_000);
    const faultState = viewController.getState();
    report.checks.remoteFaultTakeover = {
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

    // Check 5: Fault takeover when remote reverse proxy returns HTTP 503
    const httpMod = await import('node:http');
    const mock503Server = httpMod.createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>503 Service Temporarily Unavailable</h1>');
    });
    const mock503Port = await new Promise((resolve) => {
      mock503Server.listen(0, '127.0.0.1', () => resolve(mock503Server.address().port));
    });
    try {
      const gwRemote = profileStore.upsertRemoteProfile({
        name: '网关503测试节点',
        url: `http://127.0.0.1:${mock503Port}`,
      });
      profileStore.setActiveProfile(gwRemote.id);
      await viewController.connectActiveProfile();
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

    // Check 6: Seamless one-click fallback from broken remote back to local standalone mode!
    profileStore.setActiveProfile('local-standalone');
    await viewController.connectActiveProfile();
    await waitForPhase(viewController, (p) => p === 'online', 10_000);
    report.checks.fallbackToLocalMode = {
      ok: viewController.getState().phase === 'online' && viewController.viewAttached === true,
      phase: viewController.getState().phase,
      viewAttached: viewController.viewAttached,
    };

    const allOk = Object.values(report.checks).every((c) => c.ok);
    report.allOk = allOk;
    console.log('SMOKE_TEST_RESULT=' + JSON.stringify(report, null, 2));
    await localServer.stop();
    app.exit(allOk ? 0 : 1);
  } catch (err) {
    report.allOk = false;
    report.fatalError = err?.stack || err?.message || String(err);
    console.log('SMOKE_TEST_RESULT=' + JSON.stringify(report, null, 2));
    await localServer.stop().catch(() => {});
    app.exit(1);
  }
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

async function createMainWindow() {
  const userDataDir = app.getPath('userData');
  profileStore = new ProfileStore(userDataDir);
  localServer = new LocalServerManager({ userDataDir });

  const bounds = profileStore.getSnapshot().windowBounds;
  const windowIcon = loadAppIcon();
  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 920,
    minHeight: 600,
    show: !IS_SMOKE_TEST,
    title: 'Kuro Hub',
    icon: windowIcon.isEmpty() ? undefined : windowIcon,
    backgroundColor: '#0B1220',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/shell-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  viewController = new ResilientViewController({
    mainWindow,
    profileStore,
    localServer,
  });

  viewController.on('state', () => broadcastState());
  localServer.on('state', () => broadcastState());
  localServer.on('log', () => broadcastState());

  mainWindow.on('close', (event) => {
    if (!app.isQuitting && !IS_SMOKE_TEST && profileStore.getSnapshot().preferences.minimizeToTray && tray) {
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

app.on('before-quit', async (event) => {
  if (app.isQuittingDone) return;
  event.preventDefault();
  app.isQuitting = true;
  globalShortcut.unregisterAll();
  viewController?.dispose();
  try {
    await localServer?.stop();
  } finally {
    app.isQuittingDone = true;
    app.exit(0);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.whenReady().then(createMainWindow);
