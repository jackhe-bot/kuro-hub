/**
 * HomeNet Hub — Kuro Rich Editor (仿飞书云文档 WYSIWYG Markdown 富文本编辑器)
 *
 * 基于本地零依赖 ESM 引擎 `../vendor/kuro-md-editor.mjs?v=20261205v14`（TipTap + ProseMirror + tiptap-markdown），
 * 提供所见即所得排版、单行 Lucide SVG 工具栏、表格上下文条、`/` 斜杠命令面板、
 * 选区浮动气泡栏（含内联链接输入）、正文直接粘贴/拖拽插图与 `#标签` 实时胶囊高亮。
 */

import {
  Editor,
  Extension,
  Plugin,
  PluginKey,
  Decoration,
  DecorationSet,
  StarterKit,
  TaskList,
  TaskItem,
  Table,
  TableRow,
  TableHeader,
  TableCell,
  Highlight,
  Underline,
  Image,
  Link,
  Placeholder,
  Markdown,
} from '../vendor/kuro-md-editor.mjs?v=20261205v14';

/* ============================================================================
 * 1. Lucide 16px SVG Icon Library (Strictly stroke-based, zero raw letter icons)
 * ============================================================================ */

function lucideSvg(paths, size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const ICONS = {
  pilcrow: lucideSvg('<path d="M13 4v16"/><path d="M17 4v16"/><path d="M19 4H9.5a4.5 4.5 0 0 0 0 9H13"/>'),
  heading1: lucideSvg('<path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="m17 12 3-2v8"/>'),
  heading2: lucideSvg('<path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1"/>'),
  heading3: lucideSvg('<path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2"/><path d="M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2"/>'),
  heading4: lucideSvg('<path d="M4 12h8"/><path d="M4 18V6"/><path d="M12 18V6"/><path d="M17 10v4h4"/><path d="M21 10v8"/>'),
  chevronDown: lucideSvg('<path d="m6 9 6 6 6-6"/>', 13),
  bold: lucideSvg('<path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"/>'),
  italic: lucideSvg('<line x1="19" x2="10" y1="4" y2="4"/><line x1="14" x2="5" y1="20" y2="20"/><line x1="15" x2="9" y1="4" y2="20"/>'),
  underline: lucideSvg('<path d="M6 4v6a6 6 0 0 0 12 0V4"/><line x1="4" x2="20" y1="20" y2="20"/>'),
  strikethrough: lucideSvg('<path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><line x1="4" x2="20" y1="12" y2="12"/>'),
  highlighter: lucideSvg('<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>'),
  code: lucideSvg('<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>'),
  codeBlock: lucideSvg('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m10 10-2 2 2 2"/><path d="m14 14 2-2-2-2"/>'),
  quote: lucideSvg('<path d="M17 6H3"/><path d="M21 12H8"/><path d="M21 18H8"/><path d="M3 12v6"/>'),
  list: lucideSvg('<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>'),
  listOrdered: lucideSvg('<line x1="10" x2="21" y1="6" y2="6"/><line x1="10" x2="21" y1="12" y2="12"/><line x1="10" x2="21" y1="18" y2="18"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>'),
  listTodo: lucideSvg('<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>'),
  table: lucideSvg('<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>'),
  image: lucideSvg('<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>'),
  video: lucideSvg('<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>'),
  minus: lucideSvg('<path d="M4 12h16"/>'),
  hash: lucideSvg('<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>'),
  link: lucideSvg('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>'),
  unlink: lucideSvg('<path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><line x1="8" x2="8" y1="2" y2="5"/><line x1="2" x2="5" y1="8" y2="8"/><line x1="16" x2="16" y1="19" y2="22"/><line x1="19" x2="22" y1="16" y2="16"/>', 14),
  check: lucideSvg('<path d="M20 6 9 17l-5-5"/>', 14),
  x: lucideSvg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 14),
  undo: lucideSvg('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>'),
  redo: lucideSvg('<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/>'),
  rowBefore: lucideSvg('<path d="M12 5v6"/><path d="M9 8h6"/><rect x="3" y="14" width="18" height="6" rx="1.5"/>', 14),
  rowAfter: lucideSvg('<rect x="3" y="4" width="18" height="6" rx="1.5"/><path d="M12 13v6"/><path d="M9 16h6"/>', 14),
  colBefore: lucideSvg('<path d="M5 12h6"/><path d="M8 9v6"/><rect x="14" y="3" width="6" height="18" rx="1.5"/>', 14),
  colAfter: lucideSvg('<rect x="4" y="3" width="6" height="18" rx="1.5"/><path d="M13 12h6"/><path d="M16 9v6"/>', 14),
  deleteRow: lucideSvg('<rect x="3" y="4" width="18" height="6" rx="1.5"/><path d="m9 15 6 6"/><path d="m15 15-6 6"/>', 14),
  deleteCol: lucideSvg('<rect x="4" y="3" width="6" height="18" rx="1.5"/><path d="m14 9 6 6"/><path d="m20 9-6 6"/>', 14),
  trash: lucideSvg('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>', 14),
  spinner: lucideSvg('<path d="M21 12a9 9 0 1 1-6.219-8.56"/>', 14),
};

/* ============================================================================
 * 2. URL Security Validation & Markdown Serialization Cleanup
 * ============================================================================ */

const ALLOWED_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const ALLOWED_VIDEO_MIME = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
]);

const ALLOWED_VIDEO_EXT_RE = /\.(mp4|webm|mov|ogv)$/i;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

function isVideoAltMarker(alt) {
  return /^video:/i.test(String(alt || '').trim());
}

function cleanVideoTitle(rawTitle) {
  const s = String(rawTitle ?? '')
    .replace(/^video:\s*/i, '')
    .replace(/[\r\n\[\]]+/g, ' ')
    .trim();
  return s || '视频附件';
}

async function defaultUploadVideoFile(file) {
  if (!file) throw new Error('未选择视频文件');
  const mime = String(file.type || '').toLowerCase();
  if (mime && !ALLOWED_VIDEO_MIME.has(mime) && !ALLOWED_VIDEO_EXT_RE.test(file.name || '')) {
    throw new Error('仅支持 MP4、WebM、MOV 或 OGV 视频格式');
  }
  if (!mime && !ALLOWED_VIDEO_EXT_RE.test(file.name || '')) {
    throw new Error('仅支持 MP4、WebM、MOV 或 OGV 视频格式');
  }
  if (file.size > MAX_VIDEO_BYTES) {
    throw new Error(`视频「${file.name || '未命名'}」超过 100 MB 上限`);
  }
  const safeName = file.name || `note-video-${Date.now()}.mp4`;
  const form = new FormData();
  form.append('module', 'notes');
  form.append('filename', safeName);
  form.append('file', file, safeName);

  const res = await fetch('/api/personal/attachments?module=notes', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    body: form,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('homenet:unauthorized', { detail: { path: '/api/personal/attachments' } }));
  }
  if (!res.ok) {
    throw new Error((data && (data.error || data.message)) || `上传视频失败 (${res.status})`);
  }
  const url = data?.attachment?.url;
  if (!url) throw new Error('视频上传成功但未返回附件地址');
  return { url, title: data?.attachment?.filename || safeName };
}

function sanitizeImageUrl(rawUrl) {
  const url = String(rawUrl ?? '').trim();
  if (!url || /[\x00-\x1f\x7f\s]/.test(url)) return '';
  if (url.startsWith('/api/') || url.startsWith('/i/')) {
    return url;
  }
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {
      return '';
    }
  }
  return '';
}

function sanitizeLinkUrl(rawUrl) {
  const url = String(rawUrl ?? '').trim();
  if (!url || /[\x00-\x1f\x7f\s]/.test(url)) return '';
  if (/^mailto:/i.test(url)) {
    const addr = url.slice(7);
    if (/^[^\s<>'"()]+@[^\s<>'"()]+\.[^\s<>'"()]+$/.test(addr)) {
      return `mailto:${addr}`;
    }
    return '';
  }
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {
      return '';
    }
  }
  return '';
}

function normalizeUserLinkInput(rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return '';
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) {
    return sanitizeLinkUrl(trimmed);
  }
  if (/^[^\s<>'"()]+@[^\s<>'"()]+\.[^\s<>'"()]+$/.test(trimmed)) {
    return sanitizeLinkUrl(`mailto:${trimmed}`);
  }
  // Reject explicit non-whitelisted schemes (javascript:, data:, vbscript:, file:, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return '';
  }
  return sanitizeLinkUrl(`https://${trimmed}`);
}

function unescapeHashtagsOutsideInlineCode(line) {
  let out = '';
  let i = 0;
  const n = line.length;
  let plainStart = 0;

  while (i < n) {
    if (line[i] === '`') {
      let ticks = 1;
      while (i + ticks < n && line[i + ticks] === '`') ticks++;
      const delim = '`'.repeat(ticks);
      let closeIdx = line.indexOf(delim, i + ticks);
      while (closeIdx !== -1) {
        const prevOk = line[closeIdx - 1] !== '`';
        const nextOk = line[closeIdx + ticks] !== '`';
        if (prevOk && nextOk) break;
        closeIdx = line.indexOf(delim, closeIdx + 1);
      }
      if (closeIdx !== -1) {
        if (i > plainStart) {
          out += line.slice(plainStart, i).replace(/\\#([^\s#`]+)/g, '#$1');
        }
        out += line.slice(i, closeIdx + ticks);
        i = closeIdx + ticks;
        plainStart = i;
        continue;
      }
      i += ticks;
      continue;
    }
    i++;
  }

  if (plainStart < n) {
    out += line.slice(plainStart).replace(/\\#([^\s#`]+)/g, '#$1');
  }
  return out;
}

function cleanSerializedMarkdown(rawMd) {
  const normalized = String(rawMd ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';

  const lines = normalized.split('\n');
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const cleaned = lines.map((line) => {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (!inFence) {
      if (fenceMatch) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        return line;
      }
      return unescapeHashtagsOutsideInlineCode(line);
    }
    const closeRe = new RegExp(`^\\s*${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
    if (closeRe.test(line)) {
      inFence = false;
      fenceChar = '';
      fenceLen = 0;
    }
    return line;
  });

  return cleaned.join('\n').trimEnd();
}

/* ============================================================================
 * 3. Custom Extensions: SafeImage & Live #Hashtag Decoration Plugin
 * ============================================================================ */

const SafeImage = Image.extend({
  parseHTML() {
    return [
      {
        tag: 'img[src]',
        getAttrs: (dom) => {
          const alt = dom.getAttribute('alt') || '';
          if (isVideoAltMarker(alt)) return false;
          const src = sanitizeImageUrl(dom.getAttribute('src'));
          if (!src) return false;
          return {
            src,
            alt,
            title: dom.getAttribute('title') || null,
          };
        },
      },
    ];
  },
  addCommands() {
    const parentCommands = this.parent?.() || {};
    return {
      ...parentCommands,
      setImage:
        (attrs) =>
        (props) => {
          const src = sanitizeImageUrl(attrs?.src);
          if (!src) return false;
          const safeAttrs = {
            ...attrs,
            src,
            alt: String(attrs?.alt || '').replace(/[\r\n]+/g, ' ').trim(),
          };
          if (typeof parentCommands.setImage === 'function') {
            return parentCommands.setImage(safeAttrs)(props);
          }
          return props.commands.insertContent({ type: this.name, attrs: safeAttrs });
        },
    };
  },
});

const KuroVideo = Image.extend({
  name: 'kuroVideo',
  group: 'block',
  inline: false,
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      src: { default: null },
      title: { default: '视频附件' },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'img[src]',
        priority: 100,
        getAttrs: (dom) => {
          const alt = dom.getAttribute('alt') || '';
          if (!isVideoAltMarker(alt)) return false;
          const src = sanitizeImageUrl(dom.getAttribute('src'));
          if (!src) return false;
          return {
            src,
            title: cleanVideoTitle(alt),
          };
        },
      },
      {
        tag: 'div[data-kuro-video][data-src]',
        priority: 100,
        getAttrs: (dom) => {
          const src = sanitizeImageUrl(dom.getAttribute('data-src'));
          if (!src) return false;
          return {
            src,
            title: cleanVideoTitle(dom.getAttribute('data-title') || ''),
          };
        },
      },
    ];
  },
  renderHTML({ node }) {
    const src = sanitizeImageUrl(node.attrs?.src);
    const title = cleanVideoTitle(node.attrs?.title);
    return [
      'div',
      {
        class: 'kre-video-block',
        'data-kuro-video': '1',
        'data-src': src,
        'data-title': title,
      },
      [
        'video',
        {
          class: 'kre-video-player',
          controls: 'controls',
          playsinline: '',
          preload: 'metadata',
          src,
        },
      ],
    ];
  },
  addNodeView() {
    return ({ node, editor: ed, getPos }) => {
      let currentNode = node;
      const dom = document.createElement('div');
      dom.className = 'kre-video-block';
      dom.setAttribute('contenteditable', 'false');
      dom.setAttribute('data-kuro-video', '1');

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'kre-video-del';
      delBtn.title = '移除视频';
      delBtn.setAttribute('aria-label', '移除视频');
      delBtn.innerHTML = ICONS.x;
      delBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      delBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof getPos !== 'function') return;
        const pos = getPos();
        if (typeof pos === 'number' && pos >= 0) {
          ed.chain().focus().deleteRange({ from: pos, to: pos + currentNode.nodeSize }).run();
        }
      });

      const videoEl = document.createElement('video');
      videoEl.className = 'kre-video-player';
      videoEl.controls = true;
      videoEl.playsInline = true;
      videoEl.preload = 'metadata';

      const footEl = document.createElement('div');
      footEl.className = 'kre-video-foot';
      const footIconEl = document.createElement('span');
      footIconEl.className = 'kre-video-foot-icon';
      footIconEl.innerHTML = ICONS.video;
      const footNameEl = document.createElement('span');
      footNameEl.className = 'kre-video-foot-name';
      footEl.appendChild(footIconEl);
      footEl.appendChild(footNameEl);

      dom.appendChild(delBtn);
      dom.appendChild(videoEl);
      dom.appendChild(footEl);

      const syncAttrs = (n) => {
        const src = sanitizeImageUrl(n.attrs?.src);
        const title = cleanVideoTitle(n.attrs?.title);
        dom.setAttribute('data-src', src);
        dom.setAttribute('data-title', title);
        if (videoEl.getAttribute('src') !== src) {
          videoEl.setAttribute('src', src);
        }
        footNameEl.textContent = title;
      };
      syncAttrs(currentNode);

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== 'kuroVideo') return false;
          currentNode = updatedNode;
          syncAttrs(updatedNode);
          return true;
        },
        stopEvent(event) {
          const target = event?.target;
          if (!target) return false;
          return target === videoEl || target === delBtn || delBtn.contains(target);
        },
        ignoreMutation() {
          return true;
        },
      };
    };
  },
  addCommands() {
    return {
      setKuroVideo:
        (attrs) =>
        ({ commands }) => {
          const src = sanitizeImageUrl(attrs?.src);
          if (!src) return false;
          return commands.insertContent({
            type: this.name,
            attrs: {
              src,
              title: cleanVideoTitle(attrs?.title),
            },
          });
        },
    };
  },
  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          const src = sanitizeImageUrl(node.attrs?.src);
          if (!src) return;
          const title = cleanVideoTitle(node.attrs?.title);
          state.write(`![video:${title}](${src})`);
          state.closeBlock(node);
        },
        parse: {
          updateDOM(element) {
            if (!element || typeof element.querySelectorAll !== 'function') return;
            const imgs = Array.from(element.querySelectorAll('img[src]'));
            for (const img of imgs) {
              const alt = img.getAttribute('alt') || '';
              if (!isVideoAltMarker(alt)) continue;
              const src = sanitizeImageUrl(img.getAttribute('src'));
              if (!src) continue;
              const div = element.ownerDocument.createElement('div');
              div.className = 'kre-video-block';
              div.setAttribute('data-kuro-video', '1');
              div.setAttribute('data-src', src);
              div.setAttribute('data-title', cleanVideoTitle(alt));
              const parent = img.parentElement;
              if (parent && parent.tagName === 'P' && parent.childNodes.length === 1) {
                parent.replaceWith(div);
              } else {
                img.replaceWith(div);
              }
            }
          },
        },
      },
    };
  },
});

function wrapInlineSyntaxInDom(element, regex, tagName) {
  if (!element || !element.ownerDocument) return;
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let cur;
  while ((cur = walker.nextNode())) {
    const parent = cur.parentElement;
    if (!parent || parent.closest('code, pre, a, script, style, [data-kuro-video]')) continue;
    if (cur.nodeValue && regex.test(cur.nodeValue)) {
      textNodes.push(cur);
    }
    regex.lastIndex = 0;
  }
  for (const node of textNodes) {
    const text = node.nodeValue || '';
    regex.lastIndex = 0;
    let lastIdx = 0;
    let match;
    const frag = doc.createDocumentFragment();
    let replaced = false;
    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIdx) {
        frag.appendChild(doc.createTextNode(text.slice(lastIdx, match.index)));
      }
      const el = doc.createElement(tagName);
      el.textContent = match[1];
      frag.appendChild(el);
      lastIdx = match.index + match[0].length;
      replaced = true;
    }
    if (!replaced) continue;
    if (lastIdx < text.length) {
      frag.appendChild(doc.createTextNode(text.slice(lastIdx)));
    }
    node.parentNode?.replaceChild(frag, node);
  }
}

const KuroHighlight = Highlight.extend({
  addStorage() {
    return {
      markdown: {
        serialize: {
          open: '==',
          close: '==',
          expelEnclosingWhitespace: true,
        },
        parse: {
          updateDOM(element) {
            wrapInlineSyntaxInDom(element, /==([^\s=](?:[^\n=]*?[^\s=])?)==/g, 'mark');
          },
        },
      },
    };
  },
});

const KuroUnderline = Underline.extend({
  addStorage() {
    return {
      markdown: {
        serialize: {
          open: '++',
          close: '++',
          expelEnclosingWhitespace: true,
        },
        parse: {
          updateDOM(element) {
            wrapInlineSyntaxInDom(element, /\+\+([^\s+](?:[^\n+]*?[^\s+])?)\+\+/g, 'u');
          },
        },
      },
    };
  },
});

const KuroTable = Table.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          const prevInTable = state.inTable;
          state.inTable = true;
          const rows = [];
          node.forEach((row) => rows.push(row));
          if (rows.length > 0) {
            rows.forEach((row, rowIndex) => {
              state.write('| ');
              row.forEach((cell, _offset, cellIndex) => {
                if (cellIndex > 0) state.write(' | ');
                let wrotePart = false;
                cell.forEach((child) => {
                  if (child.type.name === 'kuroVideo') {
                    const src = sanitizeImageUrl(child.attrs?.src);
                    if (src) {
                      if (wrotePart) state.write(' ');
                      state.write(`![video:${cleanVideoTitle(child.attrs?.title)}](${src})`);
                      wrotePart = true;
                    }
                    return;
                  }
                  if (child.isTextblock) {
                    if (child.content.size > 0) {
                      if (wrotePart) state.write(' / ');
                      state.renderInline(child);
                      wrotePart = true;
                    }
                  } else if (child.textContent && child.textContent.trim()) {
                    if (wrotePart) state.write(' ');
                    state.write(child.textContent.trim().replace(/\|/g, '\\|').replace(/\n+/g, ' '));
                    wrotePart = true;
                  }
                });
              });
              state.write(' |');
              state.ensureNewLine();
              if (rowIndex === 0) {
                const sep = Array.from({ length: Math.max(1, row.childCount) })
                  .map(() => '---')
                  .join(' | ');
                state.write(`| ${sep} |`);
                state.ensureNewLine();
              }
            });
            state.closeBlock(node);
          }
          state.inTable = prevInTable;
        },
        parse: {},
      },
    };
  },
});

const HASHTAG_PLUGIN_KEY = new PluginKey('kuroHashtagHighlight');
const HASHTAG_RE =
  /(^|[\s,，。；;、()（）【】「」>])#([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,23})(?=$|[\s,，。；;、()（）【】「」!?！？<])/g;
const HEX_COLOR_RE = /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/;

function buildHashtagDecorations(doc) {
  const decorations = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') {
      return false;
    }
    if (!node.isText || !node.text) return true;
    if (node.marks?.some((m) => m.type.name === 'code' || m.type.name === 'link')) {
      return true;
    }
    HASHTAG_RE.lastIndex = 0;
    let match;
    while ((match = HASHTAG_RE.exec(node.text)) !== null) {
      const prefix = match[1] || '';
      const tag = match[2] || '';
      if (!tag || HEX_COLOR_RE.test(tag)) continue;
      const from = pos + match.index + prefix.length;
      const to = from + 1 + tag.length;
      decorations.push(Decoration.inline(from, to, { class: 'kre-hashtag' }));
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

const KuroHashtagExtension = Extension.create({
  name: 'kuroHashtagHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: HASHTAG_PLUGIN_KEY,
        state: {
          init(_, { doc }) {
            return buildHashtagDecorations(doc);
          },
          apply(tr, oldSet) {
            return tr.docChanged ? buildHashtagDecorations(tr.doc) : oldSet;
          },
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
        },
      }),
    ];
  },
});

/* ============================================================================
 * 4. Slash Command Catalog (12 Feishu-style commands)
 * ============================================================================ */

const SLASH_COMMANDS = [
  {
    id: 'h1',
    label: '一级标题',
    hint: 'H1 · 大标题',
    icon: ICONS.heading1,
    keywords: ['h1', 'heading1', 'title', '一级标题', '标题', '大标题', '#'],
    run: ({ editor }) => editor.chain().focus().setHeading({ level: 1 }).run(),
  },
  {
    id: 'h2',
    label: '二级标题',
    hint: 'H2 · 中标题',
    icon: ICONS.heading2,
    keywords: ['h2', 'heading2', 'subtitle', '二级标题', '标题', '中标题', '##'],
    run: ({ editor }) => editor.chain().focus().setHeading({ level: 2 }).run(),
  },
  {
    id: 'h3',
    label: '三级标题',
    hint: 'H3 · 小标题',
    icon: ICONS.heading3,
    keywords: ['h3', 'heading3', '三级标题', '标题', '小标题', '###'],
    run: ({ editor }) => editor.chain().focus().setHeading({ level: 3 }).run(),
  },
  {
    id: 'todo',
    label: '待办事项',
    hint: 'Todo · 任务清单',
    icon: ICONS.listTodo,
    keywords: ['todo', 'task', 'check', 'checkbox', '待办', '待办事项', '任务', '清单'],
    run: ({ editor }) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    id: 'bulletList',
    label: '无序列表',
    hint: 'List · 项目符号',
    icon: ICONS.list,
    keywords: ['ul', 'bullet', 'list', '无序', '无序列表', '列表', '要点'],
    run: ({ editor }) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    id: 'orderedList',
    label: '有序列表',
    hint: '1.2.3 · 编号列表',
    icon: ICONS.listOrdered,
    keywords: ['ol', 'ordered', 'number', 'list', '有序', '有序列表', '编号', '列表'],
    run: ({ editor }) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    id: 'table',
    label: '表格 (3×3)',
    hint: 'Table · 带表头',
    icon: ICONS.table,
    keywords: ['table', 'grid', '表格', '表', '3x3'],
    run: ({ editor }) =>
      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'codeBlock',
    label: '代码块',
    hint: 'Code · 多行代码',
    icon: ICONS.codeBlock,
    keywords: ['code', 'codeblock', 'pre', '代码', '代码块', '程序'],
    run: ({ editor }) => editor.chain().focus().toggleCodeBlock().run(),
  },
  {
    id: 'image',
    label: '插入图片',
    hint: 'Image · 本地上传',
    icon: ICONS.image,
    keywords: ['img', 'image', 'pic', 'photo', '图片', '插图', '照片', '上传'],
    run: ({ triggerImagePick }) => triggerImagePick(),
  },
  {
    id: 'video',
    label: '插入视频',
    hint: 'Video · MP4 / WebM / MOV',
    icon: ICONS.video,
    keywords: ['video', 'mp4', 'webm', 'mov', 'ogv', 'media', '视频', '录像', '短片', '上传'],
    run: ({ triggerVideoPick }) => triggerVideoPick(),
  },
  {
    id: 'blockquote',
    label: '引用块',
    hint: 'Quote · 摘录说明',
    icon: ICONS.quote,
    keywords: ['quote', 'blockquote', '引用', '引用块', '摘录'],
    run: ({ editor }) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    id: 'hr',
    label: '分割线',
    hint: 'HR · 内容分隔',
    icon: ICONS.minus,
    keywords: ['hr', 'divider', 'line', 'rule', '分割线', '分隔线', '横线'],
    run: ({ editor }) => editor.chain().focus().setHorizontalRule().run(),
  },
  {
    id: 'hashtag',
    label: '# 标签',
    hint: 'Tag · 胶囊分类',
    icon: ICONS.hash,
    keywords: ['tag', 'hash', 'hashtag', '标签', '话题', '#'],
    run: ({ editor }) => {
      editor.commands.focus();
      const { tr } = editor.state;
      editor.view.dispatch(tr.insertText('#'));
    },
  },
];

/* ============================================================================
 * 5. Main Factory: createKuroRichEditor(hostEl, options)
 * ============================================================================ */

export function createKuroRichEditor(
  hostEl,
  {
    initialMarkdown = '',
    placeholder = '输入正文，键入 / 插入标题、表格、图片、待办或代码块，支持直接粘贴或拖拽图片…',
    onChange = null,
    onSubmit = null,
    onUploadImage = null,
    onUploadVideo = null,
    compact = false,
    allowMedia = true,
    allowHashtag = true,
  } = {}
) {
  if (!hostEl) {
    throw new Error('createKuroRichEditor: hostEl is required');
  }

  let destroyed = false;
  let suppressOnChange = false;
  let editor = null;

  const ac = new AbortController();
  const { signal } = ac;

  /* --------------------------------------------------------------------------
   * A. Shell & Static DOM Construction
   * -------------------------------------------------------------------------- */

  hostEl.innerHTML = '';

  const shellEl = document.createElement('div');
  shellEl.className = compact ? 'kre-shell is-compact' : 'kre-shell';

  // 1) Top Single-line SVG Toolbar (hidden in compact mode)
  const toolbarEl = document.createElement('div');
  toolbarEl.className = 'kre-toolbar';
  toolbarEl.setAttribute('role', 'toolbar');
  toolbarEl.setAttribute('aria-label', '文档排版工具栏');
  if (compact) {
    toolbarEl.hidden = true;
    toolbarEl.style.display = 'none';
  }

  // Heading Dropdown
  const headingWrapEl = document.createElement('div');
  headingWrapEl.className = 'kre-heading-wrap';

  const headingBtnEl = document.createElement('button');
  headingBtnEl.type = 'button';
  headingBtnEl.className = 'kre-tb-btn kre-heading-btn';
  headingBtnEl.title = '切换段落或标题层级';
  headingBtnEl.setAttribute('aria-haspopup', 'menu');
  headingBtnEl.setAttribute('aria-expanded', 'false');
  headingBtnEl.innerHTML = `<span class="kre-heading-icon">${ICONS.pilcrow}</span><span class="kre-heading-label">正文</span><span class="kre-heading-caret">${ICONS.chevronDown}</span>`;

  const headingMenuEl = document.createElement('div');
  headingMenuEl.className = 'kre-heading-menu';
  headingMenuEl.setAttribute('role', 'menu');
  headingMenuEl.hidden = true;
  headingMenuEl.style.display = 'none';

  const HEADING_OPTIONS = [
    { level: 0, label: '正文', shortLabel: '正文', icon: ICONS.pilcrow, cls: 'is-p' },
    { level: 1, label: '一级标题', shortLabel: 'H1', icon: ICONS.heading1, cls: 'is-h1' },
    { level: 2, label: '二级标题', shortLabel: 'H2', icon: ICONS.heading2, cls: 'is-h2' },
    { level: 3, label: '三级标题', shortLabel: 'H3', icon: ICONS.heading3, cls: 'is-h3' },
    { level: 4, label: '四级标题', shortLabel: 'H4', icon: ICONS.heading4, cls: 'is-h4' },
  ];

  const headingItemEls = new Map();
  for (const opt of HEADING_OPTIONS) {
    const itemBtn = document.createElement('button');
    itemBtn.type = 'button';
    itemBtn.className = `kre-heading-option ${opt.cls}`;
    itemBtn.setAttribute('role', 'menuitem');
    itemBtn.dataset.level = String(opt.level);
    itemBtn.innerHTML = `<span class="kre-heading-opt-icon">${opt.icon}</span><span class="kre-heading-opt-text">${opt.label}</span>`;
    itemBtn.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
    itemBtn.addEventListener(
      'click',
      () => {
        if (destroyed || !editor) return;
        closeHeadingMenu();
        if (opt.level === 0) {
          editor.chain().focus().setParagraph().run();
        } else {
          editor.chain().focus().setHeading({ level: opt.level }).run();
        }
        syncUiState();
      },
      { signal }
    );
    headingMenuEl.appendChild(itemBtn);
    headingItemEls.set(opt.level, itemBtn);
  }

  headingWrapEl.appendChild(headingBtnEl);
  headingWrapEl.appendChild(headingMenuEl);
  toolbarEl.appendChild(headingWrapEl);

  const tbButtons = new Map();

  function addTbSep(parent = toolbarEl) {
    const sep = document.createElement('span');
    sep.className = 'kre-tb-sep';
    sep.setAttribute('aria-hidden', 'true');
    parent.appendChild(sep);
  }

  function addTbBtn({ id, title, icon, onClick, parent = toolbarEl, extraClass = '' }) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = extraClass ? `kre-tb-btn ${extraClass}` : 'kre-tb-btn';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.dataset.action = id;
    btn.innerHTML = icon;
    btn.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
    btn.addEventListener(
      'click',
      () => {
        if (destroyed || !editor || btn.disabled) return;
        closeHeadingMenu();
        onClick();
        syncUiState();
      },
      { signal }
    );
    parent.appendChild(btn);
    tbButtons.set(id, btn);
    return btn;
  }

  addTbSep();
  addTbBtn({
    id: 'bold',
    title: '加粗 (Ctrl+B)',
    icon: ICONS.bold,
    onClick: () => editor.chain().focus().toggleBold().run(),
  });
  addTbBtn({
    id: 'italic',
    title: '斜体 (Ctrl+I)',
    icon: ICONS.italic,
    onClick: () => editor.chain().focus().toggleItalic().run(),
  });
  addTbBtn({
    id: 'underline',
    title: '下划线 (Ctrl+U)',
    icon: ICONS.underline,
    onClick: () => editor.chain().focus().toggleUnderline().run(),
  });
  addTbBtn({
    id: 'strike',
    title: '删除线 (Ctrl+Shift+X)',
    icon: ICONS.strikethrough,
    onClick: () => editor.chain().focus().toggleStrike().run(),
  });
  addTbBtn({
    id: 'highlight',
    title: '荧光高亮',
    icon: ICONS.highlighter,
    onClick: () => editor.chain().focus().toggleHighlight().run(),
  });

  addTbSep();
  addTbBtn({
    id: 'code',
    title: '行内代码 (Ctrl+E)',
    icon: ICONS.code,
    onClick: () => editor.chain().focus().toggleCode().run(),
  });
  addTbBtn({
    id: 'codeBlock',
    title: '代码块',
    icon: ICONS.codeBlock,
    onClick: () => editor.chain().focus().toggleCodeBlock().run(),
  });
  addTbBtn({
    id: 'blockquote',
    title: '引用块',
    icon: ICONS.quote,
    onClick: () => editor.chain().focus().toggleBlockquote().run(),
  });

  addTbSep();
  addTbBtn({
    id: 'bulletList',
    title: '无序列表',
    icon: ICONS.list,
    onClick: () => editor.chain().focus().toggleBulletList().run(),
  });
  addTbBtn({
    id: 'orderedList',
    title: '有序列表',
    icon: ICONS.listOrdered,
    onClick: () => editor.chain().focus().toggleOrderedList().run(),
  });
  addTbBtn({
    id: 'taskList',
    title: '待办清单',
    icon: ICONS.listTodo,
    onClick: () => editor.chain().focus().toggleTaskList().run(),
  });
  addTbBtn({
    id: 'table',
    title: '插入表格 (3×3)',
    icon: ICONS.table,
    onClick: () =>
      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  });
  if (allowMedia) {
    addTbBtn({
      id: 'image',
      title: '插入图片',
      icon: ICONS.image,
      onClick: () => triggerImagePick(),
    });
    addTbBtn({
      id: 'video',
      title: '插入视频 (MP4 / WebM / MOV / OGV)',
      icon: ICONS.video,
      onClick: () => triggerVideoPick(),
    });
  }
  addTbBtn({
    id: 'hr',
    title: '分割线',
    icon: ICONS.minus,
    onClick: () => editor.chain().focus().setHorizontalRule().run(),
  });
  if (allowHashtag) {
    addTbBtn({
      id: 'hashtag',
      title: '插入 #标签',
      icon: ICONS.hash,
      onClick: () => insertHashtagAtCursor(),
    });
  }

  // Right-aligned Undo / Redo group
  const tbRightEl = document.createElement('div');
  tbRightEl.className = 'kre-tb-right';
  addTbBtn({
    id: 'undo',
    title: '撤销 (Ctrl+Z)',
    icon: ICONS.undo,
    parent: tbRightEl,
    onClick: () => editor.chain().focus().undo().run(),
  });
  addTbBtn({
    id: 'redo',
    title: '重做 (Ctrl+Shift+Z)',
    icon: ICONS.redo,
    parent: tbRightEl,
    onClick: () => editor.chain().focus().redo().run(),
  });
  toolbarEl.appendChild(tbRightEl);

  // 2) Table Context Bar (shown below toolbar whenever cursor is inside a table)
  const tableBarEl = document.createElement('div');
  tableBarEl.className = 'kre-table-bar';
  tableBarEl.setAttribute('role', 'toolbar');
  tableBarEl.setAttribute('aria-label', '表格操作栏');
  tableBarEl.hidden = true;
  tableBarEl.style.display = 'none';

  const TABLE_ACTIONS = [
    {
      id: 'addRowBefore',
      label: '+上方加行',
      icon: ICONS.rowBefore,
      run: () => editor.chain().focus().addRowBefore().run(),
    },
    {
      id: 'addRowAfter',
      label: '+下方加行',
      icon: ICONS.rowAfter,
      run: () => editor.chain().focus().addRowAfter().run(),
    },
    {
      id: 'addColumnBefore',
      label: '+左侧加列',
      icon: ICONS.colBefore,
      run: () => editor.chain().focus().addColumnBefore().run(),
    },
    {
      id: 'addColumnAfter',
      label: '+右侧加列',
      icon: ICONS.colAfter,
      run: () => editor.chain().focus().addColumnAfter().run(),
    },
    {
      id: 'deleteRow',
      label: '删当前行',
      icon: ICONS.deleteRow,
      run: () => editor.chain().focus().deleteRow().run(),
    },
    {
      id: 'deleteColumn',
      label: '删当前列',
      icon: ICONS.deleteCol,
      run: () => editor.chain().focus().deleteColumn().run(),
    },
    {
      id: 'deleteTable',
      label: '删除表格',
      icon: ICONS.trash,
      danger: true,
      run: () => editor.chain().focus().deleteTable().run(),
    },
  ];

  for (const act of TABLE_ACTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = act.danger ? 'kre-table-btn is-danger' : 'kre-table-btn';
    btn.dataset.tableAction = act.id;
    btn.innerHTML = `<span class="kre-table-btn-icon">${act.icon}</span><span>${act.label}</span>`;
    btn.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
    btn.addEventListener(
      'click',
      () => {
        if (destroyed || !editor) return;
        act.run();
        syncUiState();
      },
      { signal }
    );
    tableBarEl.appendChild(btn);
  }

  // 3) Subtle Image Upload Status Banner
  const uploadStatusEl = document.createElement('div');
  uploadStatusEl.className = 'kre-upload-status';
  uploadStatusEl.setAttribute('role', 'status');
  uploadStatusEl.setAttribute('aria-live', 'polite');
  uploadStatusEl.hidden = true;
  uploadStatusEl.style.display = 'none';

  const uploadIconEl = document.createElement('span');
  uploadIconEl.className = 'kre-upload-spinner';
  uploadIconEl.innerHTML = ICONS.spinner;
  const uploadTextEl = document.createElement('span');
  uploadTextEl.className = 'kre-upload-text';
  uploadStatusEl.appendChild(uploadIconEl);
  uploadStatusEl.appendChild(uploadTextEl);

  // 4) Editor Body Container
  const editorBodyEl = document.createElement('div');
  editorBodyEl.className = 'kre-editor-body';

  // 5) Hidden File Inputs for Toolbar / Slash / External triggerImagePick() & triggerVideoPick()
  const fileInputEl = document.createElement('input');
  fileInputEl.type = 'file';
  fileInputEl.className = 'kre-file-input';
  fileInputEl.accept = 'image/png,image/jpeg,image/webp,image/gif';
  fileInputEl.multiple = true;
  fileInputEl.hidden = true;
  fileInputEl.tabIndex = -1;
  fileInputEl.setAttribute('aria-hidden', 'true');

  const videoInputEl = document.createElement('input');
  videoInputEl.type = 'file';
  videoInputEl.className = 'kre-file-input';
  videoInputEl.accept = 'video/mp4,video/webm,video/quicktime,video/ogg,.mp4,.webm,.mov,.ogv';
  videoInputEl.multiple = true;
  videoInputEl.hidden = true;
  videoInputEl.tabIndex = -1;
  videoInputEl.setAttribute('aria-hidden', 'true');

  shellEl.appendChild(toolbarEl);
  shellEl.appendChild(tableBarEl);
  shellEl.appendChild(uploadStatusEl);
  shellEl.appendChild(editorBodyEl);
  shellEl.appendChild(fileInputEl);
  shellEl.appendChild(videoInputEl);
  hostEl.appendChild(shellEl);

  /* --------------------------------------------------------------------------
   * B. Floating Overlays Mounted on document.body
   * -------------------------------------------------------------------------- */

  // 1) `/` Slash Command Popover
  const slashMenuEl = document.createElement('div');
  slashMenuEl.className = 'kre-slash-menu';
  slashMenuEl.setAttribute('role', 'listbox');
  slashMenuEl.setAttribute('aria-label', '插入块命令');
  slashMenuEl.hidden = true;
  slashMenuEl.style.position = 'fixed';
  slashMenuEl.style.display = 'none';
  document.body.appendChild(slashMenuEl);

  // 2) Selection Floating Bubble Menu
  const bubbleMenuEl = document.createElement('div');
  bubbleMenuEl.className = 'kre-bubble-menu';
  bubbleMenuEl.setAttribute('role', 'toolbar');
  bubbleMenuEl.setAttribute('aria-label', '文本格式浮动栏');
  bubbleMenuEl.hidden = true;
  bubbleMenuEl.style.position = 'fixed';
  bubbleMenuEl.style.display = 'none';

  const bubbleActionsRowEl = document.createElement('div');
  bubbleActionsRowEl.className = 'kre-bubble-row';

  const bubbleBtns = new Map();
  const BUBBLE_FORMAT_ITEMS = [
    { id: 'bold', title: '加粗', icon: ICONS.bold, run: () => editor.chain().focus().toggleBold().run() },
    { id: 'italic', title: '斜体', icon: ICONS.italic, run: () => editor.chain().focus().toggleItalic().run() },
    { id: 'underline', title: '下划线', icon: ICONS.underline, run: () => editor.chain().focus().toggleUnderline().run() },
    { id: 'strike', title: '删除线', icon: ICONS.strikethrough, run: () => editor.chain().focus().toggleStrike().run() },
    { id: 'highlight', title: '荧光高亮', icon: ICONS.highlighter, run: () => editor.chain().focus().toggleHighlight().run() },
    { id: 'code', title: '行内代码', icon: ICONS.code, run: () => editor.chain().focus().toggleCode().run() },
  ];

  for (const item of BUBBLE_FORMAT_ITEMS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'kre-bubble-btn';
    btn.title = item.title;
    btn.setAttribute('aria-label', item.title);
    btn.dataset.action = item.id;
    btn.innerHTML = item.icon;
    btn.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
    btn.addEventListener(
      'click',
      () => {
        if (destroyed || !editor) return;
        closeBubbleLinkPanel();
        item.run();
        syncUiState();
        updateBubbleMenu();
      },
      { signal }
    );
    bubbleActionsRowEl.appendChild(btn);
    bubbleBtns.set(item.id, btn);
  }

  const bubbleSepEl = document.createElement('span');
  bubbleSepEl.className = 'kre-bubble-sep';
  bubbleSepEl.setAttribute('aria-hidden', 'true');
  bubbleActionsRowEl.appendChild(bubbleSepEl);

  const bubbleLinkBtnEl = document.createElement('button');
  bubbleLinkBtnEl.type = 'button';
  bubbleLinkBtnEl.className = 'kre-bubble-btn';
  bubbleLinkBtnEl.title = '插入或编辑链接';
  bubbleLinkBtnEl.setAttribute('aria-label', '插入或编辑链接');
  bubbleLinkBtnEl.dataset.action = 'link';
  bubbleLinkBtnEl.innerHTML = ICONS.link;
  bubbleLinkBtnEl.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
  bubbleLinkBtnEl.addEventListener(
    'click',
    () => {
      if (destroyed || !editor) return;
      if (bubbleLinkOpen) {
        closeBubbleLinkPanel({ restoreFocus: true });
      } else {
        openBubbleLinkPanel();
      }
    },
    { signal }
  );
  bubbleActionsRowEl.appendChild(bubbleLinkBtnEl);
  bubbleBtns.set('link', bubbleLinkBtnEl);

  // Inline lightweight link editor inside Bubble Menu (no window.prompt!)
  const bubbleLinkPanelEl = document.createElement('div');
  bubbleLinkPanelEl.className = 'kre-bubble-link-panel';
  bubbleLinkPanelEl.hidden = true;
  bubbleLinkPanelEl.style.display = 'none';

  const bubbleLinkFormEl = document.createElement('div');
  bubbleLinkFormEl.className = 'kre-bubble-link-row';

  const bubbleLinkInputEl = document.createElement('input');
  bubbleLinkInputEl.type = 'url';
  bubbleLinkInputEl.className = 'kre-bubble-link-input';
  bubbleLinkInputEl.placeholder = '输入 https:// 或 mailto: 链接，回车确认';
  bubbleLinkInputEl.autocomplete = 'off';
  bubbleLinkInputEl.spellcheck = false;

  const bubbleLinkApplyBtnEl = document.createElement('button');
  bubbleLinkApplyBtnEl.type = 'button';
  bubbleLinkApplyBtnEl.className = 'kre-bubble-link-btn is-primary';
  bubbleLinkApplyBtnEl.title = '确认链接';
  bubbleLinkApplyBtnEl.setAttribute('aria-label', '确认链接');
  bubbleLinkApplyBtnEl.innerHTML = ICONS.check;

  const bubbleLinkRemoveBtnEl = document.createElement('button');
  bubbleLinkRemoveBtnEl.type = 'button';
  bubbleLinkRemoveBtnEl.className = 'kre-bubble-link-btn is-danger';
  bubbleLinkRemoveBtnEl.title = '移除链接';
  bubbleLinkRemoveBtnEl.setAttribute('aria-label', '移除链接');
  bubbleLinkRemoveBtnEl.innerHTML = ICONS.unlink;

  const bubbleLinkCancelBtnEl = document.createElement('button');
  bubbleLinkCancelBtnEl.type = 'button';
  bubbleLinkCancelBtnEl.className = 'kre-bubble-link-btn';
  bubbleLinkCancelBtnEl.title = '取消';
  bubbleLinkCancelBtnEl.setAttribute('aria-label', '取消');
  bubbleLinkCancelBtnEl.innerHTML = ICONS.x;

  const bubbleLinkErrEl = document.createElement('div');
  bubbleLinkErrEl.className = 'kre-bubble-link-error';
  bubbleLinkErrEl.hidden = true;
  bubbleLinkErrEl.style.display = 'none';

  bubbleLinkFormEl.appendChild(bubbleLinkInputEl);
  bubbleLinkFormEl.appendChild(bubbleLinkApplyBtnEl);
  bubbleLinkFormEl.appendChild(bubbleLinkRemoveBtnEl);
  bubbleLinkFormEl.appendChild(bubbleLinkCancelBtnEl);
  bubbleLinkPanelEl.appendChild(bubbleLinkFormEl);
  bubbleLinkPanelEl.appendChild(bubbleLinkErrEl);

  bubbleMenuEl.appendChild(bubbleActionsRowEl);
  bubbleMenuEl.appendChild(bubbleLinkPanelEl);
  document.body.appendChild(bubbleMenuEl);

  /* --------------------------------------------------------------------------
   * C. State Variables
   * -------------------------------------------------------------------------- */

  let headingMenuOpen = false;
  let slashState = {
    open: false,
    from: 0,
    to: 0,
    query: '',
    items: [],
    activeIndex: 0,
  };
  let dismissedSlashFrom = -1;

  let bubbleOpen = false;
  let bubbleLinkOpen = false;
  let savedLinkSelection = null;

  let activeUploadCount = 0;
  let uploadErrorTimer = null;
  let dragDepth = 0;
  let repositionRaf = 0;

  /* --------------------------------------------------------------------------
   * D. Heading Dropdown Helpers
   * -------------------------------------------------------------------------- */

  function openHeadingMenu() {
    if (compact || destroyed) return;
    headingMenuOpen = true;
    headingMenuEl.hidden = false;
    headingMenuEl.style.display = '';
    headingMenuEl.classList.add('is-open');
    headingBtnEl.setAttribute('aria-expanded', 'true');
  }

  function closeHeadingMenu() {
    if (!headingMenuOpen) return;
    headingMenuOpen = false;
    headingMenuEl.hidden = true;
    headingMenuEl.style.display = 'none';
    headingMenuEl.classList.remove('is-open');
    headingBtnEl.setAttribute('aria-expanded', 'false');
  }

  headingBtnEl.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
  headingBtnEl.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      if (headingMenuOpen) {
        closeHeadingMenu();
      } else {
        openHeadingMenu();
      }
    },
    { signal }
  );

  /* --------------------------------------------------------------------------
   * E. Hashtag Helper
   * -------------------------------------------------------------------------- */

  function insertHashtagAtCursor() {
    if (destroyed || !editor) return;
    editor.commands.focus();
    const { state } = editor;
    const { from, to, empty } = state.selection;
    if (!empty) {
      const selected = state.doc.textBetween(from, to, ' ').trim();
      if (selected) {
        const prefix = selected.startsWith('#') ? '' : '#';
        editor.view.dispatch(state.tr.insertText(`${prefix}${selected} `, from, to));
        return;
      }
    }
    const $from = state.selection.$from;
    const textBefore = $from.parent.textBetween(
      Math.max(0, $from.parentOffset - 1),
      $from.parentOffset,
      '',
      ''
    );
    const needsLeadingSpace = Boolean(
      textBefore && !/[\s,，。；;、()（）【】「」>#]/.test(textBefore)
    );
    editor.view.dispatch(state.tr.insertText(needsLeadingSpace ? ' #' : '#'));
  }

  /* --------------------------------------------------------------------------
   * F. Inline Image Insertion & Upload Pipeline
   * -------------------------------------------------------------------------- */

  function showUploadStatus(message, { isError = false, autoHideMs = 0 } = {}) {
    if (destroyed) return;
    if (uploadErrorTimer) {
      clearTimeout(uploadErrorTimer);
      uploadErrorTimer = null;
    }
    uploadTextEl.textContent = message;
    uploadStatusEl.classList.toggle('is-error', isError);
    uploadStatusEl.classList.toggle('is-uploading', !isError);
    uploadIconEl.hidden = isError;
    uploadIconEl.style.display = isError ? 'none' : '';
    uploadStatusEl.hidden = false;
    uploadStatusEl.style.display = '';
    if (autoHideMs > 0) {
      uploadErrorTimer = setTimeout(() => {
        uploadErrorTimer = null;
        if (!destroyed && activeUploadCount === 0) {
          hideUploadStatus();
        }
      }, autoHideMs);
    }
  }

  function hideUploadStatus() {
    if (uploadErrorTimer) {
      clearTimeout(uploadErrorTimer);
      uploadErrorTimer = null;
    }
    uploadStatusEl.hidden = true;
    uploadStatusEl.style.display = 'none';
    uploadStatusEl.classList.remove('is-error', 'is-uploading');
    uploadTextEl.textContent = '';
  }

  function ensureNewlineAfterImage() {
    if (destroyed || !editor) return;
    const { doc, selection, schema } = editor.state;
    const paraType = schema.nodes.paragraph;
    if (!paraType) return;

    // Already placed inside an empty paragraph -> ready to keep typing
    if (
      selection.$from.depth > 0 &&
      selection.$from.parent.type === paraType &&
      selection.$from.parent.content.size === 0
    ) {
      return;
    }

    const afterPos =
      selection.$to.depth === 0 ? selection.to : selection.$to.after(selection.$to.depth);
    const clampedPos = Math.min(afterPos, doc.content.size);
    const resolved = doc.resolve(clampedPos);
    const nextNode = resolved.nodeAfter;

    if (nextNode && nextNode.type === paraType && nextNode.content.size === 0) {
      editor.commands.setTextSelection(Math.min(clampedPos + 1, doc.content.size));
      return;
    }

    editor
      .chain()
      .insertContentAt(clampedPos, { type: 'paragraph' })
      .setTextSelection(Math.min(clampedPos + 1, editor.state.doc.content.size))
      .run();
  }

  function moveCursorAfterTableIfNeeded() {
    if (destroyed || !editor || !editor.isActive('table')) return;
    const { state } = editor;
    const { $from } = state.selection;
    let tableDepth = -1;
    for (let d = $from.depth; d > 0; d -= 1) {
      if ($from.node(d).type.name === 'table') {
        tableDepth = d;
        break;
      }
    }
    if (tableDepth < 0) return;
    const afterTablePos = $from.after(tableDepth);
    const nextNode = state.doc.resolve(Math.min(afterTablePos, state.doc.content.size)).nodeAfter;
    if (nextNode && nextNode.type.name === 'paragraph' && nextNode.content.size === 0) {
      editor.chain().focus().setTextSelection(Math.min(afterTablePos + 1, state.doc.content.size)).run();
    } else {
      editor
        .chain()
        .focus()
        .insertContentAt(afterTablePos, { type: 'paragraph' })
        .setTextSelection(Math.min(afterTablePos + 1, editor.state.doc.content.size))
        .run();
    }
  }

  function insertImage(url, alt = '') {
    if (destroyed || !editor) return false;
    const src = sanitizeImageUrl(url);
    if (!src) return false;
    moveCursorAfterTableIfNeeded();
    const cleanAlt = String(alt || '').replace(/[\r\n]+/g, ' ').trim();
    const ok = editor.chain().focus().setImage({ src, alt: cleanAlt }).run();
    if (ok) {
      ensureNewlineAfterImage();
      syncUiState();
    }
    return ok;
  }

  function extractImageFiles(fileList) {
    const out = [];
    if (!fileList) return out;
    for (const file of Array.from(fileList)) {
      if (!file) continue;
      if (
        (file.type && (ALLOWED_IMAGE_MIME.has(file.type) || file.type.startsWith('image/'))) ||
        (!file.type && /\.(png|jpe?g|webp|gif)$/i.test(file.name || ''))
      ) {
        out.push(file);
      }
    }
    return out;
  }

  async function handleImageFiles(files, { dropPos = null } = {}) {
    if (destroyed || !editor || !allowMedia) return;
    const imageFiles = extractImageFiles(files);
    if (!imageFiles.length) return;

    if (typeof onUploadImage !== 'function') {
      showUploadStatus('当前未启用图片上传功能', { isError: true, autoHideMs: 3000 });
      return;
    }

    closeSlashMenu();
    closeBubbleMenu();

    if (typeof dropPos === 'number' && Number.isFinite(dropPos)) {
      const safePos = Math.max(0, Math.min(dropPos, editor.state.doc.content.size));
      editor.chain().focus().setTextSelection(safePos).run();
    }

    const total = imageFiles.length;
    let done = 0;
    activeUploadCount += total;
    showUploadStatus(total > 1 ? `正在插入图片 (0/${total})…` : '正在插入图片…');

    const results = await Promise.allSettled(
      imageFiles.map(async (file) => {
        try {
          const res = await onUploadImage(file);
          const rawUrl = typeof res === 'string' ? res : res?.url || res?.src || '';
          const alt =
            typeof res === 'object' && res && typeof res.alt === 'string'
              ? res.alt
              : (file.name || '').replace(/\.[^.]+$/, '');
          const safeSrc = sanitizeImageUrl(rawUrl);
          if (!safeSrc) {
            throw new Error('图片地址无效或不在允许的安全路径内');
          }
          return { src: safeSrc, alt };
        } finally {
          done += 1;
          activeUploadCount = Math.max(0, activeUploadCount - 1);
          if (!destroyed && activeUploadCount > 0) {
            showUploadStatus(
              total > 1 ? `正在插入图片 (${Math.min(done, total)}/${total})…` : '正在插入图片…'
            );
          }
        }
      })
    );

    if (destroyed) return;

    const errors = [];
    let insertedCount = 0;
    for (const item of results) {
      if (item.status === 'fulfilled' && item.value?.src) {
        if (insertImage(item.value.src, item.value.alt)) {
          insertedCount += 1;
        }
      } else if (item.status === 'rejected') {
        errors.push(item.reason?.message || '图片上传失败');
      }
    }

    if (activeUploadCount === 0) {
      if (errors.length > 0) {
        const prefix = insertedCount > 0 ? `已插入 ${insertedCount} 张，` : '';
        showUploadStatus(`${prefix}${errors[0]}`, { isError: true, autoHideMs: 4000 });
      } else {
        hideUploadStatus();
      }
    }
  }

  function insertVideo(url, title = '') {
    if (destroyed || !editor) return false;
    const src = sanitizeImageUrl(url);
    if (!src) return false;
    moveCursorAfterTableIfNeeded();
    const cleanTitle = cleanVideoTitle(title);
    const ok = editor.chain().focus().setKuroVideo({ src, title: cleanTitle }).run();
    if (ok) {
      ensureNewlineAfterImage();
      syncUiState();
    }
    return ok;
  }

  function extractVideoFiles(fileList) {
    const out = [];
    if (!fileList) return out;
    for (const file of Array.from(fileList)) {
      if (!file) continue;
      const mime = String(file.type || '').toLowerCase();
      if (
        (mime && (ALLOWED_VIDEO_MIME.has(mime) || mime.startsWith('video/'))) ||
        ALLOWED_VIDEO_EXT_RE.test(file.name || '')
      ) {
        out.push(file);
      }
    }
    return out;
  }

  async function handleVideoFiles(files, { dropPos = null } = {}) {
    if (destroyed || !editor || !allowMedia) return;
    const videoFiles = extractVideoFiles(files);
    if (!videoFiles.length) return;

    const uploader = typeof onUploadVideo === 'function' ? onUploadVideo : defaultUploadVideoFile;

    closeSlashMenu();
    closeBubbleMenu();

    if (typeof dropPos === 'number' && Number.isFinite(dropPos)) {
      const safePos = Math.max(0, Math.min(dropPos, editor.state.doc.content.size));
      editor.chain().focus().setTextSelection(safePos).run();
    }

    const total = videoFiles.length;
    let done = 0;
    activeUploadCount += total;
    showUploadStatus(total > 1 ? `正在上传视频 (0/${total})…` : '正在上传视频…');

    const results = await Promise.allSettled(
      videoFiles.map(async (file) => {
        try {
          const res = await uploader(file);
          const rawUrl = typeof res === 'string' ? res : res?.url || res?.src || '';
          const title =
            typeof res === 'object' && res && typeof res.title === 'string'
              ? res.title
              : file.name || '视频附件';
          const safeSrc = sanitizeImageUrl(rawUrl);
          if (!safeSrc) {
            throw new Error('视频地址无效或不在允许的安全路径内');
          }
          return { src: safeSrc, title };
        } finally {
          done += 1;
          activeUploadCount = Math.max(0, activeUploadCount - 1);
          if (!destroyed && activeUploadCount > 0) {
            showUploadStatus(
              total > 1 ? `正在上传视频 (${Math.min(done, total)}/${total})…` : '正在上传视频…'
            );
          }
        }
      })
    );

    if (destroyed) return;

    const errors = [];
    let insertedCount = 0;
    for (const item of results) {
      if (item.status === 'fulfilled' && item.value?.src) {
        if (insertVideo(item.value.src, item.value.title)) {
          insertedCount += 1;
        }
      } else if (item.status === 'rejected') {
        errors.push(item.reason?.message || '视频上传失败');
      }
    }

    if (activeUploadCount === 0) {
      if (errors.length > 0) {
        const prefix = insertedCount > 0 ? `已插入 ${insertedCount} 个视频，` : '';
        showUploadStatus(`${prefix}${errors[0]}`, { isError: true, autoHideMs: 4500 });
      } else {
        hideUploadStatus();
      }
    }
  }

  function triggerImagePick() {
    if (destroyed || !allowMedia) return;
    fileInputEl.value = '';
    fileInputEl.click();
  }

  function triggerVideoPick() {
    if (destroyed || !allowMedia) return;
    videoInputEl.value = '';
    videoInputEl.click();
  }

  fileInputEl.addEventListener(
    'change',
    () => {
      const files = fileInputEl.files ? Array.from(fileInputEl.files) : [];
      fileInputEl.value = '';
      if (files.length) {
        handleImageFiles(files);
      }
    },
    { signal }
  );

  videoInputEl.addEventListener(
    'change',
    () => {
      const files = videoInputEl.files ? Array.from(videoInputEl.files) : [];
      videoInputEl.value = '';
      if (files.length) {
        handleVideoFiles(files);
      }
    },
    { signal }
  );

  /* --------------------------------------------------------------------------
   * G. `/` Slash Command Menu Controller
   * -------------------------------------------------------------------------- */

  const enabledSlashCommands = SLASH_COMMANDS.filter((cmd) => {
    if (!allowMedia && (cmd.id === 'image' || cmd.id === 'video')) return false;
    if (!allowHashtag && cmd.id === 'hashtag') return false;
    return true;
  });

  function filterSlashCommands(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return enabledSlashCommands.slice();
    return enabledSlashCommands.filter((cmd) => {
      if (cmd.label.toLowerCase().includes(q)) return true;
      if (cmd.hint.toLowerCase().includes(q)) return true;
      return cmd.keywords.some((kw) => kw.toLowerCase().includes(q));
    });
  }

  function positionSlashMenu() {
    if (!slashState.open || destroyed || !editor) return;
    let coords;
    try {
      coords = editor.view.coordsAtPos(slashState.from);
    } catch {
      return;
    }
    const pad = 12;
    const menuWidth = slashMenuEl.offsetWidth || 248;
    const menuHeight = slashMenuEl.offsetHeight || 280;
    let left = coords.left;
    let top = coords.bottom + 6;

    if (top + menuHeight > window.innerHeight - pad) {
      const aboveTop = coords.top - menuHeight - 6;
      top = aboveTop >= pad ? aboveTop : Math.max(pad, window.innerHeight - menuHeight - pad);
    }
    left = Math.max(pad, Math.min(left, window.innerWidth - menuWidth - pad));

    slashMenuEl.style.left = `${Math.round(left)}px`;
    slashMenuEl.style.top = `${Math.round(top)}px`;
  }

  function renderSlashMenu() {
    slashMenuEl.innerHTML = '';

    const headerEl = document.createElement('div');
    headerEl.className = 'kre-slash-header';
    headerEl.textContent = slashState.query ? `筛选命令 “/${slashState.query}”` : '基础块与插入';
    slashMenuEl.appendChild(headerEl);

    if (!slashState.items.length) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'kre-slash-empty';
      emptyEl.textContent = '无匹配命令，按 Esc 关闭';
      slashMenuEl.appendChild(emptyEl);
      return;
    }

    const listEl = document.createElement('div');
    listEl.className = 'kre-slash-list';

    slashState.items.forEach((cmd, index) => {
      const itemBtn = document.createElement('button');
      itemBtn.type = 'button';
      itemBtn.className =
        index === slashState.activeIndex ? 'kre-slash-item is-active' : 'kre-slash-item';
      itemBtn.setAttribute('role', 'option');
      itemBtn.setAttribute('aria-selected', index === slashState.activeIndex ? 'true' : 'false');
      itemBtn.dataset.slashIndex = String(index);

      const iconWrap = document.createElement('span');
      iconWrap.className = 'kre-slash-item-icon';
      iconWrap.innerHTML = cmd.icon;

      const textWrap = document.createElement('span');
      textWrap.className = 'kre-slash-item-label';
      textWrap.textContent = cmd.label;

      const hintWrap = document.createElement('span');
      hintWrap.className = 'kre-slash-item-hint';
      hintWrap.textContent = cmd.hint;

      itemBtn.appendChild(iconWrap);
      itemBtn.appendChild(textWrap);
      itemBtn.appendChild(hintWrap);

      itemBtn.addEventListener('mouseenter', () => {
        if (slashState.activeIndex !== index) {
          setSlashActiveIndex(index);
        }
      });
      itemBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        executeSlashCommand(cmd);
      });

      listEl.appendChild(itemBtn);
    });

    slashMenuEl.appendChild(listEl);
  }

  function setSlashActiveIndex(nextIndex) {
    if (!slashState.items.length) return;
    const len = slashState.items.length;
    slashState.activeIndex = ((nextIndex % len) + len) % len;
    const buttons = slashMenuEl.querySelectorAll('.kre-slash-item');
    buttons.forEach((btn, idx) => {
      const active = idx === slashState.activeIndex;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) {
        btn.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function closeSlashMenu({ markDismissed = false } = {}) {
    if (markDismissed && slashState.open) {
      dismissedSlashFrom = slashState.from;
    }
    if (!slashState.open) return;
    slashState = {
      open: false,
      from: 0,
      to: 0,
      query: '',
      items: [],
      activeIndex: 0,
    };
    slashMenuEl.hidden = true;
    slashMenuEl.style.display = 'none';
    slashMenuEl.classList.remove('is-open', 'is-visible');
  }

  function executeSlashCommand(cmd) {
    if (destroyed || !editor || !cmd) return;
    const { from, to } = slashState;
    closeSlashMenu();
    dismissedSlashFrom = -1;

    editor.chain().focus().deleteRange({ from, to }).run();
    cmd.run({ editor, triggerImagePick, triggerVideoPick });
    syncUiState();
  }

  function detectAndUpdateSlashMenu() {
    if (destroyed || !editor || !editor.isFocused) {
      closeSlashMenu();
      return;
    }
    const { state } = editor;
    const { selection } = state;

    if (!selection.empty || editor.isActive('codeBlock') || editor.isActive('code')) {
      closeSlashMenu();
      return;
    }

    const $from = selection.$from;
    if (!$from.parent.isTextblock) {
      closeSlashMenu();
      return;
    }

    const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n', '\0');
    const match = textBefore.match(/(?:^|\s)\/([^\s/\0]{0,20})$/);
    if (!match) {
      dismissedSlashFrom = -1;
      closeSlashMenu();
      return;
    }

    const query = match[1] || '';
    const slashLen = 1 + query.length;
    const to = selection.from;
    const from = to - slashLen;

    if (dismissedSlashFrom === from) {
      closeSlashMenu();
      return;
    }

    const items = filterSlashCommands(query);
    // If query is long and nothing matches, auto-close so normal typing isn't obstructed
    if (!items.length && query.length > 10) {
      closeSlashMenu();
      return;
    }

    const queryChanged = !slashState.open || slashState.query !== query || slashState.from !== from;
    slashState = {
      open: true,
      from,
      to,
      query,
      items,
      activeIndex: queryChanged ? 0 : Math.min(slashState.activeIndex, Math.max(0, items.length - 1)),
    };

    closeBubbleMenu();
    renderSlashMenu();
    slashMenuEl.hidden = false;
    slashMenuEl.style.display = '';
    slashMenuEl.classList.add('is-open', 'is-visible');
    positionSlashMenu();
  }

  /* --------------------------------------------------------------------------
   * H. Selection Floating Bubble Menu Controller
   * -------------------------------------------------------------------------- */

  function showBubbleLinkError(msg) {
    bubbleLinkInputEl.classList.add('is-invalid');
    bubbleLinkErrEl.textContent = msg;
    bubbleLinkErrEl.hidden = false;
    bubbleLinkErrEl.style.display = '';
    positionBubbleMenu();
  }

  function clearBubbleLinkError() {
    bubbleLinkInputEl.classList.remove('is-invalid');
    bubbleLinkErrEl.textContent = '';
    bubbleLinkErrEl.hidden = true;
    bubbleLinkErrEl.style.display = 'none';
  }

  function openBubbleLinkPanel() {
    if (destroyed || !editor) return;
    const { from, to } = editor.state.selection;
    savedLinkSelection = { from, to };
    const existingHref = editor.getAttributes('link')?.href || '';
    bubbleLinkOpen = true;
    bubbleLinkInputEl.value = existingHref;
    bubbleLinkRemoveBtnEl.hidden = !existingHref;
    bubbleLinkRemoveBtnEl.style.display = existingHref ? '' : 'none';
    clearBubbleLinkError();

    bubbleLinkPanelEl.hidden = false;
    bubbleLinkPanelEl.style.display = '';
    bubbleMenuEl.classList.add('is-link-editing');
    positionBubbleMenu();

    requestAnimationFrame(() => {
      if (!destroyed && bubbleLinkOpen) {
        bubbleLinkInputEl.focus();
        bubbleLinkInputEl.select();
      }
    });
  }

  function closeBubbleLinkPanel({ restoreFocus = false } = {}) {
    if (!bubbleLinkOpen) return;
    bubbleLinkOpen = false;
    clearBubbleLinkError();
    bubbleLinkPanelEl.hidden = true;
    bubbleLinkPanelEl.style.display = 'none';
    bubbleMenuEl.classList.remove('is-link-editing');
    if (restoreFocus && !destroyed && editor) {
      if (savedLinkSelection) {
        editor.chain().focus().setTextSelection(savedLinkSelection).run();
      } else {
        editor.commands.focus();
      }
    }
    savedLinkSelection = null;
  }

  function applyBubbleLink() {
    if (destroyed || !editor) return;
    const raw = bubbleLinkInputEl.value.trim();
    const sel = savedLinkSelection;

    if (!raw) {
      closeBubbleLinkPanel();
      const chain = editor.chain().focus();
      if (sel) chain.setTextSelection(sel);
      chain.extendMarkRange('link').unsetLink().run();
      syncUiState();
      updateBubbleMenu();
      return;
    }

    const safeHref = normalizeUserLinkInput(raw);
    if (!safeHref) {
      showBubbleLinkError('仅支持 http://、https:// 或 mailto: 链接');
      bubbleLinkInputEl.focus();
      return;
    }

    closeBubbleLinkPanel();
    const chain = editor.chain().focus();
    if (sel) chain.setTextSelection(sel);
    chain.extendMarkRange('link').setLink({ href: safeHref }).run();
    syncUiState();
    updateBubbleMenu();
  }

  function removeBubbleLink() {
    if (destroyed || !editor) return;
    const sel = savedLinkSelection;
    closeBubbleLinkPanel();
    const chain = editor.chain().focus();
    if (sel) chain.setTextSelection(sel);
    chain.extendMarkRange('link').unsetLink().run();
    syncUiState();
    updateBubbleMenu();
  }

  bubbleLinkInputEl.addEventListener(
    'input',
    () => {
      clearBubbleLinkError();
    },
    { signal }
  );

  bubbleLinkInputEl.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        applyBubbleLink();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeBubbleLinkPanel({ restoreFocus: true });
      }
    },
    { signal }
  );

  bubbleLinkApplyBtnEl.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
  bubbleLinkApplyBtnEl.addEventListener('click', () => applyBubbleLink(), { signal });

  bubbleLinkRemoveBtnEl.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
  bubbleLinkRemoveBtnEl.addEventListener('click', () => removeBubbleLink(), { signal });

  bubbleLinkCancelBtnEl.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
  bubbleLinkCancelBtnEl.addEventListener(
    'click',
    () => closeBubbleLinkPanel({ restoreFocus: true }),
    { signal }
  );

  function syncBubbleButtons() {
    if (destroyed || !editor) return;
    const marks = ['bold', 'italic', 'underline', 'strike', 'highlight', 'code', 'link'];
    for (const key of marks) {
      const btn = bubbleBtns.get(key);
      if (!btn) continue;
      const active = editor.isActive(key);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function getSelectionRect() {
    if (!editor) return null;
    const { from, to } = savedLinkSelection || editor.state.selection;
    try {
      const domSel = window.getSelection();
      if (domSel && domSel.rangeCount > 0 && !domSel.isCollapsed) {
        const range = domSel.getRangeAt(0);
        if (editor.view.dom.contains(range.commonAncestorContainer)) {
          const rect = range.getBoundingClientRect();
          if (rect && (rect.width > 0 || rect.height > 0)) {
            return rect;
          }
        }
      }
    } catch {
      // Fall back to ProseMirror coordsAtPos
    }
    try {
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to);
      const left = Math.min(start.left, end.left);
      const right = Math.max(start.right, end.right);
      const top = Math.min(start.top, end.top);
      const bottom = Math.max(start.bottom, end.bottom);
      return { left, right, top, bottom, width: right - left, height: bottom - top };
    } catch {
      return null;
    }
  }

  function positionBubbleMenu() {
    if (!bubbleOpen || destroyed || !editor) return;
    const rect = getSelectionRect();
    if (!rect) return;

    const pad = 12;
    const menuWidth = bubbleMenuEl.offsetWidth || 260;
    const menuHeight = bubbleMenuEl.offsetHeight || 40;
    const centerX = rect.left + (rect.width || 0) / 2;

    let left = centerX - menuWidth / 2;
    let top = rect.top - menuHeight - 8;

    if (top < pad) {
      top = rect.bottom + 8;
    }
    if (top + menuHeight > window.innerHeight - pad) {
      top = Math.max(pad, window.innerHeight - menuHeight - pad);
    }
    left = Math.max(pad, Math.min(left, window.innerWidth - menuWidth - pad));

    bubbleMenuEl.style.left = `${Math.round(left)}px`;
    bubbleMenuEl.style.top = `${Math.round(top)}px`;
  }

  function closeBubbleMenu() {
    if (!bubbleOpen && !bubbleLinkOpen) return;
    closeBubbleLinkPanel();
    bubbleOpen = false;
    bubbleMenuEl.hidden = true;
    bubbleMenuEl.style.display = 'none';
    bubbleMenuEl.classList.remove('is-open', 'is-visible');
  }

  function updateBubbleMenu() {
    if (destroyed || !editor) {
      closeBubbleMenu();
      return;
    }
    if (bubbleLinkOpen) {
      syncBubbleButtons();
      positionBubbleMenu();
      return;
    }
    if (slashState.open) {
      closeBubbleMenu();
      return;
    }

    const { state } = editor;
    const { selection } = state;
    const isEditorOrBubbleFocused =
      editor.isFocused || bubbleMenuEl.contains(document.activeElement);

    if (
      !isEditorOrBubbleFocused ||
      selection.empty ||
      editor.isActive('codeBlock') ||
      (selection.node && (selection.node.type?.name === 'image' || selection.node.type?.name === 'kuroVideo'))
    ) {
      closeBubbleMenu();
      return;
    }

    const selectedText = state.doc.textBetween(selection.from, selection.to, ' ').trim();
    if (!selectedText) {
      closeBubbleMenu();
      return;
    }

    syncBubbleButtons();
    bubbleOpen = true;
    bubbleMenuEl.hidden = false;
    bubbleMenuEl.style.display = '';
    bubbleMenuEl.classList.add('is-open', 'is-visible');
    positionBubbleMenu();
  }

  /* --------------------------------------------------------------------------
   * I. Toolbar & Table Bar State Sync
   * -------------------------------------------------------------------------- */

  function syncUiState() {
    if (destroyed || !editor) return;

    // 1) Heading dropdown label + active option
    let activeHeadingLevel = 0;
    for (const lvl of [1, 2, 3, 4]) {
      if (editor.isActive('heading', { level: lvl })) {
        activeHeadingLevel = lvl;
        break;
      }
    }
    const activeOpt =
      HEADING_OPTIONS.find((o) => o.level === activeHeadingLevel) || HEADING_OPTIONS[0];
    const iconSpan = headingBtnEl.querySelector('.kre-heading-icon');
    const labelSpan = headingBtnEl.querySelector('.kre-heading-label');
    if (iconSpan) iconSpan.innerHTML = activeOpt.icon;
    if (labelSpan) labelSpan.textContent = activeOpt.shortLabel;
    headingBtnEl.classList.toggle('is-active', activeHeadingLevel > 0);
    for (const [lvl, el] of headingItemEls.entries()) {
      el.classList.toggle('is-active', lvl === activeHeadingLevel);
    }

    // 2) Format buttons active states
    const activeChecks = {
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      underline: editor.isActive('underline'),
      strike: editor.isActive('strike'),
      highlight: editor.isActive('highlight'),
      code: editor.isActive('code'),
      codeBlock: editor.isActive('codeBlock'),
      blockquote: editor.isActive('blockquote'),
      bulletList: editor.isActive('bulletList'),
      orderedList: editor.isActive('orderedList'),
      taskList: editor.isActive('taskList'),
      table: editor.isActive('table'),
    };
    for (const [id, active] of Object.entries(activeChecks)) {
      const btn = tbButtons.get(id);
      if (!btn) continue;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    // 3) Undo / Redo disabled states
    const undoBtn = tbButtons.get('undo');
    if (undoBtn) undoBtn.disabled = !editor.can().undo();
    const redoBtn = tbButtons.get('redo');
    if (redoBtn) redoBtn.disabled = !editor.can().redo();

    // 4) Table context bar visibility (active in both normal and compact mode!)
    const inTable =
      editor.isActive('table') ||
      editor.isActive('tableCell') ||
      editor.isActive('tableHeader');
    tableBarEl.hidden = !inTable;
    tableBarEl.style.display = inTable ? '' : 'none';
    tableBarEl.classList.toggle('is-visible', inTable);
  }

  /* --------------------------------------------------------------------------
   * J. ProseMirror Interaction Plugin (Slash Keys, Ctrl+Enter, Tab, Paste, Drop)
   * -------------------------------------------------------------------------- */

  const INTERACTION_PLUGIN_KEY = new PluginKey('kuroRichInteractions');

  const KuroInteractionExtension = Extension.create({
    name: 'kuroRichInteractions',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: INTERACTION_PLUGIN_KEY,
          props: {
            handleKeyDown(view, event) {
              // Never intercept IME composition confirmation keys
              if (event.isComposing || event.keyCode === 229) {
                return false;
              }

              // 1) Slash command menu keyboard navigation
              if (slashState.open) {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  closeSlashMenu({ markDismissed: true });
                  return true;
                }
                if (slashState.items.length > 0) {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setSlashActiveIndex(slashState.activeIndex + 1);
                    return true;
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setSlashActiveIndex(slashState.activeIndex - 1);
                    return true;
                  }
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    const chosen = slashState.items[slashState.activeIndex];
                    if (chosen) executeSlashCommand(chosen);
                    return true;
                  }
                }
              }

              // 2) Ctrl/Cmd + Enter -> onSubmit (when slash menu is closed)
              if (
                (event.ctrlKey || event.metaKey) &&
                !event.altKey &&
                event.key === 'Enter' &&
                !slashState.open
              ) {
                if (typeof onSubmit === 'function') {
                  event.preventDefault();
                  onSubmit();
                  return true;
                }
              }

              // 3) Tab inside codeBlock -> insert 2 spaces (do not blur focus)
              if (
                event.key === 'Tab' &&
                !event.shiftKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                editor &&
                editor.isActive('codeBlock')
              ) {
                event.preventDefault();
                view.dispatch(view.state.tr.insertText('  '));
                return true;
              }

              return false;
            },

            handlePaste(_view, event) {
              if (!allowMedia) return false;
              const dt = event.clipboardData;
              if (!dt) return false;

              const pastedImages = [];
              if (dt.items && dt.items.length) {
                for (const item of Array.from(dt.items)) {
                  if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
                    const file = item.getAsFile();
                    if (file) pastedImages.push(file);
                  }
                }
              }
              if (!pastedImages.length && dt.files && dt.files.length) {
                pastedImages.push(...extractImageFiles(dt.files));
              }

              if (pastedImages.length > 0) {
                event.preventDefault();
                handleImageFiles(pastedImages);
                return true;
              }
              return false;
            },

            handleDrop(view, event, _slice, moved) {
              if (moved || !allowMedia) return false;
              const imgFiles = extractImageFiles(event.dataTransfer?.files);
              const vidFiles = extractVideoFiles(event.dataTransfer?.files);
              if (!imgFiles.length && !vidFiles.length) return false;

              event.preventDefault();
              dragDepth = 0;
              shellEl.classList.remove('is-dragover');

              const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
              const dropPos = coords ? coords.pos : null;
              if (imgFiles.length) handleImageFiles(imgFiles, { dropPos });
              if (vidFiles.length) handleVideoFiles(vidFiles, { dropPos });
              return true;
            },
          },
        }),
      ];
    },
  });

  /* --------------------------------------------------------------------------
   * K. TipTap Editor Initialization
   * -------------------------------------------------------------------------- */

  editor = new Editor({
    element: editorBodyEl,
    content: String(initialMarkdown ?? ''),
    editorProps: {
      attributes: {
        class: 'kre-prosemirror',
        spellcheck: 'false',
      },
    },
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4] },
      }),
      TaskList,
      TaskItem.configure({
        nested: true,
      }),
      KuroTable.configure({
        resizable: false,
      }),
      TableRow,
      TableHeader,
      TableCell,
      KuroHighlight,
      KuroUnderline,
      KuroVideo,
      SafeImage.configure({
        inline: false,
        allowBase64: false,
        HTMLAttributes: {
          class: 'kre-inline-img',
        },
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: 'https',
        protocols: ['http', 'https', 'mailto'],
        HTMLAttributes: {
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        isAllowedUri: (url) => Boolean(sanitizeLinkUrl(url)),
        validate: (url) => Boolean(sanitizeLinkUrl(url)),
      }),
      Placeholder.configure({
        includeChildren: false,
        showOnlyCurrent: true,
        placeholder: ({ editor: ed, node }) =>
          ed.isEmpty && node.type.name === 'paragraph' ? placeholder : '',
      }),
      Markdown.configure({
        html: false,
        tightLists: true,
        breaks: true,
        linkify: true,
        transformPastedText: true,
        transformCopiedText: true,
      }),
      ...(allowHashtag ? [KuroHashtagExtension] : []),
      KuroInteractionExtension,
    ],
    onUpdate() {
      if (destroyed) return;
      syncUiState();
      detectAndUpdateSlashMenu();
      updateBubbleMenu();
      if (!suppressOnChange && typeof onChange === 'function') {
        onChange(getMarkdown());
      }
    },
    onSelectionUpdate() {
      if (destroyed) return;
      syncUiState();
      detectAndUpdateSlashMenu();
      updateBubbleMenu();
    },
    onTransaction() {
      if (destroyed) return;
      syncUiState();
    },
    onFocus() {
      if (destroyed) return;
      shellEl.classList.add('is-focused');
      syncUiState();
      detectAndUpdateSlashMenu();
      updateBubbleMenu();
    },
    onBlur() {
      if (destroyed) return;
      shellEl.classList.remove('is-focused');
      requestAnimationFrame(() => {
        if (destroyed) return;
        const active = document.activeElement;
        if (bubbleMenuEl.contains(active) || bubbleLinkOpen) return;
        if (slashMenuEl.contains(active)) return;
        if (headingWrapEl.contains(active)) return;
        closeSlashMenu();
        closeBubbleMenu();
        closeHeadingMenu();
      });
    },
  });

  syncUiState();

  /* --------------------------------------------------------------------------
   * L. Shell Drag Feedback, Empty-Area Focus & Global Overlay Listeners
   * -------------------------------------------------------------------------- */

  function hasDraggedFiles(e) {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  }

  if (allowMedia) {
    shellEl.addEventListener(
      'dragenter',
      (e) => {
        if (!hasDraggedFiles(e)) return;
        dragDepth += 1;
        shellEl.classList.add('is-dragover');
      },
      { signal }
    );

    shellEl.addEventListener(
      'dragover',
      (e) => {
        if (!hasDraggedFiles(e)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      },
      { signal }
    );

    shellEl.addEventListener(
      'dragleave',
      (e) => {
        if (!hasDraggedFiles(e)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) {
          shellEl.classList.remove('is-dragover');
        }
      },
      { signal }
    );

    shellEl.addEventListener(
      'drop',
      (e) => {
        dragDepth = 0;
        shellEl.classList.remove('is-dragover');
        if (e.defaultPrevented) return;
        const imgFiles = extractImageFiles(e.dataTransfer?.files);
        const vidFiles = extractVideoFiles(e.dataTransfer?.files);
        if (!imgFiles.length && !vidFiles.length) return;
        e.preventDefault();
        if (imgFiles.length) handleImageFiles(imgFiles);
        if (vidFiles.length) handleVideoFiles(vidFiles);
      },
      { signal }
    );
  }

  // Clicking blank area inside editorBodyEl focuses editor naturally
  editorBodyEl.addEventListener(
    'mousedown',
    (e) => {
      if (e.target === editorBodyEl && editor && !destroyed) {
        e.preventDefault();
        editor.commands.focus('end');
      }
    },
    { signal }
  );

  // Outside mousedown closes popovers
  document.addEventListener(
    'mousedown',
    (e) => {
      const target = e.target;
      if (headingMenuOpen && !headingWrapEl.contains(target)) {
        closeHeadingMenu();
      }
      if (slashState.open && !slashMenuEl.contains(target) && !editorBodyEl.contains(target)) {
        closeSlashMenu();
      }
      if (bubbleOpen && !bubbleMenuEl.contains(target) && !editorBodyEl.contains(target)) {
        closeBubbleMenu();
      }
    },
    { signal }
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        if (headingMenuOpen) closeHeadingMenu();
      }
    },
    { signal }
  );

  function scheduleOverlayReposition() {
    if (destroyed || (!slashState.open && !bubbleOpen)) return;
    if (repositionRaf) return;
    repositionRaf = requestAnimationFrame(() => {
      repositionRaf = 0;
      if (destroyed) return;
      if (slashState.open) positionSlashMenu();
      if (bubbleOpen) positionBubbleMenu();
    });
  }

  window.addEventListener('scroll', scheduleOverlayReposition, { capture: true, passive: true, signal });
  window.addEventListener('resize', scheduleOverlayReposition, { passive: true, signal });

  /* --------------------------------------------------------------------------
   * M. Public Handle API
   * -------------------------------------------------------------------------- */

  function getMarkdown() {
    if (destroyed || !editor) return '';
    const raw = editor.storage?.markdown?.getMarkdown?.() ?? '';
    return cleanSerializedMarkdown(raw);
  }

  function setMarkdown(md = '') {
    if (destroyed || !editor) return;
    closeHeadingMenu();
    closeSlashMenu();
    closeBubbleMenu();
    dismissedSlashFrom = -1;
    suppressOnChange = true;
    try {
      editor.commands.setContent(String(md ?? ''), false);
    } finally {
      suppressOnChange = false;
    }
    syncUiState();
  }

  function focus(position) {
    if (destroyed || !editor) return;
    if (position !== undefined) {
      editor.commands.focus(position);
    } else {
      editor.commands.focus();
    }
  }

  function isEmpty() {
    if (destroyed || !editor) return true;
    const { doc } = editor.state;
    if (doc.textContent.trim().length > 0) return false;
    let hasVisualBlock = false;
    doc.descendants((node) => {
      const name = node.type.name;
      if (name === 'image' || name === 'kuroVideo' || name === 'horizontalRule' || name === 'table') {
        hasVisualBlock = true;
        return false;
      }
      return true;
    });
    if (hasVisualBlock) return false;
    return editor.isEmpty || getMarkdown().trim().length === 0;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    ac.abort();
    if (uploadErrorTimer) {
      clearTimeout(uploadErrorTimer);
      uploadErrorTimer = null;
    }
    if (repositionRaf) {
      cancelAnimationFrame(repositionRaf);
      repositionRaf = 0;
    }
    slashMenuEl.remove();
    bubbleMenuEl.remove();
    if (editor) {
      editor.destroy();
      editor = null;
    }
    shellEl.remove();
  }

  return {
    getMarkdown,
    setMarkdown,
    insertImage,
    insertVideo,
    triggerImagePick,
    triggerVideoPick,
    focus,
    isEmpty,
    destroy,
    editor,
  };
}
