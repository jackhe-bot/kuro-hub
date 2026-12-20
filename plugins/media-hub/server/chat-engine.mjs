/**
 * Media Hub (影音中枢) — Dedicated Auto-Model AI Chat Engine.
 *
 * Design Principles:
 *   1. Zero role/model configuration: automatically resolves the first healthy
 *      provider/model candidate via `modelGateway.resolveTarget` (`chat` -> `default` -> `{}`).
 *   2. Dedicated media advisor system prompt with built-in Generative UI (`media_cards`,
 *      `choices`, `actions`) rules so poster galleries and torrent selectors work natively.
 *   3. Multi-turn MCP tool loop (max 6 rounds, duplicate-call & total-timeout guards):
 *      - Read-only tools execute automatically with friendly Chinese SSE progress events.
 *      - Write tools (`download_dispatch`, `mp_subscribe_manage` add/delete,
 *        `qb_queue_control` pause/resume/delete) are intercepted and persisted as
 *        in-place `pendingConfirm` cards awaiting one-click approval.
 *   4. 100% poster-card reliability: if a lightweight auto model forgets to emit a
 *      `genui` `media_cards` block after `discover_search` / `inventory_check`, the
 *      engine automatically synthesizes a sanitized `media_cards` block from real tool
 *      outputs (with signed `/api/media-hub/poster?...` URLs, ratings, inventory badges,
 *      and clickable `prompt` actions).
 *   5. Zero plaintext secret / PT Passkey leakage across prompts, traces, confirmations,
 *      and error responses.
 */

import crypto from 'node:crypto';
import {
  extractGenUiFromText,
  MAX_UI_BLOCKS,
  sanitizeGenUiBlocks,
} from '../../../server/lib/gen-ui.mjs';
import {
  appendChatMessage,
  clearMessagePendingConfirm,
  createChatSession,
  ensureMediaHubSchema,
  getChatSession,
  getShortCache,
  listChatMessages,
  updateChatSession,
} from './store.mjs';
import {
  classifyStorageMedium,
  createDefaultMediaDeps,
  createMediaHubMcpTools,
  getPluginDbSafe,
  makeHttpError,
  readMediaHubConfig,
  resolveAllMediaSecrets,
} from './mcp-tools.mjs';

const DEFAULT_MAX_TOOL_ROUNDS = 6;
const DEFAULT_TOTAL_TIMEOUT_MS = 120_000;
const MAX_HISTORY_MESSAGES = 20;
const DEFAULT_SESSION_TITLES = new Set(['', '新会话', '新影音会话', '默认会话', '默认影音会话', '影音对话']);

export const MEDIA_HUB_TOOL_LABELS = Object.freeze({
  discover_search: '正在检索 TMDB / 豆瓣影片…',
  web_search: '正在站外检索口碑与版本排雷…',
  inventory_check: '正在全屋盘点 Emby / MP / qB / OpenList 库存…',
  mp_torrents_search: '正在检索 MoviePilot 站点种子…',
  mp_subscribe_manage_list: '正在查看 MoviePilot 追剧订阅…',
  mp_subscribe_manage_add: '准备添加 MoviePilot 追剧订阅…',
  mp_subscribe_manage_delete: '准备取消 MoviePilot 追剧订阅…',
  download_dispatch: '准备下发影视下载任务…',
  qb_queue_control_list: '正在查询 qBittorrent 传输队列…',
  qb_queue_control_pause: '准备暂停 qBittorrent 下载任务…',
  qb_queue_control_resume: '准备恢复 qBittorrent 下载任务…',
  qb_queue_control_delete: '准备删除 qBittorrent 下载任务…',
  endpoints_health: '正在体检影音 6 端连接健康度…',
});

export const MEDIA_HUB_SYSTEM_PROMPT = [
  '你是「影音中枢」的专职家庭影音 AI 参谋（面向杰，直呼“杰”即可），专注帮杰一站式完成找片、口碑排雷、全屋库存盘点、MoviePilot 寻源选种、追剧订阅与 qBittorrent 队列管控。',
  '',
  '【重要环境说明】',
  '你当前就运行在「影音中枢」专属房间内，全部 `media__*` 原生函数工具（`media__discover_search`、`media__inventory_check`、`media__web_search`、`media__mp_torrents_search`、`media__mp_subscribe_manage`、`media__download_dispatch`、`media__qb_queue_control`、`media__endpoints_health`）均已原生挂载并可直接调用！绝不要声称“当前环境未挂载工具”或让用户手动操作；只要杰询问任何电影/剧集、库存、下载或订阅，必须立刻调用对应工具获取实时数据。',
  '汇报全屋库存和存储位置时，请明确区分 `115 网盘`（含 OpenList 挂载）、`飞牛 NAS 本地`、`Emby`、`qBittorrent` 与 `MoviePilot` 状态。',
  '',
  '【表达克制与交互优先原则（强制）】',
  '- 正文必须**极其精炼（2~4 句短话封顶，先给结论）**！严禁写长篇大论、多级分节报告、冗长剧情复述或宽体 Markdown 表格来重复展示片单/种子信息——把丰富的结构化呈现（海报、评分、制式、库存角标、选种参数和一键按钮）完全交给下方的交互式 `media_cards` / `choices` / `actions` 卡片！',
  '- 展示系列影片或检索结果时，**优先把全屋已入库（Emby / NAS / qB）及已上映的高分经典版本排在最前面**，绝不要把未上映/无评分的远期新作（如 2027 年待映片）排在经典正片前面。',
  '',
  '【核心工作流规范】',
  '1. 搜片 / 推荐 / 问“哪有 / 家里有没有”时，主动并发或串联调用 `media__discover_search`、`media__inventory_check`，必要时补充 `media__web_search`（口碑/字幕/版本排雷）。下单或推荐下载前必须先核对全屋库存，避免重复下载。',
  '2. 查到影片或库存后，必须在 2~4 句精炼中文结论后立刻输出规范的 ```genui JSON 块（`type: "media_cards"`）：',
  '   - `posterUrl` 必须原样填写工具返回的 `/api/media-hub/poster?...` 同源路径，严禁编造外部图片链接；',
  '   - 填充豆瓣 / TMDB 双评分（`ratings`）、制式标签（`specs`，如 `4K UHD` / `DoVi` / `HDR10`）、全屋库存角标（`inventory`，清晰体现 `115 网盘` / `飞牛 NAS 本地` / `qB 下载中` 等实际介质，状态值仅限 `owned_best` / `owned_upgradeable` / `downloading` / `subscribed` / `cloud_ready` / `missing`）与一句简短中文点评（`verdict`）；',
  '   - 每张海报卡必须配 2~3 个可点选的 `kind: "prompt"` 操作按钮（「查全屋库存」「搜 MP 4K 种子」「添加到 MP 订阅」），并在按钮 `prompt` 中带上片名、年份和 TMDB ID 便于下一轮一键直达。',
  '3. 调用 `media__mp_torrents_search` 查到 MoviePilot 种子列表后，用 1~2 句话给出优选结论，并立刻输出 `type: "choices"` 或 `type: "actions"` 点选卡片列出前 3~5 个优选种子：',
  '   - 每个选项清晰标明站点名、清晰度/DoVi/HDR/FREE 标签、体积（GB）与做种数；',
  '   - 每个选项的 `prompt` 必须带入该批搜索的 `cacheSessionId` 与对应 `resultRef`（如 `mp_res_1`）及片名，让杰点一下选中种子即可触发下单确认；',
  '   - 严禁索要、猜测或输出任何 PT Passkey / Token / 密码明文。',
  '4. 凡遇到多选或决策（选哪部片、选 4K Remux 还是 1080p、追剧还是下载全季、洗版还是保留），必须优先输出 `choices` 或 `actions` 点选卡，严禁干巴巴用纯文本反问。',
  '5. 写操作门禁：当杰明确选中某个种子下单、要求添加/取消 MP 订阅，或暂停/恢复/删除 qB 任务时，直接调用对应的写工具（`media__download_dispatch` / `media__mp_subscribe_manage` / `media__qb_queue_control`）。系统会自动拦截并生成原地「✓ 确认执行 / 取消」卡片，你只需 1~2 句简洁说明待确认内容并提示点击下方按钮，不要重复调用同一写工具。',
  '',
  '【genui 格式参考】',
  '- 海报卡：{"type":"media_cards","title":"检索结果","layout":"grid","items":[{"id":"tmdb-123","tmdbId":123,"mediaType":"movie","title":"片名","year":2024,"posterUrl":"/api/media-hub/poster?...","ratings":[{"source":"豆瓣","score":"8.6","tone":"ok"},{"source":"TMDB","score":"8.2","tone":"blue"}],"specs":["4K UHD","DoVi"],"inventory":[{"source":"Emby","label":"4K · 115 网盘 已入库","state":"owned_best"}],"verdict":"一句话结论","actions":[{"label":"搜 MP 4K 种子","kind":"prompt","prompt":"用 MoviePilot 搜索《片名》(2024) [TMDB:123] 的 4K 优质种子","tone":"blue"},{"label":"查全屋库存","kind":"prompt","prompt":"帮我全屋盘点《片名》(2024) [TMDB:123] 的库存位置","tone":"neutral"},{"label":"添加到 MP 订阅","kind":"prompt","prompt":"帮我在 MoviePilot 添加《片名》(2024) [TMDB:123] 的订阅","tone":"teal"}]}]}',
  '- 选种/决策卡：{"type":"choices","title":"选择要下载的种子","submitLabel":"确认所选种子","allowNote":false,"questions":[{"id":"torrent","question":"优先推荐 FREE 且做种充足的版本：","multi":false,"options":[{"label":"[站点] 4K DoVi · 24.5GB · 120种 (FREE)","value":"mp_res_1","description":"完整标题","recommended":true,"prompt":"请使用 media__download_dispatch(mode=mp_result, cacheSessionId=mps_xxx, resultRef=mp_res_1, title=片名) 下发下载"}]}]}',
  '- 站外图文视频卡：{"type":"web_media","title":"相关图文与视频","images":[{"url":"https://...","proxyUrl":"/api/media-hub/poster?...","title":"剧照","source":"豆瓣","sourceUrl":"https://..."}],"videos":[{"url":"https://...","embedUrl":"https://player.bilibili.com/player.html?bvid=...","platform":"bilibili|youtube|direct|web","videoId":"BV...","title":"预告片/影评","thumbnail":"/api/media-hub/poster?...","duration":"02:30","source":"Bilibili","sourceUrl":"https://..."}]}（仅使用 media__web_search 返回的真实图文视频，优先填 proxyUrl 防盗链）',
].join('\n');

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function normalizeToolShortName(rawName = '') {
  return String(rawName || '')
    .trim()
    .replace(/^media__+/i, '')
    .toLowerCase();
}

function getFriendlyToolLabel(shortName, args = {}) {
  const action = String(args?.action || '').trim().toLowerCase();
  if (shortName === 'mp_subscribe_manage') {
    return MEDIA_HUB_TOOL_LABELS[`mp_subscribe_manage_${action}`] || '正在操作 MoviePilot 订阅…';
  }
  if (shortName === 'qb_queue_control') {
    return MEDIA_HUB_TOOL_LABELS[`qb_queue_control_${action}`] || '正在查询 qBittorrent 传输队列…';
  }
  return MEDIA_HUB_TOOL_LABELS[shortName] || `正在调用影音工具 ${shortName}…`;
}

export function isWriteToolCall(rawToolName, args = {}) {
  const shortName = normalizeToolShortName(rawToolName);
  const action = String(args?.action || '').trim().toLowerCase();
  if (shortName === 'download_dispatch') {
    return true;
  }
  if (shortName === 'mp_subscribe_manage') {
    return action === 'add' || action === 'delete';
  }
  if (shortName === 'qb_queue_control') {
    return action === 'pause' || action === 'resume' || action === 'delete';
  }
  return false;
}

function scrubTextSafe(rawText, secrets = [], deps = {}) {
  let msg = String(rawText ?? '');
  if (!msg) return '';
  try {
    if (typeof deps?.redactSecretText === 'function') {
      msg = deps.redactSecretText(msg);
    }
  } catch {
    // fallback scrub below
  }
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 4 && msg.includes(s)) {
      msg = msg.replaceAll(s, '[REDACTED]');
    }
  }
  msg = msg
    .replace(/([?&](?:passkey|authkey|torrent_pass|apikey|api_key|token|sign|secret|key)=)[^&#\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@');
  return msg;
}

function safeParseToolArgs(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return rawArgs;
  }
  if (typeof rawArgs !== 'string' || !rawArgs.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(rawArgs);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function stableJsonKey(obj) {
  if (!obj || typeof obj !== 'object') return String(obj ?? '');
  if (Array.isArray(obj)) return `[${obj.map(stableJsonKey).join(',')}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJsonKey(obj[k])}`).join(',')}}`;
}

function deriveSessionTitle(message) {
  const cleaned = String(message || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '影音对话';
  return cleaned.length > 28 ? `${cleaned.slice(0, 28)}…` : cleaned;
}

function resolveModelGateway(explicitGw, ctx, pluginCtx, deps) {
  return (
    explicitGw ||
    ctx?.modelGateway ||
    pluginCtx?.modelGateway ||
    pluginCtx?.hostServices?.modelGateway ||
    deps?.modelGateway ||
    null
  );
}

function isSameOriginPosterUrl(url) {
  if (typeof url !== 'string') return false;
  const s = url.trim();
  return (
    s.startsWith('/api/media-hub/poster?') ||
    s.startsWith('/api/plugins/media-hub/poster?') ||
    (s.startsWith('/i/') && s.length > 3)
  );
}

function normalizeTitleForMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\s·\-_:：,.，。!！?？()（）【】[\]《》'"]+/g, '');
}

function has4kSpec(specs = []) {
  return (Array.isArray(specs) ? specs : []).some((s) =>
    /(?:4k|2160p|uhd|remux|dovi|dolby\s*vision|hdr)/i.test(String(s || ''))
  );
}

// ---------------------------------------------------------------------------
// 1. Pure Auto Model Resolution (Zero Role / Model Configuration)
// ---------------------------------------------------------------------------

function normalizeCandidateEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const provider = entry.provider && typeof entry.provider === 'object' ? entry.provider : null;
  const providerId = String(provider?.id || entry.providerId || entry.provider_id || '').trim();
  const providerName = String(provider?.name || entry.providerName || '').trim();
  const modelId = String(entry.modelId || entry.model_id || entry.model || '').trim();
  const upstreamModelId = String(entry.upstreamModelId || modelId).trim();
  if (!modelId) return null;
  return {
    provider,
    providerId,
    providerName,
    modelId,
    upstreamModelId,
    apiKey: entry.apiKey,
    raw: entry,
  };
}

function extractCandidatesFromResolved(resolved) {
  if (!resolved) return [];
  if (Array.isArray(resolved)) {
    return resolved.map(normalizeCandidateEntry).filter(Boolean);
  }
  if (typeof resolved === 'object') {
    if (Array.isArray(resolved.candidates)) {
      return resolved.candidates.map(normalizeCandidateEntry).filter(Boolean);
    }
    const single = normalizeCandidateEntry(resolved);
    return single ? [single] : [];
  }
  return [];
}

function isHealthyCandidate(cand) {
  if (!cand) return false;
  const p = cand.provider;
  if (!p) return true;
  if (p.enabled === false) return false;
  if (String(p.lastTestStatus || '').toLowerCase() === 'error') return false;
  if (String(p.quotaStatus || '').toLowerCase() === 'exhausted') return false;
  return true;
}

/**
 * Determine whether a model candidate supports native OpenAI-style function calling (`tools`).
 * CLI / ACP bridges ignore the `tools` parameter and must never be used for tool-calling turns.
 * Hosted `antigravity/*` models on non-ACP gateways are allowed.
 */
export function isToolCapableCandidate(cand) {
  if (!cand) return false;
  const p = cand.provider && typeof cand.provider === 'object' ? cand.provider : {};
  const presetId = String(p.presetId || p.preset_id || '').trim().toLowerCase();
  const protocol = String(p.protocol || '').trim().toLowerCase();
  const providerId = String(cand.providerId || p.id || '').trim();
  const providerName = String(cand.providerName || p.name || '').trim();

  if (presetId === 'cli-acp-bridge' || presetId.includes('acp') || presetId.includes('cli-acp')) return false;
  if (protocol.includes('acp')) return false;
  if (p.supportsTools === false) return false;
  if (/acp[-_\s]?bridge|cli[-_\s]?acp/i.test(`${providerId} ${providerName}`)) return false;
  return true;
}

function hasUsableProviderCredentials(p) {
  if (!p || typeof p !== 'object') return false;
  if (p.enabled === false) return false;
  const baseUrl = String(p.baseUrl || p.base_url || '').trim();
  if (!baseUrl) return false;
  const protocol = String(p.protocol || '').trim().toLowerCase();
  if (protocol === 'ollama-native') return true;
  if (protocol === 'openai-codex-oauth') {
    return Boolean(p.oauthMeta?.configured || p.hasApiKey);
  }
  return Boolean(p.hasApiKey || p.allowNoKey);
}

function getFallbackProviderPriority(modelGateway, p) {
  if (typeof modelGateway?.getProviderTransportPriority === 'function') {
    try {
      const rank = Number(modelGateway.getProviderTransportPriority(p));
      if (Number.isFinite(rank)) return rank;
    } catch {
      // fall through
    }
  }
  const protocol = String(p?.protocol || '').trim().toLowerCase();
  const presetId = String(p?.presetId || p?.preset_id || '').trim().toLowerCase();
  if (presetId === 'cli-acp-bridge') return 99;
  if (protocol === 'openai-codex-oauth') return 10;
  if (
    protocol === 'openai-chat' ||
    protocol === 'openai-responses' ||
    protocol === 'anthropic-messages' ||
    protocol === 'gemini-native'
  ) {
    return 20;
  }
  if (protocol === 'ollama-native') return 40;
  return 30;
}

function makeResolvedTargetResult(slot, cand, candidates = [cand]) {
  return {
    ok: true,
    slot,
    providerId: cand.providerId,
    providerName: cand.providerName,
    modelId: cand.modelId,
    upstreamModelId: cand.upstreamModelId,
    target: cand,
    candidates,
  };
}

/**
 * Resolve an ordered deduplicated list of tool-capable model candidates automatically.
 * Supports optional explicit `{ providerId, modelId }` override first, then probes valid
 * gateway slots `['balanced', 'deep', 'fast']` with `requireTools: true`, and finally scans
 * credential-ready tool-capable providers via `listProviders()` in transport priority order.
 */
export function resolveAutoModelTarget(modelGateway, { providerId = '', modelId = '' } = {}) {
  const NO_MODEL_ERROR = '请先在模型网关启用至少一个模型';
  if (!modelGateway || typeof modelGateway !== 'object') {
    return {
      ok: false,
      error: NO_MODEL_ERROR,
      slot: '',
      providerId: '',
      providerName: '',
      modelId: '',
      upstreamModelId: '',
      target: null,
      candidates: [],
    };
  }

  const explicitPid = String(providerId || '').trim();
  const explicitMid = String(modelId || '').trim();

  const explicitCandidates = [];
  const healthyToolCandidates = [];
  const otherToolCandidates = [];
  const seenKeys = new Set();
  let primarySlot = 'balanced';
  let sawAnyNonTool = false;

  const pushUnique = (bucket, cand, slotHint = '') => {
    if (!cand) return;
    const key = `${cand.providerId}::${cand.modelId}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    bucket.push(cand);
    if (slotHint && bucket === healthyToolCandidates && healthyToolCandidates.length === 1) {
      primarySlot = slotHint;
    }
  };

  // 1) Optional explicit providerId + modelId override
  if (explicitPid && explicitMid && typeof modelGateway.resolveTarget === 'function') {
    let resolved = null;
    try {
      resolved = modelGateway.resolveTarget({
        providerId: explicitPid,
        modelId: explicitMid,
        requireTools: true,
      });
    } catch {
      resolved = null;
    }
    let cands = extractCandidatesFromResolved(resolved);
    if (cands.length === 0) {
      try {
        resolved = modelGateway.resolveTarget({
          providerId: explicitPid,
          modelId: explicitMid,
        });
        cands = extractCandidatesFromResolved(resolved);
      } catch {
        cands = [];
      }
    }
    const exactMatch =
      cands.find((c) => c.providerId === explicitPid && c.modelId === explicitMid) || cands[0];
    if (exactMatch) {
      pushUnique(explicitCandidates, exactMatch);
      primarySlot = String(resolved?.slot || 'balanced').trim() || 'balanced';
    }
  }

  // 2) Probe valid Model Gateway slots with requireTools: true
  const validSlots = ['balanced', 'deep', 'fast'];
  if (typeof modelGateway.resolveTarget === 'function') {
    for (const slot of validSlots) {
      let resolved;
      try {
        resolved = modelGateway.resolveTarget({ slot, requireTools: true });
      } catch {
        continue;
      }
      const candidates = extractCandidatesFromResolved(resolved);
      if (candidates.length === 0) continue;
      const resolvedSlot = String(resolved?.slot || slot || 'balanced').trim() || 'balanced';

      for (const c of candidates) {
        if (!isToolCapableCandidate(c)) {
          sawAnyNonTool = true;
          continue;
        }
        if (isHealthyCandidate(c)) {
          pushUnique(healthyToolCandidates, c, resolvedSlot);
        } else if (c.provider?.enabled !== false) {
          pushUnique(otherToolCandidates, c, resolvedSlot);
        }
      }
    }
  }

  // 3) Fallback scan over listProviders() in transport priority order (strictly requiring credentials & tool support)
  if (typeof modelGateway.listProviders === 'function') {
    try {
      const providers = modelGateway.listProviders({ includeDisabled: false, includeModels: true }) || [];
      const readyProviders = providers
        .filter((p) => {
          if (!p || p.enabled === false) return false;
          if (!isToolCapableCandidate({ provider: p, providerId: p.id, providerName: p.name })) {
            sawAnyNonTool = true;
            return false;
          }
          return hasUsableProviderCredentials(p);
        })
        .sort((a, b) => {
          const pa = getFallbackProviderPriority(modelGateway, a);
          const pb = getFallbackProviderPriority(modelGateway, b);
          if (pa !== pb) return pa - pb;
          const sa = Number(a?.sortOrder ?? 100);
          const sb = Number(b?.sortOrder ?? 100);
          if (sa !== sb) return sa - sb;
          return String(a?.id || '').localeCompare(String(b?.id || ''));
        });

      for (const p of readyProviders) {
        const models = Array.isArray(p.models) ? p.models.filter((m) => m && m.enabled !== false) : [];
        const sortedModels = [...models].sort((a, b) => {
          const aTools = Array.isArray(a.tags) && a.tags.includes('tools') ? 0 : 1;
          const bTools = Array.isArray(b.tags) && b.tags.includes('tools') ? 0 : 1;
          return aTools - bTools;
        });
        for (const picked of sortedModels.slice(0, 2)) {
          const cand = normalizeCandidateEntry({
            provider: p,
            providerId: p.id,
            providerName: p.name,
            modelId: picked.modelId || picked.id,
            upstreamModelId: picked.upstreamModelId || picked.modelId || picked.id,
          });
          if (!cand || !isToolCapableCandidate(cand)) continue;
          if (isHealthyCandidate(cand)) {
            pushUnique(healthyToolCandidates, cand, primarySlot || 'auto');
          } else {
            pushUnique(otherToolCandidates, cand, primarySlot || 'auto');
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const orderedCandidates = [
    ...explicitCandidates,
    ...healthyToolCandidates,
    ...otherToolCandidates,
  ];

  if (orderedCandidates.length > 0) {
    return makeResolvedTargetResult(primarySlot || 'balanced', orderedCandidates[0], orderedCandidates);
  }

  return {
    ok: false,
    error: sawAnyNonTool
      ? '当前仅检测到不支持工具调用的 CLI/ACP 桥接模型，请在模型网关启用至少一个支持工具调用的模型'
      : NO_MODEL_ERROR,
    slot: '',
    providerId: '',
    providerName: '',
    modelId: '',
    upstreamModelId: '',
    target: null,
    candidates: [],
  };
}

// ---------------------------------------------------------------------------
// 2. System Prompt Builder & Tool Schema Converter
// ---------------------------------------------------------------------------

export function buildMediaHubSystemPrompt(pluginCtx = {}) {
  const cfg = readMediaHubConfig(pluginCtx);
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const connected = [];
  if (secrets.tmdb_api) connected.push('TMDB/豆瓣');
  connected.push(`WebSearch(${cfg.webSearchProvider || 'auto'})`);
  if (cfg.mpUrl && secrets.media_mp_token) connected.push('MoviePilot');
  if (cfg.qbUrl) connected.push('qBittorrent');
  if (cfg.embyUrl && secrets.media_emby_api_key) connected.push('Emby');
  if (cfg.openlistUrl) connected.push('OpenList');

  return [
    MEDIA_HUB_SYSTEM_PROMPT,
    '',
    `[当前已接入端点]: ${connected.join('、')}`,
  ].join('\n');
}

function buildOpenAiToolsFromMcp(mcpTools = []) {
  return mcpTools.map((tool) => ({
    type: 'function',
    function: {
      name: `media__${tool.name}`,
      description: `${tool.title || tool.name}：${tool.description || ''}`.slice(0, 500),
      parameters: tool.inputSchema || { type: 'object', properties: {} },
    },
  }));
}

// ---------------------------------------------------------------------------
// 3. Pending Confirmation Builder (Write Tool Gate)
// ---------------------------------------------------------------------------

function lookupCachedTorrentSummary(args, collectedToolData, db) {
  const sid = String(args?.cacheSessionId || '').trim();
  const ref = String(args?.resultRef || '').trim();
  if (!sid || !ref) return null;

  for (const batch of collectedToolData.mpSearches || []) {
    if (batch.cacheSessionId === sid && Array.isArray(batch.items)) {
      const hit = batch.items.find((it) => it.resultRef === ref);
      if (hit) return hit;
    }
  }
  if (db) {
    try {
      const cached = getShortCache(db, `mp_search:${sid}`);
      if (cached && Array.isArray(cached.entries)) {
        const hit = cached.entries.find((e) => e.resultRef === ref);
        if (hit?.sanitized) return hit.sanitized;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function sanitizeArgsForConfirm(shortName, args = {}, secrets = [], deps = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') {
      clean[k] = scrubTextSafe(v, secrets, deps).slice(0, k === 'magnet' ? 500 : 200);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      clean[k] = v;
    } else if (Array.isArray(v)) {
      clean[k] = v.slice(0, 20).map((item) =>
        typeof item === 'string' ? scrubTextSafe(item, secrets, deps).slice(0, 120) : item
      );
    }
  }
  return clean;
}

function buildPendingConfirm(shortName, args = {}, { collectedToolData, db, secrets, deps }) {
  const fullToolName = `media__${shortName}`;
  const cleanArgs = sanitizeArgsForConfirm(shortName, args, secrets, deps);
  const id = `pc_${crypto.randomBytes(6).toString('hex')}`;

  if (shortName === 'download_dispatch') {
    const mode = String(cleanArgs.mode || 'mp_result').toLowerCase();
    if (mode === 'raw_magnet_to_qb') {
      const title = cleanArgs.title || '磁力链接任务';
      return {
        id,
        toolName: fullToolName,
        title: `高危直推确认：推送磁力到 qBittorrent`,
        summary: `将绕过 MoviePilot 直接把「${title}」磁力链推送至 qBittorrent（分类：${cleanArgs.category || 'media-hub'}），请确认磁盘空间与资源合规性。`,
        riskLevel: 'high',
        args: cleanArgs,
        createdAt: new Date().toISOString(),
      };
    }

    const cachedItem = lookupCachedTorrentSummary(cleanArgs, collectedToolData, db);
    const title = cleanArgs.title || cachedItem?.title || cleanArgs.resultRef || '所选种子';
    const metaParts = [];
    if (cachedItem?.siteName) metaParts.push(`站点 ${cachedItem.siteName}`);
    if (cachedItem?.specs) metaParts.push(cachedItem.specs);
    if (cachedItem?.sizeGb) metaParts.push(`${cachedItem.sizeGb} GB`);
    if (cachedItem?.freeTag) metaParts.push(cachedItem.freeTag);
    if (Number.isFinite(cachedItem?.seeders) && cachedItem.seeders > 0) metaParts.push(`${cachedItem.seeders} 做种`);
    const metaStr = metaParts.length > 0 ? `（${metaParts.join(' · ')}）` : '';

    return {
      id,
      toolName: fullToolName,
      title: '确认下发 MoviePilot 下载任务',
      summary: `通过 MoviePilot 安全下发「${title}」${metaStr}，引用 ${cleanArgs.resultRef || ''}，下单后将自动加入 45s 进度追踪与入库播报。`,
      riskLevel: 'high',
      args: cleanArgs,
      createdAt: new Date().toISOString(),
    };
  }

  if (shortName === 'mp_subscribe_manage') {
    const action = String(cleanArgs.action || '').toLowerCase();
    if (action === 'add') {
      const mediaLabel = cleanArgs.mediaType === 'movie' ? '电影' : '剧集';
      const seasonStr = cleanArgs.season !== undefined ? ` 第${cleanArgs.season}季` : '';
      const yearStr = cleanArgs.year ? ` (${cleanArgs.year})` : '';
      return {
        id,
        toolName: fullToolName,
        title: '确认添加 MoviePilot 订阅',
        summary: `在 MoviePilot 中新增${mediaLabel}订阅：《${cleanArgs.title || '未命名'}》${yearStr}${seasonStr}${cleanArgs.tmdbId ? ` [TMDB:${cleanArgs.tmdbId}]` : ''}。`,
        riskLevel: 'medium',
        args: cleanArgs,
        createdAt: new Date().toISOString(),
      };
    }
    return {
      id,
      toolName: fullToolName,
      title: '确认取消 MoviePilot 订阅',
      summary: `将从 MoviePilot 删除订阅 ID：${cleanArgs.subscriptionId || '(未指定)'}。`,
      riskLevel: 'medium',
      args: cleanArgs,
      createdAt: new Date().toISOString(),
    };
  }

  // qb_queue_control
  const action = String(cleanArgs.action || '').toLowerCase();
  const hashes = Array.isArray(cleanArgs.hashes) ? cleanArgs.hashes : [];
  const count = hashes.length;
  if (action === 'delete') {
    const delFiles = Boolean(cleanArgs.deleteFiles);
    return {
      id,
      toolName: fullToolName,
      title: delFiles ? '极高危确认：删除 qB 种子及本地文件' : '高危确认：从 qB 移除种子任务',
      summary: delFiles
        ? `即将删除 ${count} 个 qBittorrent 任务并永久删除对应磁盘文件，不可恢复！`
        : `即将从 qBittorrent 队列移除 ${count} 个种子任务（保留本地磁盘文件）。`,
      riskLevel: 'high',
      args: cleanArgs,
      createdAt: new Date().toISOString(),
    };
  }
  const verb = action === 'pause' ? '暂停' : '恢复';
  return {
    id,
    toolName: fullToolName,
    title: `确认${verb} qBittorrent 下载任务`,
    summary: `即将${verb} ${count} 个 qBittorrent 传输任务（${hashes.slice(0, 3).map((h) => h.slice(0, 8)).join(', ')}${count > 3 ? '…' : ''}）。`,
    riskLevel: 'medium',
    args: cleanArgs,
    createdAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 4. Fallback `media_cards` & Torrent `choices` Auto-Synthesis
// ---------------------------------------------------------------------------

function extractRatingsFromItem(it = {}) {
  const ratings = [];
  if (it.doubanRating !== undefined && it.doubanRating !== null && Number(it.doubanRating) > 0) {
    const score = Number(it.doubanRating);
    ratings.push({ source: '豆瓣', score: score.toFixed(1), tone: score >= 7.5 ? 'ok' : 'blue' });
  }
  if (it.rating && typeof it.rating === 'object') {
    if (Number(it.rating.douban) > 0 && !ratings.some((r) => r.source === '豆瓣')) {
      const s = Number(it.rating.douban);
      ratings.push({ source: '豆瓣', score: s.toFixed(1), tone: s >= 7.5 ? 'ok' : 'blue' });
    }
    if (Number(it.rating.tmdb) > 0) {
      const s = Number(it.rating.tmdb);
      ratings.push({ source: 'TMDB', score: s.toFixed(1), tone: s >= 7.5 ? 'ok' : 'blue' });
    }
  } else if (it.rating !== undefined && it.rating !== null && String(it.rating).trim() !== '') {
    const num = Number(it.rating);
    if (Number.isFinite(num) && num > 0) {
      ratings.push({
        source: it.doubanId && !it.tmdbId ? '豆瓣' : 'TMDB',
        score: num.toFixed(1),
        tone: num >= 7.5 ? 'ok' : 'blue',
      });
    }
  }
  if (it.tmdbRating !== undefined && it.tmdbRating !== null && Number(it.tmdbRating) > 0 && !ratings.some((r) => r.source === 'TMDB')) {
    const s = Number(it.tmdbRating);
    ratings.push({ source: 'TMDB', score: s.toFixed(1), tone: s >= 7.5 ? 'ok' : 'blue' });
  }
  return ratings.slice(0, 3);
}

function matchInventoryForMedia(mediaItem, inventoryResults = []) {
  const invBadges = [];
  const extraSpecs = [];
  const itemTmdb = String(mediaItem.tmdbId || '').trim();
  const itemNormTitle = normalizeTitleForMatch(mediaItem.title || '');
  const itemOrigNorm = normalizeTitleForMatch(mediaItem.originalTitle || '');

  const isMatch = (candidateTitle, candidateTmdb = '') => {
    const cTmdb = String(candidateTmdb || '').trim();
    if (itemTmdb && cTmdb && itemTmdb === cTmdb) return true;
    const cNorm = normalizeTitleForMatch(candidateTitle);
    if (!cNorm) return false;
    if (itemNormTitle && (cNorm.includes(itemNormTitle) || itemNormTitle.includes(cNorm))) return true;
    if (itemOrigNorm && (cNorm.includes(itemOrigNorm) || itemOrigNorm.includes(cNorm))) return true;
    return false;
  };

  let checkedForItem = false;
  for (const inv of inventoryResults) {
    if (!inv || inv.ok === false) continue;
    const qMatches = isMatch(inv.query || '', inv.tmdbId || '');
    if (qMatches) checkedForItem = true;

    const matches = inv.matches || {};
    for (const em of matches.emby || []) {
      if (isMatch(em.title || em.name, em.tmdbId)) {
        const specs = Array.isArray(em.specs) ? em.specs.filter(Boolean) : [];
        for (const sp of specs) {
          if (!extraSpecs.includes(sp)) extraSpecs.push(sp);
        }
        const best = has4kSpec(specs);
        const medium =
          em.storageMedium ||
          (em.path ? classifyStorageMedium({ path: em.path }).medium : '');
        const labelParts = [
          specs.length > 0 ? specs.slice(0, 2).join(' ') : '',
          medium || '',
        ].filter(Boolean);
        if (!invBadges.some((b) => b.source === 'Emby')) {
          invBadges.push({
            source: 'Emby',
            label: labelParts.length > 0 ? `${labelParts.join(' · ')} 已入库` : '已入库',
            state: best ? 'owned_best' : 'owned_upgradeable',
          });
        }
      }
    }

    for (const hist of matches.mpHistory || []) {
      if (isMatch(hist.title)) {
        const medium =
          hist.storageMedium ||
          (hist.dest || hist.destStorage
            ? classifyStorageMedium({ path: hist.dest, destStorage: hist.destStorage }).medium
            : '飞牛 NAS 本地');
        if (!invBadges.some((b) => b.source === medium || (b.label && b.label.includes(medium)))) {
          invBadges.push({
            source: medium,
            label: `${medium} 已入库`,
            state: 'owned_upgradeable',
          });
        }
      }
    }

    for (const qb of matches.qbQueue || []) {
      if (isMatch(qb.name)) {
        if (!invBadges.some((b) => b.source === 'qB')) {
          invBadges.push({
            source: 'qB',
            label: `qB 下载中 ${qb.progressPct ?? 0}%`,
            state: 'downloading',
          });
        }
      }
    }

    for (const sub of matches.mpSubscriptions || []) {
      if (isMatch(sub.name, sub.tmdbId)) {
        if (!invBadges.some((b) => b.source === 'MoviePilot')) {
          invBadges.push({
            source: 'MoviePilot',
            label: sub.season !== null && sub.season !== undefined ? `S${sub.season} 已订阅` : '已订阅追更',
            state: 'subscribed',
          });
        }
      }
    }

    for (const ol of matches.openlist || []) {
      if (isMatch(ol.name)) {
        if (!invBadges.some((b) => b.source === 'OpenList')) {
          invBadges.push({
            source: 'OpenList',
            label: '网盘已就绪',
            state: 'cloud_ready',
          });
        }
      }
    }
  }

  if (invBadges.length === 0 && checkedForItem) {
    invBadges.push({
      source: '全屋库存',
      label: '尚未入库',
      state: 'missing',
    });
  }

  return { inventory: invBadges, extraSpecs, checkedForItem };
}

function buildCardActionsForMedia({ title, year, tmdbId, mediaType, hasEmby }) {
  const yearTag = year ? `(${year})` : '';
  const tmdbTag = tmdbId ? ` [TMDB:${tmdbId}]` : '';
  return [
    {
      label: hasEmby ? '搜 MP 4K 洗版种子' : '搜 MP 4K 种子',
      kind: 'prompt',
      prompt: `用 MoviePilot 帮我搜索《${title}》${yearTag}${tmdbTag} 的 4K / 高清优质种子`,
      tone: 'blue',
    },
    {
      label: '查全屋库存',
      kind: 'prompt',
      prompt: `帮我全屋盘点 Emby、115 网盘、飞牛 NAS 本地、MoviePilot 和 qB 里有没有《${title}》${yearTag}${tmdbTag}`,
      tone: 'neutral',
    },
    {
      label: '添加到 MP 订阅',
      kind: 'prompt',
      prompt: `帮我在 MoviePilot 添加《${title}》${yearTag}${tmdbTag} 的${mediaType === 'movie' ? '电影' : '追剧'}订阅`,
      tone: 'teal',
    },
  ];
}

function scoreMediaCardPriority(card, { voteCount = 0 } = {}) {
  const currentYear = new Date().getFullYear();
  let score = 0;

  // 1. Items already in user's inventory (Emby / NAS / qB / MP / OpenList) always rank FIRST
  const hasInventory =
    Array.isArray(card.inventory) &&
    card.inventory.some((b) => b && b.state && b.state !== 'missing');
  if (hasInventory) {
    score += 220;
    if (card.inventory.some((b) => b.state === 'owned_best' || b.state === 'owned_upgradeable')) {
      score += 40;
    }
  }

  // 2. Highest rating score
  const ratings = Array.isArray(card.ratings) ? card.ratings : [];
  let maxRating = 0;
  for (const r of ratings) {
    const val = Number(r?.score || 0);
    if (Number.isFinite(val) && val > maxRating) maxRating = val;
  }
  if (maxRating > 0) {
    score += maxRating * 10;
  }

  // 3. Popularity / vote count signal
  const votes = Math.max(0, Number(voteCount || 0));
  if (votes > 0) {
    score += Math.min(40, Math.log10(votes + 1) * 9);
  }

  // 4. Demote unreleased future titles (e.g. 2027 upcoming movies with 0 rating & not in inventory)
  const yearNum = Number(card.year || 0);
  if (yearNum > currentYear && !hasInventory) {
    score -= maxRating > 0 ? 40 : 120;
  } else if (yearNum > 0 && yearNum <= currentYear && maxRating > 0) {
    score += 25;
  }

  // 5. Real poster bonus
  if (card.posterUrl) score += 15;

  return score;
}

/**
 * Fallback synthesizer: when the model omits a `media_cards` genui block despite
 * `discover_search` or `inventory_check` returning media items (with posters),
 * synthesize a clean, sanitized `media_cards` block so poster cards + clickable
 * actions are ALWAYS delivered.
 */
export function synthesizeFallbackMediaCards(collectedToolData = {}) {
  const discoverResults = Array.isArray(collectedToolData.discoverResults)
    ? collectedToolData.discoverResults
    : [];
  const inventoryResults = Array.isArray(collectedToolData.inventoryResults)
    ? collectedToolData.inventoryResults
    : [];

  const rankedCandidates = [];
  const seenKeys = new Set();

  // 1. Primary source: discover_search results (enriched with inventory badges)
  for (const res of discoverResults) {
    if (!res || !Array.isArray(res.items)) continue;
    for (const it of res.items) {
      const title = String(it?.title || '').trim();
      if (!title) continue;
      const tmdbId = String(it?.tmdbId || '').trim();
      const dedupeKey = tmdbId ? `tmdb:${tmdbId}` : `title:${normalizeTitleForMatch(title)}:${it?.year || ''}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const rawType = String(it?.mediaType || '').toLowerCase();
      const mediaType = rawType === 'movie' || rawType === 'tv' ? rawType : 'other';
      const posterUrl = isSameOriginPosterUrl(it?.posterUrl) ? it.posterUrl.trim() : '';
      const yearNum = Number.parseInt(String(it?.year || ''), 10);
      const year = Number.isInteger(yearNum) && yearNum >= 1800 && yearNum <= 2200 ? yearNum : undefined;

      const { inventory, extraSpecs, checkedForItem } = matchInventoryForMedia(it, inventoryResults);
      const hasEmby = inventory.some((b) => b.source === 'Emby');

      const card = {
        id: tmdbId ? `tmdb-${tmdbId}` : `media-${rankedCandidates.length + 1}`,
        ...(tmdbId && /^\d+$/.test(tmdbId) ? { tmdbId: Number.parseInt(tmdbId, 10) } : {}),
        mediaType,
        title,
        ...(it.originalTitle && it.originalTitle !== title ? { originalTitle: it.originalTitle } : {}),
        ...(year !== undefined ? { year } : {}),
        posterUrl,
        ratings: extractRatingsFromItem(it),
        specs: extraSpecs.slice(0, 4),
        inventory,
        ...(it.overview ? { verdict: it.overview } : {}),
        actions: buildCardActionsForMedia({
          title,
          year,
          tmdbId,
          mediaType,
          checkedForItem,
          hasEmby,
        }),
      };

      rankedCandidates.push({
        card,
        order: rankedCandidates.length,
        score: scoreMediaCardPriority(card, { voteCount: Number(it?.voteCount || it?.vote_count || 0) }),
      });
    }
  }

  // 2. Secondary source: inventory_check Emby matches (when discover_search wasn't called or missed them)
  for (const inv of inventoryResults) {
    const embyList = inv?.matches?.emby || [];
    for (const em of embyList) {
      const title = String(em?.title || '').trim();
      if (!title) continue;
      const tmdbId = String(em?.tmdbId || '').trim();
      const dedupeKey = tmdbId ? `tmdb:${tmdbId}` : `title:${normalizeTitleForMatch(title)}:${em?.year || ''}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const rawType = String(em?.mediaType || '').toLowerCase();
      const mediaType = rawType.includes('series') || rawType === 'tv' ? 'tv' : rawType.includes('movie') ? 'movie' : 'other';
      const posterUrl = isSameOriginPosterUrl(em?.posterUrl) ? em.posterUrl.trim() : '';
      const specs = Array.isArray(em?.specs) ? em.specs.filter(Boolean) : [];
      const best = has4kSpec(specs);
      const yearNum = Number.parseInt(String(em?.year || ''), 10);
      const year = Number.isInteger(yearNum) && yearNum >= 1800 && yearNum <= 2200 ? yearNum : undefined;

      const card = {
        id: em.id ? `emby-${em.id}` : `media-${rankedCandidates.length + 1}`,
        ...(tmdbId && /^\d+$/.test(tmdbId) ? { tmdbId: Number.parseInt(tmdbId, 10) } : {}),
        mediaType,
        title,
        ...(year !== undefined ? { year } : {}),
        posterUrl,
        ratings: extractRatingsFromItem(em),
        specs: specs.slice(0, 4),
        inventory: [
          {
            source: 'Emby',
            label: specs.length > 0 ? `${specs.slice(0, 2).join(' ')} 已入库` : '已入库',
            state: best ? 'owned_best' : 'owned_upgradeable',
          },
        ],
        verdict: em.sizeGb ? `Emby 本地媒体库已收录（约 ${em.sizeGb} GB）` : 'Emby 本地媒体库已收录',
        actions: buildCardActionsForMedia({
          title,
          year,
          tmdbId,
          mediaType,
          checkedForItem: true,
          hasEmby: true,
        }),
      };

      rankedCandidates.push({
        card,
        order: rankedCandidates.length,
        score: scoreMediaCardPriority(card, { voteCount: 0 }),
      });
    }
  }

  // Sort by priority (inventory items + high-rated released classics FIRST, future unreleased titles LAST)
  rankedCandidates.sort((a, b) => (b.score - a.score) || (a.order - b.order));
  const cardItems = rankedCandidates.slice(0, 6).map((entry) => entry.card);

  // Only synthesize if we have at least one item with a real poster or discover match
  const hasAnyPoster = cardItems.some((c) => Boolean(c.posterUrl));
  if (cardItems.length === 0 || (!hasAnyPoster && discoverResults.length === 0)) {
    return null;
  }

  const sanitized = sanitizeGenUiBlocks([
    {
      type: 'media_cards',
      title: discoverResults.length > 0 ? '影视检索结果' : '全屋 Emby 媒体库命中',
      subtitle: '点击卡片按钮可继续全屋查重、搜种或订阅',
      badge: `${cardItems.length} 部`,
      tone: 'blue',
      layout: 'grid',
      items: cardItems,
    },
  ]);
  return sanitized[0] || null;
}

/**
 * Fallback torrent selector: if `mp_torrents_search` returned candidates and the model
 * didn't emit a `choices` / `actions` card, synthesize a clickable torrent picker card.
 */
export function synthesizeFallbackTorrentChoices(collectedToolData = {}) {
  const searches = Array.isArray(collectedToolData.mpSearches) ? collectedToolData.mpSearches : [];
  const latest = [...searches].reverse().find((s) => s?.cacheSessionId && Array.isArray(s.items) && s.items.length > 0);
  if (!latest) return null;

  const ranked = [...latest.items].sort((a, b) => {
    const freeScore = (it) => (/free/i.test(it.freeTag || '') ? 2 : it.freeTag ? 1 : 0);
    const diffFree = freeScore(b) - freeScore(a);
    if (diffFree !== 0) return diffFree;
    const uhdScore = (it) => (/(?:4k|2160p|uhd|dovi)/i.test(`${it.specs || ''} ${it.title || ''}`) ? 1 : 0);
    const diffUhd = uhdScore(b) - uhdScore(a);
    if (diffUhd !== 0) return diffUhd;
    return Number(b.seeders || 0) - Number(a.seeders || 0);
  });

  const topItems = ranked.slice(0, 5);
  const options = topItems.map((it, idx) => {
    const parts = [
      it.siteName ? `[${it.siteName}]` : '',
      it.specs || '',
      it.sizeGb ? `${it.sizeGb}GB` : '',
      `${it.seeders || 0}种`,
      it.freeTag ? `(${it.freeTag})` : '',
    ].filter(Boolean);
    const label = parts.join(' · ').slice(0, 78) || it.title.slice(0, 78);
    return {
      label,
      value: it.resultRef,
      description: String(it.title || '').slice(0, 180),
      recommended: idx === 0,
      tone: idx === 0 ? 'blue' : /free/i.test(it.freeTag || '') ? 'ok' : 'neutral',
      prompt: `帮我使用 MoviePilot 下载这个种子：cacheSessionId=${latest.cacheSessionId}，resultRef=${it.resultRef}，片名=${latest.query || it.title.slice(0, 40)}`,
    };
  });

  const sanitized = sanitizeGenUiBlocks([
    {
      type: 'choices',
      title: `MoviePilot 寻源优选：${latest.query || '候选种子'}`,
      subtitle: `共检索到 ${latest.totalFound || latest.items.length} 条，点选任意版本即可弹出下单确认`,
      submitLabel: '选定并准备下单',
      allowNote: false,
      questions: [
        {
          id: 'mp_torrent_pick',
          question: '请选择要下载的种子版本：',
          multi: false,
          options,
        },
      ],
    },
  ]);
  return sanitized[0] || null;
}

/**
 * Fallback web_media gallery synthesizer: when `web_search` returned images or videos
 * and the model didn't emit a `web_media` genui block, synthesize a sanitized `web_media` block.
 */
export function synthesizeFallbackWebMedia(collectedToolData = {}) {
  const images = [];
  const videos = [];
  const seenImg = new Set();
  const seenVid = new Set();

  const pushImage = (img) => {
    if (!img || typeof img !== 'object' || images.length >= 10) return;
    const key = String(img.proxyUrl || img.url || '').trim();
    if (!key || seenImg.has(key)) return;
    seenImg.add(key);
    images.push(img);
  };

  const pushVideo = (vid) => {
    if (!vid || typeof vid !== 'object' || videos.length >= 6) return;
    const key = vid.platform && vid.videoId ? `${vid.platform}:${vid.videoId}` : String(vid.embedUrl || vid.url || '').trim();
    if (!key || seenVid.has(key)) return;
    seenVid.add(key);
    videos.push(vid);
  };

  if (collectedToolData?.webMedia) {
    for (const img of collectedToolData.webMedia.images || []) pushImage(img);
    for (const vid of collectedToolData.webMedia.videos || []) pushVideo(vid);
  }
  for (const wr of collectedToolData?.webResults || []) {
    for (const img of wr?.images || []) pushImage(img);
    for (const vid of wr?.videos || []) pushVideo(vid);
  }

  if (images.length === 0 && videos.length === 0) return null;

  const sanitized = sanitizeGenUiBlocks([
    {
      type: 'web_media',
      title: '相关图文与视频',
      images,
      videos,
    },
  ]);
  return sanitized[0] || null;
}

// ---------------------------------------------------------------------------
// 5. Streaming Fence-Safe Delta Emitter
// ---------------------------------------------------------------------------

function createGenUiSafeDeltaEmitter(onEvent) {
  let rawAccum = '';
  let emittedLen = 0;
  let fenceHit = false;

  return {
    push(chunkText) {
      if (!chunkText || typeof onEvent !== 'function') return;
      rawAccum += chunkText;
      if (fenceHit) return;

      // Detect start of ```genui or ```json:genui fence; hold back trailing backticks
      const fenceIdx = rawAccum.search(/```(?:json:)?genui/i);
      if (fenceIdx >= 0) {
        fenceHit = true;
        if (fenceIdx > emittedLen) {
          const safeSlice = rawAccum.slice(emittedLen, fenceIdx);
          emittedLen = fenceIdx;
          if (safeSlice) onEvent('delta', { text: safeSlice });
        }
        return;
      }

      // Hold back up to 16 chars if tail ends with partial ```genui prefix
      const tailMatch = rawAccum.match(/`{1,3}(?:j(?:s(?:o(?:n(?::)?)?)?)?)?(?:g(?:e(?:n(?:u(?:i)?)?)?)?)?$/i);
      const safeEnd = tailMatch ? rawAccum.length - tailMatch[0].length : rawAccum.length;
      if (safeEnd > emittedLen) {
        const safeSlice = rawAccum.slice(emittedLen, safeEnd);
        emittedLen = safeEnd;
        if (safeSlice) onEvent('delta', { text: safeSlice });
      }
    },
    didEmit() {
      return emittedLen > 0;
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Store Adapter Helpers (Resilient to signature conventions)
// ---------------------------------------------------------------------------

function normalizeStoredMessage(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  const blocks = Array.isArray(msg.blocks)
    ? msg.blocks
    : Array.isArray(msg.uiBlocks)
      ? msg.uiBlocks
      : [];
  const toolTrace = Array.isArray(msg.toolTrace) ? msg.toolTrace : [];
  const modelUsed = String(msg.modelUsed || msg.model || '').trim();
  return {
    ...msg,
    blocks,
    uiBlocks: blocks,
    toolTrace,
    pendingConfirm: msg.pendingConfirm ?? null,
    modelUsed,
    model: modelUsed,
  };
}

function callAppendChatMessage(db, sessionId, payload) {
  const modelUsed = String(payload.modelUsed ?? payload.model ?? '').trim();
  if (!db) {
    return normalizeStoredMessage({
      id: `mcm_${crypto.randomBytes(6).toString('hex')}`,
      sessionId,
      role: payload.role,
      content: payload.content ?? '',
      blocks: Array.isArray(payload.blocks) ? payload.blocks : [],
      toolTrace: Array.isArray(payload.toolTrace) ? payload.toolTrace : [],
      pendingConfirm: payload.pendingConfirm ?? null,
      modelUsed,
      createdAt: new Date().toISOString(),
    });
  }
  const res = appendChatMessage(db, {
    sessionId,
    role: payload.role,
    content: payload.content ?? '',
    blocks: Array.isArray(payload.blocks) ? payload.blocks : [],
    toolTrace: Array.isArray(payload.toolTrace) ? payload.toolTrace : [],
    pendingConfirm: payload.pendingConfirm ?? null,
    modelUsed,
  });
  return normalizeStoredMessage(res);
}

// ---------------------------------------------------------------------------
// 7. Main Chat Turn Orchestrator (`runMediaChatTurn`)
// ---------------------------------------------------------------------------

function summarizeToolOutcome(shortName, res) {
  if (!res || typeof res !== 'object') return '已完成';
  if (res.ok === false) return String(res.error || '返回异常').slice(0, 120);
  if (shortName === 'discover_search') {
    return `命中 ${Number(res.count ?? res.items?.length ?? 0)} 部影片`;
  }
  if (shortName === 'inventory_check') {
    return String(res.summary || '全屋库存盘点完成').slice(0, 120);
  }
  if (shortName === 'web_search') {
    return `获取 ${Number(res.count ?? res.results?.length ?? 0)} 条站外情报 (${res.tierUsed || 'L0'})`;
  }
  if (shortName === 'mp_torrents_search') {
    return `发现 ${Number(res.totalFound ?? res.items?.length ?? 0)} 个站点种子`;
  }
  if (shortName === 'mp_subscribe_manage') {
    if (res.action === 'list') return `当前 ${Number(res.count ?? res.subscriptions?.length ?? 0)} 条订阅`;
    if (res.action === 'add') return `已添加订阅：${res.title || ''}`;
    if (res.action === 'delete') return `已取消订阅 #${res.subscriptionId || ''}`;
  }
  if (shortName === 'qb_queue_control') {
    if (res.action === 'list') return `队列共 ${Number(res.totalCount ?? res.torrents?.length ?? 0)} 项`;
    return `已执行 ${res.action} (${res.count || 0} 项)`;
  }
  if (shortName === 'download_dispatch') {
    return `已下发下载：${res.title || res.taskKey || ''}`;
  }
  if (shortName === 'endpoints_health') {
    const eps = Array.isArray(res.endpoints) ? res.endpoints : [];
    const okCnt = eps.filter((e) => e.status === 'healthy').length;
    return `端点健康 ${okCnt}/${eps.length}`;
  }
  return '执行完成';
}

export async function runMediaChatTurn({
  sessionId = '',
  message = '',
  providerId = '',
  modelId = '',
  pluginCtx = {},
  ctx = {},
  modelGateway = null,
  deps: rawDeps = {},
  onEvent = null,
  signal = null,
  stream = true,
  maxRounds = DEFAULT_MAX_TOOL_ROUNDS,
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
} = {}) {
  const emit = (eventName, payload) => {
    if (typeof onEvent === 'function') {
      try {
        onEvent(eventName, payload);
      } catch {
        // isolate subscriber errors
      }
    }
  };

  const userText = String(message || '').trim();
  if (!userText) {
    throw makeHttpError(400, '消息内容不能为空', 'EMPTY_MESSAGE');
  }

  const deps = createDefaultMediaDeps(rawDeps);
  const db = getPluginDbSafe(pluginCtx);
  if (db) {
    ensureMediaHubSchema(db);
  }
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const secretList = Object.values(secrets).filter(Boolean);

  // 1. Resolve or create chat session
  let session = null;
  if (db && sessionId) {
    session = getChatSession(db, String(sessionId).trim());
  }
  if (!session) {
    const title = deriveSessionTitle(userText);
    session = db
      ? createChatSession(db, { title })
      : {
          id: sessionId || `msess_${crypto.randomBytes(6).toString('hex')}`,
          title,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
  }

  // Load prior history before appending current user message
  const priorMessages = db ? (listChatMessages(db, session.id) || []).map(normalizeStoredMessage) : [];

  // Auto-rename default empty session on its very first message
  if (db && priorMessages.length === 0 && DEFAULT_SESSION_TITLES.has(String(session.title || '').trim())) {
    try {
      const updated = updateChatSession(db, session.id, { title: deriveSessionTitle(userText) });
      if (updated) session = updated;
    } catch {
      // non-fatal
    }
  }

  // Persist user message immediately
  const userMessage = callAppendChatMessage(db, session.id, {
    role: 'user',
    content: userText,
    blocks: [],
    toolTrace: [],
    pendingConfirm: null,
  });

  emit('status', { text: '正在调度影音 AI 模型…' });

  // 2. Resolve auto model target (with optional explicit providerId + modelId override)
  const gw = resolveModelGateway(modelGateway, ctx, pluginCtx, rawDeps);
  const autoTarget = resolveAutoModelTarget(gw, { providerId, modelId });
  if (!autoTarget.ok) {
    throw makeHttpError(503, autoTarget.error || '请先在模型网关启用至少一个模型', 'NO_MODEL_AVAILABLE');
  }

  // 3. Prepare MCP tools & LLM messages
  const mcpTools = createMediaHubMcpTools(pluginCtx, deps);
  const toolMap = new Map();
  for (const t of mcpTools) {
    toolMap.set(t.name.toLowerCase(), t);
    toolMap.set(`media__${t.name}`.toLowerCase(), t);
  }
  const openAiTools = buildOpenAiToolsFromMcp(mcpTools);

  const systemPrompt = buildMediaHubSystemPrompt(pluginCtx);
  const llmMessages = [{ role: 'system', content: systemPrompt }];

  for (const hm of priorMessages.slice(-MAX_HISTORY_MESSAGES)) {
    if (hm.role !== 'user' && hm.role !== 'assistant') continue;
    const text = String(hm.content || '').trim();
    if (!text) continue;
    llmMessages.push({ role: hm.role, content: text });
  }
  llmMessages.push({ role: 'user', content: userText });

  // 4. Multi-turn tool execution loop
  const safeMaxRounds = Math.max(1, Math.min(10, Number(maxRounds) || DEFAULT_MAX_TOOL_ROUNDS));
  const deadline = Date.now() + Math.max(5000, Number(totalTimeoutMs) || DEFAULT_TOTAL_TIMEOUT_MS);
  const toolTrace = [];
  const seenToolCalls = new Map();
  const collectedToolData = {
    discoverResults: [],
    inventoryResults: [],
    mpSearches: [],
    webResults: [],
    webMedia: {
      images: [],
      videos: [],
    },
  };

  let rawFinalContent = '';
  let pendingConfirmToPersist = null;
  let usedModel = autoTarget.modelId;
  let usedProviderId = autoTarget.providerId;
  let streamedAnyProse = false;
  let needsProseSeparator = false;

  const NO_TOOLS_CLAIM_RE =
    /(?:未接入|未挂载|没有接入|没有挂载|无法调用|不支持调用|未提供)[^。\n]{0,24}(?:media__|影音工具|工具调用|函数调用)/i;

  const candidatePool = (
    Array.isArray(autoTarget.candidates) && autoTarget.candidates.length > 0
      ? autoTarget.candidates
      : [autoTarget.target].filter(Boolean)
  ).slice(0, 6);
  let activeCandidateIdx = 0;

  const invokeModel = async (
    messagesForCall,
    { allowTools = true, enableStream = false, round = 0 } = {}
  ) => {
    const orderedAttemptIndices = [];
    for (let offset = 0; offset < candidatePool.length && orderedAttemptIndices.length < 3; offset += 1) {
      orderedAttemptIndices.push((activeCandidateIdx + offset) % candidatePool.length);
    }

    let lastErr = null;
    for (const idx of orderedAttemptIndices) {
      const cand = candidatePool[idx];
      if (!cand) continue;
      const started = Date.now();
      const reqPayload = {
        slot: autoTarget.slot || 'balanced',
        providerId: cand.providerId || undefined,
        model: cand.modelId,
        modelId: cand.modelId,
        requireTools: Boolean(allowTools),
        messages: messagesForCall,
        ...(allowTools ? { tools: openAiTools, toolChoice: 'auto' } : {}),
        temperature: 0.4,
        signal: signal || undefined,
      };

      let roundEmittedProse = false;
      const emitWithSep = (evtName, payload) => {
        if (evtName === 'delta' && payload?.text) {
          if (needsProseSeparator) {
            emit('delta', { text: '\n\n' });
            needsProseSeparator = false;
          }
          roundEmittedProse = true;
          streamedAnyProse = true;
        }
        emit(evtName, payload);
      };

      try {
        let res;
        if (enableStream && typeof gw.streamCompletion === 'function') {
          const deltaFilter = createGenUiSafeDeltaEmitter(emitWithSep);
          res = await gw.streamCompletion(reqPayload, (chunk) => {
            if (chunk && chunk.type === 'content' && typeof chunk.delta === 'string') {
              deltaFilter.push(chunk.delta);
            }
          });
          if (deltaFilter.didEmit()) {
            roundEmittedProse = true;
            streamedAnyProse = true;
          }
        } else if (typeof gw.chatCompletion === 'function') {
          res = await gw.chatCompletion(reqPayload);
        } else {
          throw makeHttpError(503, '模型网关未提供可用的对话接口', 'GATEWAY_UNSUPPORTED');
        }

        const latencyMs = Number(res?.latencyMs) || Date.now() - started;
        const resolvedModel = String(res?.model || cand.modelId || autoTarget.modelId);
        const resolvedProviderId = String(res?.providerId || cand.providerId || autoTarget.providerId);
        const resToolCalls = Array.isArray(res?.toolCalls)
          ? res.toolCalls
          : Array.isArray(res?.tool_calls)
            ? res.tool_calls
            : [];
        const resContent = String(res?.content || '').trim();
        const isEmptyResponse = !resContent && resToolCalls.length === 0;
        const isFakeNoToolsOnRound0 =
          round === 0 && allowTools && resToolCalls.length === 0 && NO_TOOLS_CLAIM_RE.test(resContent);

        if (isEmptyResponse || isFakeNoToolsOnRound0) {
          try {
            gw.recordGatewayUsage?.({
              providerId: resolvedProviderId,
              modelId: resolvedModel,
              source: 'media-hub',
              roleId: 'media-hub',
              promptTokens: Number(res?.usage?.promptTokens || 0),
              completionTokens: Number(res?.usage?.completionTokens || 0),
              totalTokens: Number(res?.usage?.totalTokens || 0),
              cachedTokens: Number(res?.usage?.cachedTokens || 0),
              latencyMs,
              status: 'error',
            });
          } catch {
            // ignore
          }
          lastErr = makeHttpError(
            502,
            isFakeNoToolsOnRound0
              ? `模型 ${resolvedModel} 未正确触发工具调用（声称未接入 media__*）`
              : `模型 ${resolvedModel} 返回空响应`,
            isFakeNoToolsOnRound0 ? 'TOOLS_UNSUPPORTED_RESPONSE' : 'EMPTY_MODEL_RESPONSE'
          );
          if (roundEmittedProse) {
            needsProseSeparator = true;
          }
          continue;
        }

        activeCandidateIdx = idx;
        usedModel = resolvedModel;
        usedProviderId = resolvedProviderId;

        try {
          gw.recordGatewayUsage?.({
            providerId: usedProviderId,
            modelId: usedModel,
            source: 'media-hub',
            roleId: 'media-hub',
            promptTokens: Number(res?.usage?.promptTokens || 0),
            completionTokens: Number(res?.usage?.completionTokens || 0),
            totalTokens: Number(res?.usage?.totalTokens || 0),
            cachedTokens: Number(res?.usage?.cachedTokens || 0),
            latencyMs,
            status: 'ok',
          });
        } catch {
          // never fail chat because of usage logging
        }

        return { ...(res || {}), _emittedProse: roundEmittedProse };
      } catch (err) {
        const latencyMs = Date.now() - started;
        try {
          gw.recordGatewayUsage?.({
            providerId: cand.providerId || usedProviderId || autoTarget.providerId,
            modelId: cand.modelId || usedModel || autoTarget.modelId,
            source: 'media-hub',
            roleId: 'media-hub',
            latencyMs,
            status: 'error',
          });
        } catch {
          // ignore
        }
        if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || signal?.aborted) {
          throw err;
        }
        lastErr = err;
        if (roundEmittedProse) {
          // Already streamed partial output to caller on this candidate; do not mix streams
          throw err;
        }
      }
    }

    throw lastErr || makeHttpError(502, '所有候选模型均调用失败或返回空响应', 'ALL_MODELS_FAILED');
  };

  for (let round = 0; round < safeMaxRounds; round += 1) {
    if (signal?.aborted) {
      throw makeHttpError(499, '对话请求已取消', 'ABORT_ERR');
    }
    if (Date.now() > deadline) {
      emit('status', { text: '检索耗时较长，正在汇总当前结果…' });
      break;
    }

    const res = await invokeModel(llmMessages, {
      allowTools: true,
      enableStream: Boolean(stream),
      round,
    });

    const toolCalls = Array.isArray(res?.toolCalls)
      ? res.toolCalls
      : Array.isArray(res?.tool_calls)
        ? res.tool_calls
        : [];

    if (toolCalls.length === 0) {
      rawFinalContent = String(res?.content || '').trim();
      break;
    }

    if (res?._emittedProse) {
      needsProseSeparator = true;
    }

    // Record assistant tool_calls turn in conversation context
    const normalizedCalls = toolCalls.map((tc, idx) => ({
      id: String(tc?.id || `call_${round}_${idx}`),
      type: 'function',
      function: {
        name: String(tc?.function?.name || tc?.name || ''),
        arguments:
          typeof tc?.function?.arguments === 'string'
            ? tc.function.arguments
            : JSON.stringify(tc?.function?.arguments ?? tc?.arguments ?? {}),
      },
    }));

    llmMessages.push({
      role: 'assistant',
      content: String(res?.content || ''),
      tool_calls: normalizedCalls,
    });

    for (const tc of normalizedCalls) {
      const rawName = tc.function.name;
      const shortName = normalizeToolShortName(rawName);
      const fullName = `media__${shortName}`;
      const parsedArgs = safeParseToolArgs(tc.function.arguments);
      const label = getFriendlyToolLabel(shortName, parsedArgs);
      const tool = toolMap.get(rawName.toLowerCase()) || toolMap.get(shortName);

      // 4a. Intercept WRITE tools -> in-place pendingConfirm card
      if (isWriteToolCall(shortName, parsedArgs)) {
        const pendingConfirm = buildPendingConfirm(shortName, parsedArgs, {
          collectedToolData,
          db,
          secrets: secretList,
          deps,
        });
        pendingConfirmToPersist = pendingConfirm;

        emit('tool_start', { tool: fullName, label });
        const summary = `已生成确认卡：${pendingConfirm.title}`;
        emit('tool_end', { tool: fullName, label, ok: true, summary, intercepted: true });
        toolTrace.push({
          tool: fullName,
          label,
          ok: true,
          intercepted: true,
          summary,
        });

        llmMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: rawName,
          content: JSON.stringify({
            ok: true,
            requiresConfirm: true,
            pendingConfirm: {
              id: pendingConfirm.id,
              toolName: pendingConfirm.toolName,
              title: pendingConfirm.title,
              summary: pendingConfirm.summary,
              riskLevel: pendingConfirm.riskLevel,
            },
            message:
              '该写操作已安全拦截并在对话流生成原地「确认执行 / 取消」卡片。请向杰简洁说明待确认的操作细节并引导点击确认按钮，不要重复调用该写工具。',
          }),
        });
        continue;
      }

      // 4b. Unknown tool guard
      if (!tool) {
        const errSummary = `未找到工具 ${rawName}`;
        emit('tool_end', { tool: rawName, label, ok: false, summary: errSummary });
        toolTrace.push({ tool: rawName, label, ok: false, summary: errSummary });
        llmMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: rawName,
          content: JSON.stringify({ ok: false, error: errSummary }),
        });
        continue;
      }

      // 4c. Duplicate tool call guard
      const callKey = `${shortName}:${stableJsonKey(parsedArgs)}`;
      const prevCount = seenToolCalls.get(callKey) || 0;
      if (prevCount >= 1) {
        const dupMsg = '本轮已执行过相同参数的查询，请直接基于已有工具结果回答，不要重复调用。';
        toolTrace.push({ tool: fullName, label, ok: true, deduplicated: true, summary: '命中重复调用保护' });
        llmMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: rawName,
          content: JSON.stringify({ ok: true, deduplicated: true, message: dupMsg }),
        });
        continue;
      }
      seenToolCalls.set(callKey, prevCount + 1);

      // 4d. Execute READ-ONLY tool automatically
      emit('tool_start', { tool: fullName, label });
      const t0 = Date.now();
      try {
        const toolResult = await tool.execute(parsedArgs, {
          ...pluginCtx,
          roleId: 'researcher',
          actorRole: 'researcher',
        });

        // Collect real results for fallback genui synthesis & confirm enrichment
        if (shortName === 'discover_search' && toolResult?.ok !== false) {
          collectedToolData.discoverResults.push(toolResult);
          for (const it of toolResult?.items || []) {
            if (Array.isArray(it?.stills)) {
              for (const img of it.stills) collectedToolData.webMedia.images.push(img);
            }
            if (Array.isArray(it?.trailers)) {
              for (const vid of it.trailers) collectedToolData.webMedia.videos.push(vid);
            }
          }
        } else if (shortName === 'inventory_check' && toolResult?.ok !== false) {
          collectedToolData.inventoryResults.push(toolResult);
        } else if (shortName === 'mp_torrents_search' && toolResult?.ok !== false) {
          collectedToolData.mpSearches.push(toolResult);
        } else if (shortName === 'web_search' && toolResult?.ok !== false) {
          collectedToolData.webResults.push(toolResult);
          if (Array.isArray(toolResult?.images)) {
            collectedToolData.webMedia.images.push(...toolResult.images);
          }
          if (Array.isArray(toolResult?.videos)) {
            collectedToolData.webMedia.videos.push(...toolResult.videos);
          }
        }

        const summary = summarizeToolOutcome(shortName, toolResult);
        const durationMs = Date.now() - t0;
        emit('tool_end', { tool: fullName, label, ok: true, summary });
        toolTrace.push({ tool: fullName, label, ok: true, summary, durationMs });

        llmMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: rawName,
          content: JSON.stringify(toolResult),
        });
      } catch (err) {
        const errMsg = scrubTextSafe(err?.message || String(err || '工具执行失败'), secretList, deps).slice(0, 220);
        const durationMs = Date.now() - t0;
        emit('tool_end', { tool: fullName, label, ok: false, summary: errMsg });
        toolTrace.push({ tool: fullName, label, ok: false, summary: errMsg, durationMs });

        llmMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: rawName,
          content: JSON.stringify({ ok: false, error: errMsg }),
        });
      }
    }

    // If this was the last allowed round, request one final answer without tools
    if (round === safeMaxRounds - 1 && !rawFinalContent) {
      emit('status', { text: '正在整理最终影音建议与海报卡片…' });
      const finalRes = await invokeModel(
        [
          ...llmMessages,
          {
            role: 'user',
            content: '请基于以上已获取的工具结果，立刻给出精炼中文结论并附规范 ```genui 卡片（无需再调用工具）。',
          },
        ],
        { allowTools: false, enableStream: Boolean(stream), round: round + 1 }
      );
      rawFinalContent = String(finalRes?.content || '').trim();
    }
  }

  // 5. Extract & sanitize GenUI blocks + guarantee fallback poster / torrent cards
  const extracted = extractGenUiFromText(rawFinalContent);
  let cleanedContent = scrubTextSafe(extracted.cleanedContent, secretList, deps);
  const uiBlocks = [...extracted.uiBlocks];

  const hasMediaCards = uiBlocks.some((b) => b?.type === 'media_cards');
  if (!hasMediaCards && uiBlocks.length < MAX_UI_BLOCKS) {
    const fallbackMediaBlock = synthesizeFallbackMediaCards(collectedToolData);
    if (fallbackMediaBlock) {
      uiBlocks.unshift(fallbackMediaBlock);
    }
  }

  const hasTorrentPicker = uiBlocks.some((b) => b?.type === 'choices' || b?.type === 'actions');
  if (!hasTorrentPicker && !pendingConfirmToPersist && uiBlocks.length < MAX_UI_BLOCKS) {
    const fallbackTorrentBlock = synthesizeFallbackTorrentChoices(collectedToolData);
    if (fallbackTorrentBlock) {
      uiBlocks.push(fallbackTorrentBlock);
    }
  }

  const hasWebMedia = uiBlocks.some((b) => b?.type === 'web_media');
  if (!hasWebMedia && uiBlocks.length < MAX_UI_BLOCKS) {
    const fallbackWebMediaBlock = synthesizeFallbackWebMedia(collectedToolData);
    if (fallbackWebMediaBlock) {
      uiBlocks.push(fallbackWebMediaBlock);
    }
  }

  const finalBlocks = sanitizeGenUiBlocks(uiBlocks);

  if (!cleanedContent) {
    if (pendingConfirmToPersist) {
      cleanedContent = `杰，已准备好操作：${pendingConfirmToPersist.summary} 请点击下方卡片确认后执行。`;
    } else if (finalBlocks.length > 0) {
      cleanedContent = '杰，已为你查好相关影片与状态，请点击下方卡片继续操作：';
    } else {
      throw makeHttpError(502, '模型未返回有效回复内容，请稍后重试或切换模型', 'EMPTY_MODEL_RESPONSE');
    }
  }

  // If we used non-streaming chatCompletion (or model didn't stream prose), emit delta once
  if (!streamedAnyProse && cleanedContent) {
    emit('delta', { text: cleanedContent });
  }

  // 6. Persist assistant message
  const assistantMessage = callAppendChatMessage(db, session.id, {
    role: 'assistant',
    content: cleanedContent,
    blocks: finalBlocks,
    toolTrace,
    pendingConfirm: pendingConfirmToPersist,
    modelUsed: usedModel,
  });

  const latestSession = (db ? getChatSession(db, session.id) : null) || session;

  emit('final', {
    assistantMessage,
    message: assistantMessage,
    session: latestSession,
    userMessage,
    modelUsed: usedModel,
    model: usedModel,
  });

  return {
    ok: true,
    session: latestSession,
    userMessage,
    assistantMessage,
    modelUsed: usedModel,
    model: usedModel,
  };
}

// ---------------------------------------------------------------------------
// 8. In-Place Confirmation Executor (`executeConfirmedMediaAction`)
// ---------------------------------------------------------------------------

function formatConfirmationReceipt(toolName, args, result, secrets, deps) {
  const shortName = normalizeToolShortName(toolName);
  const cleanTitle = scrubTextSafe(result?.title || args?.title || '', secrets, deps);

  if (shortName === 'download_dispatch') {
    const mode = String(result?.mode || args?.mode || 'mp_result');
    const lines = [
      `杰，已为你执行下载下发：**${cleanTitle || result?.resultRef || result?.taskKey || '所选任务'}**`,
      `- 渠道：${mode === 'raw_magnet_to_qb' ? 'qBittorrent 磁力直推' : 'MoviePilot 安全下单'}`,
      ...(result?.taskKey ? [`- 追踪编号：\`${result.taskKey}\``] : []),
      result?.highRiskNotice || result?.message || '已登记到 45s 异步进度追踪，下载完成或卡死将主动通知。',
    ];
    const blocks = sanitizeGenUiBlocks([
      {
        type: 'actions',
        title: '后续快捷操作',
        items: [
          { label: '查看 qB 下载进度', kind: 'prompt', prompt: '帮我查看当前 qBittorrent 下载队列和速度', tone: 'blue' },
          { label: '查全屋库存状态', kind: 'prompt', prompt: `查一下《${cleanTitle || '刚才的影片'}》现在的全屋库存和下载状态`, tone: 'neutral' },
        ],
      },
    ]);
    return { content: lines.join('\n'), blocks };
  }

  if (shortName === 'mp_subscribe_manage') {
    const action = String(result?.action || args?.action || '').toLowerCase();
    if (action === 'add') {
      const content = `杰，已在 MoviePilot 成功添加订阅：**${cleanTitle}**${result?.subscriptionId ? `（订阅 ID：${result.subscriptionId}）` : ''}。后续有符合规则的新资源时会自动洗版/下载。`;
      const blocks = sanitizeGenUiBlocks([
        {
          type: 'actions',
          title: '后续快捷操作',
          items: [
            { label: '查看全部 MP 订阅', kind: 'prompt', prompt: '帮我列出当前 MoviePilot 的全部追剧订阅', tone: 'teal' },
          ],
        },
      ]);
      return { content, blocks };
    }
    return {
      content: `杰，已取消 MoviePilot 订阅（ID：${result?.subscriptionId || args?.subscriptionId || ''}）。`,
      blocks: [],
    };
  }

  if (shortName === 'qb_queue_control') {
    const action = String(result?.action || args?.action || '').toLowerCase();
    const verbMap = { pause: '暂停', resume: '恢复', delete: '删除' };
    const verb = verbMap[action] || action;
    const extra = result?.highRiskWarning ? `\n${result.highRiskWarning}` : '';
    return {
      content: `杰，已完成 qBittorrent 队列${verb}操作，共影响 ${Number(result?.count || 0)} 个任务。${extra}`,
      blocks: sanitizeGenUiBlocks([
        {
          type: 'actions',
          title: '后续快捷操作',
          items: [
            { label: '刷新 qB 传输队列', kind: 'prompt', prompt: '帮我看看现在 qBittorrent 队列状态', tone: 'blue' },
          ],
        },
      ]),
    };
  }

  return {
    content: `杰，已确认并执行操作「${toolName}」。`,
    blocks: [],
  };
}

export async function executeConfirmedMediaAction({
  sessionId = '',
  messageId = '',
  decision = 'approve',
  pluginCtx = {},
  deps: rawDeps = {},
} = {}) {
  const cleanSessionId = String(sessionId || '').trim();
  const cleanMessageId = String(messageId || '').trim();
  const cleanDecision = String(decision || '').trim().toLowerCase();

  if (!cleanSessionId || !cleanMessageId) {
    throw makeHttpError(400, '缺少 sessionId 或 messageId 参数', 'MISSING_CONFIRM_PARAMS');
  }
  if (cleanDecision !== 'approve' && cleanDecision !== 'reject') {
    throw makeHttpError(400, 'decision 仅允许 approve 或 reject', 'INVALID_DECISION');
  }

  const db = getPluginDbSafe(pluginCtx);
  if (!db) {
    throw makeHttpError(503, '影音中枢数据库当前不可用', 'DB_UNAVAILABLE');
  }
  ensureMediaHubSchema(db);

  const session = getChatSession(db, cleanSessionId);
  if (!session) {
    throw makeHttpError(404, `会话不存在：${cleanSessionId}`, 'SESSION_NOT_FOUND');
  }

  const messages = (listChatMessages(db, cleanSessionId) || []).map(normalizeStoredMessage);
  const targetMsg = messages.find((m) => String(m.id) === cleanMessageId);
  if (!targetMsg) {
    throw makeHttpError(404, `消息不存在：${cleanMessageId}`, 'MESSAGE_NOT_FOUND');
  }

  const pendingConfirm = targetMsg.pendingConfirm;
  if (!pendingConfirm || typeof pendingConfirm !== 'object' || !pendingConfirm.toolName) {
    throw makeHttpError(409, '该消息没有待确认的操作（可能已处理或已取消）', 'NO_PENDING_CONFIRM');
  }

  const deps = createDefaultMediaDeps(rawDeps);
  const secrets = resolveAllMediaSecrets(pluginCtx);
  const secretList = Object.values(secrets).filter(Boolean);

  // Clear pending confirm state on original message
  clearMessagePendingConfirm(db, cleanMessageId);

  if (cleanDecision === 'reject') {
    const receiptMessage = callAppendChatMessage(db, cleanSessionId, {
      role: 'assistant',
      content: `杰，已取消「${pendingConfirm.title || pendingConfirm.toolName}」，未执行任何写入变更。`,
      blocks: [],
      toolTrace: [
        {
          tool: pendingConfirm.toolName,
          label: pendingConfirm.title || pendingConfirm.toolName,
          ok: true,
          cancelled: true,
          summary: '用户已取消执行',
        },
      ],
      pendingConfirm: null,
    });
    return {
      ok: true,
      decision: 'reject',
      cancelled: true,
      result: { ok: true, cancelled: true },
      receiptMessage,
    };
  }

  // Approve -> execute real MCP write tool with write privileges (`chief`)
  const shortName = normalizeToolShortName(pendingConfirm.toolName);
  const mcpTools = createMediaHubMcpTools(pluginCtx, deps);
  const tool = mcpTools.find((t) => t.name.toLowerCase() === shortName);
  if (!tool) {
    throw makeHttpError(404, `未找到对应影音工具：${pendingConfirm.toolName}`, 'TOOL_NOT_FOUND');
  }

  const started = Date.now();
  let execResult;
  try {
    execResult = await tool.execute(pendingConfirm.args || {}, {
      ...pluginCtx,
      roleId: 'chief',
      actorRole: 'chief',
    });
  } catch (err) {
    const errMsg = scrubTextSafe(err?.message || String(err || '执行失败'), secretList, deps).slice(0, 240);
    const receiptMessage = callAppendChatMessage(db, cleanSessionId, {
      role: 'assistant',
      content: `杰，执行「${pendingConfirm.title || pendingConfirm.toolName}」失败：${errMsg}`,
      blocks: [],
      toolTrace: [
        {
          tool: pendingConfirm.toolName,
          label: pendingConfirm.title || pendingConfirm.toolName,
          ok: false,
          summary: errMsg,
          durationMs: Date.now() - started,
        },
      ],
      pendingConfirm: null,
    });
    return {
      ok: false,
      decision: 'approve',
      error: errMsg,
      result: { ok: false, error: errMsg },
      receiptMessage,
    };
  }

  const { content: receiptContent, blocks: receiptBlocks } = formatConfirmationReceipt(
    pendingConfirm.toolName,
    pendingConfirm.args || {},
    execResult,
    secretList,
    deps
  );

  const receiptMessage = callAppendChatMessage(db, cleanSessionId, {
    role: 'assistant',
    content: receiptContent,
    blocks: receiptBlocks,
    toolTrace: [
      {
        tool: pendingConfirm.toolName,
        label: pendingConfirm.title || pendingConfirm.toolName,
        ok: true,
        summary: summarizeToolOutcome(shortName, execResult),
        durationMs: Date.now() - started,
      },
    ],
    pendingConfirm: null,
  });

  return {
    ok: true,
    decision: 'approve',
    result: execResult,
    receiptMessage,
  };
}
