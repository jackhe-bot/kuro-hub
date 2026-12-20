/**
 * Media Hub — Emby Media Library Adapter
 *
 * Authenticates strictly via the `X-Emby-Token` HTTP header (never puts API keys
 * in query strings or poster URLs). Parses MediaSources[].MediaStreams to surface
 * resolution (4K/1080p), HDR/DoVi, audio codecs (Atmos/DTS-HD MA), and file size.
 */

import { signPosterUrl } from '../poster-proxy.mjs';
import { fetchWithTimeout, normalizeBaseUrl, redactSecretText } from './http-client.mjs';

const EMBY_TIMEOUT_MS = 5000;

function buildEmbyHeaders(apiKey) {
  const headers = { Accept: 'application/json' };
  const key = String(apiKey || '').trim();
  if (key) {
    headers['X-Emby-Token'] = key;
  }
  return headers;
}

function extractMediaSpecs(mediaSources) {
  const sources = Array.isArray(mediaSources) ? mediaSources : [];
  if (sources.length === 0) {
    return {
      resolution: '',
      hdr: '',
      audio: '',
      sizeBytes: 0,
      sizeGb: 0,
      specs: [],
    };
  }

  const primary = sources[0] || {};
  const streams = Array.isArray(primary.MediaStreams) ? primary.MediaStreams : [];
  const videoStream = streams.find((s) => String(s?.Type || '').toLowerCase() === 'video') || null;
  const audioStreams = streams.filter((s) => String(s?.Type || '').toLowerCase() === 'audio');

  let resolution = '';
  if (videoStream) {
    const w = Number(videoStream.Width || 0);
    const h = Number(videoStream.Height || 0);
    if (w >= 3800 || h >= 2000) resolution = '4K';
    else if (w >= 1900 || h >= 1000) resolution = '1080p';
    else if (w >= 1200 || h >= 700) resolution = '720p';
    else if (h > 0) resolution = `${h}p`;
  }

  let hdr = '';
  if (videoStream) {
    const vText = [
      videoStream.VideoRangeType,
      videoStream.VideoRange,
      videoStream.DisplayTitle,
      videoStream.Title,
      videoStream.CodecTag,
      videoStream.DvProfile ? `DoVi Profile ${videoStream.DvProfile}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    if (/\b(?:dovi|dolby[\s.-]*vision|dv)\b/i.test(vText)) hdr = 'DoVi';
    else if (/\bhdr10\+/i.test(vText)) hdr = 'HDR10+';
    else if (/\bhdr10\b/i.test(vText)) hdr = 'HDR10';
    else if (/\bhlg\b/i.test(vText)) hdr = 'HLG';
    else if (/\bhdr\b/i.test(vText)) hdr = 'HDR';
  }

  let audio = '';
  const audioCombined = audioStreams
    .map((s) => [s.DisplayTitle, s.Title, s.Profile, s.Codec].filter(Boolean).join(' '))
    .join(' | ');
  if (/\batmos\b/i.test(audioCombined)) {
    audio = /\btruehd\b/i.test(audioCombined) ? 'TrueHD Atmos' : 'Atmos';
  } else if (/\bdts-?hd[\s.-]*ma\b/i.test(audioCombined)) {
    audio = 'DTS-HD MA';
  } else if (/\bdts[\s:.-]*x\b/i.test(audioCombined)) {
    audio = 'DTS:X';
  } else if (/\btruehd\b/i.test(audioCombined)) {
    audio = 'TrueHD';
  } else if (/\bdts\b/i.test(audioCombined)) {
    audio = 'DTS';
  } else if (/\beac3|dd\+/i.test(audioCombined)) {
    audio = 'EAC3';
  } else if (/\bac3\b/i.test(audioCombined)) {
    audio = 'AC3';
  } else if (/\bflac\b/i.test(audioCombined)) {
    audio = 'FLAC';
  } else if (/\baac\b/i.test(audioCombined)) {
    audio = 'AAC';
  }

  const sizeBytes = Math.max(0, Number(primary.Size || 0));
  const sizeGb = sizeBytes > 0 ? Number((sizeBytes / (1024 ** 3)).toFixed(2)) : 0;

  const specs = [resolution, hdr, audio].filter(Boolean);
  return {
    resolution,
    hdr,
    audio,
    sizeBytes,
    sizeGb,
    specs,
  };
}

function signEmbyItemPoster(itemId, baseDir) {
  const id = String(itemId || '').trim();
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return '';
  try {
    return signPosterUrl({
      baseDir,
      sourceKind: 'emby',
      target: id,
    });
  } catch {
    return '';
  }
}

function sanitizeEmbyPath(rawPath = '') {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  return redactSecretText(s)
    .replace(/\?[^#\s]*$/g, '')
    .replace(/([?&](?:sign|token|passkey|authkey|apikey|api_key|secret|key)=)[^&#\s"'<>]+/gi, '')
    .trim();
}

function extractFilenameSpecs(text = '') {
  const s = String(text || '');
  if (!s) return [];
  const specs = [];
  if (/(?:\b|[_.\-\s[])(?:2160p|4k|uhd)(?:\b|[_.\-\s\]])/i.test(s)) specs.push('4K');
  else if (/(?:\b|[_.\-\s[])1080[pi](?:\b|[_.\-\s\]])/i.test(s)) specs.push('1080p');
  else if (/(?:\b|[_.\-\s[])720p(?:\b|[_.\-\s\]])/i.test(s)) specs.push('720p');

  if (/\bremux\b/i.test(s)) specs.push('REMUX');
  if (/\b(?:dovi|dolby[\s.-]*vision|dv)\b|杜比视界/i.test(s)) specs.push('DoVi');
  if (/\bhdr10\+/i.test(s)) specs.push('HDR10+');
  else if (/\bhdr10\b/i.test(s)) specs.push('HDR10');
  else if (/\bhdr\b/i.test(s)) specs.push('HDR');

  if (/\batmos\b|全景声/i.test(s)) specs.push(/\btruehd\b/i.test(s) ? 'TrueHD Atmos' : 'Atmos');
  else if (/\btruehd\b/i.test(s)) specs.push('TrueHD');
  else if (/\bdts-?hd[\s.-]*ma\b/i.test(s)) specs.push('DTS-HD MA');

  if (/中字|简繁|简体|繁体|中英|双语|\bchs\b|\bcht\b/i.test(s)) specs.push('中字');
  return [...new Set(specs)];
}

function normalizeEmbyItem(item, baseDir) {
  const id = String(item?.Id || '').trim();
  const providerIds = item?.ProviderIds && typeof item.ProviderIds === 'object' ? item.ProviderIds : {};
  const tmdbId = String(providerIds.Tmdb || providerIds.tmdb || '').trim();
  const imdbId = String(providerIds.Imdb || providerIds.imdb || '').trim();
  const mediaSpecs = extractMediaSpecs(item?.MediaSources);
  const rawType = String(item?.Type || '').toLowerCase();
  const mediaType = rawType === 'series' ? 'tv' : rawType === 'movie' ? 'movie' : rawType || 'unknown';
  const itemPath = sanitizeEmbyPath(item?.Path || '');
  const primaryMediaSource = Array.isArray(item?.MediaSources) && item.MediaSources[0] ? item.MediaSources[0] : null;
  const mediaSourcePath = sanitizeEmbyPath(primaryMediaSource?.Path || '');

  let specs = [...mediaSpecs.specs];
  let resolution = mediaSpecs.resolution;
  if (specs.length === 0) {
    const fallbackSpecs = extractFilenameSpecs(`${itemPath} ${mediaSourcePath} ${item?.Name || ''}`);
    specs = fallbackSpecs;
    if (!resolution) {
      resolution = fallbackSpecs.find((s) => s === '4K' || s === '1080p' || s === '720p') || '';
    }
  } else {
    const fileSpecs = extractFilenameSpecs(`${itemPath} ${mediaSourcePath}`);
    for (const fs of fileSpecs) {
      if ((fs === 'REMUX' || fs === '中字') && !specs.includes(fs)) {
        specs.push(fs);
      }
    }
  }

  const runtimeTicks = Number(item?.RunTimeTicks || 0);
  const runtimeMinutes = Number.isFinite(runtimeTicks) && runtimeTicks > 0
    ? Math.round(runtimeTicks / 600_000_000)
    : 0;

  return {
    id,
    title: String(item?.Name || '').trim(),
    originalTitle: String(item?.OriginalTitle || '').trim(),
    mediaType,
    year: item?.ProductionYear ? String(item.ProductionYear) : '',
    rating: typeof item?.CommunityRating === 'number' ? Number(item.CommunityRating.toFixed(1)) : 0,
    genres: Array.isArray(item?.Genres) ? item.Genres.map((g) => String(g || '').trim()).filter(Boolean).slice(0, 8) : [],
    overview: String(item?.Overview || '').trim(),
    runtimeMinutes,
    childCount: Number(item?.ChildCount || 0),
    episodeCount: Number(item?.RecursiveItemCount || 0),
    path: itemPath,
    mediaSourcePath,
    tmdbId,
    imdbId,
    resolution,
    hdr: mediaSpecs.hdr,
    audio: mediaSpecs.audio,
    sizeBytes: mediaSpecs.sizeBytes,
    sizeGb: mediaSpecs.sizeGb,
    specs,
    posterUrl: signEmbyItemPoster(id, baseDir),
    dateCreated: String(item?.DateCreated || '').trim(),
  };
}

/**
 * Probe Emby server connectivity using `X-Emby-Token` header.
 */
export async function probeEmby({
  baseUrl = '',
  apiKey = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, error: 'Emby 地址未配置或格式无效' };
  }
  const startedAt = Date.now();
  try {
    const res = await fetchWithTimeout(`${base}/System/Info`, {
      method: 'GET',
      headers: buildEmbyHeaders(apiKey),
      timeoutMs: EMBY_TIMEOUT_MS,
      allowPrivateLan: true,
      fetchImpl,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        latencyMs: Date.now() - startedAt,
        error: redactSecretText(res.text || `Emby HTTP ${res.status}`),
      };
    }
    return {
      ok: true,
      serverName: String(res.json?.ServerName || ''),
      version: String(res.json?.Version || ''),
      id: String(res.json?.Id || ''),
      latencyMs: Date.now() - startedAt,
      error: '',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: redactSecretText(err?.message || 'Emby 探测失败'),
    };
  }
}

/**
 * Search Emby items by TMDB ID and/or keyword, extracting video/audio specs and signing posters.
 */
export async function searchEmbyItems({
  baseUrl = '',
  apiKey = '',
  query = '',
  tmdbId = '',
  mediaType = 'all',
  limit = 10,
  baseDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, items: [], totalCount: 0, error: 'Emby 地址未配置' };
  }

  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
  const normType = String(mediaType || 'all').toLowerCase();
  const includeTypes =
    normType === 'movie' ? 'Movie' : normType === 'tv' ? 'Series' : 'Movie,Series';

  const buildUrl = ({ useTmdb, useQuery }) => {
    const u = new URL(`${base}/Items`);
    u.searchParams.set('Recursive', 'true');
    u.searchParams.set('IncludeItemTypes', includeTypes);
    u.searchParams.set('Fields', 'Path,MediaSources,ProviderIds,Genres,Overview,ProductionYear,CommunityRating,DateCreated,RunTimeTicks');
    u.searchParams.set('Limit', String(safeLimit));
    if (useTmdb && tmdbId) {
      u.searchParams.set('AnyProviderIdEquals', `tmdb.${String(tmdbId).trim()}`);
    }
    if (useQuery && query) {
      u.searchParams.set('SearchTerm', String(query).trim());
    }
    return u.toString();
  };

  const headers = buildEmbyHeaders(apiKey);
  let res = null;

  if (tmdbId) {
    res = await fetchWithTimeout(buildUrl({ useTmdb: true, useQuery: false }), {
      method: 'GET',
      headers,
      timeoutMs: EMBY_TIMEOUT_MS,
      allowPrivateLan: true,
      fetchImpl,
    });
  }

  const tmdbRawItems = Array.isArray(res?.json?.Items) ? res.json.Items : [];
  if ((!res || !res.ok || tmdbRawItems.length === 0) && query) {
    res = await fetchWithTimeout(buildUrl({ useTmdb: false, useQuery: true }), {
      method: 'GET',
      headers,
      timeoutMs: EMBY_TIMEOUT_MS,
      allowPrivateLan: true,
      fetchImpl,
    });
  }

  if (!res) {
    res = await fetchWithTimeout(buildUrl({ useTmdb: false, useQuery: false }), {
      method: 'GET',
      headers,
      timeoutMs: EMBY_TIMEOUT_MS,
      allowPrivateLan: true,
      fetchImpl,
    });
  }

  if (!res.ok || !res.json) {
    return {
      ok: false,
      status: res.status,
      items: [],
      totalCount: 0,
      error: redactSecretText(res.text || `Emby HTTP ${res.status}`),
    };
  }

  const rawItems = Array.isArray(res.json.Items) ? res.json.Items : [];
  const items = rawItems.slice(0, safeLimit).map((item) => normalizeEmbyItem(item, baseDir));

  return {
    ok: true,
    totalCount: Number(res.json.TotalRecordCount ?? items.length),
    items,
  };
}

/**
 * List recently added Emby movies & series.
 */
export async function listEmbyRecent({
  baseUrl = '',
  apiKey = '',
  limit = 6,
  baseDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, items: [], error: 'Emby 地址未配置' };
  }
  const safeLimit = Math.max(1, Math.min(30, Math.floor(Number(limit) || 6)));
  const u = new URL(`${base}/Items`);
  u.searchParams.set('Recursive', 'true');
  u.searchParams.set('IncludeItemTypes', 'Movie,Series');
  u.searchParams.set('SortBy', 'DateCreated');
  u.searchParams.set('SortOrder', 'Descending');
  u.searchParams.set('Fields', 'Path,MediaSources,ProviderIds,Genres,Overview,ProductionYear,CommunityRating,DateCreated,RunTimeTicks');
  u.searchParams.set('Limit', String(safeLimit));

  const res = await fetchWithTimeout(u.toString(), {
    method: 'GET',
    headers: buildEmbyHeaders(apiKey),
    timeoutMs: EMBY_TIMEOUT_MS,
    allowPrivateLan: true,
    fetchImpl,
  });

  if (!res.ok || !res.json) {
    return {
      ok: false,
      status: res.status,
      items: [],
      error: redactSecretText(res.text || `Emby HTTP ${res.status}`),
    };
  }

  const rawItems = Array.isArray(res.json.Items) ? res.json.Items : [];
  return {
    ok: true,
    items: rawItems.slice(0, safeLimit).map((item) => normalizeEmbyItem(item, baseDir)),
  };
}

/**
 * List Emby Virtual Folders (media libraries & root mount paths).
 */
export async function listEmbyVirtualFolders({
  baseUrl = '',
  apiKey = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, folders: [], error: 'Emby 地址未配置' };
  }
  try {
    const res = await fetchWithTimeout(`${base}/Library/VirtualFolders`, {
      method: 'GET',
      headers: buildEmbyHeaders(apiKey),
      timeoutMs: EMBY_TIMEOUT_MS,
      allowPrivateLan: true,
      fetchImpl,
    });
    if (!res.ok || !Array.isArray(res.json)) {
      return {
        ok: false,
        status: res.status,
        folders: [],
        error: redactSecretText(res.text || `Emby HTTP ${res.status}`),
      };
    }
    const folders = res.json.map((vf) => ({
      name: String(vf?.Name || '').trim(),
      collectionType: String(vf?.CollectionType || '').trim().toLowerCase(),
      locations: Array.isArray(vf?.Locations)
        ? vf.Locations.map((loc) => sanitizeEmbyPath(loc)).filter(Boolean)
        : [],
      itemId: String(vf?.ItemId || '').trim(),
    }));
    return { ok: true, folders };
  } catch (err) {
    return {
      ok: false,
      folders: [],
      error: redactSecretText(err?.message || 'Emby 媒体库目录获取失败'),
    };
  }
}

/**
 * List Emby Movies & Series for the Media Hub Poster Wall.
 */
export async function listEmbyLibraryItems({
  baseUrl = '',
  apiKey = '',
  limit = 200,
  baseDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return { ok: false, totalCount: 0, items: [], error: 'Emby 地址未配置' };
  }
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 200)));
  const u = new URL(`${base}/Items`);
  u.searchParams.set('Recursive', 'true');
  u.searchParams.set('IncludeItemTypes', 'Movie,Series');
  u.searchParams.set('SortBy', 'DateCreated');
  u.searchParams.set('SortOrder', 'Descending');
  u.searchParams.set('Limit', String(safeLimit));
  u.searchParams.set(
    'Fields',
    'Path,MediaSources,ProviderIds,Genres,CommunityRating,DateCreated,Overview,RunTimeTicks,ChildCount,RecursiveItemCount'
  );

  try {
    const res = await fetchWithTimeout(u.toString(), {
      method: 'GET',
      headers: buildEmbyHeaders(apiKey),
      timeoutMs: Math.max(EMBY_TIMEOUT_MS, 8000),
      allowPrivateLan: true,
      fetchImpl,
    });
    if (!res.ok || !res.json) {
      return {
        ok: false,
        status: res.status,
        totalCount: 0,
        items: [],
        error: redactSecretText(res.text || `Emby HTTP ${res.status}`),
      };
    }
    const rawItems = Array.isArray(res.json.Items) ? res.json.Items : [];
    const items = rawItems.slice(0, safeLimit).map((item) => normalizeEmbyItem(item, baseDir));
    return {
      ok: true,
      totalCount: Number(res.json.TotalRecordCount ?? items.length),
      items,
    };
  } catch (err) {
    return {
      ok: false,
      totalCount: 0,
      items: [],
      error: redactSecretText(err?.message || 'Emby 媒体列表获取失败'),
    };
  }
}

/**
 * Fetch detailed metadata & MediaSources for a single Emby item.
 */
export async function getEmbyItemDetail({
  baseUrl = '',
  apiKey = '',
  itemId = '',
  baseDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl);
  const cleanId = String(itemId || '').trim();
  if (!base) {
    return { ok: false, item: null, error: 'Emby 地址未配置' };
  }
  if (!cleanId) {
    return { ok: false, item: null, error: '缺少 Emby 条目 ID' };
  }

  const u = new URL(`${base}/Items`);
  u.searchParams.set('Ids', cleanId);
  u.searchParams.set(
    'Fields',
    'Path,MediaSources,ProviderIds,Genres,CommunityRating,DateCreated,Overview,RunTimeTicks,People,Studios,ChildCount,RecursiveItemCount'
  );

  try {
    const res = await fetchWithTimeout(u.toString(), {
      method: 'GET',
      headers: buildEmbyHeaders(apiKey),
      timeoutMs: EMBY_TIMEOUT_MS,
      allowPrivateLan: true,
      fetchImpl,
    });
    if (!res.ok || !res.json) {
      return {
        ok: false,
        status: res.status,
        item: null,
        error: redactSecretText(res.text || `Emby HTTP ${res.status}`),
      };
    }
    const raw = Array.isArray(res.json.Items) ? res.json.Items[0] : null;
    if (!raw) {
      return { ok: false, status: 404, item: null, error: 'Emby 未找到对应影片' };
    }
    const baseItem = normalizeEmbyItem(raw, baseDir);
    const rawPeople = Array.isArray(raw.People) ? raw.People : [];
    const directors = rawPeople
      .filter((p) => String(p?.Type || '').toLowerCase() === 'director' && p?.Name)
      .map((p) => String(p.Name).trim())
      .slice(0, 4);
    const cast = rawPeople
      .filter((p) => String(p?.Type || '').toLowerCase() === 'actor' && p?.Name)
      .map((p) => String(p.Name).trim())
      .slice(0, 10);
    const studios = Array.isArray(raw.Studios)
      ? raw.Studios.map((s) => String(s?.Name || s || '').trim()).filter(Boolean).slice(0, 6)
      : [];
    const mediaSources = (Array.isArray(raw.MediaSources) ? raw.MediaSources : []).map((ms) => {
      const msSpecs = extractMediaSpecs([ms]);
      const cleanMsPath = sanitizeEmbyPath(ms?.Path || '');
      const specs = msSpecs.specs.length > 0 ? msSpecs.specs : extractFilenameSpecs(cleanMsPath);
      return {
        id: String(ms?.Id || ''),
        name: String(ms?.Name || '').trim(),
        container: String(ms?.Container || '').trim(),
        path: cleanMsPath,
        sizeBytes: msSpecs.sizeBytes,
        sizeGb: msSpecs.sizeGb,
        specs,
      };
    });

    return {
      ok: true,
      item: {
        ...baseItem,
        directors,
        cast,
        studios,
        mediaSources,
      },
    };
  } catch (err) {
    return {
      ok: false,
      item: null,
      error: redactSecretText(err?.message || 'Emby 详情获取失败'),
    };
  }
}
