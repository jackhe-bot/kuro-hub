/**
 * Universal Multi-Format Artifact Preview Modal
 * Zero-dependency ES module for Kuro Hub / HomeNet Hub.
 *
 * Supported formats:
 * - Images (png/jpg/jpeg/gif/webp/svg/bmp/ico) with zoom toggle
 * - Video (mp4/webm/mov/mkv/m4v) with native HTML5 player
 * - Audio (mp3/wav/ogg/flac/m4a/aac/opus) with sleek audio card & player
 * - PDF (pdf) with embedded iframe viewer
 * - Markdown (md/markdown) with Rendered / Raw toggle
 * - CSV / TSV (csv/tsv) with parsed table + Raw toggle
 * - HTML (html/htm) with strict sandbox="" iframe preview + Highlighted Source toggle
 * - Config & Code files (json/jsonl/yaml/yml/toml/ini/conf/cfg/env/xml/nginx/dockerfile/sh/bash/ps1/js/mjs/ts/py/sql/css/log/txt...)
 * - Office files (docx/xlsx/pptx) via GET /api/agent-chat/artifacts/:id/office-preview
 */

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'mkv', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus']);
const PDF_EXTS = new Set(['pdf']);
const MARKDOWN_EXTS = new Set(['md', 'markdown']);
const CSV_EXTS = new Set(['csv', 'tsv']);
const HTML_EXTS = new Set(['html', 'htm']);
const OFFICE_EXTS = new Set(['docx', 'xlsx', 'pptx']);

const CONFIG_EXTS = new Set([
  'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'xml', 'nginx',
]);

const CODE_EXTS = new Set([
  'dockerfile', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'sql',
  'css', 'scss', 'less', 'log', 'txt',
  'c', 'h', 'cpp', 'hpp', 'cc', 'go', 'rs', 'java', 'kt', 'rb', 'php', 'makefile', 'gitignore',
]);

const MAX_HIGHLIGHT_CHARS = 350_000;
const MAX_CODE_LINES = 6000;
const MAX_TABLE_ROWS = 2000;

let activeModalClose = null;

/* ============================================================================
 * Security & Formatting Utilities
 * ============================================================================ */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(rawUrl, { allowRelative = true } = {}) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return '';
  if (allowRelative && trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'http:' || proto === 'https:') {
      return parsed.hostname ? parsed.href : '';
    }
    if (proto === 'blob:') {
      return trimmed;
    }
    return '';
  } catch {
    return '';
  }
}

function fmtBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function resolveExt(art) {
  const explicit = String(art?.ext || '').trim().toLowerCase().replace(/^\.+/, '');
  if (explicit) return explicit;
  const name = String(art?.filename || art?.storagePath || art?.title || '').trim();
  const base = name.split(/[\\/]/).pop() || '';
  const lower = base.toLowerCase();
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile';
  if (lower === 'makefile') return 'makefile';
  if (lower === '.env' || lower.startsWith('.env.')) return 'env';
  if (lower === '.gitignore') return 'gitignore';
  const dot = lower.lastIndexOf('.');
  if (dot > 0 && dot < lower.length - 1) {
    return lower.slice(dot + 1).replace(/[^a-z0-9]/g, '');
  }
  return '';
}

function detectFormat(art) {
  const ext = resolveExt(art);
  const mime = String(art?.mimeType || '').toLowerCase();
  const cat = String(art?.category || '').toLowerCase();

  if (IMAGE_EXTS.has(ext) || mime.startsWith('image/')) {
    return { kind: 'image', ext: ext || 'img', badge: (ext || 'IMG').toUpperCase(), tone: 'image', copyable: false };
  }
  if (VIDEO_EXTS.has(ext) || mime.startsWith('video/')) {
    return { kind: 'video', ext: ext || 'mp4', badge: (ext || 'VIDEO').toUpperCase(), tone: 'video', copyable: false };
  }
  if (AUDIO_EXTS.has(ext) || mime.startsWith('audio/')) {
    return { kind: 'audio', ext: ext || 'audio', badge: (ext || 'AUDIO').toUpperCase(), tone: 'audio', copyable: false };
  }
  if (PDF_EXTS.has(ext) || mime === 'application/pdf') {
    return { kind: 'pdf', ext: 'pdf', badge: 'PDF', tone: 'pdf', copyable: false };
  }
  if (OFFICE_EXTS.has(ext)) {
    return { kind: 'office', officeType: ext, ext, badge: ext.toUpperCase(), tone: ext, copyable: false };
  }
  if (mime.includes('wordprocessingml')) {
    return { kind: 'office', officeType: 'docx', ext: 'docx', badge: 'DOCX', tone: 'docx', copyable: false };
  }
  if (mime.includes('spreadsheetml')) {
    return { kind: 'office', officeType: 'xlsx', ext: 'xlsx', badge: 'XLSX', tone: 'xlsx', copyable: false };
  }
  if (mime.includes('presentationml')) {
    return { kind: 'office', officeType: 'pptx', ext: 'pptx', badge: 'PPTX', tone: 'pptx', copyable: false };
  }
  if (HTML_EXTS.has(ext) || mime.includes('text/html') || cat === 'html') {
    return { kind: 'html', ext: ext || 'html', badge: 'HTML', tone: 'html', copyable: true };
  }
  if (MARKDOWN_EXTS.has(ext) || mime.includes('text/markdown')) {
    return { kind: 'markdown', ext: ext || 'md', badge: 'MD', tone: 'markdown', copyable: true };
  }
  if (CSV_EXTS.has(ext) || mime.includes('text/csv') || mime.includes('tab-separated-values')) {
    return { kind: 'csv', ext: ext || 'csv', badge: (ext || 'CSV').toUpperCase(), tone: 'csv', copyable: true };
  }
  if (CONFIG_EXTS.has(ext) || mime.includes('application/json') || mime.includes('application/xml') || mime.includes('text/xml')) {
    const resolved = ext || (mime.includes('json') ? 'json' : 'xml');
    return { kind: 'code', ext: resolved, badge: resolved.toUpperCase(), tone: 'config', copyable: true };
  }
  if (CODE_EXTS.has(ext) || mime.startsWith('text/') || cat === 'code' || cat === 'config' || cat === 'report') {
    const resolved = ext || 'txt';
    return { kind: 'code', ext: resolved, badge: resolved.toUpperCase(), tone: 'code', copyable: true };
  }
  if (typeof art?.content === 'string' && art.content.length > 0) {
    return { kind: 'code', ext: ext || 'txt', badge: (ext || 'TEXT').toUpperCase(), tone: 'code', copyable: true };
  }
  return { kind: 'unknown', ext: ext || 'file', badge: (ext || 'FILE').toUpperCase(), tone: 'file', copyable: false };
}

function resolveUrls(art) {
  let previewUrl = safeUrl(art?.previewUrl || '', { allowRelative: true });
  if (!previewUrl && art?.id) {
    previewUrl = `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content`;
  }
  let downloadUrl = previewUrl;
  if (downloadUrl && downloadUrl.includes('/api/agent-chat/artifacts/') && downloadUrl.includes('/content')) {
    const sep = downloadUrl.includes('?') ? '&' : '?';
    if (!/[?&]download=1\b/.test(downloadUrl)) {
      downloadUrl = `${downloadUrl}${sep}download=1`;
    }
  }
  return { previewUrl, downloadUrl };
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

/* ============================================================================
 * XSS-Safe Single-Pass Syntax Highlighter
 * Every raw token is escaped via esc() before wrapping in <span>.
 * ============================================================================ */

function highlightByRegex(raw, regex, classify) {
  let out = '';
  let last = 0;
  regex.lastIndex = 0;
  let m;
  while ((m = regex.exec(raw)) !== null) {
    if (m.index > last) {
      out += esc(raw.slice(last, m.index));
    }
    const cls = classify(m);
    const matched = m[0];
    if (cls) {
      out += `<span class="apm-tok-${cls}">${esc(matched)}</span>`;
    } else {
      out += esc(matched);
    }
    last = regex.lastIndex;
    if (matched.length === 0) {
      regex.lastIndex++;
    }
  }
  if (last < raw.length) {
    out += esc(raw.slice(last));
  }
  return out;
}

function highlightJsonLine(line) {
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]/g;
  return highlightByRegex(line, re, (m) => {
    if (m[1]) return m[2] ? 'key' : 'string';
    if (m[3]) return 'bool';
    if (/^[{}[\],:]$/.test(m[0])) return 'punct';
    return 'number';
  });
}

function highlightYamlLine(line) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return `<span class="apm-tok-comment">${esc(line)}</span>`;
  }
  if (/^---\s*$|^\.\.\.\s*$/.test(trimmed)) {
    return `<span class="apm-tok-section">${esc(line)}</span>`;
  }
  // Key: value split
  const kvMatch = line.match(/^(\s*(?:-\s+)?)([A-Za-z0-9_.\-/"]+)(\s*:\s*)(.*)$/);
  if (kvMatch) {
    const [, indent, key, colon, rest] = kvMatch;
    return `${esc(indent)}<span class="apm-tok-key">${esc(key)}</span><span class="apm-tok-punct">${esc(colon)}</span>${highlightYamlValue(rest)}`;
  }
  return highlightYamlValue(line);
}

function highlightYamlValue(val) {
  const re = /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(&[A-Za-z0-9_-]+|\*[A-Za-z0-9_-]+)|\b(true|false|null|yes|no|on|off)\b|(-?\d+(?:\.\d+)?)\b/gi;
  return highlightByRegex(val, re, (m) => {
    if (m[1]) return 'comment';
    if (m[2]) return 'string';
    if (m[3]) return 'var';
    if (m[4]) return 'bool';
    if (m[5]) return 'number';
    return '';
  });
}

function highlightIniTomlEnvLine(line) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#') || trimmed.startsWith(';')) {
    return `<span class="apm-tok-comment">${esc(line)}</span>`;
  }
  if (/^\s*\[{1,2}[^\]]+\]{1,2}\s*(?:#.*|;.*)?$/.test(line)) {
    const secMatch = line.match(/^(\s*)(\[{1,2}[^\]]+\]{1,2})(.*)$/);
    if (secMatch) {
      return `${esc(secMatch[1])}<span class="apm-tok-section">${esc(secMatch[2])}</span><span class="apm-tok-comment">${esc(secMatch[3])}</span>`;
    }
  }
  const kvMatch = line.match(/^(\s*(?:export\s+)?)([A-Za-z0-9_.\-/:]+)(\s*=\s*)(.*)$/);
  if (kvMatch) {
    const [, prefix, key, eq, rest] = kvMatch;
    const prefixHtml = prefix.trim() === 'export'
      ? `<span class="apm-tok-keyword">${esc(prefix)}</span>`
      : esc(prefix);
    return `${prefixHtml}<span class="apm-tok-key">${esc(key)}</span><span class="apm-tok-punct">${esc(eq)}</span>${highlightYamlValue(rest)}`;
  }
  return highlightYamlValue(line);
}

function highlightNginxLine(line) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return `<span class="apm-tok-comment">${esc(line)}</span>`;
  }
  const dirMatch = line.match(/^(\s*)([a-zA-Z_][a-zA-Z0-9_-]*)(\s+.*)$/);
  if (dirMatch) {
    const [, indent, directive, rest] = dirMatch;
    const re = /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\$[A-Za-z0-9_]+)|\b(on|off)\b|(\b\d+[kKmMgGsShHdD]?\b)|([{};])/g;
    const restHtml = highlightByRegex(rest, re, (m) => {
      if (m[1]) return 'comment';
      if (m[2]) return 'string';
      if (m[3]) return 'var';
      if (m[4]) return 'bool';
      if (m[5]) return 'number';
      if (m[6]) return 'punct';
      return '';
    });
    return `${esc(indent)}<span class="apm-tok-keyword">${esc(directive)}</span>${restHtml}`;
  }
  return esc(line);
}

function highlightDockerfileLine(line) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return `<span class="apm-tok-comment">${esc(line)}</span>`;
  }
  const instMatch = line.match(/^(\s*)(FROM|RUN|CMD|LABEL|MAINTAINER|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL)\b(.*)$/i);
  if (instMatch) {
    const [, indent, inst, rest] = instMatch;
    const re = /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)/g;
    const restHtml = highlightByRegex(rest, re, (m) => {
      if (m[1]) return 'comment';
      if (m[2]) return 'string';
      if (m[3]) return 'var';
      return '';
    });
    return `${esc(indent)}<span class="apm-tok-keyword">${esc(inst)}</span>${restHtml}`;
  }
  return esc(line);
}

function highlightMarkupLine(line) {
  const re = /(<!--[\s\S]*?-->)|(<!DOCTYPE[^>]*>)|(<\/?[A-Za-z][A-Za-z0-9:-]*)|(\/?>)|(\s+[A-Za-z_:][A-Za-z0-9_.:-]*)(=)("[^"]*"|'[^']*')|(&[a-zA-Z0-9#]+;)/gi;
  return highlightByRegex(line, re, (m) => {
    if (m[1]) return 'comment';
    if (m[2]) return 'section';
    if (m[3]) return 'tag';
    if (m[4]) return 'punct';
    if (m[5]) {
      // Special split for attr="val"
      return null;
    }
    if (m[8]) return 'var';
    return '';
  }).replace(/&amp;lt;/g, '&amp;lt;');
}

function highlightXmlHtmlLine(line) {
  // Clean single-pass tokenizer for HTML/XML attributes and tags
  const re = /(<!--.*?-->)|(<!DOCTYPE[^>]*>)|(<\/?[A-Za-z][A-Za-z0-9:-]*)|(\/?>)|([A-Za-z_:][A-Za-z0-9_.:-]*)(?==)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi;
  return highlightByRegex(line, re, (m) => {
    if (m[1]) return 'comment';
    if (m[2]) return 'section';
    if (m[3]) return 'tag';
    if (m[4]) return 'punct';
    if (m[5]) return 'attr';
    if (m[6]) return 'string';
    return '';
  });
}

function highlightLogLine(line) {
  const re = /(\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b)|(\b(?:ERROR|FATAL|CRITICAL|PANIC|FAIL|EXCEPTION)\b)|(\b(?:WARN|WARNING)\b)|(\b(?:INFO|NOTICE|OK|SUCCESS)\b)|(\b(?:DEBUG|TRACE)\b)|(\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b)|("(?:\\.|[^"\\])*")/g;
  return highlightByRegex(line, re, (m) => {
    if (m[1]) return 'comment';
    if (m[2]) return 'err';
    if (m[3]) return 'warn';
    if (m[4]) return 'info';
    if (m[5]) return 'bool';
    if (m[6]) return 'key';
    if (m[7]) return 'string';
    return '';
  });
}

function highlightGenericCodeLine(line, ext) {
  const isHashComment = ['py', 'sh', 'bash', 'zsh', 'ps1', 'rb', 'makefile', 'gitignore'].includes(ext);
  const isSql = ext === 'sql';
  const isCss = ['css', 'scss', 'less'].includes(ext);

  if (isCss) {
    const re = /(\/\*.*?\*\/|\/\/.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(--[A-Za-z0-9_-]+)|(#[0-9a-fA-F]{3,8}\b)|(\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)?\b)|(@[A-Za-z-]+)|([A-Za-z-]+)(?=\s*:)/g;
    return highlightByRegex(line, re, (m) => {
      if (m[1]) return 'comment';
      if (m[2]) return 'string';
      if (m[3]) return 'var';
      if (m[4]) return 'number';
      if (m[5]) return 'number';
      if (m[6]) return 'keyword';
      if (m[7]) return 'key';
      return '';
    });
  }

  if (isSql) {
    const re = /(--.*$|\/\*.*?\*\/)|('(?:''|[^'])*'|"(?:\\.|[^"\\])*")|\b(SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|ALTER|DROP|TABLE|INDEX|VIEW|JOIN|LEFT|RIGHT|INNER|OUTER|ON|GROUP|BY|ORDER|ASC|DESC|LIMIT|OFFSET|HAVING|AS|AND|OR|NOT|IN|IS|NULL|DISTINCT|UNION|ALL|CASE|WHEN|THEN|ELSE|END|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|COUNT|SUM|AVG|MIN|MAX)\b|(\b\d+(?:\.\d+)?\b)/gi;
    return highlightByRegex(line, re, (m) => {
      if (m[1]) return 'comment';
      if (m[2]) return 'string';
      if (m[3]) return 'keyword';
      if (m[4]) return 'number';
      return '';
    });
  }

  const commentPart = isHashComment ? '(#.*$)' : '(\\/\\/.*$|\\/\\*.*?\\*\\/)';
  const re = new RegExp(
    `${commentPart}|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\$\\{?[A-Za-z_][A-Za-z0-9_]*\\}?)|\\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|class|extends|new|try|catch|finally|throw|async|await|import|export|from|default|def|elif|pass|with|yield|lambda|in|not|and|or|fi|then|esac|done|local|param|foreach|func|package|struct|interface|type|pub|fn|mut|match|impl|enum|public|private|static|void)\\b|\\b(true|false|null|undefined|None|True|False|nil|NaN|Infinity)\\b|(\\b\\d+(?:\\.\\d+)?\\b)`,
    'g'
  );
  return highlightByRegex(line, re, (m) => {
    if (m[1]) return 'comment';
    if (m[2]) return 'string';
    if (m[3]) return 'var';
    if (m[4]) return 'keyword';
    if (m[5]) return 'bool';
    if (m[6]) return 'number';
    return '';
  });
}

function highlightLine(line, ext) {
  switch (ext) {
    case 'json':
    case 'jsonl':
      return highlightJsonLine(line);
    case 'yaml':
    case 'yml':
      return highlightYamlLine(line);
    case 'toml':
    case 'ini':
    case 'conf':
    case 'cfg':
    case 'env':
      return highlightIniTomlEnvLine(line);
    case 'nginx':
      return highlightNginxLine(line);
    case 'dockerfile':
      return highlightDockerfileLine(line);
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
      return highlightXmlHtmlLine(line);
    case 'log':
      return highlightLogLine(line);
    case 'txt':
      return esc(line);
    default:
      return highlightGenericCodeLine(line, ext);
  }
}

function renderCodeViewerHtml(rawText, ext, { wrap = false } = {}) {
  const normalized = String(rawText ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const allLines = normalized.split('\n');
  const truncatedByLines = allLines.length > MAX_CODE_LINES;
  const lines = truncatedByLines ? allLines.slice(0, MAX_CODE_LINES) : allLines;
  const skipHighlight = normalized.length > MAX_HIGHLIGHT_CHARS;

  const rowsHtml = lines.map((line, idx) => {
    const contentHtml = skipHighlight ? esc(line) : highlightLine(line, ext);
    return `<tr class="apm-code-row"><td class="apm-code-ln">${idx + 1}</td><td class="apm-code-line">${contentHtml || ' '}</td></tr>`;
  }).join('');

  let banner = '';
  if (truncatedByLines) {
    banner = `<div class="apm-truncate-banner">文件共 ${allLines.length.toLocaleString()} 行，当前展示前 ${MAX_CODE_LINES.toLocaleString()} 行；可点击右上角下载完整文件。</div>`;
  } else if (skipHighlight) {
    banner = `<div class="apm-truncate-banner">文件较大（${fmtBytes(normalized.length)}），已自动关闭语法高亮以保持流畅。</div>`;
  }

  return `<div class="apm-code-wrap${wrap ? ' is-wrapped' : ''}"><table class="apm-code-table"><tbody>${rowsHtml}</tbody></table>${banner}</div>`;
}

/* ============================================================================
 * Built-in XSS-Safe Fallback Markdown Renderer
 * ============================================================================ */

function renderInlineMarkdown(raw) {
  const tokens = [];
  const stash = (html) => {
    const key = `\u0000T${tokens.length}\u0000`;
    tokens.push(html);
    return key;
  };

  let text = String(raw ?? '');
  // Inline code first
  text = text.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${esc(code)}</code>`));
  // Links [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const safe = safeUrl(url, { allowRelative: true });
    if (!safe) return esc(label);
    return stash(`<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`);
  });

  // Escape remaining text
  text = esc(text);
  // Bold, italic, strikethrough
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // Restore stashed safe HTML tokens
  return text.replace(/\u0000T(\d+)\u0000/g, (_, i) => tokens[Number(i)] || '');
}

function renderFallbackMarkdown(md) {
  const lines = String(md ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([A-Za-z0-9_+-]*)/);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || '').toLowerCase();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const highlighted = codeLines.map((cl) => highlightLine(cl, lang || 'txt')).join('\n');
      out.push(`<pre><code>${highlighted}</code></pre>`);
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const lvl = headingMatch[1].length;
      out.push(`<h${lvl}>${renderInlineMarkdown(headingMatch[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      out.push('<hr />');
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${qLines.map((ql) => renderInlineMarkdown(ql)).join('<br />')}</blockquote>`);
      continue;
    }

    // Markdown table (header + separator)
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const splitRow = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const thHtml = headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join('');
      const trHtml = bodyRows
        .map((row) => `<tr>${headers.map((_, ci) => `<td>${renderInlineMarkdown(row[ci] ?? '')}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMarkdown(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMarkdown(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('>') &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    out.push(`<p>${paraLines.map((pl) => renderInlineMarkdown(pl)).join('<br />')}</p>`);
  }

  return out.join('\n');
}

/* ============================================================================
 * RFC-4180 CSV / TSV Parser & Table Renderer
 * ============================================================================ */

function parseDelimitedText(raw, delimiter) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Drop trailing completely empty row
  while (rows.length > 0 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
    rows.pop();
  }
  return rows;
}

function renderDataTableHtml(rows, { hasHeader = true } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return `<div class="apm-state"><p class="apm-state-title">空表格</p><p class="apm-state-desc">没有可显示的数据行。</p></div>`;
  }

  const colCount = rows.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0);
  const headerCells = hasHeader
    ? rows[0]
    : Array.from({ length: colCount }, (_, idx) => columnIndexToLetter(idx));
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const truncated = dataRows.length > MAX_TABLE_ROWS;
  const visibleRows = truncated ? dataRows.slice(0, MAX_TABLE_ROWS) : dataRows;

  const thead = `<thead><tr><th class="apm-row-num">#</th>${Array.from({ length: colCount }, (_, ci) => {
    const label = headerCells[ci] ?? '';
    return `<th title="${esc(label)}">${esc(label || `列 ${ci + 1}`)}</th>`;
  }).join('')}</tr></thead>`;

  const tbody = `<tbody>${visibleRows.map((r, ri) => {
    const cells = Array.from({ length: colCount }, (_, ci) => {
      const val = r?.[ci] ?? '';
      return `<td title="${esc(val)}">${esc(val)}</td>`;
    }).join('');
    return `<tr><td class="apm-row-num">${ri + 1}</td>${cells}</tr>`;
  }).join('')}</tbody>`;

  const notice = truncated
    ? `<div class="apm-truncate-banner">共 ${dataRows.length.toLocaleString()} 行数据，当前展示前 ${MAX_TABLE_ROWS.toLocaleString()} 行。</div>`
    : '';

  return `<div class="apm-table-wrap"><table class="apm-data-table">${thead}${tbody}</table>${notice}</div>`;
}

function columnIndexToLetter(idx) {
  let n = idx + 1;
  let str = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    str = String.fromCharCode(65 + rem) + str;
    n = Math.floor((n - 1) / 26);
  }
  return str;
}

/* ============================================================================
 * Office Preview Renderers (DOCX / XLSX / PPTX)
 * ============================================================================ */

function unwrapOfficePayload(json) {
  if (!json || typeof json !== 'object') return {};
  if (json.preview && typeof json.preview === 'object') return json.preview;
  if (json.data && typeof json.data === 'object') return json.data;
  return json;
}

function renderDocxTableHtml(table) {
  const rows = Array.isArray(table) ? table : Array.isArray(table?.rows) ? table.rows : [];
  if (rows.length === 0) return '';
  const colCount = rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0);
  const firstRow = rows[0] || [];
  const restRows = rows.slice(1);
  const headHtml = `<thead><tr>${Array.from({ length: colCount }, (_, ci) => `<th>${esc(firstRow[ci] ?? '')}</th>`).join('')}</tr></thead>`;
  const bodyHtml = restRows.length > 0
    ? `<tbody>${restRows.map((r) => `<tr>${Array.from({ length: colCount }, (_, ci) => `<td>${esc(r?.[ci] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>`
    : '';
  return `<div class="apm-docx-table-wrap"><table class="apm-docx-table">${headHtml}${bodyHtml}</table></div>`;
}

function renderDocxHtml(payload) {
  const parts = [];

  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) {
    for (const block of payload.blocks) {
      if (!block) continue;
      const type = String(block.type || 'paragraph').toLowerCase();
      if (type === 'heading' || /^h[1-6]$/.test(type)) {
        const lvl = Math.min(3, Math.max(1, Number(block.level || type.replace('h', '') || 2)));
        parts.push(`<h${lvl} class="apm-docx-h${lvl}">${esc(block.text || '')}</h${lvl}>`);
      } else if (type === 'table') {
        parts.push(renderDocxTableHtml(block.rows || block));
      } else if (type === 'list' && Array.isArray(block.items)) {
        parts.push(`<ul class="apm-docx-list">${block.items.map((it) => `<li>${esc(it)}</li>`).join('')}</ul>`);
      } else {
        const txt = String(block.text ?? '');
        if (txt.trim()) parts.push(`<p class="apm-docx-p">${esc(txt)}</p>`);
      }
    }
  } else {
    if (Array.isArray(payload.paragraphs)) {
      for (const p of payload.paragraphs) {
        if (typeof p === 'string') {
          if (p.trim()) parts.push(`<p class="apm-docx-p">${esc(p)}</p>`);
        } else if (p && typeof p === 'object') {
          const txt = String(p.text ?? '');
          if (!txt.trim()) continue;
          const style = String(p.style || '').toLowerCase();
          const isHeading = Boolean(p.isHeading || p.heading || /heading|title|标题/.test(style));
          if (isHeading) {
            const lvl = Math.min(3, Math.max(1, Number(p.level || style.match(/\d/)?.[0] || 2)));
            parts.push(`<h${lvl} class="apm-docx-h${lvl}">${esc(txt)}</h${lvl}>`);
          } else {
            parts.push(`<p class="apm-docx-p">${esc(txt)}</p>`);
          }
        }
      }
    }
    if (Array.isArray(payload.tables)) {
      for (const tbl of payload.tables) {
        parts.push(renderDocxTableHtml(tbl));
      }
    }
    if (parts.length === 0 && typeof payload.text === 'string' && payload.text.trim()) {
      for (const line of payload.text.split(/\r?\n/)) {
        if (line.trim()) parts.push(`<p class="apm-docx-p">${esc(line)}</p>`);
      }
    }
  }

  if (parts.length === 0) {
    return `<div class="apm-state"><p class="apm-state-title">文档暂无可提取文本</p><p class="apm-state-desc">该 Word 文档可能仅包含图片或特殊对象，请下载原文件查看。</p></div>`;
  }
  return `<div class="apm-docx-stage"><article class="apm-docx-page">${parts.join('\n')}</article></div>`;
}

function renderPptxHtml(payload) {
  const slides = Array.isArray(payload.slides) ? payload.slides : [];
  if (slides.length === 0) {
    return `<div class="apm-state"><p class="apm-state-title">演示文稿暂无可提取幻灯片</p><p class="apm-state-desc">请下载原始 PPTX 文件在本地查看。</p></div>`;
  }

  const cards = slides.map((slide, idx) => {
    const num = slide?.number ?? slide?.index ?? idx + 1;
    const rawBullets = Array.isArray(slide?.bullets)
      ? slide.bullets
      : Array.isArray(slide?.texts)
        ? slide.texts
        : Array.isArray(slide?.paragraphs)
          ? slide.paragraphs
          : typeof slide?.body === 'string' && slide.body.trim()
            ? slide.body.split(/\r?\n/).filter(Boolean)
            : [];

    let title = String(slide?.title || '').trim();
    let bullets = rawBullets.map((b) => (typeof b === 'string' ? b : String(b?.text ?? ''))).filter((b) => b.trim());
    if (!title && bullets.length > 0) {
      title = bullets[0];
      bullets = bullets.slice(1);
    }

    const bulletsHtml = bullets.length > 0
      ? `<ul class="apm-slide-bullets">${bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`
      : `<p class="apm-state-desc">（本页无正文要点）</p>`;

    const notesText = String(slide?.notes || '').trim();
    const notesHtml = notesText
      ? `<div class="apm-slide-notes"><strong>演讲者备注：</strong>${esc(notesText)}</div>`
      : '';

    return `
      <section class="apm-slide-card">
        <div class="apm-slide-head">
          <span class="apm-slide-num">#${esc(num)}</span>
          <h3 class="apm-slide-title">${esc(title || `第 ${num} 页`)}</h3>
        </div>
        ${bulletsHtml}
        ${notesHtml}
      </section>
    `;
  }).join('');

  return `<div class="apm-pptx-stage">${cards}</div>`;
}

/* ============================================================================
 * Main Modal Entrypoint
 * ============================================================================ */

export function openUniversalArtifactPreviewModal(artifact, options = {}) {
  if (typeof activeModalClose === 'function') {
    activeModalClose();
  }

  const art = artifact && typeof artifact === 'object' ? artifact : {};
  const fmt = detectFormat(art);
  const { previewUrl, downloadUrl } = resolveUrls(art);
  const displayTitle = String(art.title || art.filename || art.id || '未命名产物').trim();
  const filename = String(art.filename || '').trim();
  const sizeLabel = fmtBytes(art.sizeBytes);
  const roleLabel = String(art.roleName || '').trim();
  const abortController = new AbortController();

  let currentRawText = typeof art.content === 'string' ? art.content : '';
  let closed = false;

  const backdrop = document.createElement('div');
  backdrop.className = 'apm-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', displayTitle);

  const metaPillsHtml = [
    filename && filename !== displayTitle ? `<span class="apm-pill" title="${esc(filename)}">${esc(filename)}</span>` : '',
    sizeLabel ? `<span class="apm-pill">${esc(sizeLabel)}</span>` : '',
    roleLabel ? `<span class="apm-pill apm-pill-role">${esc(roleLabel)}</span>` : '',
  ].filter(Boolean).join('');

  const copyBtnHtml = fmt.copyable
    ? `<button type="button" class="apm-btn" data-apm-copy title="复制原始内容">📋 复制内容</button>`
    : '';
  const citeBtnHtml = typeof options.onCite === 'function'
    ? `<button type="button" class="apm-btn" data-apm-cite title="引用到对话">引用</button>`
    : '';
  const openBtnHtml = previewUrl
    ? `<a class="apm-btn" href="${esc(previewUrl)}" target="_blank" rel="noopener noreferrer" title="在新窗口打开">新窗口打开 ↗</a>`
    : '';
  const downloadBtnHtml = downloadUrl
    ? `<a class="apm-btn apm-btn-primary" href="${esc(downloadUrl)}" download="${esc(filename || displayTitle)}" title="下载文件">⬇ 下载</a>`
    : (fmt.copyable ? `<button type="button" class="apm-btn apm-btn-primary" data-apm-download-blob title="下载文件">⬇ 下载</button>` : '');

  backdrop.innerHTML = `
    <div class="apm-dialog">
      <header class="apm-header">
        <div class="apm-header-left">
          <span class="apm-type-badge" data-tone="${esc(fmt.tone)}">${esc(fmt.badge)}</span>
          <div class="apm-title-wrap">
            <h2 class="apm-title" title="${esc(art.storagePath || filename || displayTitle)}">${esc(displayTitle)}</h2>
            ${metaPillsHtml ? `<div class="apm-meta-pills">${metaPillsHtml}</div>` : ''}
          </div>
        </div>
        <div class="apm-actions">
          ${copyBtnHtml}
          ${citeBtnHtml}
          ${openBtnHtml}
          ${downloadBtnHtml}
          <button type="button" class="apm-btn apm-close-btn" data-apm-close aria-label="关闭预览" title="关闭 (Esc)">×</button>
        </div>
      </header>
      <div class="apm-subbar" data-apm-subbar hidden></div>
      <div class="apm-body" data-apm-body></div>
    </div>
  `;

  const subbarEl = backdrop.querySelector('[data-apm-subbar]');
  const bodyEl = backdrop.querySelector('[data-apm-body]');
  const copyBtn = backdrop.querySelector('[data-apm-copy]');
  const citeBtn = backdrop.querySelector('[data-apm-cite]');
  const blobDownloadBtn = backdrop.querySelector('[data-apm-download-blob]');
  const closeBtn = backdrop.querySelector('[data-apm-close]');

  function close() {
    if (closed) return;
    closed = true;
    abortController.abort();
    document.removeEventListener('keydown', onKeyDown);
    if (activeModalClose === close) {
      activeModalClose = null;
    }
    backdrop.classList.remove('is-open');
    window.setTimeout(() => {
      backdrop.remove();
    }, 180);
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }

  activeModalClose = close;
  document.addEventListener('keydown', onKeyDown);
  closeBtn?.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  citeBtn?.addEventListener('click', () => {
    if (typeof options.onCite === 'function') {
      options.onCite(art);
    }
  });

  copyBtn?.addEventListener('click', async () => {
    if (!currentRawText) return;
    try {
      await copyTextToClipboard(currentRawText);
      const orig = copyBtn.textContent;
      copyBtn.textContent = '✓ 已复制';
      copyBtn.classList.add('is-copied');
      if (typeof options.onCopy === 'function') {
        options.onCopy(currentRawText);
      }
      window.setTimeout(() => {
        if (!closed) {
          copyBtn.textContent = orig;
          copyBtn.classList.remove('is-copied');
        }
      }, 1600);
    } catch {
      copyBtn.textContent = '复制失败';
      window.setTimeout(() => {
        if (!closed) copyBtn.textContent = '📋 复制内容';
      }, 1600);
    }
  });

  blobDownloadBtn?.addEventListener('click', () => {
    if (!currentRawText) return;
    const blob = new Blob([currentRawText], { type: art.mimeType || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || `${displayTitle}.${fmt.ext || 'txt'}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  document.body.appendChild(backdrop);
  window.requestAnimationFrame(() => {
    if (!closed) backdrop.classList.add('is-open');
  });

  /* ---------- Render helpers ---------- */

  function showLoading(message = '正在加载预览…') {
    bodyEl.classList.remove('is-flush');
    bodyEl.innerHTML = `<div class="apm-state"><div class="apm-spinner"></div><p class="apm-state-desc">${esc(message)}</p></div>`;
  }

  function showError(title, detail) {
    bodyEl.classList.remove('is-flush');
    bodyEl.innerHTML = `
      <div class="apm-state">
        <p class="apm-state-title">${esc(title)}</p>
        <p class="apm-state-desc">${esc(detail || '请尝试点击右上角“新窗口打开”或“下载”查看原文件。')}</p>
      </div>
    `;
  }

  async function ensureTextContent() {
    if (typeof currentRawText === 'string' && currentRawText.length > 0) {
      return currentRawText;
    }
    if (!previewUrl) {
      throw new Error('缺少可读取的内容地址');
    }
    showLoading('正在获取文件内容…');
    const res = await fetch(previewUrl, {
      credentials: 'same-origin',
      signal: abortController.signal,
    });
    if (!res.ok) {
      throw new Error(`加载失败 (HTTP ${res.status})`);
    }
    const text = await res.text();
    currentRawText = text;
    return text;
  }

  /* ---------- Format-specific mount routines ---------- */

  function mountImage() {
    if (!previewUrl) {
      showError('无法加载图片', '未提供有效的图片预览地址。');
      return;
    }
    let zoomed = false;
    subbarEl.hidden = false;
    subbarEl.innerHTML = `
      <div class="apm-subbar-info" data-apm-img-dim>正在加载图片尺寸…</div>
      <div class="apm-subbar-info">
        <button type="button" class="apm-mini-btn" data-apm-zoom>放大原图</button>
      </div>
    `;
    bodyEl.innerHTML = `<div class="apm-image-stage"><img class="apm-image-el" src="${esc(previewUrl)}" alt="${esc(displayTitle)}" /></div>`;

    const stage = bodyEl.querySelector('.apm-image-stage');
    const img = bodyEl.querySelector('.apm-image-el');
    const dimEl = subbarEl.querySelector('[data-apm-img-dim]');
    const zoomBtn = subbarEl.querySelector('[data-apm-zoom]');

    const syncZoom = () => {
      stage?.classList.toggle('is-zoomed', zoomed);
      if (zoomBtn) {
        zoomBtn.textContent = zoomed ? '适应窗口' : '放大原图';
        zoomBtn.classList.toggle('is-active', zoomed);
      }
    };

    zoomBtn?.addEventListener('click', () => {
      zoomed = !zoomed;
      syncZoom();
    });
    img?.addEventListener('click', () => {
      zoomed = !zoomed;
      syncZoom();
    });
    img?.addEventListener('load', () => {
      if (dimEl && img.naturalWidth && img.naturalHeight) {
        dimEl.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · 点击图片可切换缩放`;
      }
    });
    img?.addEventListener('error', () => {
      subbarEl.hidden = true;
      showError('图片加载失败', '该图片可能已损坏、被移除或当前会话无权访问。');
    });
  }

  function mountVideo() {
    if (!previewUrl) {
      showError('无法加载视频', '未提供有效的视频流地址。');
      return;
    }
    bodyEl.innerHTML = `
      <div class="apm-video-stage">
        <video class="apm-video-el" controls playsinline preload="metadata" src="${esc(previewUrl)}">
          当前浏览器不支持 HTML5 视频播放。
        </video>
      </div>
    `;
  }

  function mountAudio() {
    if (!previewUrl) {
      showError('无法加载音频', '未提供有效的音频地址。');
      return;
    }
    bodyEl.innerHTML = `
      <div class="apm-audio-stage">
        <div class="apm-audio-card">
          <div class="apm-audio-art" aria-hidden="true">♪</div>
          <div class="apm-audio-name">${esc(displayTitle)}</div>
          <div class="apm-audio-sub">${esc([fmt.badge, sizeLabel].filter(Boolean).join(' · ') || '音频文件')}</div>
          <audio class="apm-audio-el" controls preload="metadata" src="${esc(previewUrl)}">
            当前浏览器不支持 HTML5 音频播放。
          </audio>
        </div>
      </div>
    `;
  }

  function mountPdf() {
    if (!previewUrl) {
      showError('无法预览 PDF', '未提供有效的 PDF 地址。');
      return;
    }
    bodyEl.classList.add('is-flush');
    bodyEl.innerHTML = `<iframe class="apm-pdf-frame" src="${esc(previewUrl)}" title="${esc(displayTitle)}"></iframe>`;
  }

  async function mountMarkdown() {
    try {
      const text = await ensureTextContent();
      if (closed) return;
      let mode = 'rendered';
      const lineCount = text.split(/\r?\n/).length;

      subbarEl.hidden = false;
      subbarEl.innerHTML = `
        <div class="apm-segmented" role="tablist">
          <button type="button" class="apm-seg-btn is-active" data-mode="rendered">渲染视图</button>
          <button type="button" class="apm-seg-btn" data-mode="raw">源码</button>
        </div>
        <div class="apm-subbar-info">${lineCount.toLocaleString()} 行 · ${text.length.toLocaleString()} 字符</div>
      `;

      const render = () => {
        bodyEl.classList.remove('is-flush');
        if (mode === 'rendered') {
          const html = typeof options.renderMarkdown === 'function'
            ? options.renderMarkdown(text)
            : renderFallbackMarkdown(text);
          bodyEl.innerHTML = `<article class="apm-prose">${html}</article>`;
        } else {
          bodyEl.innerHTML = renderCodeViewerHtml(text, 'txt', { wrap: true });
        }
      };

      subbarEl.querySelectorAll('[data-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          mode = btn.getAttribute('data-mode') || 'rendered';
          subbarEl.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
          render();
        });
      });

      render();
    } catch (err) {
      if (!closed && err?.name !== 'AbortError') {
        showError('Markdown 加载失败', err?.message);
      }
    }
  }

  async function mountCsv() {
    try {
      const text = await ensureTextContent();
      if (closed) return;
      const delimiter = fmt.ext === 'tsv' ? '\t' : ',';
      const rows = parseDelimitedText(text, delimiter);
      const dataRowCount = Math.max(0, rows.length - 1);
      const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0);
      let mode = 'table';

      subbarEl.hidden = false;
      subbarEl.innerHTML = `
        <div class="apm-segmented" role="tablist">
          <button type="button" class="apm-seg-btn is-active" data-mode="table">表格视图</button>
          <button type="button" class="apm-seg-btn" data-mode="raw">原始文本</button>
        </div>
        <div class="apm-subbar-info">${dataRowCount.toLocaleString()} 行 × ${colCount} 列</div>
      `;

      const render = () => {
        bodyEl.classList.remove('is-flush');
        if (mode === 'table') {
          bodyEl.innerHTML = renderDataTableHtml(rows, { hasHeader: true });
        } else {
          bodyEl.innerHTML = renderCodeViewerHtml(text, 'txt');
        }
      };

      subbarEl.querySelectorAll('[data-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          mode = btn.getAttribute('data-mode') || 'table';
          subbarEl.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
          render();
        });
      });

      render();
    } catch (err) {
      if (!closed && err?.name !== 'AbortError') {
        showError('表格加载失败', err?.message);
      }
    }
  }

  async function mountHtml() {
    try {
      const hasLiveUrl = Boolean(previewUrl);
      let cachedText = null;
      const loadSourceText = async () => {
        if (cachedText === null) cachedText = await ensureTextContent();
        return cachedText;
      };
      if (!hasLiveUrl) {
        await loadSourceText();
        if (closed) return;
      }
      let mode = 'sandbox';

      subbarEl.hidden = false;
      subbarEl.innerHTML = `
        <div class="apm-segmented" role="tablist">
          <button type="button" class="apm-seg-btn is-active" data-mode="sandbox">${hasLiveUrl ? '交互预览' : '沙箱预览'}</button>
          <button type="button" class="apm-seg-btn" data-mode="source">高亮源码</button>
        </div>
        <div class="apm-subbar-info">${hasLiveUrl ? '独立隔离沙箱渲染（无同源 Cookie/DOM 访问权限）' : '安全沙箱已禁用脚本执行 (sandbox=&quot;&quot;)'}</div>
      `;

      const render = async () => {
        if (mode === 'sandbox') {
          bodyEl.classList.add('is-flush');
          bodyEl.innerHTML = '';
          const iframe = document.createElement('iframe');
          iframe.className = 'apm-html-frame';
          iframe.referrerPolicy = 'no-referrer';
          iframe.title = displayTitle;
          if (hasLiveUrl) {
            iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups');
            iframe.src = previewUrl;
          } else {
            iframe.setAttribute('sandbox', '');
            iframe.srcdoc = cachedText || '';
          }
          bodyEl.appendChild(iframe);
        } else {
          bodyEl.classList.remove('is-flush');
          const srcText = await loadSourceText();
          if (closed || mode !== 'source') return;
          bodyEl.innerHTML = renderCodeViewerHtml(srcText, 'html');
        }
      };

      subbarEl.querySelectorAll('[data-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          mode = btn.getAttribute('data-mode') || 'sandbox';
          subbarEl.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
          render().catch((err) => {
            if (!closed && err?.name !== 'AbortError') showError('HTML 源码加载失败', err?.message);
          });
        });
      });

      await render();
    } catch (err) {
      if (!closed && err?.name !== 'AbortError') {
        showError('HTML 加载失败', err?.message);
      }
    }
  }

  async function mountCode() {
    try {
      const rawText = await ensureTextContent();
      if (closed) return;

      let prettyJsonText = null;
      let usePretty = false;
      if (fmt.ext === 'json') {
        try {
          const parsed = JSON.parse(rawText);
          prettyJsonText = JSON.stringify(parsed, null, 2);
          usePretty = prettyJsonText !== rawText;
        } catch {
          prettyJsonText = null;
        }
      }

      let wrap = false;
      const getActiveText = () => (usePretty && prettyJsonText !== null ? prettyJsonText : rawText);

      subbarEl.hidden = false;
      const jsonToggleHtml = prettyJsonText !== null
        ? `<div class="apm-segmented" role="tablist">
             <button type="button" class="apm-seg-btn${usePretty ? ' is-active' : ''}" data-json-mode="pretty">格式化 JSON</button>
             <button type="button" class="apm-seg-btn${!usePretty ? ' is-active' : ''}" data-json-mode="raw">原始文本</button>
           </div>`
        : `<div class="apm-subbar-info">语言：${esc(fmt.ext.toUpperCase())}</div>`;

      subbarEl.innerHTML = `
        ${jsonToggleHtml}
        <div class="apm-subbar-info">
          <span data-apm-code-stats></span>
          <button type="button" class="apm-mini-btn" data-apm-wrap>自动换行</button>
        </div>
      `;

      const statsEl = subbarEl.querySelector('[data-apm-code-stats]');
      const wrapBtn = subbarEl.querySelector('[data-apm-wrap]');

      const render = () => {
        const text = getActiveText();
        const lineCount = text.split(/\r?\n/).length;
        if (statsEl) {
          statsEl.textContent = `${lineCount.toLocaleString()} 行 · ${text.length.toLocaleString()} 字符`;
        }
        bodyEl.innerHTML = renderCodeViewerHtml(text, fmt.ext, { wrap });
      };

      subbarEl.querySelectorAll('[data-json-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          usePretty = btn.getAttribute('data-json-mode') === 'pretty';
          subbarEl.querySelectorAll('[data-json-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
          render();
        });
      });

      wrapBtn?.addEventListener('click', () => {
        wrap = !wrap;
        wrapBtn.classList.toggle('is-active', wrap);
        bodyEl.querySelector('.apm-code-wrap')?.classList.toggle('is-wrapped', wrap);
      });

      render();
    } catch (err) {
      if (!closed && err?.name !== 'AbortError') {
        showError('文本加载失败', err?.message);
      }
    }
  }

  async function mountOffice() {
    if (!art.id) {
      showError('无法预览 Office 文档', '缺少产物 ID，无法请求服务端解析预览。');
      return;
    }
    showLoading(`正在解析 ${fmt.officeType.toUpperCase()} 文档…`);
    try {
      const endpoint = `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/office-preview`;
      const res = await fetch(endpoint, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: abortController.signal,
      });
      if (!res.ok) {
        let msg = `服务端解析失败 (HTTP ${res.status})`;
        try {
          const errData = await res.json();
          if (errData?.error || errData?.message) msg = errData.error || errData.message;
        } catch {
          // ignore non-json error body
        }
        throw new Error(msg);
      }
      const json = await res.json();
      if (closed) return;
      const payload = unwrapOfficePayload(json);
      const officeType = String(payload.type || payload.format || fmt.officeType).toLowerCase();

      if (officeType === 'xlsx' || Array.isArray(payload.sheets)) {
        const sheets = Array.isArray(payload.sheets) ? payload.sheets : [];
        if (sheets.length === 0) {
          showError('工作簿为空', '未在该表格文件中解析到任何工作表。');
          return;
        }
        let activeIdx = 0;

        const renderSheet = () => {
          const sheet = sheets[activeIdx] || sheets[0];
          const rows = Array.isArray(sheet?.rows) ? sheet.rows : [];
          const rowCount = sheet?.totalRows ?? Math.max(0, rows.length - 1);
          const colCount = rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0);

          subbarEl.hidden = false;
          subbarEl.innerHTML = `
            <div class="apm-subbar-info">工作表：<strong>${esc(sheet?.name || `Sheet ${activeIdx + 1}`)}</strong></div>
            <div class="apm-subbar-info">${rowCount.toLocaleString()} 行 × ${colCount} 列${sheets.length > 1 ? ` · 共 ${sheets.length} 个工作表` : ''}</div>
          `;

          const tabsHtml = sheets.length > 1
            ? `<div class="apm-sheet-tabs" role="tablist">${sheets.map((s, idx) =>
                `<button type="button" class="apm-sheet-tab${idx === activeIdx ? ' is-active' : ''}" data-sheet-idx="${idx}">${esc(s?.name || `Sheet ${idx + 1}`)}</button>`
              ).join('')}</div>`
            : '';

          bodyEl.innerHTML = `${tabsHtml}${renderDataTableHtml(rows, { hasHeader: true })}`;
          bodyEl.querySelectorAll('[data-sheet-idx]').forEach((btn) => {
            btn.addEventListener('click', () => {
              activeIdx = Number(btn.getAttribute('data-sheet-idx') || 0);
              renderSheet();
            });
          });
        };

        renderSheet();
      } else if (officeType === 'pptx' || Array.isArray(payload.slides)) {
        const slideCount = Array.isArray(payload.slides) ? payload.slides.length : 0;
        subbarEl.hidden = false;
        subbarEl.innerHTML = `<div class="apm-subbar-info">演示文稿预览 · 共 ${slideCount} 页幻灯片</div>`;
        bodyEl.innerHTML = renderPptxHtml(payload);
      } else {
        bodyEl.innerHTML = renderDocxHtml(payload);
      }
    } catch (err) {
      if (!closed && err?.name !== 'AbortError') {
        showError('Office 文档预览失败', err?.message);
      }
    }
  }

  function mountUnknown() {
    bodyEl.innerHTML = `
      <div class="apm-state">
        <p class="apm-state-title">暂不支持在线预览此格式 (${esc(fmt.badge)})</p>
        <p class="apm-state-desc">${esc([filename || displayTitle, art.mimeType, sizeLabel].filter(Boolean).join(' · '))}</p>
      </div>
    `;
  }

  /* ---------- Dispatch ---------- */
  switch (fmt.kind) {
    case 'image':
      mountImage();
      break;
    case 'video':
      mountVideo();
      break;
    case 'audio':
      mountAudio();
      break;
    case 'pdf':
      mountPdf();
      break;
    case 'markdown':
      mountMarkdown();
      break;
    case 'csv':
      mountCsv();
      break;
    case 'html':
      mountHtml();
      break;
    case 'code':
      mountCode();
      break;
    case 'office':
      mountOffice();
      break;
    default:
      mountUnknown();
      break;
  }

  return { close, el: backdrop };
}
