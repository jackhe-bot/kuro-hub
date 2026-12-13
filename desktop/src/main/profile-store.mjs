import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_STATE = Object.freeze({
  version: 2,
  setupCompleted: false,
  remoteUrl: '',
  remoteName: '',
  blockSlowExternalFonts: true,
  theme: 'light', // 'light' | 'dark'
  trustedCerts: {},
  windowBounds: {
    width: 1380,
    height: 880,
  },
  preferences: {
    minimizeToTray: true,
    autoReconnect: true,
    launchAtLogin: false,
  },
});

function safeParseJson(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function normalizeHubUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) {
    throw new Error('服务器地址不能为空');
  }
  const withScheme = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('请输入合法的 HTTP/HTTPS 服务器地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议');
  }
  if (!parsed.hostname) {
    throw new Error('服务器地址缺少主机名');
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')}`;
}

export function extractHostPortKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    return `${u.hostname.toLowerCase()}:${port}`;
  } catch {
    return '';
  }
}

function tryNormalizeHubUrl(rawUrl) {
  try {
    return normalizeHubUrl(rawUrl);
  } catch {
    return '';
  }
}

export function extractHostLabel(rawUrl) {
  try {
    return new URL(rawUrl).host;
  } catch {
    return '';
  }
}

function normalizeCommonFields(parsed) {
  return {
    trustedCerts:
      parsed.trustedCerts && typeof parsed.trustedCerts === 'object' ? parsed.trustedCerts : {},
    windowBounds: {
      width: Number(parsed.windowBounds?.width) || 1380,
      height: Number(parsed.windowBounds?.height) || 880,
      x: Number.isFinite(parsed.windowBounds?.x) ? parsed.windowBounds.x : undefined,
      y: Number.isFinite(parsed.windowBounds?.y) ? parsed.windowBounds.y : undefined,
    },
    preferences: {
      minimizeToTray: parsed.preferences?.minimizeToTray ?? true,
      autoReconnect: parsed.preferences?.autoReconnect ?? true,
      launchAtLogin: parsed.preferences?.launchAtLogin ?? false,
    },
  };
}

export class ProfileStore {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.filePath = path.join(userDataDir, 'kuro-desktop-config.json');
    this.state = this._load();
  }

  _load() {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    if (!fs.existsSync(this.filePath)) {
      return structuredClone(DEFAULT_STATE);
    }
    const raw = fs.readFileSync(this.filePath, 'utf8');
    const parsed = safeParseJson(raw, null);
    if (!parsed || typeof parsed !== 'object') {
      return structuredClone(DEFAULT_STATE);
    }

    const common = normalizeCommonFields(parsed);

    // Native v2 schema (remote-only)
    if (parsed.version === 2 || (!Array.isArray(parsed.profiles) && 'setupCompleted' in parsed)) {
      const normalizedRemoteUrl = tryNormalizeHubUrl(parsed.remoteUrl);
      const wasLocalOnly = parsed.mode === 'local';
      const setupCompleted = !wasLocalOnly && Boolean(parsed.setupCompleted) && Boolean(normalizedRemoteUrl);
      return {
        version: 2,
        setupCompleted,
        remoteUrl: normalizedRemoteUrl,
        remoteName: String(parsed.remoteName || '').trim().slice(0, 60),
        blockSlowExternalFonts: parsed.blockSlowExternalFonts !== false,
        theme: parsed.theme === 'dark' ? 'dark' : 'light',
        ...common,
      };
    }

    // Legacy v1 migration: migrate saved remote profile if present; otherwise show remote onboarding
    const profiles = Array.isArray(parsed.profiles) ? parsed.profiles.filter(Boolean) : [];
    const activeProfile = profiles.find((p) => p.id === parsed.activeProfileId) || null;
    const candidateRemote =
      activeProfile && activeProfile.mode === 'remote' && tryNormalizeHubUrl(activeProfile.url)
        ? activeProfile
        : profiles.find((p) => p.mode === 'remote' && Boolean(tryNormalizeHubUrl(p.url))) || null;

    if (candidateRemote) {
      const normalizedUrl = tryNormalizeHubUrl(candidateRemote.url);
      return {
        version: 2,
        setupCompleted: true,
        remoteUrl: normalizedUrl,
        remoteName: String(candidateRemote.name || '').trim().slice(0, 60),
        blockSlowExternalFonts: candidateRemote.blockSlowExternalFonts !== false,
        theme: parsed.theme === 'dark' ? 'dark' : 'light',
        ...common,
      };
    }

    return {
      version: 2,
      setupCompleted: false,
      remoteUrl: '',
      remoteName: '',
      blockSlowExternalFonts: true,
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      ...common,
    };
  }

  _save() {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getSnapshot() {
    return structuredClone(this.state);
  }

  getActiveProfile() {
    if (!this.state.setupCompleted || !this.state.remoteUrl) {
      return null;
    }
    const host = extractHostLabel(this.state.remoteUrl);
    return {
      id: 'remote-hub',
      mode: 'remote',
      name: this.state.remoteName || host || '远端 Kuro Hub',
      url: this.state.remoteUrl,
      blockSlowExternalFonts: this.state.blockSlowExternalFonts !== false,
    };
  }

  setRemoteMode({ url, name = '', blockSlowExternalFonts } = {}) {
    const normalizedUrl = normalizeHubUrl(url);
    const trimmedName = String(name || '').trim().slice(0, 60);
    this.state.version = 2;
    this.state.setupCompleted = true;
    this.state.remoteUrl = normalizedUrl;
    this.state.remoteName = trimmedName || extractHostLabel(normalizedUrl);
    if (typeof blockSlowExternalFonts === 'boolean') {
      this.state.blockSlowExternalFonts = blockSlowExternalFonts;
    }
    this._save();
    return this.getSnapshot();
  }

  resetConnection() {
    this.state.version = 2;
    this.state.setupCompleted = false;
    // Preserve remoteUrl & remoteName as convenience defaults when re-configuring
    this._save();
    return this.getSnapshot();
  }

  setTheme(theme) {
    const normalized = theme === 'dark' ? 'dark' : 'light';
    if (this.state.theme !== normalized) {
      this.state.theme = normalized;
      this._save();
    }
    return this.state.theme;
  }

  isCertTrusted(hostPort, fingerprint) {
    if (!hostPort || !fingerprint) return false;
    const saved = this.state.trustedCerts[hostPort];
    return Boolean(saved && saved.fingerprint === fingerprint);
  }

  trustCert(hostPort, certInfo) {
    this.state.trustedCerts[hostPort] = {
      fingerprint: certInfo.fingerprint,
      subjectName: certInfo.subjectName || '',
      issuerName: certInfo.issuerName || '',
      validExpiry: certInfo.validExpiry || 0,
      trustedAt: new Date().toISOString(),
    };
    this._save();
    return structuredClone(this.state.trustedCerts[hostPort]);
  }

  revokeCert(hostPort) {
    if (this.state.trustedCerts[hostPort]) {
      delete this.state.trustedCerts[hostPort];
      this._save();
      return true;
    }
    return false;
  }

  updateWindowBounds(bounds) {
    if (!bounds || bounds.width < 400 || bounds.height < 300) return;
    this.state.windowBounds = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
    };
    this._save();
  }

  updatePreferences(patch) {
    if (!patch || typeof patch !== 'object') return structuredClone(this.state.preferences);
    this.state.preferences = {
      ...this.state.preferences,
      ...(typeof patch.minimizeToTray === 'boolean'
        ? { minimizeToTray: patch.minimizeToTray }
        : {}),
      ...(typeof patch.autoReconnect === 'boolean' ? { autoReconnect: patch.autoReconnect } : {}),
      ...(typeof patch.launchAtLogin === 'boolean' ? { launchAtLogin: patch.launchAtLogin } : {}),
    };
    this._save();
    return structuredClone(this.state.preferences);
  }
}
