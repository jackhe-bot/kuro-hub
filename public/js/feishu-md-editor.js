/**
 * Feishu-style WYSIWYG Markdown Rich Input Editor
 * Zero-dependency · Bidirectional Markdown <-> HTML · Real-time Input Rules · Floating Bubble Toolbar
 * Zero Image Support (strictly strips/ignores <img> on paste, drop, render, and serialization)
 */

const ZWS = '\u200B';
const ZWS_RE = /[\u200B\uFEFF]/g;

const TOOLBAR_ITEMS = [
  { cmd: 'bold', label: 'B', title: '加粗 (Ctrl+B)' },
  { cmd: 'italic', label: 'I', title: '斜体 (Ctrl+I)' },
  { cmd: 'strike', label: 'S', title: '划掉 (Ctrl+Shift+X)' },
  { cmd: 'code', label: '</>', title: '行内代码 (Ctrl+E)' },
  { sep: true },
  { cmd: 'heading', label: 'H', title: '小标题' },
  { cmd: 'ul', label: '•', title: '无序列表' },
  { cmd: 'ol', label: '1.', title: '有序列表' },
  { cmd: 'quote', label: '❝', title: '引用' },
];

// ============================================================================
// 1. Markdown -> Safe Editor HTML (Pure String, XSS-Safe, Zero <img>)
// ============================================================================

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdown(rawText) {
  if (!rawText) return '';

  // 1. Extract inline code spans first so inner markdown is never parsed
  const codeSpans = [];
  let text = rawText.replace(/`([^`\n]+)`/g, (_match, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${escapeHtml(code)}</code>`);
    return `\uE000FMDCODE${idx}\uE001`;
  });

  // 2. Escape all HTML (XSS-safe, never emits <img> or <script>)
  text = escapeHtml(text);

  // 3. Bold: **text**
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');

  // 4. Strikethrough: ~~text~~
  text = text.replace(/~~([^~\n]+?)~~/g, '<s>$1</s>');

  // 5. Italic: *text* (never matches ** or empty)
  text = text.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');

  // 6. Restore inline code placeholders
  text = text.replace(/\uE000FMDCODE(\d+)\uE001/g, (_m, idx) => codeSpans[Number(idx)] || '');

  return text;
}

/**
 * Convert standard Markdown to safe editor HTML.
 * Never emits <img> tags.
 * @param {string} md
 * @returns {string}
 */
export function markdownToEditorHtml(md) {
  if (md == null) return '';
  const normalized = String(md).replace(/\r\n?/g, '\n').replace(ZWS_RE, '');
  if (!normalized.trim()) return '';

  const lines = normalized.split('\n');
  const htmlParts = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block: ```
    if (/^```/.test(line.trim())) {
      const codeLines = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && /^```/.test(lines[i].trim())) {
        i++;
      }
      htmlParts.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Blank line: preserve explicit empty line between paragraphs if consecutive
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Heading: # .. ###### -> <h3>
    const headingMatch = line.match(/^#{1,6}\s+(.*)$/);
    if (headingMatch) {
      const content = renderInlineMarkdown(headingMatch[1].trim());
      htmlParts.push(`<h3>${content || '<br>'}</h3>`);
      i++;
      continue;
    }

    // Blockquote: > ...
    if (/^>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(renderInlineMarkdown(lines[i].replace(/^>\s?/, '')));
        i++;
      }
      htmlParts.push(`<blockquote>${quoteLines.join('<br>') || '<br>'}</blockquote>`);
      continue;
    }

    // Unordered list: - item or * item
    if (/^[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        const content = renderInlineMarkdown(lines[i].replace(/^[-*+]\s+/, ''));
        items.push(`<li>${content || '<br>'}</li>`);
        i++;
      }
      htmlParts.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list: 1. item
    if (/^\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        const content = renderInlineMarkdown(lines[i].replace(/^\d+\.\s+/, ''));
        items.push(`<li>${content || '<br>'}</li>`);
        i++;
      }
      htmlParts.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Normal paragraph line
    htmlParts.push(`<p>${renderInlineMarkdown(line)}</p>`);
    i++;
  }

  return htmlParts.join('');
}

// ============================================================================
// 2. Editor DOM -> Clean Standard Markdown
// ============================================================================

function cleanText(str) {
  return String(str || '')
    .replace(ZWS_RE, '')
    .replace(/\u00A0/g, ' ');
}

function wrapDelimiter(inner, delim) {
  if (!inner || !inner.trim()) return inner;
  const lead = inner.match(/^\s*/)[0];
  const trail = inner.match(/\s*$/)[0];
  const core = inner.slice(lead.length, inner.length - trail.length);
  if (!core) return inner;
  return `${lead}${delim}${core}${delim}${trail}`;
}

function serializeInline(node) {
  if (!node) return '';

  // Text node
  if (node.nodeType === 3) {
    return cleanText(node.nodeValue);
  }

  // Element node
  if (node.nodeType !== 1) return '';

  const tag = (node.tagName || '').toUpperCase();

  // Strictly ignore images & non-content tags
  if (tag === 'IMG' || tag === 'PICTURE' || tag === 'SVG' || tag === 'VIDEO' || tag === 'AUDIO' || tag === 'SCRIPT' || tag === 'STYLE') {
    return '';
  }

  if (tag === 'BR') {
    return '\n';
  }

  if (tag === 'CODE') {
    const raw = cleanText(node.textContent);
    if (!raw) return '';
    return `\`${raw.replace(/`/g, '')}\``;
  }

  let inner = '';
  for (let i = 0; i < node.childNodes.length; i++) {
    inner += serializeInline(node.childNodes[i]);
  }

  if (tag === 'STRONG' || tag === 'B') {
    return wrapDelimiter(inner, '**');
  }

  if (tag === 'EM' || tag === 'I') {
    return wrapDelimiter(inner, '*');
  }

  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') {
    return wrapDelimiter(inner, '~~');
  }

  // Handle browser-generated styled spans (e.g., execCommand or paste)
  if (tag === 'SPAN' && node.style) {
    let out = inner;
    const fw = node.style.fontWeight;
    if (fw === 'bold' || Number(fw) >= 600) {
      out = wrapDelimiter(out, '**');
    }
    if (node.style.fontStyle === 'italic') {
      out = wrapDelimiter(out, '*');
    }
    const td = node.style.textDecoration || node.style.textDecorationLine || '';
    if (td.includes('line-through')) {
      out = wrapDelimiter(out, '~~');
    }
    return out;
  }

  return inner;
}

const BLOCK_TAGS = new Set([
  'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE',
]);

function hasBlockChild(el) {
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (child.nodeType === 1 && BLOCK_TAGS.has((child.tagName || '').toUpperCase())) {
      return true;
    }
  }
  return false;
}

function serializeBlocks(container) {
  const lines = [];
  let inlineBuf = '';

  const flushInline = () => {
    if (!inlineBuf) return;
    const cleaned = inlineBuf.replace(/\n+$/, '');
    if (cleaned.trim() !== '') {
      lines.push(cleaned);
    }
    inlineBuf = '';
  };

  for (let i = 0; i < container.childNodes.length; i++) {
    const node = container.childNodes[i];

    if (node.nodeType === 3) {
      inlineBuf += cleanText(node.nodeValue);
      continue;
    }

    if (node.nodeType !== 1) continue;

    const tag = (node.tagName || '').toUpperCase();

    if (tag === 'IMG' || tag === 'PICTURE' || tag === 'SVG' || tag === 'SCRIPT' || tag === 'STYLE') {
      continue;
    }

    if (!BLOCK_TAGS.has(tag)) {
      if (tag === 'BR') {
        flushInline();
      } else {
        inlineBuf += serializeInline(node);
      }
      continue;
    }

    flushInline();

    if (tag === 'PRE') {
      const codeEl = node.querySelector ? node.querySelector('code') : null;
      const raw = cleanText((codeEl || node).textContent).replace(/\n$/, '');
      lines.push(`\`\`\`\n${raw}\n\`\`\``);
      continue;
    }

    if (/^H[1-6]$/.test(tag)) {
      const text = serializeInline(node).replace(/\n+/g, ' ').trim();
      if (text) {
        lines.push(`### ${text}`);
      }
      continue;
    }

    if (tag === 'BLOCKQUOTE') {
      const innerLines = hasBlockChild(node)
        ? serializeBlocks(node)
        : serializeInline(node).replace(/\n$/, '').split('\n');
      const filtered = innerLines.map((l) => l.replace(/\s+$/, ''));
      while (filtered.length > 0 && filtered[filtered.length - 1] === '') {
        filtered.pop();
      }
      if (filtered.length > 0) {
        lines.push(filtered.map((l) => (l ? `> ${l}` : '>')).join('\n'));
      }
      continue;
    }

    if (tag === 'UL' || tag === 'OL') {
      const listLines = [];
      let idx = 1;
      for (let j = 0; j < node.childNodes.length; j++) {
        const li = node.childNodes[j];
        if (li.nodeType !== 1 || (li.tagName || '').toUpperCase() !== 'LI') continue;
        const text = serializeInline(li).replace(/\n+$/, '').trim();
        const prefix = tag === 'OL' ? `${idx}. ` : '- ';
        if (text) {
          listLines.push(`${prefix}${text}`);
        } else {
          listLines.push(prefix.trimEnd());
        }
        idx++;
      }
      if (listLines.length > 0) {
        lines.push(listLines.join('\n'));
      }
      continue;
    }

    if (tag === 'P' || tag === 'DIV') {
      if (hasBlockChild(node)) {
        lines.push(...serializeBlocks(node));
      } else {
        const text = serializeInline(node).replace(/\n$/, '');
        if (text.trim() === '') {
          lines.push('');
        } else {
          lines.push(text);
        }
      }
      continue;
    }

    if (tag === 'LI') {
      const text = serializeInline(node).replace(/\n+$/, '').trim();
      if (text) lines.push(`- ${text}`);
    }
  }

  flushInline();
  return lines;
}

/**
 * Serialize editor DOM back into clean standard Markdown.
 * Strips zero-width spaces and ignores <img> elements.
 * @param {HTMLElement} rootEl
 * @returns {string}
 */
export function editorDomToMarkdown(rootEl) {
  if (!rootEl) return '';
  const blocks = serializeBlocks(rootEl);

  // Trim leading and trailing empty lines
  while (blocks.length > 0 && blocks[0] === '') blocks.shift();
  while (blocks.length > 0 && blocks[blocks.length - 1] === '') blocks.pop();

  const md = blocks
    .join('\n')
    .replace(ZWS_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();

  return md.trim() === '' ? '' : md;
}

// ============================================================================
// 3. DOM Selection & Editing Helpers
// ============================================================================

function getSelectionRangeIn(editorEl) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!editorEl.contains(range.startContainer) || !editorEl.contains(range.endContainer)) {
    return null;
  }
  return { sel, range };
}

function findClosestAncestor(node, editorEl, predicate) {
  let cur = node && node.nodeType === 3 ? node.parentNode : node;
  while (cur && cur !== editorEl && cur !== document.body) {
    if (cur.nodeType === 1 && predicate(cur)) return cur;
    cur = cur.parentNode;
  }
  return null;
}

function getDirectBlockChild(node, editorEl) {
  let cur = node;
  while (cur && cur.parentNode && cur.parentNode !== editorEl) {
    cur = cur.parentNode;
  }
  return cur && cur.parentNode === editorEl ? cur : null;
}

function placeCaret(node, offset) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function placeCaretAtStart(el) {
  if (!el) return;
  if (el.firstChild && el.firstChild.nodeType === 3) {
    placeCaret(el.firstChild, 0);
  } else {
    placeCaret(el, 0);
  }
}

function selectNodeContents(el) {
  const sel = window.getSelection();
  if (!sel || !el) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

function isBlockEmpty(el) {
  if (!el) return true;
  const text = cleanText(el.textContent).trim();
  return text === '';
}

function isCaretAtStartOfBlock(range, blockEl) {
  if (!range || !range.collapsed || !blockEl) return false;
  const testRange = document.createRange();
  testRange.selectNodeContents(blockEl);
  testRange.setEnd(range.startContainer, range.startOffset);
  const textBefore = cleanText(testRange.toString());
  return textBefore.length === 0;
}

function convertBlockTag(blockEl, newTagName) {
  const next = document.createElement(newTagName);
  while (blockEl.firstChild) {
    next.appendChild(blockEl.firstChild);
  }
  if (!next.firstChild) {
    next.appendChild(document.createElement('br'));
  }
  blockEl.parentNode.replaceChild(next, blockEl);
  return next;
}

function buildToolbarButtons(container, onCommand) {
  const btnMap = new Map();
  for (const item of TOOLBAR_ITEMS) {
    if (item.sep) {
      const sep = document.createElement('span');
      sep.className = 'fmd-tool-sep';
      sep.setAttribute('aria-hidden', 'true');
      container.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fmd-tool-btn';
    btn.dataset.cmd = item.cmd;
    btn.title = item.title;
    btn.setAttribute('aria-label', item.title);
    btn.textContent = item.label;

    // Prevent losing text selection when clicking toolbar/bubble buttons
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onCommand(item.cmd);
    });

    container.appendChild(btn);
    btnMap.set(item.cmd, btn);
  }
  return btnMap;
}

// ============================================================================
// 4. Real-time WYSIWYG Input Rules (Block + Inline)
// ============================================================================

function tryBlockInputRule(editorEl) {
  const ctx = getSelectionRangeIn(editorEl);
  if (!ctx || !ctx.range.collapsed) return false;
  const { range } = ctx;

  // Must be in a text node, not inside code/pre
  if (range.startContainer.nodeType !== 3) return false;
  if (findClosestAncestor(range.startContainer, editorEl, (el) => el.tagName === 'CODE' || el.tagName === 'PRE')) {
    return false;
  }

  // Already inside list, heading, or blockquote? Skip block prefix triggers
  if (findClosestAncestor(range.startContainer, editorEl, (el) => {
    const t = el.tagName;
    return t === 'LI' || t === 'BLOCKQUOTE' || /^H[1-6]$/.test(t);
  })) {
    return false;
  }

  const directChild = getDirectBlockChild(range.startContainer, editorEl);
  if (!directChild) return false;

  // Measure text from start of block to caret
  const preRange = document.createRange();
  if (directChild.nodeType === 3) {
    preRange.setStart(directChild, 0);
  } else {
    preRange.setStart(directChild, 0);
  }
  preRange.setEnd(range.startContainer, range.startOffset);
  const rawBefore = cleanText(preRange.toString());

  let matchType = null;
  let olStart = 1;

  const olMatch = rawBefore.match(/^(\d+)\.\s$/);
  if (olMatch) {
    matchType = 'ol';
    olStart = parseInt(olMatch[1], 10) || 1;
  } else if (/^[-*]\s$/.test(rawBefore)) {
    matchType = 'ul';
  } else if (/^#{1,3}\s$/.test(rawBefore)) {
    matchType = 'h3';
  } else if (/^>\s$/.test(rawBefore)) {
    matchType = 'blockquote';
  }

  if (!matchType) return false;

  // Remove matched prefix from the block
  preRange.deleteContents();

  // Gather any remaining nodes in directChild (if user typed prefix before existing text)
  const remainingFrag = document.createDocumentFragment();
  if (directChild.nodeType === 3) {
    if (directChild.nodeValue) {
      remainingFrag.appendChild(document.createTextNode(directChild.nodeValue));
    }
  } else {
    while (directChild.firstChild) {
      remainingFrag.appendChild(directChild.firstChild);
    }
  }

  let targetEl = null;
  let insertEl = null;

  if (matchType === 'ol' || matchType === 'ul') {
    const listEl = document.createElement(matchType);
    if (matchType === 'ol' && olStart > 1) {
      listEl.setAttribute('start', String(olStart));
    }
    const li = document.createElement('li');
    li.appendChild(remainingFrag);
    if (!li.firstChild || (li.childNodes.length === 1 && li.firstChild.nodeType === 3 && li.firstChild.nodeValue === '')) {
      li.innerHTML = '<br>';
    }
    listEl.appendChild(li);
    insertEl = listEl;
    targetEl = li;
  } else if (matchType === 'h3') {
    const h3 = document.createElement('h3');
    h3.appendChild(remainingFrag);
    if (!h3.firstChild || (h3.childNodes.length === 1 && h3.firstChild.nodeType === 3 && h3.firstChild.nodeValue === '')) {
      h3.innerHTML = '<br>';
    }
    insertEl = h3;
    targetEl = h3;
  } else if (matchType === 'blockquote') {
    const bq = document.createElement('blockquote');
    bq.appendChild(remainingFrag);
    if (!bq.firstChild || (bq.childNodes.length === 1 && bq.firstChild.nodeType === 3 && bq.firstChild.nodeValue === '')) {
      bq.innerHTML = '<br>';
    }
    insertEl = bq;
    targetEl = bq;
  }

  directChild.parentNode.replaceChild(insertEl, directChild);
  placeCaretAtStart(targetEl);
  return true;
}

const INLINE_RULES = [
  // Bold: **text** (with optional trailing space)
  { tag: 'strong', re: /\*\*([^*\n]+?)\*\*([\s\u00A0]?)$/ },
  // Strikethrough: ~~text~~
  { tag: 's', re: /~~([^~\n]+?)~~([\s\u00A0]?)$/ },
  // Inline code: `code`
  { tag: 'code', re: /`([^`\n]+?)`([\s\u00A0]?)$/ },
  // Italic: *text* (opening * must NOT be preceded by *, so **text* never misfires)
  { tag: 'em', re: /(^|[^*])\*([^*\n]+?)\*([\s\u00A0]?)$/, hasPrefixGroup: true },
];

function tryInlineInputRule(editorEl) {
  const ctx = getSelectionRangeIn(editorEl);
  if (!ctx || !ctx.range.collapsed) return false;
  const { range } = ctx;

  const textNode = range.startContainer;
  if (textNode.nodeType !== 3) return false;

  // Never trigger inline rules inside <code> or <pre>
  if (findClosestAncestor(textNode, editorEl, (el) => el.tagName === 'CODE' || el.tagName === 'PRE')) {
    return false;
  }

  const offset = range.startOffset;
  const fullText = textNode.nodeValue || '';
  const before = fullText.slice(0, offset);
  const after = fullText.slice(offset);

  for (const rule of INLINE_RULES) {
    const m = before.match(rule.re);
    if (!m) continue;

    let matchStart;
    let content;
    let trailingSpace;

    if (rule.hasPrefixGroup) {
      const leadChar = m[1] || '';
      matchStart = m.index + leadChar.length;
      content = m[2];
      trailingSpace = m[3] || '';
    } else {
      matchStart = m.index;
      content = m[1];
      trailingSpace = m[2] || '';
    }

    if (!content) continue;

    const prefixStr = before.slice(0, matchStart);
    const parent = textNode.parentNode;

    const formattedEl = document.createElement(rule.tag);
    formattedEl.textContent = content;

    // Insert trailing text node with space or zero-width space so cursor exits formatted tag
    const exitChar = trailingSpace ? ' ' : ZWS;
    const afterNode = document.createTextNode(exitChar + after);

    if (prefixStr) {
      textNode.nodeValue = prefixStr;
      parent.insertBefore(formattedEl, textNode.nextSibling);
      parent.insertBefore(afterNode, formattedEl.nextSibling);
    } else {
      parent.insertBefore(formattedEl, textNode);
      parent.insertBefore(afterNode, textNode);
      parent.removeChild(textNode);
    }

    placeCaret(afterNode, 1);
    return true;
  }

  return false;
}

// ============================================================================
// 5. Main Mount Function: mountFeishuMdEditor(textareaEl, options)
// ============================================================================

/**
 * Mount a Feishu-style WYSIWYG Markdown editor transparently bound to a <textarea>.
 * @param {HTMLTextAreaElement} textareaEl
 * @param {Object} [options]
 */
export function mountFeishuMdEditor(textareaEl, options = {}) {
  if (!textareaEl || textareaEl.nodeType !== 1) return null;

  // Idempotent guard
  if (textareaEl._feishuEditor) {
    const existing = textareaEl._feishuEditor;
    const currentVal = existing._getNativeValue();
    if (currentVal !== existing.getMarkdown()) {
      existing.setMarkdown(currentVal, { silent: true });
    }
    return existing;
  }

  const {
    placeholder = textareaEl.getAttribute('placeholder') || '',
    minHeight = '',
    maxHeight = '',
    showToolbar = false,
    enterToSend = false,
    onEnterSend = null,
    onChange = null,
    variant = 'default',
  } = options;

  // Capture native value property descriptor for transparent syncing
  const protoDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  const getNativeValue = () => (protoDesc && protoDesc.get ? protoDesc.get.call(textareaEl) : textareaEl.value);
  const setNativeValue = (val) => {
    if (protoDesc && protoDesc.set) {
      protoDesc.set.call(textareaEl, val);
    }
  };

  let syncing = false;
  let isComposing = false;
  let destroyed = false;

  // Build wrapper DOM
  const wrapEl = document.createElement('div');
  wrapEl.className = `fmd-wrap is-${variant}`;

  let toolbarEl = null;
  let topBtnMap = new Map();

  if (showToolbar) {
    toolbarEl = document.createElement('div');
    toolbarEl.className = 'fmd-toolbar';
    toolbarEl.setAttribute('role', 'toolbar');
    toolbarEl.setAttribute('aria-label', '文本格式工具栏');
    topBtnMap = buildToolbarButtons(toolbarEl, (cmd) => applyFormat(cmd));
    wrapEl.appendChild(toolbarEl);
  }

  const editorEl = document.createElement('div');
  editorEl.className = 'fmd-editor';
  editorEl.setAttribute('contenteditable', 'true');
  editorEl.setAttribute('role', 'textbox');
  editorEl.setAttribute('aria-multiline', 'true');
  if (placeholder) {
    editorEl.setAttribute('data-placeholder', placeholder);
  }
  if (minHeight) editorEl.style.minHeight = minHeight;
  if (maxHeight) editorEl.style.maxHeight = maxHeight;
  wrapEl.appendChild(editorEl);

  // Build floating selection bubble toolbar appended to document.body (never clips in modals)
  const bubbleEl = document.createElement('div');
  bubbleEl.className = 'fmd-bubble';
  bubbleEl.setAttribute('role', 'toolbar');
  bubbleEl.setAttribute('aria-label', '划词格式工具栏');
  const bubbleBtnMap = buildToolbarButtons(bubbleEl, (cmd) => applyFormat(cmd));
  document.body.appendChild(bubbleEl);

  // Hide original textarea & insert editor wrapper after it
  textareaEl.classList.add('fmd-source-hidden');
  textareaEl.insertAdjacentElement('afterend', wrapEl);

  // ── Empty state & sync helpers ──────────────────────────────────────────

  function updateEmptyClass(md) {
    const empty = !md || md.trim() === '';
    editorEl.classList.toggle('is-empty', empty);
  }

  function stripAnyImages() {
    const imgs = editorEl.querySelectorAll('img, picture, video, audio');
    if (imgs.length > 0) {
      imgs.forEach((el) => el.remove());
    }
  }

  function syncToTextarea({ silent = false } = {}) {
    if (destroyed) return '';
    stripAnyImages();
    const md = editorDomToMarkdown(editorEl);
    updateEmptyClass(md);

    const prev = getNativeValue();
    if (prev !== md) {
      syncing = true;
      setNativeValue(md);
      syncing = false;
      if (!silent) {
        textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
        if (typeof onChange === 'function') {
          onChange(md);
        }
      }
    }
    return md;
  }

  function setMarkdown(md, { silent = false } = {}) {
    const str = md == null ? '' : String(md);
    const html = markdownToEditorHtml(str);
    editorEl.innerHTML = html;
    updateEmptyClass(str);
    hideBubble();

    if (!silent) {
      syncing = true;
      setNativeValue(str);
      syncing = false;
      textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof onChange === 'function') {
        onChange(str);
      }
    }
  }

  // Intercept programmatic textareaEl.value = '...' (e.g., clearing chat input after send)
  Object.defineProperty(textareaEl, 'value', {
    configurable: true,
    enumerable: true,
    get() {
      return getNativeValue();
    },
    set(val) {
      const next = val == null ? '' : String(val);
      setNativeValue(next);
      if (!syncing && !destroyed) {
        syncing = true;
        editorEl.innerHTML = markdownToEditorHtml(next);
        updateEmptyClass(next);
        hideBubble();
        syncing = false;
      }
    },
  });

  // Initialize editor from initial textarea value
  const initialMd = getNativeValue();
  editorEl.innerHTML = markdownToEditorHtml(initialMd);
  updateEmptyClass(initialMd);

  // ── Active format detection & button states ─────────────────────────────

  function getActiveFormats() {
    const states = {
      bold: false,
      italic: false,
      strike: false,
      code: false,
      heading: false,
      ul: false,
      ol: false,
      quote: false,
    };

    const ctx = getSelectionRangeIn(editorEl);
    if (!ctx) return states;

    const anchor = ctx.range.commonAncestorContainer;

    try {
      states.bold = document.queryCommandState('bold') || !!findClosestAncestor(anchor, editorEl, (el) => el.tagName === 'STRONG' || el.tagName === 'B');
      states.italic = document.queryCommandState('italic') || !!findClosestAncestor(anchor, editorEl, (el) => el.tagName === 'EM' || el.tagName === 'I');
      states.strike = document.queryCommandState('strikeThrough') || !!findClosestAncestor(anchor, editorEl, (el) => el.tagName === 'S' || el.tagName === 'STRIKE' || el.tagName === 'DEL');
      states.ul = document.queryCommandState('insertUnorderedList') || !!findClosestAncestor(anchor, editorEl, (el) => el.tagName === 'UL');
      states.ol = document.queryCommandState('insertOrderedList') || !!findClosestAncestor(anchor, editorEl, (el) => el.tagName === 'OL');
    } catch (_) {
      // Ignore queryCommandState exceptions in detached/edge states
    }

    states.code = !!findClosestAncestor(anchor, editorEl, (el) => el.tagName === 'CODE' && el.parentElement?.tagName !== 'PRE');
    states.heading = !!findClosestAncestor(anchor, editorEl, (el) => /^H[1-6]$/.test(el.tagName));
    states.quote = !!findClosestAncestor(anchor, editorEl, (el) => el.tagName === 'BLOCKQUOTE');

    return states;
  }

  function updateToolbarStates() {
    const active = getActiveFormats();
    for (const [cmd, btn] of topBtnMap) {
      btn.classList.toggle('is-active', !!active[cmd]);
    }
    for (const [cmd, btn] of bubbleBtnMap) {
      btn.classList.toggle('is-active', !!active[cmd]);
    }
  }

  // ── Floating Bubble Positioning ─────────────────────────────────────────

  function hideBubble() {
    bubbleEl.classList.remove('is-visible', 'is-below');
  }

  function positionBubble() {
    if (destroyed || !editorEl.isConnected) {
      hideBubble();
      return;
    }

    const ctx = getSelectionRangeIn(editorEl);
    if (!ctx || ctx.range.collapsed || !ctx.sel.toString().trim()) {
      hideBubble();
      return;
    }

    const rect = ctx.range.getBoundingClientRect();
    const fallbackRect = (!rect || (rect.width === 0 && rect.height === 0))
      ? ctx.range.getClientRects()[0]
      : rect;

    if (!fallbackRect || (fallbackRect.width === 0 && fallbackRect.height === 0)) {
      hideBubble();
      return;
    }

    updateToolbarStates();

    // Measure bubble dimensions
    bubbleEl.style.left = '0px';
    bubbleEl.style.top = '0px';
    const bw = bubbleEl.offsetWidth || 260;
    const bh = bubbleEl.offsetHeight || 38;
    const vw = window.innerWidth;
    const margin = 8;

    const selCenterX = fallbackRect.left + fallbackRect.width / 2;
    let left = selCenterX - bw / 2;
    left = Math.max(margin, Math.min(vw - bw - margin, left));

    let top = fallbackRect.top - bh - 10;
    let isBelow = false;
    if (top < margin) {
      top = fallbackRect.bottom + 10;
      isBelow = true;
    }

    // Clamp arrow inside bubble width
    const arrowLeft = Math.max(14, Math.min(bw - 14, selCenterX - left));
    bubbleEl.style.left = `${Math.round(left)}px`;
    bubbleEl.style.top = `${Math.round(top)}px`;
    bubbleEl.style.setProperty('--fmd-arrow-left', `${Math.round(arrowLeft)}px`);
    bubbleEl.classList.toggle('is-below', isBelow);
    bubbleEl.classList.add('is-visible');
  }

  // ── Formatting Commands ─────────────────────────────────────────────────

  function ensureSelectionInEditor() {
    let ctx = getSelectionRangeIn(editorEl);
    if (!ctx) {
      editorEl.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editorEl);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      ctx = getSelectionRangeIn(editorEl);
    }
    return ctx;
  }

  function toggleInlineCode() {
    const ctx = ensureSelectionInEditor();
    if (!ctx) return;
    const { range } = ctx;

    const existingCode = findClosestAncestor(
      range.commonAncestorContainer,
      editorEl,
      (el) => el.tagName === 'CODE' && el.parentElement?.tagName !== 'PRE',
    );

    if (existingCode) {
      // Unwrap <code>
      const parent = existingCode.parentNode;
      const firstMoved = existingCode.firstChild;
      const lastMoved = existingCode.lastChild;
      while (existingCode.firstChild) {
        parent.insertBefore(existingCode.firstChild, existingCode);
      }
      parent.removeChild(existingCode);
      if (firstMoved && lastMoved) {
        const nextRange = document.createRange();
        nextRange.setStartBefore(firstMoved);
        nextRange.setEndAfter(lastMoved);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
      return;
    }

    if (range.collapsed) {
      const codeEl = document.createElement('code');
      const txt = document.createTextNode(ZWS);
      codeEl.appendChild(txt);
      range.insertNode(codeEl);
      placeCaret(txt, 1);
      return;
    }

    const selectedText = cleanText(range.toString());
    if (!selectedText) return;

    range.deleteContents();
    const codeEl = document.createElement('code');
    codeEl.textContent = selectedText;
    range.insertNode(codeEl);

    // Ensure there's an exit text node after <code> so user isn't trapped inside
    if (!codeEl.nextSibling || codeEl.nextSibling.nodeType !== 3) {
      codeEl.parentNode.insertBefore(document.createTextNode(ZWS), codeEl.nextSibling);
    }

    selectNodeContents(codeEl);
  }

  function ensureDirectBlock(ctx) {
    const { range } = ctx;
    let direct = getDirectBlockChild(range.startContainer, editorEl);

    if (!direct) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      editorEl.appendChild(p);
      placeCaretAtStart(p);
      return p;
    }

    if (direct.nodeType === 3 || !BLOCK_TAGS.has((direct.tagName || '').toUpperCase())) {
      const p = document.createElement('p');
      direct.parentNode.insertBefore(p, direct);
      p.appendChild(direct);
      return p;
    }

    return direct;
  }

  function toggleBlockTag(targetTag) {
    const ctx = ensureSelectionInEditor();
    if (!ctx) return;

    const existing = findClosestAncestor(
      ctx.range.commonAncestorContainer,
      editorEl,
      (el) => (targetTag === 'h3' ? /^H[1-6]$/.test(el.tagName) : el.tagName === targetTag.toUpperCase()),
    );

    if (existing) {
      const p = convertBlockTag(existing, 'p');
      selectNodeContents(p);
      return;
    }

    // If inside a list item, unwrap out of list first
    const li = findClosestAncestor(ctx.range.commonAncestorContainer, editorEl, (el) => el.tagName === 'LI');
    if (li) {
      document.execCommand(li.parentElement?.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList', false);
    }

    const freshCtx = getSelectionRangeIn(editorEl);
    if (!freshCtx) return;
    const direct = ensureDirectBlock(freshCtx);
    const converted = convertBlockTag(direct, targetTag);
    selectNodeContents(converted);
  }

  function applyFormat(cmd) {
    if (destroyed) return;
    editorEl.focus();

    switch (cmd) {
      case 'bold':
        document.execCommand('bold', false);
        break;
      case 'italic':
        document.execCommand('italic', false);
        break;
      case 'strike':
        document.execCommand('strikeThrough', false);
        break;
      case 'code':
        toggleInlineCode();
        break;
      case 'heading':
        toggleBlockTag('h3');
        break;
      case 'ul':
        document.execCommand('insertUnorderedList', false);
        break;
      case 'ol':
        document.execCommand('insertOrderedList', false);
        break;
      case 'quote':
        toggleBlockTag('blockquote');
        break;
      default:
        break;
    }

    syncToTextarea();
    updateToolbarStates();
    requestAnimationFrame(() => positionBubble());
  }

  // ── Enter / Backspace / Keyboard Shortcuts ──────────────────────────────

  function exitEmptyListItem(li) {
    const listEl = li.parentElement;
    if (!listEl || (listEl.tagName !== 'UL' && listEl.tagName !== 'OL')) return;

    const p = document.createElement('p');
    p.innerHTML = '<br>';

    const items = Array.from(listEl.children).filter((c) => c.tagName === 'LI');
    const idx = items.indexOf(li);

    if (items.length <= 1) {
      listEl.parentNode.replaceChild(p, listEl);
    } else if (idx === items.length - 1) {
      li.remove();
      listEl.insertAdjacentElement('afterend', p);
    } else if (idx === 0) {
      li.remove();
      listEl.insertAdjacentElement('beforebegin', p);
    } else {
      // Split list into two around the new <p>
      const secondList = document.createElement(listEl.tagName.toLowerCase());
      for (let k = idx + 1; k < items.length; k++) {
        secondList.appendChild(items[k]);
      }
      li.remove();
      listEl.insertAdjacentElement('afterend', p);
      p.insertAdjacentElement('afterend', secondList);
    }

    placeCaretAtStart(p);
  }

  function triggerSend(origEvent) {
    const md = syncToTextarea();
    hideBubble();
    if (typeof onEnterSend === 'function') {
      onEnterSend(md, origEvent);
      return;
    }
    const synthetic = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    });
    textareaEl.dispatchEvent(synthetic);
  }

  function handleKeyDown(e) {
    if (e.isComposing || isComposing) return;

    const mod = e.ctrlKey || e.metaKey;

    // Formatting shortcuts
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'b' && !e.shiftKey) {
        e.preventDefault();
        applyFormat('bold');
        return;
      }
      if (k === 'i' && !e.shiftKey) {
        e.preventDefault();
        applyFormat('italic');
        return;
      }
      if (k === 'e' && !e.shiftKey) {
        e.preventDefault();
        applyFormat('code');
        return;
      }
      if (k === 'x' && e.shiftKey) {
        e.preventDefault();
        applyFormat('strike');
        return;
      }
      if (e.key === 'Enter' && enterToSend) {
        e.preventDefault();
        triggerSend(e);
        return;
      }
    }

    const ctx = getSelectionRangeIn(editorEl);

    // Enter handling
    if (e.key === 'Enter') {
      if (ctx) {
        const li = findClosestAncestor(ctx.range.startContainer, editorEl, (el) => el.tagName === 'LI');
        if (li) {
          if (isBlockEmpty(li)) {
            e.preventDefault();
            exitEmptyListItem(li);
            syncToTextarea();
            updateToolbarStates();
            return;
          }
          // Non-empty <li>: let browser create next <li> naturally (even in chat mode, matching Feishu)
          return;
        }

        const bq = findClosestAncestor(ctx.range.startContainer, editorEl, (el) => el.tagName === 'BLOCKQUOTE');
        if (bq && isBlockEmpty(bq)) {
          e.preventDefault();
          const p = convertBlockTag(bq, 'p');
          placeCaretAtStart(p);
          syncToTextarea();
          updateToolbarStates();
          return;
        }
      }

      // Chat composer mode: plain Enter sends message; Shift+Enter inserts newline
      if (enterToSend && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        triggerSend(e);
        return;
      }
    }

    // Backspace at start of H3 / Blockquote / first LI -> cleanly unwrap to <p>
    if (e.key === 'Backspace' && ctx && ctx.range.collapsed) {
      const { range } = ctx;

      const heading = findClosestAncestor(range.startContainer, editorEl, (el) => /^H[1-6]$/.test(el.tagName));
      if (heading && isCaretAtStartOfBlock(range, heading)) {
        e.preventDefault();
        const p = convertBlockTag(heading, 'p');
        placeCaretAtStart(p);
        syncToTextarea();
        updateToolbarStates();
        return;
      }

      const bq = findClosestAncestor(range.startContainer, editorEl, (el) => el.tagName === 'BLOCKQUOTE');
      if (bq && isCaretAtStartOfBlock(range, bq)) {
        e.preventDefault();
        const p = convertBlockTag(bq, 'p');
        placeCaretAtStart(p);
        syncToTextarea();
        updateToolbarStates();
        return;
      }

      const li = findClosestAncestor(range.startContainer, editorEl, (el) => el.tagName === 'LI');
      if (li && isCaretAtStartOfBlock(range, li)) {
        const listEl = li.parentElement;
        if (listEl && listEl.firstElementChild === li) {
          e.preventDefault();
          const p = document.createElement('p');
          while (li.firstChild) p.appendChild(li.firstChild);
          if (!p.firstChild) p.innerHTML = '<br>';
          const remainingCount = listEl.querySelectorAll(':scope > li').length;
          if (remainingCount <= 1) {
            listEl.parentNode.replaceChild(p, listEl);
          } else {
            li.remove();
            listEl.insertAdjacentElement('beforebegin', p);
          }
          placeCaretAtStart(p);
          syncToTextarea();
          updateToolbarStates();
          return;
        }
      }
    }
  }

  // ── Input, Paste, Drop (Zero Image Support) ─────────────────────────────

  function handleInput() {
    if (isComposing || destroyed) return;
    stripAnyImages();

    // Run real-time WYSIWYG input rules (block rules first, then inline rules)
    if (!tryBlockInputRule(editorEl)) {
      tryInlineInputRule(editorEl);
    }

    syncToTextarea();
    updateToolbarStates();
  }

  function handlePaste(e) {
    e.preventDefault();
    const dt = e.clipboardData;
    if (!dt) return;

    const html = dt.getData('text/html');
    const plain = dt.getData('text/plain');

    // If clipboard contains only images/files and no text, ignore completely
    if (!html && !plain) return;

    // Check if HTML has meaningful rich formatting (and sanitize away all images/styles/scripts)
    if (html && /<(strong|b|em|i|s|del|strike|code|pre|h[1-6]|ul|ol|li|blockquote)\b/i.test(html)) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      doc.body.querySelectorAll('img, picture, svg, video, audio, iframe, script, style').forEach((n) => n.remove());
      const cleanedMd = editorDomToMarkdown(doc.body);
      if (cleanedMd) {
        const safeHtml = markdownToEditorHtml(cleanedMd);
        document.execCommand('insertHTML', false, safeHtml);
        stripAnyImages();
        syncToTextarea();
        updateToolbarStates();
        return;
      }
    }

    if (plain) {
      document.execCommand('insertText', false, plain);
      stripAnyImages();
      syncToTextarea();
      updateToolbarStates();
    }
  }

  function handleDrop(e) {
    const dt = e.dataTransfer;
    if (!dt) return;

    // Block all file/image drops
    if (dt.files && dt.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    const html = dt.getData('text/html');
    if (html && /<img\b/i.test(html)) {
      e.preventDefault();
      const plain = dt.getData('text/plain');
      if (plain) {
        document.execCommand('insertText', false, plain);
        syncToTextarea();
      }
    }
  }

  // ── Event Wiring & Cleanup ──────────────────────────────────────────────

  const onCompositionStart = () => { isComposing = true; };
  const onCompositionEnd = () => {
    isComposing = false;
    handleInput();
  };
  const onMouseUp = () => {
    requestAnimationFrame(() => {
      updateToolbarStates();
      positionBubble();
    });
  };
  let isPointerSelecting = false;
  let bubbleTimer = 0;

  const scheduleBubbleShow = (delayMs = 0) => {
    clearTimeout(bubbleTimer);
    if (destroyed || isPointerSelecting) return;
    const run = () => {
      if (destroyed || isPointerSelecting) return;
      const ctx = getSelectionRangeIn(editorEl);
      if (!ctx || ctx.range.collapsed || !ctx.sel.toString().trim()) {
        hideBubble();
        return;
      }
      updateToolbarStates();
      positionBubble();
    };
    if (delayMs > 0) {
      bubbleTimer = window.setTimeout(run, delayMs);
    } else {
      requestAnimationFrame(run);
    }
  };

  const onMouseDown = () => {
    isPointerSelecting = true;
    clearTimeout(bubbleTimer);
    hideBubble();
  };
  const onDocumentMouseUp = () => {
    if (!isPointerSelecting) return;
    isPointerSelecting = false;
    scheduleBubbleShow(0);
  };
  const onKeyUp = (e) => {
    if (isPointerSelecting) return;
    const ctx = getSelectionRangeIn(editorEl);
    if (!ctx || ctx.range.collapsed || !ctx.sel.toString().trim()) {
      clearTimeout(bubbleTimer);
      hideBubble();
      return;
    }
    if (e.shiftKey || ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'a')) {
      scheduleBubbleShow(140);
    }
  };
  const onFocus = () => {
    updateToolbarStates();
  };
  const onBlur = () => {
    isPointerSelecting = false;
    clearTimeout(bubbleTimer);
    // Small delay so bubble button clicks complete cleanly
    setTimeout(() => {
      if (!editorEl.contains(document.activeElement)) {
        hideBubble();
      }
    }, 120);
  };
  const onSelectionChange = () => {
    if (destroyed || isPointerSelecting) return;
    const ctx = getSelectionRangeIn(editorEl);
    if (!ctx || ctx.range.collapsed || !ctx.sel.toString().trim()) {
      clearTimeout(bubbleTimer);
      hideBubble();
    }
  };
  const onViewportChange = () => {
    if (bubbleEl.classList.contains('is-visible')) {
      positionBubble();
    }
  };

  editorEl.addEventListener('compositionstart', onCompositionStart);
  editorEl.addEventListener('compositionend', onCompositionEnd);
  editorEl.addEventListener('keydown', handleKeyDown);
  editorEl.addEventListener('input', handleInput);
  editorEl.addEventListener('paste', handlePaste);
  editorEl.addEventListener('drop', handleDrop);
  editorEl.addEventListener('mousedown', onMouseDown);
  editorEl.addEventListener('keyup', onKeyUp);
  editorEl.addEventListener('focus', onFocus);
  editorEl.addEventListener('blur', onBlur);

  document.addEventListener('mouseup', onDocumentMouseUp);
  document.addEventListener('selectionchange', onSelectionChange);
  window.addEventListener('scroll', onViewportChange, true);
  window.addEventListener('resize', onViewportChange);

  // Auto-cleanup bubble & global listeners when editor is removed from DOM
  let detachObserver = null;
  if (typeof MutationObserver !== 'undefined' && document.body) {
    detachObserver = new MutationObserver(() => {
      if (!wrapEl.isConnected) {
        api.destroy();
      }
    });
    detachObserver.observe(document.body, { childList: true, subtree: true });
  }

  const api = {
    wrapEl,
    editorEl,
    toolbarEl,
    bubbleEl,
    _getNativeValue: getNativeValue,
    getMarkdown() {
      return editorDomToMarkdown(editorEl);
    },
    setMarkdown(md, opts) {
      setMarkdown(md, opts);
    },
    focus() {
      editorEl.focus();
    },
    clear() {
      setMarkdown('', { silent: false });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;

      if (detachObserver) {
        detachObserver.disconnect();
        detachObserver = null;
      }

      clearTimeout(bubbleTimer);
      document.removeEventListener('mouseup', onDocumentMouseUp);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);

      if (bubbleEl.parentNode) {
        bubbleEl.parentNode.removeChild(bubbleEl);
      }

      // Restore native textarea value property
      const finalMd = getNativeValue();
      delete textareaEl.value;
      setNativeValue(finalMd);
      textareaEl.classList.remove('fmd-source-hidden');

      if (wrapEl.parentNode) {
        wrapEl.parentNode.removeChild(wrapEl);
      }

      delete textareaEl._feishuEditor;
    },
  };

  textareaEl._feishuEditor = api;
  return api;
}

// ============================================================================
// 6. Global Auto-Enhancer: initGlobalFeishuMdAutoEnhance()
// ============================================================================

let globalAutoEnhanceAttached = false;

function shouldSkipTextarea(el) {
  if (!el || el.tagName !== 'TEXTAREA') return true;
  if (el._feishuEditor) return true;
  if (el.classList.contains('mono')) return true;
  if (el.getAttribute('spellcheck') === 'false') return true;
  if (el.hasAttribute('data-no-feishu-md')) return true;
  if (el.classList.contains('fmd-source-hidden')) return true;
  if (el.disabled || el.readOnly) return true;
  if (el.id === 'acMcpModalArgs' || el.id === 'acVaultFieldValue') return true;
  if (el.closest('.fmd-wrap, .ProseMirror, .kre-root, .kuro-rich-editor')) return true;
  return false;
}

function autoMountTextarea(el) {
  if (shouldSkipTextarea(el)) return;

  const placeholderText = String(el.getAttribute('placeholder') || '');
  const isChatComposer =
    el.classList.contains('ac-composer-input') ||
    el.id === 'acComposerInput' ||
    /Enter\s*发送/i.test(placeholderText) ||
    !!el.closest('.ac-composer, .ac-rs-sub-composer, .ac-btw-composer, .ac-btw-foot, [class*="btw"]');

  if (isChatComposer) {
    const isEmbeddedBox = !!el.closest('.ac-composer');
    mountFeishuMdEditor(el, {
      showToolbar: false,
      enterToSend: true,
      variant: isEmbeddedBox ? 'chat' : 'compact',
      minHeight: '84px',
      maxHeight: '240px',
    });
    return;
  }

  const rowsAttr = parseInt(el.getAttribute('rows'), 10);
  const rows = Number.isFinite(rowsAttr) && rowsAttr > 0 ? rowsAttr : (el.rows || 2);

  if (rows >= 4) {
    mountFeishuMdEditor(el, {
      showToolbar: false,
      variant: 'default',
      minHeight: '160px',
      maxHeight: '48vh',
    });
  } else {
    mountFeishuMdEditor(el, {
      showToolbar: false,
      variant: 'compact',
      minHeight: '96px',
      maxHeight: '240px',
    });
  }
}

function scanAndEnhance(root) {
  if (!root || root.nodeType !== 1) return;
  if (root.tagName === 'TEXTAREA') {
    autoMountTextarea(root);
    return;
  }
  const textareas = root.querySelectorAll('textarea');
  for (let i = 0; i < textareas.length; i++) {
    autoMountTextarea(textareas[i]);
  }
}

/**
 * Idempotently scan & auto-enhance all eligible <textarea> elements on the page,
 * and observe dynamically added DOM nodes (modals, drawers, tab views, etc.).
 */
export function initGlobalFeishuMdAutoEnhance() {
  if (globalAutoEnhanceAttached) return;
  if (typeof document === 'undefined') return;
  globalAutoEnhanceAttached = true;

  const start = () => {
    if (!document.body) return;
    scanAndEnhance(document.body);

    if (typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver((mutations) => {
        for (let i = 0; i < mutations.length; i++) {
          const added = mutations[i].addedNodes;
          for (let j = 0; j < added.length; j++) {
            const node = added[j];
            if (node.nodeType === 1) {
              scanAndEnhance(node);
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  };

  if (document.body) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
}
