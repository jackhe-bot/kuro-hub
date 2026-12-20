/**
 * Media Hub — Multi-Tier Media Web Search Adapter (L1 SearXNG / Tavily / Brave / Custom + L0 Fallback)
 *
 * Provides L1 external web search when configured and transparently degrades to L0
 * zero-dependency metadata/review tips (with L2 DSH delegation hint) when unconfigured
 * or unreachable.
 */

import { fetchWithTimeout, normalizeBaseUrl, redactSecretText } from './http-client.mjs';

const L1_TIMEOUT_MS = 4500;
const L1_MEDIA_TIMEOUT_MS = 3000;
const DOUBAN_TIMEOUT_MS = 2000;
const MAX_WEB_IMAGES = 8;
const MAX_WEB_VIDEOS = 4;
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const L2_DSH_HINT =
  '如需检索冷门 PT 片源讨论、特定压制组排雷帖或深度影评对比，可按需借力 12 号机 DSH 检索能力进行 L2 深挖。';

function buildIntentQuery(query, intent) {
  const q = String(query || '').trim();
  const kind = String(intent || 'review').trim().toLowerCase();
  if (!q) return '';
  if (kind === 'review') return `${q} 影评 评分 口碑`;
  if (kind === 'version' || kind === 'release') return `${q} 4K REMUX 杜比视界 版本 压制组 排雷`;
  if (kind === 'subtitle') return `${q} 中字 特效字幕 字幕组`;
  if (kind === 'news' || kind === 'schedule') return `${q} 定档 上映 播出时间`;
  return q;
}

function buildL0Tips(intent) {
  const kind = String(intent || 'review').trim().toLowerCase();
  if (kind === 'version' || kind === 'release') {
    return [
      '版本排雷建议：优先选择原盘 REMUX 或主流高口碑小组（如 FraMeSToR / Wiki / CHD / HDSky / CMCT）发布的 4K HDR10/DoVi Profile 8 版本。',
      '杜比视界注意：流媒体 WEB-DL 多为 DoVi Profile 5（无 HDR10 回退层，在不支持 DV 的设备上会偏紫绿），本地 NAS 播放优先挑 Profile 7/8 或带 HDR10 兼容层的版本。',
      '音轨注意：家庭影院优先 TrueHD Atmos / DTS-HD MA，普通电视/回音壁选 EAC3 Atmos 或 AAC 兼容性更好。',
    ];
  }
  if (kind === 'subtitle') {
    return [
      '字幕建议：优先查找匹配同发布组/同帧率（23.976fps）的简繁双语 ASS 特效字幕，避免时间轴漂移。',
      '常见高匹配来源：SubHD / 伪射手 / OpenSubtitles，或直接在 MoviePilot / Emby 字幕插件中按 TMDB ID 匹配。',
    ];
  }
  if (kind === 'news' || kind === 'schedule') {
    return [
      '档期建议：剧集更新周期以 TMDB / 豆瓣条目播映表为准；流媒体上线通常晚于院线 45~90 天，蓝光原盘多在 3~4 个月后放出。',
    ];
  }
  return [
    '口碑参考建议：同时对比 TMDB 与豆瓣评分及评价人数；冷门高分片建议留意发行年份与同名重拍版差异。',
    '版本选择建议：看片前可按 4K / REMUX / 杜比视界 / 中字等条件在 MoviePilot 中筛选高做种资源。',
  ];
}

function trimSnippet(raw, maxLen = 220) {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function normalizeWebUrl(rawUrl, { upgradeHttp = false } = {}) {
  let s = String(rawUrl || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) s = `https:${s}`;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (upgradeHttp && parsed.protocol === 'http:') {
      parsed.protocol = 'https:';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function detectVideoInfo(url, item = {}) {
  const cleanUrl = normalizeWebUrl(url);
  if (!cleanUrl) return null;

  // Bilibili BV video
  const biliMatch = cleanUrl.match(/bilibili\.com\/video\/(BV[A-Za-z0-9]+)/i);
  if (biliMatch && biliMatch[1]) {
    const bvid = biliMatch[1];
    return {
      platform: 'bilibili',
      videoId: bvid,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}&high_quality=1&autoplay=0`,
    };
  }

  // YouTube watch / short / youtu.be
  const ytMatch = cleanUrl.match(
    /(?:youtube\.com\/watch\?(?:[^#]*&)?v=|youtu\.be\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/i
  );
  if (ytMatch && ytMatch[1]) {
    const id = ytMatch[1];
    return {
      platform: 'youtube',
      videoId: id,
      embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`,
    };
  }

  // Direct video file URL
  if (/\.(?:mp4|webm|m3u8)(?:\?|#|$)/i.test(cleanUrl)) {
    return {
      platform: 'direct',
      embedUrl: cleanUrl,
    };
  }

  // Generic video result from SearXNG / Brave video categories
  const isVideoMeta = Boolean(
    item?.isVideo ||
      item?.category === 'videos' ||
      item?.type === 'video' ||
      item?.duration ||
      item?.length ||
      item?.iframe_src ||
      item?.video?.duration
  );
  if (isVideoMeta) {
    return {
      platform: 'web',
      embedUrl: '',
    };
  }

  return null;
}

function dedupeImages(rawImages = [], max = MAX_WEB_IMAGES) {
  const out = [];
  const seen = new Set();
  for (const img of rawImages) {
    if (out.length >= max) break;
    if (!img || typeof img !== 'object') continue;
    const url = normalizeWebUrl(img.url, { upgradeHttp: img.upgradeHttp !== false });
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      url,
      title: String(img.title || '').trim().slice(0, 100),
      source: String(img.source || 'web').trim().slice(0, 48),
      sourceUrl: normalizeWebUrl(img.sourceUrl || ''),
      ...(img.aspectRatio ? { aspectRatio: String(img.aspectRatio).trim().slice(0, 16) } : {}),
    });
  }
  return out;
}

function dedupeVideos(rawVideos = [], max = MAX_WEB_VIDEOS) {
  const out = [];
  const seen = new Set();
  for (const v of rawVideos) {
    if (out.length >= max) break;
    if (!v || typeof v !== 'object') continue;
    const url = normalizeWebUrl(v.url);
    const embedUrl = normalizeWebUrl(v.embedUrl || '');
    if (!url && !embedUrl) continue;
    const key = v.platform && v.videoId ? `${v.platform}:${v.videoId}` : embedUrl || url;
    if (seen.has(key)) continue;
    seen.add(key);
    let thumbnail = normalizeWebUrl(v.thumbnail || '', { upgradeHttp: true });
    if (!thumbnail && v.platform === 'youtube' && v.videoId) {
      thumbnail = `https://i.ytimg.com/vi/${encodeURIComponent(v.videoId)}/hqdefault.jpg`;
    }
    out.push({
      url: url || embedUrl,
      ...(embedUrl ? { embedUrl } : {}),
      platform: String(v.platform || 'web'),
      ...(v.videoId ? { videoId: String(v.videoId) } : {}),
      title: String(v.title || '').trim().slice(0, 120),
      thumbnail,
      ...(v.duration ? { duration: String(v.duration).trim().slice(0, 32) } : {}),
      ...(v.author ? { author: String(v.author).trim().slice(0, 64) } : {}),
      source: String(v.source || v.platform || 'web').trim().slice(0, 48),
      sourceUrl: normalizeWebUrl(v.sourceUrl || url || ''),
    });
  }
  return out;
}

function resolveL1Provider({ provider = 'auto', searxngUrl = '', customUrl = '', apiKey = '' }) {
  const p = String(provider || 'auto').trim().toLowerCase();
  const normSearx = normalizeBaseUrl(searxngUrl);
  const normCustom = normalizeBaseUrl(customUrl);
  const key = String(apiKey || '').trim();

  if (p === 'searxng') {
    return normSearx ? { name: 'searxng', url: normSearx } : null;
  }
  if (p === 'tavily') {
    return key ? { name: 'tavily', apiKey: key } : null;
  }
  if (p === 'brave') {
    return key ? { name: 'brave', apiKey: key } : null;
  }
  if (p === 'custom') {
    return normCustom ? { name: 'custom', url: normCustom, apiKey: key } : null;
  }
  if (p === 'none' || p === 'l0') {
    return null;
  }
  // auto detection
  if (normSearx) return { name: 'searxng', url: normSearx };
  if (normCustom) return { name: 'custom', url: normCustom, apiKey: key };
  if (key.startsWith('tvly-')) return { name: 'tavily', apiKey: key };
  if (key.startsWith('BSA')) return { name: 'brave', apiKey: key };
  return null;
}

async function runSearxngSearch(baseUrl, q, limit, fetchImpl, { includeMedia = true } = {}) {
  const textUrl = `${baseUrl}/search?format=json&q=${encodeURIComponent(q)}&language=zh-CN`;
  const textPromise = fetchWithTimeout(textUrl, {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': DESKTOP_UA },
    timeoutMs: L1_TIMEOUT_MS,
    allowPrivateLan: true,
    fetchImpl,
  });

  const imgPromise = includeMedia
    ? fetchWithTimeout(
        `${baseUrl}/search?format=json&categories=images&q=${encodeURIComponent(q)}&language=zh-CN`,
        {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': DESKTOP_UA },
          timeoutMs: L1_MEDIA_TIMEOUT_MS,
          allowPrivateLan: true,
          fetchImpl,
        }
      )
    : Promise.resolve(null);

  const vidPromise = includeMedia
    ? fetchWithTimeout(
        `${baseUrl}/search?format=json&categories=videos&q=${encodeURIComponent(q)}&language=zh-CN`,
        {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': DESKTOP_UA },
          timeoutMs: L1_MEDIA_TIMEOUT_MS,
          allowPrivateLan: true,
          fetchImpl,
        }
      )
    : Promise.resolve(null);

  const [textSettled, imgSettled, vidSettled] = await Promise.allSettled([
    textPromise,
    imgPromise,
    vidPromise,
  ]);

  if (textSettled.status === 'rejected') {
    throw textSettled.reason;
  }
  const res = textSettled.value;
  if (!res.ok || !res.json) {
    throw new Error(`SearXNG HTTP ${res.status}`);
  }

  const list = Array.isArray(res.json.results) ? res.json.results : [];
  const results = [];
  const images = [];
  const videos = [];

  for (const item of list.slice(0, limit)) {
    const title = String(item?.title || '').trim();
    const url = String(item?.url || '').trim();
    const engine = String(item?.engine || 'searxng');
    results.push({
      title,
      url,
      snippet: trimSnippet(item?.content || item?.snippet || ''),
      engine,
      publishedDate: String(item?.publishedDate || '').trim(),
    });
    const thumb = item?.img_src || item?.thumbnail_src || item?.thumbnail || '';
    if (thumb) {
      images.push({ url: thumb, title, source: engine, sourceUrl: url });
    }
    const vInfo = detectVideoInfo(url, item);
    if (vInfo) {
      videos.push({
        url,
        ...vInfo,
        title,
        thumbnail: thumb,
        duration: String(item?.duration || item?.length || '').trim(),
        author: String(item?.author || '').trim(),
        source: engine,
        sourceUrl: url,
      });
    }
  }

  if (imgSettled.status === 'fulfilled' && imgSettled.value?.ok && Array.isArray(imgSettled.value.json?.results)) {
    for (const item of imgSettled.value.json.results.slice(0, 6)) {
      const imgUrl = item?.img_src || item?.thumbnail_src || item?.thumbnail || '';
      if (!imgUrl) continue;
      images.push({
        url: imgUrl,
        title: String(item?.title || '').trim(),
        source: String(item?.engine || 'searxng'),
        sourceUrl: String(item?.url || '').trim(),
      });
    }
  }

  if (vidSettled.status === 'fulfilled' && vidSettled.value?.ok && Array.isArray(vidSettled.value.json?.results)) {
    for (const item of vidSettled.value.json.results.slice(0, 4)) {
      const url = String(item?.url || '').trim();
      if (!url) continue;
      const vInfo = detectVideoInfo(url, { ...item, isVideo: true });
      if (!vInfo) continue;
      videos.push({
        url,
        ...vInfo,
        title: String(item?.title || '').trim(),
        thumbnail: String(item?.thumbnail_src || item?.thumbnail || item?.img_src || '').trim(),
        duration: String(item?.duration || item?.length || '').trim(),
        author: String(item?.author || '').trim(),
        source: String(item?.engine || 'searxng'),
        sourceUrl: url,
      });
    }
  }

  return {
    results,
    images: dedupeImages(images),
    videos: dedupeVideos(videos),
  };
}

async function runTavilySearch(apiKey, q, limit, fetchImpl, { includeMedia = true } = {}) {
  const res = await fetchWithTimeout('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      api_key: apiKey,
      query: q,
      max_results: limit,
      search_depth: 'basic',
      ...(includeMedia ? { include_images: true, include_image_descriptions: true } : {}),
    }),
    timeoutMs: L1_TIMEOUT_MS,
    allowPrivateLan: false,
    fetchImpl,
  });
  if (!res.ok || !res.json) {
    throw new Error(`Tavily HTTP ${res.status}`);
  }
  const list = Array.isArray(res.json.results) ? res.json.results : [];
  const results = [];
  const images = [];
  const videos = [];

  for (const item of list.slice(0, limit)) {
    const title = String(item?.title || '').trim();
    const url = String(item?.url || '').trim();
    results.push({
      title,
      url,
      snippet: trimSnippet(item?.content || ''),
      engine: 'tavily',
      publishedDate: String(item?.published_date || '').trim(),
    });
    const vInfo = detectVideoInfo(url, item);
    if (vInfo) {
      videos.push({
        url,
        ...vInfo,
        title,
        thumbnail: String(item?.thumbnail || '').trim(),
        source: 'tavily',
        sourceUrl: url,
      });
    }
  }

  if (Array.isArray(res.json.images)) {
    for (const img of res.json.images) {
      if (typeof img === 'string') {
        images.push({ url: img, title: q, source: 'tavily', sourceUrl: '' });
      } else if (img && typeof img === 'object' && img.url) {
        images.push({
          url: img.url,
          title: String(img.description || img.title || q).trim(),
          source: 'tavily',
          sourceUrl: String(img.source_url || img.sourceUrl || '').trim(),
        });
      }
    }
  }

  return {
    results,
    images: dedupeImages(images),
    videos: dedupeVideos(videos),
  };
}

async function runBraveSearch(apiKey, q, limit, fetchImpl, { includeMedia = true } = {}) {
  const webUrl = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${limit}`;
  const webPromise = fetchWithTimeout(webUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey,
    },
    timeoutMs: L1_TIMEOUT_MS,
    allowPrivateLan: false,
    fetchImpl,
  });

  const imgPromise = includeMedia
    ? fetchWithTimeout(
        `https://api.search.brave.com/res/v1/images/search?q=${encodeURIComponent(q)}&count=6`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'X-Subscription-Token': apiKey,
          },
          timeoutMs: L1_MEDIA_TIMEOUT_MS,
          allowPrivateLan: false,
          fetchImpl,
        }
      )
    : Promise.resolve(null);

  const [webSettled, imgSettled] = await Promise.allSettled([webPromise, imgPromise]);
  if (webSettled.status === 'rejected') {
    throw webSettled.reason;
  }
  const res = webSettled.value;
  if (!res.ok || !res.json) {
    throw new Error(`Brave Search HTTP ${res.status}`);
  }

  const list = Array.isArray(res.json?.web?.results) ? res.json.web.results : [];
  const results = [];
  const images = [];
  const videos = [];

  for (const item of list.slice(0, limit)) {
    const title = String(item?.title || '').trim();
    const url = String(item?.url || '').trim();
    const thumb = String(item?.thumbnail?.src || '').trim();
    results.push({
      title,
      url,
      snippet: trimSnippet(item?.description || ''),
      engine: 'brave',
      publishedDate: String(item?.age || '').trim(),
    });
    if (thumb) {
      images.push({
        url: thumb,
        title,
        source: String(item?.meta_url?.hostname || 'brave'),
        sourceUrl: url,
      });
    }
    const vInfo = detectVideoInfo(url, item);
    if (vInfo) {
      videos.push({
        url,
        ...vInfo,
        title,
        thumbnail: thumb,
        duration: String(item?.video?.duration || '').trim(),
        author: String(item?.video?.creator || '').trim(),
        source: String(item?.meta_url?.hostname || 'brave'),
        sourceUrl: url,
      });
    }
  }

  if (Array.isArray(res.json?.videos?.results)) {
    for (const item of res.json.videos.results.slice(0, 4)) {
      const url = String(item?.url || '').trim();
      if (!url) continue;
      const vInfo = detectVideoInfo(url, { ...item, isVideo: true });
      if (!vInfo) continue;
      videos.push({
        url,
        ...vInfo,
        title: String(item?.title || '').trim(),
        thumbnail: String(item?.thumbnail?.src || '').trim(),
        duration: String(item?.video?.duration || '').trim(),
        author: String(item?.video?.creator || item?.video?.publisher || '').trim(),
        source: String(item?.meta_url?.hostname || 'brave'),
        sourceUrl: url,
      });
    }
  }

  if (imgSettled.status === 'fulfilled' && imgSettled.value?.ok && Array.isArray(imgSettled.value.json?.results)) {
    for (const item of imgSettled.value.json.results.slice(0, 6)) {
      const imgUrl = item?.properties?.url || item?.thumbnail?.src || '';
      if (!imgUrl) continue;
      images.push({
        url: imgUrl,
        title: String(item?.title || q).trim(),
        source: String(item?.source || 'brave'),
        sourceUrl: String(item?.url || '').trim(),
      });
    }
  }

  return {
    results,
    images: dedupeImages(images),
    videos: dedupeVideos(videos),
  };
}

async function runCustomSearch(customUrl, apiKey, q, limit, fetchImpl) {
  const sep = customUrl.includes('?') ? '&' : '?';
  const url = `${customUrl}${sep}q=${encodeURIComponent(q)}&limit=${limit}`;
  const headers = { Accept: 'application/json', 'User-Agent': DESKTOP_UA };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers,
    timeoutMs: L1_TIMEOUT_MS,
    allowPrivateLan: true,
    fetchImpl,
  });
  if (!res.ok || !res.json) {
    throw new Error(`Custom Search HTTP ${res.status}`);
  }
  const rawList = Array.isArray(res.json)
    ? res.json
    : Array.isArray(res.json.results)
      ? res.json.results
      : Array.isArray(res.json.items)
        ? res.json.items
        : [];
  const results = [];
  const images = [];
  const videos = [];

  for (const item of rawList.slice(0, limit)) {
    const title = String(item?.title || item?.name || '').trim();
    const itemUrl = String(item?.url || item?.link || '').trim();
    results.push({
      title,
      url: itemUrl,
      snippet: trimSnippet(item?.snippet || item?.content || item?.description || ''),
      engine: 'custom',
      publishedDate: String(item?.publishedDate || item?.date || '').trim(),
    });
    const thumb = item?.image || item?.thumbnail || item?.img_src || '';
    if (thumb) {
      images.push({ url: thumb, title, source: 'custom', sourceUrl: itemUrl });
    }
    const vInfo = detectVideoInfo(itemUrl, item);
    if (vInfo) {
      videos.push({
        url: itemUrl,
        ...vInfo,
        title,
        thumbnail: thumb,
        source: 'custom',
        sourceUrl: itemUrl,
      });
    }
  }

  if (Array.isArray(res.json?.images)) {
    for (const img of res.json.images) {
      if (typeof img === 'string') images.push({ url: img, title: q, source: 'custom', sourceUrl: '' });
      else if (img?.url) images.push({ ...img, source: img.source || 'custom' });
    }
  }
  if (Array.isArray(res.json?.videos)) {
    for (const v of res.json.videos) {
      if (!v?.url) continue;
      const vInfo = detectVideoInfo(v.url, { ...v, isVideo: true });
      if (vInfo) videos.push({ ...v, ...vInfo, source: v.source || 'custom' });
    }
  }

  return {
    results,
    images: dedupeImages(images),
    videos: dedupeVideos(videos),
  };
}

async function buildL0Fallback({ query, intent, limit, tmdbApiKey, fetchImpl }) {
  const results = [];
  const images = [];
  const videos = [];
  const q = String(query || '').trim();

  // Best-effort Douban public suggest
  try {
    const doubanUrl = `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(q)}`;
    const dRes = await fetchWithTimeout(doubanUrl, {
      method: 'GET',
      headers: {
        Referer: 'https://movie.douban.com/',
        'User-Agent': DESKTOP_UA,
        Accept: 'application/json',
      },
      timeoutMs: DOUBAN_TIMEOUT_MS,
      allowPrivateLan: false,
      fetchImpl,
    });
    if (dRes.ok && Array.isArray(dRes.json)) {
      for (const item of dRes.json.slice(0, Math.min(limit, 3))) {
        const title = String(item?.title || '').trim();
        if (!title) continue;
        const subjectUrl = String(item?.url || (item?.id ? `https://movie.douban.com/subject/${item.id}/` : ''));
        results.push({
          title: `${title}${item?.year ? ` (${item.year})` : ''} — 豆瓣条目`,
          url: subjectUrl,
          snippet: trimSnippet(
            [item?.sub_title ? `原名/别名：${item.sub_title}` : '', item?.episode ? `共 ${item.episode} 集` : '']
              .filter(Boolean)
              .join(' · ') || '豆瓣公开条目元数据'
          ),
          engine: 'douban-suggest',
          publishedDate: String(item?.year || ''),
        });
        if (item?.img) {
          images.push({
            url: item.img,
            title: `${title}${item?.year ? ` (${item.year})` : ''}`,
            source: '豆瓣',
            sourceUrl: subjectUrl,
            upgradeHttp: true,
          });
        }
      }
    }
  } catch {
    // non-blocking
  }

  // Best-effort TMDB search summary + HD images + YouTube trailers if API key is provided
  const key = String(tmdbApiKey || '').trim();
  if (key) {
    try {
      const isV4 = key.length > 60 || key.includes('.');
      const tUrl = new URL('https://api.themoviedb.org/3/search/multi');
      tUrl.searchParams.set('query', q);
      tUrl.searchParams.set('language', 'zh-CN');
      const headers = { Accept: 'application/json' };
      if (isV4) headers.Authorization = `Bearer ${key}`;
      else tUrl.searchParams.set('api_key', key);

      const tRes = await fetchWithTimeout(tUrl.toString(), {
        method: 'GET',
        headers,
        timeoutMs: 2500,
        allowPrivateLan: false,
        fetchImpl,
      });
      const list = Array.isArray(tRes.json?.results) ? tRes.json.results : [];
      const tmdbHitsForVideos = [];
      for (const item of list.slice(0, Math.max(2, limit))) {
        if (item?.media_type === 'person') continue;
        const mType = item?.media_type === 'tv' ? 'tv' : 'movie';
        const title = String(item?.title || item?.name || '').trim();
        if (!title) continue;
        const itemPageUrl = `https://www.themoviedb.org/${mType}/${item.id}`;
        const rating = typeof item?.vote_average === 'number' ? item.vote_average.toFixed(1) : 'N/A';

        if (results.length < limit) {
          results.push({
            title: `${title} — TMDB (${rating}分)`,
            url: itemPageUrl,
            snippet: trimSnippet(item?.overview || `TMDB 评分 ${rating}（${item?.vote_count || 0} 人评价）`),
            engine: 'tmdb-meta',
            publishedDate: String(item?.release_date || item?.first_air_date || ''),
          });
        }
        if (item?.backdrop_path) {
          images.push({
            url: `https://image.tmdb.org/t/p/w780${item.backdrop_path}`,
            title: `${title} 剧照`,
            source: 'TMDB',
            sourceUrl: itemPageUrl,
            aspectRatio: '16/9',
          });
        }
        if (item?.poster_path) {
          images.push({
            url: `https://image.tmdb.org/t/p/w780${item.poster_path}`,
            title: `${title} 海报`,
            source: 'TMDB',
            sourceUrl: itemPageUrl,
            aspectRatio: '2/3',
          });
        }
        if (item?.id && tmdbHitsForVideos.length < 2) {
          tmdbHitsForVideos.push({ id: item.id, mType, title, itemPageUrl });
        }
      }

      // Best-effort fetch YouTube trailers for top 2 TMDB hits
      if (tmdbHitsForVideos.length > 0) {
        const videoSettled = await Promise.allSettled(
          tmdbHitsForVideos.map(async (hit) => {
            const vUrl = new URL(`https://api.themoviedb.org/3/${hit.mType}/${hit.id}/videos`);
            if (!isV4) vUrl.searchParams.set('api_key', key);
            const vRes = await fetchWithTimeout(vUrl.toString(), {
              method: 'GET',
              headers,
              timeoutMs: 2500,
              allowPrivateLan: false,
              fetchImpl,
            });
            const vList = Array.isArray(vRes.json?.results) ? vRes.json.results : [];
            return { hit, vList };
          })
        );
        for (const outcome of videoSettled) {
          if (outcome.status !== 'fulfilled') continue;
          const { hit, vList } = outcome.value;
          const ytItems = vList
            .filter((v) => String(v?.site || '') === 'YouTube' && /^[A-Za-z0-9_-]{11}$/.test(String(v?.key || '')))
            .sort((a, b) => {
              const score = (v) => (v?.type === 'Trailer' ? 2 : v?.type === 'Teaser' ? 1 : 0);
              return score(b) - score(a);
            });
          for (const v of ytItems.slice(0, 2)) {
            const vidKey = String(v.key);
            videos.push({
              url: `https://www.youtube.com/watch?v=${vidKey}`,
              embedUrl: `https://www.youtube-nocookie.com/embed/${vidKey}`,
              platform: 'youtube',
              videoId: vidKey,
              title: v.name ? `${hit.title} — ${v.name}` : `${hit.title} 官方预告片`,
              thumbnail: `https://i.ytimg.com/vi/${vidKey}/hqdefault.jpg`,
              source: 'TMDB / YouTube',
              sourceUrl: hit.itemPageUrl,
            });
          }
        }
      }
    } catch {
      // non-blocking
    }
  }

  return {
    results: results.slice(0, limit),
    images: dedupeImages(images),
    videos: dedupeVideos(videos),
    tips: buildL0Tips(intent),
  };
}

/**
 * Search media reviews, version guides, subtitles or release news across L1/L0 tiers.
 */
export async function searchMediaWeb({
  query = '',
  intent = 'review',
  limit = 4,
  provider = 'auto',
  searxngUrl = '',
  customUrl = '',
  apiKey = '',
  tmdbApiKey = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const q = String(query || '').trim();
  if (!q) {
    return {
      ok: false,
      tierUsed: 'L0',
      results: [],
      images: [],
      videos: [],
      error: '请提供搜索关键词',
      l2DshHint: L2_DSH_HINT,
    };
  }

  const safeLimit = Math.max(1, Math.min(10, Math.floor(Number(limit) || 4)));
  const effectiveQuery = buildIntentQuery(q, intent);
  const selected = resolveL1Provider({ provider, searxngUrl, customUrl, apiKey });
  let fallbackReason = '';

  if (selected) {
    try {
      let l1Out = { results: [], images: [], videos: [] };
      if (selected.name === 'searxng') {
        l1Out = await runSearxngSearch(selected.url, effectiveQuery, safeLimit, fetchImpl);
      } else if (selected.name === 'tavily') {
        l1Out = await runTavilySearch(selected.apiKey, effectiveQuery, safeLimit, fetchImpl);
      } else if (selected.name === 'brave') {
        l1Out = await runBraveSearch(selected.apiKey, effectiveQuery, safeLimit, fetchImpl);
      } else if (selected.name === 'custom') {
        l1Out = await runCustomSearch(
          selected.url,
          selected.apiKey,
          effectiveQuery,
          safeLimit,
          fetchImpl
        );
      }

      if (l1Out.results.length > 0) {
        return {
          ok: true,
          tierUsed: 'L1',
          provider: selected.name,
          query: q,
          effectiveQuery,
          intent,
          results: l1Out.results,
          images: dedupeImages(l1Out.images),
          videos: dedupeVideos(l1Out.videos),
          tips: [],
          l2DshHint: L2_DSH_HINT,
        };
      }
      fallbackReason = `${selected.name} 未返回匹配结果，已降级为 L0 兜底`;
    } catch (err) {
      fallbackReason = `${selected.name} 请求失败（${redactSecretText(err?.message || 'error')}），已降级为 L0 兜底`;
    }
  } else {
    fallbackReason = '未配置 L1 外部搜索引擎，使用 L0 零依赖兜底检索';
  }

  const l0 = await buildL0Fallback({
    query: q,
    intent,
    limit: safeLimit,
    tmdbApiKey,
    fetchImpl,
  });

  return {
    ok: true,
    tierUsed: 'L0',
    provider: 'fallback',
    query: q,
    effectiveQuery,
    intent,
    results: l0.results,
    images: dedupeImages(l0.images),
    videos: dedupeVideos(l0.videos),
    tips: l0.tips,
    fallbackReason,
    l2DshHint: L2_DSH_HINT,
  };
}

/**
 * Probe configured web search L1 endpoint (or report L0-only availability).
 */
export async function probeWebSearch({
  provider = 'auto',
  searxngUrl = '',
  customUrl = '',
  apiKey = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const selected = resolveL1Provider({ provider, searxngUrl, customUrl, apiKey });
  if (!selected) {
    return {
      ok: true,
      configured: false,
      tierAvailable: 'L0',
      provider: 'fallback',
      latencyMs: 0,
      detail: '未配置外部搜索引擎，将自动使用 L0 零依赖兜底检索',
    };
  }

  const startedAt = Date.now();
  try {
    if (selected.name === 'searxng') {
      await runSearxngSearch(selected.url, 'movie', 1, fetchImpl, { includeMedia: false });
    } else if (selected.name === 'tavily') {
      await runTavilySearch(selected.apiKey, 'movie', 1, fetchImpl, { includeMedia: false });
    } else if (selected.name === 'brave') {
      await runBraveSearch(selected.apiKey, 'movie', 1, fetchImpl, { includeMedia: false });
    } else if (selected.name === 'custom') {
      await runCustomSearch(selected.url, selected.apiKey, 'movie', 1, fetchImpl);
    }
    return {
      ok: true,
      configured: true,
      tierAvailable: 'L1',
      provider: selected.name,
      latencyMs: Date.now() - startedAt,
      detail: `${selected.name} 搜索引擎连通正常`,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      tierAvailable: 'L0',
      provider: selected.name,
      latencyMs: Date.now() - startedAt,
      error: redactSecretText(err?.message || '搜索引擎探测失败'),
    };
  }
}
