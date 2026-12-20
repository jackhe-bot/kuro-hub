/**
 * Media Hub — OpenList / AList Cloud Drive Search Adapter
 *
 * Calls OpenList `/api/public/settings`, `/api/me` and `POST /api/fs/search`.
 * Returns sanitized virtual paths, sizes, and inferred video/audio quality tags.
 */

import { fetchWithTimeout, normalizeBaseUrl, redactSecretText } from './http-client.mjs';

const OPENLIST_TIMEOUT_MS = 5000;

function buildOpenListHeaders(token = '') {
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const t = String(token || '').trim();
  if (t) {
    headers.Authorization = t;
  }
  return headers;
}

function sanitizeVirtualPath(parent, name) {
  const cleanParent = String(parent || '/').replace(/[\r\n\0]/g, '').replace(/\/+$/, '');
  const cleanName = String(name || '').replace(/[\r\n\0]/g, '').replace(/^\/+/, '');
  const joined = `${cleanParent || ''}/${cleanName}`.replace(/\/{2,}/g, '/');
  return redactSecretText(joined.startsWith('/') ? joined : `/${joined}`);
}

function extractQualityTags(filename) {
  const s = String(filename || '');
  const tags = [];
  if (/\b(?:2160p|4k|uhd)\b/i.test(s)) tags.push('4K');
  else if (/\b1080[pi]\b/i.test(s)) tags.push('1080p');
  else if (/\b720p\b/i.test(s)) tags.push('720p');

  if (/\bremux\b/i.test(s)) tags.push('REMUX');
  else if (/\b(?:blu-?ray|bdmv|bdrip)\b/i.test(s)) tags.push('BluRay');
  else if (/\bweb-?(?:dl|rip)\b/i.test(s)) tags.push('WEB-DL');

  if (/\b(?:dovi|dolby[\s.-]*vision|dv)\b|杜比视界/i.test(s)) tags.push('DoVi');
  if (/\bhdr10\+/i.test(s)) tags.push('HDR10+');
  else if (/\bhdr(?:10)?\b/i.test(s)) tags.push('HDR');

  if (/\batmos\b|全景声/i.test(s)) tags.push('Atmos');
  if (/\bdts-?hd[\s.-]*ma\b/i.test(s)) tags.push('DTS-HD MA');
  if (/中字|简繁|双语|\bchs\b|\bcht\b/i.test(s)) tags.push('中字');
  return [...new Set(tags)];
}

/**
 * Probe OpenList endpoint connectivity and optional token validity.
 */
export async function probeOpenList({
  baseUrl = '',
  token = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, error: 'OpenList 地址未配置或格式无效' };
  }
  const startedAt = Date.now();
  try {
    const res = await fetchWithTimeout(`${base}/api/public/settings`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeoutMs: OPENLIST_TIMEOUT_MS,
      allowPrivateLan: true,
      fetchImpl,
    });
    if (!res.ok || (res.json && Number(res.json.code) && Number(res.json.code) !== 200)) {
      return {
        ok: false,
        status: res.status,
        latencyMs: Date.now() - startedAt,
        error: redactSecretText(res.json?.message || `OpenList HTTP ${res.status}`),
      };
    }

    let authenticated = false;
    if (String(token || '').trim()) {
      const meRes = await fetchWithTimeout(`${base}/api/me`, {
        method: 'GET',
        headers: buildOpenListHeaders(token),
        timeoutMs: OPENLIST_TIMEOUT_MS,
        allowPrivateLan: true,
        fetchImpl,
      });
      if (!meRes.ok || Number(meRes.json?.code) !== 200) {
        return {
          ok: false,
          status: meRes.status,
          authenticated: false,
          latencyMs: Date.now() - startedAt,
          error: redactSecretText(meRes.json?.message || `OpenList Token 校验失败 (HTTP ${meRes.status})`),
        };
      }
      authenticated = true;
    }

    return {
      ok: true,
      version: String(res.json?.data?.version || ''),
      siteTitle: String(res.json?.data?.site_title || ''),
      authenticated,
      latencyMs: Date.now() - startedAt,
      error: '',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: redactSecretText(err?.message || 'OpenList 探测失败'),
    };
  }
}

/**
 * Search files across OpenList mounted storages via POST /api/fs/search.
 */
export async function searchOpenList({
  baseUrl = '',
  token = '',
  query = '',
  parent = '/',
  limit = 10,
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, items: [], total: 0, error: 'OpenList 地址未配置' };
  }
  const kw = String(query || '').trim();
  if (!kw) {
    return { ok: false, items: [], total: 0, error: '缺少搜索关键词' };
  }
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));

  const res = await fetchWithTimeout(`${base}/api/fs/search`, {
    method: 'POST',
    headers: buildOpenListHeaders(token),
    body: JSON.stringify({
      parent: String(parent || '/').trim() || '/',
      keywords: kw,
      scope: 0,
      page: 1,
      per_page: safeLimit,
      password: '',
    }),
    timeoutMs: OPENLIST_TIMEOUT_MS,
    allowPrivateLan: true,
    fetchImpl,
  });

  if (!res.ok || !res.json || (res.json.code !== undefined && Number(res.json.code) !== 200)) {
    return {
      ok: false,
      status: res.status,
      items: [],
      total: 0,
      error: redactSecretText(res.json?.message || `OpenList 搜索失败 (HTTP ${res.status})`),
    };
  }

  const content = Array.isArray(res.json?.data?.content) ? res.json.data.content : [];
  const items = content.slice(0, safeLimit).map((entry) => {
    const name = redactSecretText(String(entry?.name || '').trim());
    const sizeBytes = Math.max(0, Number(entry?.size || 0));
    const sizeGb = sizeBytes > 0 ? Number((sizeBytes / (1024 ** 3)).toFixed(2)) : 0;
    const isDir = Boolean(entry?.is_dir);
    return {
      name,
      path: sanitizeVirtualPath(entry?.parent, entry?.name),
      isDir,
      sizeBytes,
      sizeGb,
      specs: extractQualityTags(`${entry?.parent || ''} ${name}`),
    };
  });

  return {
    ok: true,
    total: Number(res.json?.data?.total ?? items.length),
    items,
  };
}
