import fs from 'node:fs';
import path from 'node:path';
import { isValidHttpUrl } from '../http-utils.mjs';
import { describeSite, siteError, validateSitePatch } from '../site-access.mjs';
import { isIgnorableAccessLogAnomaly } from '../access-log-classification.mjs';

const MAX_BACKUPS_RETAINED = 30;
const AUTO_RENEW_COOLDOWN_MS = 12 * 3600 * 1000;
const SAFE_RULE_DOMAIN_RE = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function isValidRuleDomain(domain) {
  const d = String(domain || '').trim();
  if (!d || d.length > 253) return false;
  return SAFE_RULE_DOMAIN_RE.test(d);
}

function normalizeTimestamp(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  const str = String(value).trim();
  if (/^\d{9,13}$/.test(str)) {
    const num = Number(str);
    const ms = num < 1e12 ? num * 1000 : num;
    return new Date(ms).toISOString();
  }
  return str;
}

function computeDaysLeft(expiresAt) {
  const iso = normalizeTimestamp(expiresAt);
  if (!iso) return null;
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return null;
  return Math.ceil(ms / (24 * 3600 * 1000));
}

function redactHeaders(headers = {}, lanAuthHeader = '') {
  const out = {};
  const lanKeyLower = String(lanAuthHeader || '').toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    const strVal = String(v ?? '');
    const lower = k.toLowerCase();
    if (
      strVal !== '' &&
      (lower === lanKeyLower || /(auth|token|secret|cookie|password|api-key)/i.test(lower))
    ) {
      out[k] = '***';
    } else {
      out[k] = strVal;
    }
  }
  return out;
}

function safeReasonSlug(reason) {
  return (
    String(reason || 'manual')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'manual'
  );
}

function buildPairedDomains(webRules = [], groups = [], certificates = []) {
  const groupMap = new Map(groups.map((g) => [String(g.id), g.name]));
  const certMap = new Map(certificates.map((c) => [String(c.id), c]));
  const byDomain = new Map();

  for (const rule of webRules) {
    const domain = String(rule.domain || rule.listen_domain || '').trim().toLowerCase();
    if (!domain) continue;
    if (!byDomain.has(domain)) {
      byDomain.set(domain, {
        domain,
        groupId: rule.groupId || rule.group_id || '',
        groupName: groupMap.get(String(rule.groupId || rule.group_id || '')) || 'Default',
        defaultRule: null,
        homeRule: null,
        allEnabled: true,
        certificateId: rule.certificateId || rule.certificate_id || '',
        certName: '',
        certDaysLeft: null,
      });
    }
    const entry = byDomain.get(domain);
    const listener = String(rule.listener || 'default').toLowerCase();
    if (listener === 'home') entry.homeRule = rule;
    else entry.defaultRule = rule;

    if (rule.certificateId || rule.certificate_id) {
      entry.certificateId = rule.certificateId || rule.certificate_id;
    }
    if (rule.groupId || rule.group_id) {
      entry.groupId = rule.groupId || rule.group_id;
      entry.groupName = groupMap.get(String(entry.groupId)) || entry.groupName;
    }
  }

  const paired = [];
  for (const entry of byDomain.values()) {
    const rulesPresent = [entry.defaultRule, entry.homeRule].filter(Boolean);
    entry.allEnabled = rulesPresent.length > 0 && rulesPresent.every((r) => r.enabled !== false);
    const cert = certMap.get(String(entry.certificateId));
    if (cert) {
      entry.certName = cert.name || '';
      entry.certDaysLeft = cert.daysLeft;
    }
    paired.push(entry);
  }

  return paired.sort((a, b) => a.domain.localeCompare(b.domain));
}

export class OpenLuckyAdapter {
  constructor(config) {
    this.config = config;
    this.url = config.openlucky.url;
    this.username = config.openlucky.username;
    this.password = config.openlucky.password;
    this.publicUrl = config.openlucky.publicUrl || '';
    this.lanAuthHeader = config.openlucky.lanAuthHeader || 'X-Lan-Auth-Bypass';
    this.isDemo = Boolean(config.demoMode);
    this.isUnconfigured = !this.isDemo && !this.url;
    this.backupDir = path.join(config.dataDir, 'backups', 'openlucky');
    this._sessionCookie = '';
    this._autoRenewCooldown = new Map();

    fs.mkdirSync(this.backupDir, { recursive: true });
    this._initDemoState();
  }

  _initDemoState() {
    const now = Date.now();
    const daysFromNow = (d) => new Date(now + d * 86400 * 1000).toISOString();

    this._demoGroups = [
      { id: 'grp_core', name: '基础网络 Core', position: 1 },
      { id: 'grp_ai', name: 'AI 与智能', position: 2 },
      { id: 'grp_media', name: '影音媒体', position: 3 },
      { id: 'grp_files', name: '文件与网盘', position: 4 },
      { id: 'grp_ops', name: '运维与监控', position: 5 },
      { id: 'grp_other', name: '其他服务', position: 6 },
    ];

    this._demoCertificates = [
      {
        id: 'cert_wildcard',
        name: '*.example.com (Wildcard)',
        domains: ['*.example.com', 'example.com'],
        issuer: "Let's Encrypt",
        state: 'valid',
        autoRenew: true,
        imported: false,
        expiresAt: daysFromNow(64),
        lastAttempt: new Date(now - 86400000).toISOString(),
      },
      {
        id: 'cert_ops',
        name: 'ops-lab.example.com',
        domains: ['grafana.example.com', 'lab.example.com', '*.ops.example.com'],
        issuer: "Let's Encrypt",
        state: 'valid',
        autoRenew: true,
        imported: false,
        expiresAt: daysFromNow(24),
        lastAttempt: new Date(now - 3600000 * 36).toISOString(),
      },
      {
        id: 'cert_edge',
        name: 'edge.example.com',
        domains: ['edge.example.com'],
        issuer: 'ZeroSSL',
        state: 'valid',
        autoRenew: true,
        imported: false,
        expiresAt: daysFromNow(12),
        lastAttempt: new Date(now - 3600000 * 12).toISOString(),
      },
    ];

    this._demoWebRules = [
      // 1. 双端互通 + 清洗头
      {
        id: 'web_hub_default',
        name: 'HomeNet Hub (External)',
        domain: 'hub.example.com',
        listener: 'default',
        target: 'http://10.0.0.10:8787',
        certificateId: 'cert_wildcard',
        groupId: 'grp_core',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: { [this.lanAuthHeader]: '' },
        options: { http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 15, responseTimeoutSec: 60 },
      },
      {
        id: 'web_hub_home',
        name: 'HomeNet Hub (LAN)',
        domain: 'hub.example.com',
        listener: 'home',
        target: 'http://10.0.0.10:8787',
        certificateId: 'cert_wildcard',
        groupId: 'grp_core',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: {},
        options: { http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 15, responseTimeoutSec: 60 },
      },
      // 2. 双端互通 + 内外分流 + 清洗头
      {
        id: 'web_nas_default',
        name: 'NAS Console (External)',
        domain: 'nas.example.com',
        listener: 'default',
        target: 'http://10.0.0.20:5000',
        certificateId: 'cert_wildcard',
        groupId: 'grp_files',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: { [this.lanAuthHeader]: '' },
        options: { http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 15, responseTimeoutSec: 90 },
      },
      {
        id: 'web_nas_home',
        name: 'NAS Console (LAN)',
        domain: 'nas.example.com',
        listener: 'home',
        target: 'http://10.0.0.20:5001',
        certificateId: 'cert_wildcard',
        groupId: 'grp_files',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: {},
        options: { http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 10, responseTimeoutSec: 90 },
      },
      // 3. 双端互通 + WAF · SSO + 清洗头
      {
        id: 'web_ai_default',
        name: 'AI Workspace (External)',
        domain: 'ai.example.com',
        listener: 'default',
        target: this.config.waf?.defaultUpstream || 'http://127.0.0.1:25810',
        certificateId: 'cert_wildcard',
        groupId: 'grp_ai',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: { [this.lanAuthHeader]: '' },
        options: {
          waf: true,
          sso: true,
          http2: true,
          http3: true,
          upstreamProtocol: 'auto',
          connectTimeoutSec: 15,
          responseTimeoutSec: 120,
        },
      },
      {
        id: 'web_ai_home',
        name: 'AI Workspace (LAN)',
        domain: 'ai.example.com',
        listener: 'home',
        target: 'http://10.0.0.31:3000',
        certificateId: 'cert_wildcard',
        groupId: 'grp_ai',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: {},
        options: { http2: true, http3: true, upstreamProtocol: 'auto', connectTimeoutSec: 15, responseTimeoutSec: 120 },
      },
      // 4. 双端互通 + 内外分流 + WAF
      {
        id: 'web_media_default',
        name: 'Media Theater (External)',
        domain: 'media.example.com',
        listener: 'default',
        target: this.config.waf?.defaultUpstream || 'http://127.0.0.1:25810',
        certificateId: 'cert_wildcard',
        groupId: 'grp_media',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: { [this.lanAuthHeader]: '' },
        options: { waf: true, http2: true, http3: false, upstreamProtocol: 'http1.1', connectTimeoutSec: 15, responseTimeoutSec: 180 },
      },
      {
        id: 'web_media_home',
        name: 'Media Theater (LAN)',
        domain: 'media.example.com',
        listener: 'home',
        target: 'http://10.0.0.22:8097',
        certificateId: 'cert_wildcard',
        groupId: 'grp_media',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: {},
        options: { http2: true, http3: false, upstreamProtocol: 'http1.1', connectTimeoutSec: 10, responseTimeoutSec: 180 },
      },
      // 5. 仅公网 + WAF + 即将到期证书
      {
        id: 'web_edge_default',
        name: 'Edge API Gateway (External)',
        domain: 'edge.example.com',
        listener: 'default',
        target: 'http://10.0.0.12:8443',
        certificateId: 'cert_edge',
        groupId: 'grp_core',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: { [this.lanAuthHeader]: '' },
        options: { waf: true, http2: true, http3: true, upstreamProtocol: 'http2', connectTimeoutSec: 10, responseTimeoutSec: 60 },
      },
      // 6. 仅内网
      {
        id: 'web_grafana_home',
        name: 'Metrics Dashboard (LAN)',
        domain: 'grafana.example.com',
        listener: 'home',
        target: 'http://10.0.0.40:3000',
        certificateId: 'cert_ops',
        groupId: 'grp_ops',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: {},
        options: { http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 10, responseTimeoutSec: 60 },
      },
      // 7. 双端互通 + SSO · WAF + 清洗头
      {
        id: 'web_vault_default',
        name: 'Vault Cloud Drive (External)',
        domain: 'vault.example.com',
        listener: 'default',
        target: 'http://10.0.0.25:8080',
        certificateId: 'cert_wildcard',
        groupId: 'grp_files',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: { [this.lanAuthHeader]: '' },
        options: { sso: true, waf: true, http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 15, responseTimeoutSec: 90 },
      },
      {
        id: 'web_vault_home',
        name: 'Vault Cloud Drive (LAN)',
        domain: 'vault.example.com',
        listener: 'home',
        target: 'http://10.0.0.25:8080',
        certificateId: 'cert_wildcard',
        groupId: 'grp_files',
        enabled: true,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: {},
        options: { http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 15, responseTimeoutSec: 90 },
      },
      // 8. 已停用服务
      {
        id: 'web_lab_default',
        name: 'Sandbox Lab (External)',
        domain: 'lab.example.com',
        listener: 'default',
        target: 'http://10.0.0.99:9000',
        certificateId: 'cert_ops',
        groupId: 'grp_other',
        enabled: false,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: { [this.lanAuthHeader]: '' },
        options: { http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 15, responseTimeoutSec: 60 },
      },
      {
        id: 'web_lab_home',
        name: 'Sandbox Lab (LAN)',
        domain: 'lab.example.com',
        listener: 'home',
        target: 'http://10.0.0.99:9000',
        certificateId: 'cert_ops',
        groupId: 'grp_other',
        enabled: false,
        httpsRedirect: true,
        preserveHost: true,
        requestHeaders: {},
        options: { http2: true, http3: false, upstreamProtocol: 'auto', connectTimeoutSec: 15, responseTimeoutSec: 60 },
      },
    ];

    this._demoDdns = [
      {
        id: 'ddns_main',
        name: 'Main IPv4 DDNS',
        provider: 'cloudflare',
        domain: 'home.example.com',
        recordType: 'A',
        ip: '198.51.100.25',
        enabled: true,
        status: 'synced',
        updatedAt: new Date(now - 600000).toISOString(),
      },
      {
        id: 'ddns_v6',
        name: 'Gateway IPv6 DDNS',
        provider: 'cloudflare',
        domain: 'v6.example.com',
        recordType: 'AAAA',
        ip: '2001:db8::25',
        enabled: true,
        status: 'synced',
        updatedAt: new Date(now - 1200000).toISOString(),
      },
    ];

    this._demoSeq = 100;
  }

  async _login() {
    if (!this.url) throw new Error('OPENLUCKY_URL is not configured');
    const res = await fetch(`${this.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-OpenLucky': '1',
      },
      body: JSON.stringify({
        username: this.username || 'admin',
        password: this.password || '',
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      throw new Error(`OpenLucky login failed (HTTP ${res.status})`);
    }
    const setCookie = res.headers.get('set-cookie') || '';
    const match = setCookie.match(/openlucky_session=[^;]+/i);
    if (!match) {
      throw new Error('OpenLucky login did not return openlucky_session cookie');
    }
    this._sessionCookie = match[0];
  }

  async _api(pathname, options = {}, retried = false) {
    if (!this._sessionCookie) await this._login();

    const res = await fetch(`${this.url}${pathname}`, {
      ...options,
      headers: {
        Cookie: this._sessionCookie,
        'X-OpenLucky': '1',
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(12000),
    });

    if (res.status === 401 && !retried) {
      this._sessionCookie = '';
      await this._login();
      return this._api(pathname, options, true);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`OpenLucky API ${pathname} failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
      err.statusCode = res.status >= 400 && res.status < 500 ? res.status : 502;
      throw err;
    }

    if (res.status === 204) return {};
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return res.json();
    }
    return { raw: await res.text() };
  }

  _pruneOldBackups() {
    const files = fs
      .readdirSync(this.backupDir)
      .filter((f) => f.startsWith('backup-') && f.endsWith('.json'))
      .sort()
      .reverse();

    for (const stale of files.slice(MAX_BACKUPS_RETAINED)) {
      try {
        fs.unlinkSync(path.join(this.backupDir, stale));
      } catch {
        // ignore
      }
    }
  }

  /**
   * 写前强制备份统一入口
   */
  async _backupBeforeWrite(reason = 'write') {
    return this.exportBackup(reason);
  }

  _assertConfigured() {
    if (this.isUnconfigured) {
      const err = new Error('OpenLucky is not configured (set OPENLUCKY_URL)');
      err.statusCode = 503;
      throw err;
    }
  }

  /**
   * 铁律：所有写操作执行前必须先成功导出备份并落盘，失败立即中止写操作
   */
  async exportBackup(reason = 'manual') {
    this._assertConfigured();
    fs.mkdirSync(this.backupDir, { recursive: true });
    let snapshot;

    if (this.isDemo) {
      snapshot = {
        exportedAt: new Date().toISOString(),
        mode: 'demo',
        reason,
        groups: this._demoGroups,
        web: this._demoWebRules,
        certificates: this._demoCertificates,
        ddns: this._demoDdns,
      };
    } else {
      let exported = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          exported = await this._api('/api/v1/backup/export', {
            method: 'POST',
            body: JSON.stringify({
              password: this.password || 'homenet-hub-backup',
            }),
          });
          break;
        } catch (err) {
          lastErr = err;
          const msg = String(err?.message || '');
          const isBusy = msg.includes('请等待任务结束') || msg.toLowerCase().includes('busy');
          if (!isBusy || attempt === 2) break;
          await new Promise((r) => setTimeout(r, attempt === 0 ? 800 : 1500));
        }
      }

      if (exported) {
        snapshot = exported;
      } else {
        const msg = String(lastErr?.message || '');
        const isBusy = msg.includes('请等待任务结束') || msg.toLowerCase().includes('busy');
        if (!isBusy) throw lastErr;
        // Fallback: capture complete live resource JSON snapshot so pre-write backup always succeeds
        const [webRes, certRes, ddnsRes, grpRes] = await Promise.all([
          this._api('/api/v1/resources/web'),
          this._api('/api/v1/resources/certificates'),
          this._api('/api/v1/resources/ddns').catch(() => ({ items: [] })),
          this._api('/api/v1/groups').catch(() => ({ items: [] })),
        ]);
        snapshot = {
          exportedAt: new Date().toISOString(),
          mode: 'live',
          source: 'api-snapshot-fallback',
          reason,
          groups: grpRes,
          web: webRes,
          certificates: certRes,
          ddns: ddnsRes,
        };
      }
    }

    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const slug = safeReasonSlug(reason);
    const filename = `backup-${ts}-${slug}.json`;
    const fullPath = path.join(this.backupDir, filename);
    const content = JSON.stringify(snapshot, null, 2);
    fs.writeFileSync(fullPath, content, { encoding: 'utf8', mode: 0o600 });
    this._pruneOldBackups();

    return {
      filename,
      fullPath,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      createdAt: new Date().toISOString(),
      reason: slug,
    };
  }

  listBackups() {
    if (!fs.existsSync(this.backupDir)) return [];
    const files = fs
      .readdirSync(this.backupDir)
      .filter((f) => f.startsWith('backup-') && f.endsWith('.json'))
      .sort()
      .reverse();

    return files.map((filename) => {
      const fullPath = path.join(this.backupDir, filename);
      const stat = fs.statSync(fullPath);
      const match = filename.match(
        /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(.+)\.json$/i
      );
      const reason = match ? match[1] : 'manual';
      return {
        filename,
        createdAt: stat.mtime.toISOString(),
        reason,
        sizeBytes: stat.size,
      };
    });
  }

  _normalizeCert(raw) {
    const statusObj = raw && typeof raw.status === 'object' && raw.status !== null ? raw.status : {};
    const expiresAt = normalizeTimestamp(
      raw.expiresAt || raw.expires_at || raw.not_after || statusObj.expires_at || statusObj.not_after || ''
    );
    const lastAttempt = normalizeTimestamp(
      raw.lastAttempt || raw.last_attempt || statusObj.last_attempt || ''
    );
    const daysLeft = computeDaysLeft(expiresAt);
    const stateStr =
      raw.state ||
      statusObj.state ||
      (typeof raw.status === 'string' ? raw.status : 'valid');
    const rawDomains = Array.isArray(raw.domains) && raw.domains.length
      ? raw.domains
      : Array.isArray(statusObj.domains)
        ? statusObj.domains
        : [];
    return {
      id: String(raw.id || ''),
      name: String(raw.name || ''),
      domains: rawDomains.map(String),
      issuer: String(raw.issuer || statusObj.issuer || ''),
      state: String(stateStr || 'valid'),
      autoRenew: raw.autoRenew !== false && raw.auto_renew !== false,
      imported: Boolean(raw.imported),
      expiresAt,
      daysLeft,
      lastAttempt,
    };
  }

  _normalizeDdns(raw) {
    const statusObj = raw && typeof raw.status === 'object' && raw.status !== null ? raw.status : {};
    return {
      id: String(raw.id || ''),
      name: String(raw.name || ''),
      provider: String(raw.provider || raw.source || ''),
      domain: String(raw.domain || ''),
      recordType: String(raw.recordType || raw.record_type || 'A'),
      ip: String(raw.ip || statusObj.ip || raw.source_value || ''),
      enabled: raw.enabled !== false,
      status: String(
        typeof raw.status === 'string'
          ? raw.status
          : statusObj.error
            ? 'error'
            : statusObj.message || 'synced'
      ),
      updatedAt: normalizeTimestamp(
        raw.updatedAt || raw.updated_at || statusObj.last_attempt || ''
      ),
    };
  }

  _normalizeWebRule(raw) {
    const rawOptions = raw.options && typeof raw.options === 'object' ? { ...raw.options } : {};
    const rawHeaders =
      raw.requestHeaders ||
      raw.request_headers ||
      rawOptions.request_headers ||
      rawOptions.requestHeaders ||
      {};
    const hasSanitizeHeader =
      Object.prototype.hasOwnProperty.call(rawHeaders, this.lanAuthHeader) &&
      String(rawHeaders[this.lanAuthHeader] ?? '') === '';
    const safeHeaders = redactHeaders(rawHeaders, this.lanAuthHeader);
    if (rawOptions.request_headers) {
      rawOptions.request_headers = safeHeaders;
    }
    if (rawOptions.requestHeaders) {
      rawOptions.requestHeaders = safeHeaders;
    }
    return {
      id: String(raw.id || ''),
      name: String(raw.name || ''),
      domain: String(raw.domain || raw.listen_domain || ''),
      listener: String(raw.listener || 'default'),
      target: String(raw.target || raw.backend || ''),
      certificateId: String(raw.certificateId || raw.certificate_id || ''),
      groupId: String(raw.groupId || raw.group_id || ''),
      enabled: raw.enabled !== false,
      httpsRedirect: raw.httpsRedirect !== false && raw.https_redirect !== false,
      preserveHost: raw.preserveHost !== false && raw.preserve_host !== false,
      sanitizeLanAuthHeader:
        raw.sanitizeLanAuthHeader !== undefined
          ? Boolean(raw.sanitizeLanAuthHeader)
          : hasSanitizeHeader,
      requestHeaders: safeHeaders,
      options: rawOptions,
    };
  }

  _buildOverviewPayload({ mode, status, groups, webRules, certificates, ddns, message = '' }) {
    const normGroups = groups.map((g) => ({
      id: String(g.id || ''),
      name: String(g.name || ''),
      position: Number(g.position || 0),
    }));
    const normCerts = certificates.map((c) => this._normalizeCert(c));
    const normWeb = webRules.map((w) => this._normalizeWebRule(w));
    const normDdns = Array.isArray(ddns) ? ddns.map((d) => this._normalizeDdns(d)) : [];
    const pairedDomains = buildPairedDomains(normWeb, normGroups, normCerts);
    const backups = this.listBackups();

    const rulesEnabled = normWeb.filter((r) => r.enabled).length;
    const certsExpiringSoon = normCerts.filter(
      (c) => c.daysLeft !== null && c.daysLeft <= 14
    ).length;

    return {
      mode,
      status,
      message,
      publicUrl: this.publicUrl,
      groups: normGroups,
      webRules: normWeb,
      pairedDomains,
      certificates: normCerts,
      ddns: normDdns,
      backups,
      summary: {
        rulesTotal: normWeb.length,
        rulesEnabled,
        domainsTotal: pairedDomains.length,
        certsTotal: normCerts.length,
        certsExpiringSoon,
        ddnsTotal: normDdns.length,
      },
    };
  }

  async getOverview() {
    if (this.isUnconfigured) {
      return {
        status: 'unconfigured',
        mode: 'unconfigured',
        configured: false,
        message: 'OpenLucky is not configured',
        publicUrl: this.publicUrl,
        groups: [],
        webRules: [],
        rules: [],
        pairedDomains: [],
        certificates: [],
        ddns: [],
        backups: [],
        alerts: [],
        summary: {
          totalRules: 0,
          enabledRules: 0,
          totalCerts: 0,
          expiringCerts: 0,
          expiredCerts: 0,
          rulesTotal: 0,
          rulesEnabled: 0,
          domainsTotal: 0,
          certsTotal: 0,
          certsExpiringSoon: 0,
          ddnsTotal: 0,
        },
      };
    }

    if (this.isDemo) {
      return this._buildOverviewPayload({
        mode: 'demo',
        status: 'demo',
        groups: this._demoGroups,
        webRules: this._demoWebRules,
        certificates: this._demoCertificates,
        ddns: this._demoDdns,
      });
    }

    try {
      const [webRes, certRes, ddnsRes, grpRes] = await Promise.all([
        this._api('/api/v1/resources/web'),
        this._api('/api/v1/resources/certificates'),
        this._api('/api/v1/resources/ddns').catch(() => ({ items: [] })),
        this._api('/api/v1/groups').catch(() => ({ items: [] })),
      ]);

      const extractList = (obj) => {
        if (Array.isArray(obj)) return obj;
        if (Array.isArray(obj?.items)) return obj.items;
        if (Array.isArray(obj?.data)) return obj.data;
        if (Array.isArray(obj?.groups)) return obj.groups;
        return [];
      };

      return this._buildOverviewPayload({
        mode: 'live',
        status: 'connected',
        groups: extractList(grpRes),
        webRules: extractList(webRes),
        certificates: extractList(certRes),
        ddns: extractList(ddnsRes),
      });
    } catch (err) {
      return this._buildOverviewPayload({
        mode: 'live',
        status: 'error',
        message: err.message,
        groups: [],
        webRules: [],
        certificates: [],
        ddns: [],
      });
    }
  }

  async createWebRule(payload = {}) {
    this._assertConfigured();
    const domain = String(payload.domain || '').trim().toLowerCase();
    if (!isValidRuleDomain(domain)) {
      const err = new Error('Valid domain is required');
      err.statusCode = 400;
      throw err;
    }

    const listenerMode = String(payload.listener || 'default').toLowerCase();
    const listeners =
      listenerMode === 'both' ? ['default', 'home'] : [listenerMode === 'home' ? 'home' : 'default'];

    // Validate all targets BEFORE taking backup or writing anything
    for (const listener of listeners) {
      const target =
        listener === 'home'
          ? String(payload.homeTarget || payload.target || '').trim()
          : String(payload.defaultTarget || payload.target || '').trim();
      if (!isValidHttpUrl(target, { allowEmpty: false })) {
        const err = new Error(`Valid http:// or https:// target URL is required for ${listener} listener`);
        err.statusCode = 400;
        throw err;
      }
    }

    // Mandatory pre-write backup snapshot
    const backup = await this.exportBackup(`create-web-${domain}`);

    const created = [];
    for (const listener of listeners) {
      const target =
        listener === 'home'
          ? String(payload.homeTarget || payload.target || '').trim()
          : String(payload.defaultTarget || payload.target || '').trim();

      if (!target) {
        const err = new Error(`Target URL is required for ${listener} listener`);
        err.statusCode = 400;
        throw err;
      }

      const requestHeaders = { ...(payload.requestHeaders || payload.request_headers || {}) };
      const shouldSanitize = payload.sanitizeLanAuthHeader !== false;
      if (shouldSanitize && listener === 'default') {
        requestHeaders[this.lanAuthHeader] = '';
      }

      const rulePayload = {
        name:
          listeners.length > 1
            ? `${payload.name || domain} (${listener === 'home' ? 'LAN' : 'External'})`
            : String(payload.name || domain).trim(),
        domain,
        listener,
        target,
        certificateId: String(payload.certificateId || payload.certificate_id || ''),
        groupId: String(payload.groupId || payload.group_id || ''),
        enabled: payload.enabled !== false,
        httpsRedirect: payload.httpsRedirect !== false,
        preserveHost: payload.preserveHost !== false,
        requestHeaders,
        options: payload.options || {},
      };

      if (this.isDemo) {
        this._demoSeq += 1;
        const item = { id: `web_${this._demoSeq}`, ...rulePayload };
        this._demoWebRules.push(item);
        created.push(this._normalizeWebRule(item));
      } else {
        const rawOptions = { ...(rulePayload.options || {}) };
        delete rawOptions.sso;
        delete rawOptions.sso_enabled;
        delete rawOptions.waf;
        const mergedOptions = {
          access_mode: 'both',
          connect_timeout: 10,
          http1: true,
          http2: true,
          http3: false,
          response_headers: {},
          response_timeout: 60,
          rewrite_location: false,
          tls_min: '1.2',
          upstream_version: 'auto',
          ...rawOptions,
          request_headers: {
            ...(rulePayload.options?.request_headers || {}),
            ...(rulePayload.requestHeaders || {}),
          },
        };
        const res = await this._api('/api/v1/resources/web', {
          method: 'POST',
          body: JSON.stringify({
            name: rulePayload.name,
            domain: rulePayload.domain,
            listener: rulePayload.listener,
            target: rulePayload.target,
            certificate_id: rulePayload.certificateId || undefined,
            group_id: rulePayload.groupId || undefined,
            enabled: rulePayload.enabled,
            https_redirect: rulePayload.httpsRedirect,
            preserve_host: rulePayload.preserveHost,
            options: mergedOptions,
          }),
        });
        created.push(this._normalizeWebRule(res.item || res.data || res));
      }
    }

    return { ok: true, backupFile: backup.filename, created };
  }

  async saveSite(domain, payload = {}, create = false) {
    this._assertConfigured();
    domain = String(domain || '').trim().toLowerCase();
    if (!isValidRuleDomain(domain)) throw siteError('请输入有效域名');
    const patch = validateSitePatch(payload, create);
    const rawResponse = this.isDemo ? this._demoWebRules : await this._api('/api/v1/resources/web');
    const all = Array.isArray(rawResponse) ? rawResponse : rawResponse.items || rawResponse.data || [];
    const raw = all.filter((r) => String(r.domain).toLowerCase() === domain);
    if (create && raw.length) throw siteError('该域名已有站点规则，请编辑现有站点', 409);
    if (!create && !raw.length) throw siteError('站点不存在', 404);
    if (raw.some((r) => !['default', 'home'].includes(r.listener || 'default')) || ['default', 'home'].some((side) => raw.filter((r) => (r.listener || 'default') === side).length > 1)) throw siteError('同一域名存在重复入口规则，请先核实配置', 409);
    const existing = raw.map((r) => this._normalizeWebRule(r));
    const before = describeSite(existing);
    if (!create && payload.revision !== before.revision) throw siteError('站点配置已变化，请刷新后重试', 409);
    const defaults = raw.find((r) => r.listener === 'default') || raw[0];
    if (!defaults && !patch.target) throw siteError('新建站点需填写服务地址');
    // Resolve references before any mutation; retain all unmodified per-entry options/headers.
    if (patch.certificateId || patch.groupId) {
      const overview = await this.getOverview();
      if (overview.status === 'error') throw siteError('无法读取证书或分组，请稍后重试', 503);
      if (patch.certificateId && !overview.certificates.some((c) => c.id === patch.certificateId)) throw siteError('所选证书不存在');
      if (patch.groupId && !overview.groups.some((g) => g.id === patch.groupId)) throw siteError('所选分组不存在');
    }
    const backup = await this.exportBackup(`site-access-${domain}`);
    const changes = [];
    try {
      for (const side of ['default', 'home']) {
        const previous = raw.find((r) => (r.listener || 'default') === side);
        const flag = side === 'home' ? 'lanEnabled' : 'publicEnabled';
        const enabled = patch[flag] ?? (previous ? previous.enabled !== false : false);
        if (!previous && !enabled && !create) continue;
        const base = structuredClone(previous || defaults || {});
        const options = { ...(base.options || {}) };
        if (!options.request_headers && (base.request_headers || base.requestHeaders)) options.request_headers = { ...(base.request_headers || base.requestHeaders) };
        if (side === 'default' && !previous) {
          const headers = { ...(options.request_headers || base.request_headers || {}) };
          for (const key of Object.keys(headers)) if (/auth|token|cookie|remote-user|secret/i.test(key)) headers[key] = '';
          headers[this.lanAuthHeader] = '';
          options.request_headers = headers;
        }
        const next = {
          name: patch.name ?? base.name ?? domain, domain, listener: side, target: patch.target ?? base.target,
          certificate_id: patch.certificateId ?? base.certificate_id ?? base.certificateId ?? '',
          group_id: patch.groupId ?? base.group_id ?? base.groupId ?? '', enabled,
          https_redirect: base.https_redirect ?? base.httpsRedirect ?? true,
          preserve_host: base.preserve_host ?? base.preserveHost ?? true, options,
        };
        if (!isValidHttpUrl(next.target, { allowEmpty: false })) throw siteError('无法确认入口的有效服务地址');
        if (previous && this.isDemo) {
          const item = this._demoWebRules.find((r) => r.id === previous.id);
          changes.push({ previous: structuredClone(item) }); Object.assign(item, next, { certificateId: next.certificate_id, groupId: next.group_id });
        } else if (!previous && this.isDemo) {
          const item = { ...next, id: `web_${++this._demoSeq}`, certificateId: next.certificate_id, groupId: next.group_id };
          this._demoWebRules.push(item); changes.push({ created: item.id });
        } else if (previous) {
          const previousBody = { ...next, ...previous };
          if (JSON.stringify(next) === JSON.stringify(Object.fromEntries(Object.keys(next).map((key) => [key, previous[key]])))) continue;
          await this._api(`/api/v1/resources/web/${encodeURIComponent(previous.id)}`, { method: 'PUT', body: JSON.stringify({ ...next, ...(previous.revision !== undefined ? { revision: previous.revision } : {}) }) });
          changes.push({ previous: previousBody });
        } else {
          const response = await this._api('/api/v1/resources/web', { method: 'POST', body: JSON.stringify(next) });
          const created = response.item || response.data || response;
          if (!created.id) throw siteError('入口创建结果未确认，请刷新检查', 502);
          changes.push({ created: created.id });
        }
      }
    } catch (err) {
      let failed = false;
      for (const change of changes.reverse()) {
        try {
          if (this.isDemo) {
            if (change.created) this._demoWebRules = this._demoWebRules.filter((r) => r.id !== change.created);
            else Object.assign(this._demoWebRules.find((r) => r.id === change.previous.id), change.previous);
          } else if (change.created) await this._api(`/api/v1/resources/web/${encodeURIComponent(change.created)}`, { method: 'DELETE' });
          else {
            const { id, revision, status, ...body } = change.previous;
            await this._api(`/api/v1/resources/web/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) });
          }
        } catch { failed = true; }
      }
      if (failed) throw siteError(`站点保存未完成，部分恢复未确认；请使用备份 ${backup.filename} 核实`, 502);
      throw err;
    }
    const latest = await this.getOverview();
    return { ok: true, backupFile: backup.filename, site: describeSite(latest.webRules.filter((r) => r.domain === domain)) };
  }

  async updateWebRule(id, payload = {}) {
    this._assertConfigured();
    if (!id) {
      const err = new Error('Rule ID is required');
      err.statusCode = 400;
      throw err;
    }
    if (payload.domain !== undefined && !isValidRuleDomain(payload.domain)) {
      const err = new Error('Invalid domain format');
      err.statusCode = 400;
      throw err;
    }
    if (payload.target !== undefined && !isValidHttpUrl(payload.target, { allowEmpty: false })) {
      const err = new Error('Invalid target URL (must be http:// or https://)');
      err.statusCode = 400;
      throw err;
    }
    const backup = await this.exportBackup(`update-web-${id}`);

    if (this.isDemo) {
      const target = this._demoWebRules.find((r) => r.id === String(id));
      if (!target) {
        const err = new Error('Web rule not found');
        err.statusCode = 404;
        throw err;
      }
      if (payload.name !== undefined) target.name = String(payload.name);
      if (payload.domain !== undefined) target.domain = String(payload.domain).toLowerCase();
      if (payload.listener !== undefined) target.listener = String(payload.listener);
      if (payload.target !== undefined) target.target = String(payload.target);
      if (payload.certificateId !== undefined) target.certificateId = String(payload.certificateId);
      if (payload.groupId !== undefined) target.groupId = String(payload.groupId);
      if (payload.enabled !== undefined) target.enabled = Boolean(payload.enabled);
      if (payload.httpsRedirect !== undefined) target.httpsRedirect = Boolean(payload.httpsRedirect);
      if (payload.preserveHost !== undefined) target.preserveHost = Boolean(payload.preserveHost);
      if (payload.requestHeaders !== undefined) target.requestHeaders = { ...payload.requestHeaders };
      if (payload.sanitizeLanAuthHeader !== undefined) {
        const nextHeaders = { ...(target.requestHeaders || {}) };
        if (payload.sanitizeLanAuthHeader) {
          nextHeaders[this.lanAuthHeader] = '';
        } else {
          delete nextHeaders[this.lanAuthHeader];
        }
        target.requestHeaders = nextHeaders;
      }
      if (payload.options !== undefined) target.options = payload.options;
      return { ok: true, backupFile: backup.filename, rule: this._normalizeWebRule(target) };
    }

    // OpenLucky PUT /api/v1/resources/web/:id requires the complete WebRule payload.
    // Fetch raw unredacted rule first so partial updates (e.g. target/WAF toggle, enabled toggle)
    // preserve name/domain/listener/certificate_id/group_id/options and any secret request_headers.
    let existing = null;
    try {
      const singleRes = await this._api(`/api/v1/resources/web/${encodeURIComponent(id)}`);
      const cand = singleRes?.item || singleRes?.data || singleRes;
      if (cand && typeof cand === 'object' && cand.domain) existing = cand;
    } catch {
      // Fallback to listing all rules
    }
    if (!existing) {
      const listRes = await this._api('/api/v1/resources/web');
      const items = Array.isArray(listRes)
        ? listRes
        : Array.isArray(listRes?.items)
          ? listRes.items
          : Array.isArray(listRes?.data)
            ? listRes.data
            : [];
      existing = items.find((r) => String(r.id) === String(id)) || null;
    }
    if (!existing) {
      const err = new Error('Web rule not found');
      err.statusCode = 404;
      throw err;
    }

    const existingOptions =
      existing.options && typeof existing.options === 'object' ? { ...existing.options } : {};
    const existingReqHeaders =
      existingOptions.request_headers && typeof existingOptions.request_headers === 'object'
        ? { ...existingOptions.request_headers }
        : existing.request_headers && typeof existing.request_headers === 'object'
          ? { ...existing.request_headers }
          : {};

    let mergedReqHeaders = { ...existingReqHeaders };
    if (payload.requestHeaders !== undefined && payload.requestHeaders && typeof payload.requestHeaders === 'object') {
      const nextHeaders = {};
      for (const [hk, hv] of Object.entries(payload.requestHeaders)) {
        // Never overwrite real secret header values with UI redaction placeholder '***'
        if (hv === '***' && Object.prototype.hasOwnProperty.call(existingReqHeaders, hk)) {
          nextHeaders[hk] = existingReqHeaders[hk];
        } else {
          nextHeaders[hk] = hv;
        }
      }
      mergedReqHeaders = nextHeaders;
    }
    if (payload.sanitizeLanAuthHeader !== undefined) {
      if (payload.sanitizeLanAuthHeader) {
        mergedReqHeaders[this.lanAuthHeader] = '';
      } else {
        delete mergedReqHeaders[this.lanAuthHeader];
      }
    }

    const incomingOptions =
      payload.options && typeof payload.options === 'object' ? { ...payload.options } : {};
    if (incomingOptions.request_headers && typeof incomingOptions.request_headers === 'object') {
      const cleanedOptHeaders = {};
      for (const [hk, hv] of Object.entries(incomingOptions.request_headers)) {
        cleanedOptHeaders[hk] =
          hv === '***' && Object.prototype.hasOwnProperty.call(existingReqHeaders, hk)
            ? existingReqHeaders[hk]
            : hv;
      }
      incomingOptions.request_headers = cleanedOptHeaders;
      if (payload.requestHeaders === undefined && payload.sanitizeLanAuthHeader === undefined) {
        mergedReqHeaders = cleanedOptHeaders;
      }
    }

    delete incomingOptions.sso;
    delete incomingOptions.sso_enabled;
    delete incomingOptions.waf;
    const mergedOptions = {
      ...existingOptions,
      ...incomingOptions,
      request_headers: mergedReqHeaders,
    };
    delete mergedOptions.sso;
    delete mergedOptions.sso_enabled;
    delete mergedOptions.waf;

    const fullPutBody = {
      ...(existing.revision !== undefined ? { revision: existing.revision } : {}),
      name: payload.name !== undefined ? String(payload.name) : String(existing.name || existing.domain || ''),
      domain: payload.domain !== undefined ? String(payload.domain).toLowerCase() : String(existing.domain || ''),
      listener: payload.listener !== undefined ? String(payload.listener) : String(existing.listener || 'default'),
      target: payload.target !== undefined ? String(payload.target) : String(existing.target || ''),
      certificate_id:
        payload.certificateId !== undefined
          ? String(payload.certificateId || '')
          : String(existing.certificate_id ?? existing.certificateId ?? ''),
      group_id:
        payload.groupId !== undefined
          ? String(payload.groupId || '')
          : String(existing.group_id ?? existing.groupId ?? ''),
      enabled:
        payload.enabled !== undefined ? Boolean(payload.enabled) : existing.enabled !== false,
      https_redirect:
        payload.httpsRedirect !== undefined
          ? Boolean(payload.httpsRedirect)
          : existing.https_redirect !== false && existing.httpsRedirect !== false,
      preserve_host:
        payload.preserveHost !== undefined
          ? Boolean(payload.preserveHost)
          : existing.preserve_host !== false && existing.preserveHost !== false,
      options: mergedOptions,
    };

    const res = await this._api(`/api/v1/resources/web/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(fullPutBody),
    });
    const returned = res?.item || res?.data || res?.resource || res;
    const resolvedRule =
      returned && typeof returned === 'object' && returned.domain && returned.target
        ? returned
        : { ...existing, ...fullPutBody, id: String(id) };
    return {
      ok: true,
      backupFile: backup.filename,
      rule: this._normalizeWebRule(resolvedRule),
    };
  }

  async deleteWebRule(id) {
    this._assertConfigured();
    if (!id) {
      const err = new Error('Rule ID is required');
      err.statusCode = 400;
      throw err;
    }
    const backup = await this.exportBackup(`delete-web-${id}`);

    if (this.isDemo) {
      const idx = this._demoWebRules.findIndex((r) => r.id === String(id));
      if (idx === -1) {
        const err = new Error('Web rule not found');
        err.statusCode = 404;
        throw err;
      }
      this._demoWebRules.splice(idx, 1);
      return { ok: true, backupFile: backup.filename };
    }

    await this._api(`/api/v1/resources/web/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return { ok: true, backupFile: backup.filename };
  }

  async updateCertificate(id, patch = {}) {
    this._assertConfigured();
    if (!id) {
      const err = new Error('Certificate ID is required');
      err.statusCode = 400;
      throw err;
    }
    if (patch.autoRenew === undefined || typeof patch.autoRenew !== 'boolean') {
      const err = new Error('autoRenew boolean is required');
      err.statusCode = 400;
      throw err;
    }

    const nextAutoRenew = Boolean(patch.autoRenew);
    const backup = await this._backupBeforeWrite(`update-cert-${id}`);

    if (this.isDemo) {
      const cert = this._demoCertificates.find((c) => c.id === String(id));
      if (!cert) {
        const err = new Error('Certificate not found');
        err.statusCode = 404;
        throw err;
      }
      cert.autoRenew = nextAutoRenew;
      return {
        ok: true,
        backupFile: backup.filename,
        certificate: this._normalizeCert(cert),
      };
    }

    let existing = null;
    try {
      const singleRes = await this._api(`/api/v1/resources/certificates/${encodeURIComponent(id)}`);
      existing = singleRes?.item || singleRes?.data || singleRes;
    } catch {
      const listRes = await this._api('/api/v1/resources/certificates');
      const items = Array.isArray(listRes)
        ? listRes
        : Array.isArray(listRes?.items)
          ? listRes.items
          : Array.isArray(listRes?.data)
            ? listRes.data
            : [];
      existing = items.find((c) => String(c.id) === String(id)) || null;
    }

    if (!existing) {
      const err = new Error('Certificate not found');
      err.statusCode = 404;
      throw err;
    }

    const updatePayload = { ...existing, auto_renew: nextAutoRenew };
    delete updatePayload.status;
    delete updatePayload.autoRenew;

    const res = await this._api(`/api/v1/resources/certificates/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(updatePayload),
    });

    return {
      ok: true,
      backupFile: backup.filename,
      certificate: this._normalizeCert(res?.item || res?.data || { ...existing, auto_renew: nextAutoRenew }),
    };
  }

  async renewCertificate(id) {
    this._assertConfigured();
    if (!id) {
      const err = new Error('Certificate ID is required');
      err.statusCode = 400;
      throw err;
    }
    const backup = await this._backupBeforeWrite(`renew-cert-${id}`);

    if (this.isDemo) {
      const cert = this._demoCertificates.find((c) => c.id === String(id));
      if (!cert) {
        const err = new Error('Certificate not found');
        err.statusCode = 404;
        throw err;
      }
      cert.expiresAt = new Date(Date.now() + 90 * 86400 * 1000).toISOString();
      cert.lastAttempt = new Date().toISOString();
      cert.state = 'valid';
      return {
        ok: true,
        backupFile: backup.filename,
        result: { renewed: true, certificate: this._normalizeCert(cert) },
      };
    }

    const res = await this._api(
      `/api/v1/resources/certificates/${encodeURIComponent(id)}/run`,
      { method: 'POST' }
    );
    return { ok: true, backupFile: backup.filename, result: res };
  }

  async runAutoRenewCheck({ beforeDays = 15, force = false } = {}) {
    const rawDays = Number(beforeDays);
    const thresholdDays = Number.isFinite(rawDays)
      ? Math.min(60, Math.max(3, Math.round(rawDays)))
      : 15;
    const isForce = Boolean(force);

    if (this.isUnconfigured) {
      return {
        ok: true,
        status: 'unconfigured',
        skippedUnconfigured: true,
        beforeDays: thresholdDays,
        force: isForce,
        checked: 0,
        renewed: [],
        skipped: [],
        failed: [],
      };
    }

    const overview = await this.getOverview();
    if (overview.status === 'unconfigured') {
      return {
        ok: true,
        status: 'unconfigured',
        skippedUnconfigured: true,
        beforeDays: thresholdDays,
        force: isForce,
        checked: 0,
        renewed: [],
        skipped: [],
        failed: [],
      };
    }
    if (overview.status === 'error') {
      return {
        ok: false,
        error: overview.message || 'OpenLucky is unavailable',
        beforeDays: thresholdDays,
        force: isForce,
        checked: 0,
        renewed: [],
        skipped: [],
        failed: [],
      };
    }

    const certs = Array.isArray(overview.certificates) ? overview.certificates : [];
    const nowMs = Date.now();
    const renewed = [];
    const skipped = [];
    const failed = [];

    for (const cert of certs) {
      if (cert.daysLeft === null || cert.daysLeft === undefined) {
        skipped.push({ id: cert.id, name: cert.name, reason: 'unknown_expiry' });
        continue;
      }

      if (cert.daysLeft > thresholdDays) {
        skipped.push({
          id: cert.id,
          name: cert.name,
          daysLeft: cert.daysLeft,
          reason: 'not_expiring_soon',
        });
        continue;
      }

      if (!isForce && !cert.autoRenew) {
        skipped.push({
          id: cert.id,
          name: cert.name,
          daysLeft: cert.daysLeft,
          reason: 'auto_renew_disabled',
        });
        continue;
      }

      const lastAttemptMs = this._autoRenewCooldown.get(cert.id);
      if (!isForce && lastAttemptMs && nowMs - lastAttemptMs < AUTO_RENEW_COOLDOWN_MS) {
        skipped.push({
          id: cert.id,
          name: cert.name,
          daysLeft: cert.daysLeft,
          reason: 'cooldown_12h',
        });
        continue;
      }

      try {
        const res = await this.renewCertificate(cert.id);
        this._autoRenewCooldown.set(cert.id, Date.now());
        renewed.push({
          id: cert.id,
          name: cert.name,
          domains: cert.domains,
          prevDaysLeft: cert.daysLeft,
          daysLeft: res?.result?.certificate?.daysLeft ?? null,
          backupFile: res.backupFile,
        });
      } catch (err) {
        this._autoRenewCooldown.set(cert.id, Date.now());
        failed.push({
          id: cert.id,
          name: cert.name,
          daysLeft: cert.daysLeft,
          error: err.message || 'Renew failed',
        });
      }
    }

    return {
      ok: failed.length === 0,
      beforeDays: thresholdDays,
      force: isForce,
      checked: certs.length,
      renewed,
      skipped,
      failed,
    };
  }

  _sanitizeAccessPath(rawPath) {
    const str = String(rawPath || '/').trim();
    if (!str) return '/';
    const qIdx = str.indexOf('?');
    if (qIdx === -1) return str.slice(0, 512);
    const base = str.slice(0, qIdx);
    const query = str.slice(qIdx + 1);
    const redacted = query.replace(
      /((?:^|&)(?:token|password|passwd|secret|api_?key|auth|cookie|session|uuid|key)=)([^&]*)/gi,
      '$1[redacted]'
    );
    return `${base}?${redacted}`.slice(0, 512);
  }

  async getAccessLogs({ hours = 24, limit = 150 } = {}) {
    const safeHours = Math.min(720, Math.max(1, Math.round(Number(hours) || 24)));
    const safeLimit = Math.min(500, Math.max(1, Math.round(Number(limit) || 150)));

    if (this.isUnconfigured) {
      return [];
    }

    if (!this.url) {
      if (!this.config.demoMode) {
        return [];
      }
      const now = Date.now();
      return [
        {
          dedupeKey: 'demo:proxy:502:nas.example.com',
          createdAt: new Date(now - 42 * 60 * 1000).toISOString(),
          host: 'nas.example.com',
          listener: 'default',
          method: 'GET',
          path: '/webapi/entry.cgi',
          statusCode: 502,
          clientIp: '203.0.113.18',
          durationMs: 128.5,
          upstream: 'http://10.0.0.20:5000',
          viaWaf: false,
          error: 'connection refused',
          title: '反代上游连接拒绝 (HTTP 502)',
          detail: 'OpenLucky 转发至内网后端 10.0.0.20:5000 失败 (connection refused)，请检查目标服务存活状态。',
        },
        {
          dedupeKey: 'demo:proxy:504:ai.example.com',
          createdAt: new Date(now - 5 * 3600 * 1000).toISOString(),
          host: 'ai.example.com',
          listener: 'default',
          method: 'POST',
          path: '/api/v1/completions',
          statusCode: 504,
          clientIp: '198.51.100.64',
          durationMs: 60012,
          upstream: 'http://10.0.0.31:3000',
          viaWaf: false,
          error: 'upstream timeout',
          title: '反代上游响应超时 (HTTP 504)',
          detail: '后端服务在 60s response_timeout 窗口内未返回响应头，网关已终止本次连接。',
        },
      ];
    }

    try {
      const payload = await this._api(
        `/api/v1/access-logs?limit=${encodeURIComponent(safeLimit)}&hours=${encodeURIComponent(safeHours)}`
      );
      const rawItems = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.items)
          ? payload.items
          : Array.isArray(payload?.data)
            ? payload.data
            : Array.isArray(payload?.logs)
              ? payload.logs
              : [];

      const cutoffMs = Date.now() - safeHours * 3600 * 1000;
      const out = [];

      for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const statusCode = Number(
          item.statusCode ?? item.status_code ?? item.status ?? item.resp_status ?? 0
        ) || 0;
        // Normal WebSocket / HTTP Upgrade tunnel disconnects (e.g. Headscale /ts2021, /derp, Vaultwarden /notifications/hub)
        if (statusCode === 101) continue;
        const errText = String(item.error || item.err || item.error_message || '').trim();
        const isFailed = Boolean(item.failed || item.is_error || errText);
        if (statusCode < 400 && !isFailed) continue;

        const createdAtRaw =
          item.createdAt || item.created_at || item.timestamp || item.time || item.ts || '';
        const normalizedIso = normalizeTimestamp(createdAtRaw);
        const tsMs = normalizedIso ? Date.parse(normalizedIso) : Date.now();
        if (Number.isFinite(tsMs) && tsMs < cutoffMs) continue;
        const createdAt =
          Number.isFinite(tsMs) && tsMs > 0 ? new Date(tsMs).toISOString() : new Date().toISOString();

        const host = String(item.host || item.domain || item.req_host || '').trim().toLowerCase();
        const listener = String(item.listener || 'default').trim().toLowerCase();
        const method = String(item.method || item.req_method || 'GET').trim().toUpperCase();
        const reqPath = this._sanitizeAccessPath(item.path || item.uri || item.req_path || '/');
        const clientIp = String(
          item.clientIp || item.client_ip || item.remote_ip || item.remote_addr || item.ip || ''
        ).trim();
        const durationMs = Math.max(
          0,
          Number(item.durationMs ?? item.duration_ms ?? item.latency_ms ?? item.elapsed_ms ?? 0) || 0
        );
        const upstream = String(item.upstream || item.target || item.backend || '').trim();
        const viaWaf = Boolean(item.viaWaf || item.via_waf);

        if (
          isIgnorableAccessLogAnomaly({
            statusCode,
            method,
            path: reqPath,
            viaWaf,
            error: errText,
          })
        ) {
          continue;
        }

        const dedupeKey = String(
          item.dedupeKey ||
            item.id ||
            `ol:${createdAt}:${host}:${method}:${reqPath.slice(0, 80)}:${statusCode}:${clientIp}`
        ).slice(0, 220);

        const statusLabel = statusCode > 0 ? `HTTP ${statusCode}` : 'ERROR';
        out.push({
          dedupeKey,
          createdAt,
          host,
          listener,
          method,
          path: reqPath,
          statusCode,
          clientIp,
          durationMs,
          upstream,
          viaWaf,
          error: errText,
          title:
            String(item.title || '').trim() ||
            `反代访问异常 ${statusLabel}${host ? ` · ${host}` : ''}`,
          detail:
            errText ||
            `${method} ${host || 'unknown'}${reqPath} 返回 ${statusLabel} (${Math.round(durationMs)}ms)`,
        });

        if (out.length >= safeLimit) break;
      }

      return out;
    } catch {
      return [];
    }
  }
}
