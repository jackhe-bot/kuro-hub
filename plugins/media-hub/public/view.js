/**
 * Kuro Hub Plugin — Media Hub (影音中枢)
 * Custom Media AI Chatroom · Apple Liquid Glass Minimalist Aesthetic
 *
 * Pure conversational media experience:
 *   - Auto model routing (no role picker, no model selector)
 *   - SSE streaming with live tool-trace telemetry
 *   - Native Gen-UI rich media poster cards, inventory badges, choices & actions
 *   - Inline high-risk / write-operation confirmation cards
 *   - Slide-over drawers for qBittorrent/MP Queue & Service/Vault Configuration
 *
 * Strict CSP Compliance: zero inline event handlers, capture-phase image fallback,
 * strict esc()/safeUrl(), write-only Vault secrets, clean lifecycle teardown.
 */

import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import {
  esc,
  safeUrl,
  fmtRelative,
  fmtLatency,
  toast,
  openDrawer,
  closeDrawer,
  openModal,
  closeModal,
  confirmAction,
  copyText,
} from '/js/components.js';
import {
  renderGenUiBlocksHtml,
  bindGenUiInteractions,
  hasInteractiveGenUiBlocks,
} from '/js/gen-ui.js';

const API_BASE = '/api/media-hub';
const QUEUE_POLL_MS = 15_000;
const OVERVIEW_POLL_MS = 45_000;

const STARTER_CHIPS = [
  {
    title: '相似高分科幻片',
    prompt: '帮我找几部类似《星际穿越》的高分科幻片，看看家里哪里有',
    tag: '发现 + 查重',
  },
  {
    title: '全屋片源盘点',
    prompt: '查一下《沙丘 2》家里各个地方都有什么版本',
    tag: '4 端库存',
  },
  {
    title: '下载与追剧进度',
    prompt: '看看现在的 qB 下载队列和 MP 追剧订阅',
    tag: '实时状态',
  },
  {
    title: '近期 4K 蓝光精选',
    prompt: '最近口碑最好的 4K 蓝光电影有哪些？帮我排下雷',
    tag: '口碑排雷',
  },
];

const ENDPOINT_DEFAULTS = [
  { id: 'mp', name: 'MoviePilot', iconSlug: 'moviepilot', defaultProto: 'MoviePilot API' },
  { id: 'qb', name: 'qBittorrent', iconSlug: 'qbittorrent', defaultProto: 'WebUI API v2' },
  { id: 'emby', name: 'Emby', iconSlug: 'emby', defaultProto: 'Emby REST' },
  { id: 'openlist', name: 'OpenList', iconSlug: 'openlist', defaultProto: 'OpenList / AList' },
  { id: 'tmdb', name: 'TMDB', iconSlug: '', defaultProto: 'TMDB v3' },
  { id: 'websearch', name: '站外 WebSearch', iconSlug: '', defaultProto: 'L0–L2 分级检索' },
];

const VAULT_KEY_DEFS = [
  { key: 'tmdb_api', label: 'TMDB API 密钥', hint: '片单海报、年份与元数据消歧（支持 API Key 或 Read Access Token）' },
  { key: 'media_mp_token', label: 'MoviePilot Token', hint: '自动化追剧、订阅管理与 PT 资源寻源令牌' },
  { key: 'media_qb_password', label: 'qBittorrent 密码', hint: '与 qB 用户名配对，用于实时传输速率与队列控制' },
  { key: 'media_emby_api_key', label: 'Emby API Key', hint: '全屋 Emby 媒体库查重与入库盘点' },
  { key: 'media_openlist_token', label: 'OpenList 令牌', hint: '云盘 / 挂载目录片源盘点与路径核验' },
  { key: 'media_websearch_api_key', label: '站外 WebSearch Key', hint: '选用 Tavily / Brave / 自定义搜索引擎时填写' },
];

const WEBSEARCH_PROVIDERS = [
  { value: 'auto', label: '自动分级（auto · 推荐）' },
  { value: 'l0_only', label: '仅内置免费源（l0_only）' },
  { value: 'searxng', label: '自建 SearXNG（searxng）' },
  { value: 'tavily', label: 'Tavily API（tavily）' },
  { value: 'brave', label: 'Brave Search API（brave）' },
  { value: 'custom', label: '自定义检索接口（custom）' },
];

const DEFAULT_CONFIG = {
  mpUrl: '',
  qbUrl: '',
  qbUsername: '',
  embyUrl: '',
  openlistUrl: '',
  webSearchProvider: 'auto',
  searxngUrl: '',
  webSearchCustomUrl: '',
};

/* ============================================================================
 * Monochrome 1.9px Linear SVG Icons
 * ============================================================================ */
function svgFilm(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2.5"/><path d="M7 4v16"/><path d="M17 4v16"/><path d="M2 8.5h5"/><path d="M2 15.5h5"/><path d="M17 8.5h5"/><path d="M17 15.5h5"/></svg>`;
}

function svgPlus(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
}

function svgChevronDown(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
}

function svgDownload(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
}

function svgSend(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>`;
}

function svgStop(size = 12) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`;
}

function svgCheck(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
}

function svgX(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
}

function svgShieldAlert(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
}

function svgHistory(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/><polyline points="12 7 12 12 15 14"/></svg>`;
}

function svgTrash(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
}

function svgCopy(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
}

function svgRefresh(size = 14, spinning = false) {
  return `<svg class="${spinning ? 'mh-spin' : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`;
}

function svgPause(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
}

function svgPlay(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
}

function svgGauge(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 14l4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>`;
}

function svgExternal(size = 12) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
}

function svgKey(size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M10.85 12.15L19 4"/><path d="M18 5l2 2"/><path d="M15 8l2 2"/></svg>`;
}

function svgServer(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><line x1="7" y1="7" x2="7.01" y2="7"/><line x1="7" y1="17" x2="7.01" y2="17"/></svg>`;
}

function svgGlobe(size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg>`;
}

function svgArrowDown(size = 14) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>`;
}

/* ============================================================================
 * Pure Formatters & Normalization Helpers
 * ============================================================================ */
function isAbortError(err) {
  return Boolean(err && (err.isAbort || err.name === 'AbortError'));
}

function isVaultBound(bindingVal) {
  if (!bindingVal) return false;
  if (typeof bindingVal === 'boolean') return bindingVal;
  if (typeof bindingVal === 'object') {
    return Boolean(bindingVal.bound ?? bindingVal.exists ?? bindingVal.configured ?? bindingVal.ok);
  }
  return Boolean(bindingVal);
}

function fmtSpeed(mbps) {
  const n = Number(mbps);
  if (!Number.isFinite(n) || n <= 0) return '0.0 MB/s';
  if (n < 0.1) return `${(n * 1024).toFixed(0)} KB/s`;
  if (n >= 100) return `${n.toFixed(0)} MB/s`;
  return `${n.toFixed(1)} MB/s`;
}

function fmtSpeedCompact(mbps) {
  const n = Number(mbps);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 0.1) return `${(n * 1024).toFixed(0)}K/s`;
  if (n >= 100) return `${n.toFixed(0)}M/s`;
  return `${n.toFixed(1)}M/s`;
}

function fmtGb(gb) {
  const n = Number(gb);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n >= 1024) return `${(n / 1024).toFixed(2)} TB`;
  if (n >= 100) return `${n.toFixed(0)} GB`;
  return `${n.toFixed(1)} GB`;
}

function fmtEta(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0 || n >= 8_640_000) return '∞';
  if (n < 60) return `${Math.round(n)}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m ${Math.round(n % 60)}s`;
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  return `${h}h ${m}m`;
}

function shortModelName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const parts = s.split('/');
  const tail = parts[parts.length - 1] || s;
  return tail.length > 26 ? `${tail.slice(0, 24)}…` : tail;
}

function normalizeEndpointStatus(ep) {
  const raw = String(ep?.status || '').trim().toLowerCase();
  if (!ep?.configured && (raw === '' || raw === 'unconfigured' || raw === 'idle')) {
    return { key: 'unconfigured', label: '未配置', dotCls: '', badgeCls: 'badge-neutral' };
  }
  if (raw === 'online' || raw === 'ok' || raw === 'healthy' || raw === 'connected') {
    return { key: 'online', label: '在线', dotCls: 'is-online', badgeCls: 'badge-ok' };
  }
  if (raw === 'degraded' || raw === 'warn' || raw === 'partial') {
    return { key: 'degraded', label: '降级', dotCls: 'is-degraded', badgeCls: 'badge-warn' };
  }
  if (raw === 'offline' || raw === 'error' || raw === 'failed' || raw === 'unreachable') {
    return { key: 'offline', label: '异常', dotCls: 'is-offline', badgeCls: 'badge-danger' };
  }
  return ep?.configured
    ? { key: 'unknown', label: '待检测', dotCls: '', badgeCls: 'badge-neutral' }
    : { key: 'unconfigured', label: '未配置', dotCls: '', badgeCls: 'badge-neutral' };
}

function classifyTorrentState(rawState) {
  const s = String(rawState || '').trim().toLowerCase();
  if (s.includes('error') || s.includes('missing') || s.includes('fail')) {
    return { kind: 'error', label: '异常', badgeCls: 'badge-danger', isPaused: false };
  }
  if (s.includes('paused') || s.includes('stopped')) {
    return { kind: 'paused', label: '已暂停', badgeCls: 'badge-neutral', isPaused: true };
  }
  if (s.includes('stalleddl') || s.includes('stalled') || s === 'queueddl') {
    return { kind: 'stalled', label: '停滞', badgeCls: 'badge-warn', isPaused: false };
  }
  if (s.includes('upload') || s.includes('seeding') || s.includes('complete')) {
    return { kind: 'seeding', label: '做种中', badgeCls: 'badge-ok', isPaused: false };
  }
  if (s.includes('download') || s.includes('metadl') || s.includes('forceddl') || s.includes('allocating')) {
    return { kind: 'downloading', label: '下载中', badgeCls: 'badge-accent', isPaused: false };
  }
  if (s.includes('check')) {
    return { kind: 'checking', label: '校验中', badgeCls: 'badge-indigo', isPaused: false };
  }
  return { kind: 'other', label: rawState ? String(rawState) : '队列中', badgeCls: 'badge-neutral', isPaused: false };
}

function mergeEndpoints(rawList) {
  const byId = new Map();
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (item && item.id) {
        byId.set(String(item.id).toLowerCase(), item);
      }
    }
  }
  return ENDPOINT_DEFAULTS.map((def) => {
    const hit = byId.get(def.id) || {};
    return {
      id: def.id,
      name: hit.name || def.name,
      iconSlug: def.iconSlug,
      configured: Boolean(hit.configured),
      status: hit.status || (hit.configured ? 'unknown' : 'unconfigured'),
      protocolVersion: hit.protocolVersion || def.defaultProto,
      latencyMs: hit.latencyMs ?? null,
      lastError: hit.lastError || '',
      missingVaultKey: hit.missingVaultKey || '',
    };
  });
}

function buildPosterFallbackHtml(title) {
  return `
    <div class="mh-poster-fallback" aria-hidden="true">
      <div class="mh-poster-fallback-icon">${svgFilm(20)}</div>
      <div class="mh-poster-fallback-title">${esc(title || '暂无封面')}</div>
    </div>
  `;
}

function attachImageErrorFallback(rootEl) {
  if (!rootEl) return () => {};
  const onCaptureError = (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (!rootEl.contains(img)) return;

    // Gen-UI poster fallback (defensive mirror if outside gen-ui root)
    if (img.classList.contains('gui-media-poster-img')) {
      img.hidden = true;
      img.style.display = 'none';
      const fallback = img.closest('.gui-media-poster')?.querySelector('.gui-media-poster-fallback');
      if (fallback) {
        fallback.hidden = false;
        fallback.removeAttribute('hidden');
      }
      return;
    }

    const kind = img.getAttribute('data-mh-img');
    if (!kind) return;
    if (kind === 'poster') {
      const parent = img.parentElement;
      if (!parent || parent.querySelector('.mh-poster-fallback')) {
        img.remove();
        return;
      }
      const title = img.getAttribute('data-mh-title') || img.alt || '';
      img.remove();
      parent.insertAdjacentHTML('afterbegin', buildPosterFallbackHtml(title));
    } else if (kind === 'icon') {
      const parent = img.parentElement;
      if (!parent) return;
      img.remove();
      parent.innerHTML = svgServer(15);
    }
  };
  rootEl.addEventListener('error', onCaptureError, true);
  return () => rootEl.removeEventListener('error', onCaptureError, true);
}

/* ============================================================================
 * CSP-Safe Markdown Renderer (Headings, Lists, Bold, Inline Code, Tables, Code)
 * ============================================================================ */
function stripTrailingIncompleteUiFence(raw) {
  const s = String(raw || '');
  // Hide raw genui / ui-block fenced blocks or <ui_block> fragments while streaming
  let out = s.replace(/```(?:genui|ui[_-]?block|media[_-]?cards)\b[\s\S]*?(?:```|$)/gi, '');
  out = out.replace(/<ui[_-]?block\b[^>]*>[\s\S]*?(?:<\/ui[_-]?block>|$)/gi, '');
  return out;
}

function renderInlineMd(rawText) {
  const text = String(rawText ?? '');
  if (!text) return '';

  // Tokenize inline code first so markdown syntax inside code is untouched
  const codeTokens = [];
  let work = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code class="mh-inline-code">${esc(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Tokenize markdown links [label](url)
  const linkTokens = [];
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const cleanHref = safeUrl(href);
    const idx = linkTokens.length;
    if (cleanHref) {
      linkTokens.push(
        `<a class="mh-md-link" href="${esc(cleanHref)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`
      );
    } else {
      linkTokens.push(esc(label));
    }
    return `\u0000LINK${idx}\u0000`;
  });

  // Escape all remaining raw HTML
  work = esc(work);

  // Bold, italic, strikethrough
  work = work.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  work = work.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  work = work.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  work = work.replace(/(^|[\s(（【「])\*([^*\n]+?)\*(?=$|[\s.,!?;:，。！？；：)）】」])/g, '$1<em>$2</em>');

  // Restore link & inline code tokens
  work = work.replace(/\u0000LINK(\d+)\u0000/g, (_, idx) => linkTokens[Number(idx)] || '');
  work = work.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');

  return work;
}

function parseTableCells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isTableSeparatorLine(line) {
  const s = line.trim();
  if (!s.includes('-')) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(s);
}

function renderMarkdownSafe(rawContent, { streaming = false } = {}) {
  const cleaned = streaming ? stripTrailingIncompleteUiFence(rawContent) : String(rawContent ?? '');
  const text = cleaned.replace(/\r\n?/g, '\n').trim();
  if (!text) return '';

  // Extract fenced code blocks into placeholders
  const codeBlocks = [];
  const placeholderText = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    const cleanLang = String(lang || '').trim();
    const trimmedCode = String(code || '').replace(/\n$/, '');
    codeBlocks.push(`
      <div class="mh-code-block">
        <div class="mh-code-head">
          <span class="mh-code-lang">${esc(cleanLang || 'text')}</span>
          <button type="button" class="mh-code-copy" data-mh-copy-code="${idx}" title="复制代码">
            ${svgCopy(12)}<span>复制</span>
          </button>
        </div>
        <pre class="mh-code-pre"><code>${esc(trimmedCode)}</code></pre>
      </div>
    `);
    return `\n\u0000FENCE${idx}\u0000\n`;
  });

  const lines = placeholderText.split('\n');
  const htmlParts = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code placeholder
    const fenceMatch = trimmed.match(/^\u0000FENCE(\d+)\u0000$/);
    if (fenceMatch) {
      htmlParts.push(codeBlocks[Number(fenceMatch[1])] || '');
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      htmlParts.push('<hr class="mh-md-hr" />');
      i += 1;
      continue;
    }

    // Heading (# to ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length);
      htmlParts.push(`<h${level + 2} class="mh-md-h mh-md-h${level}">${renderInlineMd(headingMatch[2])}</h${level + 2}>`);
      i += 1;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      htmlParts.push(`<blockquote class="mh-md-quote">${qLines.map((l) => renderInlineMd(l)).join('<br />')}</blockquote>`);
      continue;
    }

    // GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = parseTableCells(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !/^\u0000FENCE/.test(lines[i].trim())) {
        bodyRows.push(parseTableCells(lines[i]));
        i += 1;
      }
      const thead = headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join('');
      const tbody = bodyRows
        .map(
          (row) =>
            `<tr>${headers
              .map((_, colIdx) => `<td>${renderInlineMd(row[colIdx] ?? '')}</td>`)
              .join('')}</tr>`
        )
        .join('');
      htmlParts.push(`
        <div class="mh-md-table-wrap">
          <table class="mh-md-table">
            <thead><tr>${thead}</tr></thead>
            <tbody>${tbody}</tbody>
          </table>
        </div>
      `);
      continue;
    }

    // Unordered list
    if (/^[-*+•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^[-*+•]\s+/, ''))}</li>`);
        i += 1;
      }
      htmlParts.push(`<ul class="mh-md-list">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^\d+[.)]\s+/, ''))}</li>`);
        i += 1;
      }
      htmlParts.push(`<ol class="mh-md-list is-ordered">${items.join('')}</ol>`);
      continue;
    }

    // Regular paragraph (merge consecutive plain lines)
    const pLines = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        /^\u0000FENCE\d+\u0000$/.test(next) ||
        /^#{1,4}\s+/.test(next) ||
        /^>\s?/.test(next) ||
        /^[-*+•]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next) ||
        /^(?:---+|\*\*\*+|___+)$/.test(next) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(next);
      i += 1;
    }
    htmlParts.push(`<p class="mh-md-p">${pLines.map((l) => renderInlineMd(l)).join('<br />')}</p>`);
  }

  return htmlParts.join('');
}

/* ============================================================================
 * Helpers for Gen-UI Stale Policy & Confirm Arguments
 * ============================================================================ */
function hasDecisionStyleBlocks(blocks) {
  const list = Array.isArray(blocks) ? blocks : [];
  return list.some((b) => {
    const t = String(b?.type || b?.kind || '').trim().toLowerCase();
    return [
      'choices',
      'choice',
      'poll',
      'questions',
      'decision',
      'checklist',
      'multi_select',
      'upgrade_review',
      'comparison',
      'compare',
      'options',
    ].includes(t);
  });
}

function formatConfirmArgsEntries(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  const entries = [];
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null || v === '') continue;
    if (/pass|token|secret|key|cookie|auth/i.test(k)) continue;
    let displayVal = '';
    if (Array.isArray(v)) {
      displayVal = v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
    } else if (typeof v === 'boolean') {
      displayVal = v ? '是' : '否';
    } else if (typeof v === 'object') {
      displayVal = JSON.stringify(v);
    } else {
      displayVal = String(v);
    }
    if (displayVal.length > 96) displayVal = `${displayVal.slice(0, 94)}…`;
    entries.push({ key: k, value: displayVal });
    if (entries.length >= 6) break;
  }
  return entries;
}

/* ============================================================================
 * Module-Level Active Cleanup Tracker (supports renderView + mount/unmount)
 * ============================================================================ */
let activeCleanupFn = null;

export async function renderView(container, ctx = {}) {
  if (typeof activeCleanupFn === 'function') {
    try {
      activeCleanupFn();
    } catch {
      // ignore previous teardown error
    }
    activeCleanupFn = null;
  }

  let destroyed = false;

  // Chat sessions & messages state
  let sessions = [];
  let loadingSessions = true;
  let activeSessionId = null;
  let activeSessionMeta = null;
  let messages = [];
  let loadingMessages = false;
  let sessionPopoverOpen = false;

  // Streaming & interaction state
  let streaming = false;
  let streamAbort = null;
  let liveTurn = null; // { tempId, statusText, content, toolTrace: [{ tool, label, ok, summary, running }] }
  let liveRafId = null;
  let expandedTraceMsgIds = new Set();
  let actedMsgIds = new Set();
  let confirmStateByMsgId = new Map(); // msgId -> { status: 'submitting'|'approved'|'rejected', note?: string }
  let userNearBottom = true;

  // Overview / Queue / Config drawer state (kept strictly off main screen)
  let overviewLoaded = false;
  let configuredAny = true;
  let configData = { ...DEFAULT_CONFIG };
  let formDraft = { ...DEFAULT_CONFIG };
  let vaultBindings = {};
  let endpoints = mergeEndpoints([]);
  let qbSummary = {
    configured: false,
    online: false,
    dlSpeedMbps: 0,
    upSpeedMbps: 0,
    activeCount: 0,
    stalledCount: 0,
    errorCount: 0,
    freeDiskGb: 0,
    altSpeedEnabled: false,
  };
  let subscriptions = [];

  // Active drawer state ('queue' | 'config' | null)
  let activeDrawerKind = null;
  let activeDrawerBodyEl = null;
  let drawerFallbackUnbind = null;
  let queueFilter = 'all';
  let queueLoading = false;
  let queueError = '';
  let queueItems = [];
  let queueMpUrl = '';
  let queueQbUrl = '';
  let busyHashes = new Set();
  let togglingAltSpeed = false;
  let savingConfig = false;
  let testingEndpoints = new Set();

  // Timers & AbortControllers
  let overviewAbort = null;
  let sessionsAbort = null;
  let messagesAbort = null;
  let queueAbort = null;
  let queuePollTimer = null;
  let overviewPollTimer = null;

  function abortSafe(ctrl) {
    if (!ctrl) return;
    try {
      ctrl.abort();
    } catch {
      // ignore
    }
  }

  /* ==========================================================================
   * Mount Persistent Full-Height Chatroom Skeleton
   * ========================================================================== */
  container.innerHTML = `
    <div class="mh-chat-shell" id="mhChatShell">
      <header class="mh-topbar" id="mhTopbar"></header>
      <main class="mh-stream-viewport" id="mhStreamViewport" aria-live="polite">
        <div class="mh-stream-inner" id="mhStreamInner"></div>
        <button type="button" class="mh-scroll-bottom-btn" id="mhScrollBottomBtn" hidden aria-label="回到底部">
          ${svgArrowDown(14)}
          <span>最新消息</span>
        </button>
      </main>
      <footer class="mh-composer-wrap" id="mhComposerWrap">
        <div class="mh-composer-inner">
          <div class="mh-composer-box" id="mhComposerBox">
            <textarea
              id="mhComposerInput"
              class="mh-composer-input"
              rows="1"
              placeholder="输入想看的片名、风格，或查家里哪里有片源…"
              aria-label="发送给影音中枢 AI"
            ></textarea>
            <div class="mh-composer-actions">
              <button type="button" class="mh-send-btn" id="mhSendBtn" aria-label="发送消息" title="发送 (Enter)">
                ${svgSend(15)}
              </button>
            </div>
          </div>
          <div class="mh-composer-foot">
            <span>Enter 发送 · Shift+Enter 换行</span>
            <span>Auto 自动模型调度 · 写入/下载前先经确认</span>
          </div>
        </div>
      </footer>
    </div>
  `;

  const shellEl = container.querySelector('#mhChatShell');
  const topbarEl = container.querySelector('#mhTopbar');
  const viewportEl = container.querySelector('#mhStreamViewport');
  const streamEl = container.querySelector('#mhStreamInner');
  const scrollBottomBtn = container.querySelector('#mhScrollBottomBtn');
  const composerInput = container.querySelector('#mhComposerInput');
  const sendBtn = container.querySelector('#mhSendBtn');

  const unbindHostImageErrors = attachImageErrorFallback(container);

  /* ==========================================================================
   * Scroll & Composer Helpers
   * ========================================================================== */
  function isViewportNearBottom() {
    if (!viewportEl) return true;
    const gap = viewportEl.scrollHeight - viewportEl.scrollTop - viewportEl.clientHeight;
    return gap <= 96;
  }

  function scrollToBottom(smooth = false) {
    if (!viewportEl) return;
    viewportEl.scrollTo({
      top: viewportEl.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    userNearBottom = true;
    if (scrollBottomBtn) scrollBottomBtn.hidden = true;
  }

  function resizeComposer() {
    if (!composerInput) return;
    composerInput.style.height = 'auto';
    const nextH = Math.min(168, Math.max(40, composerInput.scrollHeight));
    composerInput.style.height = `${nextH}px`;
  }

  function syncComposerControls() {
    if (!sendBtn || !composerInput) return;
    if (streaming) {
      sendBtn.classList.add('is-stop');
      sendBtn.disabled = false;
      sendBtn.setAttribute('aria-label', '停止生成');
      sendBtn.setAttribute('title', '停止生成');
      sendBtn.innerHTML = `${svgStop(11)}<span class="mh-stop-lbl">停止</span>`;
    } else {
      const hasText = Boolean(composerInput.value.trim());
      sendBtn.classList.remove('is-stop');
      sendBtn.disabled = !hasText;
      sendBtn.setAttribute('aria-label', '发送消息');
      sendBtn.setAttribute('title', '发送 (Enter)');
      sendBtn.innerHTML = svgSend(15);
    }
  }

  function fillComposer(text) {
    if (!composerInput) return;
    composerInput.value = String(text || '');
    resizeComposer();
    syncComposerControls();
    composerInput.focus();
    const len = composerInput.value.length;
    try {
      composerInput.setSelectionRange(len, len);
    } catch {
      // ignore
    }
  }

  /* ==========================================================================
   * Topbar Renderer
   * ========================================================================== */
  function getActiveModelHint() {
    if (activeSessionMeta?.lastModel) return activeSessionMeta.lastModel;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === 'assistant' && messages[i]?.modelUsed) {
        return messages[i].modelUsed;
      }
    }
    return '';
  }

  function getServiceHealthCounts() {
    const total = endpoints.length || ENDPOINT_DEFAULTS.length;
    let online = 0;
    let configured = 0;
    let hasIssue = false;
    for (const ep of endpoints) {
      const st = normalizeEndpointStatus(ep);
      if (ep.configured) configured += 1;
      if (st.key === 'online') online += 1;
      if (st.key === 'offline' || st.key === 'degraded') hasIssue = true;
    }
    return { online, configured, total, hasIssue };
  }

  function renderTopbar() {
    if (destroyed || !topbarEl) return;

    const modelRaw = getActiveModelHint();
    const modelShort = shortModelName(modelRaw);
    const activeTitle = activeSessionMeta?.title || (messages.length ? '当前影音对话' : '新会话');

    const { online, total, hasIssue } = getServiceHealthCounts();
    const serviceDotCls =
      online > 0 ? (hasIssue ? 'is-warn' : 'is-online') : hasIssue ? 'is-danger' : '';

    const activeDl = Number(qbSummary.activeCount) || 0;
    const issueDl = (Number(qbSummary.errorCount) || 0) + (Number(qbSummary.stalledCount) || 0);
    const speedCompact = fmtSpeedCompact(qbSummary.dlSpeedMbps);
    let queueBadgeHtml = '';
    if (issueDl > 0) {
      queueBadgeHtml = `<span class="mh-pill-badge is-warn">${activeDl > 0 ? `${activeDl} · ` : ''}${issueDl}异常</span>`;
    } else if (activeDl > 0 || speedCompact) {
      const parts = [];
      if (activeDl > 0) parts.push(String(activeDl));
      if (speedCompact) parts.push(speedCompact);
      queueBadgeHtml = `<span class="mh-pill-badge is-accent">${esc(parts.join(' · '))}</span>`;
    }

    const sessionListHtml = sessions.length
      ? sessions
          .map((s) => {
            const isCur = String(s.id) === String(activeSessionId);
            const countTxt = Number(s.messageCount) > 0 ? `${s.messageCount} 条` : '空会话';
            return `
              <div class="mh-session-item${isCur ? ' is-active' : ''}">
                <button type="button" class="mh-session-pick" data-mh-action="pick-session" data-session-id="${esc(s.id)}">
                  <span class="mh-session-pick-title">${esc(s.title || '未命名影音对话')}</span>
                  <span class="mh-session-pick-meta">${esc(countTxt)} · ${esc(fmtRelative(s.updatedAt || s.createdAt))}</span>
                </button>
                <button type="button" class="mh-session-del" data-mh-action="delete-session" data-session-id="${esc(s.id)}" title="删除会话" aria-label="删除会话">
                  ${svgTrash(12)}
                </button>
              </div>
            `;
          })
          .join('')
      : `<div class="mh-session-empty">${loadingSessions ? '正在读取历史会话…' : '暂无历史影音会话'}</div>`;

    topbarEl.innerHTML = `
      <div class="mh-topbar-left">
        <div class="mh-brand-icon">${svgFilm(17)}</div>
        <h1 class="mh-brand-title">影音中枢</h1>
        <span class="mh-auto-pill" title="${esc(modelRaw ? `自动选用模型：${modelRaw}` : '自动模型调度（Auto）')}">
          <span class="mh-auto-dot" aria-hidden="true"></span>
          <span>Auto</span>
          ${modelShort ? `<span class="mh-auto-model">${esc(modelShort)}</span>` : ''}
        </span>
      </div>

      <div class="mh-topbar-right">
        <div class="mh-session-wrap">
          <button
            type="button"
            class="mh-top-pill mh-session-trigger${sessionPopoverOpen ? ' is-open' : ''}"
            data-mh-action="toggle-sessions"
            aria-expanded="${sessionPopoverOpen ? 'true' : 'false'}"
            title="切换历史影音会话"
          >
            ${svgHistory(13)}
            <span class="mh-session-trigger-label">${esc(activeTitle)}</span>
            ${svgChevronDown(12)}
          </button>
          <div class="mh-session-popover${sessionPopoverOpen ? ' is-open' : ''}" role="menu">
            <div class="mh-session-pop-head">
              <span>影音会话（${sessions.length}）</span>
              <button type="button" class="mh-link-btn" data-mh-action="new-session">${svgPlus(12)}<span>新建</span></button>
            </div>
            <div class="mh-session-pop-list">${sessionListHtml}</div>
          </div>
        </div>

        <button type="button" class="mh-top-pill mh-new-chat-btn" data-mh-action="new-session" title="开启新的影音对话">
          ${svgPlus(13)}
          <span>新会话</span>
        </button>

        <button type="button" class="mh-top-pill${activeDrawerKind === 'queue' ? ' is-active' : ''}" data-mh-action="open-queue-drawer" title="查看 qBittorrent 队列与 MoviePilot 追剧订阅">
          ${svgDownload(13)}
          <span>下载队列</span>
          ${queueBadgeHtml}
        </button>

        <button type="button" class="mh-top-pill${activeDrawerKind === 'config' ? ' is-active' : ''}" data-mh-action="open-config-drawer" title="配置 MoviePilot / qBittorrent / Emby / OpenList 与 Vault 密钥">
          <span class="mh-status-dot ${serviceDotCls}" aria-hidden="true"></span>
          <span>服务接入</span>
          <span class="mh-pill-badge">${online}/${total}</span>
        </button>
      </div>
    `;
  }

  /* ==========================================================================
   * Tool Trace, Confirmation Card & Message Stream Renderers
   * ========================================================================== */
  function renderToolTraceHtml(toolTrace, { msgId = '', isLive = false, statusText = '' } = {}) {
    const list = Array.isArray(toolTrace) ? toolTrace : [];
    if (!isLive && !list.length) return '';

    if (isLive) {
      const activeTool = [...list].reverse().find((t) => t.running);
      const label = statusText || (activeTool ? `正在${activeTool.label || activeTool.tool}…` : '正在分析请求并检索片源…');
      const doneChips = list
        .filter((t) => !t.running)
        .map((t) => {
          const ok = t.ok !== false;
          return `<span class="mh-trace-chip ${ok ? 'is-ok' : 'is-err'}">${ok ? svgCheck(11) : svgX(11)}<span>${esc(t.label || t.tool)}</span></span>`;
        })
        .join('');
      return `
        <div class="mh-trace is-live">
          <div class="mh-trace-live-row">
            <span class="mh-live-dot" aria-hidden="true"></span>
            <span class="mh-trace-live-text">${esc(label)}</span>
          </div>
          ${doneChips ? `<div class="mh-trace-done-chips">${doneChips}</div>` : ''}
        </div>
      `;
    }

    const isExpanded = expandedTraceMsgIds.has(String(msgId));
    const summaryParts = list.slice(0, 4).map((t) => {
      const ok = t.ok !== false;
      return `<span class="mh-trace-sum-item ${ok ? 'is-ok' : 'is-err'}">${ok ? '✓' : '×'} ${esc(t.label || t.tool)}</span>`;
    });
    if (list.length > 4) {
      summaryParts.push(`<span class="mh-trace-sum-more">+${list.length - 4}</span>`);
    }

    const detailRows = list
      .map((t) => {
        const ok = t.ok !== false;
        return `
          <div class="mh-trace-detail-row">
            <span class="mh-trace-detail-icon ${ok ? 'is-ok' : 'is-err'}">${ok ? svgCheck(11) : svgX(11)}</span>
            <span class="mh-trace-detail-label">${esc(t.label || t.tool)}</span>
            ${t.summary ? `<span class="mh-trace-detail-sum">${esc(t.summary)}</span>` : ''}
          </div>
        `;
      })
      .join('');

    return `
      <div class="mh-trace${isExpanded ? ' is-open' : ''}">
        <button
          type="button"
          class="mh-trace-toggle"
          data-mh-action="toggle-trace"
          data-msg-id="${esc(msgId)}"
          aria-expanded="${isExpanded ? 'true' : 'false'}"
        >
          <span class="mh-trace-sum-list">${summaryParts.join('<span class="mh-trace-sep">·</span>')}</span>
          <span class="mh-trace-chev">${svgChevronDown(12)}</span>
        </button>
        ${isExpanded ? `<div class="mh-trace-details">${detailRows}</div>` : ''}
      </div>
    `;
  }

  function renderPendingConfirmHtml(msg) {
    const pc = msg?.pendingConfirm;
    if (!pc || typeof pc !== 'object') return '';

    const msgId = String(msg.id || '');
    const localState = confirmStateByMsgId.get(msgId);
    const serverDecision = String(pc.decision || pc.status || '').trim().toLowerCase();
    const resolvedStatus =
      localState?.status ||
      (serverDecision === 'approved' || serverDecision === 'approve'
        ? 'approved'
        : serverDecision === 'rejected' || serverDecision === 'reject' || serverDecision === 'cancelled'
          ? 'rejected'
          : '');

    const risk = String(pc.riskLevel || 'medium').trim().toLowerCase();
    const isHigh = risk === 'high';
    const riskBadgeCls = isHigh ? 'is-high' : risk === 'low' ? 'is-low' : 'is-medium';
    const riskLabel = isHigh ? '高危写操作' : risk === 'low' ? '执行确认' : '需确认操作';
    const argEntries = formatConfirmArgsEntries(pc.args);

    let footerHtml = '';
    if (resolvedStatus === 'approved') {
      footerHtml = `<div class="mh-confirm-resolved is-approved">${svgCheck(13)}<span>已确认执行</span></div>`;
    } else if (resolvedStatus === 'rejected') {
      footerHtml = `<div class="mh-confirm-resolved is-rejected">${svgX(13)}<span>已取消本次操作</span></div>`;
    } else {
      const isBusy = resolvedStatus === 'submitting';
      footerHtml = `
        <div class="mh-confirm-actions">
          <button
            type="button"
            class="mh-confirm-btn ${isHigh ? 'is-danger' : 'is-primary'}"
            data-mh-action="confirm-decision"
            data-decision="approve"
            data-msg-id="${esc(msgId)}"
            ${isBusy ? 'disabled' : ''}
          >
            ${isBusy ? svgRefresh(13, true) : svgCheck(13)}
            <span>${isBusy ? '执行中…' : '确认执行'}</span>
          </button>
          <button
            type="button"
            class="mh-confirm-btn is-cancel"
            data-mh-action="confirm-decision"
            data-decision="reject"
            data-msg-id="${esc(msgId)}"
            ${isBusy ? 'disabled' : ''}
          >
            <span>取消</span>
          </button>
        </div>
      `;
    }

    return `
      <section class="mh-confirm-card ${isHigh ? 'is-high-risk' : ''}" data-confirm-msg-id="${esc(msgId)}">
        <div class="mh-confirm-head">
          <div class="mh-confirm-title-row">
            <span class="mh-confirm-ico">${svgShieldAlert(15)}</span>
            <strong class="mh-confirm-title">${esc(pc.title || '请确认即将执行的操作')}</strong>
          </div>
          <div class="mh-confirm-badges">
            <span class="mh-risk-pill ${riskBadgeCls}">${esc(riskLabel)}</span>
            ${pc.toolName ? `<span class="mh-tool-code">${esc(pc.toolName)}</span>` : ''}
          </div>
        </div>
        ${pc.summary ? `<p class="mh-confirm-summary">${esc(pc.summary)}</p>` : ''}
        ${
          argEntries.length
            ? `
              <div class="mh-confirm-args">
                ${argEntries
                  .map(
                    (it) => `
                      <div class="mh-confirm-arg-item">
                        <span class="mh-confirm-arg-k">${esc(it.key)}</span>
                        <span class="mh-confirm-arg-v">${esc(it.value)}</span>
                      </div>
                    `
                  )
                  .join('')}
              </div>
            `
            : ''
        }
        ${footerHtml}
      </section>
    `;
  }

  function renderWelcomeHtml() {
    const unconfiguredBanner =
      overviewLoaded && !configuredAny
        ? `
          <div class="mh-setup-hint-bar">
            <span class="mh-setup-hint-dot" aria-hidden="true"></span>
            <span class="mh-setup-hint-text">可点右上角「服务接入」绑定 MP/Emby/qB，当前已支持 TMDB 搜片</span>
            <button type="button" class="mh-setup-hint-btn" data-mh-action="open-config-drawer">去接入</button>
          </div>
        `
        : '';

    const chipsHtml = STARTER_CHIPS.map(
      (chip, idx) => `
        <button type="button" class="mh-starter-chip" data-mh-action="starter-chip" data-chip-idx="${idx}">
          <div class="mh-starter-chip-head">
            <span class="mh-starter-chip-title">${esc(chip.title)}</span>
            <span class="mh-starter-chip-tag">${esc(chip.tag)}</span>
          </div>
          <div class="mh-starter-chip-prompt">${esc(chip.prompt)}</div>
        </button>
      `
    ).join('');

    return `
      <div class="mh-welcome">
        <div class="mh-welcome-emblem">${svgFilm(26)}</div>
        <h2 class="mh-welcome-title">想看什么电影，或者查家里哪有片源？</h2>
        <p class="mh-welcome-sub">直接对话即可联动 TMDB、豆瓣与全屋 Emby / OpenList / qBittorrent / MoviePilot，支持海报点选与安全下单。</p>
        ${unconfiguredBanner}
        <div class="mh-starter-grid">${chipsHtml}</div>
      </div>
    `;
  }

  function renderSingleMessageHtml(msg, idx) {
    const isUser = msg.role === 'user';
    const msgId = String(msg.id || `msg-${idx}`);

    if (isUser) {
      return `
        <article class="mh-msg is-user" data-msg-id="${esc(msgId)}">
          <div class="mh-user-bubble">${esc(msg.content || '')}</div>
          ${msg.createdAt ? `<div class="mh-msg-meta is-right">${esc(fmtRelative(msg.createdAt))}</div>` : ''}
        </article>
      `;
    }

    const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
    const hasFollowingUser = messages.slice(idx + 1).some((m) => m.role === 'user');
    const isDecision = hasDecisionStyleBlocks(blocks);
    const blocksHtml = blocks.length
      ? renderGenUiBlocksHtml(blocks, {
          compact: false,
          acted: isDecision && actedMsgIds.has(msgId),
          stale: isDecision && hasFollowingUser,
          msgId,
        })
      : '';

    const mdHtml = renderMarkdownSafe(msg.content || '', { streaming: false });
    const traceHtml = renderToolTraceHtml(msg.toolTrace, { msgId, isLive: false });
    const confirmHtml = renderPendingConfirmHtml(msg);
    const modelShort = shortModelName(msg.modelUsed);

    return `
      <article class="mh-msg is-assistant${msg.isError ? ' is-error' : ''}" data-msg-id="${esc(msgId)}">
        ${traceHtml}
        ${mdHtml ? `<div class="mh-md">${mdHtml}</div>` : ''}
        ${blocksHtml ? `<div class="mh-genui-host">${blocksHtml}</div>` : ''}
        ${confirmHtml}
        <div class="mh-msg-meta">
          ${modelShort ? `<span class="mh-msg-model">${esc(modelShort)}</span>` : ''}
          ${msg.createdAt ? `<span>${esc(fmtRelative(msg.createdAt))}</span>` : ''}
          ${
            msg.content
              ? `<button type="button" class="mh-msg-copy-btn" data-mh-action="copy-msg" data-msg-id="${esc(msgId)}" title="复制回复文本">${svgCopy(12)}</button>`
              : ''
          }
        </div>
      </article>
    `;
  }

  function renderLiveTurnInnerHtml() {
    if (!liveTurn) return '';
    const traceHtml = renderToolTraceHtml(liveTurn.toolTrace, {
      isLive: true,
      statusText: liveTurn.statusText,
    });
    const mdHtml = renderMarkdownSafe(liveTurn.content || '', { streaming: true });
    return `
      ${traceHtml}
      ${
        mdHtml
          ? `<div class="mh-md is-streaming">${mdHtml}<span class="mh-caret" aria-hidden="true"></span></div>`
          : `<div class="mh-streaming-placeholder" aria-hidden="true"><span></span><span></span><span></span></div>`
      }
    `;
  }

  function renderStream({ autoScroll = false } = {}) {
    if (destroyed || !streamEl) return;
    const wasNearBottom = userNearBottom || isViewportNearBottom();

    if (loadingMessages) {
      streamEl.innerHTML = `
        <div class="mh-stream-loading">
          <div class="mh-skel-line" style="width:38%;height:14px;"></div>
          <div class="mh-skel-line" style="width:82%;height:16px;"></div>
          <div class="mh-skel-line" style="width:66%;height:16px;"></div>
        </div>
      `;
      return;
    }

    if (!messages.length && !liveTurn) {
      streamEl.innerHTML = renderWelcomeHtml();
      return;
    }

    const parts = messages.map((m, idx) => renderSingleMessageHtml(m, idx));
    if (liveTurn) {
      parts.push(`
        <article class="mh-msg is-assistant is-live-turn" id="mhLiveTurn" data-msg-id="${esc(liveTurn.tempId)}">
          ${renderLiveTurnInnerHtml()}
        </article>
      `);
    }

    streamEl.innerHTML = parts.join('');

    if (autoScroll || wasNearBottom) {
      requestAnimationFrame(() => scrollToBottom(false));
    }
  }

  function scheduleLiveTurnUpdate() {
    if (liveRafId !== null || destroyed) return;
    liveRafId = requestAnimationFrame(() => {
      liveRafId = null;
      if (destroyed || !liveTurn) return;
      const liveEl = streamEl?.querySelector('#mhLiveTurn');
      if (!liveEl) {
        renderStream({ autoScroll: false });
        return;
      }
      const keepBottom = userNearBottom || isViewportNearBottom();
      liveEl.innerHTML = renderLiveTurnInnerHtml();
      if (keepBottom) scrollToBottom(false);
    });
  }

  /* ==========================================================================
   * Gen-UI Interactions Binding (100% In-Page Conversational Loop)
   * ========================================================================== */
  function handleInPageNavOrDrawer(targetView, params = {}) {
    const raw = String(targetView || '').trim().toLowerCase();
    const tab = String(params?.tab || '').trim().toLowerCase();
    if (
      raw === 'media-hub:queue' ||
      raw === 'media-hub?tab=queue' ||
      raw === 'queue' ||
      (raw === 'media-hub' && (tab === 'queue' || tab === 'downloads' || tab === 'qb'))
    ) {
      openQueueDrawer();
      return true;
    }
    if (
      raw === 'media-hub:config' ||
      raw === 'media-hub?tab=config' ||
      raw === 'media-hub?tab=health' ||
      raw === 'config' ||
      (raw === 'media-hub' && (tab === 'config' || tab === 'settings' || tab === 'health'))
    ) {
      openConfigDrawer();
      return true;
    }
    if (raw === 'media-hub') {
      return true;
    }
    if (raw && typeof ctx?.navigate === 'function') {
      ctx.navigate(raw, params);
      return true;
    }
    return false;
  }

  const unbindGenUi = bindGenUiInteractions(streamEl, {
    onSendPrompt(promptText) {
      const text = String(promptText || '').trim();
      if (!text) return;
      if (streaming) {
        toast('当前正在生成回复，请稍候或先点击停止', 'info');
        return;
      }
      sendChatMessage(text);
    },
    onFillComposer(text) {
      fillComposer(text);
    },
    onNavigate(view, meta) {
      const handled = handleInPageNavOrDrawer(view, meta?.params || {});
      if (!handled && view) {
        toast(`目标视图：${view}`, 'info');
      }
    },
    async onClientAction(payload) {
      if (!payload || typeof payload !== 'object') return;
      const actionId = String(payload.actionId || '').toLowerCase();
      const params = payload.params && typeof payload.params === 'object' ? payload.params : {};

      if (params.view === 'media-hub' || actionId.startsWith('media.')) {
        if (handleInPageNavOrDrawer(params.view || 'media-hub', params)) return;
      }
      if (params.tab === 'queue' || params.tab === 'downloads') {
        openQueueDrawer();
        return;
      }
      if (params.tab === 'config' || params.tab === 'settings' || params.tab === 'health') {
        openConfigDrawer();
        return;
      }
      if (params.prompt) {
        if (!streaming) sendChatMessage(String(params.prompt));
        return;
      }
      if (actionId === 'view.navigate_target' && params.view) {
        handleInPageNavOrDrawer(params.view, params);
        return;
      }
      toast(`已接收操作：${payload.label || actionId}`, 'info');
    },
    onCopy(_val, { ok }) {
      if (ok) toast('已复制到剪贴板', 'ok');
    },
    onInteractiveActed(msgId) {
      if (msgId) actedMsgIds.add(String(msgId));
    },
  });

  /* ==========================================================================
   * Chat API Calls (Sessions, Messages, SSE Send, Inline Confirm)
   * ========================================================================== */
  async function loadSessions({ selectFirstIfNone = true } = {}) {
    if (destroyed) return;
    abortSafe(sessionsAbort);
    sessionsAbort = new AbortController();
    loadingSessions = true;
    renderTopbar();

    try {
      const data = await apiGet(`${API_BASE}/chat/sessions`, { signal: sessionsAbort.signal });
      if (destroyed) return;
      sessions = Array.isArray(data?.sessions) ? data.sessions : [];

      if (activeSessionId) {
        activeSessionMeta = sessions.find((s) => String(s.id) === String(activeSessionId)) || activeSessionMeta;
      } else if (selectFirstIfNone && sessions.length > 0) {
        activeSessionId = sessions[0].id;
        activeSessionMeta = sessions[0];
        await loadMessages(activeSessionId);
      }
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      // Silent graceful fallback to welcome state on initial load
      sessions = sessions || [];
    } finally {
      if (!destroyed) {
        loadingSessions = false;
        renderTopbar();
      }
    }
  }

  async function loadMessages(sessionId) {
    if (destroyed || !sessionId) return;
    abortSafe(messagesAbort);
    messagesAbort = new AbortController();
    loadingMessages = true;
    messages = [];
    liveTurn = null;
    expandedTraceMsgIds.clear();
    actedMsgIds.clear();
    confirmStateByMsgId.clear();
    renderStream();

    try {
      const data = await apiGet(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}/messages`, {
        signal: messagesAbort.signal,
      });
      if (destroyed) return;
      if (data?.session) {
        activeSessionMeta = data.session;
        upsertSessionInList(data.session);
      }
      messages = Array.isArray(data?.messages) ? data.messages : [];
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      toast(err?.message || '读取会话记录失败', 'danger');
    } finally {
      if (!destroyed) {
        loadingMessages = false;
        renderTopbar();
        renderStream({ autoScroll: true });
      }
    }
  }

  function upsertSessionInList(sessionObj) {
    if (!sessionObj?.id) return;
    const sid = String(sessionObj.id);
    const idx = sessions.findIndex((s) => String(s.id) === sid);
    if (idx >= 0) {
      sessions[idx] = { ...sessions[idx], ...sessionObj };
      const [item] = sessions.splice(idx, 1);
      sessions.unshift(item);
    } else {
      sessions.unshift(sessionObj);
    }
  }

  async function createNewSession({ silent = false } = {}) {
    if (destroyed) return null;
    if (streaming) stopStreaming();
    sessionPopoverOpen = false;
    try {
      const data = await apiPost(`${API_BASE}/chat/sessions`, {});
      if (destroyed) return null;
      const created = data?.session || null;
      if (created?.id) {
        activeSessionId = created.id;
        activeSessionMeta = created;
        upsertSessionInList(created);
        messages = [];
        liveTurn = null;
        expandedTraceMsgIds.clear();
        actedMsgIds.clear();
        confirmStateByMsgId.clear();
        renderTopbar();
        renderStream();
        composerInput?.focus();
        if (!silent) toast('已开启新会话', 'ok', 1800);
        return created;
      }
      return null;
    } catch (err) {
      if (!destroyed) toast(err?.message || '创建会话失败', 'danger');
      return null;
    }
  }

  async function switchSession(sessionId) {
    if (!sessionId || String(sessionId) === String(activeSessionId)) {
      sessionPopoverOpen = false;
      renderTopbar();
      return;
    }
    if (streaming) stopStreaming();
    sessionPopoverOpen = false;
    activeSessionId = sessionId;
    activeSessionMeta = sessions.find((s) => String(s.id) === String(sessionId)) || null;
    renderTopbar();
    await loadMessages(sessionId);
  }

  async function deleteSessionById(sessionId) {
    if (!sessionId) return;
    const target = sessions.find((s) => String(s.id) === String(sessionId));
    const ok = await confirmAction({
      title: '删除影音会话',
      message: `确认删除会话「${target?.title || '未命名影音对话'}」吗？删除后聊天记录不可恢复。`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok || destroyed) return;

    try {
      await apiDelete(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}`);
      if (destroyed) return;
      sessions = sessions.filter((s) => String(s.id) !== String(sessionId));
      if (String(activeSessionId) === String(sessionId)) {
        if (streaming) stopStreaming();
        if (sessions.length > 0) {
          activeSessionId = sessions[0].id;
          activeSessionMeta = sessions[0];
          await loadMessages(activeSessionId);
        } else {
          activeSessionId = null;
          activeSessionMeta = null;
          messages = [];
          liveTurn = null;
          renderStream();
        }
      }
      sessionPopoverOpen = false;
      renderTopbar();
      toast('会话已删除', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除会话失败', 'danger');
    }
  }

  function stopStreaming() {
    if (!streaming) return;
    abortSafe(streamAbort);
    streamAbort = null;
  }

  function applyToolStart(payload) {
    if (!liveTurn) return;
    const tool = String(payload?.tool || 'tool');
    const label = String(payload?.label || tool);
    liveTurn.toolTrace.push({ tool, label, ok: true, summary: '', running: true });
    liveTurn.statusText = `正在${label}…`;
    scheduleLiveTurnUpdate();
  }

  function applyToolEnd(payload) {
    if (!liveTurn) return;
    const tool = String(payload?.tool || 'tool');
    const label = String(payload?.label || tool);
    const ok = payload?.ok !== false;
    const summary = String(payload?.summary || '');
    // Match last running entry of same tool
    let matched = null;
    for (let i = liveTurn.toolTrace.length - 1; i >= 0; i--) {
      if (liveTurn.toolTrace[i].running && liveTurn.toolTrace[i].tool === tool) {
        matched = liveTurn.toolTrace[i];
        break;
      }
    }
    if (matched) {
      matched.running = false;
      matched.ok = ok;
      matched.label = label || matched.label;
      matched.summary = summary;
    } else {
      liveTurn.toolTrace.push({ tool, label, ok, summary, running: false });
    }
    const stillRunning = [...liveTurn.toolTrace].reverse().find((t) => t.running);
    liveTurn.statusText = stillRunning ? `正在${stillRunning.label}…` : '正在整理回复与海报卡片…';
    scheduleLiveTurnUpdate();
  }

  async function sendChatMessage(rawText) {
    if (destroyed || streaming) return;
    const text = String(rawText ?? '').trim();
    if (!text) return;

    // Ensure session exists before sending
    let sid = activeSessionId;
    if (!sid) {
      const created = await createNewSession({ silent: true });
      if (destroyed) return;
      sid = created?.id || null;
    }

    // Clear composer if triggered from composer
    if (composerInput && composerInput.value.trim() === text) {
      composerInput.value = '';
      resizeComposer();
    }

    const tempUserId = `tmp-u-${Date.now()}`;
    const optimisticUserMsg = {
      id: tempUserId,
      sessionId: sid,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    messages.push(optimisticUserMsg);

    streaming = true;
    liveTurn = {
      tempId: `tmp-a-${Date.now()}`,
      statusText: '正在思考并调度影音工具…',
      content: '',
      toolTrace: [],
    };
    streamAbort = new AbortController();

    syncComposerControls();
    renderStream({ autoScroll: true });

    let receivedFinal = false;

    const commitFinalPayload = (payload) => {
      receivedFinal = true;
      if (payload?.session) {
        activeSessionId = payload.session.id || activeSessionId;
        activeSessionMeta = payload.session;
        upsertSessionInList(payload.session);
      }
      // Replace optimistic user message with server userMessage if provided
      const uIdx = messages.findIndex((m) => m.id === tempUserId);
      if (payload?.userMessage) {
        if (uIdx >= 0) messages[uIdx] = payload.userMessage;
        else messages.push(payload.userMessage);
      }
      if (payload?.assistantMessage) {
        messages.push(payload.assistantMessage);
      }
      liveTurn = null;
      renderTopbar();
      renderStream({ autoScroll: true });

      // Refresh live overview badges silently if tools touched media services
      const trace = payload?.assistantMessage?.toolTrace;
      if (Array.isArray(trace) && trace.length > 0) {
        loadOverview({ silent: true });
      }
    };

    try {
      const res = await fetch(`${API_BASE}/chat/send`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          ...(sid ? { sessionId: sid } : {}),
          message: text,
          stream: true,
        }),
        signal: streamAbort.signal,
      });

      if (res.status === 401) {
        window.dispatchEvent(new CustomEvent('homenet:unauthorized', { detail: { path: `${API_BASE}/chat/send` } }));
        throw new Error('会话已失效，请重新登录');
      }

      const ct = (res.headers.get('content-type') || '').toLowerCase();

      if (!res.ok) {
        let errMsg = `请求失败 (${res.status})`;
        try {
          if (ct.includes('application/json')) {
            const errJson = await res.json();
            errMsg = errJson?.error || errJson?.message || errMsg;
          } else {
            const errTxt = await res.text();
            if (errTxt && !/^\s*</.test(errTxt)) errMsg = errTxt.slice(0, 220);
          }
        } catch {
          // ignore
        }
        throw new Error(errMsg);
      }

      // Non-SSE JSON fallback
      if (ct.includes('application/json')) {
        const json = await res.json();
        if (destroyed) return;
        if (json?.ok === false) {
          throw new Error(json?.error || '对话请求失败');
        }
        commitFinalPayload(json);
        return;
      }

      // SSE Stream Consumption
      if (!res.body || typeof res.body.getReader !== 'function') {
        throw new Error('浏览器不支持流式响应读取');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const processFrame = (rawFrame) => {
        const frame = rawFrame.replace(/\r\n/g, '\n').trim();
        if (!frame) return;
        let eventName = 'message';
        const dataLines = [];
        for (const line of frame.split('\n')) {
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (!dataLines.length) return;
        const rawData = dataLines.join('\n');
        if (rawData === '[DONE]') return;

        let payload = null;
        try {
          payload = JSON.parse(rawData);
        } catch {
          payload = { text: rawData };
        }

        if (eventName === 'status') {
          if (liveTurn && payload?.text) {
            liveTurn.statusText = String(payload.text);
            scheduleLiveTurnUpdate();
          }
        } else if (eventName === 'tool_start') {
          applyToolStart(payload);
        } else if (eventName === 'tool_end') {
          applyToolEnd(payload);
        } else if (eventName === 'delta') {
          if (liveTurn && typeof payload?.text === 'string') {
            liveTurn.content += payload.text;
            scheduleLiveTurnUpdate();
          }
        } else if (eventName === 'final') {
          commitFinalPayload(payload);
        } else if (eventName === 'error') {
          const msg = String(payload?.error || '生成回复时发生错误');
          throw new Error(msg);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (destroyed) {
          try {
            reader.cancel();
          } catch {
            // ignore
          }
          return;
        }
        if (value) {
          buffer += decoder.decode(value, { stream: !done });
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() || '';
          for (const part of parts) {
            processFrame(part);
          }
        }
        if (done) {
          if (buffer.trim()) processFrame(buffer);
          break;
        }
      }

      // If stream ended cleanly without an explicit final frame
      if (!receivedFinal && liveTurn) {
        const fallbackContent = liveTurn.content.trim();
        const fallbackTrace = liveTurn.toolTrace.map((t) => ({ ...t, running: false }));
        if (fallbackContent || fallbackTrace.length) {
          messages.push({
            id: liveTurn.tempId,
            sessionId: activeSessionId,
            role: 'assistant',
            content: fallbackContent || '已完成处理。',
            blocks: [],
            toolTrace: fallbackTrace,
            createdAt: new Date().toISOString(),
          });
        }
        liveTurn = null;
        renderStream({ autoScroll: true });
      }
    } catch (err) {
      if (destroyed) return;
      if (isAbortError(err)) {
        if (liveTurn) {
          const partial = liveTurn.content.trim();
          if (partial) {
            messages.push({
              id: liveTurn.tempId,
              sessionId: activeSessionId,
              role: 'assistant',
              content: `${partial}\n\n*(已手动停止生成)*`,
              blocks: [],
              toolTrace: liveTurn.toolTrace.map((t) => ({ ...t, running: false })),
              createdAt: new Date().toISOString(),
            });
          }
          liveTurn = null;
        }
        toast('已停止本次生成', 'info', 1800);
        renderStream({ autoScroll: true });
      } else {
        const errMsg = err?.message || '请求影音 AI 失败';
        const partialTrace = liveTurn ? liveTurn.toolTrace.map((t) => ({ ...t, running: false })) : [];
        const partialText = liveTurn?.content?.trim() || '';
        liveTurn = null;
        messages.push({
          id: `err-${Date.now()}`,
          sessionId: activeSessionId,
          role: 'assistant',
          isError: true,
          content: partialText ? `${partialText}\n\n> ⚠️ ${errMsg}` : `⚠️ ${errMsg}`,
          blocks: [],
          toolTrace: partialTrace,
          createdAt: new Date().toISOString(),
        });
        toast(errMsg, 'danger');
        renderStream({ autoScroll: true });
      }
    } finally {
      if (!destroyed) {
        streaming = false;
        streamAbort = null;
        if (liveRafId !== null) {
          cancelAnimationFrame(liveRafId);
          liveRafId = null;
        }
        syncComposerControls();
        renderTopbar();
      }
    }
  }

  async function handleConfirmDecision(msgId, decision) {
    if (destroyed || !msgId || !['approve', 'reject'].includes(decision)) return;
    const prev = confirmStateByMsgId.get(msgId);
    if (prev && (prev.status === 'submitting' || prev.status === 'approved' || prev.status === 'rejected')) {
      return;
    }

    const msgObj = messages.find((m) => String(m.id) === String(msgId));
    const sid = msgObj?.sessionId || activeSessionId;
    if (!sid) {
      toast('缺少当前会话标识，无法提交确认', 'warn');
      return;
    }

    confirmStateByMsgId.set(msgId, { status: 'submitting' });
    renderStream();

    try {
      const data = await apiPost(`${API_BASE}/chat/confirm`, {
        sessionId: sid,
        messageId: msgId,
        decision,
      });
      if (destroyed) return;

      confirmStateByMsgId.set(msgId, {
        status: decision === 'approve' ? 'approved' : 'rejected',
      });
      if (msgObj?.pendingConfirm) {
        msgObj.pendingConfirm.decision = decision === 'approve' ? 'approved' : 'rejected';
      }

      if (data?.receiptMessage) {
        messages.push(data.receiptMessage);
      } else if (decision === 'approve') {
        messages.push({
          id: `receipt-${Date.now()}`,
          sessionId: sid,
          role: 'assistant',
          content: data?.result?.summary || '操作已确认并执行完成。',
          blocks: Array.isArray(data?.result?.blocks) ? data.result.blocks : [],
          toolTrace: [],
          createdAt: new Date().toISOString(),
        });
      }

      toast(decision === 'approve' ? '已确认执行' : '已取消该操作', decision === 'approve' ? 'ok' : 'info');
      renderStream({ autoScroll: true });
      if (decision === 'approve') {
        loadOverview({ silent: true });
        if (activeDrawerKind === 'queue') loadQueue({ silent: true });
      }
    } catch (err) {
      if (destroyed) return;
      confirmStateByMsgId.delete(msgId);
      toast(err?.message || '提交确认结果失败', 'danger');
      renderStream();
    }
  }

  /* ==========================================================================
   * Overview / Queue / Config Background Loaders & Drawers
   * ========================================================================== */
  async function loadOverview({ silent = false } = {}) {
    if (destroyed) return;
    abortSafe(overviewAbort);
    overviewAbort = new AbortController();

    try {
      const data = await apiGet(`${API_BASE}/overview`, { signal: overviewAbort.signal });
      if (destroyed) return;

      overviewLoaded = true;
      configuredAny = Boolean(data?.configuredAny);
      configData = {
        ...DEFAULT_CONFIG,
        ...(data?.config && typeof data.config === 'object' ? data.config : {}),
      };
      if (activeDrawerKind !== 'config') {
        formDraft = { ...configData };
      }
      vaultBindings = data?.vaultBindings && typeof data.vaultBindings === 'object' ? data.vaultBindings : {};
      endpoints = mergeEndpoints(data?.endpoints);
      if (data?.qbSummary && typeof data.qbSummary === 'object') {
        qbSummary = {
          configured: Boolean(data.qbSummary.configured),
          online: Boolean(data.qbSummary.online),
          dlSpeedMbps: Number(data.qbSummary.dlSpeedMbps) || 0,
          upSpeedMbps: Number(data.qbSummary.upSpeedMbps) || 0,
          activeCount: Number(data.qbSummary.activeCount) || 0,
          stalledCount: Number(data.qbSummary.stalledCount) || 0,
          errorCount: Number(data.qbSummary.errorCount) || 0,
          freeDiskGb: Number(data.qbSummary.freeDiskGb) || 0,
          altSpeedEnabled: Boolean(data.qbSummary.altSpeedEnabled),
        };
      }
      subscriptions = Array.isArray(data?.subscriptions) ? data.subscriptions : [];
      queueMpUrl = queueMpUrl || configData.mpUrl || '';
      queueQbUrl = queueQbUrl || configData.qbUrl || '';

      renderTopbar();
      if (!messages.length && !liveTurn && !loadingMessages) {
        renderStream();
      }
      if (activeDrawerKind === 'config') renderConfigDrawerBody();
      if (activeDrawerKind === 'queue') renderQueueDrawerBody();
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      if (!silent) {
        toast(err?.message || '获取影音服务状态失败', 'warn');
      }
    }
  }

  function stopQueuePolling() {
    if (queuePollTimer) {
      clearInterval(queuePollTimer);
      queuePollTimer = null;
    }
  }

  function startQueuePolling() {
    stopQueuePolling();
    queuePollTimer = setInterval(() => {
      if (destroyed || activeDrawerKind !== 'queue' || !activeDrawerBodyEl || !document.body.contains(activeDrawerBodyEl)) {
        stopQueuePolling();
        return;
      }
      if (document.hidden) return;
      if (document.querySelector('#modalHost .modal-backdrop:not(.closing)')) return;
      loadQueue({ silent: true });
    }, QUEUE_POLL_MS);
  }

  async function loadQueue({ silent = false } = {}) {
    if (destroyed) return;
    abortSafe(queueAbort);
    queueAbort = new AbortController();

    if (!silent) {
      queueLoading = true;
      queueError = '';
      renderQueueDrawerBody();
    }

    try {
      const qs = new URLSearchParams();
      qs.set('filter', queueFilter);
      const data = await apiGet(`${API_BASE}/qb/queue?${qs.toString()}`, {
        signal: queueAbort.signal,
      });
      if (destroyed) return;

      if (data?.summary && typeof data.summary === 'object') {
        qbSummary = {
          ...qbSummary,
          configured: Boolean(data.configured ?? qbSummary.configured),
          dlSpeedMbps: Number(data.summary.dlSpeedMbps ?? qbSummary.dlSpeedMbps) || 0,
          upSpeedMbps: Number(data.summary.upSpeedMbps ?? qbSummary.upSpeedMbps) || 0,
          activeCount: Number(data.summary.activeCount ?? qbSummary.activeCount) || 0,
          stalledCount: Number(data.summary.stalledCount ?? qbSummary.stalledCount) || 0,
          errorCount: Number(data.summary.errorCount ?? qbSummary.errorCount) || 0,
          freeDiskGb: Number(data.summary.freeDiskGb ?? qbSummary.freeDiskGb) || 0,
          altSpeedEnabled: Boolean(data.summary.altSpeedEnabled ?? qbSummary.altSpeedEnabled),
        };
      }
      queueItems = Array.isArray(data?.items) ? data.items : [];
      queueMpUrl = String(data?.mpUrl || configData.mpUrl || '');
      queueQbUrl = String(data?.qbUrl || configData.qbUrl || '');
      queueError = '';
      renderTopbar();
    } catch (err) {
      if (isAbortError(err) || destroyed) return;
      queueError = err?.message || '读取 qBittorrent 传输队列失败';
    } finally {
      if (!destroyed) {
        queueLoading = false;
        renderQueueDrawerBody();
      }
    }
  }

  function cleanupActiveDrawer() {
    stopQueuePolling();
    abortSafe(queueAbort);
    if (typeof drawerFallbackUnbind === 'function') {
      drawerFallbackUnbind();
      drawerFallbackUnbind = null;
    }
    activeDrawerKind = null;
    activeDrawerBodyEl = null;
    renderTopbar();
  }

  /* ---- Queue Drawer (qBittorrent + MoviePilot Subscriptions) ---- */
  function renderQueueDrawerBody() {
    if (destroyed || activeDrawerKind !== 'queue' || !activeDrawerBodyEl) return;
    if (!document.body.contains(activeDrawerBodyEl)) {
      cleanupActiveDrawer();
      return;
    }

    const safeQb = safeUrl(queueQbUrl || configData.qbUrl);
    const safeMp = safeUrl(queueMpUrl || configData.mpUrl);

    const filterBtns = [
      { id: 'all', label: '全部' },
      { id: 'downloading', label: '下载中' },
      { id: 'stalled', label: '停滞' },
      { id: 'error', label: '异常' },
      { id: 'paused', label: '已暂停' },
    ]
      .map(
        (f) => `
          <button type="button" class="mh-chip${queueFilter === f.id ? ' is-active' : ''}" data-qd-action="filter" data-filter="${f.id}">
            ${esc(f.label)}
          </button>
        `
      )
      .join('');

    let torrentsHtml = '';
    if (queueLoading && !queueItems.length) {
      torrentsHtml = `<div class="mh-drawer-empty">正在读取 qBittorrent 队列…</div>`;
    } else if (queueError) {
      torrentsHtml = `
        <div class="mh-drawer-empty is-err">
          <div>${esc(queueError)}</div>
          <button type="button" class="btn btn-tonal btn-sm" data-qd-action="refresh">重试</button>
        </div>
      `;
    } else if (!configData.qbUrl) {
      torrentsHtml = `
        <div class="mh-drawer-empty">
          <div>尚未配置 qBittorrent 服务地址</div>
          <button type="button" class="btn btn-primary btn-sm" data-qd-action="goto-config">前往服务接入</button>
        </div>
      `;
    } else if (!queueItems.length) {
      torrentsHtml = `<div class="mh-drawer-empty">当前筛选条件下暂无传输任务</div>`;
    } else {
      torrentsHtml = queueItems
        .map((it, idx) => {
          const st = classifyTorrentState(it.state);
          const pct = Math.min(100, Math.max(0, Number(it.progressPct ?? Math.round((Number(it.progress) || 0) * 100))));
          const hash = String(it.fullHash || it.hash || it.hash8 || '');
          const isBusy = busyHashes.has(hash);
          return `
            <div class="mh-torrent-card">
              <div class="mh-torrent-head">
                <div class="mh-torrent-name" title="${esc(it.name)}">${esc(it.name || hash)}</div>
                <span class="badge ${st.badgeCls}">${esc(st.label)}</span>
              </div>
              <div class="mh-torrent-bar-wrap">
                <div class="mh-torrent-bar">
                  <div class="mh-torrent-bar-fill is-${st.kind}" style="width:${pct}%"></div>
                </div>
                <span class="mh-torrent-pct mono">${pct}%</span>
              </div>
              <div class="mh-torrent-foot">
                <div class="mh-torrent-metrics mono">
                  <span>↓ ${esc(fmtSpeed(it.dlSpeedMbps))}</span>
                  <span>↑ ${esc(fmtSpeed(it.upSpeedMbps))}</span>
                  <span>${esc(it.sizeLabel || fmtGb(it.sizeGb))}</span>
                  ${it.eta >= 0 && pct < 100 ? `<span>ETA ${esc(fmtEta(it.eta))}</span>` : ''}
                </div>
                <div class="mh-torrent-ops">
                  <button
                    type="button"
                    class="mh-icon-btn"
                    data-qd-action="toggle-torrent"
                    data-idx="${idx}"
                    title="${st.isPaused ? '恢复下载' : '暂停下载'}"
                    ${isBusy ? 'disabled' : ''}
                  >
                    ${isBusy ? svgRefresh(13, true) : st.isPaused ? svgPlay(13) : svgPause(13)}
                  </button>
                  <button
                    type="button"
                    class="mh-icon-btn is-danger"
                    data-qd-action="delete-torrent"
                    data-idx="${idx}"
                    title="删除任务"
                    ${isBusy ? 'disabled' : ''}
                  >
                    ${svgTrash(13)}
                  </button>
                </div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    const subsHtml = subscriptions.length
      ? subscriptions
          .map(
            (sub, idx) => `
              <div class="mh-sub-row">
                <div class="mh-sub-info">
                  <div class="mh-sub-title">${esc(sub.name || sub.title || `订阅 #${sub.id}`)}</div>
                  <div class="mh-sub-meta">
                    ${sub.year ? `<span>${esc(sub.year)}</span>` : ''}
                    ${sub.season !== undefined && sub.season !== null && sub.season !== '' ? `<span>S${esc(sub.season)}</span>` : ''}
                    ${sub.state ? `<span class="badge badge-indigo">${esc(sub.state)}</span>` : ''}
                  </div>
                </div>
                <button type="button" class="btn btn-ghost btn-sm text-danger" data-qd-action="cancel-sub" data-idx="${idx}">
                  取消订阅
                </button>
              </div>
            `
          )
          .join('')
      : `<div class="mh-drawer-empty">暂无 MoviePilot 追剧订阅</div>`;

    activeDrawerBodyEl.innerHTML = `
      <div class="mh-drawer-stack">
        <div class="mh-qb-kpi-grid">
          <div class="mh-qb-kpi">
            <span class="mh-qb-kpi-lbl">实时下载</span>
            <strong class="mh-qb-kpi-val mono">${esc(fmtSpeed(qbSummary.dlSpeedMbps))}</strong>
          </div>
          <div class="mh-qb-kpi">
            <span class="mh-qb-kpi-lbl">实时上传</span>
            <strong class="mh-qb-kpi-val mono">${esc(fmtSpeed(qbSummary.upSpeedMbps))}</strong>
          </div>
          <div class="mh-qb-kpi">
            <span class="mh-qb-kpi-lbl">活跃 / 异常</span>
            <strong class="mh-qb-kpi-val mono">${qbSummary.activeCount} / ${(qbSummary.errorCount || 0) + (qbSummary.stalledCount || 0)}</strong>
          </div>
          <div class="mh-qb-kpi">
            <span class="mh-qb-kpi-lbl">剩余磁盘</span>
            <strong class="mh-qb-kpi-val mono">${esc(fmtGb(qbSummary.freeDiskGb))}</strong>
          </div>
        </div>

        <div class="mh-drawer-toolbar">
          <div class="mh-chips">${filterBtns}</div>
          <div class="mh-drawer-toolbar-right">
            <button type="button" class="mh-mini-btn${qbSummary.altSpeedEnabled ? ' is-warn' : ''}" data-qd-action="toggle-alt-speed" ${togglingAltSpeed ? 'disabled' : ''}>
              ${svgGauge(12)}<span>${qbSummary.altSpeedEnabled ? '已限速' : '备用限速'}</span>
            </button>
            <button type="button" class="mh-mini-btn" data-qd-action="refresh" title="刷新队列">
              ${svgRefresh(12, queueLoading)}
            </button>
          </div>
        </div>

        <div class="mh-drawer-section">
          <div class="mh-drawer-sec-head">
            <span>qBittorrent 传输任务（${queueItems.length}）</span>
            <div class="mh-ext-links">
              ${safeQb ? `<a class="mh-ext-link" href="${esc(safeQb)}" target="_blank" rel="noopener noreferrer">qB 后台 ${svgExternal(11)}</a>` : ''}
              ${safeMp ? `<a class="mh-ext-link" href="${esc(safeMp)}" target="_blank" rel="noopener noreferrer">MP 后台 ${svgExternal(11)}</a>` : ''}
            </div>
          </div>
          <div class="mh-torrent-list">${torrentsHtml}</div>
        </div>

        <div class="mh-drawer-section">
          <div class="mh-drawer-sec-head">
            <span>MoviePilot 追剧订阅（${subscriptions.length}）</span>
          </div>
          <div class="mh-sub-list">${subsHtml}</div>
        </div>
      </div>
    `;
  }

  async function handleTorrentToggle(item) {
    const hash = String(item?.fullHash || item?.hash || item?.hash8 || '').trim();
    if (!hash || busyHashes.has(hash)) return;
    const st = classifyTorrentState(item?.state);
    const action = st.isPaused ? 'resume' : 'pause';

    busyHashes.add(hash);
    renderQueueDrawerBody();
    try {
      await apiPost(`${API_BASE}/qb/control`, { action, hashes: [hash] });
      if (destroyed) return;
      toast(action === 'pause' ? '已暂停任务' : '已恢复任务', 'ok');
      await loadQueue({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '队列操作失败', 'danger');
    } finally {
      busyHashes.delete(hash);
      if (!destroyed) renderQueueDrawerBody();
    }
  }

  function openDeleteTorrentModal(item) {
    const hash = String(item?.fullHash || item?.hash || item?.hash8 || '').trim();
    if (!hash) return;
    const name = item?.name || hash;

    openModal({
      title: '删除传输任务',
      subtitle: '请确认是否同时清理磁盘上的本地文件',
      width: 440,
      contentHtml: `
        <div class="mh-modal-desc">
          即将从 qBittorrent 移除任务：<strong>${esc(name)}</strong>
        </div>
        <label class="mh-danger-check" for="mhDeleteFilesChk">
          <input type="checkbox" id="mhDeleteFilesChk" />
          <div>
            <div class="mh-danger-check-title">同时删除本地文件（高危 · 不可恢复）</div>
            <div class="mh-danger-check-sub">勾选后将永久清理磁盘数据；仅移除任务记录请保持未勾选。</div>
          </div>
        </label>
        <div class="mh-modal-foot">
          <button type="button" class="btn btn-tonal" id="mhDelCancelBtn">取消</button>
          <button type="button" class="btn btn-danger" id="mhDelConfirmBtn">确认删除</button>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#mhDelCancelBtn')?.addEventListener('click', () => close());
        const confirmBtn = bodyEl.querySelector('#mhDelConfirmBtn');
        const chk = bodyEl.querySelector('#mhDeleteFilesChk');
        confirmBtn?.addEventListener('click', async () => {
          const deleteFiles = Boolean(chk?.checked);
          confirmBtn.disabled = true;
          confirmBtn.textContent = '删除中…';
          try {
            await apiPost(`${API_BASE}/qb/control`, {
              action: 'delete',
              hashes: [hash],
              deleteFiles,
            });
            close();
            if (!destroyed) {
              toast(deleteFiles ? '已删除任务及本地文件' : '已移除传输任务', 'ok');
              await loadQueue({ silent: true });
            }
          } catch (err) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = '确认删除';
            if (!destroyed) toast(err?.message || '删除任务失败', 'danger');
          }
        });
      },
    });
  }

  async function handleToggleAltSpeed() {
    if (togglingAltSpeed) return;
    togglingAltSpeed = true;
    renderQueueDrawerBody();
    try {
      const res = await apiPost(`${API_BASE}/qb/control`, { action: 'toggle_alt_speed' });
      if (destroyed) return;
      qbSummary.altSpeedEnabled =
        res?.altSpeedEnabled !== undefined ? Boolean(res.altSpeedEnabled) : !qbSummary.altSpeedEnabled;
      toast(qbSummary.altSpeedEnabled ? '已开启 qB 备用限速' : '已关闭 qB 备用限速', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '切换限速模式失败', 'danger');
    } finally {
      togglingAltSpeed = false;
      if (!destroyed) renderQueueDrawerBody();
    }
  }

  async function handleCancelSubscription(sub) {
    if (!sub?.id) return;
    const ok = await confirmAction({
      title: '取消 MoviePilot 追剧订阅',
      message: `确认取消《${sub.name || sub.title || sub.id}》的追剧订阅吗？已入库的本地媒体文件不受影响。`,
      confirmLabel: '确认取消订阅',
      danger: true,
    });
    if (!ok || destroyed) return;

    try {
      await apiPost(`${API_BASE}/mp/subscribe/delete`, { subscribeId: sub.id });
      if (destroyed) return;
      subscriptions = subscriptions.filter((it) => String(it.id) !== String(sub.id));
      toast(`已取消《${sub.name || sub.title || '订阅'}》`, 'ok');
      renderQueueDrawerBody();
    } catch (err) {
      if (!destroyed) toast(err?.message || '取消订阅失败', 'danger');
    }
  }

  function bindDrawerCloseWatcher(bodyEl) {
    const onClosed = () => {
      if (destroyed) return;
      if (activeDrawerBodyEl === bodyEl) {
        cleanupActiveDrawer();
      }
    };
    const closeBtn = document.getElementById('activeDrawerClose');
    const backdrop = document.getElementById('activeDrawerBackdrop');
    closeBtn?.addEventListener('click', onClosed, { once: true });
    backdrop?.addEventListener('click', (ev) => {
      if (ev.target === backdrop) onClosed();
    });
  }

  function openQueueDrawer() {
    sessionPopoverOpen = false;
    stopQueuePolling();
    activeDrawerKind = 'queue';
    renderTopbar();

    openDrawer({
      title: '下载队列与追剧订阅',
      subtitle: '实时同步 qBittorrent 传输任务与 MoviePilot 追剧列表',
      width: 560,
      contentHtml: '<div class="mh-drawer-empty">正在读取队列…</div>',
      onMount(bodyEl) {
        activeDrawerBodyEl = bodyEl;
        bindDrawerCloseWatcher(bodyEl);
        if (typeof drawerFallbackUnbind === 'function') drawerFallbackUnbind();
        drawerFallbackUnbind = attachImageErrorFallback(bodyEl);

        bodyEl.addEventListener('click', (e) => {
          const btn = e.target?.closest?.('[data-qd-action]');
          if (!btn || !bodyEl.contains(btn)) return;
          const act = btn.getAttribute('data-qd-action');
          if (act === 'filter') {
            const f = btn.getAttribute('data-filter') || 'all';
            if (queueFilter !== f) {
              queueFilter = f;
              loadQueue({ silent: false });
            }
          } else if (act === 'refresh') {
            loadQueue({ silent: false });
            loadOverview({ silent: true });
          } else if (act === 'toggle-alt-speed') {
            handleToggleAltSpeed();
          } else if (act === 'toggle-torrent') {
            const idx = Number(btn.getAttribute('data-idx'));
            handleTorrentToggle(queueItems[idx]);
          } else if (act === 'delete-torrent') {
            const idx = Number(btn.getAttribute('data-idx'));
            openDeleteTorrentModal(queueItems[idx]);
          } else if (act === 'cancel-sub') {
            const idx = Number(btn.getAttribute('data-idx'));
            handleCancelSubscription(subscriptions[idx]);
          } else if (act === 'goto-config') {
            openConfigDrawer();
          }
        });

        renderQueueDrawerBody();
        loadQueue({ silent: false });
        startQueuePolling();
      },
    });
  }

  /* ---- Service & Vault Configuration Drawer ---- */
  function renderConfigDrawerBody() {
    if (destroyed || activeDrawerKind !== 'config' || !activeDrawerBodyEl) return;
    if (!document.body.contains(activeDrawerBodyEl)) {
      cleanupActiveDrawer();
      return;
    }

    const endpointCardsHtml = endpoints
      .map((ep) => {
        const st = normalizeEndpointStatus(ep);
        const testing = testingEndpoints.has(ep.id) || testingEndpoints.has('all');
        const iconHtml = ep.iconSlug
          ? `<img src="/i/${esc(ep.iconSlug)}" alt="${esc(ep.name)}" width="16" height="16" data-mh-img="icon" />`
          : ep.id === 'tmdb'
            ? svgFilm(15)
            : svgGlobe(15);
        return `
          <div class="mh-ep-card">
            <div class="mh-ep-top">
              <div class="mh-ep-brand">
                <span class="mh-ep-icon">${iconHtml}</span>
                <div>
                  <div class="mh-ep-name">${esc(ep.name)}</div>
                  <div class="mh-ep-proto">${esc(ep.protocolVersion)}</div>
                </div>
              </div>
              <span class="badge ${st.badgeCls}">${esc(st.label)}</span>
            </div>
            <div class="mh-ep-foot">
              <span class="mh-ep-lat mono">${ep.latencyMs !== null && ep.latencyMs !== undefined ? esc(fmtLatency(ep.latencyMs)) : ep.lastError ? esc(ep.lastError.slice(0, 42)) : '未探测'}</span>
              <button type="button" class="mh-mini-btn" data-cd-action="test-ep" data-endpoint-id="${esc(ep.id)}" ${testing ? 'disabled' : ''}>
                ${svgRefresh(11, testing)}<span>${testing ? '探测中' : '测试'}</span>
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    const providerOptsHtml = WEBSEARCH_PROVIDERS.map(
      (p) => `<option value="${esc(p.value)}"${formDraft.webSearchProvider === p.value ? ' selected' : ''}>${esc(p.label)}</option>`
    ).join('');

    const showSearx = formDraft.webSearchProvider === 'searxng' || formDraft.webSearchProvider === 'auto';
    const showCustomWs = formDraft.webSearchProvider === 'custom';

    const vaultRowsHtml = VAULT_KEY_DEFS.map((v) => {
      const bound = isVaultBound(vaultBindings[v.key]);
      return `
        <div class="mh-vault-row">
          <div class="mh-vault-info">
            <div class="mh-vault-title-row">
              <span class="mh-vault-label">${esc(v.label)}</span>
              <span class="badge ${bound ? 'badge-ok' : 'badge-neutral'}">${bound ? '已绑定' : '未设置'}</span>
            </div>
            <div class="mh-vault-hint">${esc(v.hint)}</div>
          </div>
          <button type="button" class="btn btn-tonal btn-sm" data-cd-action="open-vault" data-secret-key="${esc(v.key)}">
            ${svgKey(12)}<span>${bound ? '更新' : '绑定'}</span>
          </button>
        </div>
      `;
    }).join('');

    activeDrawerBodyEl.innerHTML = `
      <div class="mh-drawer-stack">
        <div class="mh-drawer-section">
          <div class="mh-drawer-sec-head">
            <span>端到端健康与连通性</span>
            <button type="button" class="mh-mini-btn" data-cd-action="test-ep" data-endpoint-id="all" ${testingEndpoints.has('all') ? 'disabled' : ''}>
              ${svgRefresh(12, testingEndpoints.has('all'))}<span>全部探测</span>
            </button>
          </div>
          <div class="mh-ep-grid">${endpointCardsHtml}</div>
        </div>

        <form class="mh-drawer-section mh-cfg-form" id="mhConfigForm">
          <div class="mh-drawer-sec-head">
            <span>内网服务地址与检索层级</span>
          </div>

          <div class="mh-field-grid">
            <label class="mh-field">
              <span class="mh-field-lbl">MoviePilot 地址</span>
              <input class="mh-input" type="url" name="mpUrl" value="${esc(formDraft.mpUrl)}" placeholder="http://192.168.1.10:3000" />
            </label>
            <label class="mh-field">
              <span class="mh-field-lbl">Emby 地址</span>
              <input class="mh-input" type="url" name="embyUrl" value="${esc(formDraft.embyUrl)}" placeholder="http://192.168.1.10:8096" />
            </label>
            <label class="mh-field">
              <span class="mh-field-lbl">qBittorrent WebUI 地址</span>
              <input class="mh-input" type="url" name="qbUrl" value="${esc(formDraft.qbUrl)}" placeholder="http://192.168.1.10:8080" />
            </label>
            <label class="mh-field">
              <span class="mh-field-lbl">qBittorrent 用户名</span>
              <input class="mh-input" type="text" name="qbUsername" value="${esc(formDraft.qbUsername)}" placeholder="admin" />
            </label>
            <label class="mh-field is-full">
              <span class="mh-field-lbl">OpenList / AList 地址（可选）</span>
              <input class="mh-input" type="url" name="openlistUrl" value="${esc(formDraft.openlistUrl)}" placeholder="http://192.168.1.10:5244" />
            </label>
            <label class="mh-field is-full">
              <span class="mh-field-lbl">站外 WebSearch 检索策略（L0 / L1）</span>
              <select class="mh-input" name="webSearchProvider" id="mhCfgWsProvider">${providerOptsHtml}</select>
            </label>
            ${
              showSearx
                ? `
                  <label class="mh-field is-full">
                    <span class="mh-field-lbl">自建 SearXNG 地址（可选）</span>
                    <input class="mh-input" type="url" name="searxngUrl" value="${esc(formDraft.searxngUrl)}" placeholder="http://192.168.1.10:8888" />
                  </label>
                `
                : ''
            }
            ${
              showCustomWs
                ? `
                  <label class="mh-field is-full">
                    <span class="mh-field-lbl">自定义 WebSearch 接口 URL</span>
                    <input class="mh-input" type="url" name="webSearchCustomUrl" value="${esc(formDraft.webSearchCustomUrl)}" placeholder="https://search.example.com/query" />
                  </label>
                `
                : ''
            }
          </div>

          <div class="mh-form-actions">
            <button type="button" class="btn btn-tonal btn-sm" data-cd-action="reset-config" ${savingConfig ? 'disabled' : ''}>还原</button>
            <button type="submit" class="btn btn-primary btn-sm" ${savingConfig ? 'disabled' : ''}>${savingConfig ? '保存中…' : '保存地址配置'}</button>
          </div>
        </form>

        <div class="mh-drawer-section">
          <div class="mh-drawer-sec-head">
            <span>零明文 Vault 密钥托管</span>
            <span class="mh-sec-sub">仅写不回显</span>
          </div>
          <div class="mh-vault-list">${vaultRowsHtml}</div>
        </div>
      </div>
    `;
  }

  async function handleSaveConfig(formEl) {
    if (savingConfig || !formEl) return;
    const fd = new FormData(formEl);
    const payload = {
      mpUrl: String(fd.get('mpUrl') ?? formDraft.mpUrl ?? '').trim(),
      qbUrl: String(fd.get('qbUrl') ?? formDraft.qbUrl ?? '').trim(),
      qbUsername: String(fd.get('qbUsername') ?? formDraft.qbUsername ?? '').trim(),
      embyUrl: String(fd.get('embyUrl') ?? formDraft.embyUrl ?? '').trim(),
      openlistUrl: String(fd.get('openlistUrl') ?? formDraft.openlistUrl ?? '').trim(),
      webSearchProvider: String(fd.get('webSearchProvider') ?? formDraft.webSearchProvider ?? 'auto').trim(),
      searxngUrl: String(fd.get('searxngUrl') ?? formDraft.searxngUrl ?? '').trim(),
      webSearchCustomUrl: String(fd.get('webSearchCustomUrl') ?? formDraft.webSearchCustomUrl ?? '').trim(),
    };
    formDraft = { ...payload };
    savingConfig = true;
    renderConfigDrawerBody();

    try {
      const res = await apiPut(`${API_BASE}/config`, payload);
      if (destroyed) return;
      configData = { ...DEFAULT_CONFIG, ...(res?.config || payload) };
      formDraft = { ...configData };
      toast('服务地址配置已保存', 'ok');
      await loadOverview({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存配置失败', 'danger');
    } finally {
      savingConfig = false;
      if (!destroyed) renderConfigDrawerBody();
    }
  }

  async function handleTestEndpoint(endpointId = 'all') {
    const id = String(endpointId || 'all').toLowerCase();
    if (testingEndpoints.has(id)) return;
    testingEndpoints.add(id);
    renderConfigDrawerBody();

    try {
      const res = await apiPost(`${API_BASE}/config/test`, { endpointId: id });
      if (destroyed) return;
      if (Array.isArray(res?.endpoints)) {
        if (id === 'all') {
          endpoints = mergeEndpoints(res.endpoints);
        } else {
          const map = new Map(endpoints.map((e) => [e.id, e]));
          for (const ep of res.endpoints) {
            if (ep?.id) map.set(String(ep.id).toLowerCase(), { ...(map.get(String(ep.id).toLowerCase()) || {}), ...ep });
          }
          endpoints = mergeEndpoints([...map.values()]);
        }
      }
      renderTopbar();
      toast(id === 'all' ? '全部服务连通性探测完成' : '端点连通性探测完成', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '连通性测试失败', 'danger');
    } finally {
      testingEndpoints.delete(id);
      if (!destroyed) renderConfigDrawerBody();
    }
  }

  function openVaultSecretModal(secretKey) {
    const def = VAULT_KEY_DEFS.find((v) => v.key === secretKey);
    if (!def) return;
    const isBound = isVaultBound(vaultBindings[def.key]);

    openModal({
      title: `绑定 ${def.label}`,
      subtitle: `Vault 键名：vault://${def.key}（加密托管，永不回显明文）`,
      width: 450,
      contentHtml: `
        <p class="mh-modal-desc">${esc(def.hint)}</p>
        <form id="mhVaultForm" class="mh-vault-form">
          <label class="mh-field">
            <span class="mh-field-lbl">${isBound ? '输入新密钥（覆盖原值）' : '输入密钥明文'}</span>
            <input
              type="password"
              id="mhVaultSecretInput"
              class="mh-input mono"
              autocomplete="new-password"
              placeholder="粘贴 API Key / Token / 密码…"
            />
          </label>
          <div class="mh-modal-foot is-split">
            ${
              isBound
                ? `<button type="button" class="btn btn-ghost btn-sm text-danger" id="mhVaultClearBtn">清除绑定</button>`
                : '<span></span>'
            }
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-tonal" id="mhVaultCancelBtn">取消</button>
              <button type="submit" class="btn btn-primary" id="mhVaultSaveBtn">加密保存</button>
            </div>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        const form = bodyEl.querySelector('#mhVaultForm');
        const input = bodyEl.querySelector('#mhVaultSecretInput');
        const saveBtn = bodyEl.querySelector('#mhVaultSaveBtn');
        const clearBtn = bodyEl.querySelector('#mhVaultClearBtn');
        bodyEl.querySelector('#mhVaultCancelBtn')?.addEventListener('click', () => close());
        input?.focus();

        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const val = String(input?.value || '').trim();
          if (!val) {
            toast('请输入密钥内容', 'warn');
            return;
          }
          saveBtn.disabled = true;
          saveBtn.textContent = '保存中…';
          try {
            await apiPost(`${API_BASE}/vault-secret`, { secretKey: def.key, value: val });
            if (input) input.value = '';
            close();
            if (!destroyed) {
              vaultBindings[def.key] = { bound: true };
              toast(`${def.label} 已加密写入 Vault`, 'ok');
              await loadOverview({ silent: true });
            }
          } catch (err) {
            saveBtn.disabled = false;
            saveBtn.textContent = '加密保存';
            if (!destroyed) toast(err?.message || '写入 Vault 失败', 'danger');
          }
        });

        clearBtn?.addEventListener('click', async () => {
          clearBtn.disabled = true;
          try {
            await apiPost(`${API_BASE}/vault-secret`, { secretKey: def.key, clear: true });
            close();
            if (!destroyed) {
              vaultBindings[def.key] = { bound: false };
              toast(`已清除 ${def.label} 绑定`, 'ok');
              await loadOverview({ silent: true });
            }
          } catch (err) {
            clearBtn.disabled = false;
            if (!destroyed) toast(err?.message || '清除密钥失败', 'danger');
          }
        });
      },
    });
  }

  function openConfigDrawer() {
    sessionPopoverOpen = false;
    stopQueuePolling();
    formDraft = { ...configData };
    activeDrawerKind = 'config';
    renderTopbar();

    openDrawer({
      title: '服务接入与密钥托管',
      subtitle: '配置 MoviePilot / qBittorrent / Emby / OpenList 内网地址与零明文 Vault 凭据',
      width: 580,
      contentHtml: '',
      onMount(bodyEl) {
        activeDrawerBodyEl = bodyEl;
        bindDrawerCloseWatcher(bodyEl);
        if (typeof drawerFallbackUnbind === 'function') drawerFallbackUnbind();
        drawerFallbackUnbind = attachImageErrorFallback(bodyEl);

        bodyEl.addEventListener('click', (e) => {
          const btn = e.target?.closest?.('[data-cd-action]');
          if (!btn || !bodyEl.contains(btn)) return;
          const act = btn.getAttribute('data-cd-action');
          if (act === 'test-ep') {
            handleTestEndpoint(btn.getAttribute('data-endpoint-id') || 'all');
          } else if (act === 'reset-config') {
            formDraft = { ...configData };
            toast('已还原为上次保存的地址', 'info');
            renderConfigDrawerBody();
          } else if (act === 'open-vault') {
            openVaultSecretModal(btn.getAttribute('data-secret-key') || '');
          }
        });

        bodyEl.addEventListener('input', (e) => {
          const t = e.target;
          if (t?.form?.id === 'mhConfigForm' && t.name && t.name in formDraft) {
            formDraft[t.name] = t.value;
          }
        });

        bodyEl.addEventListener('change', (e) => {
          const t = e.target;
          if (t?.id === 'mhCfgWsProvider') {
            formDraft.webSearchProvider = t.value;
            renderConfigDrawerBody();
          }
        });

        bodyEl.addEventListener('submit', (e) => {
          if (e.target?.id === 'mhConfigForm') {
            e.preventDefault();
            handleSaveConfig(e.target);
          }
        });

        renderConfigDrawerBody();
      },
    });
  }

  /* ==========================================================================
   * Event Listeners (Zero Inline Handlers)
   * ========================================================================== */
  const onShellClick = (e) => {
    if (destroyed) return;

    // Close session popover if clicked outside its wrap
    if (sessionPopoverOpen && !e.target?.closest?.('.mh-session-wrap')) {
      sessionPopoverOpen = false;
      renderTopbar();
    }

    // Copy fenced code block button
    const copyCodeBtn = e.target?.closest?.('[data-mh-copy-code]');
    if (copyCodeBtn && shellEl.contains(copyCodeBtn)) {
      const codeEl = copyCodeBtn.closest('.mh-code-block')?.querySelector('pre code');
      if (codeEl) copyText(codeEl.textContent || '', '代码已复制');
      return;
    }

    // Direct poster card click -> trigger primary prompt action or inspect in-page
    const posterHit = e.target?.closest?.('.gui-media-poster');
    if (posterHit && streamEl.contains(posterHit) && !e.target?.closest?.('button, a')) {
      const card = posterHit.closest('.gui-media-card');
      const block = card?.closest('.gui-block');
      if (card && block && !block.classList.contains('is-acted')) {
        const primaryBtn =
          card.querySelector('.gui-media-actions button.is-primary:not(:disabled)') ||
          card.querySelector('.gui-media-actions button[data-genui-action="prompt"]:not(:disabled)');
        if (primaryBtn) {
          primaryBtn.click();
          return;
        }
        const title = card.querySelector('.gui-media-title')?.textContent?.trim();
        if (title && !streaming) {
          sendChatMessage(`帮我详细看看《${title}》的评分、全屋库存和可用片源`);
          return;
        }
      }
    }

    const actionEl = e.target?.closest?.('[data-mh-action]');
    if (!actionEl || !shellEl.contains(actionEl)) return;

    const act = actionEl.getAttribute('data-mh-action');
    switch (act) {
      case 'toggle-sessions':
        sessionPopoverOpen = !sessionPopoverOpen;
        renderTopbar();
        break;
      case 'new-session':
        createNewSession();
        break;
      case 'pick-session':
        switchSession(actionEl.getAttribute('data-session-id'));
        break;
      case 'delete-session':
        e.stopPropagation();
        deleteSessionById(actionEl.getAttribute('data-session-id'));
        break;
      case 'open-queue-drawer':
        openQueueDrawer();
        break;
      case 'open-config-drawer':
        openConfigDrawer();
        break;
      case 'starter-chip': {
        const idx = Number(actionEl.getAttribute('data-chip-idx'));
        const chip = STARTER_CHIPS[idx];
        if (chip && !streaming) sendChatMessage(chip.prompt);
        break;
      }
      case 'toggle-trace': {
        const mid = String(actionEl.getAttribute('data-msg-id') || '');
        if (mid) {
          if (expandedTraceMsgIds.has(mid)) expandedTraceMsgIds.delete(mid);
          else expandedTraceMsgIds.add(mid);
          renderStream();
        }
        break;
      }
      case 'confirm-decision': {
        const mid = String(actionEl.getAttribute('data-msg-id') || '');
        const dec = String(actionEl.getAttribute('data-decision') || '');
        handleConfirmDecision(mid, dec);
        break;
      }
      case 'copy-msg': {
        const mid = String(actionEl.getAttribute('data-msg-id') || '');
        const found = messages.find((m) => String(m.id) === mid);
        if (found?.content) copyText(found.content, '已复制回复文本');
        break;
      }
      default:
        break;
    }
  };

  const onDocumentClick = (e) => {
    if (destroyed || !sessionPopoverOpen) return;
    if (!e.target?.closest?.('.mh-session-wrap')) {
      sessionPopoverOpen = false;
      renderTopbar();
    }
  };

  const onDocumentKeydown = (e) => {
    if (destroyed) return;
    if (e.key === 'Escape') {
      if (sessionPopoverOpen) {
        sessionPopoverOpen = false;
        renderTopbar();
      }
      if (activeDrawerKind && !document.querySelector('#modalHost .modal-backdrop:not(.closing)')) {
        cleanupActiveDrawer();
      }
    }
  };

  const onViewportScroll = () => {
    if (destroyed || !viewportEl) return;
    userNearBottom = isViewportNearBottom();
    if (scrollBottomBtn) {
      scrollBottomBtn.hidden = userNearBottom || (!messages.length && !liveTurn);
    }
  };

  const onScrollBottomClick = () => {
    scrollToBottom(true);
  };

  const onComposerInput = () => {
    resizeComposer();
    syncComposerControls();
  };

  const onComposerKeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!streaming && composerInput?.value.trim()) {
        sendChatMessage(composerInput.value);
      }
    }
  };

  const onSendBtnClick = () => {
    if (streaming) {
      stopStreaming();
      return;
    }
    if (composerInput?.value.trim()) {
      sendChatMessage(composerInput.value);
    }
  };

  shellEl.addEventListener('click', onShellClick);
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('keydown', onDocumentKeydown);
  viewportEl.addEventListener('scroll', onViewportScroll, { passive: true });
  scrollBottomBtn.addEventListener('click', onScrollBottomClick);
  composerInput.addEventListener('input', onComposerInput);
  composerInput.addEventListener('keydown', onComposerKeydown);
  sendBtn.addEventListener('click', onSendBtnClick);

  // Initial render & parallel hydration
  renderTopbar();
  renderStream();
  syncComposerControls();

  const initialDraft = String(ctx?.params?.draftText || ctx?.draftText || '').trim();
  if (initialDraft) {
    fillComposer(initialDraft);
  }

  // Hydrate sessions + overview in parallel
  await Promise.allSettled([
    loadSessions({ selectFirstIfNone: true }),
    loadOverview({ silent: true }),
  ]);

  // Subtle background overview poll for live topbar queue/service badges
  overviewPollTimer = setInterval(() => {
    if (destroyed || document.hidden) return;
    loadOverview({ silent: true });
  }, OVERVIEW_POLL_MS);

  const cleanup = () => {
    if (destroyed) return;
    destroyed = true;

    stopQueuePolling();
    if (overviewPollTimer) {
      clearInterval(overviewPollTimer);
      overviewPollTimer = null;
    }
    if (liveRafId !== null) {
      cancelAnimationFrame(liveRafId);
      liveRafId = null;
    }

    abortSafe(streamAbort);
    abortSafe(overviewAbort);
    abortSafe(sessionsAbort);
    abortSafe(messagesAbort);
    abortSafe(queueAbort);

    shellEl.removeEventListener('click', onShellClick);
    document.removeEventListener('click', onDocumentClick);
    window.removeEventListener('keydown', onDocumentKeydown);
    viewportEl.removeEventListener('scroll', onViewportScroll);
    scrollBottomBtn.removeEventListener('click', onScrollBottomClick);
    composerInput.removeEventListener('input', onComposerInput);
    composerInput.removeEventListener('keydown', onComposerKeydown);
    sendBtn.removeEventListener('click', onSendBtnClick);

    unbindGenUi();
    unbindHostImageErrors();
    if (typeof drawerFallbackUnbind === 'function') {
      drawerFallbackUnbind();
      drawerFallbackUnbind = null;
    }
    if (activeDrawerKind) {
      closeDrawer(true);
      activeDrawerKind = null;
      activeDrawerBodyEl = null;
    }
    closeModal(true);

    if (activeCleanupFn === cleanup) {
      activeCleanupFn = null;
    }
  };

  activeCleanupFn = cleanup;
  return cleanup;
}

export async function mount(container, ctx = {}) {
  return renderView(container, ctx);
}

export function unmount() {
  if (typeof activeCleanupFn === 'function') {
    const fn = activeCleanupFn;
    activeCleanupFn = null;
    fn();
  }
}

export { hasInteractiveGenUiBlocks };
