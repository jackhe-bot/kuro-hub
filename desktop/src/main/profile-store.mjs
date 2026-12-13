import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_STATE = Object.freeze({
  version: 1,
  activeProfileId: 'local-standalone',
  profiles: [
    {
      id: 'local-standalone',
      name: '本地单机模式',
      mode: 'local',
      url: '',
      description: '零 Docker · 内置 Node 24 + SQLite · 断网离线可用',
      blockSlowExternalFonts: true,
      createdAt: '2026-12-13T00:00:00.000Z',
    },
  ],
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
    const profiles = Array.isArray(parsed.profiles) ? parsed.profiles.filter(Boolean) : [];
    const hasLocal = profiles.some((p) => p.id === 'local-standalone' || p.mode === 'local');
    if (!hasLocal) {
      profiles.unshift(structuredClone(DEFAULT_STATE.profiles[0]));
    }
    const activeExists = profiles.some((p) => p.id === parsed.activeProfileId);
    return {
      version: 1,
      activeProfileId: activeExists ? parsed.activeProfileId : profiles[0].id,
      profiles,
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

  _save() {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getSnapshot() {
    return structuredClone(this.state);
  }

  getProfile(id) {
    return this.state.profiles.find((p) => p.id === id) || null;
  }

  getActiveProfile() {
    return this.getProfile(this.state.activeProfileId) || this.state.profiles[0];
  }

  setActiveProfile(id) {
    const profile = this.getProfile(id);
    if (!profile) {
      throw new Error(`未找到服务器配置: ${id}`);
    }
    this.state.activeProfileId = profile.id;
    this._save();
    return structuredClone(profile);
  }

  upsertRemoteProfile(input) {
    const name = String(input?.name || '').trim();
    if (!name) {
      throw new Error('请输入服务器名称');
    }
    const url = normalizeHubUrl(input?.url);
    const description = String(input?.description || '').trim();
    const blockSlowExternalFonts = input?.blockSlowExternalFonts !== false;
    const id = input?.id ? String(input.id) : `remote-${crypto.randomBytes(4).toString('hex')}`;

    const existingIdx = this.state.profiles.findIndex((p) => p.id === id);
    if (existingIdx >= 0 && this.state.profiles[existingIdx].mode === 'local') {
      throw new Error('内置本地单机模式不可修改为远端配置');
    }

    const record = {
      id,
      name: name.slice(0, 60),
      mode: 'remote',
      url,
      description: description.slice(0, 120),
      blockSlowExternalFonts,
      createdAt:
        existingIdx >= 0 ? this.state.profiles[existingIdx].createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    if (existingIdx >= 0) {
      this.state.profiles[existingIdx] = record;
    } else {
      this.state.profiles.push(record);
    }
    this._save();
    return structuredClone(record);
  }

  deleteRemoteProfile(id) {
    const idx = this.state.profiles.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    if (this.state.profiles[idx].mode === 'local') {
      throw new Error('不能删除内置的本地单机模式');
    }
    this.state.profiles.splice(idx, 1);
    if (this.state.activeProfileId === id) {
      this.state.activeProfileId = this.state.profiles[0].id;
    }
    this._save();
    return true;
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
    if (!patch || typeof patch !== 'object') return this.state.preferences;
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
