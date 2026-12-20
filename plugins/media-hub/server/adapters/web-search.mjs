/**
 * Media Hub — Multi-Tier Media Web Search Adapter (L1 SearXNG / Tavily / Brave / Custom + L0 Fallback)
 *
 * Provides L1 external web search when configured and transparently degrades to L0
 * zero-dependency metadata/review tips (with L2 DSH delegation hint) when unconfigured
 * or unreachable.
 */

import { fetchWithTimeout, normalizeBaseUrl, redactSecretText } from './http-client.mjs';

const L1_TIMEOUT_MS = 4500;
const DOUBAN_TIMEOUT_MS = 2000;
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

async function runSearxngSearch(baseUrl, q, limit, fetchImpl) {
  const url = `${baseUrl}/search?format=json&q=${encodeURIComponent(q)}&language=zh-CN`;
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': DESKTOP_UA },
    timeoutMs: L1_TIMEOUT_MS,
    allowPrivateLan: true,
    fetchImpl,
  });
  if (!res.ok || !res.json) {
    throw new Error(`SearXNG HTTP ${res.status}`);
  }
  const list = Array.isArray(res.json.results) ? res.json.results : [];
  return list.slice(0, limit).map((item) => ({
    title: String(item?.title || '').trim(),
    url: String(item?.url || '').trim(),
    snippet: trimSnippet(item?.content || item?.snippet || ''),
    engine: String(item?.engine || 'searxng'),
    publishedDate: String(item?.publishedDate || '').trim(),
  }));
}

async function runTavilySearch(apiKey, q, limit, fetchImpl) {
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
    }),
    timeoutMs: L1_TIMEOUT_MS,
    allowPrivateLan: false,
    fetchImpl,
  });
  if (!res.ok || !res.json) {
    throw new Error(`Tavily HTTP ${res.status}`);
  }
  const list = Array.isArray(res.json.results) ? res.json.results : [];
  return list.slice(0, limit).map((item) => ({
    title: String(item?.title || '').trim(),
    url: String(item?.url || '').trim(),
    snippet: trimSnippet(item?.content || ''),
    engine: 'tavily',
    publishedDate: String(item?.published_date || '').trim(),
  }));
}

async function runBraveSearch(apiKey, q, limit, fetchImpl) {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${limit}`;
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey,
    },
    timeoutMs: L1_TIMEOUT_MS,
    allowPrivateLan: false,
    fetchImpl,
  });
  if (!res.ok || !res.json) {
    throw new Error(`Brave Search HTTP ${res.status}`);
  }
  const list = Array.isArray(res.json?.web?.results) ? res.json.web.results : [];
  return list.slice(0, limit).map((item) => ({
    title: String(item?.title || '').trim(),
    url: String(item?.url || '').trim(),
    snippet: trimSnippet(item?.description || ''),
    engine: 'brave',
    publishedDate: String(item?.age || '').trim(),
  }));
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
  return rawList.slice(0, limit).map((item) => ({
    title: String(item?.title || item?.name || '').trim(),
    url: String(item?.url || item?.link || '').trim(),
    snippet: trimSnippet(item?.snippet || item?.content || item?.description || ''),
    engine: 'custom',
    publishedDate: String(item?.publishedDate || item?.date || '').trim(),
  }));
}

async function buildL0Fallback({ query, intent, limit, tmdbApiKey, fetchImpl }) {
  const results = [];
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
        results.push({
          title: `${title}${item?.year ? ` (${item.year})` : ''} — 豆瓣条目`,
          url: String(item?.url || (item?.id ? `https://movie.douban.com/subject/${item.id}/` : '')),
          snippet: trimSnippet(
            [item?.sub_title ? `原名/别名：${item.sub_title}` : '', item?.episode ? `共 ${item.episode} 集` : '']
              .filter(Boolean)
              .join(' · ') || '豆瓣公开条目元数据'
          ),
          engine: 'douban-suggest',
          publishedDate: String(item?.year || ''),
        });
      }
    }
  } catch {
    // non-blocking
  }

  // Best-effort TMDB search summary if API key is provided
  const key = String(tmdbApiKey || '').trim();
  if (key && results.length < limit) {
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
      for (const item of list.slice(0, Math.max(1, limit - results.length))) {
        if (item?.media_type === 'person') continue;
        const mType = item?.media_type === 'tv' ? 'tv' : 'movie';
        const title = String(item?.title || item?.name || '').trim();
        if (!title) continue;
        const rating = typeof item?.vote_average === 'number' ? item.vote_average.toFixed(1) : 'N/A';
        results.push({
          title: `${title} — TMDB (${rating}分)`,
          url: `https://www.themoviedb.org/${mType}/${item.id}`,
          snippet: trimSnippet(item?.overview || `TMDB 评分 ${rating}（${item?.vote_count || 0} 人评价）`),
          engine: 'tmdb-meta',
          publishedDate: String(item?.release_date || item?.first_air_date || ''),
        });
      }
    } catch {
      // non-blocking
    }
  }

  return {
    results: results.slice(0, limit),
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
      let l1Results = [];
      if (selected.name === 'searxng') {
        l1Results = await runSearxngSearch(selected.url, effectiveQuery, safeLimit, fetchImpl);
      } else if (selected.name === 'tavily') {
        l1Results = await runTavilySearch(selected.apiKey, effectiveQuery, safeLimit, fetchImpl);
      } else if (selected.name === 'brave') {
        l1Results = await runBraveSearch(selected.apiKey, effectiveQuery, safeLimit, fetchImpl);
      } else if (selected.name === 'custom') {
        l1Results = await runCustomSearch(
          selected.url,
          selected.apiKey,
          effectiveQuery,
          safeLimit,
          fetchImpl
        );
      }

      if (l1Results.length > 0) {
        return {
          ok: true,
          tierUsed: 'L1',
          provider: selected.name,
          query: q,
          effectiveQuery,
          intent,
          results: l1Results,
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
      await runSearxngSearch(selected.url, 'movie', 1, fetchImpl);
    } else if (selected.name === 'tavily') {
      await runTavilySearch(selected.apiKey, 'movie', 1, fetchImpl);
    } else if (selected.name === 'brave') {
      await runBraveSearch(selected.apiKey, 'movie', 1, fetchImpl);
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
