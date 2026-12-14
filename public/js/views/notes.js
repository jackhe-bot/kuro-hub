/**
 * HomeNet Hub — 随手记 (Blinko / flomo Apple Liquid Glass Workbench)
 * Left Rail (272px Sticky): KPI Strip, 16-Week Interactive Writing Heatmap, Status .ios-seg, #Tag Cloud, Export
 * Right Stage: Built-in Top Quick-Capture Composer, IME-Safe Search & View Mode .ios-seg (瀑布流 | 时间流),
 *              Adaptive Masonry Grid / Centered Timeline, Hover-Reveal Card Actions, Smooth Load More,
 *              and Slide-Out Feishu-Grade Rich Document Drawer (createKuroRichEditor).
 */

import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import {
  closeDrawer,
  confirmAction,
  emptyStateHtml,
  esc,
  fmtRelative,
  openDrawer,
  renderViewLoadingStageHtml,
  safeUrl,
  toast,
} from '../components.js';
import { createKuroRichEditor } from '../kuro-rich-editor.js?v=20261208v106';
import {
  downloadAuthedFile,
  fmtNoteDateTime,
  isoToLocalDateTimeValue,
  localDateTimeValueToIso,
  openImageLightbox,
  todayIsoDate,
} from '../personal-utils.js';

const BATCH_SIZE = 24;
const HEATMAP_WEEKS = 16;
const MASONRY_CLAMP_HEIGHT = 280;
const VIEW_MODE_STORAGE_KEY = 'kuro_notes_view_mode';

const MAX_NOTE_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_NOTE_VIDEO_BYTES = 100 * 1024 * 1024;
const ALLOWED_NOTE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const ALLOWED_NOTE_VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']);
const ALLOWED_NOTE_VIDEO_EXT_RE = /\.(mp4|webm|mov|ogv)$/i;
const NOTE_TAG_RE =
  /(^|[\s,，。；;、()（）【】「」>])#([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,23})(?=$|[\s,，。；;、()（）【】「」!?！？])/g;

/* ============================================================================
 * Inline SVG Icons (Every SVG carries explicit width & height)
 * ============================================================================ */
const SVG_SPARK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const SVG_PEN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const SVG_PIN = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>';
const SVG_CLOCK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>';
const SVG_CHECK = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
const SVG_COPY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const SVG_VIDEO = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/></svg>';
const SVG_SEARCH = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
const SVG_HASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/></svg>';
const SVG_IMAGE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>';
const SVG_EXPAND = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
const SVG_MASONRY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>';
const SVG_TIMELINE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1.5"/><circle cx="4" cy="12" r="1.5"/><circle cx="4" cy="18" r="1.5"/></svg>';
const SVG_ARCHIVE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>';
const SVG_RESTORE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
const SVG_TRASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>';
const SVG_CAL = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
const SVG_DOWNLOAD = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

/* ============================================================================
 * Media Helpers & Uploads (Preserved 100% Backend Contract)
 * ============================================================================ */
function isVideoMediaRef(altText = '', url = '') {
  if (/^video:/i.test(String(altText || '').trim())) return true;
  const cleanPath = String(url || '').split(/[?#]/)[0];
  return ALLOWED_NOTE_VIDEO_EXT_RE.test(cleanPath);
}

function renderNoteVideoCardHtml(safeSrc, rawTitle = '') {
  const title =
    String(rawTitle || '')
      .replace(/^video:\s*/i, '')
      .trim() || '视频附件';
  return `<div class="ps-md-video-card" data-note-media-stop="1"><video class="ps-note-video" controls playsinline preload="metadata" src="${esc(safeSrc)}"></video><div class="ps-md-video-caption">${SVG_VIDEO}<span class="truncate">${esc(title)}</span></div></div>`;
}

async function uploadNoteImageFile(file) {
  if (!file) throw new Error('未选择图片文件');
  const mime = String(file.type || '').toLowerCase();
  if (mime && !ALLOWED_NOTE_IMAGE_TYPES.has(mime)) {
    throw new Error('仅支持 PNG、JPEG、WebP 或 GIF 图片');
  }
  if (!mime && file.name && !/\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
    throw new Error('仅支持 PNG、JPEG、WebP 或 GIF 图片');
  }
  if (file.size > MAX_NOTE_IMAGE_BYTES) {
    throw new Error(`图片「${file.name || '未命名'}」超过 8 MB 上限`);
  }

  const form = new FormData();
  const safeName = file.name || `note-image-${Date.now()}.png`;
  form.append('module', 'notes');
  form.append('filename', safeName);
  form.append('file', file, safeName);

  let res;
  try {
    res = await fetch('/api/personal/attachments?module=notes', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      body: form,
    });
  } catch (networkErr) {
    const err = new Error('上传图片失败：无法连接到 Kuro Hub 服务');
    err.cause = networkErr;
    err.status = 0;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } else {
    const text = await res.text().catch(() => '');
    const isHtml = /^\s*<!doctype|^\s*<html/i.test(text);
    data = { message: isHtml ? `图片上传被网关/WAF 拦截 (${res.status})` : text || `上传失败 (${res.status})` };
  }

  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('homenet:unauthorized', { detail: { path: '/api/personal/attachments' } }));
  }

  if (!res.ok) {
    const err = new Error((data && (data.error || data.message)) || `上传图片失败 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  const url = data?.attachment?.url;
  if (!url) throw new Error('上传成功但未返回附件地址');
  return url;
}

async function uploadNoteVideoFile(file) {
  if (!file) throw new Error('未选择视频文件');
  const mime = String(file.type || '').toLowerCase();
  if (mime && !ALLOWED_NOTE_VIDEO_TYPES.has(mime) && !ALLOWED_NOTE_VIDEO_EXT_RE.test(file.name || '')) {
    throw new Error('仅支持 MP4、WebM、MOV 或 OGV 视频格式');
  }
  if (!mime && !ALLOWED_NOTE_VIDEO_EXT_RE.test(file.name || '')) {
    throw new Error('仅支持 MP4、WebM、MOV 或 OGV 视频格式');
  }
  if (file.size > MAX_NOTE_VIDEO_BYTES) {
    throw new Error(`视频「${file.name || '未命名'}」超过 100 MB 上限`);
  }

  const form = new FormData();
  const safeName = file.name || `note-video-${Date.now()}.mp4`;
  form.append('module', 'notes');
  form.append('filename', safeName);
  form.append('file', file, safeName);

  let res;
  try {
    res = await fetch('/api/personal/attachments?module=notes', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      body: form,
    });
  } catch (networkErr) {
    const err = new Error('上传视频失败：无法连接到 Kuro Hub 服务');
    err.cause = networkErr;
    err.status = 0;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } else {
    const text = await res.text().catch(() => '');
    const isHtml = /^\s*<!doctype|^\s*<html/i.test(text);
    data = { message: isHtml ? `视频上传被网关/WAF 拦截 (${res.status})` : text || `上传失败 (${res.status})` };
  }

  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('homenet:unauthorized', { detail: { path: '/api/personal/attachments' } }));
  }

  if (!res.ok) {
    const err = new Error((data && (data.error || data.message)) || `上传视频失败 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  const url = data?.attachment?.url;
  if (!url) throw new Error('上传成功但未返回视频地址');
  return {
    url,
    title: data?.attachment?.filename || safeName,
  };
}

/* ============================================================================
 * Safe Markdown Renderer (Zero XSS, Preserved Full GFM & Media Support)
 * ============================================================================ */
function sanitizeNoteLinkUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) return '';
  if (/^mailto:/i.test(trimmed)) {
    const addr = trimmed.slice(7);
    if (/^[^\s<>'"()]+@[^\s<>'"()]+\.[^\s<>'"()]+$/.test(addr)) {
      return `mailto:${addr}`;
    }
    return '';
  }
  return safeUrl(trimmed);
}

function sanitizeNoteImageUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || /[\x00-\x1f\x7f\s\\]/.test(trimmed)) return '';
  if (trimmed.startsWith('/api/') || trimmed.startsWith('/i/')) {
    if (trimmed.startsWith('//') || trimmed.includes('..')) return '';
    return trimmed;
  }
  return safeUrl(trimmed);
}

function extractInlineCodeSpans(input, inlineCodes) {
  let out = '';
  let i = 0;
  const n = input.length;
  while (i < n) {
    if (input[i] === '`') {
      let tickLen = 1;
      while (i + tickLen < n && input[i + tickLen] === '`') tickLen++;
      if (tickLen <= 2) {
        const delim = '`'.repeat(tickLen);
        let closeIdx = input.indexOf(delim, i + tickLen);
        while (closeIdx !== -1) {
          const prevOk = input[closeIdx - 1] !== '`';
          const nextOk = input[closeIdx + tickLen] !== '`';
          if (prevOk && nextOk) break;
          closeIdx = input.indexOf(delim, closeIdx + 1);
        }
        if (closeIdx !== -1) {
          let codeBody = input.slice(i + tickLen, closeIdx);
          if (codeBody.length >= 2 && codeBody.startsWith(' ') && codeBody.endsWith(' ') && codeBody.trim()) {
            codeBody = codeBody.slice(1, -1);
          }
          if (codeBody.length > 0) {
            const idx = inlineCodes.length;
            inlineCodes.push(`<code class="ps-md-inline-code">${esc(codeBody)}</code>`);
            out += `\u0000IC${idx}\u0000`;
            i = closeIdx + tickLen;
            continue;
          }
        }
      }
      out += input.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }
    out += input[i];
    i++;
  }
  return out;
}

function applyInlineEmphasis(escapedText) {
  let s = escapedText;
  s = s.replace(/==([^\s=](?:[^\n=]*?[^\s=])?)==/g, '<mark class="ps-md-mark">$1</mark>');
  s = s.replace(/\+\+([^\s+](?:[^\n+]*?[^\s+])?)\+\+/g, '<u class="ps-md-u">$1</u>');
  s = s.replace(/\*\*\*([^\s*](?:[^\n*]*?[^\s*])?)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^\s*](?:[^\n*]*?[^\s*])?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~([^\s~](?:[^\n~]*?[^\s~])?)~~/g, '<del class="ps-md-del">$1</del>');
  s = s.replace(/(^|[^*])\*([^\s*](?:[^\n*]*?[^\s*])?)\*(?!\*)/g, '$1<em>$2</em>');
  return s;
}

function renderNoteInline(rawText) {
  const clean = String(rawText || '').replace(/\u0000/g, '');
  if (!clean) return '';

  const inlineCodes = [];
  const inlineImages = [];
  const links = [];
  const autoLinks = [];

  let work = extractInlineCodeSpans(clean, inlineCodes);

  work = work.replace(
    /!\[([^\[\]\n]*)\]\(([^\s()\n]+(?:\([^\s()\n]*\)[^\s()\n]*)*)(?:[ \t]+"[^"\n]*")?\)/g,
    (full, alt, rawUrl) => {
      const safeSrc = sanitizeNoteImageUrl(rawUrl);
      if (!safeSrc) return full;
      const altText = String(alt || '').trim();
      const idx = inlineImages.length;
      if (isVideoMediaRef(altText, safeSrc)) {
        inlineImages.push(renderNoteVideoCardHtml(safeSrc, altText));
      } else {
        inlineImages.push(
          `<button type="button" class="ps-md-inline-img-btn" data-md-img-src="${esc(safeSrc)}" aria-label="${esc(
            altText ? `查看大图：${altText}` : '查看大图'
          )}"><img class="ps-md-inline-img" src="${esc(safeSrc)}" alt="${esc(altText || '正文图片')}" loading="lazy" /></button>`
        );
      }
      return `\u0000IM${idx}\u0000`;
    }
  );

  work = work.replace(
    /\[([^\[\]\n]+)\]\(([^\s()\n]+(?:\([^\s()\n]*\)[^\s()\n]*)*)\)/g,
    (full, label, rawUrl) => {
      const safeHref = sanitizeNoteLinkUrl(rawUrl);
      if (!safeHref) return full;
      const renderedLabel = applyInlineEmphasis(esc(label));
      const idx = links.length;
      links.push(
        `<a class="ps-md-link" href="${esc(safeHref)}" target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`
      );
      return `\u0000LK${idx}\u0000`;
    }
  );

  work = work.replace(
    /<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi,
    (full, rawUrl) => {
      const safeHref = sanitizeNoteLinkUrl(rawUrl);
      if (!safeHref) return full;
      const displayLabel = rawUrl.replace(/^mailto:/i, '');
      const idx = links.length;
      links.push(
        `<a class="ps-md-link" href="${esc(safeHref)}" target="_blank" rel="noopener noreferrer">${esc(displayLabel)}</a>`
      );
      return `\u0000LK${idx}\u0000`;
    }
  );

  let html = esc(work);

  html = html.replace(
    /(^|[\s(（【「>])(https?:\/\/(?:(?!&(?:lt|gt|quot|#39);)[^\s（）【】「」])+)/g,
    (full, prefix, rawMatch) => {
      let urlPart = rawMatch;
      let suffix = '';
      while (urlPart.length > 8) {
        const lastCh = urlPart[urlPart.length - 1];
        if (/[.,;:!?。，；：！？'"】」>]/.test(lastCh)) {
          suffix = lastCh + suffix;
          urlPart = urlPart.slice(0, -1);
          continue;
        }
        if (lastCh === ')') {
          const opens = (urlPart.match(/\(/g) || []).length;
          const closes = (urlPart.match(/\)/g) || []).length;
          if (closes > opens) {
            suffix = lastCh + suffix;
            urlPart = urlPart.slice(0, -1);
            continue;
          }
        }
        break;
      }
      const unescapedForCheck = urlPart.replace(/&amp;/g, '&');
      const safeHref = sanitizeNoteLinkUrl(unescapedForCheck);
      if (!safeHref) return full;
      const idx = autoLinks.length;
      autoLinks.push(
        `<a class="ps-md-link" href="${esc(safeHref)}" target="_blank" rel="noopener noreferrer">${esc(unescapedForCheck)}</a>`
      );
      return `${prefix}\u0000AL${idx}\u0000${suffix}`;
    }
  );

  html = applyInlineEmphasis(html);

  html = html.replace(
    /(^|[\s,，。；;、()（）【】「」>])#([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,23})(?=$|[\s,，。；;、()（）【】「」!?！？<])/g,
    (full, prefix, tag) => {
      if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(tag)) {
        return full;
      }
      return `${prefix}<button type="button" class="hn-hash-label is-tag ps-md-tag" data-note-tag="${tag}" title="按 #${tag} 筛选随手记"><span class="hn-hash-mark">#</span>${tag}</button>`;
    }
  );

  if (autoLinks.length) {
    html = html.replace(/\u0000AL(\d+)\u0000/g, (_, idx) => autoLinks[Number(idx)] || '');
  }
  if (links.length) {
    html = html.replace(/\u0000LK(\d+)\u0000/g, (_, idx) => links[Number(idx)] || '');
  }
  if (inlineImages.length) {
    html = html.replace(/\u0000IM(\d+)\u0000/g, (_, idx) => inlineImages[Number(idx)] || '');
  }
  if (inlineCodes.length) {
    html = html.replace(/\u0000IC(\d+)\u0000/g, (_, idx) => inlineCodes[Number(idx)] || '');
  }

  return html;
}

function parseMdTableRow(line) {
  let trimmed = String(line || '').trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseMdTableSeparator(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.includes('|')) return null;
  const cells = parseMdTableRow(trimmed);
  if (!cells.length) return null;
  const aligns = [];
  for (const c of cells) {
    if (!/^:?-{3,}:?$/.test(c)) return null;
    if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
    else if (c.endsWith(':')) aligns.push('right');
    else if (c.startsWith(':')) aligns.push('left');
    else aligns.push('');
  }
  return aligns;
}

function isMdHrLine(line) {
  return /^[ \t]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
}

function matchMdFenceOpen(line) {
  return /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([A-Za-z0-9_+#.-]{0,32})[ \t]*$/.exec(line);
}

function isMdBlockStarter(lines, idx) {
  const line = lines[idx];
  if (line === undefined) return false;
  if (!line.trim()) return true;
  if (matchMdFenceOpen(line)) return true;
  if (/^[ \t]{0,3}#{1,4}[ \t]+\S/.test(line)) return true;
  if (isMdHrLine(line)) return true;
  if (/^[ \t]{0,3}>/.test(line)) return true;
  if (/^[ \t]*[-*+][ \t]+/.test(line)) return true;
  if (/^[ \t]*\d+\.[ \t]+/.test(line)) return true;
  if (line.includes('|') && idx + 1 < lines.length && parseMdTableSeparator(lines[idx + 1])) return true;
  return false;
}

function renderMdBlocks(lines, depth = 0) {
  const blocks = [];
  let i = 0;
  const total = lines.length;

  while (i < total) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const fenceOpen = matchMdFenceOpen(line);
    if (fenceOpen) {
      const fenceChar = fenceOpen[1][0];
      const fenceLen = fenceOpen[1].length;
      const lang = fenceOpen[2] || '';
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      const codeLines = [];
      i++;
      while (i < total && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < total && closeRe.test(lines[i])) i++;
      const codeText = codeLines.join('\n').replace(/^\n+|\n+$/g, '');
      const langLabel = lang ? esc(lang) : 'CODE';
      blocks.push(
        `<div class="ps-md-code-block"><div class="ps-md-code-head"><span class="ps-md-code-lang">${langLabel}</span><button type="button" class="ps-md-code-copy" data-md-copy-code aria-label="复制代码">${SVG_COPY}<span>复制</span></button></div><pre class="ps-md-code-pre"><code>${esc(codeText)}</code></pre></div>`
      );
      continue;
    }

    const headingMatch = /^[ \t]{0,3}(#{1,4})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(`<h${level} class="ps-md-h${level}">${renderNoteInline(headingMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    if (isMdHrLine(line)) {
      blocks.push('<hr class="ps-md-hr" />');
      i++;
      continue;
    }

    if (/^[ \t]{0,3}>/.test(line)) {
      const quoteLines = [];
      while (i < total && /^[ \t]{0,3}>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^[ \t]{0,3}>[ \t]?/, ''));
        i++;
      }
      const innerHtml =
        depth < 4
          ? renderMdBlocks(quoteLines, depth + 1)
          : `<p class="ps-md-p">${quoteLines.map((l) => renderNoteInline(l)).join('<br />')}</p>`;
      blocks.push(`<blockquote class="ps-md-quote">${innerHtml}</blockquote>`);
      continue;
    }

    if (line.includes('|') && i + 1 < total) {
      const aligns = parseMdTableSeparator(lines[i + 1]);
      if (aligns) {
        const headers = parseMdTableRow(line);
        const colCount = Math.max(headers.length, aligns.length);
        i += 2;
        const bodyRows = [];
        while (i < total && lines[i].trim() && lines[i].includes('|')) {
          if (matchMdFenceOpen(lines[i]) || isMdHrLine(lines[i]) || /^[ \t]{0,3}>/.test(lines[i])) break;
          bodyRows.push(parseMdTableRow(lines[i]));
          i++;
        }
        const thHtml = Array.from({ length: colCount }, (_, c) => {
          const alignStyle = aligns[c] ? ` style="text-align:${aligns[c]};"` : '';
          const cellInner = renderNoteInline(headers[c] || '');
          return `<th${alignStyle}>${cellInner || '&nbsp;'}</th>`;
        }).join('');
        const trsHtml = bodyRows
          .map((row) => {
            const tds = Array.from({ length: colCount }, (_, c) => {
              const alignStyle = aligns[c] ? ` style="text-align:${aligns[c]};"` : '';
              const cellInner = renderNoteInline(row[c] || '');
              return `<td${alignStyle}>${cellInner || '&nbsp;'}</td>`;
            }).join('');
            return `<tr>${tds}</tr>`;
          })
          .join('');
        blocks.push(
          `<div class="ps-md-table-wrap"><table class="ps-md-table"><thead><tr>${thHtml}</tr></thead>${
            trsHtml ? `<tbody>${trsHtml}</tbody>` : ''
          }</table></div>`
        );
        continue;
      }
    }

    if (/^[ \t]*[-*+][ \t]+/.test(line)) {
      const baseIndent = (line.match(/^([ \t]*)/)?.[1] || '').replace(/\t/g, '  ').length;
      const items = [];
      let allTasks = true;
      const isTaskLine = (raw) => /^[ \t]*[-*+][ \t]+\[([ xX])\](?:[ \t]+.*)?$/.test(raw);
      const firstIsTask = isTaskLine(line);
      while (i < total) {
        if (!lines[i].trim()) {
          if (firstIsTask && i + 1 < total && isTaskLine(lines[i + 1])) {
            i++;
            continue;
          }
          break;
        }
        if (isMdHrLine(lines[i])) break;
        const mUl = /^([ \t]*)[-*+][ \t]+(.*)$/.exec(lines[i]);
        const mOl = /^([ \t]*)\d+\.[ \t]+(.*)$/.exec(lines[i]);
        if (!mUl && !mOl) break;
        const curIndent = ((mUl ? mUl[1] : mOl[1]) || '').replace(/\t/g, '  ').length;
        if (curIndent > baseIndent && items.length > 0) {
          const subLines = [];
          while (i < total) {
            if (!lines[i].trim()) break;
            const subIndent = (lines[i].match(/^([ \t]*)/)?.[1] || '').replace(/\t/g, '  ').length;
            if (subIndent <= baseIndent) break;
            subLines.push(lines[i].replace(/^\t/, '  ').slice(Math.min(subIndent, baseIndent + 2)));
            i++;
          }
          const subHtml = depth < 4 ? renderMdBlocks(subLines, depth + 1) : '';
          if (subHtml) {
            items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, `${subHtml}</li>`);
          }
          continue;
        }
        if (!mUl || curIndent < baseIndent) break;
        const content = mUl[2] || '';
        const taskMatch = /^\[([ xX])\](?:[ \t]+(.*))?$/.exec(content);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === 'x';
          const text = taskMatch[2] || '';
          items.push(
            `<li class="ps-md-task ${checked ? 'is-checked' : ''}"><span class="ps-md-checkbox ${
              checked ? 'is-checked' : ''
            }" aria-hidden="true">${checked ? SVG_CHECK : ''}</span><span class="ps-md-task-text">${renderNoteInline(
              text
            )}</span></li>`
          );
        } else {
          allTasks = false;
          items.push(`<li>${renderNoteInline(content)}</li>`);
        }
        i++;
      }
      blocks.push(`<ul class="ps-md-ul${allTasks ? ' is-task-list' : ''}">${items.join('')}</ul>`);
      continue;
    }

    const olFirst = /^([ \t]*)(\d+)\.[ \t]+(.*)$/.exec(line);
    if (olFirst) {
      const baseIndent = (olFirst[1] || '').replace(/\t/g, '  ').length;
      const startNum = Number(olFirst[2]) || 1;
      const items = [];
      while (i < total) {
        if (!lines[i].trim()) break;
        const mOl = /^([ \t]*)\d+\.[ \t]+(.*)$/.exec(lines[i]);
        const mUl = !isMdHrLine(lines[i]) ? /^([ \t]*)[-*+][ \t]+(.*)$/.exec(lines[i]) : null;
        if (!mOl && !mUl) break;
        const curIndent = ((mOl ? mOl[1] : mUl[1]) || '').replace(/\t/g, '  ').length;
        if (curIndent > baseIndent && items.length > 0) {
          const subLines = [];
          while (i < total) {
            if (!lines[i].trim()) break;
            const subIndent = (lines[i].match(/^([ \t]*)/)?.[1] || '').replace(/\t/g, '  ').length;
            if (subIndent <= baseIndent) break;
            subLines.push(lines[i].replace(/^\t/, '  ').slice(Math.min(subIndent, baseIndent + 2)));
            i++;
          }
          const subHtml = depth < 4 ? renderMdBlocks(subLines, depth + 1) : '';
          if (subHtml) {
            items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, `${subHtml}</li>`);
          }
          continue;
        }
        if (!mOl || curIndent < baseIndent) break;
        items.push(`<li>${renderNoteInline(mOl[2] || '')}</li>`);
        i++;
      }
      const startAttr = startNum !== 1 ? ` start="${startNum}"` : '';
      blocks.push(`<ol class="ps-md-ol"${startAttr}>${items.join('')}</ol>`);
      continue;
    }

    const paraLines = [];
    while (i < total && lines[i].trim() && (paraLines.length === 0 || !isMdBlockStarter(lines, i))) {
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length) {
      const isMediaOnly = paraLines.every((l) =>
        /^[ \t]*(?:!\[[^\[\]\n]*\]\([^\s()\n]+(?:\([^\s()\n]*\)[^\s()\n]*)*(?:[ \t]+"[^"\n]*")?\)[ \t]*)+$/.test(l)
      );
      const hasVideoLine = paraLines.some(
        (l) => /!\[video:/i.test(l) || /\.(mp4|webm|mov|ogv)(?:[?#][^\s)]*)?\)/i.test(l)
      );
      if (isMediaOnly && hasVideoLine) {
        blocks.push(`<div class="ps-md-media-block">${paraLines.map((l) => renderNoteInline(l)).join('')}</div>`);
      } else {
        blocks.push(
          `<p class="ps-md-p${isMediaOnly ? ' is-img-only' : ''}">${paraLines.map((l) => renderNoteInline(l)).join(isMediaOnly ? '' : '<br />')}</p>`
        );
      }
    }
  }

  return blocks.join('');
}

function renderNoteMarkdown(raw) {
  const normalized = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';
  return renderMdBlocks(normalized.split('\n'), 0);
}

/* ============================================================================
 * Tag Extraction & 16-Week flomo Heatmap Helpers
 * ============================================================================ */
function extractTagsFromNote(note) {
  const raw = `${note?.title || ''}\n${note?.body || ''}`
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');
  const seen = new Set();
  const list = [];
  NOTE_TAG_RE.lastIndex = 0;
  let m;
  while ((m = NOTE_TAG_RE.exec(raw)) !== null) {
    const tag = m[2];
    if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(tag)) continue;
    if (!seen.has(tag)) {
      seen.add(tag);
      list.push(tag);
    }
  }
  return list;
}

function extractTagCountsFromNotes(noteList) {
  const counts = new Map();
  for (const note of Array.isArray(noteList) ? noteList : []) {
    const tags = extractTagsFromNote(note);
    for (const tag of tags) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return Array.from(counts.entries()).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0], 'zh-CN');
  });
}

function formatLocalIsoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function heatmapLevelForCount(cnt) {
  const n = Number(cnt || 0);
  if (n <= 0) return 0;
  if (n === 1) return 1;
  if (n === 2) return 2;
  if (n <= 4) return 3;
  return 4;
}

function buildHeatmapGridData(calendarCounts = {}, weeks = HEATMAP_WEEKS) {
  const todayStr = todayIsoDate();
  const [ty, tm, td] = todayStr.split('-').map(Number);
  const todayDate = new Date(ty, tm - 1, td);
  // Monday = 0 ... Sunday = 6
  const todayDow = (todayDate.getDay() + 6) % 7;
  // End on Sunday of the current week so 7 rows align cleanly Mon-Sun
  const endSunday = new Date(ty, tm - 1, td + (6 - todayDow));
  const totalDays = weeks * 7;
  const startMonday = new Date(endSunday.getFullYear(), endSunday.getMonth(), endSunday.getDate() - (totalDays - 1));

  const cells = [];
  const monthLabels = new Array(weeks).fill('');
  let lastMonthLabeledCol = -99;

  for (let col = 0; col < weeks; col++) {
    let colMonthStart = null;
    for (let row = 0; row < 7; row++) {
      const d = new Date(startMonday.getFullYear(), startMonday.getMonth(), startMonday.getDate() + col * 7 + row);
      const iso = formatLocalIsoDate(d);
      const isFuture = iso > todayStr;
      const count = isFuture ? 0 : Number(calendarCounts[iso] || 0);
      cells.push({
        iso,
        count,
        level: heatmapLevelForCount(count),
        isToday: iso === todayStr,
        isFuture,
        col,
        row,
      });
      if (d.getDate() === 1) {
        colMonthStart = d.getMonth() + 1;
      }
    }
    if (col === 0) {
      const firstDate = new Date(startMonday.getFullYear(), startMonday.getMonth(), startMonday.getDate());
      monthLabels[col] = `${firstDate.getMonth() + 1}月`;
      lastMonthLabeledCol = col;
    } else if (colMonthStart !== null && col - lastMonthLabeledCol >= 2) {
      monthLabels[col] = `${colMonthStart}月`;
      lastMonthLabeledCol = col;
    }
  }

  return { cells, monthLabels };
}

/* ============================================================================
 * Clipboard & Code Copy Utilities
 * ============================================================================ */
async function copyTextSafe(text) {
  const str = String(text ?? '');
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch {
      // Fallback below for non-HTTPS LAN environments
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function bindMdCodeCopyButtons(containerEl) {
  if (!containerEl) return;
  containerEl.querySelectorAll('[data-md-copy-code]').forEach((btn) => {
    if (btn.dataset.copyBound === '1') return;
    btn.dataset.copyBound = '1';
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const block = btn.closest('.ps-md-code-block');
      const codeEl = block?.querySelector('pre code');
      const codeText = codeEl ? codeEl.textContent || '' : '';
      const ok = await copyTextSafe(codeText);
      if (ok) {
        toast('已复制代码', 'ok');
        const labelEl = btn.querySelector('span');
        btn.classList.add('is-copied');
        if (labelEl) labelEl.textContent = '已复制';
        clearTimeout(btn._copyTimer);
        btn._copyTimer = setTimeout(() => {
          btn.classList.remove('is-copied');
          if (labelEl) labelEl.textContent = '复制';
        }, 1600);
      } else {
        toast('复制失败，请手动选择复制', 'warn');
      }
    });
  });
}

function readStoredViewMode() {
  try {
    const v = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (v === 'timeline' || v === 'masonry') return v;
  } catch {
    // ignore storage restriction
  }
  return 'masonry';
}

function saveStoredViewMode(mode) {
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage restriction
  }
}

/* ============================================================================
 * Main View Controller
 * ============================================================================ */
export async function renderView(hostEl, ctx) {
  let destroyed = false;
  let reqSeq = 0;
  let metaSeq = 0;
  let searchTimer = null;
  let activeEditorCleanup = null;
  let masonryResizeObserver = null;
  let outsideClickHandler = null;

  // Query & UI state
  let searchText = '';
  let activeTag = '';
  let selectedDate = '';
  let statusFilter = 'active'; // active | archived
  let viewMode = readStoredViewMode(); // masonry | timeline
  let isSearchComposing = false;
  let currentMasonryCols = 2;
  const expandedNoteIds = new Set();

  // Feed data
  let loading = true;
  let loadingMore = false;
  let loadError = '';
  let notes = [];
  let totalCount = 0;
  let archivedCount = 0;

  // Left-rail overview state (preserved stably while searching or filtering a single date/tag)
  let railTotalNotes = 0;
  let railCalendarCounts = {};
  let railTagEntries = []; // Array<[tag, count]>

  // Inline quick-capture composer state
  let composerTitle = '';
  let composerBody = '';
  let composerLocation = '';
  let composerLocationVisible = false;
  let composerAttachments = []; // Array<{ kind: 'image' | 'video', url: string, name: string }>
  let composerUploading = 0;
  let composerSaving = false;
  let tagPickerOpen = false;

  // Slide-out rich document drawer unpublished draft
  let draftTitle = '';
  let draftBody = '';
  let draftLocation = '';
  let draftOccurredAt = '';

  function cleanupActiveEditor() {
    if (typeof activeEditorCleanup === 'function') {
      const fn = activeEditorCleanup;
      activeEditorCleanup = null;
      try {
        fn();
      } catch {
        // ignore cleanup errors
      }
    }
  }

  function hasActiveFilters() {
    return Boolean(searchText.trim() || activeTag || selectedDate);
  }

  function computeMasonryColumns(widthPx) {
    const w = Number(widthPx) || 0;
    if (w >= 920) return 3;
    if (w >= 540) return 2;
    return 1;
  }

  function composeBodyWithAttachments(rawBody, attachments) {
    const base = String(rawBody || '').trimEnd();
    if (!attachments.length) return base;
    const mediaLines = attachments.map((att) =>
      att.kind === 'video' ? `![video:${att.name || '视频'}](${att.url})` : `![${att.name || '图片'}](${att.url})`
    );
    return base ? `${base}\n\n${mediaLines.join('\n')}` : mediaLines.join('\n');
  }

  /* --------------------------------------------------------------------------
   * Data Fetching (Feed + Rail Overview + Progressive Load More)
   * -------------------------------------------------------------------------- */
  async function refreshRailMetaForStatus(targetStatus = statusFilter) {
    const seq = ++metaSeq;
    try {
      const res = await apiGet(`/api/personal/notes?status=${encodeURIComponent(targetStatus)}&limit=200&offset=0`);
      if (destroyed || seq !== metaSeq || targetStatus !== statusFilter) return;
      railTotalNotes = Number(res?.total || 0);
      archivedCount = Number(res?.archivedCount || 0);
      railCalendarCounts = res?.calendarCounts && typeof res.calendarCounts === 'object' ? res.calendarCounts : {};
      railTagEntries = extractTagCountsFromNotes(Array.isArray(res?.notes) ? res.notes : []);
      if (targetStatus === 'active') {
        ctx?.store?.set?.({ personalNotesSummary: { total: railTotalNotes } });
      }
      renderRailDynamic();
      renderTagPickerPopover();
    } catch {
      // ignore background meta refresh error
    }
  }

  async function fetchNotes({ silent = false, append = false, refreshRail = false } = {}) {
    const seq = ++reqSeq;
    const isUnfiltered = !searchText.trim() && !activeTag && !selectedDate;
    const bothSearchAndTag = Boolean(searchText.trim() && activeTag);

    if (append) {
      loadingMore = true;
      renderLoadMoreFooter();
    } else if (!silent) {
      loading = true;
      loadError = '';
      renderFeed();
    }

    try {
      const params = new URLSearchParams({
        status: statusFilter,
        limit: String(bothSearchAndTag ? 200 : BATCH_SIZE),
        offset: String(append && !bothSearchAndTag ? notes.length : 0),
      });

      const effectiveQuery = activeTag ? `#${activeTag}` : searchText.trim();
      if (effectiveQuery) params.set('q', effectiveQuery);
      if (selectedDate) params.set('date', selectedDate);

      const res = await apiGet(`/api/personal/notes?${params.toString()}`);
      if (destroyed || seq !== reqSeq) return;

      archivedCount = Number(res?.archivedCount || 0);
      let fetched = Array.isArray(res?.notes) ? res.notes : [];
      let nextTotal = Number(res?.total || 0);

      // If both #tag and free-text search are active simultaneously, apply client refinement cleanly
      if (bothSearchAndTag) {
        const kw = searchText.trim().toLowerCase();
        fetched = fetched.filter((n) => {
          const hay = `${n.title || ''}\n${n.body || ''}\n${n.location || ''}`.toLowerCase();
          return hay.includes(kw);
        });
        nextTotal = fetched.length;
      }

      if (append && !bothSearchAndTag) {
        const seen = new Set(notes.map((x) => x.id));
        for (const item of fetched) {
          if (!seen.has(item.id)) {
            notes.push(item);
            seen.add(item.id);
          }
        }
      } else {
        notes = fetched;
      }
      totalCount = nextTotal;

      // Sync rail overview from unfiltered fetch with zero extra requests when total <= loaded
      if (isUnfiltered) {
        railTotalNotes = nextTotal;
        railCalendarCounts = res?.calendarCounts && typeof res.calendarCounts === 'object' ? res.calendarCounts : {};
        if (nextTotal <= notes.length) {
          railTagEntries = extractTagCountsFromNotes(notes);
        } else if (refreshRail || !railTagEntries.length) {
          refreshRailMetaForStatus(statusFilter);
        }
        if (statusFilter === 'active') {
          ctx?.store?.set?.({ personalNotesSummary: { total: railTotalNotes } });
        }
      } else if (refreshRail) {
        refreshRailMetaForStatus(statusFilter);
      }

      loading = false;
      loadingMore = false;
      loadError = '';
      renderRailDynamic();
      renderToolbarDynamic();
      renderFeed();
      renderTagPickerPopover();
    } catch (err) {
      if (destroyed || seq !== reqSeq) return;
      loading = false;
      loadingMore = false;
      loadError = err?.message || '加载随手记失败';
      renderFeed();
    }
  }

  /* --------------------------------------------------------------------------
   * Slide-Out Full Rich Document Editor Drawer (Preserved 100%)
   * -------------------------------------------------------------------------- */
  function openNoteEditorDrawer(noteToEdit = null) {
    if (noteToEdit && noteToEdit.archived) return;
    cleanupActiveEditor();

    const isEdit = Boolean(noteToEdit);
    let currentTitle = isEdit ? String(noteToEdit.title || '') : draftTitle;
    let currentBody = isEdit ? String(noteToEdit.body || '') : draftBody;
    let currentLocation = isEdit ? String(noteToEdit.location || '') : draftLocation;
    let currentOccurredAt = isEdit ? isoToLocalDateTimeValue(noteToEdit.occurredAt) : draftOccurredAt;
    let legacyImages = isEdit && Array.isArray(noteToEdit.images) ? noteToEdit.images.slice() : [];
    let uploadingCount = 0;
    let submitting = false;

    const renderLegacyImagesHtml = () => {
      if (!isEdit || !legacyImages.length) return '';
      return `
        <div class="ps-doc-legacy-head">
          <span>历史附件图片</span>
          <span class="mono muted">${legacyImages.length} 张 · 新图片请直接粘贴或插入正文</span>
        </div>
        <div class="ps-upload-thumbs">
          ${legacyImages
            .map((rawUrl, idx) => {
              const src = safeUrl(rawUrl, { allowRelative: true });
              if (!src) return '';
              return `
                <div class="ps-thumb-chip">
                  <img src="${esc(src)}" alt="历史附件 ${idx + 1}" data-doc-legacy-preview="${idx}" />
                  <button type="button" class="ps-thumb-remove" data-doc-legacy-remove="${idx}" aria-label="移除历史附件">×</button>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    };

    const subtitle = isEdit
      ? `创建于 ${fmtNoteDateTime(noteToEdit.createdAt)}`
      : draftTitle.trim() || draftBody.trim()
        ? '已承接当前草稿 · 关闭抽屉自动暂存'
        : '飞书式所见即所得文档 · 支持斜杠指令与多媒体粘贴';

    openDrawer({
      title: isEdit ? '编辑随手记' : '大编辑器 · 写随手记',
      subtitle,
      width: 680,
      contentHtml: `
        <div class="ps-doc-drawer" id="psDocDrawerForm">
          <div class="ps-doc-head-fields">
            <input
              id="psDocTitle"
              class="ps-doc-title-input"
              type="text"
              maxlength="80"
              placeholder="输入标题（可选）…"
              value="${esc(currentTitle)}"
              autocomplete="off"
            />
            <div class="ps-doc-meta-row">
              <label class="ps-doc-meta-item" title="发生时间（留空默认当前时间）">
                ${SVG_CLOCK}
                <input
                  id="psDocOccurredAt"
                  class="ps-doc-meta-input is-datetime"
                  type="datetime-local"
                  value="${esc(currentOccurredAt)}"
                />
              </label>
              <label class="ps-doc-meta-item is-location" title="记录地点（可选）">
                ${SVG_PIN}
                <input
                  id="psDocLocation"
                  class="ps-doc-meta-input"
                  type="text"
                  maxlength="160"
                  placeholder="添加地点（可选）"
                  value="${esc(currentLocation)}"
                  autocomplete="off"
                />
              </label>
            </div>
          </div>

          <div class="ps-doc-editor-host" id="psDocEditorHost"></div>

          <div class="ps-doc-legacy-images" id="psDocLegacyImages" ${!isEdit || !legacyImages.length ? 'style="display:none;"' : ''}>
            ${renderLegacyImagesHtml()}
          </div>

          <div class="ps-doc-drawer-foot">
            <span class="ps-doc-foot-hint">
              键入 <kbd>/</kbd> 插入标题、表格、图片或代码块 · <kbd>Ctrl+Enter</kbd> 保存
            </span>
            <div class="ps-doc-foot-actions">
              <button type="button" class="btn btn-tonal btn-sm" id="btnDocCancel">取消</button>
              <button type="button" class="btn btn-primary btn-sm" id="btnDocSubmit">${isEdit ? '保存修改' : '发布随手记'}</button>
            </div>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.classList.add('is-ps-doc-drawer-body');

        const titleInput = bodyEl.querySelector('#psDocTitle');
        const timeInput = bodyEl.querySelector('#psDocOccurredAt');
        const locInput = bodyEl.querySelector('#psDocLocation');
        const editorHost = bodyEl.querySelector('#psDocEditorHost');
        const legacyHost = bodyEl.querySelector('#psDocLegacyImages');
        const cancelBtn = bodyEl.querySelector('#btnDocCancel');
        const submitBtn = bodyEl.querySelector('#btnDocSubmit');

        let editorHandle = null;
        let editorDisposed = false;
        let drawerObserver = null;

        const disposeEditor = () => {
          if (editorDisposed) return;
          editorDisposed = true;
          if (drawerObserver) {
            drawerObserver.disconnect();
            drawerObserver = null;
          }
          if (editorHandle && typeof editorHandle.destroy === 'function') {
            try {
              editorHandle.destroy();
            } catch {
              // ignore destroy errors
            }
          }
          editorHandle = null;
          if (activeEditorCleanup === disposeEditor) {
            activeEditorCleanup = null;
          }
        };

        activeEditorCleanup = disposeEditor;

        const drawerHostEl = document.getElementById('drawerHost');
        const backdropEl = document.getElementById('activeDrawerBackdrop');
        if (drawerHostEl && typeof MutationObserver !== 'undefined') {
          drawerObserver = new MutationObserver(() => {
            if (!document.body.contains(bodyEl) || (backdropEl && backdropEl.classList.contains('closing'))) {
              disposeEditor();
            }
          });
          drawerObserver.observe(drawerHostEl, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class'],
          });
        }
        document.getElementById('activeDrawerClose')?.addEventListener('click', disposeEditor, { once: true });

        const syncLegacyThumbs = () => {
          if (!legacyHost) return;
          if (!isEdit || !legacyImages.length) {
            legacyHost.innerHTML = '';
            legacyHost.style.display = 'none';
            return;
          }
          legacyHost.style.display = '';
          legacyHost.innerHTML = renderLegacyImagesHtml();
          legacyHost.querySelectorAll('[data-doc-legacy-remove]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const idx = Number(btn.getAttribute('data-doc-legacy-remove'));
              if (Number.isInteger(idx) && idx >= 0) {
                legacyImages.splice(idx, 1);
                syncLegacyThumbs();
              }
            });
          });
          legacyHost.querySelectorAll('[data-doc-legacy-preview]').forEach((img) => {
            img.addEventListener('click', () => {
              openImageLightbox(legacyImages, Number(img.getAttribute('data-doc-legacy-preview')) || 0);
            });
          });
        };

        syncLegacyThumbs();

        const syncSubmitBtn = () => {
          if (!submitBtn) return;
          const busy = submitting || uploadingCount > 0;
          submitBtn.disabled = busy;
          if (submitting) {
            submitBtn.textContent = isEdit ? '保存中…' : '发布中…';
          } else if (uploadingCount > 0) {
            submitBtn.textContent = '上传附件中…';
          } else {
            submitBtn.textContent = isEdit ? '保存修改' : '发布随手记';
          }
        };

        const submitDoc = async () => {
          if (submitting) return;
          if (uploadingCount > 0) {
            toast('附件正在上传中，请稍候…', 'warn');
            return;
          }

          const titleText = String(titleInput?.value || '').trim();
          const locationText = String(locInput?.value || '').trim();
          const timeVal = String(timeInput?.value || '').trim();
          const bodyText =
            editorHandle && typeof editorHandle.getMarkdown === 'function'
              ? String(editorHandle.getMarkdown() ?? '')
              : String(currentBody ?? '');

          if (titleText.length > 80) {
            toast('标题不能超过 80 个字符', 'warn');
            titleInput?.focus();
            return;
          }
          if (bodyText.trim().length === 0 && legacyImages.length === 0) {
            toast('请填写随手记正文或插入图片 / 视频', 'warn');
            editorHandle?.focus?.();
            return;
          }

          submitting = true;
          syncSubmitBtn();

          try {
            if (isEdit) {
              await apiPut(`/api/personal/notes/${encodeURIComponent(noteToEdit.id)}`, {
                title: titleText,
                body: bodyText,
                occurredAt: timeVal ? localDateTimeValueToIso(timeVal) : noteToEdit.occurredAt,
                location: locationText,
                images: legacyImages.slice(),
              });
              toast('随手记已更新', 'ok');
              disposeEditor();
              close();
              await fetchNotes({ silent: true, refreshRail: true });
            } else {
              const payload = {
                title: titleText,
                body: bodyText,
                location: locationText,
                images: [],
              };
              if (timeVal) {
                payload.occurredAt = localDateTimeValueToIso(timeVal);
              }
              await apiPost('/api/personal/notes', payload);
              draftTitle = '';
              draftBody = '';
              draftLocation = '';
              draftOccurredAt = '';
              resetQuickComposer();
              if (statusFilter === 'archived') {
                statusFilter = 'active';
                syncStatusSegActive();
              }
              toast('随手记已发布', 'ok');
              disposeEditor();
              close();
              await fetchNotes({ silent: true, refreshRail: true });
            }
          } catch (err) {
            toast(err?.message || (isEdit ? '保存修改失败' : '发布随手记失败'), 'danger');
            submitting = false;
            syncSubmitBtn();
          }
        };

        titleInput?.addEventListener('input', () => {
          currentTitle = titleInput.value;
          if (!isEdit) draftTitle = currentTitle;
        });
        timeInput?.addEventListener('input', () => {
          currentOccurredAt = timeInput.value;
          if (!isEdit) draftOccurredAt = currentOccurredAt;
        });
        locInput?.addEventListener('input', () => {
          currentLocation = locInput.value;
          if (!isEdit) draftLocation = currentLocation;
        });

        const onMetaKeyDown = (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            submitDoc();
          }
        };
        titleInput?.addEventListener('keydown', onMetaKeyDown);
        timeInput?.addEventListener('keydown', onMetaKeyDown);
        locInput?.addEventListener('keydown', onMetaKeyDown);

        cancelBtn?.addEventListener('click', () => {
          disposeEditor();
          close();
        });
        submitBtn?.addEventListener('click', submitDoc);

        Promise.resolve()
          .then(() =>
            createKuroRichEditor(editorHost, {
              initialMarkdown: currentBody,
              placeholder: '记录此刻的想法、工作灵感或待办清单，键入 / 呼出指令菜单，支持直接粘贴或拖拽图片与视频…',
              onChange: (md) => {
                currentBody = String(md ?? '');
                if (!isEdit) draftBody = currentBody;
              },
              onSubmit: () => {
                submitDoc();
              },
              onUploadImage: async (file) => {
                uploadingCount++;
                syncSubmitBtn();
                try {
                  const uploadedUrl = await uploadNoteImageFile(file);
                  return {
                    url: uploadedUrl,
                    alt: file?.name || '正文图片',
                  };
                } catch (err) {
                  toast(err?.message || '图片上传失败', 'danger');
                  throw err;
                } finally {
                  uploadingCount = Math.max(0, uploadingCount - 1);
                  syncSubmitBtn();
                }
              },
              onUploadVideo: async (file) => {
                uploadingCount++;
                syncSubmitBtn();
                try {
                  return await uploadNoteVideoFile(file);
                } catch (err) {
                  toast(err?.message || '视频上传失败', 'danger');
                  throw err;
                } finally {
                  uploadingCount = Math.max(0, uploadingCount - 1);
                  syncSubmitBtn();
                }
              },
            })
          )
          .then((handle) => {
            if (editorDisposed || destroyed || !document.body.contains(bodyEl)) {
              handle?.destroy?.();
              return;
            }
            editorHandle = handle;
            requestAnimationFrame(() => {
              if (!editorDisposed) editorHandle?.focus?.();
            });
          })
          .catch((err) => {
            if (editorDisposed || destroyed) return;
            toast(err?.message || '富文本编辑器加载失败', 'danger');
            if (editorHost) {
              editorHost.innerHTML = `<div class="ps-doc-editor-error">编辑器初始化失败：${esc(err?.message || '未知错误')}</div>`;
            }
          });
      },
    });
  }

  /* --------------------------------------------------------------------------
   * Persistent Shell Mounting (Search & Composer NEVER lose focus/state)
   * -------------------------------------------------------------------------- */
  hostEl.innerHTML = `
    <div class="fn-layout" id="fnNotesLayout">
      <!-- LEFT RAIL: flomo-Style Sticky Liquid Glass Panel -->
      <aside class="fn-rail" aria-label="随手记统计、热力图与标签">
        <div class="fn-rail-panel">
          <div class="fn-rail-head">
            <div class="fn-rail-brand">
              <span class="fn-rail-icon">${SVG_SPARK}</span>
              <h2 class="fn-rail-title">随手记</h2>
            </div>
            <span class="fn-rail-badge" id="fnRailStatusBadge">记录中</span>
          </div>

          <!-- KPI Summary Strip -->
          <div class="fn-kpi-grid" id="fnKpiGrid" aria-label="写作统计">
            <div class="fn-kpi-tile">
              <span class="fn-kpi-val" id="fnKpiNotes">0</span>
              <span class="fn-kpi-label">总笔记</span>
            </div>
            <div class="fn-kpi-tile">
              <span class="fn-kpi-val" id="fnKpiDays">0</span>
              <span class="fn-kpi-label">活跃天数</span>
            </div>
            <div class="fn-kpi-tile">
              <span class="fn-kpi-val" id="fnKpiTags">0</span>
              <span class="fn-kpi-label">标签数</span>
            </div>
          </div>

          <!-- 16-Week Interactive Writing Heatmap -->
          <section class="fn-heatmap-section" aria-label="写作热力图">
            <div class="fn-section-head">
              <span class="fn-section-title">写作热力图</span>
              <span class="fn-hm-hover-readout" id="fnHmHoverInfo">近 16 周</span>
            </div>
            <div class="fn-hm-wrap" id="fnHeatmapWrap"></div>
            <div id="fnActiveDateHost"></div>
          </section>

          <!-- Status Segmented Switch (.ios-seg gets automatic spring sliding pill) -->
          <div class="ios-seg fn-rail-status" id="fnStatusSeg" role="tablist" aria-label="随手记状态">
            <button type="button" class="ios-seg-btn ${statusFilter === 'active' ? 'active' : ''}" data-note-status="active" aria-selected="${statusFilter === 'active'}">
              <span>全部笔记</span>
            </button>
            <button type="button" class="ios-seg-btn ${statusFilter === 'archived' ? 'active' : ''}" data-note-status="archived" aria-selected="${statusFilter === 'archived'}">
              <span>已归档</span>
              <span class="fn-seg-count" id="fnArchivedCountBadge"></span>
            </button>
          </div>

          <!-- #Tag Cloud / List -->
          <section class="fn-tags-section" aria-label="标签筛选">
            <div class="fn-section-head">
              <span class="fn-section-title"># 标签</span>
              <span class="fn-hm-hover-readout" id="fnTagSectionCount">0 个</span>
            </div>
            <div class="fn-tags-list" id="fnTagsList"></div>
          </section>

          <!-- Export Footer -->
          <div class="fn-rail-footer">
            <button type="button" class="fn-export-btn" id="btnExportNotesMd" title="导出全部随手记为 Markdown">
              ${SVG_DOWNLOAD}
              <span>导出 MD</span>
            </button>
            <button type="button" class="fn-export-btn" id="btnExportNotesJson" title="导出全部随手记为 JSON">
              ${SVG_DOWNLOAD}
              <span>导出 JSON</span>
            </button>
          </div>
        </div>
      </aside>

      <!-- RIGHT MAIN STAGE -->
      <div class="fn-stage" id="fnStage">
        <!-- Built-in Top Quick-Capture Composer -->
        <section class="fn-composer-card" id="fnComposerCard" aria-label="快速记录随手记">
          <input
            id="fnComposerTitle"
            class="fn-composer-title"
            type="text"
            maxlength="80"
            placeholder="标题（可选）…"
            autocomplete="off"
          />
          <textarea
            id="fnComposerBody"
            class="fn-composer-body"
            rows="2"
            placeholder="此刻在想什么？支持 Markdown、#标签 与粘贴/拖拽截图…"
          ></textarea>

          <div class="fn-composer-media" id="fnComposerMedia"></div>

          <div class="fn-composer-loc-row" id="fnComposerLocRow" hidden>
            ${SVG_PIN}
            <input
              id="fnComposerLocation"
              class="fn-composer-loc-input"
              type="text"
              maxlength="160"
              placeholder="添加地点（可选，例如：书房 / 上海静安）…"
              autocomplete="off"
            />
          </div>

          <input
            type="file"
            id="fnComposerFileInput"
            accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,video/ogg"
            multiple
            hidden
          />

          <div class="fn-composer-bar">
            <div class="fn-composer-tools">
              <button type="button" class="fn-tool-btn" id="btnFnInsertTag" title="插入 #标签">
                ${SVG_HASH}
                <span>标签</span>
              </button>
              <button type="button" class="fn-tool-btn" id="btnFnPickMedia" title="上传图片或视频（也支持直接粘贴或拖拽）">
                ${SVG_IMAGE}
                <span>图片</span>
              </button>
              <button type="button" class="fn-tool-btn" id="btnFnToggleLoc" title="添加记录地点">
                ${SVG_PIN}
                <span>地点</span>
              </button>
              <div class="fn-tag-picker" id="fnTagPicker" hidden></div>
            </div>

            <div class="fn-composer-actions">
              <span class="fn-composer-status" id="fnComposerStatus"></span>
              <button type="button" class="fn-expand-editor-btn" id="btnFnExpandEditor" title="展开飞书式富文本大编辑器">
                ${SVG_EXPAND}
                <span>展开大编辑器</span>
              </button>
              <button type="button" class="fn-save-btn" id="btnFnQuickSave" title="保存随手记 (Ctrl+Enter)">
                <span>保存</span>
                <span class="fn-kbd-hint">Ctrl+↵</span>
              </button>
            </div>
          </div>
        </section>

        <!-- Toolbar Strip: IME-Safe Live Search + Active Filter Pills + View Mode .ios-seg -->
        <div class="fn-toolbar" aria-label="筛选与视图切换">
          <div class="fn-toolbar-left">
            <div class="fn-search-wrap">
              ${SVG_SEARCH}
              <input
                type="text"
                id="fnNotesSearch"
                class="fn-search-input"
                placeholder="搜索笔记内容、标题或 #标签…"
                autocomplete="off"
              />
              <button type="button" class="fn-search-clear" id="btnFnClearSearch" aria-label="清空搜索" hidden>×</button>
            </div>
            <div class="fn-active-filters" id="fnActiveFilters"></div>
          </div>

          <div class="fn-toolbar-right">
            <div class="ios-seg" id="fnViewModeSeg" role="tablist" aria-label="展示视图切换">
              <button
                type="button"
                class="ios-seg-btn ${viewMode === 'masonry' ? 'active' : ''}"
                data-view-mode="masonry"
                aria-selected="${viewMode === 'masonry'}"
              >
                ${SVG_MASONRY}
                <span>瀑布流</span>
              </button>
              <button
                type="button"
                class="ios-seg-btn ${viewMode === 'timeline' ? 'active' : ''}"
                data-view-mode="timeline"
                aria-selected="${viewMode === 'timeline'}"
              >
                ${SVG_TIMELINE}
                <span>时间流</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Notes Feed (Masonry Grid or Centered Timeline Stream) -->
        <div class="fn-feed-container" id="fnFeedContainer"></div>

        <!-- Smooth Load More Footer -->
        <div class="fn-load-more" id="fnLoadMoreFooter"></div>
      </div>
    </div>
  `;

  /* --------------------------------------------------------------------------
   * Persistent Shell Element References
   * -------------------------------------------------------------------------- */
  const railStatusBadgeEl = hostEl.querySelector('#fnRailStatusBadge');
  const kpiNotesEl = hostEl.querySelector('#fnKpiNotes');
  const kpiDaysEl = hostEl.querySelector('#fnKpiDays');
  const kpiTagsEl = hostEl.querySelector('#fnKpiTags');
  const hmHoverInfoEl = hostEl.querySelector('#fnHmHoverInfo');
  const heatmapWrapEl = hostEl.querySelector('#fnHeatmapWrap');
  const activeDateHostEl = hostEl.querySelector('#fnActiveDateHost');
  const archivedCountBadgeEl = hostEl.querySelector('#fnArchivedCountBadge');
  const tagSectionCountEl = hostEl.querySelector('#fnTagSectionCount');
  const tagsListEl = hostEl.querySelector('#fnTagsList');

  const composerCardEl = hostEl.querySelector('#fnComposerCard');
  const composerTitleEl = hostEl.querySelector('#fnComposerTitle');
  const composerBodyEl = hostEl.querySelector('#fnComposerBody');
  const composerMediaEl = hostEl.querySelector('#fnComposerMedia');
  const composerLocRowEl = hostEl.querySelector('#fnComposerLocRow');
  const composerLocInputEl = hostEl.querySelector('#fnComposerLocation');
  const composerFileInputEl = hostEl.querySelector('#fnComposerFileInput');
  const composerStatusEl = hostEl.querySelector('#fnComposerStatus');
  const tagPickerEl = hostEl.querySelector('#fnTagPicker');
  const btnInsertTagEl = hostEl.querySelector('#btnFnInsertTag');
  const btnToggleLocEl = hostEl.querySelector('#btnFnToggleLoc');
  const btnQuickSaveEl = hostEl.querySelector('#btnFnQuickSave');

  const searchInputEl = hostEl.querySelector('#fnNotesSearch');
  const btnClearSearchEl = hostEl.querySelector('#btnFnClearSearch');
  const activeFiltersEl = hostEl.querySelector('#fnActiveFilters');
  const feedContainerEl = hostEl.querySelector('#fnFeedContainer');
  const loadMoreFooterEl = hostEl.querySelector('#fnLoadMoreFooter');

  /* --------------------------------------------------------------------------
   * Composer Helpers
   * -------------------------------------------------------------------------- */
  function autoResizeComposer() {
    if (!composerBodyEl) return;
    composerBodyEl.style.height = 'auto';
    const nextH = Math.min(280, Math.max(62, composerBodyEl.scrollHeight));
    composerBodyEl.style.height = `${nextH}px`;
  }

  function syncComposerUi() {
    const hasContent = Boolean(
      composerTitle.trim() || composerBody.trim() || composerAttachments.length || composerLocation.trim()
    );
    composerCardEl?.classList.toggle('is-expanded', hasContent || composerLocationVisible);
    if (btnQuickSaveEl) {
      btnQuickSaveEl.disabled = composerSaving || composerUploading > 0;
    }
    if (composerStatusEl) {
      if (composerSaving) composerStatusEl.textContent = '保存中…';
      else if (composerUploading > 0) composerStatusEl.textContent = `正在上传 ${composerUploading} 个附件…`;
      else composerStatusEl.textContent = '';
    }
    if (btnToggleLocEl) {
      btnToggleLocEl.classList.toggle('is-active', composerLocationVisible || Boolean(composerLocation.trim()));
    }
  }

  function renderComposerMedia() {
    if (!composerMediaEl) return;
    if (!composerAttachments.length) {
      composerMediaEl.innerHTML = '';
      syncComposerUi();
      return;
    }
    composerMediaEl.innerHTML = composerAttachments
      .map((att, idx) => {
        const src = sanitizeNoteImageUrl(att.url);
        if (!src) return '';
        if (att.kind === 'video') {
          return `
            <div class="fn-composer-thumb">
              <video src="${esc(src)}" muted playsinline preload="metadata"></video>
              <span class="fn-composer-thumb-video-badge">视频</span>
              <button type="button" class="fn-composer-thumb-rm" data-comp-rm="${idx}" aria-label="移除视频">×</button>
            </div>
          `;
        }
        return `
          <div class="fn-composer-thumb">
            <img src="${esc(src)}" alt="${esc(att.name || '附件图片')}" />
            <button type="button" class="fn-composer-thumb-rm" data-comp-rm="${idx}" aria-label="移除图片">×</button>
          </div>
        `;
      })
      .join('');

    composerMediaEl.querySelectorAll('[data-comp-rm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-comp-rm'));
        if (Number.isInteger(idx) && idx >= 0) {
          composerAttachments.splice(idx, 1);
          renderComposerMedia();
        }
      });
    });
    syncComposerUi();
  }

  function resetQuickComposer() {
    composerTitle = '';
    composerBody = '';
    composerLocation = '';
    composerLocationVisible = false;
    composerAttachments = [];
    if (composerTitleEl) composerTitleEl.value = '';
    if (composerBodyEl) {
      composerBodyEl.value = '';
      composerBodyEl.style.height = '';
    }
    if (composerLocInputEl) composerLocInputEl.value = '';
    if (composerLocRowEl) composerLocRowEl.hidden = true;
    renderComposerMedia();
    syncComposerUi();
  }

  async function handleComposerFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    for (const file of files) {
      const mime = String(file.type || '').toLowerCase();
      const isVid =
        mime.startsWith('video/') || (!mime && ALLOWED_NOTE_VIDEO_EXT_RE.test(file.name || ''));
      composerUploading++;
      syncComposerUi();
      try {
        if (isVid) {
          const uploaded = await uploadNoteVideoFile(file);
          composerAttachments.push({ kind: 'video', url: uploaded.url, name: uploaded.title || file.name || '视频' });
        } else {
          const url = await uploadNoteImageFile(file);
          composerAttachments.push({ kind: 'image', url, name: file.name || '图片' });
        }
        renderComposerMedia();
      } catch (err) {
        toast(err?.message || '上传附件失败', 'danger');
      } finally {
        composerUploading = Math.max(0, composerUploading - 1);
        syncComposerUi();
      }
    }
  }

  function insertTextAtComposerCursor(snippet) {
    if (!composerBodyEl) return;
    const start = composerBodyEl.selectionStart ?? composerBodyEl.value.length;
    const end = composerBodyEl.selectionEnd ?? composerBodyEl.value.length;
    const before = composerBodyEl.value.slice(0, start);
    const after = composerBodyEl.value.slice(end);
    const needsSpaceBefore = before.length > 0 && !/[\s\n]$/.test(before);
    const insertStr = `${needsSpaceBefore ? ' ' : ''}${snippet}`;
    composerBodyEl.value = `${before}${insertStr}${after}`;
    composerBody = composerBodyEl.value;
    const nextPos = before.length + insertStr.length;
    composerBodyEl.focus();
    try {
      composerBodyEl.setSelectionRange(nextPos, nextPos);
    } catch {
      // ignore
    }
    autoResizeComposer();
    syncComposerUi();
  }

  function renderTagPickerPopover() {
    if (!tagPickerEl) return;
    const topTags = railTagEntries.slice(0, 14);
    const chipsHtml = topTags
      .map(
        ([tag]) =>
          `<button type="button" class="fn-tag-picker-chip" data-insert-tag="${esc(tag)}">#${esc(tag)}</button>`
      )
      .join('');
    tagPickerEl.innerHTML = `${chipsHtml}<button type="button" class="fn-tag-picker-chip" data-insert-raw="#">+ 新建 #标签</button>`;
    tagPickerEl.querySelectorAll('[data-insert-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.getAttribute('data-insert-tag') || '';
        if (tag) insertTextAtComposerCursor(`#${tag} `);
        setTagPickerOpen(false);
      });
    });
    tagPickerEl.querySelector('[data-insert-raw]')?.addEventListener('click', () => {
      insertTextAtComposerCursor('#');
      setTagPickerOpen(false);
    });
  }

  function setTagPickerOpen(open) {
    tagPickerOpen = Boolean(open);
    if (tagPickerEl) tagPickerEl.hidden = !tagPickerOpen;
    btnInsertTagEl?.classList.toggle('is-active', tagPickerOpen);
  }

  async function saveQuickComposer() {
    if (composerSaving) return;
    if (composerUploading > 0) {
      toast('附件正在上传中，请稍候…', 'warn');
      return;
    }
    const titleVal = String(composerTitleEl?.value || '').trim();
    const rawBody = String(composerBodyEl?.value || '');
    const locationVal = String(composerLocInputEl?.value || '').trim();
    const finalBody = composeBodyWithAttachments(rawBody, composerAttachments);

    if (titleVal.length > 80) {
      toast('标题不能超过 80 个字符', 'warn');
      composerTitleEl?.focus();
      return;
    }
    if (!finalBody.trim()) {
      toast('先写点什么或粘贴一张图片吧', 'warn');
      composerBodyEl?.focus();
      return;
    }

    composerSaving = true;
    syncComposerUi();

    try {
      await apiPost('/api/personal/notes', {
        title: titleVal,
        body: finalBody,
        location: locationVal,
        images: [],
      });
      resetQuickComposer();
      if (statusFilter === 'archived') {
        statusFilter = 'active';
        syncStatusSegActive();
      }
      toast('随手记已保存', 'ok');
      await fetchNotes({ silent: true, refreshRail: true });
    } catch (err) {
      toast(err?.message || '保存随手记失败', 'danger');
    } finally {
      composerSaving = false;
      syncComposerUi();
    }
  }

  /* --------------------------------------------------------------------------
   * Surgical Section Renderers (Left Rail, Toolbar, Feed, Load More)
   * -------------------------------------------------------------------------- */
  function syncStatusSegActive() {
    hostEl.querySelectorAll('#fnStatusSeg [data-note-status]').forEach((btn) => {
      const active = btn.getAttribute('data-note-status') === statusFilter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }

  function syncViewModeSegActive() {
    hostEl.querySelectorAll('#fnViewModeSeg [data-view-mode]').forEach((btn) => {
      const active = btn.getAttribute('data-view-mode') === viewMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }

  function renderRailDynamic() {
    const activeDaysCount = Object.values(railCalendarCounts).filter((cnt) => Number(cnt) > 0).length;

    if (railStatusBadgeEl) {
      railStatusBadgeEl.textContent = statusFilter === 'archived' ? '归档箱' : '记录中';
    }
    if (kpiNotesEl) kpiNotesEl.textContent = String(railTotalNotes);
    if (kpiDaysEl) kpiDaysEl.textContent = String(activeDaysCount);
    if (kpiTagsEl) kpiTagsEl.textContent = String(railTagEntries.length);
    if (archivedCountBadgeEl) {
      archivedCountBadgeEl.textContent = archivedCount > 0 ? String(archivedCount) : '';
    }

    // 1. Render 16-week Writing Heatmap
    if (heatmapWrapEl) {
      const { cells, monthLabels } = buildHeatmapGridData(railCalendarCounts, HEATMAP_WEEKS);
      heatmapWrapEl.innerHTML = `
        <div class="fn-hm-months" aria-hidden="true">
          ${monthLabels.map((lbl) => `<span class="fn-hm-month-label">${esc(lbl)}</span>`).join('')}
        </div>
        <div class="fn-hm-grid" role="grid" aria-label="近 16 周写作热力图">
          ${cells
            .map((cell) => {
              const isSelected = Boolean(selectedDate && cell.iso === selectedDate);
              const tip = cell.isFuture ? `${cell.iso}` : `${cell.iso} · ${cell.count} 条`;
              return `
                <button
                  type="button"
                  class="fn-hm-cell ${cell.isToday ? 'is-today' : ''} ${cell.isFuture ? 'is-future' : ''} ${isSelected ? 'is-selected' : ''}"
                  data-hm-date="${esc(cell.iso)}"
                  data-hm-count="${cell.count}"
                  data-hm-level="${cell.level}"
                  title="${esc(tip)}"
                  aria-label="${esc(tip)}"
                  ${cell.isFuture ? 'tabindex="-1" disabled' : ''}
                ></button>
              `;
            })
            .join('')}
        </div>
        <div class="fn-hm-legend">
          <span>Mon – Sun</span>
          <span class="fn-hm-legend-scale" aria-hidden="true">
            <span>少</span>
            <span class="fn-hm-legend-dot"></span>
            <span class="fn-hm-legend-dot l1"></span>
            <span class="fn-hm-legend-dot l2"></span>
            <span class="fn-hm-legend-dot l3"></span>
            <span class="fn-hm-legend-dot l4"></span>
            <span>多</span>
          </span>
        </div>
      `;

      heatmapWrapEl.querySelectorAll('.fn-hm-cell:not(.is-future)').forEach((cellBtn) => {
        cellBtn.addEventListener('mouseenter', () => {
          if (hmHoverInfoEl) {
            const d = cellBtn.getAttribute('data-hm-date') || '';
            const c = cellBtn.getAttribute('data-hm-count') || '0';
            hmHoverInfoEl.textContent = `${d} · ${c} 条`;
          }
        });
        cellBtn.addEventListener('click', () => {
          const iso = cellBtn.getAttribute('data-hm-date') || '';
          if (!iso) return;
          selectedDate = selectedDate === iso ? '' : iso;
          fetchNotes({ silent: true });
        });
      });

      heatmapWrapEl.onmouseleave = () => {
        if (hmHoverInfoEl) {
          hmHoverInfoEl.textContent = selectedDate ? `${selectedDate}` : '近 16 周';
        }
      };
    }

    // Active Date Chip right under heatmap
    if (activeDateHostEl) {
      if (selectedDate) {
        const dayCnt = Number(railCalendarCounts[selectedDate] || 0);
        activeDateHostEl.innerHTML = `
          <button type="button" class="fn-active-date-pill" id="btnFnRailClearDate" title="清除日期筛选">
            <span class="fn-active-date-pill-left">${SVG_CAL}<span>${esc(selectedDate)} (${dayCnt} 条)</span></span>
            <span class="fn-active-date-clear" aria-hidden="true">×</span>
          </button>
        `;
        activeDateHostEl.querySelector('#btnFnRailClearDate')?.addEventListener('click', () => {
          selectedDate = '';
          fetchNotes({ silent: true });
        });
      } else {
        activeDateHostEl.innerHTML = '';
      }
    }

    if (hmHoverInfoEl) {
      hmHoverInfoEl.textContent = selectedDate ? selectedDate : '近 16 周';
    }

    // 2. Render #Tag Cloud / List
    if (tagSectionCountEl) {
      tagSectionCountEl.textContent = `${railTagEntries.length} 个`;
    }
    if (tagsListEl) {
      const allActive = !activeTag;
      const itemsHtml = [
        `
          <button type="button" class="fn-tag-item ${allActive ? 'is-active' : ''}" data-rail-tag="">
            <span class="fn-tag-name"><span>全部标签</span></span>
            <span class="fn-tag-count">${railTotalNotes}</span>
          </button>
        `,
        ...railTagEntries.map(([tag, count]) => {
          const isActive = activeTag === tag;
          return `
            <button type="button" class="fn-tag-item ${isActive ? 'is-active' : ''}" data-rail-tag="${esc(tag)}" title="按 #${esc(tag)} 筛选">
              <span class="fn-tag-name"><span class="fn-tag-hash">#</span><span>${esc(tag)}</span></span>
              <span class="fn-tag-count">${count}</span>
            </button>
          `;
        }),
      ].join('');

      tagsListEl.innerHTML =
        railTagEntries.length > 0
          ? itemsHtml
          : `${itemsHtml}<div class="fn-tags-empty">在正文中输入 <code>#灵感</code> 即可自动归类标签</div>`;

      tagsListEl.querySelectorAll('[data-rail-tag]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tag = btn.getAttribute('data-rail-tag') || '';
          activeTag = activeTag === tag ? '' : tag;
          fetchNotes({ silent: true });
        });
      });
    }
  }

  function renderToolbarDynamic() {
    if (btnClearSearchEl) {
      btnClearSearchEl.hidden = !searchText;
    }
    if (!activeFiltersEl) return;

    const pills = [];
    if (activeTag) {
      pills.push(
        `<button type="button" class="fn-filter-chip" data-clear-filter="tag" title="清除 #${esc(activeTag)} 筛选">#${esc(activeTag)} <span aria-hidden="true">×</span></button>`
      );
    }
    if (selectedDate) {
      pills.push(
        `<button type="button" class="fn-filter-chip" data-clear-filter="date" title="清除日期筛选">${SVG_CAL}<span>${esc(selectedDate)}</span><span aria-hidden="true">×</span></button>`
      );
    }
    pills.push(`<span class="fn-matched-count" id="fnMatchedCount">共 ${totalCount} 条</span>`);
    activeFiltersEl.innerHTML = pills.join('');

    activeFiltersEl.querySelectorAll('[data-clear-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.getAttribute('data-clear-filter');
        if (kind === 'tag') activeTag = '';
        if (kind === 'date') selectedDate = '';
        fetchNotes({ silent: true });
      });
    });
  }

  function buildNoteCardHtml(note) {
    const imgs = (Array.isArray(note.images) ? note.images : [])
      .map((u) => (u && typeof u === 'object' ? u : safeUrl(u, { allowRelative: true })))
      .filter(Boolean);
    const gridCols = imgs.length === 1 ? '1' : imgs.length === 2 || imgs.length === 4 ? '2' : '3';
    const noteTags = extractTagsFromNote(note);
    const isExpanded = expandedNoteIds.has(note.id);

    return `
      <article class="fn-card ${note.archived ? 'is-archived' : ''}" data-note-card-id="${esc(note.id)}">
        <div class="fn-card-head">
          <div class="fn-card-meta">
            <span class="fn-card-time">${esc(fmtNoteDateTime(note.occurredAt))}</span>
            <span class="fn-card-sep" aria-hidden="true">·</span>
            <span>${esc(fmtRelative(note.occurredAt))}</span>
            ${note.location ? `<span class="fn-card-loc" title="${esc(note.location)}">${SVG_PIN}<span>${esc(note.location)}</span></span>` : ''}
            ${note.archived ? `<span class="badge badge-neutral">已归档</span>` : ''}
          </div>

          <div class="fn-card-actions" role="toolbar" aria-label="笔记操作">
            <button type="button" class="fn-card-act-btn" data-note-copy="${esc(note.id)}" title="复制内容" aria-label="复制内容">
              ${SVG_COPY}
            </button>
            ${
              note.archived
                ? `
                  <button type="button" class="fn-card-act-btn" data-note-restore="${esc(note.id)}" title="恢复笔记" aria-label="恢复笔记">
                    ${SVG_RESTORE}
                  </button>
                  <button type="button" class="fn-card-act-btn is-danger" data-note-delete="${esc(note.id)}" data-note-archived="1" title="永久删除" aria-label="永久删除">
                    ${SVG_TRASH}
                  </button>
                `
                : `
                  <button type="button" class="fn-card-act-btn" data-note-edit="${esc(note.id)}" title="编辑笔记" aria-label="编辑笔记">
                    ${SVG_PEN}
                  </button>
                  <button type="button" class="fn-card-act-btn" data-note-archive="${esc(note.id)}" title="归档笔记" aria-label="归档笔记">
                    ${SVG_ARCHIVE}
                  </button>
                  <button type="button" class="fn-card-act-btn is-danger" data-note-delete="${esc(note.id)}" data-note-archived="0" title="删除笔记" aria-label="删除笔记">
                    ${SVG_TRASH}
                  </button>
                `
            }
          </div>
        </div>

        ${note.title ? `<h3 class="fn-card-title">${esc(note.title)}</h3>` : ''}

        <div class="fn-card-body-wrap ${isExpanded ? 'is-expanded' : ''}" data-note-body-wrap="${esc(note.id)}">
          ${note.body ? `<div class="ps-note-card-body is-md">${renderNoteMarkdown(note.body)}</div>` : ''}
          ${
            imgs.length
              ? `<div class="ps-note-images ps-note-images-cols-${gridCols}">
                  ${imgs
                    .map((rawItem, idx) => {
                      const isObj = rawItem && typeof rawItem === 'object';
                      const src = sanitizeNoteImageUrl(isObj ? rawItem.url || rawItem.src : rawItem);
                      if (!src) return '';
                      const isVid =
                        (isObj && String(rawItem.mimeType || '').toLowerCase().startsWith('video/')) ||
                        isVideoMediaRef('', src);
                      if (isVid) {
                        return renderNoteVideoCardHtml(src, (isObj && rawItem.filename) || `视频附件 ${idx + 1}`);
                      }
                      return `
                        <button type="button" class="ps-note-img-btn" data-note-img-note="${esc(note.id)}" data-note-img-idx="${idx}" aria-label="查看大图 ${idx + 1}">
                          <img src="${esc(src)}" alt="附件图片 ${idx + 1}" loading="lazy" />
                        </button>
                      `;
                    })
                    .join('')}
                </div>`
              : ''
          }
          <div class="fn-card-clamp-fade" aria-hidden="true"></div>
        </div>

        <div class="fn-card-expand-row" data-note-expand-row="${esc(note.id)}" hidden>
          <button type="button" class="fn-card-expand-btn" data-note-toggle-expand="${esc(note.id)}">
            ${isExpanded ? '收起' : '展开全文'}
          </button>
        </div>

        ${
          noteTags.length
            ? `<div class="fn-card-tags" aria-label="笔记标签">
                ${noteTags
                  .map((tag) => {
                    const isAct = activeTag === tag;
                    return `<button type="button" class="fn-card-tag-pill ${isAct ? 'is-active' : ''}" data-card-tag="${esc(tag)}" title="按 #${esc(tag)} 筛选"># ${esc(tag)}</button>`;
                  })
                  .join('')}
              </div>`
            : ''
        }
      </article>
    `;
  }

  function applyMasonryClamping() {
    if (!feedContainerEl || viewMode !== 'masonry') return;
    feedContainerEl.querySelectorAll('[data-note-body-wrap]').forEach((wrapEl) => {
      const id = wrapEl.getAttribute('data-note-body-wrap') || '';
      const expandRow = feedContainerEl.querySelector(`[data-note-expand-row="${CSS.escape(id)}"]`);
      const toggleBtn = expandRow?.querySelector('[data-note-toggle-expand]');
      const isExpanded = expandedNoteIds.has(id);
      const overflows = wrapEl.scrollHeight > MASONRY_CLAMP_HEIGHT + 24;
      if (overflows) {
        wrapEl.classList.toggle('is-clamped', !isExpanded);
        if (expandRow) expandRow.hidden = false;
        if (toggleBtn) toggleBtn.textContent = isExpanded ? '收起' : '展开全文';
      } else {
        wrapEl.classList.remove('is-clamped');
        if (expandRow) expandRow.hidden = true;
      }
    });
  }

  function renderLoadMoreFooter() {
    if (!loadMoreFooterEl) return;
    if (loading || loadError || totalCount === 0) {
      loadMoreFooterEl.innerHTML = '';
      return;
    }
    const remaining = Math.max(0, totalCount - notes.length);
    if (remaining > 0) {
      loadMoreFooterEl.innerHTML = `
        <button type="button" class="fn-load-more-btn" id="btnFnLoadMore" ${loadingMore ? 'disabled' : ''}>
          <span>${loadingMore ? '加载中…' : `加载更多（剩余 ${remaining} 条）`}</span>
        </button>
      `;
      loadMoreFooterEl.querySelector('#btnFnLoadMore')?.addEventListener('click', () => {
        if (!loadingMore) fetchNotes({ silent: true, append: true });
      });
    } else {
      loadMoreFooterEl.innerHTML = `<span class="fn-stream-end">已显示全部 ${totalCount} 条随手记</span>`;
    }
  }

  function renderFeed() {
    if (!feedContainerEl) return;

    if (loading) {
      feedContainerEl.innerHTML = renderViewLoadingStageHtml({
        title: '正在加载随手记',
        subtitle: '读取灵感卡片与热力图…',
        layout: 'table',
        tone: 'blue',
        compact: true,
      });
      renderLoadMoreFooter();
      return;
    }

    if (loadError) {
      feedContainerEl.innerHTML = `<div class="bento-card">${emptyStateHtml({
        title: '加载随手记失败',
        desc: loadError,
        actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnFnRetryLoad">重试</button>`,
      })}</div>`;
      feedContainerEl.querySelector('#btnFnRetryLoad')?.addEventListener('click', () => fetchNotes());
      renderLoadMoreFooter();
      return;
    }

    if (!notes.length) {
      const filtered = hasActiveFilters();
      feedContainerEl.innerHTML = `<div class="bento-card">${emptyStateHtml({
        title: filtered ? '没有符合筛选条件的随手记' : statusFilter === 'archived' ? '归档箱为空' : '还没有随手记',
        desc: filtered
          ? '尝试清除日期、标签或关键词筛选，或切换视图状态。'
          : '在上方快速输入框直接记录你的第一条想法，支持 Markdown、#标签 与截图粘贴。',
        actionHtml: filtered
          ? `<button type="button" class="btn btn-tonal btn-sm" id="btnFnEmptyClear">清除筛选</button>`
          : statusFilter !== 'archived'
            ? `<button type="button" class="btn btn-primary btn-sm" id="btnFnEmptyFocusComposer">${SVG_PEN}<span>立刻记一条</span></button>`
            : '',
      })}</div>`;
      feedContainerEl.querySelector('#btnFnEmptyClear')?.addEventListener('click', () => {
        searchText = '';
        activeTag = '';
        selectedDate = '';
        if (searchInputEl) searchInputEl.value = '';
        fetchNotes({ silent: true });
      });
      feedContainerEl.querySelector('#btnFnEmptyFocusComposer')?.addEventListener('click', () => {
        composerBodyEl?.focus();
      });
      renderLoadMoreFooter();
      return;
    }

    if (viewMode === 'timeline') {
      feedContainerEl.innerHTML = `
        <div class="fn-timeline-stream" id="fnTimelineStream">
          ${notes
            .map(
              (n) => `<div class="fn-timeline-entry ${n.archived ? 'is-archived' : ''}">${buildNoteCardHtml(n)}</div>`
            )
            .join('')}
        </div>
      `;
    } else {
      const stageWidth = feedContainerEl.clientWidth || Math.max(600, window.innerWidth - 360);
      currentMasonryCols = computeMasonryColumns(stageWidth);
      const cols = Array.from({ length: currentMasonryCols }, () => []);
      notes.forEach((n, idx) => {
        cols[idx % currentMasonryCols].push(buildNoteCardHtml(n));
      });
      feedContainerEl.innerHTML = `
        <div class="fn-masonry-grid" id="fnMasonryGrid" style="--fn-cols:${currentMasonryCols};">
          ${cols.map((items) => `<div class="fn-masonry-col">${items.join('')}</div>`).join('')}
        </div>
      `;
    }

    bindFeedCardInteractions();
    if (viewMode === 'masonry') {
      requestAnimationFrame(() => {
        if (!destroyed) applyMasonryClamping();
      });
    }
    renderLoadMoreFooter();
  }

  function bindFeedCardInteractions() {
    if (!feedContainerEl) return;

    // Copy note content
    feedContainerEl.querySelectorAll('[data-note-copy]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-note-copy');
        const note = notes.find((x) => x.id === id);
        if (!note) return;
        const text = note.title ? `${note.title}\n\n${note.body || ''}`.trim() : String(note.body || '').trim();
        const ok = await copyTextSafe(text);
        if (ok) {
          toast('已复制随手记内容', 'ok');
          btn.classList.add('is-copied');
          clearTimeout(btn._copyTimer);
          btn._copyTimer = setTimeout(() => btn.classList.remove('is-copied'), 1400);
        } else {
          toast('复制失败，请手动复制', 'warn');
        }
      });
    });

    // Edit note (opens rich document drawer)
    feedContainerEl.querySelectorAll('[data-note-edit]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-note-edit');
        const note = notes.find((x) => x.id === id);
        if (note) openNoteEditorDrawer(note);
      });
    });

    // Archive note
    feedContainerEl.querySelectorAll('[data-note-archive]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-note-archive');
        try {
          await apiPost(`/api/personal/notes/${encodeURIComponent(id)}/archive`);
          toast('已归档该条随手记', 'ok');
          await fetchNotes({ silent: true, refreshRail: true });
        } catch (err) {
          toast(err?.message || '归档失败', 'danger');
        }
      });
    });

    // Restore note
    feedContainerEl.querySelectorAll('[data-note-restore]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-note-restore');
        try {
          await apiPost(`/api/personal/notes/${encodeURIComponent(id)}/restore`);
          toast('已恢复到全部笔记', 'ok');
          await fetchNotes({ silent: true, refreshRail: true });
        } catch (err) {
          toast(err?.message || '恢复失败', 'danger');
        }
      });
    });

    // Delete note
    feedContainerEl.querySelectorAll('[data-note-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-note-delete');
        const isArchived = btn.getAttribute('data-note-archived') === '1';
        const ok = await confirmAction({
          title: isArchived ? '删除已归档随手记' : '删除随手记',
          message: isArchived
            ? '确认删除这条已归档随手记吗？删除后将无法恢复。'
            : '这条随手记仍在使用中，确定要直接删除吗？（也可先归档保留）',
          confirmLabel: '确认删除',
          danger: true,
        });
        if (!ok) return;
        try {
          const url = isArchived
            ? `/api/personal/notes/${encodeURIComponent(id)}`
            : `/api/personal/notes/${encodeURIComponent(id)}?force=1`;
          await apiDelete(url);
          toast('已删除随手记', 'ok');
          await fetchNotes({ silent: true, refreshRail: true });
        } catch (err) {
          toast(err?.message || '删除失败', 'danger');
        }
      });
    });

    // Masonry expand/collapse long note
    feedContainerEl.querySelectorAll('[data-note-toggle-expand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-note-toggle-expand') || '';
        if (!id) return;
        if (expandedNoteIds.has(id)) expandedNoteIds.delete(id);
        else expandedNoteIds.add(id);
        applyMasonryClamping();
      });
    });

    // Legacy attachment image lightbox
    feedContainerEl.querySelectorAll('[data-note-img-note]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-note-img-note');
        const idx = Number(btn.getAttribute('data-note-img-idx')) || 0;
        const note = notes.find((x) => x.id === id);
        if (note && Array.isArray(note.images)) {
          openImageLightbox(note.images, idx);
        }
      });
    });

    // Markdown code block copy buttons
    bindMdCodeCopyButtons(feedContainerEl);

    // Markdown inline image lightbox
    feedContainerEl.querySelectorAll('.fn-card').forEach((cardEl) => {
      const inlineBtns = Array.from(cardEl.querySelectorAll('.ps-md-inline-img-btn[data-md-img-src]'));
      if (!inlineBtns.length) return;
      const urls = inlineBtns.map((b) => b.getAttribute('data-md-img-src') || '').filter(Boolean);
      inlineBtns.forEach((btn, idx) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openImageLightbox(urls, idx);
        });
      });
    });

    // Stop bubble on video players
    feedContainerEl.querySelectorAll('[data-note-media-stop], .ps-note-video').forEach((mediaEl) => {
      const stopBubble = (e) => e.stopPropagation();
      mediaEl.addEventListener('click', stopBubble);
      mediaEl.addEventListener('mousedown', stopBubble);
      mediaEl.addEventListener('pointerdown', stopBubble);
    });

    // Clickable #tags (both inline markdown tags & card footer tag pills)
    const onTagClick = (tag) => {
      if (!tag) return;
      activeTag = activeTag === tag ? '' : tag;
      fetchNotes({ silent: true });
    };

    feedContainerEl.querySelectorAll('[data-note-tag]').forEach((tagBtn) => {
      tagBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onTagClick(tagBtn.getAttribute('data-note-tag') || '');
      });
    });

    feedContainerEl.querySelectorAll('[data-card-tag]').forEach((tagBtn) => {
      tagBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onTagClick(tagBtn.getAttribute('data-card-tag') || '');
      });
    });
  }

  /* --------------------------------------------------------------------------
   * Bind Persistent Shell Events (Once on Mount)
   * -------------------------------------------------------------------------- */
  // Composer inputs & Ctrl+Enter instant save
  composerTitleEl?.addEventListener('input', () => {
    composerTitle = composerTitleEl.value;
    syncComposerUi();
  });

  composerBodyEl?.addEventListener('input', () => {
    composerBody = composerBodyEl.value;
    autoResizeComposer();
    syncComposerUi();
  });

  composerLocInputEl?.addEventListener('input', () => {
    composerLocation = composerLocInputEl.value;
    syncComposerUi();
  });

  const onComposerKeyDown = (e) => {
    if (e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveQuickComposer();
    }
  };
  composerTitleEl?.addEventListener('keydown', onComposerKeyDown);
  composerBodyEl?.addEventListener('keydown', onComposerKeyDown);
  composerLocInputEl?.addEventListener('keydown', onComposerKeyDown);

  // Paste images/videos into quick composer
  composerCardEl?.addEventListener('paste', (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const mediaFiles = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f && (f.type.startsWith('image/') || f.type.startsWith('video/'))) {
          mediaFiles.push(f);
        }
      }
    }
    if (mediaFiles.length) {
      e.preventDefault();
      handleComposerFiles(mediaFiles);
    }
  });

  // Drag & drop images/videos onto quick composer
  let dragDepth = 0;
  composerCardEl?.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    composerCardEl.classList.add('is-dragover');
  });
  composerCardEl?.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  composerCardEl?.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) composerCardEl.classList.remove('is-dragover');
  });
  composerCardEl?.addEventListener('drop', (e) => {
    dragDepth = 0;
    composerCardEl.classList.remove('is-dragover');
    const files = Array.from(e.dataTransfer?.files || []).filter(
      (f) => f.type.startsWith('image/') || f.type.startsWith('video/') || ALLOWED_NOTE_VIDEO_EXT_RE.test(f.name || '')
    );
    if (files.length) {
      e.preventDefault();
      handleComposerFiles(files);
    }
  });

  // Composer toolbar buttons
  btnInsertTagEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    setTagPickerOpen(!tagPickerOpen);
  });

  hostEl.querySelector('#btnFnPickMedia')?.addEventListener('click', () => {
    composerFileInputEl?.click();
  });

  composerFileInputEl?.addEventListener('change', () => {
    const files = composerFileInputEl.files;
    if (files && files.length) {
      handleComposerFiles(files);
    }
    composerFileInputEl.value = '';
  });

  btnToggleLocEl?.addEventListener('click', () => {
    composerLocationVisible = !composerLocationVisible;
    if (composerLocRowEl) composerLocRowEl.hidden = !composerLocationVisible;
    syncComposerUi();
    if (composerLocationVisible) composerLocInputEl?.focus();
  });

  hostEl.querySelector('#btnFnExpandEditor')?.addEventListener('click', () => {
    const carriedBody = composeBodyWithAttachments(composerBodyEl?.value || '', composerAttachments);
    const carriedTitle = String(composerTitleEl?.value || '').trim();
    const carriedLocation = String(composerLocInputEl?.value || '').trim();
    if (carriedTitle || carriedBody || carriedLocation) {
      draftTitle = carriedTitle;
      draftBody = carriedBody;
      draftLocation = carriedLocation;
    }
    openNoteEditorDrawer(null);
  });

  btnQuickSaveEl?.addEventListener('click', saveQuickComposer);

  // Close tag picker on outside click
  outsideClickHandler = (e) => {
    if (!tagPickerOpen) return;
    if (!tagPickerEl?.contains(e.target) && !btnInsertTagEl?.contains(e.target)) {
      setTagPickerOpen(false);
    }
  };
  document.addEventListener('click', outsideClickHandler);

  // IME-safe live search input
  searchInputEl?.addEventListener('compositionstart', () => {
    isSearchComposing = true;
  });
  searchInputEl?.addEventListener('compositionend', () => {
    isSearchComposing = false;
    searchText = searchInputEl.value;
    if (btnClearSearchEl) btnClearSearchEl.hidden = !searchText;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => fetchNotes({ silent: true }), 180);
  });
  searchInputEl?.addEventListener('input', () => {
    searchText = searchInputEl.value;
    if (btnClearSearchEl) btnClearSearchEl.hidden = !searchText;
    if (isSearchComposing) return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => fetchNotes({ silent: true }), 220);
  });
  btnClearSearchEl?.addEventListener('click', () => {
    searchText = '';
    if (searchInputEl) {
      searchInputEl.value = '';
      searchInputEl.focus();
    }
    btnClearSearchEl.hidden = true;
    fetchNotes({ silent: true });
  });

  // Left rail status .ios-seg switch
  hostEl.querySelectorAll('#fnStatusSeg [data-note-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-note-status') || 'active';
      if (next === statusFilter) return;
      statusFilter = next;
      selectedDate = '';
      activeTag = '';
      syncStatusSegActive();
      fetchNotes({ refreshRail: true });
    });
  });

  // Toolbar view mode .ios-seg switch (瀑布流 | 时间流)
  hostEl.querySelectorAll('#fnViewModeSeg [data-view-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-view-mode') || 'masonry';
      if (next === viewMode) return;
      viewMode = next;
      saveStoredViewMode(viewMode);
      syncViewModeSegActive();
      renderFeed();
    });
  });

  // Export Markdown & JSON
  hostEl.querySelector('#btnExportNotesMd')?.addEventListener('click', async () => {
    try {
      await downloadAuthedFile('/api/personal/notes/export?format=md', 'personal-notes.md');
      toast('已导出 Markdown 文件', 'ok');
    } catch (err) {
      toast(err?.message || '导出 Markdown 失败', 'danger');
    }
  });

  hostEl.querySelector('#btnExportNotesJson')?.addEventListener('click', async () => {
    try {
      await downloadAuthedFile('/api/personal/notes/export?format=json', 'personal-notes.json');
      toast('已导出 JSON 备份文件', 'ok');
    } catch (err) {
      toast(err?.message || '导出 JSON 失败', 'danger');
    }
  });

  // Responsive ResizeObserver for adaptive Masonry column count
  if (typeof ResizeObserver !== 'undefined' && feedContainerEl) {
    masonryResizeObserver = new ResizeObserver((entries) => {
      if (destroyed || viewMode !== 'masonry' || loading || !notes.length) return;
      const w = entries[0]?.contentRect?.width || feedContainerEl.clientWidth;
      const nextCols = computeMasonryColumns(w);
      if (nextCols !== currentMasonryCols) {
        renderFeed();
      }
    });
    masonryResizeObserver.observe(feedContainerEl);
  }

  // Initial load
  renderRailDynamic();
  renderToolbarDynamic();
  renderTagPickerPopover();
  await fetchNotes();

  return () => {
    destroyed = true;
    clearTimeout(searchTimer);
    if (masonryResizeObserver) {
      masonryResizeObserver.disconnect();
      masonryResizeObserver = null;
    }
    if (outsideClickHandler) {
      document.removeEventListener('click', outsideClickHandler);
      outsideClickHandler = null;
    }
    cleanupActiveEditor();
    if (document.querySelector('#activeDrawerBody.is-ps-doc-drawer-body')) {
      closeDrawer(true);
    }
  };
}
