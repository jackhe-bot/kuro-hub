/**
 * Media Hub — qBittorrent Web API v4/v5 Client
 *
 * Features:
 * - In-memory SID cookie cache bucketed by `baseUrl|username`
 * - Single-flight login Promise lock (prevents concurrent re-login storms)
 * - Automatic 1-time re-login on HTTP 403
 * - Fail-fast `QB_AUTH_FAILED` lockout on `Fails.` / 403 login failure to avoid qB IP bans
 * - Full v4 (`/pause`, `/resume`) and v5 (`/stop`, `/start`) endpoint compatibility
 */

import crypto from 'node:crypto';
import { fetchWithTimeout, normalizeBaseUrl, redactSecretText } from './http-client.mjs';

const QB_TIMEOUT_MS = 5000;
const SESSION_CACHE = new Map(); // bucketKey -> { sid, authFailed, credHash, isV5 }
const LOGIN_INFLIGHT = new Map(); // bucketKey -> Promise<string>

function hashCred(password) {
  return crypto.createHash('sha256').update(String(password ?? ''), 'utf8').digest('hex').slice(0, 16);
}

function extractSidCookie(res) {
  const candidates = [];
  if (typeof res?.rawHeaders?.getSetCookie === 'function') {
    candidates.push(...res.rawHeaders.getSetCookie());
  } else if (typeof res?.headers?.getSetCookie === 'function') {
    candidates.push(...res.headers.getSetCookie());
  }
  const combined = res?.headers?.get?.('set-cookie');
  if (combined) candidates.push(combined);

  for (const raw of candidates) {
    const m = /\bSID=([^;\s,]+)/i.exec(String(raw || ''));
    if (m && m[1]) {
      return `SID=${m[1]}`;
    }
  }
  return '';
}

function normalizeHashes(hashes) {
  if (Array.isArray(hashes)) {
    return hashes.map((h) => String(h || '').trim()).filter(Boolean).join('|');
  }
  return String(hashes || '').trim();
}

function makeAuthFailedError(detail = '') {
  const err = new Error(
    detail ? `qBittorrent 认证失败（已停止重试以防 IP 封禁）：${redactSecretText(detail)}` : 'qBittorrent 认证失败（已停止重试以防 IP 封禁）'
  );
  err.code = 'QB_AUTH_FAILED';
  err.statusCode = 403;
  return err;
}

export function clearQbSessionCache(bucketKey = '') {
  if (!bucketKey) {
    SESSION_CACHE.clear();
    LOGIN_INFLIGHT.clear();
    return;
  }
  SESSION_CACHE.delete(bucketKey);
  LOGIN_INFLIGHT.delete(bucketKey);
}

/**
 * Create a qBittorrent API client bound to a specific endpoint and credential pair.
 */
export function createQbClient({
  baseUrl = '',
  username = 'admin',
  password = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  const user = String(username || 'admin').trim();
  const pass = String(password ?? '');
  const hasPassword = pass.length > 0;
  const credHash = hashCred(pass);
  const bucketKey = `${base}|${user}`;

  function assertConfigured() {
    if (!base) {
      const err = new Error('qBittorrent 地址未配置或格式无效');
      err.code = 'QB_UNCONFIGURED';
      throw err;
    }
  }

  async function doSingleFlightLogin() {
    assertConfigured();

    const existing = SESSION_CACHE.get(bucketKey);
    if (existing?.authFailed && existing.credHash === credHash) {
      throw makeAuthFailedError('凭据已标记失败，请检查用户名与密码');
    }

    const inflight = LOGIN_INFLIGHT.get(bucketKey);
    if (inflight) {
      return inflight;
    }

    const loginPromise = (async () => {
      const form = new URLSearchParams();
      form.set('username', user);
      form.set('password', pass);

      const res = await fetchWithTimeout(`${base}/api/v2/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: `${base}/`,
          Origin: base,
        },
        body: form.toString(),
        timeoutMs: QB_TIMEOUT_MS,
        allowPrivateLan: true,
        fetchImpl,
      });

      const bodyTrim = String(res.text || '').trim();
      const sid = extractSidCookie(res);

      if (res.status === 403 || bodyTrim === 'Fails.' || !res.ok || !sid) {
        SESSION_CACHE.set(bucketKey, {
          sid: '',
          authFailed: true,
          credHash,
          isV5: existing?.isV5 ?? null,
        });
        throw makeAuthFailedError(bodyTrim || `HTTP ${res.status}`);
      }

      SESSION_CACHE.set(bucketKey, {
        sid,
        authFailed: false,
        credHash,
        isV5: existing?.isV5 ?? null,
      });
      return sid;
    })();

    LOGIN_INFLIGHT.set(bucketKey, loginPromise);
    try {
      return await loginPromise;
    } finally {
      LOGIN_INFLIGHT.delete(bucketKey);
    }
  }

  async function ensureSid() {
    assertConfigured();
    // 支持局域网子网免密白名单：密码为空时跳过 /api/v2/auth/login，直接发业务请求
    if (!hasPassword) {
      return '';
    }
    const cached = SESSION_CACHE.get(bucketKey);
    if (cached) {
      if (cached.authFailed && cached.credHash === credHash) {
        throw makeAuthFailedError('凭据已标记失败，请检查用户名与密码');
      }
      if (cached.sid && cached.credHash === credHash) {
        return cached.sid;
      }
    }
    return doSingleFlightLogin();
  }

  async function qbRequest(apiPath, { method = 'GET', body, headers = {}, retryOn403 = true } = {}) {
    let sid = await ensureSid();
    const reqHeaders = {
      Referer: `${base}/`,
      Origin: base,
      ...(sid ? { Cookie: sid } : {}),
      ...headers,
    };

    let res = await fetchWithTimeout(`${base}${apiPath}`, {
      method,
      headers: reqHeaders,
      body,
      timeoutMs: QB_TIMEOUT_MS,
      allowPrivateLan: true,
      fetchImpl,
    });

    if (res.status === 403) {
      if (!hasPassword) {
        const err = new Error(
          'qBittorrent 返回 403，当前实例未开启局域网免密白名单，需要配置 qB 密码（vault://media_qb_password）'
        );
        err.code = 'QB_PASSWORD_REQUIRED';
        err.statusCode = 403;
        throw err;
      }
      if (retryOn403) {
        // Clear stale SID and attempt a single re-login
        const prev = SESSION_CACHE.get(bucketKey);
        if (prev) {
          SESSION_CACHE.set(bucketKey, { ...prev, sid: '' });
        }
        sid = await doSingleFlightLogin();
        res = await fetchWithTimeout(`${base}${apiPath}`, {
          method,
          headers: {
            ...reqHeaders,
            Cookie: sid,
          },
          body,
          timeoutMs: QB_TIMEOUT_MS,
          allowPrivateLan: true,
          fetchImpl,
        });
      }
    }

    return res;
  }

  async function callFormEndpointWithFallback(primaryPath, fallbackPath, formBody) {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    let res = await qbRequest(primaryPath, {
      method: 'POST',
      headers,
      body: formBody,
    });
    let endpointUsed = primaryPath;

    if (res.status === 404 || res.status === 405) {
      res = await qbRequest(fallbackPath, {
        method: 'POST',
        headers,
        body: formBody,
      });
      endpointUsed = fallbackPath;
    }

    return {
      ok: res.ok,
      status: res.status,
      endpointUsed,
      error: res.ok ? '' : redactSecretText(res.text || `HTTP ${res.status}`),
    };
  }

  async function probe() {
    const startedAt = Date.now();
    try {
      const verRes = await qbRequest('/api/v2/app/version');
      if (!verRes.ok) {
        return {
          ok: false,
          status: verRes.status,
          latencyMs: Date.now() - startedAt,
          error: redactSecretText(verRes.text || `HTTP ${verRes.status}`),
        };
      }
      const version = String(verRes.text || '').trim();
      const majorMatch = /^v?(\d+)\./i.exec(version);
      const isV5 = majorMatch ? Number(majorMatch[1]) >= 5 : false;
      const prev = SESSION_CACHE.get(bucketKey);
      SESSION_CACHE.set(bucketKey, {
        sid: prev?.sid || '',
        authFailed: false,
        credHash: prev?.credHash || credHash,
        isV5,
      });

      let apiVersion = '';
      try {
        const apiRes = await qbRequest('/api/v2/app/webapiVersion');
        if (apiRes.ok) apiVersion = String(apiRes.text || '').trim();
      } catch {
        // optional
      }

      return {
        ok: true,
        version,
        apiVersion,
        isV5,
        authMode: hasPassword ? 'cookie' : 'lan-whitelist',
        latencyMs: Date.now() - startedAt,
        error: '',
      };
    } catch (err) {
      return {
        ok: false,
        code: err?.code || '',
        latencyMs: Date.now() - startedAt,
        error: redactSecretText(err?.message || 'qBittorrent 探测失败'),
      };
    }
  }

  async function getTransferInfo() {
    const res = await qbRequest('/api/v2/transfer/info');
    if (!res.ok || !res.json) {
      return {
        ok: false,
        status: res.status,
        error: redactSecretText(res.text || `HTTP ${res.status}`),
      };
    }
    const info = res.json;
    return {
      ok: true,
      dlSpeed: Number(info.dl_info_speed || 0),
      upSpeed: Number(info.up_info_speed || 0),
      dlData: Number(info.dl_info_data || 0),
      upData: Number(info.up_info_data || 0),
      dlLimit: Number(info.dl_rate_limit || 0),
      upLimit: Number(info.up_rate_limit || 0),
      connectionStatus: String(info.connection_status || 'unknown'),
      raw: info,
    };
  }

  async function listTorrents({ filter = 'all', limit = 30, sort = 'added_on', reverse = true } = {}) {
    const qs = new URLSearchParams();
    if (filter) qs.set('filter', String(filter));
    if (limit) qs.set('limit', String(Math.max(1, Math.min(200, Math.floor(Number(limit) || 30)))));
    if (sort) qs.set('sort', String(sort));
    qs.set('reverse', reverse ? 'true' : 'false');

    const res = await qbRequest(`/api/v2/torrents/info?${qs.toString()}`);
    if (!res.ok || !Array.isArray(res.json)) {
      return {
        ok: false,
        status: res.status,
        items: [],
        error: redactSecretText(res.text || `HTTP ${res.status}`),
      };
    }

    const items = res.json.map((t) => {
      const state = String(t?.state || '');
      return {
        hash: String(t?.hash || ''),
        name: String(t?.name || ''),
        state,
        progress: Number(Number(t?.progress || 0).toFixed(4)),
        size: Number(t?.size || 0),
        dlspeed: Number(t?.dlspeed || 0),
        upspeed: Number(t?.upspeed || 0),
        eta: Number(t?.eta ?? -1),
        numSeeds: Number(t?.num_seeds || 0),
        numLeechs: Number(t?.num_leechs || 0),
        category: String(t?.category || ''),
        tags: String(t?.tags || ''),
        savePath: String(t?.save_path || ''),
        addedOn: Number(t?.added_on || 0),
        ratio: Number(Number(t?.ratio || 0).toFixed(2)),
        stalled: state === 'stalledDL' || state === 'metaDL' || state === 'error',
      };
    });

    return { ok: true, items };
  }

  async function pauseTorrents(hashes) {
    const norm = normalizeHashes(hashes);
    if (!norm) return { ok: false, error: '缺少目标种子哈希' };
    const form = new URLSearchParams({ hashes: norm }).toString();
    const cached = SESSION_CACHE.get(bucketKey);
    const primary = cached?.isV5 ? '/api/v2/torrents/stop' : '/api/v2/torrents/pause';
    const fallback = cached?.isV5 ? '/api/v2/torrents/pause' : '/api/v2/torrents/stop';
    return callFormEndpointWithFallback(primary, fallback, form);
  }

  async function resumeTorrents(hashes) {
    const norm = normalizeHashes(hashes);
    if (!norm) return { ok: false, error: '缺少目标种子哈希' };
    const form = new URLSearchParams({ hashes: norm }).toString();
    const cached = SESSION_CACHE.get(bucketKey);
    const primary = cached?.isV5 ? '/api/v2/torrents/start' : '/api/v2/torrents/resume';
    const fallback = cached?.isV5 ? '/api/v2/torrents/resume' : '/api/v2/torrents/start';
    return callFormEndpointWithFallback(primary, fallback, form);
  }

  async function deleteTorrents(hashes, deleteFiles = false) {
    const norm = normalizeHashes(hashes);
    if (!norm) return { ok: false, error: '缺少目标种子哈希' };
    const form = new URLSearchParams({
      hashes: norm,
      deleteFiles: deleteFiles ? 'true' : 'false',
    }).toString();
    const res = await qbRequest('/api/v2/torrents/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    return {
      ok: res.ok,
      status: res.status,
      error: res.ok ? '' : redactSecretText(res.text || `HTTP ${res.status}`),
    };
  }

  async function addMagnetOrUrl(url, category = '') {
    const cleanUrl = String(url || '').trim();
    if (!cleanUrl) return { ok: false, error: '缺少磁力或种子链接' };
    const params = new URLSearchParams({ urls: cleanUrl });
    if (category) params.set('category', String(category).trim());
    const res = await qbRequest('/api/v2/torrents/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const ok = res.ok && !/fails/i.test(String(res.text || ''));
    return {
      ok,
      status: res.status,
      error: ok ? '' : redactSecretText(res.text || `HTTP ${res.status}`),
    };
  }

  async function toggleAltSpeed() {
    const res = await qbRequest('/api/v2/transfer/toggleSpeedLimitsMode', {
      method: 'POST',
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: redactSecretText(res.text || `HTTP ${res.status}`),
      };
    }
    let altSpeedEnabled = null;
    try {
      const modeRes = await qbRequest('/api/v2/transfer/speedLimitsMode');
      if (modeRes.ok) {
        altSpeedEnabled = String(modeRes.text || '').trim() === '1';
      }
    } catch {
      // optional
    }
    return { ok: true, altSpeedEnabled };
  }

  return {
    probe,
    getTransferInfo,
    listTorrents,
    pauseTorrents,
    resumeTorrents,
    deleteTorrents,
    addMagnetOrUrl,
    toggleAltSpeed,
  };
}
