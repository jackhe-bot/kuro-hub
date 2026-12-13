import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
const { WebContentsView, net, session, shell } = electron;
import { extractHostPortKey } from './profile-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TOPBAR_HEIGHT = 44;
const LOAD_TIMEOUT_MS = 12_000;
const HEARTBEAT_INTERVAL_MS = 12_000;
const HEARTBEAT_TIMEOUT_MS = 3_500;
const RECONNECT_SCHEDULE_MS = [2000, 4000, 8000, 15000];
const EXTERNAL_FONT_HOSTS = new Set([
  'fonts.loli.net',
  'gstatic.loli.net',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  's1.hdslb.com',
]);

function computeCertFingerprint(cert) {
  if (cert?.fingerprint) return String(cert.fingerprint);
  if (cert?.data) {
    const clean = String(cert.data)
      .replace(/-----BEGIN CERTIFICATE-----/g, '')
      .replace(/-----END CERTIFICATE-----/g, '')
      .replace(/\s+/g, '');
    try {
      const der = Buffer.from(clean, 'base64');
      const hex = crypto.createHash('sha256').update(der).digest('hex').toUpperCase();
      return `sha256/${hex.match(/.{1,2}/g).join(':')}`;
    } catch {
      return '';
    }
  }
  return '';
}

function classifyLoadError(errorCode, errorDescription) {
  const desc = String(errorDescription || '');
  if (errorCode === -106 || desc.includes('INTERNET_DISCONNECTED')) {
    return {
      kind: 'offline',
      title: '当前设备未连接网络',
      detail: '网络处于离线状态，已自动暂停远程加载并保持客户端响应。你可以等待网络恢复，或一键切换至「本地单机模式」继续离线工作。',
    };
  }
  if (errorCode === -105 || desc.includes('NAME_NOT_RESOLVED')) {
    return {
      kind: 'dns',
      title: '无法解析服务器域名',
      detail: 'DNS 解析失败，请检查域名拼写、内网 DNS / Headscale Split DNS 或 VPN 状态。',
    };
  }
  if (errorCode === -102 || desc.includes('CONNECTION_REFUSED')) {
    return {
      kind: 'refused',
      title: '目标服务器拒绝连接',
      detail: '目标主机的 Kuro Hub 服务可能尚未启动、端口已变更或被防火墙拦截。',
    };
  }
  if (errorCode === -118 || errorCode === -7 || desc.includes('TIMED_OUT')) {
    return {
      kind: 'timeout',
      title: '连接服务器超时',
      detail: '目标服务器在规定时间内无响应，可能处于休眠、内网不可达或链路拥塞状态。',
    };
  }
  if (errorCode <= -200 && errorCode >= -217) {
    return {
      kind: 'cert',
      title: 'HTTPS 证书验证未通过',
      detail: '目标服务器使用了不受系统信任的自签名或私有 CA 证书。',
    };
  }
  return {
    kind: 'network',
    title: '无法连接到目标 Kuro Hub',
    detail: `网络加载异常（${desc || `code=${errorCode}`}）。客户端已自动接管页面，防止白屏或假死。`,
  };
}

export function probeHubHealth(baseUrl, { allowSelfSigned = false, timeoutMs = HEARTBEAT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let target;
    try {
      const u = new URL(baseUrl);
      u.pathname = '/livez';
      u.search = '';
      target = u;
    } catch {
      resolve({ ok: false, reason: 'invalid_url' });
      return;
    }

    const client = target.protocol === 'https:' ? https : http;
    const req = client.request(
      target,
      {
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: !allowSelfSigned,
        headers: { 'User-Agent': 'KuroHubDesktop/0.1 HealthProbe' },
      },
      (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve({ ok: true, statusCode: res.statusCode });
        } else {
          resolve({ ok: false, statusCode: res.statusCode || 0, reason: `HTTP ${res.statusCode}` });
        }
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
      resolve({ ok: false, reason: 'timeout' });
    });
    req.on('error', (err) => {
      resolve({ ok: false, reason: err?.code || err?.message || 'network_error' });
    });
    req.end();
  });
}

export class ResilientViewController extends EventEmitter {
  constructor({ mainWindow, profileStore, localServer }) {
    super();
    this.mainWindow = mainWindow;
    this.profileStore = profileStore;
    this.localServer = localServer;
    this.hubPreloadPath = path.resolve(__dirname, '../preload/hub-preload.cjs');

    this.activeView = null;
    this.activeProfile = null;
    this.activeTargetUrl = '';
    this.viewAttached = false;
    this.overlayLockedByShell = false;

    this.state = {
      phase: 'booting', // booting | loading | online | degraded | offline | unresponsive | crashed | cert_prompt
      profileId: '',
      profileName: '',
      mode: 'local',
      targetUrl: '',
      title: '正在初始化 Kuro Hub…',
      detail: '',
      errorCode: '',
      nextRetryAt: 0,
      retryAttempt: 0,
      pendingCert: null,
      degradedMessage: '',
      events: [],
    };

    this._loadTimer = null;
    this._heartbeatTimer = null;
    this._reconnectTimer = null;
    this._configuredPartitions = new Set();
    this._navSeq = 0;

    this.mainWindow.on('resize', () => this.layoutView());
    this.mainWindow.on('maximize', () => this.layoutView());
    this.mainWindow.on('unmaximize', () => this.layoutView());

    this.localServer.on('crashed', ({ message, willRetry }) => {
      if (this.activeProfile?.mode !== 'local') return;
      this._recordEvent('error', `本地后端异常: ${message}`);
      this._enterFaultState({
        phase: 'crashed',
        title: willRetry ? '本地后端异常退出，正在自动恢复…' : '本地后端异常退出',
        detail: message,
        errorCode: 'LOCAL_BACKEND_EXIT',
        scheduleReconnect: willRetry,
      });
    });

    this.localServer.on('state', (srvState) => {
      if (
        srvState.status === 'running' &&
        this.activeProfile?.mode === 'local' &&
        (this.state.phase === 'crashed' || this.state.phase === 'offline')
      ) {
        this._recordEvent('info', '本地后端已恢复，自动重新挂载界面');
        this.connectActiveProfile().catch(() => {});
      }
    });
  }

  _recordEvent(level, text) {
    this.state.events.push({
      at: new Date().toISOString(),
      level,
      text: String(text || '').slice(0, 300),
    });
    if (this.state.events.length > 60) {
      this.state.events.splice(0, this.state.events.length - 60);
    }
  }

  getState() {
    return structuredClone(this.state);
  }

  _emitState() {
    this.emit('state', this.getState());
  }

  setShellOverlayOpen(open) {
    this.overlayLockedByShell = Boolean(open);
    this._syncViewVisibility();
  }

  layoutView() {
    if (!this.activeView || !this.viewAttached || this.mainWindow.isDestroyed()) return;
    const [width, height] = this.mainWindow.getContentSize();
    const viewHeight = Math.max(0, height - TOPBAR_HEIGHT);
    this.activeView.setBounds({
      x: 0,
      y: TOPBAR_HEIGHT,
      width: Math.max(0, width),
      height: viewHeight,
    });
  }

  _syncViewVisibility() {
    if (!this.activeView || this.mainWindow.isDestroyed()) return;
    const shouldShow =
      !this.overlayLockedByShell &&
      (this.state.phase === 'online' || this.state.phase === 'degraded');

    if (shouldShow && !this.viewAttached) {
      this.mainWindow.contentView.addChildView(this.activeView);
      this.viewAttached = true;
      this.layoutView();
    } else if (!shouldShow && this.viewAttached) {
      try {
        this.mainWindow.contentView.removeChildView(this.activeView);
      } catch {
        // ignore if already detached
      }
      this.viewAttached = false;
    } else if (shouldShow && this.viewAttached) {
      this.layoutView();
    }
  }

  _clearTimers() {
    if (this._loadTimer) {
      clearTimeout(this._loadTimer);
      this._loadTimer = null;
    }
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _destroyActiveView() {
    if (!this.activeView) return;
    if (this.viewAttached && !this.mainWindow.isDestroyed()) {
      try {
        this.mainWindow.contentView.removeChildView(this.activeView);
      } catch {
        // ignore
      }
    }
    this.viewAttached = false;
    try {
      this.activeView.webContents.close({ waitForBeforeUnload: false });
    } catch {
      // ignore
    }
    this.activeView = null;
  }

  _configureSession(partition, profile) {
    if (this._configuredPartitions.has(partition)) return;
    this._configuredPartitions.add(partition);
    const ses = session.fromPartition(partition);

    // 1. TOFU self-signed certificate verification hook
    ses.setCertificateVerifyProc((request, callback) => {
      const { hostname, certificate, verificationResult, errorCode } = request;
      if (errorCode === 0 || verificationResult === 'net::OK') {
        callback(0);
        return;
      }
      const targetKey = extractHostPortKey(this.activeTargetUrl || `https://${hostname}`);
      const fp = computeCertFingerprint(certificate);
      if (this.profileStore.isCertTrusted(targetKey, fp)) {
        callback(0);
        return;
      }
      // Remember pending certificate info for TOFU prompt if this matches active remote host
      if (this.activeProfile?.mode === 'remote' && this.activeTargetUrl) {
        try {
          const activeHost = new URL(this.activeTargetUrl).hostname.toLowerCase();
          if (activeHost === String(hostname || '').toLowerCase()) {
            this._pendingCertCandidate = {
              hostPort: targetKey,
              hostname,
              fingerprint: fp,
              subjectName: certificate?.subjectName || hostname,
              issuerName: certificate?.issuerName || '自签名 / 私有 CA',
              validStart: certificate?.validStart || 0,
              validExpiry: certificate?.validExpiry || 0,
              verificationResult,
            };
          }
        } catch {
          // ignore
        }
      }
      callback(-2);
    });

    // 2. Offline slow-font / external CDN guard (prevent blank screen stall when offline)
    ses.webRequest.onBeforeRequest((details, callback) => {
      try {
        const u = new URL(details.url);
        if (EXTERNAL_FONT_HOSTS.has(u.hostname.toLowerCase())) {
          const currentProfile = this.activeProfile || profile;
          const isOffline = !net.isOnline();
          if (isOffline || (currentProfile?.mode === 'local' && currentProfile?.blockSlowExternalFonts !== false)) {
            callback({ cancel: true });
            return;
          }
        }
      } catch {
        // ignore
      }
      callback({});
    });
  }

  _createViewForProfile(profile) {
    this._destroyActiveView();
    const partition =
      profile.mode === 'local' ? 'persist:kuro-local' : `persist:kuro-${profile.id}`;
    this._configureSession(partition, profile);

    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: this.hubPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    const wc = view.webContents;
    const navSeqAtCreation = this._navSeq;

    // External links open in OS browser instead of hijacking Kuro Hub view
    wc.setWindowOpenHandler(({ url }) => {
      try {
        const target = new URL(url);
        const current = new URL(this.activeTargetUrl || 'http://127.0.0.1');
        if (target.origin !== current.origin) {
          shell.openExternal(url);
          return { action: 'deny' };
        }
      } catch {
        return { action: 'deny' };
      }
      return { action: 'allow' };
    });

    wc.on('did-finish-load', () => {
      if (this._navSeq !== navSeqAtCreation || this.activeView !== view) return;
      if (this._loadTimer) {
        clearTimeout(this._loadTimer);
        this._loadTimer = null;
      }
      if (this.state.phase === 'cert_prompt' || this.state.phase === 'offline') return;

      this.state.phase = 'online';
      this.state.title = `${profile.name} 已连接`;
      this.state.detail = '';
      this.state.errorCode = '';
      this.state.degradedMessage = '';
      this.state.retryAttempt = 0;
      this.state.nextRetryAt = 0;
      this.state.pendingCert = null;
      this._recordEvent('info', `页面已就绪: ${this.activeTargetUrl}`);
      this._syncViewVisibility();
      this._emitState();
      this._startHeartbeat();
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED
      if (this._navSeq !== navSeqAtCreation || this.activeView !== view) return;

      if (this._loadTimer) {
        clearTimeout(this._loadTimer);
        this._loadTimer = null;
      }

      this._recordEvent('error', `主页面加载失败 (${errorCode} ${errorDescription}) -> ${validatedURL}`);

      // Check if this failure was due to an untrusted self-signed certificate
      if (errorCode <= -200 && errorCode >= -217 && this._pendingCertCandidate) {
        this._enterFaultState({
          phase: 'cert_prompt',
          title: '检测到自签名或私有 HTTPS 证书',
          detail: '为防止中间人攻击，请核对下方 SHA-256 指纹。确认属于你自己的服务器后点击信任，后续将自动放行 HTTPS / SSE / VNC WebSocket。',
          errorCode: errorDescription || String(errorCode),
          pendingCert: this._pendingCertCandidate,
          scheduleReconnect: false,
        });
        return;
      }

      const classified = classifyLoadError(errorCode, errorDescription);
      this._enterFaultState({
        phase: 'offline',
        title: classified.title,
        detail: classified.detail,
        errorCode: `${errorDescription || 'ERR_FAILED'} (${errorCode})`,
        scheduleReconnect: true,
      });
    });

    // Catch server 502 / 503 / 504 on main document instead of showing ugly reverse proxy page
    wc.on('did-navigate', (_event, url, httpResponseCode) => {
      if (this._navSeq !== navSeqAtCreation || this.activeView !== view) return;
      if (httpResponseCode && httpResponseCode >= 500) {
        this._recordEvent('error', `远端返回异常 HTTP ${httpResponseCode}: ${url}`);
        this._enterFaultState({
          phase: 'offline',
          title: `服务器返回异常状态 (HTTP ${httpResponseCode})`,
          detail: '反代网关或 Kuro Hub 后端可能正在重启或不可用。客户端已自动接管页面并开启后台探测，恢复后将自动重连。',
          errorCode: `HTTP_${httpResponseCode}`,
          scheduleReconnect: true,
        });
      }
    });

    wc.on('unresponsive', () => {
      if (this.activeView !== view) return;
      this._recordEvent('warn', '渲染进程暂时无响应 (unresponsive)');
      this.state.phase = 'unresponsive';
      this.state.title = '当前页面暂时无响应';
      this.state.detail =
        '检测到页面主线程阻塞（可能由大体积渲染、慢脚本或异常连接引起）。客户端外壳仍完全可控，你可以选择强制重载视图或切换至本地单机模式。';
      this.state.errorCode = 'RENDERER_UNRESPONSIVE';
      this._syncViewVisibility();
      this._emitState();
    });

    wc.on('responsive', () => {
      if (this.activeView !== view) return;
      if (this.state.phase === 'unresponsive') {
        this._recordEvent('info', '页面已恢复响应');
        this.state.phase = 'online';
        this.state.detail = '';
        this.state.errorCode = '';
        this._syncViewVisibility();
        this._emitState();
      }
    });

    wc.on('render-process-gone', (_event, details) => {
      if (this.activeView !== view) return;
      const reason = details?.reason || 'crashed';
      this._recordEvent('error', `渲染进程意外终止: ${reason}`);
      this._destroyActiveView();
      this._enterFaultState({
        phase: 'crashed',
        title: '页面渲染进程意外崩溃',
        detail: `浏览器渲染进程异常退出（原因：${reason}）。主窗口与你的数据不受影响，点击下方按钮即可立即重建视口。`,
        errorCode: `RENDERER_${String(reason).toUpperCase()}`,
        scheduleReconnect: false,
      });
    });

    this.activeView = view;
    return view;
  }

  _enterFaultState({
    phase,
    title,
    detail,
    errorCode = '',
    pendingCert = null,
    scheduleReconnect = false,
  }) {
    if (this._loadTimer) {
      clearTimeout(this._loadTimer);
      this._loadTimer = null;
    }
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    this.state.phase = phase;
    this.state.title = title;
    this.state.detail = detail;
    this.state.errorCode = errorCode;
    this.state.pendingCert = pendingCert;
    this.state.degradedMessage = '';

    this._syncViewVisibility();

    const autoReconnect = this.profileStore.getSnapshot().preferences?.autoReconnect !== false;
    if (scheduleReconnect && autoReconnect) {
      this._scheduleNextReconnect();
    } else {
      this.state.nextRetryAt = 0;
    }
    this._emitState();
  }

  _scheduleNextReconnect() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    const idx = Math.min(this.state.retryAttempt, RECONNECT_SCHEDULE_MS.length - 1);
    const delayMs = RECONNECT_SCHEDULE_MS[idx];
    this.state.retryAttempt += 1;
    this.state.nextRetryAt = Date.now() + delayMs;

    this._reconnectTimer = setTimeout(async () => {
      this._reconnectTimer = null;
      if (!this.activeProfile) return;
      if (this.state.phase !== 'offline' && this.state.phase !== 'crashed') return;

      if (this.activeProfile.mode === 'local') {
        try {
          await this.localServer.ensureStarted();
          await this.connectActiveProfile({ resetRetry: true });
        } catch {
          this._scheduleNextReconnect();
          this._emitState();
        }
        return;
      }

      // Remote probe before reloading view to avoid flashing errors
      const targetKey = extractHostPortKey(this.activeTargetUrl);
      const hasTrustedCert = Boolean(this.profileStore.getSnapshot().trustedCerts?.[targetKey]);
      const probe = await probeHubHealth(this.activeTargetUrl, {
        allowSelfSigned: hasTrustedCert,
      });
      if (probe.ok) {
        this._recordEvent('info', `后台探活成功 (${probe.statusCode})，自动恢复连接`);
        await this.connectActiveProfile({ resetRetry: true });
      } else {
        this._recordEvent('warn', `后台探活仍未就绪 (${probe.reason})，继续等待重试`);
        this._scheduleNextReconnect();
        this._emitState();
      }
    }, delayMs);
  }

  _startHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
    }
    let consecutiveFailures = 0;
    this._heartbeatTimer = setInterval(async () => {
      if (!this.activeTargetUrl || !this.activeProfile) return;
      if (this.state.phase !== 'online' && this.state.phase !== 'degraded') return;

      const targetKey = extractHostPortKey(this.activeTargetUrl);
      const hasTrustedCert = Boolean(this.profileStore.getSnapshot().trustedCerts?.[targetKey]);
      const probe = await probeHubHealth(this.activeTargetUrl, {
        allowSelfSigned: hasTrustedCert,
      });

      if (probe.ok) {
        if (consecutiveFailures > 0 || this.state.phase === 'degraded') {
          consecutiveFailures = 0;
          this.state.phase = 'online';
          this.state.degradedMessage = '';
          this._recordEvent('info', '心跳恢复正常');
          this._emitState();
        }
      } else {
        consecutiveFailures += 1;
        this._recordEvent('warn', `心跳探测失败 #${consecutiveFailures}: ${probe.reason}`);
        if (this.state.phase === 'online') {
          // Degraded banner keeps existing view readable while warning the user!
          this.state.phase = 'degraded';
          this.state.degradedMessage = `与「${this.activeProfile.name}」的连接已中断（${probe.reason}），正在后台自动探活…`;
          this._emitState();
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  async connectActiveProfile({ resetRetry = true } = {}) {
    const profile = this.profileStore.getActiveProfile();
    this._clearTimers();
    this._navSeq += 1;
    const mySeq = this._navSeq;
    this._pendingCertCandidate = null;

    this.activeProfile = profile;
    this.state.profileId = profile.id;
    this.state.profileName = profile.name;
    this.state.mode = profile.mode;
    this.state.phase = 'loading';
    this.state.title =
      profile.mode === 'local'
        ? '正在启动本地单机版 Kuro Hub…'
        : `正在连接「${profile.name}」…`;
    this.state.detail =
      profile.mode === 'local'
        ? '正在通过内置 Node 24 独立进程加载 SQLite 与插件引擎…'
        : `目标地址：${profile.url}`;
    this.state.errorCode = '';
    this.state.pendingCert = null;
    this.state.degradedMessage = '';
    if (resetRetry) {
      this.state.retryAttempt = 0;
      this.state.nextRetryAt = 0;
    }

    this._syncViewVisibility();
    this._emitState();

    let targetUrl = profile.url;
    if (profile.mode === 'local') {
      try {
        const srv = await this.localServer.ensureStarted();
        if (this._navSeq !== mySeq) return;
        targetUrl = srv.url;
      } catch (err) {
        if (this._navSeq !== mySeq) return;
        this._enterFaultState({
          phase: 'crashed',
          title: '本地单机后端启动失败',
          detail: err?.message || String(err),
          errorCode: 'LOCAL_BOOT_FAILED',
          scheduleReconnect: false,
        });
        return;
      }
    }

    this.activeTargetUrl = targetUrl;
    this.state.targetUrl = targetUrl;
    this._recordEvent('info', `开始加载 [${profile.mode}] ${targetUrl}`);
    this._emitState();

    const view = this._createViewForProfile(profile);

    // Watchdog prevents infinite white-screen loading hangs
    this._loadTimer = setTimeout(() => {
      if (this._navSeq !== mySeq || this.activeView !== view) return;
      if (this.state.phase === 'loading') {
        try {
          view.webContents.stop();
        } catch {
          // ignore
        }
        this._recordEvent('error', `首屏加载超过 ${LOAD_TIMEOUT_MS / 1000}s 超时`);
        this._enterFaultState({
          phase: 'offline',
          title: '页面加载超时',
          detail: `超过 ${LOAD_TIMEOUT_MS / 1000} 秒仍未收到完整页面响应，已主动中止挂起请求。你可以立即重试，或一键切换至本地单机模式。`,
          errorCode: 'LOAD_WATCHDOG_TIMEOUT',
          scheduleReconnect: true,
        });
      }
    }, LOAD_TIMEOUT_MS);

    try {
      await view.webContents.loadURL(targetUrl);
    } catch (err) {
      // Errors are handled by did-fail-load; ignore ERR_ABORTED (-3)
      if (err?.code !== 'ERR_ABORTED' && this.state.phase === 'loading' && this._navSeq === mySeq) {
        this._enterFaultState({
          phase: 'offline',
          title: '无法打开目标页面',
          detail: err?.message || String(err),
          errorCode: err?.code || 'LOAD_URL_ERROR',
          scheduleReconnect: true,
        });
      }
    }
  }

  async reloadCurrent({ hard = false } = {}) {
    if (!this.activeView || this.state.phase === 'offline' || this.state.phase === 'crashed') {
      return this.connectActiveProfile({ resetRetry: true });
    }
    if (hard) {
      return this.connectActiveProfile({ resetRetry: true });
    }
    this.activeView.webContents.reload();
  }

  async trustPendingCertificate() {
    const pending = this.state.pendingCert;
    if (!pending || !pending.hostPort || !pending.fingerprint) {
      throw new Error('没有待确认的证书');
    }
    this.profileStore.trustCert(pending.hostPort, pending);
    this._recordEvent('info', `已信任证书 ${pending.hostPort} (${pending.fingerprint.slice(0, 24)}…)`);
    await this.connectActiveProfile({ resetRetry: true });
  }

  dispose() {
    this._clearTimers();
    this._destroyActiveView();
  }
}
