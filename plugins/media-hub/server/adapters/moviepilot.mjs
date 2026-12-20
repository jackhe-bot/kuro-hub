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
