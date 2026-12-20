/**
 * Media Hub — MoviePilot V1/V2 Unified Adapter
 *
 * Supports static X-API-KEY and username:password OAuth2 login (/api/v1/login/access-token).
 * Strictly strips passkeys, enclosure URLs, page URLs and magnet/torrent download links
 * from `cleanItems` so secrets never leak to LLMs or frontend payloads.
 */

import { fetchWithTimeout, normalizeBaseUrl, redactSecretText } from './http-client.mjs';

const MP_TIMEOUT_MS = 8000;
const MP_TOKEN_TTL_MS = 15 * 60 * 1000;
const MP_TOKEN_CACHE = new Map();

function redactMpError(msg, secretTokens = []) {
  let text = redactSecretText(msg);
  for (const rawSecret of secretTokens) {
    const s = String(rawSecret || '').trim();
    if (s && s.length >= 4 && text.includes(s)) {
      text = text.split(s).join('[REDACTED]');
    }
  }
  return text;
}

function parseTokenOrCreds(tokenOrCreds) {
  if (!tokenOrCreds) return { mode: 'none' };
  if (typeof tokenOrCreds === 'object') {
    if (tokenOrCreds.username && tokenOrCreds.password) {
      return {
        mode: 'creds',
        username: String(tokenOrCreds.username).trim(),
        password: String(tokenOrCreds.password),
      };
    }
    const key = String(tokenOrCreds.apiKey || tokenOrCreds.token || '').trim();
    if (!key) return { mode: 'none' };
    return key.startsWith('Bearer ')
      ? { mode: 'bearer', token: key.slice(7).trim() }
      : { mode: 'apikey', apiKey: key };
  }

  const raw = String(tokenOrCreds).trim();
  if (!raw) return { mode: 'none' };
  if (raw.startsWith('Bearer ')) {
    return { mode: 'bearer', token: raw.slice(7).trim() };
  }
  const colonIdx = raw.indexOf(':');
  if (
    colonIdx > 0 &&
    colonIdx < raw.length - 1 &&
    !raw.includes(' ') &&
    !raw.includes('\n') &&
    !raw.includes('\r') &&
    !raw.includes('://')
  ) {
    return {
      mode: 'creds',
      username: raw.slice(0, colonIdx),
      password: raw.slice(colonIdx + 1),
    };
  }
  return { mode: 'apikey', apiKey: raw };
}

async function resolveMpAuthHeaders({ baseUrl, tokenOrCreds, fetchImpl, forceRefresh = false }) {
  const parsed = parseTokenOrCreds(tokenOrCreds);
  if (parsed.mode === 'none') {
    return { headers: {}, authMode: 'none', queryToken: '', secrets: [] };
  }
  if (parsed.mode === 'apikey') {
    return {
      headers: { 'X-API-KEY': parsed.apiKey },
      authMode: 'api-key',
      queryToken: parsed.apiKey,
      secrets: [parsed.apiKey],
    };
  }
  if (parsed.mode === 'bearer') {
    return {
      headers: { Authorization: `Bearer ${parsed.token}` },
      authMode: 'bearer',
      queryToken: '',
      secrets: [parsed.token],
    };
  }

  // username:password login -> Bearer JWT
  const cacheKey = `${baseUrl}|${parsed.username}`;
  const cached = !forceRefresh ? MP_TOKEN_CACHE.get(cacheKey) : null;
  if (cached && cached.expiresAt > Date.now()) {
    return {
      headers: { Authorization: `Bearer ${cached.token}` },
      authMode: 'login-jwt',
      queryToken: '',
      secrets: [parsed.password, cached.token],
    };
  }

  const form = new URLSearchParams();
  form.set('username', parsed.username);
  form.set('password', parsed.password);

  const loginRes = await fetchWithTimeout(`${baseUrl}/api/v1/login/access-token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
    timeoutMs: MP_TIMEOUT_MS,
    allowPrivateLan: true,
    fetchImpl,
  });

  if (!loginRes.ok || !loginRes.json?.access_token) {
    const err = new Error(
      redactMpError(
        loginRes.json?.detail || loginRes.json?.message || `MoviePilot 登录失败 (HTTP ${loginRes.status})`,
        [parsed.password]
      )
    );
    err.code = 'MP_AUTH_FAILED';
    err.statusCode = loginRes.status || 401;
    throw err;
  }

  const accessToken = String(loginRes.json.access_token).trim();
  MP_TOKEN_CACHE.set(cacheKey, {
    token: accessToken,
    expiresAt: Date.now() + MP_TOKEN_TTL_MS,
  });
  return {
    headers: { Authorization: `Bearer ${accessToken}` },
    authMode: 'login-jwt',
    queryToken: '',
    secrets: [parsed.password, accessToken],
  };
}

function buildMpUrl(base, apiPath, { query = null, token = '' } = {}) {
  const url = new URL(`${base}${apiPath}`);
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        url.searchParams.set(k, String(v).trim());
      }
    }
  }
  if (token) {
    url.searchParams.set('token', token);
  }
  return url.toString();
}

async function mpRequest({
  base,
  apiPath,
  query = null,
  method = 'GET',
  headers = {},
  body,
  auth,
  tokenOrCreds = '',
  attachQueryToken = false,
  retryWithQueryToken = true,
  timeoutMs = MP_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  const useQueryToken = Boolean(attachQueryToken && auth?.queryToken);
  const reqUrl = buildMpUrl(base, apiPath, {
    query,
    token: useQueryToken ? auth.queryToken : '',
  });
  const reqHeaders = {
    Accept: 'application/json',
    ...(auth?.headers || {}),
    ...headers,
  };

  let res = await fetchWithTimeout(reqUrl, {
    method,
    headers: reqHeaders,
    body,
    timeoutMs,
    allowPrivateLan: true,
    fetchImpl,
  });

  // For static API token: if X-API-KEY header alone gets 401/403, retry once with ?token=
  if (
    (res.status === 401 || res.status === 403) &&
    retryWithQueryToken &&
    !useQueryToken &&
    auth?.queryToken
  ) {
    const fallbackUrl = buildMpUrl(base, apiPath, {
      query,
      token: auth.queryToken,
    });
    res = await fetchWithTimeout(fallbackUrl, {
      method,
      headers: reqHeaders,
      body,
      timeoutMs,
      allowPrivateLan: true,
      fetchImpl,
    });
  } else if (res.status === 401 && auth?.authMode === 'login-jwt' && tokenOrCreds) {
    // Refresh expired Bearer JWT once for username:password mode
    const refreshed = await resolveMpAuthHeaders({
      baseUrl: base,
      tokenOrCreds,
      fetchImpl,
      forceRefresh: true,
    });
    res = await fetchWithTimeout(reqUrl, {
      method,
      headers: {
        Accept: 'application/json',
        ...refreshed.headers,
        ...headers,
      },
      body,
      timeoutMs,
      allowPrivateLan: true,
      fetchImpl,
    });
  }

  return res;
}

function detectVersionFromPayload(res) {
  const headerVer = String(res?.headers?.get?.('x-moviepilot-version') || '').trim();
  if (/^v?2\b/i.test(headerVer)) return { apiVersion: 'v2', version: headerVer };
  if (/^v?1\b/i.test(headerVer)) return { apiVersion: 'v1', version: headerVer };

  const data = res?.json?.data ?? res?.json ?? {};
  const candidates = [
    data?.VERSION,
    data?.APP_VERSION,
    data?.version,
    res?.json?.version,
    res?.text,
  ];
  for (const cand of candidates) {
    const str = String(cand || '').trim();
    if (!str) continue;
    const m = /\bv?(2\.\d+(?:\.\d+)?)\b/i.exec(str);
    if (m) return { apiVersion: 'v2', version: `v${m[1]}` };
    const m1 = /\bv?(1\.\d+(?:\.\d+)?)\b/i.exec(str);
    if (m1) return { apiVersion: 'v1', version: `v${m1[1]}` };
  }
  if (res?.json && typeof res.json === 'object' && 'success' in res.json && 'data' in res.json) {
    return { apiVersion: 'v2', version: '' };
  }
  return { apiVersion: 'v1', version: '' };
}

function extractArrayPayload(json) {
  if (Array.isArray(json)) return json;
  if (!json || typeof json !== 'object') return [];
  if (Array.isArray(json.data)) return json.data;
  if (Array.isArray(json.data?.list)) return json.data.list;
  if (Array.isArray(json.data?.items)) return json.data.items;
  if (Array.isArray(json.results)) return json.results;
  if (Array.isArray(json.items)) return json.items;
  if (Array.isArray(json.list)) return json.list;
  return [];
}

function extractSpecsFromTorrent(raw) {
  const torrent = raw?.torrent_info || raw || {};
  const meta = raw?.meta_info || {};
  const combined = [
    torrent.title,
    torrent.description,
    meta.resource_pix,
    meta.resource_type,
    meta.video_encode,
    meta.audio_encode,
    meta.edition,
  ]
    .filter(Boolean)
    .join(' ');

  const specs = [];
  if (/\b(?:2160p|4k|uhd)\b/i.test(combined)) specs.push('4K');
  else if (/\b1080[pi]\b/i.test(combined)) specs.push('1080p');
  else if (/\b720p\b/i.test(combined)) specs.push('720p');

  if (/\bremux\b/i.test(combined)) specs.push('REMUX');
  else if (/\b(?:blu-?ray|bdmv|bdrip)\b/i.test(combined)) specs.push('BluRay');
  else if (/\bweb-?(?:dl|rip)\b/i.test(combined)) specs.push('WEB-DL');

  if (/\b(?:dovi|dolby[\s.-]*vision|dv)\b|杜比视界/i.test(combined)) specs.push('DoVi');
  if (/\bhdr10\+/i.test(combined)) specs.push('HDR10+');
  else if (/\bhdr(?:10)?\b/i.test(combined)) specs.push('HDR');

  if (/\batmos\b|全景声/i.test(combined)) specs.push('Atmos');
  if (/\bdts-?hd[\s.-]*ma\b/i.test(combined)) specs.push('DTS-HD MA');
  if (/中字|简繁|简体|繁体|中英|双语|\bchs\b|\bcht\b/i.test(combined)) specs.push('中字');
  if (/国语|国粤|普通话/i.test(combined)) specs.push('国语');

  return [...new Set(specs)];
}

function computeFreeTag(torrent) {
  const downFactor = Number(torrent?.downloadvolumefactor);
  const upFactor = Number(torrent?.uploadvolumefactor);
  if (Number.isFinite(downFactor) && downFactor === 0) {
    if (Number.isFinite(upFactor) && upFactor >= 2) return '2XFree';
    return 'Free';
  }
  if (Number.isFinite(downFactor) && downFactor > 0 && downFactor <= 0.5) {
    return `${Math.round(downFactor * 100)}%`;
  }
  const rawFree = String(torrent?.volume_factor || torrent?.free || '').trim();
  return rawFree;
}

function toSizeGb(sizeBytes) {
  const n = Number(sizeBytes || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Number((n / (1024 ** 3)).toFixed(2));
}

function matchesQualityFilter(specs, qualityFilter) {
  const f = String(qualityFilter || 'any').trim().toLowerCase();
  if (!f || f === 'any' || f === 'all') return true;
  const set = new Set(specs.map((s) => s.toLowerCase()));
  if (f === '4k' || f === '2160p') return set.has('4k');
  if (f === '1080p') return set.has('1080p');
  if (f === 'remux') return set.has('remux');
  if (f === 'dovi' || f === 'dv') return set.has('dovi');
  return true;
}

function qualityScore(specs) {
  let score = 0;
  if (specs.includes('4K')) score += 40;
  else if (specs.includes('1080p')) score += 20;
  if (specs.includes('REMUX')) score += 30;
  else if (specs.includes('BluRay')) score += 20;
  else if (specs.includes('WEB-DL')) score += 10;
  if (specs.includes('DoVi')) score += 15;
  if (specs.includes('HDR10+') || specs.includes('HDR')) score += 10;
  if (specs.includes('Atmos')) score += 8;
  if (specs.includes('中字')) score += 6;
  return score;
}

/**
 * Strip sensitive URLs / passkeys from a torrent entry so `cleanItems` is 100% safe for LLMs & UI.
 */
function sanitizeCleanTorrent(raw, index) {
  const torrent = raw?.torrent_info || raw || {};
  const specs = extractSpecsFromTorrent(raw);
  return {
    index,
    siteName: redactSecretText(String(torrent.site_name || torrent.site || '未知站点').trim()),
    title: redactSecretText(String(torrent.title || raw?.title || '').trim()),
    description: redactSecretText(String(torrent.description || '').trim()).slice(0, 140),
    sizeGb: toSizeGb(torrent.size),
    seeders: Math.max(0, Math.trunc(Number(torrent.seeders || 0))),
    leechers: Math.max(0, Math.trunc(Number(torrent.peers ?? torrent.leechers ?? 0))),
    freeTag: computeFreeTag(torrent),
    specs,
  };
}

/**
 * Detect MoviePilot endpoint availability and V1/V2 protocol version.
 */
export async function detectMpEndpoint({
  baseUrl = '',
  tokenOrCreds = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, apiVersion: '', error: 'MoviePilot 地址未配置或格式无效' };
  }

  const startedAt = Date.now();
  let auth = null;
  try {
    auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });
    const probeSpecs =
      auth.authMode === 'api-key'
        ? [
            { path: '/api/v1/system/global', attachQueryToken: true },
            { path: '/api/v1/system/env', attachQueryToken: false },
            { path: '/api/v1/system/version', attachQueryToken: false },
            { path: '/api/v1/subscribe/', attachQueryToken: false },
          ]
        : [
            { path: '/api/v1/system/env', attachQueryToken: false },
            { path: '/api/v1/system/version', attachQueryToken: false },
            { path: '/api/v1/subscribe/', attachQueryToken: false },
            { path: '/api/v1/system/global', attachQueryToken: false },
          ];

    let lastStatus = 0;
    let lastErr = '';
    let authFailureStatus = 0;

    for (const spec of probeSpecs) {
      const res = await mpRequest({
        base,
        apiPath: spec.path,
        method: 'GET',
        auth,
        tokenOrCreds,
        attachQueryToken: spec.attachQueryToken,
        retryWithQueryToken: false,
        timeoutMs: 4000,
        fetchImpl,
      });
      lastStatus = res.status;
      if (res.ok) {
        const ver = detectVersionFromPayload(res);
        const apiVersion =
          spec.path === '/api/v1/system/global' && ver.apiVersion !== 'v1'
            ? 'v2'
            : ver.apiVersion;
        return {
          ok: true,
          apiVersion,
          version: ver.version,
          authMode: auth.authMode,
          latencyMs: Date.now() - startedAt,
          error: '',
        };
      }
      if (res.status === 401 || res.status === 403) {
        if (!authFailureStatus) authFailureStatus = res.status;
        lastErr = res.json?.detail || res.json?.message || `HTTP ${res.status}`;
        continue;
      }
      lastErr = res.json?.detail || res.json?.message || `HTTP ${res.status}`;
    }

    if (authFailureStatus) {
      return {
        ok: false,
        apiVersion: '',
        authMode: auth.authMode,
        status: authFailureStatus,
        latencyMs: Date.now() - startedAt,
        error: `MoviePilot 认证失败 (HTTP ${authFailureStatus})`,
      };
    }

    return {
      ok: false,
      apiVersion: '',
      status: lastStatus,
      latencyMs: Date.now() - startedAt,
      error: redactMpError(lastErr || 'MoviePilot 探测失败', auth.secrets),
    };
  } catch (err) {
    return {
      ok: false,
      apiVersion: '',
      latencyMs: Date.now() - startedAt,
      error: redactMpError(err?.message || 'MoviePilot 连接失败', auth?.secrets || []),
    };
  }
}

/**
 * Search torrents via MoviePilot, returning server-only `rawItems` and passkey-free `cleanItems`.
 */
export async function searchMpTorrents({
  baseUrl = '',
  tokenOrCreds = '',
  apiVersion = 'auto',
  tmdbId = '',
  keyword = '',
  mediaType = 'movie',
  season,
  qualityFilter = 'any',
  limit = 5,
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, rawItems: [], cleanItems: [], error: 'MoviePilot 地址未配置' };
  }

  const safeLimit = Math.max(1, Math.min(20, Math.floor(Number(limit) || 5)));
  const auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });

  const mtypeLabel = String(mediaType || '').toLowerCase() === 'tv' ? '电视剧' : '电影';
  let res = null;

  if (tmdbId) {
    const query = { mtype: mtypeLabel };
    if (season !== undefined && season !== null && String(season).trim() !== '') {
      query.season = String(season).trim();
    }
    res = await mpRequest({
      base,
      apiPath: `/api/v1/search/media/${encodeURIComponent(String(tmdbId).trim())}`,
      query,
      method: 'GET',
      auth,
      tokenOrCreds,
      timeoutMs: MP_TIMEOUT_MS,
      fetchImpl,
    });
  }

  if ((!res || !res.ok || extractArrayPayload(res.json).length === 0) && keyword) {
    res = await mpRequest({
      base,
      apiPath: '/api/v1/search/title',
      query: { keyword: String(keyword).trim() },
      method: 'GET',
      auth,
      tokenOrCreds,
      timeoutMs: MP_TIMEOUT_MS,
      fetchImpl,
    });
  }

  if (!res || !res.ok) {
    return {
      ok: false,
      status: res?.status || 0,
      rawItems: [],
      cleanItems: [],
      error: redactMpError(
        res?.json?.detail || res?.json?.message || `MoviePilot 搜索失败 (HTTP ${res?.status || 0})`,
        auth.secrets
      ),
    };
  }

  const detectedVer = apiVersion === 'auto' ? detectVersionFromPayload(res).apiVersion : apiVersion;
  const allRaw = extractArrayPayload(res.json);

  // Pair raw + clean, filter by quality, sort by quality score & seeders
  const paired = allRaw
    .map((raw) => {
      const specs = extractSpecsFromTorrent(raw);
      const seeders = Math.max(0, Math.trunc(Number(raw?.torrent_info?.seeders ?? raw?.seeders ?? 0)));
      return {
        raw,
        specs,
        seeders,
        qScore: qualityScore(specs),
      };
    })
    .filter((entry) => matchesQualityFilter(entry.specs, qualityFilter))
    .sort((a, b) => {
      if (b.qScore !== a.qScore) return b.qScore - a.qScore;
      return b.seeders - a.seeders;
    });

  const sliced = paired.slice(0, safeLimit);
  const rawItems = sliced.map((entry) => entry.raw);
  const cleanItems = sliced.map((entry, idx) => sanitizeCleanTorrent(entry.raw, idx));

  return {
    ok: true,
    apiVersion: detectedVer,
    totalCount: paired.length,
    rawItems,
    cleanItems,
  };
}

export async function listMpSubscriptions({
  baseUrl = '',
  tokenOrCreds = '',
  apiVersion = 'v2',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, items: [], error: 'MoviePilot 地址未配置' };
  const auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });
  const res = await mpRequest({
    base,
    apiPath: '/api/v1/subscribe/',
    method: 'GET',
    auth,
    tokenOrCreds,
    timeoutMs: MP_TIMEOUT_MS,
    fetchImpl,
  });
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      items: [],
      error: redactMpError(res.json?.detail || res.json?.message || `HTTP ${res.status}`, auth.secrets),
    };
  }
  const items = extractArrayPayload(res.json).map((sub) => ({
    id: sub?.id ?? '',
    name: String(sub?.name || '').trim(),
    year: String(sub?.year || '').trim(),
    type: String(sub?.type || '').trim(),
    mediaType: /剧|tv|series/i.test(String(sub?.type || '')) ? 'tv' : 'movie',
    tmdbId: String(sub?.tmdbid ?? sub?.tmdb_id ?? '').trim(),
    season: sub?.season ?? null,
    state: String(sub?.state || '').trim(),
    totalEpisode: Number(sub?.total_episode || 0),
    lackEpisode: Number(sub?.lack_episode || 0),
    poster: String(sub?.poster || '').trim(),
    backdrop: String(sub?.backdrop || '').trim(),
    date: String(sub?.date || '').trim(),
    quality: String(sub?.quality || '').trim(),
    description: String(sub?.description || '').trim().slice(0, 140),
  }));
  return { ok: true, apiVersion, items };
}

export async function addMpSubscription({
  baseUrl = '',
  tokenOrCreds = '',
  apiVersion = 'v2',
  payload = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, error: 'MoviePilot 地址未配置' };
  const auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });
  const res = await mpRequest({
    base,
    apiPath: '/api/v1/subscribe/',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
    auth,
    tokenOrCreds,
    timeoutMs: MP_TIMEOUT_MS,
    fetchImpl,
  });
  if (!res.ok || res.json?.success === false) {
    return {
      ok: false,
      status: res.status,
      error: redactMpError(res.json?.message || res.json?.detail || `HTTP ${res.status}`, auth.secrets),
    };
  }
  return {
    ok: true,
    apiVersion,
    id: res.json?.data?.id ?? res.json?.id ?? '',
    data: res.json?.data ?? res.json ?? {},
  };
}

export async function deleteMpSubscription({
  baseUrl = '',
  tokenOrCreds = '',
  apiVersion = 'v2',
  subscribeId,
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, error: 'MoviePilot 地址未配置' };
  const id = String(subscribeId ?? '').trim();
  if (!id) return { ok: false, error: '缺少订阅 ID' };
  const auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });
  const res = await mpRequest({
    base,
    apiPath: `/api/v1/subscribe/${encodeURIComponent(id)}`,
    method: 'DELETE',
    auth,
    tokenOrCreds,
    timeoutMs: MP_TIMEOUT_MS,
    fetchImpl,
  });
  if (!res.ok || res.json?.success === false) {
    return {
      ok: false,
      status: res.status,
      error: redactMpError(res.json?.message || res.json?.detail || `HTTP ${res.status}`, auth.secrets),
    };
  }
  return { ok: true, apiVersion, data: res.json?.data ?? res.json ?? {} };
}

export async function dispatchMpDownload({
  baseUrl = '',
  tokenOrCreds = '',
  apiVersion = 'v2',
  torrentInfo,
  mediaInfo,
  savePath = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, error: 'MoviePilot 地址未配置' };
  const auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });

  const bodyObj = {
    media_in: mediaInfo || {},
    torrent_in: torrentInfo?.torrent_info || torrentInfo || {},
  };
  if (savePath) bodyObj.save_path = savePath;

  const endpoints = ['/api/v1/download/add', '/api/v1/download/'];
  let res = null;
  for (const ep of endpoints) {
    res = await mpRequest({
      base,
      apiPath: ep,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj),
      auth,
      tokenOrCreds,
      timeoutMs: MP_TIMEOUT_MS,
      fetchImpl,
    });
    if (res.status !== 404 && res.status !== 405) break;
  }

  if (!res || !res.ok || res.json?.success === false) {
    return {
      ok: false,
      status: res?.status || 0,
      error: redactMpError(
        res?.json?.message || res?.json?.detail || `下载推送失败 (HTTP ${res?.status || 0})`,
        auth.secrets
      ),
    };
  }

  return {
    ok: true,
    apiVersion,
    downloadId: res.json?.data?.download_id ?? res.json?.download_id ?? '',
    data: res.json?.data ?? res.json ?? {},
  };
}

function sanitizeMpPath(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return redactSecretText(s)
    .replace(/\?[^#\s]*$/g, '')
    .replace(/([?&](?:sign|token|passkey|authkey|apikey|api_key|secret|key)=)[^&#\s"'<>]+/gi, '')
    .trim();
}

function normalizeTransferHistoryItem(item) {
  const rawType = String(item?.type || '').trim();
  const mediaType = /剧|tv|series/i.test(rawType) ? 'tv' : 'movie';
  return {
    id: item?.id ?? '',
    title: String(item?.title || '').trim(),
    year: String(item?.year || '').trim(),
    mediaType,
    type: rawType,
    tmdbId: String(item?.tmdbid ?? item?.tmdb_id ?? '').trim(),
    mode: String(item?.mode || '').trim(),
    status: item?.status !== false,
    src: sanitizeMpPath(item?.src || ''),
    dest: sanitizeMpPath(item?.dest || ''),
    srcStorage: String(item?.src_storage || item?.srcStorage || '').trim(),
    destStorage: String(item?.dest_storage || item?.destStorage || '').trim(),
    date: String(item?.date || '').trim(),
    image: String(item?.image || '').trim(),
    seasons: String(item?.seasons || '').trim(),
    episodes: String(item?.episodes || '').trim(),
  };
}

export async function listMpTransferHistory({
  baseUrl = '',
  tokenOrCreds = '',
  apiVersion = 'v2',
  page = 1,
  count = 80,
  title = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, items: [], total: 0, error: 'MoviePilot 地址未配置' };
  const auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });
  const query = {
    page: String(Math.max(1, Math.floor(Number(page) || 1))),
    count: String(Math.max(1, Math.min(200, Math.floor(Number(count) || 80)))),
  };
  if (title) query.title = String(title).trim();

  const res = await mpRequest({
    base,
    apiPath: '/api/v1/history/transfer',
    query,
    method: 'GET',
    auth,
    tokenOrCreds,
    timeoutMs: MP_TIMEOUT_MS,
    fetchImpl,
  });

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      items: [],
      total: 0,
      error: redactMpError(res.json?.detail || res.json?.message || `HTTP ${res.status}`, auth.secrets),
    };
  }

  const list = extractArrayPayload(res.json).map(normalizeTransferHistoryItem);
  return {
    ok: true,
    apiVersion,
    total: Number(res.json?.data?.total ?? res.json?.total ?? list.length),
    items: list,
  };
}

export async function searchMpMediaHistory({
  baseUrl = '',
  tokenOrCreds = '',
  apiVersion = 'v2',
  title = '',
  page = 1,
  count = 20,
  fetchImpl = globalThis.fetch,
} = {}) {
  return listMpTransferHistory({
    baseUrl,
    tokenOrCreds,
    apiVersion,
    title,
    page,
    count,
    fetchImpl,
  });
}

// ---------------------------------------------------------------------------
// MoviePilot V2 Local NAS Media Library Scanner & TrimeMedia (飞牛影视) Links
// ---------------------------------------------------------------------------

const IGNORED_MEDIA_DIR_RE =
  /^(?:Season\s*\d+|S\d{1,2}|Specials|Extras|Featurettes|Behind\s+The\s+Scenes|Sample|Subs?|Subtitles|BDMV|CERTIFICATE|STREAM|lost\+found|@eaDir|#recycle|System\s+Volume\s+Information|\$RECYCLE\.BIN)$/i;
const TV_HINT_RE = /电视|剧集|国产剧|欧美剧|日韩剧|港台剧|日番|番剧|动漫|动画剧|综艺|纪录剧|\btv\b|series|shows|anime/i;
const MOVIE_HINT_RE = /电影|外语电影|华语电影|动画电影|港台电影|日韩电影|欧美电影|纪录片|movies?|films?/i;
const MEDIA_FOLDER_YEAR_OR_TMDB_RE =
  /(?:\{|\[)\s*tmdb(?:id)?\s*[=-]\s*\d+\s*(?:\}|\])|[\(\[]\s*(?:19[5-9]\d|20[0-3]\d)\s*[\)\]]\s*$/i;

function normalizeDirPathWithSlash(rawPath = '') {
  const clean = sanitizeMpPath(rawPath).replace(/\\/g, '/').replace(/\/+/g, '/').trim();
  if (!clean) return '';
  const withLead = clean.startsWith('/') ? clean : `/${clean}`;
  return withLead.endsWith('/') ? withLead : `${withLead}/`;
}

function normalizeMatchKey(raw = '') {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s·\-_:：,.，。!！?？()（）【】[\]《》'"/\\]+/g, '')
    .trim();
}

function inferMediaTypeFromPath(text = '', fallback = 'movie') {
  const s = String(text || '');
  if (!s) return fallback;
  // Check more specific movie keywords like "动画电影" before general "动画"
  if (/动画电影|电影|\bmovies?\b/i.test(s) && !/电视剧|剧集/i.test(s)) return 'movie';
  if (TV_HINT_RE.test(s)) return 'tv';
  if (MOVIE_HINT_RE.test(s)) return 'movie';
  return fallback;
}

export function parseLocalMediaFolderName(
  folderName = '',
  { parentMediaType = 'movie', category = '', folderPath = '', modifyTime = 0 } = {}
) {
  let working = String(folderName || '').trim();
  let tmdbId = '';
  let year = '';

  const tmdbMatch = working.match(/(?:\{|\[)\s*tmdb(?:id)?\s*[=-]\s*(\d+)\s*(?:\}|\])/i);
  if (tmdbMatch && tmdbMatch[1]) {
    tmdbId = tmdbMatch[1];
    working = working.replace(tmdbMatch[0], ' ').trim();
  }

  // Strip optional {imdb-...} or {tvdb-...}
  working = working.replace(/(?:\{|\[)\s*(?:imdb|tvdb)(?:id)?\s*[=-][^}\]]+(?:\}|\])/gi, ' ').trim();

  const yearMatch = working.match(/[\(\[（【]\s*((?:19[5-9]\d|20[0-3]\d))\s*[\)\]）】]\s*$/);
  if (yearMatch && yearMatch[1]) {
    year = yearMatch[1];
    working = working.slice(0, yearMatch.index).trim();
  }

  const title = working.replace(/\s+/g, ' ').replace(/[-–—_\s]+$/g, '').trim() || String(folderName || '').trim();
  const mediaType = inferMediaTypeFromPath(category || folderPath, parentMediaType === 'tv' ? 'tv' : 'movie');
  const modTs = Number(modifyTime || 0);
  const dateCreated =
    Number.isFinite(modTs) && modTs > 0
      ? new Date(modTs > 1e12 ? modTs : modTs * 1000).toISOString()
      : '';

  return {
    title,
    year,
    tmdbId,
    mediaType,
    category: String(category || (mediaType === 'tv' ? '电视剧' : '电影')).trim(),
    path: sanitizeMpPath(folderPath),
    storageMedium: '飞牛 NAS 本地',
    mediumKey: 'fnos_local',
    dateCreated,
  };
}

function extractSettingValueArray(json) {
  if (Array.isArray(json)) return json;
  if (!json || typeof json !== 'object') return [];
  if (Array.isArray(json.data?.value)) return json.data.value;
  if (Array.isArray(json.value)) return json.value;
  if (Array.isArray(json.data)) return json.data;
  return [];
}

/**
 * List MoviePilot V2 configured directories (`/api/v1/system/setting/Directories`).
 */
export async function listMpDirectories({
  baseUrl = '',
  tokenOrCreds = '',
  fetchImpl = globalThis.fetch,
  auth: preAuth = null,
  timeoutMs = 4000,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, directories: [], error: 'MoviePilot 地址未配置' };

  let auth = preAuth;
  try {
    if (!auth) {
      auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });
    }
    const res = await mpRequest({
      base,
      apiPath: '/api/v1/system/setting/Directories',
      method: 'GET',
      auth,
      tokenOrCreds,
      timeoutMs,
      fetchImpl,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        directories: [],
        error: redactMpError(res.json?.detail || res.json?.message || `HTTP ${res.status}`, auth.secrets),
      };
    }
    const rawList = extractSettingValueArray(res.json);
    const directories = rawList
      .filter((d) => d && typeof d === 'object')
      .map((d) => ({
        name: String(d.name || '').trim(),
        storage: String(d.storage || '').trim(),
        downloadPath: sanitizeMpPath(d.download_path || d.downloadPath || ''),
        libraryStorage: String(d.library_storage || d.libraryStorage || '').trim(),
        libraryPath: sanitizeMpPath(d.library_path || d.libraryPath || ''),
        mediaType: String(d.media_type || d.mediaType || '').trim(),
        mediaCategory: String(d.media_category || d.mediaCategory || '').trim(),
      }));
    return { ok: true, directories };
  } catch (err) {
    return {
      ok: false,
      directories: [],
      error: redactMpError(err?.message || '读取 MoviePilot 目录配置失败', auth?.secrets || []),
    };
  }
}

/**
 * List entries in a MoviePilot V2 storage directory (`POST /api/v1/storage/list?sort=name`).
 */
export async function listMpStorageDir({
  baseUrl = '',
  tokenOrCreds = '',
  storage = 'local',
  path = '/',
  fetchImpl = globalThis.fetch,
  auth: preAuth = null,
  timeoutMs = 4000,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, items: [], error: 'MoviePilot 地址未配置' };

  const dirPath = normalizeDirPathWithSlash(path || '/');
  let auth = preAuth;
  try {
    if (!auth) {
      auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });
    }
    const res = await mpRequest({
      base,
      apiPath: '/api/v1/storage/list',
      query: { sort: 'name' },
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storage: String(storage || 'local').trim() || 'local',
        type: 'dir',
        path: dirPath,
      }),
      auth,
      tokenOrCreds,
      timeoutMs,
      fetchImpl,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        items: [],
        error: redactMpError(res.json?.detail || res.json?.message || `HTTP ${res.status}`, auth.secrets),
      };
    }
    const items = extractArrayPayload(res.json)
      .filter((e) => e && typeof e === 'object')
      .map((e) => ({
        name: String(e.name || '').trim(),
        type: String(e.type || '').trim().toLowerCase(),
        path: sanitizeMpPath(e.path || `${dirPath}${String(e.name || '').trim()}`),
        size: Number(e.size || 0),
        modifyTime: Number(e.modify_time ?? e.modifyTime ?? 0),
      }))
      .filter((e) => Boolean(e.name));
    return { ok: true, items };
  } catch (err) {
    return {
      ok: false,
      items: [],
      error: redactMpError(err?.message || '读取 MoviePilot 存储目录失败', auth?.secrets || []),
    };
  }
}

async function runPool(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, list.length));
  const results = new Array(list.length);
  let cursor = 0;

  async function next() {
    while (cursor < list.length) {
      const idx = cursor;
      cursor += 1;
      try {
        results[idx] = await worker(list[idx], idx);
      } catch {
        results[idx] = null;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}

function isHiddenOrSystemDir(name = '') {
  const s = String(name || '').trim();
  if (!s) return true;
  if (s.startsWith('.') || s.startsWith('@') || s.startsWith('#')) return true;
  return IGNORED_MEDIA_DIR_RE.test(s);
}

/**
 * Scan local NAS media library via MoviePilot V2 Directories + Storage API (up to 3 levels).
 */
export async function scanMpLocalLibrary({
  baseUrl = '',
  tokenOrCreds = '',
  fetchImpl = globalThis.fetch,
  maxItems = 600,
  timeoutMs = 8000,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, items: [], scannedRoots: [], error: 'MoviePilot 地址未配置' };
  }

  const cap = Math.max(1, Math.min(1200, Math.floor(Number(maxItems) || 600)));
  const deadline = Date.now() + Math.max(1500, Math.floor(Number(timeoutMs) || 8000));
  const remainingMs = () => Math.max(400, deadline - Date.now());

  let auth = null;
  try {
    auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });

    // 1. Discover unique local library roots from MoviePilot Directories setting
    const dirRes = await listMpDirectories({
      baseUrl: base,
      tokenOrCreds,
      fetchImpl,
      auth,
      timeoutMs: Math.min(3000, remainingMs()),
    });

    const rawRoots = [];
    if (dirRes.ok && Array.isArray(dirRes.directories)) {
      for (const d of dirRes.directories) {
        if (String(d.libraryStorage || '').toLowerCase() === 'local' && d.libraryPath) {
          const norm = normalizeDirPathWithSlash(d.libraryPath);
          if (norm) rawRoots.push(norm);
        }
      }
    }
    if (rawRoots.length === 0) {
      rawRoots.push('/media/媒体库/');
    }

    // Deduplicate nested roots (keep shallower root so subtrees aren't scanned twice)
    const sortedUniqueRoots = [...new Set(rawRoots)].sort((a, b) => a.length - b.length);
    const scannedRoots = [];
    for (const candidate of sortedUniqueRoots) {
      if (scannedRoots.some((parent) => candidate === parent || candidate.startsWith(parent))) {
        continue;
      }
      scannedRoots.push(candidate);
    }

    const items = [];
    const seenPaths = new Set();

    const pushMediaDir = (entry, { parentMediaType, category }) => {
      if (items.length >= cap) return;
      const cleanPath = sanitizeMpPath(entry.path || '');
      if (cleanPath && seenPaths.has(cleanPath)) return;
      if (cleanPath) seenPaths.add(cleanPath);
      items.push(
        parseLocalMediaFolderName(entry.name, {
          parentMediaType,
          category,
          folderPath: cleanPath,
          modifyTime: entry.modifyTime,
        })
      );
    };

    const listDirsSafe = async (targetPath) => {
      if (Date.now() >= deadline || items.length >= cap) return [];
      const res = await listMpStorageDir({
        baseUrl: base,
        tokenOrCreds,
        storage: 'local',
        path: targetPath,
        fetchImpl,
        auth,
        timeoutMs: Math.min(3500, remainingMs()),
      });
      if (!res.ok || !Array.isArray(res.items)) return [];
      return res.items.filter((e) => e.type === 'dir' && !isHiddenOrSystemDir(e.name));
    };

    // Walk up to 3 levels concurrently per level:
    // Level 1 (e.g. /media/媒体库/ -> 电影, 电视剧)
    // Level 2 (e.g. /media/媒体库/电影/ -> 外语电影, 华语电影, 动画电影)
    // Level 3 (e.g. /media/媒体库/电影/外语电影/ -> 三傻大闹宝莱坞 (2009) {tmdbid=20453})
    let frontier = scannedRoots.map((rootPath) => {
      const segs = rootPath.split('/').filter(Boolean);
      const lastSeg = segs[segs.length - 1] || '';
      const initType = inferMediaTypeFromPath(rootPath, 'movie');
      const initCategory =
        lastSeg && lastSeg !== '媒体库' && lastSeg !== 'media' ? lastSeg : '';
      return {
        path: rootPath,
        depth: 0,
        parentMediaType: initType,
        category: initCategory,
      };
    });

    for (let level = 1; level <= 3 && frontier.length > 0; level += 1) {
      if (Date.now() >= deadline || items.length >= cap) break;
      const nextFrontier = [];

      await runPool(frontier, 6, async (node) => {
        if (Date.now() >= deadline || items.length >= cap) return;
        const subDirs = await listDirsSafe(node.path);
        for (const entry of subDirs) {
          if (items.length >= cap) break;
          const isExplicitMediaFolder = MEDIA_FOLDER_YEAR_OR_TMDB_RE.test(entry.name);
          const nextType = inferMediaTypeFromPath(entry.name, node.parentMediaType);

          if (level === 3 || isExplicitMediaFolder) {
            pushMediaDir(entry, {
              parentMediaType: nextType,
              category: node.category || (nextType === 'tv' ? '电视剧' : '电影'),
            });
          } else {
            nextFrontier.push({
              path: normalizeDirPathWithSlash(entry.path || `${node.path}${entry.name}`),
              depth: level,
              parentMediaType: nextType,
              category: entry.name,
            });
          }
        }
      });

      frontier = nextFrontier;
    }

    return {
      ok: true,
      items,
      scannedRoots,
    };
  } catch (err) {
    return {
      ok: false,
      items: [],
      scannedRoots: [],
      error: redactMpError(err?.message || '扫描本地 NAS 媒体库失败', auth?.secrets || []),
    };
  }
}

function extractRelativeFnosLink(rawLink = '') {
  const s = sanitizeMpPath(rawLink);
  if (!s) return '';
  if (s.startsWith('/')) return s;
  try {
    const parsed = new URL(s);
    const p = `${parsed.pathname || ''}${parsed.hash || ''}`.trim();
    return p.startsWith('/') ? p : '';
  } catch {
    return '';
  }
}

/**
 * Best-effort query of MoviePilot enabled `trimemedia` (飞牛影视) media server
 * library & latest deep links (`/v/movie/...`, `/v/tv/...`, `/v/library/...`).
 * Never throws and enforces a 3.5s budget so library load is never blocked.
 */
export async function listMpMediaServerLatest({
  baseUrl = '',
  tokenOrCreds = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 3500,
} = {}) {
  const emptyResult = {
    ok: false,
    serverName: '',
    fnosItemLinks: new Map(),
    fnosLibraryLinks: new Map(),
  };
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return emptyResult;

  const deadline = Date.now() + Math.max(1000, Math.floor(Number(timeoutMs) || 3500));
  const remainingMs = () => Math.max(400, deadline - Date.now());

  try {
    const auth = await resolveMpAuthHeaders({ baseUrl: base, tokenOrCreds, fetchImpl });
    const serversRes = await mpRequest({
      base,
      apiPath: '/api/v1/system/setting/MediaServers',
      method: 'GET',
      auth,
      tokenOrCreds,
      timeoutMs: Math.min(2000, remainingMs()),
      fetchImpl,
    });
    if (!serversRes.ok) {
      return emptyResult;
    }

    const servers = extractSettingValueArray(serversRes.json).filter(
      (s) => s && typeof s === 'object'
    );
    const trimeServer =
      servers.find(
        (s) => s.enabled !== false && String(s.type || '').trim().toLowerCase() === 'trimemedia'
      ) ||
      servers.find((s) => String(s.type || '').trim().toLowerCase() === 'trimemedia') ||
      servers.find((s) => s.enabled !== false && /飞牛|fnos|trime/i.test(String(s.name || '')));

    const serverName = String(trimeServer?.name || '').trim();
    if (!serverName) {
      return { ...emptyResult, ok: true };
    }

    const [latestSettled, librarySettled] = await Promise.allSettled([
      mpRequest({
        base,
        apiPath: '/api/v1/mediaserver/latest',
        query: { server: serverName },
        method: 'GET',
        auth,
        tokenOrCreds,
        timeoutMs: Math.min(2500, remainingMs()),
        fetchImpl,
      }),
      mpRequest({
        base,
        apiPath: '/api/v1/mediaserver/library',
        query: { server: serverName },
        method: 'GET',
        auth,
        tokenOrCreds,
        timeoutMs: Math.min(2500, remainingMs()),
        fetchImpl,
      }),
    ]);

    const fnosItemLinks = new Map();
    const fnosLibraryLinks = new Map();

    if (latestSettled.status === 'fulfilled' && latestSettled.value?.ok) {
      const latestItems = extractArrayPayload(latestSettled.value.json);
      for (const item of latestItems) {
        const relLink = extractRelativeFnosLink(item?.link || item?.url || '');
        if (!relLink) continue;
        const titleKey = normalizeMatchKey(item?.title || item?.name || '');
        if (titleKey && !fnosItemLinks.has(titleKey)) {
          fnosItemLinks.set(titleKey, relLink);
        }
        const origKey = normalizeMatchKey(item?.original_title || item?.originalTitle || '');
        if (origKey && !fnosItemLinks.has(origKey)) {
          fnosItemLinks.set(origKey, relLink);
        }
      }
    }

    if (librarySettled.status === 'fulfilled' && librarySettled.value?.ok) {
      const libItems = extractArrayPayload(librarySettled.value.json);
      for (const lib of libItems) {
        const relLink = extractRelativeFnosLink(lib?.link || lib?.url || '');
        if (!relLink) continue;
        const rawName = String(lib?.name || lib?.title || '').trim();
        if (rawName && !fnosLibraryLinks.has(rawName)) {
          fnosLibraryLinks.set(rawName, relLink);
        }
        const normName = normalizeMatchKey(rawName);
        if (normName && !fnosLibraryLinks.has(normName)) {
          fnosLibraryLinks.set(normName, relLink);
        }
      }
    }

    return {
      ok: true,
      serverName,
      fnosItemLinks,
      fnosLibraryLinks,
    };
  } catch {
    return emptyResult;
  }
}
