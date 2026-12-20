/**
 * Media Hub — TMDB & Douban Public Metadata Discovery Adapter
 *
 * Supports both TMDB v4 Read Access Token (JWT Bearer) and v3 API Key (?api_key=).
 * Best-effort enriches results with Douban public suggest metadata (2s timeout,
 * never blocks TMDB). All posters are returned as same-origin HMAC-signed proxy URLs.
 */

import { signPosterUrl } from '../poster-proxy.mjs';
import { fetchWithTimeout, redactSecretText } from './http-client.mjs';

const TMDB_API_BASE = 'https://api.themoviedb.org/3';
const DOUBAN_SUGGEST_BASE = 'https://movie.douban.com/j/subject_suggest';
const DOUBAN_TIMEOUT_MS = 2000;
const TMDB_TIMEOUT_MS = 5000;
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const TMDB_GENRE_MAP = Object.freeze({
  28: '动作',
  12: '冒险',
  16: '动画',
  35: '喜剧',
  80: '犯罪',
  99: '纪录',
  18: '剧情',
  10751: '家庭',
  14: '奇幻',
  36: '历史',
  27: '恐怖',
  10402: '音乐',
  9648: '悬疑',
  10749: '爱情',
  878: '科幻',
  10770: '电视电影',
  53: '惊悚',
  10752: '战争',
  37: '西部',
  10759: '动作冒险',
  10762: '儿童',
  10763: '新闻',
  10764: '真人秀',
  10765: '科幻奇幻',
  10766: '肥皂剧',
  10767: '脱口秀',
  10768: '战争政治',
});

const GENRE_NAME_TO_ID = Object.freeze({
  动作: 28,
  action: 28,
  冒险: 12,
  adventure: 12,
  动画: 16,
  animation: 16,
  动漫: 16,
  喜剧: 35,
  comedy: 35,
  犯罪: 80,
  crime: 80,
  纪录: 99,
  纪录片: 99,
  documentary: 99,
  剧情: 18,
  drama: 18,
  家庭: 10751,
  family: 10751,
  奇幻: 14,
  fantasy: 14,
  历史: 36,
  history: 36,
  恐怖: 27,
  horror: 27,
  悬疑: 9648,
  mystery: 9648,
  爱情: 10749,
  romance: 10749,
  科幻: 878,
  scifi: 878,
  'sci-fi': 878,
  惊悚: 53,
  thriller: 53,
  战争: 10752,
  war: 10752,
});

const TMDB_V4_JWT_RE =
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/;
const TMDB_V3_HEX_KEY_RE = /\b[0-9a-f]{32}\b/i;

/**
 * Extract a clean TMDB credential from raw vault secret text (which may contain
 * Markdown headings, fenced code blocks, labels, or newlines).
 * Priority: TMDB v4 JWT -> 32-char hex v3 API key -> whitespace-stripped single-line fallback.
 */
export function extractTmdbCredential(raw) {
  if (raw === null || raw === undefined) return '';
  const text = String(raw);
  if (!text.trim()) return '';

  const jwtMatch = TMDB_V4_JWT_RE.exec(text);
  if (jwtMatch && jwtMatch[0]) {
    return jwtMatch[0];
  }

  const hexMatch = TMDB_V3_HEX_KEY_RE.exec(text);
  if (hexMatch && hexMatch[0]) {
    return hexMatch[0];
  }

  return text.replace(/[\r\n\s\x00-\x1f\x7f]+/g, '').trim();
}

function isTmdbV4Token(apiKey) {
  const s = String(apiKey || '').trim();
  if (!s || !/^[\x21-\x7e]+$/.test(s)) return false;
  return s.length > 60 || s.includes('.');
}

function buildTmdbRequest(pathname, params = {}, tmdbApiKey = '') {
  const key = extractTmdbCredential(tmdbApiKey);
  const url = new URL(`${TMDB_API_BASE}${pathname}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      url.searchParams.set(k, String(v).trim());
    }
  }
  const headers = {
    Accept: 'application/json',
    'User-Agent': DESKTOP_UA,
  };
  const v4 = isTmdbV4Token(key);
  if (v4) {
    headers.Authorization = `Bearer ${key}`;
  } else {
    url.searchParams.set('api_key', key);
  }
  return { url: url.toString(), headers, authMode: v4 ? 'v4-bearer' : 'v3-apikey' };
}

function truncateOverview(raw, maxLen = 110) {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function extractYear(rawDate) {
  const m = /^(\d{4})/.exec(String(rawDate || '').trim());
  return m ? m[1] : '';
}

function normalizeTitleForMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\s\-_:：·•.,!?！？()（）[\]【】'"]+/g, '');
}

function signTmdbPoster(posterPath, baseDir, size = 'w500') {
  const clean = String(posterPath || '').trim().replace(/^\/+/, '');
  if (!clean || !/^[A-Za-z0-9._-]+$/.test(clean)) return '';
  try {
    return signPosterUrl({
      baseDir,
      sourceKind: 'tmdb',
      target: `${size}/${clean}`,
    });
  } catch {
    return '';
  }
}

function signDoubanPoster(imgUrl, baseDir) {
  const raw = String(imgUrl || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const target = `${parsed.hostname}${parsed.pathname}`;
    if (!/^img([1-9])\.doubanio\.com\/[A-Za-z0-9/_.-]+$/.test(target)) return '';
    return signPosterUrl({
      baseDir,
      sourceKind: 'douban',
      target,
    });
  } catch {
    return '';
  }
}

async function fetchDoubanSuggestBestEffort(query, fetchImpl) {
  const q = String(query || '').trim();
  if (!q) return [];
  try {
    const url = `${DOUBAN_SUGGEST_BASE}?q=${encodeURIComponent(q)}`;
    const res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: {
        Referer: 'https://movie.douban.com/',
        'User-Agent': DESKTOP_UA,
        Accept: 'application/json, text/plain, */*',
      },
      timeoutMs: DOUBAN_TIMEOUT_MS,
      allowPrivateLan: false,
      fetchImpl,
    });
    if (!res.ok || !Array.isArray(res.json)) return [];
    return res.json.slice(0, 8).map((entry) => ({
      id: String(entry?.id || '').trim(),
      title: String(entry?.title || '').trim(),
      subTitle: String(entry?.sub_title || '').trim(),
      year: String(entry?.year || '').trim(),
      type: String(entry?.type || '').trim(),
      url: String(entry?.url || '').trim(),
      img: String(entry?.img || '').trim(),
    }));
  } catch {
    return [];
  }
}

function matchDoubanEntry(tmdbItem, doubanList) {
  if (!Array.isArray(doubanList) || doubanList.length === 0) return null;
  const targetTitles = [tmdbItem.title, tmdbItem.originalTitle]
    .map(normalizeTitleForMatch)
    .filter(Boolean);
  if (targetTitles.length === 0) return null;

  let best = null;
  for (const d of doubanList) {
    const dTitles = [d.title, d.subTitle].map(normalizeTitleForMatch).filter(Boolean);
    const titleHit = targetTitles.some((t) =>
      dTitles.some((dt) => dt === t || (t.length >= 2 && (dt.includes(t) || t.includes(dt))))
    );
    if (!titleHit) continue;
    if (tmdbItem.year && d.year && tmdbItem.year === d.year) {
      return d;
    }
    if (!best) best = d;
  }
  return best;
}

function resolveGenreId(genre) {
  if (genre === undefined || genre === null || genre === '') return '';
  const asNum = Number(genre);
  if (Number.isInteger(asNum) && asNum > 0) return String(asNum);
  const key = String(genre).trim().toLowerCase();
  return GENRE_NAME_TO_ID[key] ? String(GENRE_NAME_TO_ID[key]) : '';
}

/**
 * Discover or search movies/TV shows via TMDB, best-effort enriched with Douban suggest.
 */
export async function discoverMedia({
  query = '',
  mediaType = 'all',
  year,
  genre,
  limit = 5,
  tmdbApiKey = '',
  baseDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const key = extractTmdbCredential(tmdbApiKey);
  if (!key) {
    return {
      ok: false,
      missingSecrets: ['tmdb_api'],
      items: [],
      error: '尚未配置 TMDB API 密钥（vault://tmdb_api）',
    };
  }

  const q = String(query || '').trim();
  const normType = ['movie', 'tv', 'all'].includes(String(mediaType || '').toLowerCase())
    ? String(mediaType).toLowerCase()
    : 'all';
  const safeLimit = Math.max(1, Math.min(20, Math.floor(Number(limit) || 5)));
  const yearStr = year ? String(year).trim().slice(0, 4) : '';
  const genreId = resolveGenreId(genre);

  let pathname;
  const params = {
    language: 'zh-CN',
    include_adult: 'false',
    page: '1',
  };

  if (q) {
    if (normType === 'movie') {
      pathname = '/search/movie';
      params.query = q;
      if (yearStr) params.year = yearStr;
    } else if (normType === 'tv') {
      pathname = '/search/tv';
      params.query = q;
      if (yearStr) params.first_air_date_year = yearStr;
    } else {
      pathname = '/search/multi';
      params.query = q;
    }
  } else if (yearStr || genreId) {
    const discoverKind = normType === 'tv' ? 'tv' : 'movie';
    pathname = `/discover/${discoverKind}`;
    params.sort_by = 'popularity.desc';
    if (yearStr) {
      if (discoverKind === 'tv') params.first_air_date_year = yearStr;
      else params.primary_release_year = yearStr;
    }
    if (genreId) params.with_genres = genreId;
  } else {
    pathname = `/trending/${normType}/week`;
  }

  const reqSpec = buildTmdbRequest(pathname, params, key);

  const [tmdbSettled, doubanSettled] = await Promise.allSettled([
    fetchWithTimeout(reqSpec.url, {
      method: 'GET',
      headers: reqSpec.headers,
      timeoutMs: TMDB_TIMEOUT_MS,
      allowPrivateLan: false,
      fetchImpl,
    }),
    q ? fetchDoubanSuggestBestEffort(q, fetchImpl) : Promise.resolve([]),
  ]);

  if (tmdbSettled.status === 'rejected') {
    return {
      ok: false,
      items: [],
      error: redactSecretText(tmdbSettled.reason?.message || 'TMDB 请求失败'),
    };
  }

  const tmdbRes = tmdbSettled.value;
  if (!tmdbRes.ok || !tmdbRes.json) {
    const msg = tmdbRes.json?.status_message || `TMDB HTTP ${tmdbRes.status}`;
    return {
      ok: false,
      status: tmdbRes.status,
      items: [],
      error: redactSecretText(msg),
    };
  }

  const doubanList = doubanSettled.status === 'fulfilled' ? doubanSettled.value : [];
  const rawResults = Array.isArray(tmdbRes.json.results) ? tmdbRes.json.results : [];

  const filtered = rawResults.filter((r) => {
    if (!r || typeof r !== 'object') return false;
    const itemType = r.media_type || (normType === 'all' ? (r.first_air_date ? 'tv' : 'movie') : normType);
    if (itemType === 'person') return false;
    if (normType !== 'all' && itemType !== normType) return false;
    if (yearStr) {
      const y = extractYear(r.release_date || r.first_air_date);
      if (y && y !== yearStr) return false;
    }
    if (genreId && Array.isArray(r.genre_ids) && !r.genre_ids.includes(Number(genreId))) {
      return false;
    }
    return true;
  });

  let doubanEnriched = false;
  const items = filtered.slice(0, safeLimit).map((r) => {
    const itemType =
      r.media_type || (normType === 'all' ? (r.first_air_date ? 'tv' : 'movie') : normType);
    const title = String(r.title || r.name || '').trim();
    const originalTitle = String(r.original_title || r.original_name || '').trim();
    const itemYear = extractYear(r.release_date || r.first_air_date);
    const baseItem = {
      tmdbId: String(r.id ?? ''),
      mediaType: itemType === 'tv' ? 'tv' : 'movie',
      title,
      originalTitle,
      year: itemYear,
      rating: typeof r.vote_average === 'number' ? Number(r.vote_average.toFixed(1)) : 0,
      voteCount: Number(r.vote_count || 0),
      overview: truncateOverview(r.overview, 110),
      genres: Array.isArray(r.genre_ids)
        ? r.genre_ids.map((gid) => TMDB_GENRE_MAP[gid]).filter(Boolean)
        : [],
      posterUrl: signTmdbPoster(r.poster_path, baseDir, 'w500'),
      backdropUrl: signTmdbPoster(r.backdrop_path, baseDir, 'w780'),
      doubanId: '',
      doubanUrl: '',
    };

    const matchedDouban = matchDoubanEntry(baseItem, doubanList);
    if (matchedDouban) {
      doubanEnriched = true;
      baseItem.doubanId = matchedDouban.id;
      baseItem.doubanUrl = matchedDouban.url || (matchedDouban.id ? `https://movie.douban.com/subject/${matchedDouban.id}/` : '');
      if (!baseItem.posterUrl && matchedDouban.img) {
        baseItem.posterUrl = signDoubanPoster(matchedDouban.img, baseDir);
      }
    }

    return baseItem;
  });

  return {
    ok: true,
    source: 'tmdb',
    authMode: reqSpec.authMode,
    doubanEnriched,
    totalResults: Number(tmdbRes.json.total_results || items.length),
    elapsedMs: tmdbRes.elapsedMs,
    items,
  };
}

/**
 * Fetch detailed TMDB metadata & credits for a movie or TV series.
 */
export async function getTmdbMediaDetail({
  tmdbId = '',
  mediaType = 'movie',
  tmdbApiKey = '',
  baseDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanId = String(tmdbId || '').trim();
  if (!cleanId || !/^\d+$/.test(cleanId)) {
    return { ok: false, error: '无效的 TMDB ID' };
  }
  const key = extractTmdbCredential(tmdbApiKey);
  if (!key) {
    return {
      ok: false,
      missingSecrets: ['tmdb_api'],
      error: '尚未配置 TMDB API 密钥（vault://tmdb_api）',
    };
  }

  const normType = String(mediaType || 'movie').trim().toLowerCase() === 'tv' ? 'tv' : 'movie';
  const reqSpec = buildTmdbRequest(
    `/${normType}/${encodeURIComponent(cleanId)}`,
    { language: 'zh-CN', append_to_response: 'credits,external_ids' },
    key
  );

  try {
    const res = await fetchWithTimeout(reqSpec.url, {
      method: 'GET',
      headers: reqSpec.headers,
      timeoutMs: TMDB_TIMEOUT_MS,
      allowPrivateLan: false,
      fetchImpl,
    });
    if (!res.ok || !res.json) {
      return {
        ok: false,
        status: res.status,
        error: redactSecretText(res.json?.status_message || `TMDB HTTP ${res.status}`),
      };
    }

    const d = res.json;
    const releaseDate = String(d.release_date || d.first_air_date || '').trim();
    const year = extractYear(releaseDate);
    const runtimeMinutes =
      normType === 'tv'
        ? Number(Array.isArray(d.episode_run_time) && d.episode_run_time[0] ? d.episode_run_time[0] : 0)
        : Number(d.runtime || 0);

    const genres = Array.isArray(d.genres)
      ? d.genres.map((g) => String(g?.name || '').trim()).filter(Boolean)
      : [];

    const crew = Array.isArray(d.credits?.crew) ? d.credits.crew : [];
    const directorsFromCrew = crew
      .filter((c) => String(c?.job || '').toLowerCase() === 'director' && c?.name)
      .map((c) => String(c.name).trim());
    const creatorsFromTv = Array.isArray(d.created_by)
      ? d.created_by.map((c) => String(c?.name || '').trim()).filter(Boolean)
      : [];
    const directors = [...new Set([...directorsFromCrew, ...creatorsFromTv])].slice(0, 4);

    const rawCast = Array.isArray(d.credits?.cast) ? d.credits.cast : [];
    const cast = rawCast
      .map((c) => String(c?.name || '').trim())
      .filter(Boolean)
      .slice(0, 10);
    const castDetails = rawCast
      .filter((c) => c?.name)
      .slice(0, 10)
      .map((c) => ({
        name: String(c.name).trim(),
        character: String(c.character || '').trim(),
      }));

    return {
      ok: true,
      tmdbId: cleanId,
      mediaType: normType,
      title: String(d.title || d.name || '').trim(),
      originalTitle: String(d.original_title || d.original_name || '').trim(),
      year,
      releaseDate,
      rating: typeof d.vote_average === 'number' ? Number(d.vote_average.toFixed(1)) : 0,
      runtimeMinutes: Number.isFinite(runtimeMinutes) && runtimeMinutes > 0 ? Math.round(runtimeMinutes) : 0,
      genres,
      overview: String(d.overview || '').trim(),
      directors,
      cast,
      castDetails,
      posterUrl: signTmdbPoster(d.poster_path, baseDir, 'w500'),
      backdropUrl: signTmdbPoster(d.backdrop_path, baseDir, 'w780'),
      imdbId: String(d.imdb_id || d.external_ids?.imdb_id || '').trim(),
      numberOfSeasons: Number(d.number_of_seasons || 0),
      numberOfEpisodes: Number(d.number_of_episodes || 0),
    };
  } catch (err) {
    return {
      ok: false,
      error: redactSecretText(err?.message || 'TMDB 详情获取失败'),
    };
  }
}

/**
 * Probe TMDB API connectivity & credential validity.
 */
export async function probeTmdb({ tmdbApiKey = '', fetchImpl = globalThis.fetch } = {}) {
  const key = extractTmdbCredential(tmdbApiKey);
  if (!key) {
    return {
      ok: false,
      configured: false,
      error: '尚未配置 TMDB API 密钥（vault://tmdb_api）',
    };
  }
  const reqSpec = buildTmdbRequest('/configuration', {}, key);
  try {
    const res = await fetchWithTimeout(reqSpec.url, {
      method: 'GET',
      headers: reqSpec.headers,
      timeoutMs: 3500,
      allowPrivateLan: false,
      fetchImpl,
    });
    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        status: res.status,
        latencyMs: res.elapsedMs,
        authMode: reqSpec.authMode,
        error: redactSecretText(res.json?.status_message || `TMDB HTTP ${res.status}`),
      };
    }
    return {
      ok: true,
      configured: true,
      status: res.status,
      latencyMs: res.elapsedMs,
      authMode: reqSpec.authMode,
      error: '',
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      latencyMs: 0,
      authMode: reqSpec.authMode,
      error: redactSecretText(err?.message || 'TMDB 探测失败'),
    };
  }
}
