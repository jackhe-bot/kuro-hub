/**
 * HomeNet Hub — 随手记 (Personal Notes · Desktop 2-Column Glass Workbench)
 * Left Rail (~296px): Search, Status Switch, Interactive Month Calendar, Markdown/JSON Export
 * Right Stage: Compact Top Strip + Full-Height Timeline Stream
 * Right Edge Tab & Top Action: Slide-out Feishu-Style Rich Document Drawer (Create & Edit)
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
  currentYearMonth,
  downloadAuthedFile,
  fmtNoteDateTime,
  isoToLocalDateTimeValue,
  localDateTimeValueToIso,
  openImageLightbox,
  todayIsoDate,
} from '../personal-utils.js';
import { bindPager, pageInfo, pagerHtml } from '../pagination.js';

const MAX_NOTE_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_NOTE_VIDEO_BYTES = 100 * 1024 * 1024;
const ALLOWED_NOTE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const ALLOWED_NOTE_VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']);
const ALLOWED_NOTE_VIDEO_EXT_RE = /\.(mp4|webm|mov|ogv)$/i;
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

const NOTE_SVG_PEN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const NOTE_SVG_PIN = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>';
const NOTE_SVG_CLOCK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>';
const NOTE_SVG_CHECK = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
const NOTE_SVG_COPY = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const NOTE_SVG_VIDEO = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/></svg>';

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
  return `<div class="ps-md-video-card" data-note-media-stop="1"><video class="ps-note-video" controls playsinline preload="metadata" src="${esc(safeSrc)}"></video><div class="ps-md-video-caption">${NOTE_SVG_VIDEO}<span class="truncate">${esc(title)}</span></div></div>`;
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
  // Highlight (==text==)
  s = s.replace(/==([^\s=](?:[^\n=]*?[^\s=])?)==/g, '<mark class="ps-md-mark">$1</mark>');
  // Underline (++text++)
  s = s.replace(/\+\+([^\s+](?:[^\n+]*?[^\s+])?)\+\+/g, '<u class="ps-md-u">$1</u>');
  // Bold + Italic (***text***)
  s = s.replace(/\*\*\*([^\s*](?:[^\n*]*?[^\s*])?)\*\*\*/g, '<strong><em>$1</em></strong>');
  // Bold (**text**)
  s = s.replace(/\*\*([^\s*](?:[^\n*]*?[^\s*])?)\*\*/g, '<strong>$1</strong>');
  // Strikethrough (~~text~~)
  s = s.replace(/~~([^\s~](?:[^\n~]*?[^\s~])?)~~/g, '<del class="ps-md-del">$1</del>');
  // Italic (*text*)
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

  // 1. Protect inline code spans first (never parse images / #tags / emphasis / links inside code)
  let work = extractInlineCodeSpans(clean, inlineCodes);

  // 2. Parse Markdown inline images ![alt](url) and inline videos ![video:title](url)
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

  // 3. Parse Markdown links [text](url) with strict protocol validation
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

  // 3b. Parse GFM angle-bracket autolinks <https://...> and <mailto:...>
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

  // 4. Strictly HTML-escape all remaining raw text before any HTML emission
  let html = esc(work);

  // 5. Bare http:// and https:// auto-links (protected from #tag / emphasis mangling)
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

  // 6. Inline rich-text emphasis (highlight, bold, italic, strikethrough)
  html = applyInlineEmphasis(html);

  // 7. Clickable #tag pills (only in normal text, never inside code or URLs)
  html = html.replace(
    /(^|[\s,，。；;、()（）【】「」>])#([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,23})(?=$|[\s,，。；;、()（）【】「」!?！？<])/g,
    (full, prefix, tag) => {
      if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(tag)) {
        return full;
      }
      return `${prefix}<button type="button" class="hn-hash-label is-tag ps-md-tag" data-note-tag="${tag}" title="按 #${tag} 筛选随手记"><span class="hn-hash-mark">#</span>${tag}</button>`;
    }
  );

  // 8. Restore protected placeholders in reverse order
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

    // Skip blank lines
    if (!line.trim()) {
      i++;
      continue;
    }

    // 1. Fenced code block (```lang ... ``` or ~~~lang ... ~~~)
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
        `<div class="ps-md-code-block"><div class="ps-md-code-head"><span class="ps-md-code-lang">${langLabel}</span><button type="button" class="ps-md-code-copy" data-md-copy-code aria-label="复制代码">${NOTE_SVG_COPY}<span>复制</span></button></div><pre class="ps-md-code-pre"><code>${esc(codeText)}</code></pre></div>`
      );
      continue;
    }

    // 2. Headings (# to #### — strictly requires space after # so #tag is never treated as heading)
    const headingMatch = /^[ \t]{0,3}(#{1,4})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(`<h${level} class="ps-md-h${level}">${renderNoteInline(headingMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // 3. Horizontal rule (--- / *** / ___)
    if (isMdHrLine(line)) {
      blocks.push('<hr class="ps-md-hr" />');
      i++;
      continue;
    }

    // 4. Blockquote (> ...)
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

    // 5. Simple GFM Table (| a | b | + |---|---|)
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

    // 6. Unordered list & GFM Task checkboxes (- / * / +) with recursive nesting support
    if (/^[ \t]*[-*+][ \t]+/.test(line)) {
      const baseIndent = (line.match(/^([ \t]*)/)?.[1] || '').replace(/\t/g, '  ').length;
      const items = [];
      let allTasks = true;
      const isTaskLine = (raw) => /^[ \t]*[-*+][ \t]+\[([ xX])\](?:[ \t]+.*)?$/.test(raw);
      const firstIsTask = isTaskLine(line);
      while (i < total) {
        if (!lines[i].trim()) {
          // Coalesce loose task lists (e.g. tiptap-markdown emits blank line between task items)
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
            }" aria-hidden="true">${checked ? NOTE_SVG_CHECK : ''}</span><span class="ps-md-task-text">${renderNoteInline(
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

    // 7. Ordered list (1. ...) with recursive nesting support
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

    // 8. Paragraph (preserves single newlines as <br /> for plain-text compatibility)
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
        blocks.push(
          `<div class="ps-md-media-block">${paraLines.map((l) => renderNoteInline(l)).join('')}</div>`
        );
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

function extractTopNoteTags(noteList, activeQuery = '') {
  const counts = new Map();
  const tagRe = /(^|[\s,，。；;、()（）【】「」>])#([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,23})(?=$|[\s,，。；;、()（）【】「」!?！？])/g;
  for (const n of Array.isArray(noteList) ? noteList : []) {
    const raw = `${n.title || ''}\n${n.body || ''}`
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`\n]+`/g, ' ');
    let m;
    tagRe.lastIndex = 0;
    while ((m = tagRe.exec(raw)) !== null) {
      const tag = m[2];
      if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(tag)) continue;
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  const sorted = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([tag]) => tag);

  const activeMatch = /^#([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,23})$/.exec(String(activeQuery || '').trim());
  if (activeMatch && !sorted.includes(activeMatch[1])) {
    sorted.unshift(activeMatch[1]);
  }
  return sorted.slice(0, 6);
}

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

function shiftYearMonth(ym, delta) {
  const [yStr, mStr] = String(ym || currentYearMonth()).split('-');
  const d = new Date(Number(yStr) || new Date().getFullYear(), (Number(mStr) || 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function buildMonthCells(ym) {
  const [yStr, mStr] = String(ym || currentYearMonth()).split('-');
  const year = Number(yStr) || new Date().getFullYear();
  const monthIdx = (Number(mStr) || 1) - 1;
  const firstDay = new Date(year, monthIdx, 1);
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
  // Monday = 0 ... Sunday = 6
  const leadBlanks = (firstDay.getDay() + 6) % 7;
  const cells = [];
  for (let i = 0; i < leadBlanks; i++) {
    cells.push({ empty: true });
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    cells.push({ empty: false, day, iso });
  }
  return { year, month: monthIdx + 1, cells };
}

export async function renderView(hostEl, ctx) {
  let destroyed = false;
  let reqSeq = 0;
  let searchTimer = null;
  let activeEditorCleanup = null;

  // Query & filter state
  let queryText = '';
  let statusFilter = 'active'; // active | archived | all
  let viewMonth = currentYearMonth();
  let filterByMonth = false;
  let selectedDate = ''; // '' or 'YYYY-MM-DD'
  let currentPage = 1;
  let pageSize = 10;

  // Fetched data
  let loading = true;
  let loadError = '';
  let notes = [];
  let totalCount = 0;
  let archivedCount = 0;
  let calendarCounts = {};

  // In-memory unpublished draft for new-note Feishu drawer
  let draftTitle = '';
  let draftBody = '';
  let draftLocation = '';
  let draftOccurredAt = '';

  function hasDraft() {
    return Boolean(draftTitle.trim() || draftBody.trim());
  }

  function syncDraftIndicators() {
    const active = hasDraft();
    const tabBtn = hostEl.querySelector('#btnOpenNoteComposerTab');
    if (tabBtn) {
      tabBtn.classList.toggle('has-draft', active);
      tabBtn.setAttribute('title', active ? '继续编辑未发布草稿' : '记一条随手记');
    }
    const topBtn = hostEl.querySelector('#btnOpenNoteComposerTop');
    if (topBtn) {
      topBtn.classList.toggle('has-draft', active);
      topBtn.setAttribute('title', active ? '继续编辑未发布草稿' : '打开右侧文档编辑器记一条');
    }
  }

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

  async function fetchNotes({ silent = false, resetPage = false, scrollTop = false } = {}) {
    if (resetPage) currentPage = 1;
    const seq = ++reqSeq;
    if (!silent) {
      loading = true;
      loadError = '';
      render();
    }
    try {
      const params = new URLSearchParams({
        status: statusFilter,
        limit: String(pageSize),
        offset: String((currentPage - 1) * pageSize),
      });
      if (queryText.trim()) params.set('q', queryText.trim());
      if (selectedDate) {
        params.set('month', selectedDate.slice(0, 7));
        params.set('date', selectedDate);
      } else if (filterByMonth) {
        params.set('month', viewMonth);
      }
      const res = await apiGet(`/api/personal/notes?${params.toString()}`);
      if (destroyed || seq !== reqSeq) return;
      totalCount = Number(res?.total || 0);
      archivedCount = Number(res?.archivedCount || 0);
      const maxPage = Math.max(1, Math.ceil(totalCount / pageSize));
      if (currentPage > maxPage) {
        currentPage = maxPage;
        return fetchNotes({ silent: true, scrollTop });
      }
      notes = Array.isArray(res?.notes) ? res.notes : [];
      calendarCounts = res?.calendarCounts && typeof res.calendarCounts === 'object' ? res.calendarCounts : {};

      if (statusFilter === 'active' && !queryText.trim() && !filterByMonth && !selectedDate) {
        ctx.store.set({ personalNotesSummary: { total: totalCount } });
      }
      loading = false;
      loadError = '';
      render({ scrollTop });
    } catch (err) {
      if (destroyed || seq !== reqSeq) return;
      loading = false;
      loadError = err?.message || '加载随手记失败';
      render({ scrollTop });
    }
  }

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
      : hasDraft()
        ? '已恢复未发布草稿 · 关闭抽屉自动暂存'
        : '飞书式所见即所得文档 · 关闭自动保留草稿';

    openDrawer({
      title: isEdit ? '编辑随手记' : '写随手记',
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
                ${NOTE_SVG_CLOCK}
                <input
                  id="psDocOccurredAt"
                  class="ps-doc-meta-input is-datetime"
                  type="datetime-local"
                  value="${esc(currentOccurredAt)}"
                />
              </label>
              <label class="ps-doc-meta-item is-location" title="记录地点（可选）">
                ${NOTE_SVG_PIN}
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

        // Observe drawer closing / removal so editor & floating menus never leak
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
              await fetchNotes({ silent: true });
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
              syncDraftIndicators();
              toast('随手记已发布', 'ok');
              disposeEditor();
              close();
              await fetchNotes({ silent: true, resetPage: true, scrollTop: true });
            }
          } catch (err) {
            toast(err?.message || (isEdit ? '保存修改失败' : '发布随手记失败'), 'danger');
            submitting = false;
            syncSubmitBtn();
          }
        };

        // Sync metadata inputs (and persist draft in create mode)
        titleInput?.addEventListener('input', () => {
          currentTitle = titleInput.value;
          if (!isEdit) {
            draftTitle = currentTitle;
            syncDraftIndicators();
          }
        });
        timeInput?.addEventListener('input', () => {
          currentOccurredAt = timeInput.value;
          if (!isEdit) {
            draftOccurredAt = currentOccurredAt;
          }
        });
        locInput?.addEventListener('input', () => {
          currentLocation = locInput.value;
          if (!isEdit) {
            draftLocation = currentLocation;
          }
        });

        // Ctrl+Enter / Cmd+Enter submit from meta inputs as well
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

        // Mount Feishu-grade rich text editor
        Promise.resolve()
          .then(() =>
            createKuroRichEditor(editorHost, {
              initialMarkdown: currentBody,
              placeholder: '记录此刻的想法、工作灵感或待办清单，键入 / 呼出指令菜单，支持直接粘贴或拖拽图片与视频…',
              onChange: (md) => {
                currentBody = String(md ?? '');
                if (!isEdit) {
                  draftBody = currentBody;
                  syncDraftIndicators();
                }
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

  function render({ scrollTop = false } = {}) {
    if (destroyed) return;

    const todayStr = todayIsoDate();
    const curYm = currentYearMonth();
    const cal = buildMonthCells(viewMonth);
    const monthPrefix = `${viewMonth}-`;
    let monthNoteTotal = 0;
    for (const [dayKey, cnt] of Object.entries(calendarCounts)) {
      if (dayKey.startsWith(monthPrefix)) monthNoteTotal += Number(cnt || 0);
    }

    const visibleNotes = notes;
    const pager = pageInfo(totalCount, currentPage, pageSize);
    const prevViewportScroll = scrollTop ? 0 : hostEl.querySelector('#psTimelineViewport')?.scrollTop || 0;

    const hasActiveFilter = Boolean(queryText.trim() || selectedDate || filterByMonth);
    const statusTitle =
      statusFilter === 'archived' ? '已归档' : statusFilter === 'all' ? '全部随手记' : '随手记';
    const topTags = extractTopNoteTags(visibleNotes, queryText);
    const normalizedQuery = queryText.trim();
    const draftActive = hasDraft();

    const activeFocusId = document.activeElement?.id || '';
    const prevSelStart = activeFocusId === 'psNotesSearch' ? document.activeElement.selectionStart : null;
    const prevSelEnd = activeFocusId === 'psNotesSearch' ? document.activeElement.selectionEnd : null;

    hostEl.innerHTML = `
      <div class="ps-notes-layout">
        <!-- LEFT RAIL (~296px Sticky Tools) -->
        <aside class="ps-notes-rail" aria-label="随手记筛选与日历">
          <section class="bento-card ps-rail-card">
            <div class="ps-search-box">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input
                type="text"
                id="psNotesSearch"
                placeholder="搜索标题、正文、#标签或地点…"
                value="${esc(queryText)}"
                autocomplete="off"
              />
              ${queryText ? `<button type="button" class="ps-search-clear" id="btnClearNoteSearch" aria-label="清空搜索">×</button>` : ''}
            </div>

            <div class="ios-segmented ps-notes-status-seg" role="tablist" aria-label="状态切换">
              <button type="button" class="ios-seg-btn ${statusFilter === 'active' ? 'active' : ''}" data-note-status="active">使用中</button>
              <button type="button" class="ios-seg-btn ${statusFilter === 'archived' ? 'active' : ''}" data-note-status="archived">已归档${archivedCount > 0 ? ` (${archivedCount})` : ''}</button>
              <button type="button" class="ios-seg-btn ${statusFilter === 'all' ? 'active' : ''}" data-note-status="all">全部</button>
            </div>
          </section>

          <!-- Interactive Month Calendar Card -->
          <section class="bento-card ps-rail-card" aria-label="月份日历筛选">
            <div class="ps-cal-head">
              <span class="ps-cal-month-label">${cal.year} 年 ${cal.month} 月</span>
              <div class="ps-cal-nav">
                ${viewMonth !== curYm ? `<button type="button" class="btn btn-ghost btn-sm" id="btnCalToday" style="height:26px;padding:0 8px;font-size:11px;">本月</button>` : ''}
                <button type="button" class="ps-cal-nav-btn" id="btnCalPrev" aria-label="上一月">‹</button>
                <button type="button" class="ps-cal-nav-btn" id="btnCalNext" aria-label="下一月">›</button>
              </div>
            </div>

            <div class="ps-cal-weekdays">
              ${WEEKDAYS.map((w) => `<span class="ps-cal-weekday">${w}</span>`).join('')}
            </div>

            <div class="ps-cal-grid">
              ${cal.cells
                .map((cell) => {
                  if (cell.empty) {
                    return `<span class="ps-cal-cell is-empty" aria-hidden="true"></span>`;
                  }
                  const cnt = Number(calendarCounts[cell.iso] || 0);
                  const isToday = cell.iso === todayStr;
                  const isSelected = cell.iso === selectedDate;
                  return `
                    <button
                      type="button"
                      class="ps-cal-cell ${isToday ? 'is-today' : ''} ${cnt > 0 ? 'has-notes' : ''} ${isSelected ? 'is-selected' : ''}"
                      data-cal-date="${esc(cell.iso)}"
                      title="${esc(cell.iso)}${cnt > 0 ? ` · ${cnt} 条记录` : ''}"
                    >
                      <span>${cell.day}</span>
                      ${
                        cnt > 0
                          ? `<span class="ps-cal-dot-row"><span class="ps-cal-dot"></span>${cnt > 1 ? `<span class="ps-cal-cnt">${cnt}</span>` : ''}</span>`
                          : ''
                      }
                    </button>
                  `;
                })
                .join('')}
            </div>

            <div class="ps-cal-foot">
              <span>本月有 <strong class="mono">${monthNoteTotal}</strong> 条</span>
              <div style="display:inline-flex;gap:6px;align-items:center;">
                ${
                  selectedDate
                    ? `<button type="button" class="btn btn-ghost btn-sm" id="btnCalClearDate" style="height:24px;padding:0 7px;font-size:11px;">清除日期</button>`
                    : `<button type="button" class="btn btn-ghost btn-sm" id="btnCalToggleMonth" style="height:24px;padding:0 7px;font-size:11px;">${filterByMonth ? '显示全部月份' : '仅看本月'}</button>`
                }
              </div>
            </div>
          </section>

          <!-- Export Actions -->
          <section class="bento-card ps-rail-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-size:12.5px;font-weight:650;color:var(--text-primary);">备份与导出</span>
              <span class="mono muted" style="font-size:11px;">共 ${totalCount} 条</span>
            </div>
            <div class="ps-export-row">
              <button type="button" class="btn btn-tonal btn-sm" id="btnExportNotesMd">导出 Markdown</button>
              <button type="button" class="btn btn-tonal btn-sm" id="btnExportNotesJson">导出 JSON</button>
            </div>
          </section>
        </aside>

        <!-- RIGHT COLUMN: Compact Top Strip + Full-Height Timeline -->
        <div class="ps-notes-main">
          <header class="ps-timeline-top-strip" aria-label="随手记操作栏">
            <div class="ps-timeline-top-left">
              <span class="ps-timeline-top-title">
                <span>${esc(statusTitle)}</span>
                <span class="ps-timeline-top-sep" aria-hidden="true">·</span>
                <span class="ps-timeline-top-count mono">${totalCount} 条</span>
              </span>
              ${
                topTags.length
                  ? `<div class="ps-top-tag-pills" aria-label="快捷标签筛选">
                      ${topTags
                        .map((tag) => {
                          const hashTag = `#${tag}`;
                          const isActive = normalizedQuery === hashTag;
                          return `<button type="button" class="ps-top-tag-pill ${isActive ? 'is-active' : ''}" data-top-tag="${esc(tag)}" title="${isActive ? `取消 #${esc(tag)} 筛选` : `按 #${esc(tag)} 筛选`}"><span class="ps-top-tag-hash">#</span>${esc(tag)}</button>`;
                        })
                        .join('')}
                    </div>`
                  : ''
              }
            </div>
            <div class="ps-timeline-top-right">
              <button
                type="button"
                class="btn btn-primary btn-sm ps-top-compose-btn ${draftActive ? 'has-draft' : ''}"
                id="btnOpenNoteComposerTop"
                title="${draftActive ? '继续编辑未发布草稿' : '打开右侧文档编辑器记一条'}"
              >
                ${NOTE_SVG_PEN}
                <span>记一条</span>
                <span class="ps-top-draft-dot" aria-hidden="true"></span>
              </button>
            </div>
          </header>

          ${
            hasActiveFilter
              ? `
            <div class="ps-filter-banner">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong>当前筛选：</strong>
                ${selectedDate ? `<span class="badge badge-accent mono">日期 ${esc(selectedDate)}</span>` : ''}
                ${!selectedDate && filterByMonth ? `<span class="badge badge-accent mono">月份 ${esc(viewMonth)}</span>` : ''}
                ${queryText.trim() ? `<span class="badge badge-indigo">关键词「${esc(queryText.trim())}」</span>` : ''}
                <span class="mono">匹配 ${totalCount} 条</span>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="btnClearAllNoteFilters">清除筛选</button>
            </div>
          `
              : ''
          }

          <!-- Timeline Stage (Full-Height Bounded Viewport + Pager) -->
          <div class="ps-timeline-stage">
            <div class="ps-timeline-viewport" id="psTimelineViewport">
              ${
                loading
                  ? renderViewLoadingStageHtml({
                      title: '正在加载随手记',
                      subtitle: '读取最近记录与时间线…',
                      layout: 'table',
                      tone: 'blue',
                      compact: true,
                    })
                  : loadError
                    ? `<div class="bento-card">${emptyStateHtml({
                        title: '加载随手记失败',
                        desc: loadError,
                        actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnRetryNotesLoad">重试</button>`,
                      })}</div>`
                    : visibleNotes.length
                      ? `<div class="ps-timeline">
                          ${visibleNotes
                            .map((n) => {
                              const imgs = (Array.isArray(n.images) ? n.images : [])
                                .map((u) => safeUrl(u, { allowRelative: true }))
                                .filter(Boolean);
                              const gridCols = imgs.length === 1 ? '1' : imgs.length === 2 || imgs.length === 4 ? '2' : '3';
                              return `
                                <div class="ps-timeline-item ${n.archived ? 'is-archived' : ''}" data-note-item-id="${esc(n.id)}">
                                  <div class="ps-timeline-node">
                                    <span class="ps-timeline-time mono">${esc(fmtNoteDateTime(n.occurredAt))}</span>
                                    <span class="ps-timeline-rel">${esc(fmtRelative(n.occurredAt))}</span>
                                    ${n.location ? `<span class="ps-timeline-loc">${NOTE_SVG_PIN}<span>${esc(n.location)}</span></span>` : ''}
                                    ${n.archived ? `<span class="badge badge-neutral">已归档</span>` : ''}
                                  </div>
                                  <article class="ps-note-card ${n.archived ? 'is-archived' : ''}" data-note-card-id="${esc(n.id)}">
                                    <div class="ps-note-card-content">
                                      ${n.title ? `<h3 class="ps-note-card-title">${esc(n.title)}</h3>` : ''}
                                      ${n.body ? `<div class="ps-note-card-body is-md">${renderNoteMarkdown(n.body)}</div>` : ''}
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
                                                <button type="button" class="ps-note-img-btn" data-note-img-note="${esc(n.id)}" data-note-img-idx="${idx}" aria-label="查看大图 ${idx + 1}">
                                                  <img src="${esc(src)}" alt="附件图片 ${idx + 1}" loading="lazy" />
                                                </button>
                                              `;
                                                })
                                                .join('')}
                                            </div>`
                                          : ''
                                      }
                                    </div>
                                    <footer class="ps-note-card-foot">
                                      <div class="ps-note-card-actions">
                                        ${
                                          n.archived
                                            ? `
                                              <button type="button" class="btn btn-tonal btn-sm" data-note-restore="${esc(n.id)}">恢复</button>
                                              <button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger-text);" data-note-delete="${esc(n.id)}" data-note-archived="1">删除</button>
                                            `
                                            : `
                                              <button type="button" class="btn btn-ghost btn-sm" data-note-edit="${esc(n.id)}">编辑</button>
                                              <button type="button" class="btn btn-ghost btn-sm" data-note-archive="${esc(n.id)}">归档</button>
                                              <button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger-text);" data-note-delete="${esc(n.id)}" data-note-archived="0">删除</button>
                                            `
                                        }
                                      </div>
                                    </footer>
                                  </article>
                                </div>
                              `;
                            })
                            .join('')}
                        </div>`
                      : `<div class="bento-card">${emptyStateHtml({
                          title: hasActiveFilter ? '没有符合筛选条件的随手记' : statusFilter === 'archived' ? '归档箱为空' : '还没有随手记',
                          desc: hasActiveFilter
                            ? '尝试清除日期或关键词筛选条件，或切换到「全部」状态查看。'
                            : '点击右上角或屏幕右侧的「记一条」打开飞书式文档抽屉，写下第一条图文灵感吧。',
                          actionHtml: hasActiveFilter
                            ? `<button type="button" class="btn btn-tonal btn-sm" id="btnEmptyClearFilters">清除筛选</button>`
                            : statusFilter !== 'archived'
                              ? `<button type="button" class="btn btn-primary btn-sm" id="btnEmptyOpenComposer">${NOTE_SVG_PEN}<span>写第一条随手记</span></button>`
                              : '',
                        })}</div>`
              }
            </div>
            ${
              !loading && !loadError && totalCount > 0
                ? `<div class="ps-timeline-pager" id="psNotesPager">${pagerHtml(pager, '随手记分页')}</div>`
                : ''
            }
          </div>
        </div>
      </div>

      <!-- Right-Edge Docked Glass Compose Tab -->
      <button
        type="button"
        class="ps-right-compose-tab ${draftActive ? 'has-draft' : ''}"
        id="btnOpenNoteComposerTab"
        title="${draftActive ? '继续编辑未发布草稿' : '记一条随手记'}"
        aria-label="${draftActive ? '继续编辑随手记草稿' : '打开右侧编辑器记一条随手记'}"
      >
        <span class="ps-right-tab-ic">${NOTE_SVG_PEN}</span>
        <span class="ps-right-tab-text">记一条</span>
        <span class="ps-right-tab-draft" aria-hidden="true">
          <span class="ps-right-tab-dot"></span>
          <span class="ps-right-tab-draft-label">草稿</span>
        </span>
      </button>
    `;

    const vpEl = hostEl.querySelector('#psTimelineViewport');
    if (vpEl && prevViewportScroll > 0) {
      vpEl.scrollTop = prevViewportScroll;
    }

    const pagerHost = hostEl.querySelector('#psNotesPager');
    if (pagerHost && totalCount > 0) {
      bindPager(pagerHost, pager, (nextPage, nextSize) => {
        currentPage = nextPage;
        pageSize = nextSize;
        fetchNotes({ silent: true, scrollTop: true });
      });
    }

    // Restore focus for search input if re-rendered while typing
    if (activeFocusId === 'psNotesSearch') {
      const el = hostEl.querySelector('#psNotesSearch');
      if (el) {
        el.focus({ preventScroll: true });
        if (typeof prevSelStart === 'number' && typeof prevSelEnd === 'number') {
          try {
            el.setSelectionRange(prevSelStart, prevSelEnd);
          } catch {
            // ignore
          }
        }
      }
    }

    bindEvents();
  }

  function bindEvents() {
    // Open Feishu rich doc drawer (top button, right dock tab, empty CTA)
    const openNewDrawer = () => openNoteEditorDrawer(null);
    hostEl.querySelector('#btnOpenNoteComposerTop')?.addEventListener('click', openNewDrawer);
    hostEl.querySelector('#btnOpenNoteComposerTab')?.addEventListener('click', openNewDrawer);
    hostEl.querySelector('#btnEmptyOpenComposer')?.addEventListener('click', openNewDrawer);

    // Top quick #tag filter pills
    hostEl.querySelectorAll('[data-top-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.getAttribute('data-top-tag') || '';
        if (!tag) return;
        const hashTag = `#${tag}`;
        queryText = queryText.trim() === hashTag ? '' : hashTag;
        const searchBox = hostEl.querySelector('#psNotesSearch');
        if (searchBox) searchBox.value = queryText;
        fetchNotes({ silent: true, resetPage: true, scrollTop: true });
      });
    });

    // Search input
    const searchEl = hostEl.querySelector('#psNotesSearch');
    searchEl?.addEventListener('input', () => {
      queryText = searchEl.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => fetchNotes({ silent: true, resetPage: true, scrollTop: true }), 260);
    });

    hostEl.querySelector('#btnClearNoteSearch')?.addEventListener('click', () => {
      queryText = '';
      fetchNotes({ resetPage: true, scrollTop: true });
    });

    // Status segmented control
    hostEl.querySelectorAll('[data-note-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-note-status') || 'active';
        if (next === statusFilter) return;
        statusFilter = next;
        fetchNotes({ resetPage: true, scrollTop: true });
      });
    });

    // Calendar navigation & date click
    hostEl.querySelector('#btnCalPrev')?.addEventListener('click', () => {
      const hadSelected = Boolean(selectedDate);
      viewMonth = shiftYearMonth(viewMonth, -1);
      if (selectedDate && !selectedDate.startsWith(viewMonth)) selectedDate = '';
      if (filterByMonth || hadSelected) fetchNotes({ silent: true, resetPage: true, scrollTop: true });
      else render();
    });

    hostEl.querySelector('#btnCalNext')?.addEventListener('click', () => {
      const hadSelected = Boolean(selectedDate);
      viewMonth = shiftYearMonth(viewMonth, 1);
      if (selectedDate && !selectedDate.startsWith(viewMonth)) selectedDate = '';
      if (filterByMonth || hadSelected) fetchNotes({ silent: true, resetPage: true, scrollTop: true });
      else render();
    });

    hostEl.querySelector('#btnCalToday')?.addEventListener('click', () => {
      const hadSelected = Boolean(selectedDate);
      viewMonth = currentYearMonth();
      if (selectedDate && !selectedDate.startsWith(viewMonth)) selectedDate = '';
      if (filterByMonth || hadSelected) fetchNotes({ silent: true, resetPage: true, scrollTop: true });
      else render();
    });

    hostEl.querySelectorAll('[data-cal-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const iso = btn.getAttribute('data-cal-date') || '';
        selectedDate = selectedDate === iso ? '' : iso;
        fetchNotes({ silent: true, resetPage: true, scrollTop: true });
      });
    });

    hostEl.querySelector('#btnCalClearDate')?.addEventListener('click', () => {
      selectedDate = '';
      fetchNotes({ silent: true, resetPage: true, scrollTop: true });
    });

    hostEl.querySelector('#btnCalToggleMonth')?.addEventListener('click', () => {
      filterByMonth = !filterByMonth;
      fetchNotes({ resetPage: true, scrollTop: true });
    });

    const clearAll = () => {
      queryText = '';
      selectedDate = '';
      filterByMonth = false;
      fetchNotes({ resetPage: true, scrollTop: true });
    };
    hostEl.querySelector('#btnClearAllNoteFilters')?.addEventListener('click', clearAll);
    hostEl.querySelector('#btnEmptyClearFilters')?.addEventListener('click', clearAll);
    hostEl.querySelector('#btnRetryNotesLoad')?.addEventListener('click', () => fetchNotes());

    // Exports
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

    // Note item actions
    hostEl.querySelectorAll('[data-note-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-note-edit');
        const note = notes.find((x) => x.id === id);
        if (note) openNoteEditorDrawer(note);
      });
    });

    hostEl.querySelectorAll('[data-note-archive]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-note-archive');
        try {
          await apiPost(`/api/personal/notes/${encodeURIComponent(id)}/archive`);
          toast('已归档该条随手记', 'ok');
          await fetchNotes({ silent: true });
        } catch (err) {
          toast(err?.message || '归档失败', 'danger');
        }
      });
    });

    hostEl.querySelectorAll('[data-note-restore]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-note-restore');
        try {
          await apiPost(`/api/personal/notes/${encodeURIComponent(id)}/restore`);
          toast('已恢复到使用中列表', 'ok');
          await fetchNotes({ silent: true });
        } catch (err) {
          toast(err?.message || '恢复失败', 'danger');
        }
      });
    });

    hostEl.querySelectorAll('[data-note-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-note-delete');
        const isArchived = btn.getAttribute('data-note-archived') === '1';
        const ok = await confirmAction({
          title: isArchived ? '删除已归档随手记' : '删除随手记',
          message: isArchived
            ? '确认删除这条已归档随手记吗？删除后将无法在列表中恢复。'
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
          await fetchNotes({ silent: true });
        } catch (err) {
          toast(err?.message || '删除失败', 'danger');
        }
      });
    });

    // Legacy attachment grid lightbox
    hostEl.querySelectorAll('[data-note-img-note]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-note-img-note');
        const idx = Number(btn.getAttribute('data-note-img-idx')) || 0;
        const note = notes.find((x) => x.id === id);
        if (note && Array.isArray(note.images)) {
          openImageLightbox(note.images, idx);
        }
      });
    });

    // Timeline Markdown interactions: inline image lightbox + code copy + clickable #tag filter
    const timelineVp = hostEl.querySelector('#psTimelineViewport');
    bindMdCodeCopyButtons(timelineVp);

    timelineVp?.querySelectorAll('.ps-note-card').forEach((cardEl) => {
      const inlineBtns = Array.from(cardEl.querySelectorAll('.ps-md-inline-img-btn[data-md-img-src]'));
      if (!inlineBtns.length) return;
      const urls = inlineBtns
        .map((b) => b.getAttribute('data-md-img-src') || '')
        .filter(Boolean);
      inlineBtns.forEach((btn, idx) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openImageLightbox(urls, idx);
        });
      });
    });

    timelineVp?.querySelectorAll('[data-note-media-stop], .ps-note-video').forEach((mediaEl) => {
      const stopBubble = (e) => {
        e.stopPropagation();
      };
      mediaEl.addEventListener('click', stopBubble);
      mediaEl.addEventListener('mousedown', stopBubble);
      mediaEl.addEventListener('pointerdown', stopBubble);
    });

    timelineVp?.querySelectorAll('[data-note-tag]').forEach((tagBtn) => {
      tagBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const tag = tagBtn.getAttribute('data-note-tag') || '';
        if (!tag) return;
        const hashTag = `#${tag}`;
        queryText = hashTag;
        const searchBox = hostEl.querySelector('#psNotesSearch');
        if (searchBox) searchBox.value = hashTag;
        fetchNotes({ silent: true, resetPage: true, scrollTop: true });
      });
    });
  }

  await fetchNotes();

  return () => {
    destroyed = true;
    clearTimeout(searchTimer);
    cleanupActiveEditor();
    if (document.querySelector('#activeDrawerBody.is-ps-doc-drawer-body')) {
      closeDrawer(true);
    }
  };
}
